// Package send serves the outgoing methods: messages (sendText, sendMedia,
// sendVoice, react, editMessage, unsendMessage, sendTyping, markRead,
// pinMessage, unpinMessage), thread actions (acceptRequest, deleteChat,
// pinChat, muteChat, blockUser), groups (createGroup, updateGroupTitle,
// updateGroupAvatar, addMembers, removeMember, updateAdmins, leaveGroup) and
// search (getProfile, searchUsers, startChat). See
// docs/bridges/instagram-rpc.md.
//
// Thread ids: Node uses the thread key (the FB id of the thread: the group
// id, or the other user's FB id for a DM). The mutations want the Instagram
// chat id (thread_fbid, equal to the key for groups) or the long Instagram
// thread id (unsend, mark read); both come from Client.FetchThreadID and are
// cached for the process. User ids are FB ids (Participant.id); the member
// and block mutations want Instagram user ids, resolved through
// GetUserForNewDM unless Node passes them (igid / igids).
//
// Handlers follow mautrix-meta pkg/igconnector/handlematrix.go and
// startchat.go (AGPL-3.0, see LICENSE).
package send

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"
	"go.mau.fi/mautrix-meta/pkg/messagix/methods"
	"go.mau.fi/util/jsontime"
	"go.mau.fi/util/ptr"
	"go.mau.fi/util/variationselector"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/app"
	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

// api is the part of *instameow.Client the handlers use (a fake in tests).
type api interface {
	SendMessage(ctx context.Context, req *slidetypes.SendTextRequest) (*slidetypes.SendTextResponse, error)
	SendMedia(ctx context.Context, req *slidetypes.SendMediaRequest) (*slidetypes.SendMediaResponse, error)
	EditMessage(ctx context.Context, req *slidetypes.EditMessageRequest) (*slidetypes.EditMessageResponse, error)
	UnsendMessage(ctx context.Context, req *slidetypes.UnsendMessageRequest) (*slidetypes.UnsendMessageResponse, error)
	SendReaction(ctx context.Context, req *slidetypes.CreateReactionRequest) (*slidetypes.SendReactionResponse, error)
	MarkRead(ctx context.Context, req *slidetypes.MarkReadRequest) (*slidetypes.MarkReadResponse, error)
	MarkReadValidation(ctx context.Context, req *slidetypes.MarkReadRequest) (*slidetypes.MarkReadValidationResponse, error)
	DeleteThread(ctx context.Context, req *slidetypes.DeleteThreadRequest) (*slidetypes.DeleteThreadResponse, error)
	LeaveGroup(ctx context.Context, req *slidetypes.LeaveThreadRequest) (*slidetypes.LeaveThreadResponse, error)
	RemoveMember(ctx context.Context, req *slidetypes.RemoveMemberRequest) (*slidetypes.RemoveMemberResponse, error)
	AddMembers(ctx context.Context, req *slidetypes.AddMembersRequest) (*slidetypes.AddMembersResponse, error)
	AddAdmins(ctx context.Context, req *slidetypes.ModifyAdminsRequest) (*slidetypes.AddAdminsResponse, error)
	RemoveAdmins(ctx context.Context, req *slidetypes.ModifyAdminsRequest) (*slidetypes.RemoveAdminsResponse, error)
	AcceptMessageRequest(ctx context.Context, req *slidetypes.AcceptMessageRequestRequest) (*slidetypes.AcceptMessageRequestResponse, error)
	MuteThread(ctx context.Context, req *slidetypes.MuteThreadRequest) (*slidetypes.MuteThreadResponse, error)
	PinThread(ctx context.Context, req *slidetypes.PinThreadRequest) (*slidetypes.PinThreadResponse, error)
	PinMessage(ctx context.Context, req *slidetypes.PinMessageRequest) (*slidetypes.PinMessageResponse, error)
	UnpinMessage(ctx context.Context, req *slidetypes.PinMessageRequest) (*slidetypes.UnpinMessageResponse, error)
	GetProfile(ctx context.Context, igid string) (*slidetypes.ProfilePageResponse, error)
	GetUserForNewDM(ctx context.Context, fbid int64) (*slidetypes.UserInfoResponse, error)
	SearchUsers(ctx context.Context, query string) (*slidetypes.SearchResponse, error)
	CreateGroup(ctx context.Context, req *slidetypes.CreateGroupRequest) (*slidetypes.CreateGroupResponse, error)
	EditGroupTitle(ctx context.Context, threadID, newTitle string) error
	SetUserBlocked(ctx context.Context, userID string, blocked bool) error
	EditGroupAvatar(ctx context.Context, threadID string, avatar []byte) error
	RemoveGroupAvatar(ctx context.Context, threadID string) error
	SetTyping(ctx context.Context, threadID string, typing bool) error
	FetchThreadID(ctx context.Context, threadFBID int64) (*instameow.ThreadIGIDs, error)
}

var _ api = (*instameow.Client)(nil)

// Timeouts per method class. Node's RPC timeout is 120 s.
const (
	quickTimeout = 30 * time.Second
	callTimeout  = 60 * time.Second
	mediaTimeout = 110 * time.Second

	maxQueryLength = 100
	maxTitleLength = 100
)

// ThreadKey orders per-thread methods (docs/bridges/instagram-rpc.md).
const ThreadKey = "threadId"

// Service holds the send side state of one bridge process.
type Service struct {
	client  func() (api, error)
	ownFBID func() string
	upload  uploader
	log     *redact.Logger
	now     func() time.Time
	newOTID func() int64

	ids   *idCache
	edits *editTracker
}

