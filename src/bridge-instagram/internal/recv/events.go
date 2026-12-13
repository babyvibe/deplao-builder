package recv

// Realtime events (igconnector handlemeta.go handleDelta / handleTyping).

import (
	"context"
	"runtime/debug"
	"strconv"

	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

// catchupAge: a message older than this when it arrives is a catch-up
// (missed while offline), not a live one.
const catchupAgeMs = 60_000

// HandleEvent is the app event hook. It never returns an error for a delta
// it cannot map (instameow would retry it forever); fetch failures are
// logged and the event still goes out.
func (r *Receiver) HandleEvent(ctx context.Context, evt slidetypes.ClientEvent) error {
	switch e := evt.(type) {
	case *slidetypes.Delta:
		r.handleDelta(ctx, e)
	case *slidetypes.TypingNotification:
		r.handleTyping(e)
	}
	return nil
}

// threadKey resolves a delta's chat id to the thread key. Unknown chats are
// fetched once (igconnector getAndResyncThread); announce emits the
// fetched thread as threadResync.
func (r *Receiver) threadKey(ctx context.Context, chat string, announce bool) string {
	if chat == "" {
		return ""
	}
	if key := r.dir.keyForChat(chat); key != "" {
		return key
	}
	if thread := r.fetchThread(ctx, chat); thread != nil {
		if announce {
			r.emit(igjson.EventThreadResync, igjson.ThreadResyncEvent{Thread: r.conv("").thread(thread)})
		}
		if key := threadKeyOf(thread); key != "" {
			return key
		}
	}
	// Groups use the chat id as key, so this is right for them; a DM whose
	// thread could not be fetched keeps the chat id.
	r.log.Warnf("thread key unknown for an Instagram chat; using the chat id")
	return chat
}

func (r *Receiver) fetchThread(ctx context.Context, chat string) *slidetypes.ThreadInfo {
	cli, err := r.client()
	if err != nil {
		return nil
	}
	resp, err := cli.GetThread(ctx, slidetypes.MakeGetThreadInfoRequest(chat))
	if err != nil || resp == nil || resp.ThreadInfo.AsIGDirectThread == nil {
		if err != nil {
			r.log.Warnf("fetching an Instagram thread failed: %v", err)
		}
		return nil
	}
	r.dir.addThread(resp.ThreadInfo.AsIGDirectThread)
	return resp.ThreadInfo.AsIGDirectThread
}

func (r *Receiver) source(ts int64) string {
	if ts > 0 && r.now().UnixMilli()-ts > catchupAgeMs {
		return "catchup"
	}
	return "live"
}

func actorOf(msg *slidetypes.Message) string {
	if msg == nil {
		return ""
	}
	return fbidString(msg.SenderFBID)
}

// systemLine returns the id and text of the admin line a group change came with.
func systemLine(msg *slidetypes.Message) (string, string) {
	if msg == nil {
		return "", ""
	}
	text := msg.IGDSnippet
	if content, ok := msg.Content.Content.(*slidetypes.MessageContentAdminText); ok {
		text = adminText(content, msg.IGDSnippet).Text
	}
	return messageID(msg), text
}

func (r *Receiver) handleDelta(ctx context.Context, d *slidetypes.Delta) {
	defer func() {
		if v := recover(); v != nil {
			r.log.Errorf("panic handling Instagram delta %s: %v\n%s", d.TypeName, v, debug.Stack())
		}
	}()
	chat := d.ThreadIGID
	announce := true
	switch evt := d.Data.(type) {
	case *slidetypes.DeleteThreadEvent, *slidetypes.DeleteMessageEvent, *slidetypes.DeleteReactionEvent,
		*slidetypes.ParticipantLeaveEvent, *slidetypes.MarkReadEvent, *slidetypes.MarkUnreadEvent,
		*slidetypes.ReadReceiptEvent:
		announce = false
	case *slidetypes.PinThreadEvent:
		announce = evt.IsPinned
	case *slidetypes.UpdateThreadFolderEvent:
		announce = mapFolder(evt.Folder) != igjson.FolderPending
	case *slidetypes.NewMessageEvent:
		// Raven messages may lack the top-level thread id.
		if chat == "" && evt.Message != nil {
			chat = evt.Message.ThreadFBID
		}
	case *slidetypes.AdminMessageEvent:
		if chat == "" && evt.Message != nil {
			chat = evt.Message.ThreadFBID
		}
	case slidetypes.UnknownEvent:
		r.log.Debugf("unrecognized Instagram delta %s", d.TypeName)
		return
	case slidetypes.IgnoredEvent, nil:
		return
	}
	if chat == "" {
		r.log.Debugf("Instagram delta %s without a thread", d.TypeName)
		return
	}
	key := r.threadKey(ctx, chat, announce)
	r.emitDelta(ctx, key, chat, d)
}

func (r *Receiver) emitDelta(ctx context.Context, key, chat string, d *slidetypes.Delta) {
	switch evt := d.Data.(type) {
	case *slidetypes.NewMessageEvent:
		r.emitMessage(key, evt.Message, false)
	case *slidetypes.AdminMessageEvent:
		r.emitMessage(key, evt.Message, true)
	case *slidetypes.EditMessageEvent:
		r.emit(igjson.EventMessageEdit, igjson.MessageEditEvent{
			ThreadID: key, MessageID: evt.MessageID, Text: evt.TextBody,
			Timestamp: msOf(evt.SlideEditHistoryEntry.TimestampMS),
		})
	case *slidetypes.DeleteMessageEvent:
		r.emit(igjson.EventMessageDelete, igjson.MessageDeleteEvent{ThreadID: key, MessageID: evt.MessageID})
	case *slidetypes.CreateReactionEvent:
		sender := fbidString(evt.Reaction.SenderFBID)
		r.dir.putReaction(evt.Reaction.LogMessageID, evt.MessageID, sender)
		r.emit(igjson.EventReaction, igjson.ReactionEvent{
			ThreadID: key, MessageID: evt.MessageID, SenderID: sender, Emoji: evt.Reaction.Reaction,
			IsSelf: r.isSelf(sender), Timestamp: msOf(evt.Reaction.ReactionTimestampMS), ReactionID: evt.Reaction.LogMessageID,
		})
	case *slidetypes.DeleteReactionEvent:
		out := igjson.ReactionEvent{
			ThreadID: key, MessageID: evt.MessageID, SenderID: fbidString(evt.Reaction.SenderFBID),
			ReactionID: evt.Reaction.LogMessageID,
		}
		if out.SenderID == "" {
			// The delete names only the reaction message (igconnector
			// GetIGReactionTarget).
			out.MessageID = ""
			if target, ok := r.dir.reaction(evt.Reaction.LogMessageID); ok {
				out.MessageID, out.SenderID = target.messageID, target.senderID
			}
		}
		out.IsSelf = r.isSelf(out.SenderID)
		r.emit(igjson.EventReactionDelete, out)
	case *slidetypes.PinMessageEvent:
		for _, id := range evt.PinnedMessages {
			r.emit(igjson.EventPinMessage, igjson.PinMessageEvent{ThreadID: key, MessageID: id, Pinned: true})
		}
		for _, id := range evt.UnpinnedMessages {
			r.emit(igjson.EventPinMessage, igjson.PinMessageEvent{ThreadID: key, MessageID: id, Pinned: false})
		}
	case *slidetypes.ReadReceiptEvent:
		r.emit(igjson.EventReadReceipt, igjson.ReadReceiptEvent{
			ThreadID: key, ReaderID: fbidString(evt.ReadReceipt.ParticipantFBID),
			Watermark: msOf(evt.ReadReceipt.WatermarkTimestampMS),
		})
	case *slidetypes.MarkReadEvent:
		r.emit(igjson.EventMarkRead, igjson.ThreadEvent{ThreadID: key, Timestamp: msOf(evt.ReadTimestampMS)})
	case *slidetypes.MarkUnreadEvent:
		unread := evt.MarkedAsUnread
		r.emit(igjson.EventMarkUnread, igjson.ThreadEvent{ThreadID: key, MarkedUnread: &unread})
	case *slidetypes.DeleteThreadEvent:
		r.emit(igjson.EventThreadDelete, igjson.ThreadEvent{ThreadID: key})
	case *slidetypes.PinThreadEvent:
		r.emit(igjson.EventThreadPin, igjson.ThreadEvent{ThreadID: key, Pinned: evt.IsPinned})
	case *slidetypes.MuteThreadEvent:
		// The event does not say until when (igconnector: forever).
		var until int64
		if evt.IsMutedNow {
			until = -1
		}
		r.emit(igjson.EventThreadMute, igjson.ThreadEvent{ThreadID: key, MutedUntil: until})
	case *slidetypes.UpdateThreadFolderEvent:
		folder := mapFolder(evt.Folder)
		if folder == igjson.FolderInbox && evt.IGInboxFolder != "" {
			folder = mapFolder(evt.IGInboxFolder)
		}
		r.emit(igjson.EventThreadFolder, igjson.ThreadEvent{ThreadID: key, Folder: folder})
	case *slidetypes.UpdateThreadNameEvent:
		id, text := systemLine(evt.Message)
		r.emit(igjson.EventGroupName, igjson.GroupEvent{
			ThreadID: key, ActorID: actorOf(evt.Message), Name: evt.ThreadName,
			Timestamp: msgTime(evt.Message), MessageID: id, Text: text,
		})
	case *slidetypes.UpdateThreadImageEvent:
		id, text := systemLine(evt.Message)
		r.emit(igjson.EventGroupImage, igjson.GroupEvent{
			ThreadID: key, ActorID: actorOf(evt.Message), AvatarURL: evt.ThreadImage.URI,
			Timestamp: msgTime(evt.Message), MessageID: id, Text: text,
		})
	case *slidetypes.ParticipantJoinEvent:
		id, text := systemLine(evt.Message)
		out := igjson.GroupEvent{ThreadID: key, ActorID: actorOf(evt.Message), Timestamp: msgTime(evt.Message), MessageID: id, Text: text}
		if t := evt.Thread.AsIGDirectThread; t != nil {
			out.Name = t.ThreadTitle
			for _, u := range t.Users {
				if u == nil {
					continue
				}
				r.dir.addUser(u)
				p := participantOf(u)
				p.IsSelf = r.isSelf(p.ID)
				out.UserIDs = append(out.UserIDs, p.ID)
				out.Participants = append(out.Participants, p)
			}
		}
		r.emit(igjson.EventGroupJoin, out)
	case *slidetypes.ParticipantLeaveEvent:
		id, text := systemLine(evt.Message)
		out := igjson.GroupEvent{
			ThreadID: key, ActorID: fbidString(evt.ActorFBID), Timestamp: msgTime(evt.Message), MessageID: id, Text: text,
		}
		if left := fbidString(evt.LeftParticipantFBID); left != "" {
			out.UserIDs = []string{left}
		}
		if t := evt.Thread.AsIGDirectThread; t != nil {
			out.Name = t.ThreadTitle
		}
		r.emit(igjson.EventGroupLeave, out)
	case *slidetypes.AdminChangeEvent:
		// The delta carries the new admin list by IG id (igconnector resyncs
		// the whole thread instead).
		out := igjson.GroupEvent{ThreadID: key, IsAdmin: true, Full: true, UserIDs: []string{}}
		for _, igid := range evt.AdminIGIDs {
			if fb := r.dir.fbidForIGID(igid); fb != "" {
				out.UserIDs = append(out.UserIDs, fb)
			} else {
				out.UserIDs = append(out.UserIDs, igid)
			}
		}
		r.emit(igjson.EventAdminChange, out)
		if thread := r.fetchThread(ctx, chat); thread != nil {
			r.emit(igjson.EventThreadResync, igjson.ThreadResyncEvent{Thread: r.conv("").thread(thread)})
		}
	default:
		r.log.Debugf("unhandled Instagram delta type %T", d.Data)
	}
}

func msgTime(msg *slidetypes.Message) int64 {
	if msg == nil {
		return 0
	}
	return msOf(msg.TimestampMS)
}

func (r *Receiver) isSelf(fbid string) bool {
	self := r.self()
	return fbid != "" && self != "" && fbid == self
}

func (r *Receiver) emitMessage(key string, msg *slidetypes.Message, admin bool) {
	if msg == nil {
		return
	}
	if msg.Sender != nil {
		r.dir.addUser(&msg.Sender.UserDict)
	}
	out := r.conv(key).message(msg)
	for _, re := range out.Reactions {
		r.dir.putReaction(re.ReactionID, out.ID, re.SenderID)
	}
	evtType := igjson.EventMessage
	if admin || out.Kind == igjson.KindAdmin {
		evtType = igjson.EventAdminMessage
		out.Kind = igjson.KindAdmin
		if out.Admin == nil {
			out.Admin = &igjson.AdminText{Text: cmp0(out.Text, msg.IGDSnippet)}
			out.Text = out.Admin.Text
		}
	}
	r.emit(evtType, igjson.MessageEvent{Message: *out, Source: r.source(out.Timestamp)})
}

func cmp0(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

func (r *Receiver) handleTyping(e *slidetypes.TypingNotification) {
	key := r.dir.keyForLong(e.ThreadID)
	if key == "" {
		key = r.dir.keyForChat(e.ThreadID)
	}
	sender := r.dir.fbidForIGID(strconv.FormatInt(e.SenderID, 10))
	if key == "" || sender == "" {
		// igconnector drops typing for unknown threads / users too.
		return
	}
	r.emit(igjson.EventTyping, igjson.TypingEvent{ThreadID: key, SenderID: sender, Typing: e.ActivityStatus != 0})
}
