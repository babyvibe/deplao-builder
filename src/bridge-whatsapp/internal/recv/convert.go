package recv

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"sync"
	"time"

	"go.mau.fi/whatsmeow/proto/waCommon"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waWeb"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"google.golang.org/protobuf/reflect/protoreflect"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// Out is one protocol event produced by the converter.
type Out struct {
	Type string
	Data any
}

// Converter turns whatsmeow events into protocol events. It holds no client:
// everything that needs one is injected, so tests run it on fake events.
type Converter struct {
	// Own returns this account's phone JID and LID (may be empty).
	Own func() (pn, lid types.JID)
	// Alt returns the other identity of a user JID (LID for a phone JID and
	// the reverse) from the LID store, or an empty JID.
	Alt func(types.JID) types.JID
	// DecryptPollVote / DecryptReaction decrypt encrypted votes / reactions.
	DecryptPollVote func(*events.Message) (*waE2E.PollVoteMessage, error)
	DecryptReaction func(*events.Message) (*waE2E.ReactionMessage, error)
	// ParseWeb turns a history WebMessageInfo into a message event.
	ParseWeb func(chat types.JID, msg *waWeb.WebMessageInfo) (*events.Message, error)
	// Logf receives debug notes (never message content).
	Logf func(format string, args ...any)

	mu        sync.Mutex
	mappings  map[string]struct{}
	polls     map[string][]string
	pollOrder []string
	pending   []Out
}

const (
	maxKnownMappings = 50000
	maxKnownPolls    = 5000
)

func (c *Converter) logf(format string, args ...any) {
	if c.Logf != nil {
		c.Logf(format, args...)
	}
}

func (c *Converter) own() (types.JID, types.JID) {
	if c.Own == nil {
		return types.EmptyJID, types.EmptyJID
	}
	pn, lid := c.Own()
	return pn.ToNonAD(), lid.ToNonAD()
}

func (c *Converter) isOwn(j types.JID) bool {
	if j.IsEmpty() {
		return false
	}
	pn, lid := c.own()
	j = j.ToNonAD()
	return (!pn.IsEmpty() && j.User == pn.User && j.Server == pn.Server) ||
		(!lid.IsEmpty() && j.User == lid.User && j.Server == lid.Server)
}

func isUserJID(j types.JID) bool {
	return j.Server == types.DefaultUserServer || j.Server == types.HiddenUserServer || j.Server == types.LegacyUserServer
}

// person builds a Person and records the LID <-> phone pair when both are
// known (lidMapping event).
func (c *Converter) person(primary, alt types.JID) wajson.Person {
	primary = primary.ToNonAD()
	alt = alt.ToNonAD()
	if (alt.IsEmpty() || alt.Server == primary.Server) && isUserJID(primary) && c.Alt != nil {
		alt = c.Alt(primary).ToNonAD()
	}
	c.noteMapping(primary, alt)
	return wajson.NewPerson(primary, alt)
}

func (c *Converter) personPtr(primary, alt types.JID) *wajson.Person {
	if primary.IsEmpty() {
		return nil
	}
	p := c.person(primary, alt)
	return &p
}

func (c *Converter) personOpt(j *types.JID, alt *types.JID) *wajson.Person {
	if j == nil {
		return nil
	}
	var a types.JID
	if alt != nil {
		a = *alt
	}
	return c.personPtr(*j, a)
}

// noteMapping queues a lidMapping event the first time a pair is seen.
func (c *Converter) noteMapping(a, b types.JID) {
	var lid, pn types.JID
	for _, j := range []types.JID{a, b} {
		switch j.Server {
		case types.HiddenUserServer:
			lid = j.ToNonAD()
		case types.DefaultUserServer, types.LegacyUserServer:
			pn = j.ToNonAD()
		}
	}
	if lid.IsEmpty() || pn.IsEmpty() || lid.User == "" || pn.User == "" {
		return
	}
	m := wajson.LIDMapping{LID: wajson.JID(lid), PhoneJID: wajson.JID(pn), Phone: wajson.Phone(pn)}
	key := m.LID + "|" + m.PhoneJID
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.mappings == nil || len(c.mappings) >= maxKnownMappings {
		c.mappings = make(map[string]struct{})
	}
	if _, ok := c.mappings[key]; ok {
		return
	}
	c.mappings[key] = struct{}{}
	c.pending = append(c.pending, Out{Type: "lidMapping", Data: m})
}