func newService(client func() (api, error), ownFBID func() string, log *redact.Logger) *Service {
	if log == nil {
		log = redact.NewLogger(nil, "instagram-send")
	}
	return &Service{
		client:  client,
		ownFBID: ownFBID,
		upload:  uploadToMeta,
		log:     log,
		now:     time.Now,
		newOTID: methods.GenerateEpochID,
		ids:     newIDCache(),
		edits:   newEditTracker(),
	}
}

// Register adds the send, thread, group and search methods to srv.
func Register(srv *rpc.Server, a *app.App) {
	s := newService(func() (api, error) {
		c, err := a.Client()
		if err != nil {
			return nil, err
		}
		return c, nil
	}, a.OwnFBID, a.Log())
	for _, m := range s.methods() {
		opts := []rpc.Option{rpc.Timeout(m.timeout)}
		if m.ordered {
			opts = append(opts, rpc.Ordered(rpc.KeyField(ThreadKey)))
		}
		srv.Register(m.name, m.handler, opts...)
	}
}

type methodSpec struct {
	name    string
	handler rpc.Handler
	ordered bool // ordering key = threadId
	timeout time.Duration
}

func (s *Service) methods() []methodSpec {
	return []methodSpec{
		{"sendText", s.sendText, true, callTimeout},
		{"sendMedia", s.sendMedia, true, mediaTimeout},
		{"sendVoice", s.sendVoice, true, mediaTimeout},
		{"react", s.react, true, callTimeout},
		{"editMessage", s.editMessage, true, callTimeout},
		{"unsendMessage", s.unsendMessage, true, callTimeout},
		{"sendTyping", s.sendTyping, false, quickTimeout},
		{"markRead", s.markRead, true, quickTimeout},
		{"pinMessage", s.pinMessage, true, callTimeout},
		{"unpinMessage", s.unpinMessage, true, callTimeout},
		{"acceptRequest", s.acceptRequest, true, callTimeout},
		{"deleteChat", s.deleteChat, true, callTimeout},
		{"pinChat", s.pinChat, true, callTimeout},
		{"muteChat", s.muteChat, true, callTimeout},
		{"blockUser", s.blockUser, false, callTimeout},
		{"getProfile", s.getProfile, false, callTimeout},
		{"searchUsers", s.searchUsers, false, callTimeout},
		{"startChat", s.startChat, false, callTimeout},
		{"createGroup", s.createGroup, false, callTimeout},
		{"updateGroupTitle", s.updateGroupTitle, true, callTimeout},
		{"updateGroupAvatar", s.updateGroupAvatar, true, mediaTimeout},
		{"addMembers", s.addMembers, true, callTimeout},
		{"removeMember", s.removeMember, true, callTimeout},
		{"updateAdmins", s.updateAdmins, true, callTimeout},
		{"leaveGroup", s.leaveGroup, true, callTimeout},
	}
}

func decode[T any](params json.RawMessage) (T, error) {
	var p T
	err := rpc.Decode(params, &p)
	return p, err
}

// SendResult answers sendText / sendMedia / sendVoice. It comes before the
// echo message event; Node matches the echo by otid.
type SendResult struct {
	MessageID string `json:"messageId,omitempty"`
	OTID      string `json:"otid"`
	Timestamp int64  `json:"timestamp"`
}

func (s *Service) sentResult(msg slidetypes.SentMessage, otid string) SendResult {
	id := msg.ID
	if id == "" {
		id = msg.MessageID
	}
	ts := msg.TimestampMS.UnixMilli()
	if msg.TimestampMS.IsZero() || ts <= 0 {
		ts = s.now().UnixMilli()
	}
	s.edits.recordSent(id, time.UnixMilli(ts))
	return SendResult{MessageID: id, OTID: otid, Timestamp: ts}
}

var empty = struct{}{}

// resolveThread returns the Instagram ids of a thread key; needLong also
// requires the long id. Errors are raw (ErrThreadNotFound stays matchable).
func (s *Service) resolveThread(ctx context.Context, cli api, key string, needLong bool) (threadIDs, error) {
	if ids, ok := s.ids.thread(key); ok && (!needLong || ids.long != "") {
		return ids, nil
	}
	n, err := parseID("threadId", key)
	if err != nil {
		return threadIDs{}, err
	}
	res, err := cli.FetchThreadID(ctx, n)
	if err != nil {
		return threadIDs{}, err
	}
	if res == nil || res.ShortID == "" {
		return threadIDs{}, instameow.ErrThreadNotFound
	}
	ids := threadIDs{chat: res.ShortID, long: res.LongID}
	s.ids.putThread(key, ids)
	return ids, nil
}

// threadFor gets the client and the thread ids with mapped errors.
func (s *Service) threadFor(ctx context.Context, key string, needLong bool) (api, threadIDs, error) {
	if err := checkID("threadId", key); err != nil {
		return nil, threadIDs{}, err
	}
	cli, err := s.client()
	if err != nil {
		return nil, threadIDs{}, err
	}
	ids, err := s.resolveThread(ctx, cli, key, needLong)
	if err != nil {
		return nil, threadIDs{}, app.MapError(err)
	}
	if needLong && ids.long == "" {
		return nil, threadIDs{}, rpc.Errorf(rpc.CodeNotFound, "Instagram thread id is not available")
	}
	return cli, ids, nil
}

