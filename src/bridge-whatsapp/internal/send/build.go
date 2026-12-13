package send

import (
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	waCommon "go.mau.fi/whatsmeow/proto/waCommon"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// Limits of the contract (docs/bridges/whatsapp-rpc.md section 8).
const (
	maxTextRunes     = 65536
	maxUploadBytes   = int64(2) << 30
	maxThumbBytes    = int64(1) << 20
	maxGroupPhoto    = int64(5) << 20
	maxPollOptions   = 12
	editWindowSec    = 900
	revokeWindowSec  = 172800
	defaultPinSec    = 604800
	windowGraceSec   = 30 // clock skew between the phone and this machine
	maxMentions      = 1024
	maxGroupNameRune = 100
)

var (
	disappearingTimers = []uint32{0, 86400, 604800, 7776000}
	pinDurations       = []uint32{86400, 604800, 2592000}
	messageIDPattern   = regexp.MustCompile(`^[0-9A-Za-z]{6,64}$`)
)

func ptr[T any](v T) *T { return &v }

// QuoteParam is the replyTo param: the quoted message plus what the bubble
// shows (text, type).
type QuoteParam struct {
	wajson.MessageRef
	Text string `json:"text,omitempty"`
	Type string `json:"type,omitempty"`
}

// CommonParams are the optional fields shared by every send.
type CommonParams struct {
	Chat         string      `json:"chat"`
	ID           string      `json:"id,omitempty"`
	ReplyTo      *QuoteParam `json:"replyTo,omitempty"`
	Quoted       *QuoteParam `json:"quoted,omitempty"` // alias of replyTo
	Mentions     []string    `json:"mentions,omitempty"`
	MentionAll   bool        `json:"mentionAll,omitempty"`
	EphemeralSec uint32      `json:"ephemeralSec,omitempty"`
	Forwarded    bool        `json:"forwarded,omitempty"`
}

func (c *CommonParams) quote() *QuoteParam {
	if c.ReplyTo != nil {
		return c.ReplyTo
	}
	return c.Quoted
}

// parseChat validates a destination JID for sends.
func parseChat(value string) (types.JID, error) {
	j, ok := wajson.ParseJID(value)
	if !ok {
		return types.EmptyJID, badRequest("invalid chat %q", value)
	}
	switch wajson.ChatType(j) {
	case wajson.ChatUser, wajson.ChatLID, wajson.ChatGroup, wajson.ChatNewsletter, wajson.ChatStatus:
		return j, nil
	}
	return types.EmptyJID, badRequest("cannot send to %s chats", j.Server)
}

// parseUser validates a user JID (phone JID, LID or bare phone number).
func parseUser(value string) (types.JID, error) {
	j, ok := wajson.ParseJID(value)
	if !ok || (j.Server != types.DefaultUserServer && j.Server != types.HiddenUserServer) {
		return types.EmptyJID, badRequest("invalid user %q", value)
	}
	return j, nil
}

func parseUsers(values []string) ([]types.JID, error) {
	out := make([]types.JID, 0, len(values))
	for _, v := range values {
		j, err := parseUser(v)
		if err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	return out, nil
}

func parseGroup(value string) (types.JID, error) {
	j, ok := wajson.ParseJID(value)
	if !ok || j.Server != types.GroupServer {
		return types.EmptyJID, badRequest("invalid group %q", value)
	}
	return j, nil
}

func parseNewsletter(value string) (types.JID, error) {
	j, ok := wajson.ParseJID(value)
	if !ok || j.Server != types.NewsletterServer {
		return types.EmptyJID, badRequest("invalid newsletter %q", value)
	}
	return j, nil
}

// checkMessageID validates a Node-generated message id ("" = generate).
func checkMessageID(id string) error {
	if id != "" && !messageIDPattern.MatchString(id) {
		return badRequest("invalid message id")
	}
	return nil
}

// checkText validates a message text / caption.
func checkText(text string, required bool) error {
	if required && strings.TrimSpace(text) == "" {
		return badRequest("text is empty")
	}
	if !utf8.ValidString(text) {
		return badRequest("text is not valid UTF-8")
	}
	if utf8.RuneCountInString(text) > maxTextRunes {
		return badRequest("text is longer than %d characters", maxTextRunes)
	}
	return nil
}

// checkWindow refuses edits / revokes of messages older than windowSec. A
// zero timestamp (unknown) lets the server decide.
func checkWindow(timestampMs int64, windowSec int64, now time.Time, what string) error {
	if timestampMs <= 0 {
		return nil
	}
	age := now.UnixMilli() - timestampMs
	if age > (windowSec+windowGraceSec)*1000 {
		return badRequest("%s window has passed (%s)", what, time.Duration(windowSec)*time.Second)
	}
	return nil
}

func containsUint(list []uint32, v uint32) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// refJIDs resolves a MessageRef: chat, sender (EmptyJID when unknown).
func refJIDs(ref wajson.MessageRef) (types.JID, types.JID, error) {
	chat, ok := wajson.ParseJID(ref.Chat)
	if !ok {
		return types.EmptyJID, types.EmptyJID, badRequest("invalid message chat %q", ref.Chat)
	}
	if ref.ID == "" {
		return types.EmptyJID, types.EmptyJID, badRequest("message id is empty")
	}
	sender := types.EmptyJID
	if ref.Sender != "" {
		s, ok := wajson.ParseJID(ref.Sender)
		if !ok {
			return types.EmptyJID, types.EmptyJID, badRequest("invalid message sender %q", ref.Sender)
		}
		sender = s
	}
	return chat, sender, nil
}

// isPrivate reports a one to one chat.
func isPrivate(chat types.JID) bool {
	return chat.Server == types.DefaultUserServer || chat.Server == types.HiddenUserServer
}

// buildMessageKey builds the key of a referenced message. Messages of others
// in groups need the sender (participant).
func buildMessageKey(ref wajson.MessageRef) (*waCommon.MessageKey, error) {
	chat, sender, err := refJIDs(ref)
	if err != nil {
		return nil, err
	}
	key := &waCommon.MessageKey{
		FromMe:    ptr(ref.FromMe),
		ID:        ptr(ref.ID),
		RemoteJID: ptr(chat.String()),
	}
	if !ref.FromMe && !isPrivate(chat) {
		if sender.IsEmpty() {
			return nil, badRequest("sender is required for messages of others in groups")
		}
		key.Participant = ptr(sender.ToNonAD().String())
	}
	return key, nil
}

// quotedContent is the minimal copy of the quoted message WhatsApp shows in
// the reply bubble.
func quotedContent(q *QuoteParam) *waE2E.Message {
	switch q.Type {
	case wajson.TypeImage:
		return &waE2E.Message{ImageMessage: &waE2E.ImageMessage{Caption: ptr(q.Text)}}
	case wajson.TypeVideo, wajson.TypeGIF:
		return &waE2E.Message{VideoMessage: &waE2E.VideoMessage{Caption: ptr(q.Text), GifPlayback: ptr(q.Type == wajson.TypeGIF)}}
	case wajson.TypeDocument:
		return &waE2E.Message{DocumentMessage: &waE2E.DocumentMessage{Caption: ptr(q.Text)}}
	case wajson.TypeVoice, wajson.TypeAudio:
		return &waE2E.Message{AudioMessage: &waE2E.AudioMessage{PTT: ptr(q.Type == wajson.TypeVoice)}}
	case wajson.TypeSticker:
		return &waE2E.Message{StickerMessage: &waE2E.StickerMessage{}}
	case wajson.TypeLocation:
		return &waE2E.Message{LocationMessage: &waE2E.LocationMessage{Name: ptr(q.Text)}}
	}
	return &waE2E.Message{Conversation: ptr(q.Text)}
}

// ContextInput is everything that goes into ContextInfo.
type ContextInput struct {
	Chat            types.JID
	Own             types.JID // own phone JID (quoted own messages)
	Quote           *QuoteParam
	Mentions        []types.JID
	Expiration      uint32
	Forwarded       bool
	ForwardingScore uint32
}

// buildContextInfo returns nil when nothing needs a ContextInfo.
func buildContextInfo(in ContextInput) (*waE2E.ContextInfo, error) {
	var ci waE2E.ContextInfo
	used := false
	if q := in.Quote; q != nil && q.ID != "" {
		used = true
		ci.StanzaID = ptr(q.ID)
		participant := types.EmptyJID
		switch {
		case q.FromMe:
			participant = in.Own
		case q.Sender != "":
			s, ok := wajson.ParseJID(q.Sender)
			if !ok {
				return nil, badRequest("invalid quoted sender %q", q.Sender)
			}
			participant = s
		case isPrivate(in.Chat):
			participant = in.Chat
		default:
			return nil, badRequest("quoted sender is required in groups")
		}
		if !participant.IsEmpty() {
			ci.Participant = ptr(participant.ToNonAD().String())
		}
		if q.Chat != "" {
			if qc, ok := wajson.ParseJID(q.Chat); ok && qc != in.Chat {
				ci.RemoteJID = ptr(qc.String())
			}
		}
		ci.QuotedMessage = quotedContent(q)
	}
	if len(in.Mentions) > 0 {
		if len(in.Mentions) > maxMentions {
			return nil, badRequest("too many mentions")
		}
		used = true
		for _, m := range in.Mentions {
			ci.MentionedJID = append(ci.MentionedJID, m.ToNonAD().String())
		}
	}
	if in.Expiration > 0 {
		used = true
		ci.Expiration = ptr(in.Expiration)
	}
	if in.Forwarded {
		used = true
		ci.IsForwarded = ptr(true)
		score := in.ForwardingScore
		if score == 0 {
			score = 1
		}
		ci.ForwardingScore = ptr(score)
	}
	if !used {
		return nil, nil
	}
	return &ci, nil
}

// LinkPreviewInput is a preview Node fetched (og tags) for the first link.
type LinkPreviewInput struct {
	URL         string
	Title       string
	Description string
	Thumbnail   []byte
}

// buildText builds a text message: plain Conversation when nothing else is
// needed, else ExtendedTextMessage (mentions, quote, link preview...).
func buildText(text string, ci *waE2E.ContextInfo, lp *LinkPreviewInput) *waE2E.Message {
	if ci == nil && (lp == nil || lp.URL == "") {
		return &waE2E.Message{Conversation: ptr(text)}
	}
	ext := &waE2E.ExtendedTextMessage{Text: ptr(text), ContextInfo: ci}
	if lp != nil && lp.URL != "" {
		ext.MatchedText = ptr(lp.URL)
		if lp.Title != "" {
			ext.Title = ptr(lp.Title)
		}
		if lp.Description != "" {
			ext.Description = ptr(lp.Description)
		}
		if len(lp.Thumbnail) > 0 {
			ext.JPEGThumbnail = lp.Thumbnail
		}
		ext.PreviewType = waE2E.ExtendedTextMessage_NONE.Enum()
	}
	return &waE2E.Message{ExtendedTextMessage: ext}
}

// Uploaded is the result of an upload (or a stored MediaRef when forwarding).
type Uploaded struct {
	URL           string
	DirectPath    string
	MediaKey      []byte
	FileEncSHA256 []byte
	FileSHA256    []byte
	FileLength    uint64
	Handle        string // newsletter uploads
	Newsletter    bool
}

// MediaInput describes the media message to build.
type MediaInput struct {
	Kind        string // image, video, gif, audio, voice, document, sticker
	Mimetype    string
	Caption     string
	FileName    string
	ViewOnce    bool
	Width       uint32
	Height      uint32
	DurationSec uint32
	Thumbnail   []byte
	Waveform    []byte
	Animated    bool
}

// refMediaType is MediaRef.mediaType for a kind.
func refMediaType(kind string, newsletter bool) string {
	if newsletter {
		return "newsletter"
	}
	switch kind {
	case wajson.KindGIF, wajson.KindVideo:
		return "video"
	case wajson.KindVoice, wajson.KindAudio:
		return "audio"
	}
	return kind
}

// buildMedia builds the media message and the Attachment Node stores.
func buildMedia(up Uploaded, in MediaInput, ci *waE2E.ContextInfo) (*waE2E.Message, wajson.Attachment, error) {
	att := wajson.Attachment{
		Kind:        in.Kind,
		Mimetype:    in.Mimetype,
		FileName:    in.FileName,
		Size:        up.FileLength,
		Width:       in.Width,
		Height:      in.Height,
		DurationSec: in.DurationSec,
		Waveform:    in.Waveform,
		Thumbnail:   in.Thumbnail,
		Animated:    in.Animated,
		MediaRef: wajson.MediaRef{
			MediaType:     refMediaType(in.Kind, up.Newsletter),
			DirectPath:    up.DirectPath,
			URL:           up.URL,
			MediaKey:      up.MediaKey,
			FileSHA256:    up.FileSHA256,
			FileEncSHA256: up.FileEncSHA256,
			FileLength:    up.FileLength,
			Mimetype:      in.Mimetype,
		},
	}
	var url *string
	if up.URL != "" {
		url = ptr(up.URL)
	}
	var caption *string
	if in.Caption != "" {
		caption = ptr(in.Caption)
	}
	opt := func(v uint32) *uint32 {
		if v == 0 {
			return nil
		}
		return ptr(v)
	}
	viewOnce := func() *bool {
		if !in.ViewOnce {
			return nil
		}
		return ptr(true)
	}
	msg := &waE2E.Message{}
	switch in.Kind {
	case wajson.KindImage:
		msg.ImageMessage = &waE2E.ImageMessage{
			URL: url, DirectPath: ptr(up.DirectPath), MediaKey: up.MediaKey,
			FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: ptr(up.FileLength),
			Mimetype: ptr(in.Mimetype), Caption: caption, Width: opt(in.Width), Height: opt(in.Height),
			JPEGThumbnail: in.Thumbnail, ViewOnce: viewOnce(), ContextInfo: ci,
		}
	case wajson.KindVideo, wajson.KindGIF:
		gif := in.Kind == wajson.KindGIF
		if gif && in.ViewOnce {
			return nil, att, badRequest("GIFs cannot be view once")
		}
		msg.VideoMessage = &waE2E.VideoMessage{
			URL: url, DirectPath: ptr(up.DirectPath), MediaKey: up.MediaKey,
			FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: ptr(up.FileLength),
			Mimetype: ptr(in.Mimetype), Caption: caption, Width: opt(in.Width), Height: opt(in.Height),
			Seconds: opt(in.DurationSec), JPEGThumbnail: in.Thumbnail, ViewOnce: viewOnce(), ContextInfo: ci,
		}
		if gif {
			msg.VideoMessage.GifPlayback = ptr(true)
		}
	case wajson.KindAudio, wajson.KindVoice:
		voice := in.Kind == wajson.KindVoice
		if in.Caption != "" {
			return nil, att, badRequest("audio cannot have a caption")
		}
		if in.ViewOnce && !voice {
			return nil, att, badRequest("only voice notes can be view once")
		}
		msg.AudioMessage = &waE2E.AudioMessage{
			URL: url, DirectPath: ptr(up.DirectPath), MediaKey: up.MediaKey,
			FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: ptr(up.FileLength),
			Mimetype: ptr(in.Mimetype), Seconds: opt(in.DurationSec), PTT: ptr(voice),
			Waveform: in.Waveform, ViewOnce: viewOnce(), ContextInfo: ci,
		}
	case wajson.KindDocument:
		if in.ViewOnce {
			return nil, att, badRequest("documents cannot be view once")
		}
		name := in.FileName
		if name == "" {
			name = "file"
		}
		att.FileName = name
		msg.DocumentMessage = &waE2E.DocumentMessage{
			URL: url, DirectPath: ptr(up.DirectPath), MediaKey: up.MediaKey,
			FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: ptr(up.FileLength),
			Mimetype: ptr(in.Mimetype), Caption: caption, FileName: ptr(name), Title: ptr(name),
			JPEGThumbnail: in.Thumbnail, ContextInfo: ci,
		}
	case wajson.KindSticker:
		if in.Caption != "" || in.ViewOnce {
			return nil, att, badRequest("stickers cannot have a caption or be view once")
		}
		w, h := in.Width, in.Height
		if w == 0 || h == 0 {
			w, h = 512, 512
		}
		att.Width, att.Height = w, h
		msg.StickerMessage = &waE2E.StickerMessage{
			URL: url, DirectPath: ptr(up.DirectPath), MediaKey: up.MediaKey,
			FileEncSHA256: up.FileEncSHA256, FileSHA256: up.FileSHA256, FileLength: ptr(up.FileLength),
			Mimetype: ptr(in.Mimetype), Width: ptr(w), Height: ptr(h), IsAnimated: ptr(in.Animated),
			ContextInfo: ci,
		}
	default:
		return nil, att, badRequest("unknown media kind %q", in.Kind)
	}
	return msg, att, nil
}

// buildLocation builds a static location message.
func buildLocation(lat, lng float64, name, address, url string, ci *waE2E.ContextInfo) (*waE2E.Message, error) {
	if lat < -90 || lat > 90 || lng < -180 || lng > 180 || (lat == 0 && lng == 0) {
		return nil, badRequest("invalid coordinates")
	}
	loc := &waE2E.LocationMessage{DegreesLatitude: ptr(lat), DegreesLongitude: ptr(lng), ContextInfo: ci}
	if name != "" {
		loc.Name = ptr(name)
	}
	if address != "" {
		loc.Address = ptr(address)
	}
	if url != "" {
		loc.URL = ptr(url)
	}
	return &waE2E.Message{LocationMessage: loc}, nil
}

// buildContacts builds one ContactMessage or a ContactsArrayMessage.
func buildContacts(cards []wajson.VCard, ci *waE2E.ContextInfo) (*waE2E.Message, error) {
	if len(cards) == 0 {
		return nil, badRequest("contacts is empty")
	}
	if len(cards) > 250 {
		return nil, badRequest("too many contacts")
	}
	list := make([]*waE2E.ContactMessage, 0, len(cards))
	for _, c := range cards {
		if !strings.HasPrefix(strings.ToUpper(strings.TrimSpace(c.VCard)), "BEGIN:VCARD") {
			return nil, badRequest("vcard must start with BEGIN:VCARD")
		}
		name := strings.TrimSpace(c.DisplayName)
		if name == "" {
			return nil, badRequest("contact displayName is empty")
		}
		list = append(list, &waE2E.ContactMessage{DisplayName: ptr(name), Vcard: ptr(c.VCard)})
	}
	if len(list) == 1 {
		list[0].ContextInfo = ci
		return &waE2E.Message{ContactMessage: list[0]}, nil
	}
	return &waE2E.Message{ContactsArrayMessage: &waE2E.ContactsArrayMessage{
		DisplayName: ptr(fmt.Sprintf("%d contacts", len(list))),
		Contacts:    list,
		ContextInfo: ci,
	}}, nil
}

// checkPoll validates a poll before BuildPollCreation.
func checkPoll(name string, options []string, selectable int) error {
	if strings.TrimSpace(name) == "" {
		return badRequest("poll name is empty")
	}
	if len(options) < 2 || len(options) > maxPollOptions {
		return badRequest("a poll needs 2 to %d options", maxPollOptions)
	}
	seen := map[string]bool{}
	for _, o := range options {
		if strings.TrimSpace(o) == "" {
			return badRequest("poll option is empty")
		}
		if seen[o] {
			return badRequest("poll options must be unique")
		}
		seen[o] = true
	}
	if selectable < 0 || selectable > len(options) {
		return badRequest("selectableCount must be 0 to %d", len(options))
	}
	return nil
}

// attachPollContext adds the ContextInfo (reply, mentions, timer) to a poll.
func attachPollContext(msg *waE2E.Message, ci *waE2E.ContextInfo) {
	if ci != nil && msg.PollCreationMessage != nil {
		msg.PollCreationMessage.ContextInfo = ci
	}
}

// buildEdit wraps new content into an edit of message id (own messages).
func buildEdit(chat types.JID, id string, content *waE2E.Message, now time.Time) *waE2E.Message {
	return &waE2E.Message{
		EditedMessage: &waE2E.FutureProofMessage{
			Message: &waE2E.Message{
				ProtocolMessage: &waE2E.ProtocolMessage{
					Key: &waCommon.MessageKey{
						FromMe:    ptr(true),
						ID:        ptr(id),
						RemoteJID: ptr(chat.String()),
					},
					Type:          waE2E.ProtocolMessage_MESSAGE_EDIT.Enum(),
					EditedMessage: content,
					TimestampMS:   ptr(now.UnixMilli()),
				},
			},
		},
	}
}

// editContent is the new content of an edit: the caption of a media message
// (targetType image / video / document) or text.
func editContent(text, targetType string, ci *waE2E.ContextInfo) *waE2E.Message {
	switch targetType {
	case wajson.TypeImage:
		return &waE2E.Message{ImageMessage: &waE2E.ImageMessage{Caption: ptr(text), ContextInfo: ci}}
	case wajson.TypeVideo, wajson.TypeGIF:
		return &waE2E.Message{VideoMessage: &waE2E.VideoMessage{Caption: ptr(text), ContextInfo: ci}}
	case wajson.TypeDocument:
		return &waE2E.Message{DocumentMessage: &waE2E.DocumentMessage{Caption: ptr(text), ContextInfo: ci}}
	}
	return buildText(text, ci, nil)
}

// buildRevoke revokes a message (own, or another member's as group admin).
func buildRevoke(key *waCommon.MessageKey) *waE2E.Message {
	return &waE2E.Message{ProtocolMessage: &waE2E.ProtocolMessage{
		Type: waE2E.ProtocolMessage_REVOKE.Enum(),
		Key:  key,
	}}
}

// buildReaction reacts to a message; "" removes the reaction.
func buildReaction(key *waCommon.MessageKey, emoji string, now time.Time) *waE2E.Message {
	return &waE2E.Message{ReactionMessage: &waE2E.ReactionMessage{
		Key:               key,
		Text:              ptr(emoji),
		SenderTimestampMS: ptr(now.UnixMilli()),
	}}
}

// buildPin pins (for durationSec) or unpins a message for everyone.
func buildPin(key *waCommon.MessageKey, pin bool, durationSec uint32, now time.Time) (*waE2E.Message, error) {
	typ := waE2E.PinInChatMessage_UNPIN_FOR_ALL
	msg := &waE2E.Message{}
	if pin {
		typ = waE2E.PinInChatMessage_PIN_FOR_ALL
		if durationSec == 0 {
			durationSec = defaultPinSec
		}
		if !containsUint(pinDurations, durationSec) {
			return nil, badRequest("durationSec must be one of %v", pinDurations)
		}
		msg.MessageContextInfo = &waE2E.MessageContextInfo{MessageAddOnDurationInSecs: ptr(durationSec)}
	}
	msg.PinInChatMessage = &waE2E.PinInChatMessage{
		Key:               key,
		Type:              typ.Enum(),
		SenderTimestampMS: ptr(now.UnixMilli()),
	}
	return msg, nil
}

// uploadedFromRef turns a stored MediaRef back into upload data (forwarding
// without re-upload).
func uploadedFromRef(ref wajson.MediaRef) (Uploaded, error) {
	if ref.DirectPath == "" || len(ref.MediaKey) == 0 || len(ref.FileSHA256) == 0 || len(ref.FileEncSHA256) == 0 {
		return Uploaded{}, badRequest("mediaRef is incomplete (encrypted media is needed to forward)")
	}
	return Uploaded{
		URL:           ref.URL,
		DirectPath:    ref.DirectPath,
		MediaKey:      ref.MediaKey,
		FileEncSHA256: ref.FileEncSHA256,
		FileSHA256:    ref.FileSHA256,
		FileLength:    ref.FileLength,
	}, nil
}

// buildForward rebuilds a stored Message as a forwarded message. Media reuse
// the stored MediaRef (no upload). It returns the attachment when there is one.
func buildForward(m wajson.Message, chat types.JID) (*waE2E.Message, *wajson.Attachment, error) {
	ci, err := buildContextInfo(ContextInput{
		Chat:            chat,
		Forwarded:       true,
		ForwardingScore: m.ForwardingScore + 1,
	})
	if err != nil {
		return nil, nil, err
	}
	switch {
	case len(m.Attachments) > 0:
		if chat.Server == types.NewsletterServer {
			return nil, nil, unsupported("forwarding media to a channel needs a new upload")
		}
		a := m.Attachments[0]
		up, err := uploadedFromRef(a.MediaRef)
		if err != nil {
			return nil, nil, err
		}
		mime := a.Mimetype
		if mime == "" {
			mime = a.MediaRef.Mimetype
		}
		msg, att, err := buildMedia(up, MediaInput{
			Kind: a.Kind, Mimetype: mime, Caption: m.Text, FileName: a.FileName,
			Width: a.Width, Height: a.Height, DurationSec: a.DurationSec,
			Thumbnail: a.Thumbnail, Waveform: a.Waveform, Animated: a.Animated,
		}, ci)
		if err != nil {
			return nil, nil, err
		}
		return msg, &att, nil
	case m.Location != nil:
		msg, err := buildLocation(m.Location.Latitude, m.Location.Longitude, m.Location.Name, m.Location.Address, m.Location.URL, ci)
		return msg, nil, err
	case len(m.Contacts) > 0:
		msg, err := buildContacts(m.Contacts, ci)
		return msg, nil, err
	case m.Poll != nil:
		return nil, nil, unsupported("polls cannot be forwarded")
	case strings.TrimSpace(m.Text) != "":
		if err := checkText(m.Text, true); err != nil {
			return nil, nil, err
		}
		var lp *LinkPreviewInput
		if m.LinkPreview != nil {
			lp = &LinkPreviewInput{URL: m.LinkPreview.URL, Title: m.LinkPreview.Title, Description: m.LinkPreview.Description, Thumbnail: m.LinkPreview.Thumbnail}
		}
		return buildText(m.Text, ci, lp), nil, nil
	}
	return nil, nil, badRequest("message has nothing to forward")
}
