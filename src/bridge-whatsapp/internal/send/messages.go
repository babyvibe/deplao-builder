package send

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"time"
	"unicode/utf8"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// SendResult is the result of every send.
type SendResult struct {
	ID         string             `json:"id"`
	Timestamp  int64              `json:"timestamp"`
	ServerID   int64              `json:"serverId,omitempty"`
	Attachment *wajson.Attachment `json:"attachment,omitempty"`
}

// ownJID is the phone JID of the account (no device part).
func ownJID(cli *whatsmeow.Client) types.JID {
	if cli.Store.ID == nil {
		return types.EmptyJID
	}
	return cli.Store.ID.ToNonAD()
}

// prepare resolves the destination and the ContextInfo of a send. The
// params are validated before any network call.
func (s *Service) prepare(ctx context.Context, cli *whatsmeow.Client, c *CommonParams) (types.JID, *waE2E.ContextInfo, error) {
	chat, err := parseChat(c.Chat)
	if err != nil {
		return chat, nil, err
	}
	mentions, err := parseUsers(c.Mentions)
	if err != nil {
		return chat, nil, err
	}
	if c.MentionAll {
		if chat.Server != types.GroupServer {
			return chat, nil, badRequest("mentionAll needs a group chat")
		}
		info, err := cli.GetGroupInfo(ctx, chat)
		if err != nil {
			return chat, nil, ctxErr(ctx, err)
		}
		mentions = mergeMentions(mentions, info.Participants, ownJID(cli))
	}
	ci, err := buildContextInfo(ContextInput{
		Chat:       chat,
		Own:        ownJID(cli),
		Quote:      c.quote(),
		Mentions:   mentions,
		Expiration: c.EphemeralSec,
		Forwarded:  c.Forwarded,
	})
	return chat, ci, err
}

// mergeMentions adds every member (except the account) to the mentions.
func mergeMentions(mentions []types.JID, members []types.GroupParticipant, own types.JID) []types.JID {
	seen := map[types.JID]bool{}
	for _, m := range mentions {
		seen[m.ToNonAD()] = true
	}
	for _, p := range members {
		j := p.JID.ToNonAD()
		if j.IsEmpty() || seen[j] || j.User == own.User {
			continue
		}
		seen[j] = true
		mentions = append(mentions, j)
	}
	return mentions
}

// checkCommon validates the cheap parts of the common params.
func checkCommon(c *CommonParams) error {
	if _, err := parseChat(c.Chat); err != nil {
		return err
	}
	return checkMessageID(c.ID)
}

// send sends msg and builds the result.
func (s *Service) send(ctx context.Context, cli *whatsmeow.Client, chat types.JID, msg *waE2E.Message, id, mediaHandle string) (*SendResult, error) {
	extra := whatsmeow.SendRequestExtra{ID: types.MessageID(id), MediaHandle: mediaHandle}
	resp, err := cli.SendMessage(ctx, chat, msg, extra)
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	res := &SendResult{ID: string(resp.ID), Timestamp: resp.Timestamp.UnixMilli()}
	if resp.Timestamp.IsZero() {
		res.Timestamp = time.Now().UnixMilli()
	}
	if resp.ServerID != 0 {
		res.ServerID = int64(resp.ServerID)
	}
	return res, nil
}

// sendText {chat, text, linkPreview?, ...common}
func (s *Service) handleSendText(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		CommonParams
		Text        string `json:"text"`
		LinkPreview *struct {
			URL           string `json:"url"`
			Title         string `json:"title,omitempty"`
			Description   string `json:"description,omitempty"`
			ThumbnailPath string `json:"thumbnailPath,omitempty"`
		} `json:"linkPreview,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if err := checkCommon(&p.CommonParams); err != nil {
		return nil, err
	}
	if err := checkText(p.Text, true); err != nil {
		return nil, err
	}
	var lp *LinkPreviewInput
	if p.LinkPreview != nil && p.LinkPreview.URL != "" {
		lp = &LinkPreviewInput{URL: p.LinkPreview.URL, Title: p.LinkPreview.Title, Description: p.LinkPreview.Description}
		if p.LinkPreview.ThumbnailPath != "" {
			thumb, err := readSmallFile(p.LinkPreview.ThumbnailPath, maxThumbBytes)
			if err != nil {
				return nil, err
			}
			lp.Thumbnail = thumb
		}
	}
	cli, err := s.sendClient()
	if err != nil {
		return nil, err
	}
	chat, ci, err := s.prepare(ctx, cli, &p.CommonParams)
	if err != nil {
		return nil, err
	}
	return s.send(ctx, cli, chat, buildText(p.Text, ci, lp), p.ID, "")
}

// sendLocation {chat, latitude, longitude, name?, address?, url?}
func (s *Service) handleSendLocation(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		CommonParams
		Latitude  float64 `json:"latitude"`
		Longitude float64 `json:"longitude"`
		Name      string  `json:"name,omitempty"`
		Address   string  `json:"address,omitempty"`
		URL       string  `json:"url,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if err := checkCommon(&p.CommonParams); err != nil {
		return nil, err
	}
	if _, err := buildLocation(p.Latitude, p.Longitude, p.Name, p.Address, p.URL, nil); err != nil {
		return nil, err
	}
	cli, err := s.sendClient()
	if err != nil {
		return nil, err
	}
	chat, ci, err := s.prepare(ctx, cli, &p.CommonParams)
	if err != nil {
		return nil, err
	}
	msg, err := buildLocation(p.Latitude, p.Longitude, p.Name, p.Address, p.URL, ci)
	if err != nil {
		return nil, err
	}
	return s.send(ctx, cli, chat, msg, p.ID, "")
}