// takePending returns the queued lidMapping events.
func (c *Converter) takePending() []Out {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := c.pending
	c.pending = nil
	return out
}

func (c *Converter) rememberPoll(chat, id string, options []string) {
	key := chat + "|" + id
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.polls == nil {
		c.polls = make(map[string][]string)
	}
	if _, ok := c.polls[key]; !ok {
		c.pollOrder = append(c.pollOrder, key)
	}
	c.polls[key] = options
	for len(c.pollOrder) > maxKnownPolls {
		delete(c.polls, c.pollOrder[0])
		c.pollOrder = c.pollOrder[1:]
	}
}

func (c *Converter) pollOptions(chat, id string) []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.polls[chat+"|"+id]
}

func ms(t time.Time) int64 { return wajson.UnixMs(t) }

// chatOf returns the chat a message belongs to: incoming broadcast list
// messages show up in the private chat with their sender.
func chatOf(info *types.MessageInfo) types.JID {
	if info.Chat.IsBroadcastList() && !info.IsFromMe {
		return info.Sender.ToNonAD()
	}
	return info.Chat.ToNonAD()
}

// baseMessage fills the envelope of a message from its info.
func (c *Converter) baseMessage(info *types.MessageInfo, history bool) (wajson.Message, bool) {
	chat := chatOf(info)
	ctype := wajson.ChatType(chat)
	if ctype == wajson.ChatOther || chat.IsEmpty() {
		return wajson.Message{}, false
	}
	sender := c.person(info.Sender, info.SenderAlt)
	msg := wajson.Message{
		ID:          info.ID,
		Chat:        wajson.JID(chat),
		ChatType:    ctype,
		Sender:      sender.JID,
		SenderLID:   sender.LID,
		SenderPhone: sender.Phone,
		PushName:    info.PushName,
		FromMe:      info.IsFromMe,
		IsGroup:     ctype == wajson.ChatGroup,
		Timestamp:   ms(info.Timestamp),
		History:     history,
	}
	if ctype == wajson.ChatUser || ctype == wajson.ChatLID {
		var peer wajson.Person
		if info.IsFromMe {
			peer = c.person(chat, info.RecipientAlt)
		} else if chat.User == info.Sender.User {
			peer = sender
		} else {
			peer = c.person(chat, types.EmptyJID)
		}
		msg.ChatLID, msg.ChatPhone = peer.LID, peer.Phone
	}
	if ctype == wajson.ChatNewsletter {
		msg.Newsletter = &wajson.NewsletterMeta{ServerID: int64(info.ServerID)}
	}
	return msg, true
}

// keyTarget resolves the author of the message a key points at (reactions,
// revokes, poll votes). key.FromMe is relative to the author of the event.
func (c *Converter) keyTarget(info *types.MessageInfo, chat types.JID, key *waCommon.MessageKey) (types.JID, bool) {
	if key.GetFromMe() {
		return info.Sender.ToNonAD(), info.IsFromMe
	}
	if p := key.GetParticipant(); p != "" {
		if j, err := types.ParseJID(p); err == nil {
			return j.ToNonAD(), c.isOwn(j)
		}
	}
	if chat.Server == types.DefaultUserServer || chat.Server == types.HiddenUserServer {
		if info.IsFromMe {
			return chat, false
		}
		pn, lid := c.own()
		if chat.Server == types.HiddenUserServer && !lid.IsEmpty() {
			return lid, true
		}
		return pn, true
	}
	return types.EmptyJID, false
}

func (c *Converter) targetRef(info *types.MessageInfo, chat types.JID, key *waCommon.MessageKey) wajson.MessageRef {
	sender, fromMe := c.keyTarget(info, chat, key)
	return wajson.MessageRef{Chat: wajson.JID(chat), ID: key.GetID(), Sender: wajson.JID(sender), FromMe: fromMe}
}

