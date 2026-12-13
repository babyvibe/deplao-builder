package send

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/appstate"
	waCommon "go.mau.fi/whatsmeow/proto/waCommon"
	"go.mau.fi/whatsmeow/types"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// lastMessageAnchor is the (timestamp, key) anchor of archive / read /
// delete patches. Both are optional: an incomplete ref keeps the timestamp
// only.
func lastMessageAnchor(ref *wajson.MessageRef) (time.Time, *waCommon.MessageKey) {
	if ref == nil || ref.ID == "" {
		return time.Time{}, nil
	}
	var ts time.Time
	if ref.Timestamp > 0 {
		ts = time.UnixMilli(ref.Timestamp)
	}
	key, err := buildMessageKey(*ref)
	if err != nil {
		return ts, nil
	}
	return ts, key
}

// patchChat parses the chat of a chat state change.
func patchChat(value string) (types.JID, error) {
	chat, err := parseChat(value)
	if err != nil {
		return chat, err
	}
	if chat.Server == types.BroadcastServer {
		return chat, badRequest("chat state needs a private, group or channel chat")
	}
	return chat, nil
}

func (s *Service) sendPatch(ctx context.Context, patch appstate.PatchInfo) (any, error) {
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	if err := cli.SendAppState(ctx, patch); err != nil {
		return nil, ctxErr(ctx, err)
	}
	return empty, nil
}

// archiveChat {chat, archive, lastMessage?}
func (s *Service) handleArchiveChat(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Chat        string             `json:"chat"`
		Archive     bool               `json:"archive"`
		LastMessage *wajson.MessageRef `json:"lastMessage,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	chat, err := patchChat(p.Chat)
	if err != nil {
		return nil, err
	}
	ts, key := lastMessageAnchor(p.LastMessage)
	return s.sendPatch(ctx, appstate.BuildArchive(chat, p.Archive, ts, key))
}

// pinChat {chat, pin}
func (s *Service) handlePinChat(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Chat string `json:"chat"`
		Pin  bool   `json:"pin"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	chat, err := patchChat(p.Chat)
	if err != nil {
		return nil, err
	}
	return s.sendPatch(ctx, appstate.BuildPin(chat, p.Pin))
}

// mutedUntil is the mute end (unix ms): -1 forever, 0 unmuted.
func mutedUntil(mute bool, durationSec int64, now time.Time) int64 {
	switch {
	case !mute:
		return 0
	case durationSec <= 0:
		return -1
	}
	return now.Add(time.Duration(durationSec) * time.Second).UnixMilli()
}

// muteChat {chat, mute, durationSec?} (0 / absent = forever) -> {mutedUntil}
func (s *Service) handleMuteChat(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Chat        string `json:"chat"`
		Mute        bool   `json:"mute"`
		DurationSec int64  `json:"durationSec,omitempty"`
		Until       int64  `json:"until,omitempty"` // unix ms alternative to durationSec
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	chat, err := patchChat(p.Chat)
	if err != nil {
		return nil, err
	}
	if p.DurationSec < 0 {
		return nil, badRequest("durationSec must not be negative")
	}
	now := time.Now()
	until := mutedUntil(p.Mute, p.DurationSec, now)
	if p.Mute && p.DurationSec == 0 && p.Until > now.UnixMilli() {
		until = p.Until
	}
	var end *int64
	if p.Mute {
		end = ptr(until)
	}
	if _, err := s.sendPatch(ctx, appstate.BuildMuteAbs(chat, p.Mute, end)); err != nil {
		return nil, err
	}
	return map[string]int64{"mutedUntil": until}, nil
}

// markChatUnread {chat, unread, lastMessage?}
func (s *Service) handleMarkChatUnread(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Chat        string             `json:"chat"`
		Unread      bool               `json:"unread"`
		LastMessage *wajson.MessageRef `json:"lastMessage,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	chat, err := patchChat(p.Chat)
	if err != nil {
		return nil, err
	}
	ts, key := lastMessageAnchor(p.LastMessage)
	return s.sendPatch(ctx, appstate.BuildMarkChatAsRead(chat, !p.Unread, ts, key))
}

// starSender is the sender part of a star patch: the chat itself for own /
// private messages ("0" in the index), the member in groups.
func starSender(cli *whatsmeow.Client, ref wajson.MessageRef, chat, sender types.JID) (types.JID, error) {
	switch {
	case isPrivate(chat):
		return chat, nil
	case ref.FromMe:
		return ownJID(cli), nil
	case sender.IsEmpty():
		return types.EmptyJID, badRequest("sender is required for messages of others in groups")
	}
	return sender, nil
}

// starMessage {target: MessageRef, starred}
func (s *Service) handleStarMessage(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Target  wajson.MessageRef `json:"target"`
		Starred bool              `json:"starred"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	chat, sender, err := refJIDs(p.Target)
	if err != nil {
		return nil, err
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	starBy, err := starSender(cli, p.Target, chat, sender)
	if err != nil {
		return nil, err
	}
	return s.sendPatch(ctx, appstate.BuildStar(chat, starBy, types.MessageID(p.Target.ID), p.Target.FromMe, p.Starred))
}

// deleteChat {chat, lastMessage?, deleteMedia?}
func (s *Service) handleDeleteChat(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Chat        string             `json:"chat"`
		LastMessage *wajson.MessageRef `json:"lastMessage,omitempty"`
		DeleteMedia bool               `json:"deleteMedia,omitempty"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	chat, err := patchChat(p.Chat)
	if err != nil {
		return nil, err
	}
	ts, key := lastMessageAnchor(p.LastMessage)
	return s.sendPatch(ctx, appstate.BuildDeleteChat(chat, ts, key, p.DeleteMedia))
}

// isBusiness reports a WhatsApp Business account (labels exist only there).
func isBusiness(cli *whatsmeow.Client) bool {
	if cli.Store.BusinessName != "" {
		return true
	}
	return strings.HasPrefix(strings.ToLower(cli.Store.Platform), "smb")
}

// labelChat {chat, labelId, labeled} (Business accounts)
func (s *Service) handleLabelChat(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Chat    string `json:"chat"`
		LabelID string `json:"labelId"`
		Labeled bool   `json:"labeled"`
	}
	if err := decode(params, &p); err != nil {
		return nil, err
	}
	chat, err := patchChat(p.Chat)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(p.LabelID) == "" {
		return nil, badRequest("labelId is empty")
	}
	cli, err := s.connected()
	if err != nil {
		return nil, err
	}
	if !isBusiness(cli) {
		return nil, unsupported("labels need a WhatsApp Business account")
	}
	return s.sendPatch(ctx, appstate.BuildLabelChat(chat, p.LabelID, p.Labeled))
}