// sendContact {chat, contacts: [{displayName, vcard}]} ("vcards" accepted too)
func (s *Service) handleSendContact(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		CommonParams
		Contacts []wajson.VCard `json:"contacts"`
		VCards   []wajson.VCard `json:"vcards"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if err := checkCommon(&p.CommonParams); err != nil {
		return nil, err
	}
	cards := append(p.Contacts, p.VCards...)
	if _, err := buildContacts(cards, nil); err != nil {
		return nil, err
	}
	cli, err := s.sendClient()
	if err != nil {
		return nil, err
	}
	chat, ci, err := s.prepare(ctx, cli, &p.CommonParams)
	if err != nil {
		return nil, err
	}
	msg, err := buildContacts(cards, ci)
	if err != nil {
		return nil, err
	}
	return s.send(ctx, cli, chat, msg, p.ID, "")
}

// sendPoll {chat, name (or question), options, selectableCount?}
func (s *Service) handleSendPoll(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		CommonParams
		Name            string   `json:"name"`
		Question        string   `json:"question"`
		Options         []string `json:"options"`
		SelectableCount int      `json:"selectableCount"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if p.Name == "" {
		p.Name = p.Question
	}
	if err := checkCommon(&p.CommonParams); err != nil {
		return nil, err
	}
	if err := checkPoll(p.Name, p.Options, p.SelectableCount); err != nil {
		return nil, err
	}
	cli, err := s.sendClient()
	if err != nil {
		return nil, err
	}
	chat, ci, err := s.prepare(ctx, cli, &p.CommonParams)
	if err != nil {
		return nil, err
	}
	msg := cli.BuildPollCreation(p.Name, p.Options, p.SelectableCount)
	attachPollContext(msg, ci)
	return s.send(ctx, cli, chat, msg, p.ID, "")
}

// altJID returns the other identity (LID <-> phone JID) of a user, or
// EmptyJID when the LID map does not know it.
func altJID(ctx context.Context, cli *whatsmeow.Client, j types.JID) types.JID {
	if cli.Store.LIDs == nil {
		return types.EmptyJID
	}
	var alt types.JID
	var err error
	switch j.Server {
	case types.HiddenUserServer:
		alt, err = cli.Store.LIDs.GetPNForLID(ctx, j)
	case types.DefaultUserServer:
		alt, err = cli.Store.LIDs.GetLIDForPN(ctx, j)
	default:
		return types.EmptyJID
	}
	if err != nil {
		return types.EmptyJID
	}
	return alt.ToNonAD()
}

// messageInfo builds the MessageInfo of a referenced message (poll votes,
// media retry).
func messageInfo(cli *whatsmeow.Client, ref wajson.MessageRef) (*types.MessageInfo, error) {
	chat, sender, err := refJIDs(ref)
	if err != nil {
		return nil, err
	}
	switch {
	case ref.FromMe:
		sender = ownJID(cli)
	case sender.IsEmpty() && isPrivate(chat):
		sender = chat
	case sender.IsEmpty():
		return nil, badRequest("sender is required for messages of others in groups")
	}
	return &types.MessageInfo{
		MessageSource: types.MessageSource{
			Chat:     chat,
			Sender:   sender,
			IsFromMe: ref.FromMe,
			IsGroup:  chat.Server == types.GroupServer,
		},
		ID: types.MessageID(ref.ID),
	}, nil
}