// Message converts a decrypted message event (live or from history).
func (c *Converter) Message(evt *events.Message, history bool) []Out {
	info := &evt.Info
	base, ok := c.baseMessage(info, history)
	if !ok {
		return nil
	}
	// Verified business name of the sender: live messages carry the certificate, history copies the plain name.
	if !info.IsFromMe {
		if info.VerifiedName != nil && info.VerifiedName.Details != nil {
			base.VerifiedName = info.VerifiedName.Details.GetVerifiedName()
		}
		if base.VerifiedName == "" && evt.SourceWebMsg != nil {
			base.VerifiedName = evt.SourceWebMsg.GetVerifiedBizName()
		}
	}
	chat := chatOf(info)
	m := evt.Message
	if m == nil {
		if evt.SourceWebMsg != nil && evt.SourceWebMsg.GetMessageStubType() != 0 {
			return []Out{{Type: "message", Data: c.stubMessage(base, chat, evt.SourceWebMsg)}}
		}
		return nil
	}

	if pm := m.GetProtocolMessage(); pm != nil {
		switch pm.GetType() {
		case waE2E.ProtocolMessage_REVOKE:
			target, fromMe := c.keyTarget(info, chat, pm.GetKey())
			return []Out{{Type: "messageRevoke", Data: wajson.MessageRevoke{
				Chat:      base.Chat,
				ID:        pm.GetKey().GetID(),
				Sender:    wajson.JID(target),
				RevokedBy: c.person(info.Sender, info.SenderAlt),
				FromMe:    fromMe,
				Timestamp: base.Timestamp,
			}}}
		case waE2E.ProtocolMessage_MESSAGE_EDIT:
			edited := base
			edited.ID = pm.GetKey().GetID()
			edited.Edited = true
			if !c.fillContent(&edited, pm.GetEditedMessage(), evt) {
				return nil
			}
			editedAt := pm.GetTimestampMS()
			if editedAt == 0 {
				editedAt = base.Timestamp
			}
			return []Out{{Type: "messageEdit", Data: wajson.MessageEdit{
				Chat: base.Chat, ID: edited.ID, Sender: base.Sender, SenderLID: base.SenderLID,
				SenderPhone: base.SenderPhone, FromMe: base.FromMe, Timestamp: base.Timestamp,
				EditedAt: editedAt, Message: edited, History: history,
			}}}
		case waE2E.ProtocolMessage_EPHEMERAL_SETTING:
			base.Type = wajson.TypeSystem
			base.System = &wajson.System{Kind: "ephemeralSetting", Data: map[string]any{"expirationSec": pm.GetEphemeralExpiration()}}
			return []Out{{Type: "message", Data: base}}
		default:
			// Key shares, history notifications, peer data responses...
			// are handled by whatsmeow itself.
			return nil
		}
	}

	if r := m.GetReactionMessage(); r != nil {
		return []Out{c.reactionOut(info, chat, r, history)}
	}
	if m.GetEncReactionMessage() != nil {
		if c.DecryptReaction == nil {
			return nil
		}
		r, err := c.DecryptReaction(evt)
		if err != nil {
			c.logf("reaction %s: decrypt failed: %v", info.ID, err)
			return nil
		}
		return []Out{c.reactionOut(info, chat, r, history)}
	}
	if pu := m.GetPollUpdateMessage(); pu != nil {
		if c.DecryptPollVote == nil {
			return nil
		}
		vote, err := c.DecryptPollVote(evt)
		if err != nil {
			c.logf("poll vote %s: decrypt failed: %v", info.ID, err)
			return nil
		}
		ts := pu.GetSenderTimestampMS()
		if ts == 0 {
			ts = base.Timestamp
		}
		return []Out{c.pollVoteOut(info, chat, pu.GetPollCreationMessageKey(), vote.GetSelectedOptions(), ts, history)}
	}
	if pin := m.GetPinInChatMessage(); pin != nil {
		target := c.targetRef(info, chat, pin.GetKey())
		base.Type = wajson.TypeSystem
		base.System = &wajson.System{Kind: "pinMessage", Data: map[string]any{
			"targetId":     target.ID,
			"targetSender": target.Sender,
			"targetFromMe": target.FromMe,
			"pin":          pin.GetType() == waE2E.PinInChatMessage_PIN_FOR_ALL,
		}}
		return []Out{{Type: "message", Data: base}}
	}
	if m.GetKeepInChatMessage() != nil {
		return nil
	}

	// Newsletter admin edits carry the new content directly.
	if info.Edit == types.EditAttributeAdminEdit && base.ChatType == wajson.ChatNewsletter {
		edited := base
		edited.Edited = true
		if !c.fillContent(&edited, m, evt) {
			return nil
		}
		return []Out{{Type: "messageEdit", Data: wajson.MessageEdit{
			Chat: base.Chat, ID: base.ID, Sender: base.Sender, FromMe: base.FromMe,
			Timestamp: base.Timestamp, EditedAt: base.Timestamp, Message: edited, History: history,
		}}}
	}

	if !c.fillContent(&base, m, evt) {
		return nil
	}
	if evt.IsEdit {
		base.Edited = true
	}
	if evt.NewsletterMeta != nil && !evt.NewsletterMeta.EditTS.IsZero() {
		base.Edited = true
	}
	if base.Poll != nil {
		c.rememberPoll(base.Chat, base.ID, base.Poll.Options)
	}
	return []Out{{Type: "message", Data: base}}
}