// userIGID resolves a user FB id to the Instagram user id.
func (s *Service) userIGID(ctx context.Context, cli api, fbid string) (string, error) {
	if igid := s.ids.user(fbid); igid != "" {
		return igid, nil
	}
	n, err := parseID("userId", fbid)
	if err != nil {
		return "", err
	}
	resp, err := cli.GetUserForNewDM(ctx, n)
	if err != nil {
		return "", app.MapError(err)
	}
	if resp == nil || resp.Data == nil {
		return "", rpc.Errorf(rpc.CodeNotFound, "Instagram user not found")
	}
	igid := userIGIDOf(resp.Data)
	if igid == "" {
		return "", rpc.Errorf(rpc.CodeNotFound, "Instagram user id is not available")
	}
	s.ids.putUser(fbid, igid)
	return igid, nil
}

// userIGIDs maps FB ids to Instagram ids; known[i] (when given) wins.
func (s *Service) userIGIDs(ctx context.Context, cli api, fbids, known []string) ([]string, error) {
	if len(known) > 0 && len(known) != len(fbids) {
		return nil, badRequest("igids must have one entry per userIds entry")
	}
	out := make([]string, len(fbids))
	for i, fbid := range fbids {
		if len(known) > 0 && known[i] != "" {
			if err := checkID("igids["+strconv.Itoa(i)+"]", known[i]); err != nil {
				return nil, err
			}
			s.ids.putUser(fbid, known[i])
			out[i] = known[i]
			continue
		}
		igid, err := s.userIGID(ctx, cli, fbid)
		if err != nil {
			return nil, err
		}
		out[i] = igid
	}
	return out, nil
}

func userIGIDOf(u *slidetypes.User) string {
	if u == nil {
		return ""
	}
	if isDigits(u.ID) {
		return u.ID
	}
	if isDigits(u.PK) {
		return u.PK
	}
	return ""
}

func (s *Service) participantOf(u *slidetypes.User) igjson.Participant {
	p := igjson.Participant{
		IGID:       userIGIDOf(u),
		Username:   u.Username,
		FullName:   u.FullName,
		AvatarURL:  u.ProfilePicURL,
		IsVerified: u.IsVerified,
	}
	if u.InteropMessagingUserFBID != 0 {
		p.ID = strconv.FormatInt(u.InteropMessagingUserFBID, 10)
		p.IsSelf = p.ID == s.ownFBID()
	}
	return p
}

// ---- messages ----

type sendTextParams struct {
	ThreadID string         `json:"threadId"`
	Text     string         `json:"text"`
	ReplyTo  string         `json:"replyTo"`
	Mentions []MentionParam `json:"mentions"`
	OTID     string         `json:"otid"`
}

func (s *Service) sendText(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[sendTextParams](params)
	if err != nil {
		return nil, err
	}
	if err := checkID("threadId", p.ThreadID); err != nil {
		return nil, err
	}
	if err := checkText(p.Text); err != nil {
		return nil, err
	}
	otid, err := resolveOTID(p.OTID, s.newOTID)
	if err != nil {
		return nil, err
	}
	cli, err := s.client()
	if err != nil {
		return nil, err
	}
	var target textTarget
	ids, err := s.resolveThread(ctx, cli, p.ThreadID, false)
	switch {
	case err == nil:
		target.chatID = ids.chat
	case errors.Is(err, instameow.ErrThreadNotFound):
		// A DM that has no Instagram chat yet: send to the user directly
		// (igconv.ToInstagram does the same).
		target.recipient = p.ThreadID
	default:
		return nil, app.MapError(err)
	}
	req, err := buildTextRequest(target, p.Text, otid, p.ReplyTo, p.Mentions)
	if err != nil {
		return nil, err
	}
	resp, err := cli.SendMessage(ctx, req)
	if err != nil {
		return nil, app.MapError(err)
	}
	return s.sentResult(resp.GetMessage(), otid), nil
}

type sendMediaParams struct {
	ThreadID   string    `json:"threadId"`
	Path       string    `json:"path"`
	Mime       string    `json:"mime"`
	Kind       string    `json:"kind"`
	ReplyTo    string    `json:"replyTo"`
	OTID       string    `json:"otid"`
	DurationMs int64     `json:"durationMs"`
	Waveform   []float64 `json:"waveform"`
}

func (s *Service) sendMedia(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[sendMediaParams](params)
	if err != nil {
		return nil, err
	}
	switch p.Kind {
	case "", KindImage, KindVideo, KindGIF, KindAudio, KindSticker:
	default:
		return nil, badRequest("kind must be image, video, gif, audio or sticker")
	}
	return s.sendFile(ctx, p, false)
}

func (s *Service) sendVoice(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[sendMediaParams](params)
	if err != nil {
		return nil, err
	}
	p.Kind = KindVoice
	return s.sendFile(ctx, p, true)
}

func (s *Service) sendFile(ctx context.Context, p sendMediaParams, voice bool) (any, error) {
	threadKey, err := parseID("threadId", p.ThreadID)
	if err != nil {
		return nil, err
	}
	file, err := checkMediaFile(p.Path, p.Mime, p.Kind)
	if err != nil {
		return nil, err
	}
	otid, err := resolveOTID(p.OTID, s.newOTID)
	if err != nil {
		return nil, err
	}
	cli, ids, err := s.threadFor(ctx, p.ThreadID, false)
	if err != nil {
		return nil, err
	}
	spec := uploadSpec{File: file, Voice: voice}
	if voice {
		spec.Waveform = waveform(p.Waveform)
	}
	attachmentID, err := s.upload(ctx, cli, threadKey, spec)
	if err != nil {
		return nil, app.MapError(err)
	}
	req := &slidetypes.SendMediaRequest{
		AttachmentFBID:     strconv.FormatInt(attachmentID, 10),
		ThreadID:           ids.chat,
		OfflineThreadingID: otid,
	}
	if p.ReplyTo != "" {
		req.ReplyToMessageID = ptr.Ptr(p.ReplyTo)
	}
	resp, err := cli.SendMedia(ctx, req)
	if err != nil {
		return nil, app.MapError(err)
	}
	return s.sentResult(resp.GetMessage(), otid), nil
}