// votePoll {poll: MessageRef, options: [string]} ([] retracts)
func (s *Service) handleVotePoll(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Poll    wajson.MessageRef `json:"poll"`
		Options []string          `json:"options"`
		ID      string            `json:"id,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if err := checkMessageID(p.ID); err != nil {
		return nil, err
	}
	if len(p.Options) > maxPollOptions {
		return nil, badRequest("too many options")
	}
	if p.Options == nil {
		p.Options = []string{}
	}
	cli, err := s.sendClient()
	if err != nil {
		return nil, err
	}
	info, err := messageInfo(cli, p.Poll)
	if err != nil {
		return nil, err
	}
	msg, err := cli.BuildPollVote(ctx, info, p.Options)
	if errors.Is(err, whatsmeow.ErrOriginalMessageSecretNotFound) {
		// The secret may be stored under the other identity of the sender.
		alt := types.EmptyJID
		if p.Poll.FromMe {
			alt = cli.Store.LID.ToNonAD()
		} else {
			alt = altJID(ctx, cli, info.Sender)
		}
		if !alt.IsEmpty() {
			info.Sender = alt
			msg, err = cli.BuildPollVote(ctx, info, p.Options)
		}
	}
	if err != nil {
		return nil, ctxErr(ctx, err)
	}
	return s.send(ctx, cli, info.Chat, msg, p.ID, "")
}

// react {target: MessageRef, emoji} ("" removes)
func (s *Service) handleReact(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Target wajson.MessageRef `json:"target"`
		Emoji  string            `json:"emoji"`
		ID     string            `json:"id,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if err := checkMessageID(p.ID); err != nil {
		return nil, err
	}
	if utf8.RuneCountInString(p.Emoji) > 16 {
		return nil, badRequest("a reaction is one emoji")
	}
	chat, _, err := refJIDs(p.Target)
	if err != nil {
		return nil, err
	}
	key, keyErr := buildMessageKey(p.Target)
	if chat.Server != types.NewsletterServer && keyErr != nil {
		return nil, keyErr
	}
	cli, err := s.sendClient()
	if err != nil {
		return nil, err
	}
	if chat.Server == types.NewsletterServer {
		serverID, err := strconv.Atoi(p.Target.ID)
		if err != nil || serverID <= 0 {
			return nil, badRequest("newsletter reactions need the server id as target.id")
		}
		id := types.MessageID(p.ID)
		if id == "" {
			id = cli.GenerateMessageID()
		}
		if err := cli.NewsletterSendReaction(ctx, chat, types.MessageServerID(serverID), p.Emoji, id); err != nil {
			return nil, ctxErr(ctx, err)
		}
		return &SendResult{ID: string(id), Timestamp: time.Now().UnixMilli()}, nil
	}
	return s.send(ctx, cli, chat, buildReaction(key, p.Emoji, time.Now()), p.ID, "")
}

// editMessage {target: MessageRef, text, type?, mentions?}
func (s *Service) handleEditMessage(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Target   wajson.MessageRef `json:"target"`
		Text     string            `json:"text"`
		Type     string            `json:"type,omitempty"` // type of the edited message: caption edits
		Mentions []string          `json:"mentions,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	chat, _, err := refJIDs(p.Target)
	if err != nil {
		return nil, err
	}
	if !p.Target.FromMe {
		return nil, badRequest("only own messages can be edited")
	}
	if err := checkWindow(p.Target.Timestamp, editWindowSec, time.Now(), "the 15 minute edit"); err != nil {
		return nil, err
	}
	if err := checkText(p.Text, true); err != nil {
		return nil, err
	}
	mentions, err := parseUsers(p.Mentions)
	if err != nil {
		return nil, err
	}
	ci, err := buildContextInfo(ContextInput{Chat: chat, Mentions: mentions})
	if err != nil {
		return nil, err
	}
	cli, err := s.sendClient()
	if err != nil {
		return nil, err
	}
	now := time.Now()
	msg := buildEdit(chat, p.Target.ID, editContent(p.Text, p.Type, ci), now)
	return s.send(ctx, cli, chat, msg, "", "")
}

// revokeMessage {target: MessageRef}
func (s *Service) handleRevokeMessage(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Target wajson.MessageRef `json:"target"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	chat, _, err := refJIDs(p.Target)
	if err != nil {
		return nil, err
	}
	if p.Target.FromMe {
		if err := checkWindow(p.Target.Timestamp, revokeWindowSec, time.Now(), "the 48 hour delete"); err != nil {
			return nil, err
		}
	} else if chat.Server != types.GroupServer {
		return nil, badRequest("only own messages can be deleted for everyone in this chat")
	}
	key, err := buildMessageKey(p.Target)
	if err != nil {
		return nil, err
	}
	cli, err := s.sendClient()
	if err != nil {
		return nil, err
	}
	return s.send(ctx, cli, chat, buildRevoke(key), "", "")
}