func (c *Converter) reactionOut(info *types.MessageInfo, chat types.JID, r *waE2E.ReactionMessage, history bool) Out {
	ts := r.GetSenderTimestampMS()
	if ts == 0 {
		ts = ms(info.Timestamp)
	}
	return Out{Type: "reaction", Data: wajson.Reaction{
		Chat:      wajson.JID(chat),
		Target:    c.targetRef(info, chat, r.GetKey()),
		Sender:    c.person(info.Sender, info.SenderAlt),
		FromMe:    info.IsFromMe,
		Emoji:     r.GetText(),
		Timestamp: ts,
		History:   history,
	}}
}

func hexString(b []byte) string { return hex.EncodeToString(b) }

// OptionHash is the hex SHA-256 WhatsApp uses to identify a poll option.
func OptionHash(name string) string {
	sum := sha256.Sum256([]byte(name))
	return hex.EncodeToString(sum[:])
}

func (c *Converter) pollVoteOut(info *types.MessageInfo, chat types.JID, key *waCommon.MessageKey, selected [][]byte, ts int64, history bool) Out {
	ref := c.targetRef(info, chat, key)
	known := c.pollOptions(ref.Chat, ref.ID)
	byHash := make(map[string]string, len(known))
	for _, o := range known {
		byHash[OptionHash(o)] = o
	}
	vote := wajson.PollVote{
		Chat:         ref.Chat,
		Poll:         ref,
		Voter:        c.person(info.Sender, info.SenderAlt),
		FromMe:       info.IsFromMe,
		Options:      []string{},
		OptionHashes: []string{},
		Timestamp:    ts,
		History:      history,
	}
	for _, h := range selected {
		hx := hex.EncodeToString(h)
		vote.OptionHashes = append(vote.OptionHashes, hx)
		if name, ok := byHash[hx]; ok {
			vote.Options = append(vote.Options, name)
		}
	}
	return Out{Type: "pollVote", Data: vote}
}

// mediaSource is the common getter set of every media message.
type mediaSource interface {
	GetURL() string
	GetDirectPath() string
	GetMediaKey() []byte
	GetFileSHA256() []byte
	GetFileEncSHA256() []byte
	GetFileLength() uint64
	GetMimetype() string
}

func mediaRef(mediaType string, x mediaSource) wajson.MediaRef {
	return wajson.MediaRef{
		MediaType:     mediaType,
		DirectPath:    x.GetDirectPath(),
		URL:           x.GetURL(),
		MediaKey:      x.GetMediaKey(),
		FileSHA256:    x.GetFileSHA256(),
		FileEncSHA256: x.GetFileEncSHA256(),
		FileLength:    x.GetFileLength(),
		Mimetype:      x.GetMimetype(),
	}
}