type reactParams struct {
	ThreadID  string `json:"threadId"`
	MessageID string `json:"messageId"`
	Emoji     string `json:"emoji"`
	// Previous is the emoji being removed (emoji ""), when Node knows it.
	Previous string `json:"previous"`
}

func buildReaction(chatID, messageID, emoji, previous string) (*slidetypes.CreateReactionRequest, error) {
	if err := checkMessageID(messageID); err != nil {
		return nil, err
	}
	input := slidetypes.ReactionInput{MessageID: messageID, ThreadID: chatID, ReactionStatus: slidetypes.ReactionStatusCreated}
	if emoji == "" {
		input.ReactionStatus = slidetypes.ReactionStatusDeleted
		input.Emoji = variationselector.Remove(previous)
	} else {
		if utf8.RuneCountInString(emoji) > 16 {
			return nil, badRequest("emoji must be a single emoji")
		}
		input.Emoji = variationselector.Remove(emoji)
	}
	return &slidetypes.CreateReactionRequest{Input: input}, nil
}

func (s *Service) react(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[reactParams](params)
	if err != nil {
		return nil, err
	}
	if err := checkMessageID(p.MessageID); err != nil {
		return nil, err
	}
	cli, ids, err := s.threadFor(ctx, p.ThreadID, false)
	if err != nil {
		return nil, err
	}
	req, err := buildReaction(ids.chat, p.MessageID, p.Emoji, p.Previous)
	if err != nil {
		return nil, err
	}
	resp, err := cli.SendReaction(ctx, req)
	if err != nil {
		return nil, app.MapError(err)
	}
	out := map[string]any{}
	if resp != nil && p.Emoji != "" {
		own, _ := strconv.ParseInt(s.ownFBID(), 10, 64)
		for _, r := range resp.Message.Reactions {
			if own != 0 &&r.SenderFBID == own && !r.ReactionTimestampMS.IsZero() {
				out["timestamp"] = r.ReactionTimestampMS.UnixMilli()
				break
			}
		}
	}
	return out, nil
}

type editParams struct {
	ThreadID  string `json:"threadId"`
	MessageID string `json:"messageId"`
	Text      string `json:"text"`
	// SentAt (unix ms) and EditCount let Node pass what it knows about
	// messages sent before this process started.
	SentAt    int64 `json:"sentAt"`
	EditCount int   `json:"editCount"`
}

func (s *Service) editMessage(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[editParams](params)
	if err != nil {
		return nil, err
	}
	if err := checkMessageID(p.MessageID); err != nil {
		return nil, err
	}
	if err := checkText(p.Text); err != nil {
		return nil, err
	}
	if err := s.edits.check(p.MessageID, p.SentAt, p.EditCount, s.now()); err != nil {
		return nil, err
	}
	cli, ids, err := s.threadFor(ctx, p.ThreadID, false)
	if err != nil {
		return nil, err
	}
	_, err = cli.EditMessage(ctx, &slidetypes.EditMessageRequest{
		ThreadID:           ids.chat,
		TargetItemID:       "",
		Body:               slidetypes.SensitiveString{Value: p.Text},
		OfflineThreadingID: strconv.FormatInt(s.newOTID(), 10),
		TargetMessageID:    p.MessageID,
	})
	if err != nil {
		return nil, app.MapError(err)
	}
	s.edits.recordEdit(p.MessageID, p.SentAt, p.EditCount)
	return empty, nil
}

type unsendParams struct {
	ThreadID  string `json:"threadId"`
	MessageID string `json:"messageId"`
	// SenderID / IsSelf, when given, let the bridge refuse other people's
	// messages without a round trip.
	SenderID string `json:"senderId"`
	IsSelf   *bool  `json:"isSelf"`
}

func (s *Service) checkOwn(p unsendParams) error {
	if p.IsSelf != nil && !*p.IsSelf {
		return badRequest("only your own messages can be unsent")
	}
	if own := s.ownFBID(); p.SenderID != "" && own != "" && p.SenderID != own {
		return badRequest("only your own messages can be unsent")
	}
	return nil
}

func (s *Service) unsendMessage(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[unsendParams](params)
	if err != nil {
		return nil, err
	}
	if err := checkMessageID(p.MessageID); err != nil {
		return nil, err
	}
	if err := s.checkOwn(p); err != nil {
		return nil, err
	}
	cli, ids, err := s.threadFor(ctx, p.ThreadID, true)
	if err != nil {
		return nil, err
	}
	resp, err := cli.UnsendMessage(ctx, &slidetypes.UnsendMessageRequest{
		MessageID: p.MessageID,
		SendData:  slidetypes.SendData{ThreadID: ids.long},
	})
	if err != nil {
		return nil, app.MapError(err)
	}
	if resp != nil && !resp.DirectUnsendMessage {
		return nil, badRequest("Instagram refused to unsend this message (only your own messages can be unsent)")
	}
	return empty, nil
}

type typingParams struct {
	ThreadID string `json:"threadId"`
	Typing   bool   `json:"typing"`
}

func (s *Service) sendTyping(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[typingParams](params)
	if err != nil {
		return nil, err
	}
	cli, ids, err := s.threadFor(ctx, p.ThreadID, false)
	if err != nil {
		return nil, err
	}
	if err := cli.SetTyping(ctx, ids.chat, p.Typing); err != nil {
		return nil, app.MapError(err)
	}
	return empty, nil
}