// forwardMessage {chat, message: Message, id?}
func (s *Service) handleForwardMessage(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Chat    string         `json:"chat"`
		ID      string         `json:"id,omitempty"`
		Message wajson.Message `json:"message"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	chat, err := parseChat(p.Chat)
	if err != nil {
		return nil, err
	}
	if err := checkMessageID(p.ID); err != nil {
		return nil, err
	}
	msg, att, err := buildForward(p.Message, chat)
	if err != nil {
		return nil, err
	}
	cli, err := s.sendClient()
	if err != nil {
		return nil, err
	}
	res, err := s.send(ctx, cli, chat, msg, p.ID, "")
	if err != nil {
		return nil, err
	}
	res.Attachment = att
	return res, nil
}

// pinMessage {target: MessageRef, pin, durationSec?}
func (s *Service) handlePinMessage(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Target      wajson.MessageRef `json:"target"`
		Pin         bool              `json:"pin"`
		DurationSec uint32            `json:"durationSec,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	chat, _, err := refJIDs(p.Target)
	if err != nil {
		return nil, err
	}
	key, err := buildMessageKey(p.Target)
	if err != nil {
		return nil, err
	}
	msg, err := buildPin(key, p.Pin, p.DurationSec, time.Now())
	if err != nil {
		return nil, err
	}
	cli, err := s.sendClient()
	if err != nil {
		return nil, err
	}
	return s.send(ctx, cli, chat, msg, "", "")
}

// setDisappearing {chat?, timerSec, default?}
func (s *Service) handleSetDisappearing(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Chat     string `json:"chat,omitempty"`
		TimerSec uint32 `json:"timerSec"`
		Seconds  uint32 `json:"seconds,omitempty"` // alias
		Default  bool   `json:"default,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	if p.TimerSec == 0 {
		p.TimerSec = p.Seconds
	}
	if !containsUint(disappearingTimers, p.TimerSec) {
		return nil, badRequest("timerSec must be one of %v", disappearingTimers)
	}
	timer := time.Duration(p.TimerSec) * time.Second
	if p.Default {
		cli, err := s.connected()
		if err != nil {
			return nil, err
		}
		if err := cli.SetDefaultDisappearingTimer(ctx, timer); err != nil {
			return nil, ctxErr(ctx, err)
		}
		return empty, nil
	}
	chat, err := parseChat(p.Chat)
	if err != nil {
		return nil, err
	}
	if !isPrivate(chat) && chat.Server != types.GroupServer {
		return nil, badRequest("disappearing messages need a private or group chat")
	}
	cli, err := s.sendClient()
	if err != nil {
		return nil, err
	}
	if err := cli.SetDisappearingTimer(ctx, chat, timer, time.Now()); err != nil {
		return nil, ctxErr(ctx, err)
	}
	return empty, nil
}

// typingState maps the sendTyping params to the library presence.
func typingState(state, media string) (types.ChatPresence, types.ChatPresenceMedia, error) {
	switch state {
	case "composing":
		if media == "audio" {
			return types.ChatPresenceComposing, types.ChatPresenceMediaAudio, nil
		}
		return types.ChatPresenceComposing, types.ChatPresenceMediaText, nil
	case "recording":
		return types.ChatPresenceComposing, types.ChatPresenceMediaAudio, nil
	case "paused":
		return types.ChatPresencePaused, types.ChatPresenceMediaText, nil
	}
	return "", "", badRequest("state must be composing, recording or paused")
}

// sendTyping {chat, state: composing | recording | paused, media?: "audio"}
func (s *Service) handleSendTyping(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Chat  string `json:"chat"`
		State string `json:"state"`
		Media string `json:"media,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	chat, err := parseChat(p.Chat)
	if err != nil {
		return nil, err
	}
	state, media, err := typingState(p.State, p.Media)
	if err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	if err := cli.SendChatPresence(ctx, chat, state, media); err != nil {
		return nil, ctxErr(ctx, err)
	}
	return empty, nil
}

// setPresence {available}
func (s *Service) handleSetPresence(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Available bool `json:"available"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	presence := types.PresenceUnavailable
	if p.Available {
		presence = types.PresenceAvailable
	}
	if err := cli.SendPresence(ctx, presence); err != nil {
		return nil, ctxErr(ctx, err)
	}
	return empty, nil
}

// subscribePresence {jid}
func (s *Service) handleSubscribePresence(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		JID string `json:"jid"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	jid, err := parseUser(p.JID)
	if err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	if err := cli.SubscribePresence(ctx, jid); err != nil {
		return nil, ctxErr(ctx, err)
	}
	return empty, nil
}