// imageAttachment, videoAttachment, documentAttachment and locationOf are
// shared by plain media messages and the headers of business templates.
func imageAttachment(x *waE2E.ImageMessage) wajson.Attachment {
	return wajson.Attachment{Kind: wajson.KindImage, Mimetype: x.GetMimetype(), Size: x.GetFileLength(),
		Width: x.GetWidth(), Height: x.GetHeight(), Thumbnail: x.GetJPEGThumbnail(), MediaRef: mediaRef("image", x)}
}

func videoAttachment(x *waE2E.VideoMessage) wajson.Attachment {
	kind := wajson.KindVideo
	if x.GetGifPlayback() {
		kind = wajson.KindGIF
	}
	return wajson.Attachment{Kind: kind, Mimetype: x.GetMimetype(), Size: x.GetFileLength(), Width: x.GetWidth(),
		Height: x.GetHeight(), DurationSec: x.GetSeconds(), Thumbnail: x.GetJPEGThumbnail(), MediaRef: mediaRef("video", x)}
}

func documentAttachment(x *waE2E.DocumentMessage) wajson.Attachment {
	name := x.GetFileName()
	if name == "" {
		name = x.GetTitle()
	}
	return wajson.Attachment{Kind: wajson.KindDocument, Mimetype: x.GetMimetype(), FileName: name, Size: x.GetFileLength(),
		PageCount: x.GetPageCount(), Thumbnail: x.GetJPEGThumbnail(), MediaRef: mediaRef("document", x)}
}

func locationOf(x *waE2E.LocationMessage) *wajson.Location {
	return &wajson.Location{Latitude: x.GetDegreesLatitude(), Longitude: x.GetDegreesLongitude(),
		Name: x.GetName(), Address: x.GetAddress(), URL: x.GetURL(), Live: x.GetIsLive(), Accuracy: x.GetAccuracyInMeters()}
}

// unwrapFutureProof strips wrappers that only carry another message.
func unwrapFutureProof(m *waE2E.Message) *waE2E.Message {
	for i := 0; i < 8 && m != nil; i++ {
		var inner *waE2E.Message
		for _, w := range []*waE2E.FutureProofMessage{
			m.GetEphemeralMessage(), m.GetViewOnceMessage(), m.GetViewOnceMessageV2(),
			m.GetViewOnceMessageV2Extension(), m.GetDocumentWithCaptionMessage(),
			m.GetLottieStickerMessage(), m.GetGroupMentionedMessage(), m.GetStatusMentionMessage(),
			m.GetSpoilerMessage(), m.GetAssociatedChildMessage(), m.GetPollCreationMessageV4(),
			m.GetEventCoverImage(), m.GetQuestionMessage(), m.GetQuestionReplyMessage(),
			m.GetGroupStatusMessage(), m.GetGroupStatusMessageV2(), m.GetBotForwardedMessage(),
			m.GetLimitSharingMessage(), m.GetStatusAddYours(), m.GetAudioStickerMessage(),
			m.GetBotInvokeMessage(), m.GetEditedMessage(),
		} {
			if w.GetMessage() != nil {
				inner = w.GetMessage()
				break
			}
		}
		if inner == nil {
			return m
		}
		if inner.MessageContextInfo == nil {
			inner.MessageContextInfo = m.MessageContextInfo
		}
		m = inner
	}
	return m
}

// fillContent sets type, text, attachments... of msg from m. It returns
// false when m has nothing to show (key distribution only...).
func (c *Converter) fillContent(msg *wajson.Message, m *waE2E.Message, evt *events.Message) bool {
	m = unwrapFutureProof(m)
	if m == nil {
		return false
	}
	ctxInfo, ok := contentOf(msg, m, evt)
	if !ok {
		return false
	}
	// Interactive messages often arrive inside a view-once envelope that only
	// helps them render: they are not view-once messages.
	if evt != nil && evt.IsViewOnce && msg.Template == nil {
		msg.ViewOnce = true
	}
	if evt != nil && evt.IsEphemeral {
		msg.Ephemeral = true
	}
	if ctxInfo != nil {
		c.applyContext(msg, ctxInfo)
	}
	return true
}