type markReadParams struct {
	ThreadID  string `json:"threadId"`
	MessageID string `json:"messageId"`
	Timestamp int64  `json:"timestamp"`
}

func buildMarkRead(longID, messageID string, timestamp int64) (*slidetypes.MarkReadRequest, *slidetypes.MarkReadRequest) {
	first := &slidetypes.MarkReadRequest{
		Metadata: slidetypes.MarkReadMetadata{IGThreadIGID: longID},
		Data:     slidetypes.MarkReadData{MessageID: messageID, ItemID: ptr.Ptr("")},
	}
	if timestamp <= 0 {
		return first, nil
	}
	validation := &slidetypes.MarkReadRequest{
		Metadata: slidetypes.MarkReadMetadata{IGThreadIGID: longID},
		Data: slidetypes.MarkReadData{
			MessageID:          messageID,
			MessageTimestampMS: jsontime.UnixMilliString{Time: time.UnixMilli(timestamp)},
		},
	}
	return first, validation
}

func (s *Service) markRead(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[markReadParams](params)
	if err != nil {
		return nil, err
	}
	if p.MessageID == "" {
		return nil, badRequest("messageId of the last read message is required")
	}
	cli, ids, err := s.threadFor(ctx, p.ThreadID, true)
	if err != nil {
		return nil, err
	}
	first, validation := buildMarkRead(ids.long, p.MessageID, p.Timestamp)
	if _, err := cli.MarkRead(ctx, first); err != nil {
		return nil, app.MapError(err)
	}
	if validation != nil {
		if _, err := cli.MarkReadValidation(ctx, validation); err != nil {
			return nil, app.MapError(err)
		}
	}
	return empty, nil
}

type pinMessageParams struct {
	ThreadID      string `json:"threadId"`
	MessageID     string `json:"messageId"`
	ReplaceOldest bool   `json:"replaceOldest"`
}

func (s *Service) pinMessage(ctx context.Context, params json.RawMessage) (any, error) {
	return s.setMessagePin(ctx, params, true)
}

func (s *Service) unpinMessage(ctx context.Context, params json.RawMessage) (any, error) {
	return s.setMessagePin(ctx, params, false)
}

func (s *Service) setMessagePin(ctx context.Context, params json.RawMessage, pin bool) (any, error) {
	p, err := decode[pinMessageParams](params)
	if err != nil {
		return nil, err
	}
	if err := checkMessageID(p.MessageID); err != nil {
		return nil, err
	}
	cli, ids, err := s.threadFor(ctx, p.ThreadID, false)
	if err != nil {
		return nil, err
	}
	req := &slidetypes.PinMessageRequest{ThreadID: ids.chat, MessageID: p.MessageID}
	if pin {
		if p.ReplaceOldest {
			req.ShouldReplaceOldestPin = ptr.Ptr(true)
		}
		_, err = cli.PinMessage(ctx, req)
	} else {
		_, err = cli.UnpinMessage(ctx, req)
	}
	if err != nil {
		return nil, app.MapError(err)
	}
	return empty, nil
}

// ---- threads ----

type threadParams struct {
	ThreadID string `json:"threadId"`
}

func (s *Service) acceptRequest(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[threadParams](params)
	if err != nil {
		return nil, err
	}
	cli, ids, err := s.threadFor(ctx, p.ThreadID, false)
	if err != nil {
		return nil, err
	}
	resp, err := cli.AcceptMessageRequest(ctx, &slidetypes.AcceptMessageRequestRequest{
		ThreadID:           ids.chat,
		OfflineThreadingID: strconv.FormatInt(s.newOTID(), 10),
	})
	if err != nil {
		return nil, app.MapError(err)
	}
	out := map[string]any{}
	if resp != nil && resp.Data.Folder != "" {
		out["folder"] = resp.Data.Folder
	}
	return out, nil
}

type deleteChatParams struct {
	ThreadID string `json:"threadId"`
	// MarkSpam moves future requests from this sender to spam (decline).
	MarkSpam bool `json:"markSpam"`
}

func (s *Service) deleteChat(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[deleteChatParams](params)
	if err != nil {
		return nil, err
	}
	if err := checkID("threadId", p.ThreadID); err != nil {
		return nil, err
	}
	cli, err := s.client()
	if err != nil {
		return nil, err
	}
	ids, err := s.resolveThread(ctx, cli, p.ThreadID, false)
	if errors.Is(err, instameow.ErrThreadNotFound) {
		// Nothing left on Instagram (igconnector ignores this too).
		return empty, nil
	} else if err != nil {
		return nil, app.MapError(err)
	}
	_, err = cli.DeleteThread(ctx, &slidetypes.DeleteThreadRequest{ThreadID: ids.chat, MarkAsSpam: p.MarkSpam})
	if err != nil {
		return nil, app.MapError(err)
	}
	s.ids.dropThread(p.ThreadID)
	return empty, nil
}

type pinChatParams struct {
	ThreadID string `json:"threadId"`
	Pinned   bool   `json:"pinned"`
}

func (s *Service) pinChat(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[pinChatParams](params)
	if err != nil {
		return nil, err
	}
	cli, ids, err := s.threadFor(ctx, p.ThreadID, false)
	if err != nil {
		return nil, err
	}
	if _, err := cli.PinThread(ctx, &slidetypes.PinThreadRequest{ThreadID: ids.chat, Pin: p.Pinned}); err != nil {
		return nil, app.MapError(err)
	}
	return empty, nil
}

type muteParams struct {
	ThreadID   string `json:"threadId"`
	MutedUntil *int64 `json:"mutedUntil"`
	Until      *int64 `json:"until"`
}