func (c *Converter) applyContext(msg *wajson.Message, ci *waE2E.ContextInfo) {
	if id := ci.GetStanzaID(); id != "" {
		q := &wajson.Quote{ID: id}
		if p := ci.GetParticipant(); p != "" {
			if j, err := types.ParseJID(p); err == nil {
				q.Sender = wajson.JID(j)
			}
		}
		if r := ci.GetRemoteJID(); r != "" {
			if j, err := types.ParseJID(r); err == nil && wajson.JID(j) != msg.Chat {
				q.Chat = wajson.JID(j)
			}
		}
		if qm := ci.GetQuotedMessage(); qm != nil {
			var preview wajson.Message
			if _, ok := contentOf(&preview, unwrapFutureProof(qm), nil); ok {
				q.Type = preview.Type
				q.Text = preview.Text
				if q.Text == "" && preview.Poll != nil {
					q.Text = preview.Poll.Name
				}
			}
		}
		msg.Quote = q
	}
	for _, raw := range ci.GetMentionedJID() {
		if j, err := types.ParseJID(raw); err == nil {
			msg.Mentions = append(msg.Mentions, wajson.JID(j))
		}
	}
	for _, gm := range ci.GetGroupMentions() {
		if gm.GetGroupJID() != "" {
			msg.Mentions = append(msg.Mentions, gm.GetGroupJID())
		}
	}
	if ci.GetNonJIDMentions() > 0 {
		msg.MentionAll = true
	}
	if ci.GetIsForwarded() || ci.GetForwardingScore() > 0 {
		msg.Forwarded = true
		msg.ForwardingScore = ci.GetForwardingScore()
	}
	if exp := ci.GetExpiration(); exp > 0 {
		msg.ExpirationSec = exp
		msg.Ephemeral = true
	}
}

// contentOf fills type / text / payload and returns the ContextInfo. It has
// no side effects on the converter (used for quotes too).
func contentOf(msg *wajson.Message, m *waE2E.Message, evt *events.Message) (*waE2E.ContextInfo, bool) {
	att := func(a wajson.Attachment) {
		msg.Attachments = append(msg.Attachments, a)
	}
	switch {
	case m.Conversation != nil:
		msg.Type = wajson.TypeText
		msg.Text = m.GetConversation()
		return nil, true
	case m.GetExtendedTextMessage() != nil:
		x := m.GetExtendedTextMessage()
		msg.Type = wajson.TypeText
		msg.Text = x.GetText()
		if url := x.GetMatchedText(); url != "" || x.GetTitle() != "" {
			msg.LinkPreview = &wajson.LinkPreview{URL: url, Title: x.GetTitle(), Description: x.GetDescription(), Thumbnail: x.GetJPEGThumbnail()}
		}
		return x.GetContextInfo(), true
	case m.GetImageMessage() != nil || m.GetInstantImageMessage() != nil:
		x := m.GetImageMessage()
		if x == nil {
			x = m.GetInstantImageMessage()
		}
		msg.Type = wajson.TypeImage
		msg.Text = x.GetCaption()
		msg.ViewOnce = msg.ViewOnce || x.GetViewOnce()
		att(imageAttachment(x))
		return x.GetContextInfo(), true
	case m.GetVideoMessage() != nil || m.GetPtvMessage() != nil || m.GetInstantVideoMessage() != nil:
		x := m.GetVideoMessage()
		if x == nil {
			x = m.GetPtvMessage()
		}
		if x == nil {
			x = m.GetInstantVideoMessage()
		}
		a := videoAttachment(x)
		msg.Type = a.Kind
		msg.Text = x.GetCaption()
		msg.ViewOnce = msg.ViewOnce || x.GetViewOnce()
		att(a)
		return x.GetContextInfo(), true
	case m.GetAudioMessage() != nil:
		x := m.GetAudioMessage()
		kind := wajson.KindAudio
		if x.GetPTT() {
			kind = wajson.KindVoice
		}
		msg.Type = kind
		msg.ViewOnce = msg.ViewOnce || x.GetViewOnce()
		att(wajson.Attachment{Kind: kind, Mimetype: x.GetMimetype(), Size: x.GetFileLength(), DurationSec: x.GetSeconds(),
			Waveform: x.GetWaveform(), MediaRef: mediaRef("audio", x)})
		return x.GetContextInfo(), true
	case m.GetDocumentMessage() != nil:
		x := m.GetDocumentMessage()
		msg.Type = wajson.TypeDocument
		msg.Text = x.GetCaption()
		att(documentAttachment(x))
		return x.GetContextInfo(), true
	case m.GetStickerMessage() != nil:
		x := m.GetStickerMessage()
		msg.Type = wajson.TypeSticker
		lottie := x.GetIsLottie() || (evt != nil && evt.IsLottieSticker)
		att(wajson.Attachment{Kind: wajson.KindSticker, Mimetype: x.GetMimetype(), Size: x.GetFileLength(),
			Width: x.GetWidth(), Height: x.GetHeight(), Animated: x.GetIsAnimated() || lottie, Lottie: lottie,
			Thumbnail: x.GetPngThumbnail(), MediaRef: mediaRef("sticker", x)})
		return x.GetContextInfo(), true
	case m.GetLocationMessage() != nil:
		x := m.GetLocationMessage()
		msg.Type = wajson.TypeLocation
		msg.Text = x.GetComment()
		msg.Location = locationOf(x)
		return x.GetContextInfo(), true
	case m.GetLiveLocationMessage() != nil:
		x := m.GetLiveLocationMessage()
		msg.Type = wajson.TypeLocation
		msg.Text = x.GetCaption()
		msg.Location = &wajson.Location{Latitude: x.GetDegreesLatitude(), Longitude: x.GetDegreesLongitude(),
			Live: true, Accuracy: x.GetAccuracyInMeters()}
		return x.GetContextInfo(), true
	case m.GetContactMessage() != nil:
		x := m.GetContactMessage()
		msg.Type = wajson.TypeContact
		msg.Contacts = []wajson.VCard{{DisplayName: x.GetDisplayName(), VCard: x.GetVcard()}}
		return x.GetContextInfo(), true
	case m.GetContactsArrayMessage() != nil:
		x := m.GetContactsArrayMessage()
		msg.Type = wajson.TypeContact
		msg.Text = x.GetDisplayName()
		for _, ct := range x.GetContacts() {
			msg.Contacts = append(msg.Contacts, wajson.VCard{DisplayName: ct.GetDisplayName(), VCard: ct.GetVcard()})
		}
		return x.GetContextInfo(), true
	case pollOf(m) != nil:
		x := pollOf(m)
		msg.Type = wajson.TypePoll
		p := &wajson.Poll{Name: x.GetName(), Options: []string{}, SelectableCount: x.GetSelectableOptionsCount()}
		for _, o := range x.GetOptions() {
			p.Options = append(p.Options, o.GetOptionName())
		}
		msg.Poll = p
		msg.Text = x.GetName()
		return x.GetContextInfo(), true
	case m.GetEventMessage() != nil:
		x := m.GetEventMessage()
		msg.Type = wajson.TypeEventMessage
		msg.Text = x.GetName()
		ev := &wajson.EventInfo{Name: x.GetName(), Description: x.GetDescription(), JoinLink: x.GetJoinLink(),
			Canceled: x.GetIsCanceled(), StartTime: x.GetStartTime() * 1000, EndTime: x.GetEndTime() * 1000}
		if loc := x.GetLocation(); loc != nil {
			ev.Location = &wajson.Location{Latitude: loc.GetDegreesLatitude(), Longitude: loc.GetDegreesLongitude(), Name: loc.GetName(), Address: loc.GetAddress()}
		}
		msg.Event = ev
		return x.GetContextInfo(), true
	case m.GetButtonsResponseMessage() != nil:
		x := m.GetButtonsResponseMessage()
		msg.Type = wajson.TypeText
		msg.Text = x.GetSelectedDisplayText()
		return x.GetContextInfo(), true
	case m.GetListResponseMessage() != nil:
		x := m.GetListResponseMessage()
		msg.Type = wajson.TypeText
		msg.Text = x.GetTitle()
		return x.GetContextInfo(), true
	case m.GetTemplateButtonReplyMessage() != nil:
		x := m.GetTemplateButtonReplyMessage()
		msg.Type = wajson.TypeText
		msg.Text = x.GetSelectedDisplayText()
		return x.GetContextInfo(), true
	case m.GetInteractiveResponseMessage().GetBody().GetText() != "":
		x := m.GetInteractiveResponseMessage()
		msg.Type = wajson.TypeText
		msg.Text = x.GetBody().GetText()
		return x.GetContextInfo(), true
	case m.GetRequestPhoneNumberMessage() != nil:
		msg.Type = wajson.TypeSystem
		msg.System = &wajson.System{Kind: "requestPhoneNumber"}
		return m.GetRequestPhoneNumberMessage().GetContextInfo(), true
	case m.GetScheduledCallCreationMessage() != nil:
		x := m.GetScheduledCallCreationMessage()
		msg.Type = wajson.TypeSystem
		msg.System = &wajson.System{Kind: "scheduledCall", Data: map[string]any{
			"title": x.GetTitle(), "scheduledTimestampMs": x.GetScheduledTimestampMS(),
			"video": x.GetCallType() == waE2E.ScheduledCallCreationMessage_VIDEO,
		}}
		return nil, true
	case m.GetCallLogMesssage() != nil:
		x := m.GetCallLogMesssage()
		msg.Type = wajson.TypeSystem
		msg.System = &wajson.System{Kind: "call", Data: map[string]any{
			"video": x.GetIsVideo(), "outcome": strings.ToLower(x.GetCallOutcome().String()), "durationSec": x.GetDurationSecs(),
		}}
		return nil, true
	case m.GetPlaceholderMessage() != nil:
		msg.Type = wajson.TypeUnavailable
		return nil, true
	}
	if ctxInfo, ok := businessContent(msg, m); ok {
		return ctxInfo, true
	}
	kind := contentKind(m)
	if kind == "" {
		return nil, false
	}
	msg.Type = wajson.TypeUnsupported
	msg.Unsupported = kind
	if x := m.GetGroupInviteMessage(); x != nil {
		msg.Text = x.GetCaption()
		msg.System = &wajson.System{Kind: "groupInvite", Data: map[string]any{
			"groupJid": x.GetGroupJID(), "groupName": x.GetGroupName(), "inviteCode": x.GetInviteCode(), "expiration": x.GetInviteExpiration() * 1000,
		}}
		return x.GetContextInfo(), true
	}
	return nil, true
}