func (s *Service) muteChat(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[muteParams](params)
	if err != nil {
		return nil, err
	}
	until := p.MutedUntil
	if until == nil {
		until = p.Until
	}
	if until == nil {
		return nil, badRequest("mutedUntil is required (0 unmute, -1 forever, else unix ms)")
	}
	seconds, err := muteSeconds(*until, s.now())
	if err != nil {
		return nil, err
	}
	cli, ids, err := s.threadFor(ctx, p.ThreadID, false)
	if err != nil {
		return nil, err
	}
	_, err = cli.MuteThread(ctx, &slidetypes.MuteThreadRequest{
		ThreadID:           ids.chat,
		MuteSeconds:        seconds,
		OfflineThreadingID: strconv.FormatInt(s.newOTID(), 10),
	})
	if err != nil {
		return nil, app.MapError(err)
	}
	return empty, nil
}

type blockParams struct {
	UserID  string `json:"userId"`
	IGID    string `json:"igid"`
	Blocked *bool  `json:"blocked"`
	Block   *bool  `json:"block"`
}

func (s *Service) blockUser(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[blockParams](params)
	if err != nil {
		return nil, err
	}
	blocked := p.Blocked
	if blocked == nil {
		blocked = p.Block
	}
	if blocked == nil {
		return nil, badRequest("blocked is required")
	}
	if p.IGID == "" {
		if err := checkID("userId", p.UserID); err != nil {
			return nil, err
		}
	} else if err := checkID("igid", p.IGID); err != nil {
		return nil, err
	}
	cli, err := s.client()
	if err != nil {
		return nil, err
	}
	igid := p.IGID
	if igid == "" {
		if igid, err = s.userIGID(ctx, cli, p.UserID); err != nil {
			return nil, err
		}
	}
	if err := cli.SetUserBlocked(ctx, igid, *blocked); err != nil {
		return nil, app.MapError(err)
	}
	return empty, nil
}

// ---- search and profiles ----

type profileParams struct {
	IGID string `json:"igid"`
}

// ProfileResult answers getProfile.
type ProfileResult struct {
	Participant igjson.Participant `json:"participant"`
	Biography   string             `json:"biography,omitempty"`
	ExternalURL string             `json:"externalUrl,omitempty"`
	Followers   *int64             `json:"followers,omitempty"`
	Following   *int64             `json:"following,omitempty"`
}

func extraString(m map[string]any, key string) string {
	if v, ok := m[key].(string); ok {
		return v
	}
	return ""
}

func extraCount(m map[string]any, key string) *int64 {
	switch v := m[key].(type) {
	case float64:
		n := int64(v)
		return &n
	case json.Number:
		if n, err := v.Int64(); err == nil {
			return &n
		}
	case map[string]any: // {"count": n} in some GraphQL shapes
		return extraCount(v, "count")
	}
	return nil
}

func (s *Service) getProfile(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[profileParams](params)
	if err != nil {
		return nil, err
	}
	if err := checkID("igid", p.IGID); err != nil {
		return nil, err
	}
	cli, err := s.client()
	if err != nil {
		return nil, err
	}
	resp, err := cli.GetProfile(ctx, p.IGID)
	if err != nil {
		return nil, app.MapError(err)
	}
	if resp == nil || resp.User == nil {
		return nil, rpc.Errorf(rpc.CodeNotFound, "Instagram user not found")
	}
	out := ProfileResult{Participant: s.participantOf(resp.User)}
	if out.Participant.IGID == "" {
		out.Participant.IGID = p.IGID
	}
	s.ids.putUser(out.Participant.ID, out.Participant.IGID)
	extra := resp.User.Unrecognized
	out.Biography = extraString(extra, "biography")
	out.ExternalURL = extraString(extra, "external_url")
	out.Followers = extraCount(extra, "follower_count")
	if out.Followers == nil {
		out.Followers = extraCount(extra, "edge_followed_by")
	}
	out.Following = extraCount(extra, "following_count")
	if out.Following == nil {
		out.Following = extraCount(extra, "edge_follow")
	}
	if v, ok := extra["is_private"].(bool); ok {
		out.Participant.IsPrivate = v
	}
	return out, nil
}

type searchParams struct {
	Query string `json:"query"`
}

func checkQuery(q string) (string, error) {
	q = strings.TrimSpace(q)
	if q == "" {
		return "", badRequest("query is empty")
	}
	if utf8.RuneCountInString(q) > maxQueryLength {
		return "", badRequest("query is longer than %d characters", maxQueryLength)
	}
	return q, nil
}

func (s *Service) searchResults(resp *slidetypes.SearchResponse) []igjson.Participant {
	users := make([]igjson.Participant, 0)
	if resp == nil {
		return users
	}
	own := s.ownFBID()
	for _, r := range resp.Data.Results {
		if r == nil || r.InteropMessagingUserFBID == 0 {
			continue // cannot be messaged
		}
		p := igjson.Participant{
			ID:         strconv.FormatInt(r.InteropMessagingUserFBID, 10),
			Username:   r.Username,
			FullName:   r.FullName,
			AvatarURL:  r.ProfilePicURL,
			IsVerified: r.IsVerified,
		}
		if isDigits(r.PK) {
			p.IGID = r.PK
			s.ids.putUser(p.ID, p.IGID)
		}
		p.IsSelf = own != "" && p.ID == own
		users = append(users, p)
	}
	return users
}