func pollOf(m *waE2E.Message) *waE2E.PollCreationMessage {
	for _, p := range []*waE2E.PollCreationMessage{
		m.GetPollCreationMessage(), m.GetPollCreationMessageV2(), m.GetPollCreationMessageV3(),
		m.GetPollCreationMessageV5(), m.GetPollCreationMessageV6(),
	} {
		if p != nil {
			return p
		}
	}
	return nil
}

// ignoredFields carry no displayable content.
var ignoredFields = map[string]bool{
	"messageContextInfo":                         true,
	"senderKeyDistributionMessage":               true,
	"fastRatchetKeySenderKeyDistributionMessage": true,
	"albumMessage":                               true, // album items arrive as their own messages
	"protocolMessage":                            true,
	"deviceSentMessage":                          true,
	"stickerSyncRmrMessage":                      true,
	"keepInChatMessage":                          true,
	"groupRootKeyShare":                          true,
	"rootSecretDistributeMessage":                true,
	"eventResponseMessage":                       true, // event RSVPs and message comments: nothing to show
	"encEventResponseMessage":                    true,
	"encCommentMessage":                          true,
}

// contentKind names the first content field of m ("order", "payment"...),
// or "" when m only carries protocol data.
func contentKind(m *waE2E.Message) string {
	name := ""
	m.ProtoReflect().Range(func(fd protoreflect.FieldDescriptor, _ protoreflect.Value) bool {
		n := string(fd.Name())
		if ignoredFields[n] {
			return true
		}
		name = strings.TrimSuffix(n, "Message")
		return false
	})
	return name
}