func (s *Service) searchUsers(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[searchParams](params)
	if err != nil {
		return nil, err
	}
	q, err := checkQuery(p.Query)
	if err != nil {
		return nil, err
	}
	cli, err := s.client()
	if err != nil {
		return nil, err
	}
	resp, err := cli.SearchUsers(ctx, q)
	if err != nil {
		return nil, app.MapError(err)
	}
	return map[string]any{"users": s.searchResults(resp)}, nil
}

type startChatParams struct {
	UserID   string `json:"userId"`
	Username string `json:"username"`
}

// ThreadResult answers startChat / createGroup.
type ThreadResult struct {
	Thread igjson.Thread `json:"thread"`
}

func normalizeUsername(u string) string {
	return strings.ToLower(strings.TrimPrefix(strings.TrimSpace(u), "@"))
}

func (s *Service) startChat(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[startChatParams](params)
	if err != nil {
		return nil, err
	}
	if p.UserID == "" && normalizeUsername(p.Username) == "" {
		return nil, badRequest("userId or username is required")
	}
	if p.UserID != "" {
		if _, err := parseID("userId", p.UserID); err != nil {
			return nil, err
		}
	}
	cli, err := s.client()
	if err != nil {
		return nil, err
	}
	var user *igjson.Participant
	if p.UserID == "" {
		want := normalizeUsername(p.Username)
		resp, err := cli.SearchUsers(ctx, want)
		if err != nil {
			return nil, app.MapError(err)
		}
		for _, candidate := range s.searchResults(resp) {
			if strings.ToLower(candidate.Username) == want {
				c := candidate
				user = &c
				break
			}
		}
		if user == nil {
			return nil, rpc.Errorf(rpc.CodeNotFound, "no Instagram user named @%s", want)
		}
		p.UserID = user.ID
	}
	fbid, _ := strconv.ParseInt(p.UserID, 10, 64)
	if user == nil {
		// Best effort: the chat opens without a name when this fails.
		if resp, err := cli.GetUserForNewDM(ctx, fbid); err == nil && resp != nil && resp.Data != nil {
			u := s.participantOf(resp.Data)
			if u.ID == "" {
				u.ID = p.UserID
			}
			s.ids.putUser(u.ID, u.IGID)
			user = &u
		} else if err != nil {
			s.log.Debugf("startChat: user info lookup failed: %v", err)
		}
	}
	thread := igjson.Thread{ID: p.UserID, Folder: igjson.FolderInbox, CanReply: true}
	if user != nil {
		thread.Name = user.FullName
		if thread.Name == "" {
			thread.Name = user.Username
		}
		thread.AvatarURL = user.AvatarURL
		thread.Participants = []igjson.Participant{*user}
	}
	ids, err := s.resolveThread(ctx, cli, p.UserID, false)
	switch {
	case err == nil:
		thread.IGThreadID = ids.long
	case errors.Is(err, instameow.ErrThreadNotFound):
		// No chat yet: the first sendText creates it (recipient send).
	default:
		return nil, app.MapError(err)
	}
	return ThreadResult{Thread: thread}, nil
}

// ---- groups ----

type createGroupParams struct {
	UserIDs []string `json:"userIds"`
	Name    string   `json:"name"`
	Title   string   `json:"title"`
}

func checkTitle(name string) (string, error) {
	name = strings.TrimSpace(name)
	if utf8.RuneCountInString(name) > maxTitleLength {
		return "", badRequest("group name is longer than %d characters", maxTitleLength)
	}
	return name, nil
}

func (s *Service) createGroup(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[createGroupParams](params)
	if err != nil {
		return nil, err
	}
	if err := checkUserIDs(p.UserIDs, app.GroupMinMembers, app.GroupMaxMembers); err != nil {
		return nil, err
	}
	if p.Name == "" {
		p.Name = p.Title
	}
	name, err := checkTitle(p.Name)
	if err != nil {
		return nil, err
	}
	cli, err := s.client()
	if err != nil {
		return nil, err
	}
	resp, err := cli.CreateGroup(ctx, &slidetypes.CreateGroupRequest{
		RecipientFBIDs:     append([]string(nil), p.UserIDs...),
		OfflineThreadingID: strconv.FormatInt(s.newOTID(), 10),
	})
	if err != nil {
		return nil, app.MapError(err)
	}
	if resp == nil || !isDigits(resp.Data.ID) {
		return nil, rpc.Errorf(rpc.CodeNetwork, "Instagram did not return the new group")
	}
	id := resp.Data.ID
	// For groups the Instagram chat id equals the thread key.
	s.ids.putThread(id, threadIDs{chat: id})
	thread := igjson.Thread{ID: id, IsGroup: true, Folder: igjson.FolderInbox, CanReply: true}
	if resp.Data.Thread != nil && resp.Data.Thread.Folder != "" {
		thread.Folder = folderOf(resp.Data.Thread.Folder)
	}
	for _, uid := range p.UserIDs {
		thread.Participants = append(thread.Participants, igjson.Participant{ID: uid, IGID: s.ids.user(uid)})
	}
	if own := s.ownFBID(); own != "" {
		thread.Participants = append(thread.Participants, igjson.Participant{ID: own, IsSelf: true, IsAdmin: true})
		thread.AdminIDs = []string{own}
	}
	if name != "" {
		if err := cli.EditGroupTitle(ctx, id, name); err != nil {
			// The group exists; Node can rename it again.
			s.log.Warnf("createGroup: naming the new group failed: %v", app.MapError(err))
		} else {
			thread.Name = name
		}
	}
	return ThreadResult{Thread: thread}, nil
}

// folderOf maps an Instagram folder name to the contract folder.
func folderOf(folder string) string {
	switch strings.ToUpper(folder) {
	case "OTHER", "PENDING":
		return igjson.FolderPending
	case "GENERAL":
		return igjson.FolderGeneral
	case "HIDDEN", "SPAM":
		return igjson.FolderHidden
	default:
		return igjson.FolderInbox
	}
}

type groupTitleParams struct {
	ThreadID string `json:"threadId"`
	Name     string `json:"name"`
	Title    string `json:"title"`
}

func (s *Service) groupClient(threadID string) (api, error) {
	if err := checkID("threadId", threadID); err != nil {
		return nil, err
	}
	return s.client()
}

func (s *Service) updateGroupTitle(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[groupTitleParams](params)
	if err != nil {
		return nil, err
	}
	if p.Name == "" {
		p.Name = p.Title
	}
	name, err := checkTitle(p.Name)
	if err != nil {
		return nil, err
	}
	if name == "" {
		return nil, badRequest("name is empty")
	}
	cli, err := s.groupClient(p.ThreadID)
	if err != nil {
		return nil, err
	}
	if err := cli.EditGroupTitle(ctx, p.ThreadID, name); err != nil {
		return nil, app.MapError(err)
	}
	return empty, nil
}

type groupAvatarParams struct {
	ThreadID string `json:"threadId"`
	Path     string `json:"path"`
}

func checkAvatarFile(path string) (*mediaFile, error) {
	file, err := checkMediaFile(path, "", KindImage)
	if err != nil {
		return nil, err
	}
	if file.Mime != "image/jpeg" && file.Mime != "image/png" {
		return nil, rpc.Errorf(rpc.CodeFileInvalid, "group photo must be JPEG or PNG")
	}
	return file, nil
}

func (s *Service) updateGroupAvatar(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[groupAvatarParams](params)
	if err != nil {
		return nil, err
	}
	var data []byte
	if p.Path != "" {
		file, err := checkAvatarFile(p.Path)
		if err != nil {
			return nil, err
		}
		if data, err = os.ReadFile(file.Path); err != nil {
			return nil, rpc.Errorf(rpc.CodeFileInvalid, "file cannot be read")
		}
	}
	cli, err := s.groupClient(p.ThreadID)
	if err != nil {
		return nil, err
	}
	if data == nil {
		err = cli.RemoveGroupAvatar(ctx, p.ThreadID)
	} else {
		err = cli.EditGroupAvatar(ctx, p.ThreadID, data)
	}
	if err != nil {
		return nil, app.MapError(err)
	}
	return empty, nil
}

type membersParams struct {
	ThreadID string   `json:"threadId"`
	UserIDs  []string `json:"userIds"`
	IGIDs    []string `json:"igids"`
	Admin    bool     `json:"admin"`
}

func (s *Service) addMembers(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[membersParams](params)
	if err != nil {
		return nil, err
	}
	if err := checkUserIDs(p.UserIDs, 1, app.GroupMaxMembers); err != nil {
		return nil, err
	}
	cli, err := s.groupClient(p.ThreadID)
	if err != nil {
		return nil, err
	}
	igids, err := s.userIGIDs(ctx, cli, p.UserIDs, p.IGIDs)
	if err != nil {
		return nil, err
	}
	if _, err := cli.AddMembers(ctx, slidetypes.MakeAddMembersRequest(p.ThreadID, igids...)); err != nil {
		return nil, app.MapError(err)
	}
	return empty, nil
}

type removeMemberParams struct {
	ThreadID string `json:"threadId"`
	UserID   string `json:"userId"`
	IGID     string `json:"igid"`
}

func (s *Service) removeMember(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[removeMemberParams](params)
	if err != nil {
		return nil, err
	}
	if err := checkID("userId", p.UserID); err != nil {
		return nil, err
	}
	if own := s.ownFBID(); own != "" && p.UserID == own {
		return nil, badRequest("use leaveGroup to leave the group")
	}
	cli, err := s.groupClient(p.ThreadID)
	if err != nil {
		return nil, err
	}
	var known []string
	if p.IGID != "" {
		known = []string{p.IGID}
	}
	igids, err := s.userIGIDs(ctx, cli, []string{p.UserID}, known)
	if err != nil {
		return nil, err
	}
	if _, err := cli.RemoveMember(ctx, &slidetypes.RemoveMemberRequest{ThreadID: p.ThreadID, UserIGID: igids[0]}); err != nil {
		return nil, app.MapError(err)
	}
	return empty, nil
}

func (s *Service) updateAdmins(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[membersParams](params)
	if err != nil {
		return nil, err
	}
	if err := checkUserIDs(p.UserIDs, 1, app.GroupMaxMembers); err != nil {
		return nil, err
	}
	cli, err := s.groupClient(p.ThreadID)
	if err != nil {
		return nil, err
	}
	igids, err := s.userIGIDs(ctx, cli, p.UserIDs, p.IGIDs)
	if err != nil {
		return nil, err
	}
	req := &slidetypes.ModifyAdminsRequest{ThreadID: p.ThreadID, UserIGIDs: igids}
	if p.Admin {
		_, err = cli.AddAdmins(ctx, req)
	} else {
		_, err = cli.RemoveAdmins(ctx, req)
	}
	if err != nil {
		return nil, app.MapError(err)
	}
	return empty, nil
}

func (s *Service) leaveGroup(ctx context.Context, params json.RawMessage) (any, error) {
	p, err := decode[threadParams](params)
	if err != nil {
		return nil, err
	}
	cli, err := s.groupClient(p.ThreadID)
	if err != nil {
		return nil, err
	}
	if _, err := cli.LeaveGroup(ctx, &slidetypes.LeaveThreadRequest{ThreadID: p.ThreadID}); err != nil {
		return nil, app.MapError(err)
	}
	return empty, nil
}
