package recv

import (
	"time"

	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/proto/waWeb"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// maxBatchMessages bounds the messages of one historyBatch event so a line
// stays small (a chunk from the phone can hold thousands).
const maxBatchMessages = 250

// History converts a history sync chunk into lidMapping events, historyBatch
// events (split when large), reaction / pollVote / messageEdit events found
// in the chunk and a final historyProgress.
func (c *Converter) History(e *events.HistorySync) []Out {
	data := e.Data
	if data == nil {
		return nil
	}
	syncType := data.GetSyncType().String()
	requestID := e.Notification.GetPeerDataRequestSessionID()
	for _, m := range data.GetPhoneNumberToLidMappings() {
		pn, ok1 := wajson.ParseJID(m.GetPnJID())
		lid, ok2 := wajson.ParseJID(m.GetLidJID())
		if ok1 && ok2 {
			c.noteMapping(lid, pn)
		}
	}

	var convs []wajson.HistoryConversation
	var extra []Out
	for _, conv := range data.GetConversations() {
		hc, ok := c.historyConversation(conv)
		if !ok {
			continue
		}
		chat, _ := types.ParseJID(conv.GetID())
		for _, hm := range conv.GetMessages() {
			msgs, others := c.historyMessage(chat.ToNonAD(), hm.GetMessage())
			hc.Messages = append(hc.Messages, msgs...)
			extra = append(extra, others...)
		}
		convs = append(convs, hc)
	}
	if status := data.GetStatusV3Messages(); len(status) > 0 {
		hc := wajson.HistoryConversation{Chat: wajson.JID(types.StatusBroadcastJID), ChatType: wajson.ChatStatus}
		for _, web := range status {
			msgs, others := c.historyMessage(types.StatusBroadcastJID, web)
			hc.Messages = append(hc.Messages, msgs...)
			extra = append(extra, others...)
		}
		convs = append(convs, hc)
	}

	var pushNames []wajson.PushNameEntry
	for _, pn := range data.GetPushnames() {
		j, ok := wajson.ParseJID(pn.GetID())
		if !ok || pn.GetPushname() == "" || pn.GetPushname() == "-" {
			continue
		}
		pushNames = append(pushNames, wajson.PushNameEntry{JID: wajson.JID(j), PushName: pn.GetPushname()})
	}

	out := c.takePending()
	batches := splitConversations(convs, maxBatchMessages)
	if len(batches) == 0 && len(pushNames) > 0 {
		batches = [][]wajson.HistoryConversation{{}}
	}
	for i, b := range batches {
		hb := wajson.HistoryBatch{
			SyncType: syncType, ChunkOrder: data.GetChunkOrder(), Progress: data.GetProgress(),
			RequestID: requestID, Part: i, Parts: len(batches), Conversations: b,
		}
		if hb.Conversations == nil {
			hb.Conversations = []wajson.HistoryConversation{}
		}
		if i == 0 {
			hb.PushNames = pushNames
		}
		out = append(out, Out{Type: "historyBatch", Data: hb})
	}
	out = append(out, extra...)
	out = append(out, Out{Type: "historyProgress", Data: wajson.HistoryProgress{
		SyncType: syncType, Progress: data.GetProgress(), ChunkOrder: data.GetChunkOrder(), RequestID: requestID,
	}})
	return out
}

func secToMs(sec uint64) int64 {
	if sec == 0 {
		return 0
	}
	return int64(sec) * 1000
}

func (c *Converter) historyConversation(conv *waHistorySync.Conversation) (wajson.HistoryConversation, bool) {
	chat, ok := wajson.ParseJID(conv.GetID())
	if !ok {
		return wajson.HistoryConversation{}, false
	}
	ctype := wajson.ChatType(chat)
	if ctype == wajson.ChatOther {
		return wajson.HistoryConversation{}, false
	}
	hc := wajson.HistoryConversation{
		Chat:          wajson.JID(chat),
		ChatType:      ctype,
		Name:          conv.GetName(),
		UnreadCount:   conv.GetUnreadCount(),
		MarkedUnread:  conv.GetMarkedAsUnread(),
		Archived:      conv.GetArchived(),
		Pinned:        conv.GetPinned() > 0,
		EphemeralSec:  conv.GetEphemeralExpiration(),
		LastMessageAt: secToMs(conv.GetConversationTimestamp()),
		ReadOnly:      conv.GetReadOnly(),
		Messages:      []wajson.Message{},
	}
	if hc.Name == "" {
		hc.Name = conv.GetDisplayName()
	}
	if hc.LastMessageAt == 0 {
		hc.LastMessageAt = secToMs(conv.GetLastMsgTimestamp())
	}
	if end := conv.GetMuteEndTime(); end > 0 {
		until := time.Unix(int64(end), 0)
		if until.Year() >= 9000 {
			hc.MutedUntil = -1
		} else if until.After(time.Now()) {
			hc.MutedUntil = until.UnixMilli()
		}
	}
	if ctype == wajson.ChatUser || ctype == wajson.ChatLID {
		var alt types.JID
		for _, raw := range []string{conv.GetLidJID(), conv.GetPnJID()} {
			if j, ok := wajson.ParseJID(raw); ok && j.Server != chat.Server {
				alt = j
			}
		}
		p := c.person(chat, alt)
		hc.ChatLID, hc.ChatPhone = p.LID, p.Phone
	}
	return hc, true
}

// historyMessage converts one history message. Messages go into the batch;
// reactions, poll votes and edits found inside become separate events.
func (c *Converter) historyMessage(chat types.JID, web *waWeb.WebMessageInfo) ([]wajson.Message, []Out) {
	if web == nil || c.ParseWeb == nil {
		return nil, nil
	}
	evt, err := c.ParseWeb(chat, web)
	if err != nil {
		c.logf("history message skipped: %v", err)
		return nil, nil
	}
	var msgs []wajson.Message
	var others []Out
	for _, o := range c.Message(evt, true) {
		if m, ok := o.Data.(wajson.Message); ok && o.Type == "message" {
			msgs = append(msgs, m)
		} else {
			others = append(others, o)
		}
	}
	if len(msgs) == 0 {
		return nil, others
	}
	target := evt.Info
	for _, r := range web.GetReactions() {
		if r.GetText() == "" {
			continue
		}
		info := target
		info.IsFromMe = r.GetKey().GetFromMe()
		if p := r.GetKey().GetParticipant(); p != "" {
			if j, err := types.ParseJID(p); err == nil {
				info.Sender = j
			}
		} else if !info.IsFromMe && chat.Server != types.GroupServer {
			info.Sender = chat
		} else if info.IsFromMe {
			pn, lid := c.own()
			info.Sender = pn
			if chat.Server == types.HiddenUserServer && !lid.IsEmpty() {
				info.Sender = lid
			}
		}
		info.SenderAlt = types.EmptyJID
		reactor := c.person(info.Sender, types.EmptyJID)
		ts := r.GetSenderTimestampMS()
		if ts == 0 {
			ts = msgs[0].Timestamp
		}
		others = append(others, Out{Type: "reaction", Data: wajson.Reaction{
			Chat:      msgs[0].Chat,
			Target:    wajson.MessageRef{Chat: msgs[0].Chat, ID: msgs[0].ID, Sender: msgs[0].Sender, FromMe: msgs[0].FromMe},
			Sender:    reactor,
			FromMe:    info.IsFromMe || c.isOwn(info.Sender),
			Emoji:     r.GetText(),
			Timestamp: ts,
			History:   true,
		}})
	}
	for _, pu := range web.GetPollUpdates() {
		key := pu.GetPollUpdateMessageKey()
		voter := chat
		fromMe := key.GetFromMe()
		if p := key.GetParticipant(); p != "" {
			if j, err := types.ParseJID(p); err == nil {
				voter = j
			}
		} else if fromMe {
			pn, lid := c.own()
			voter = pn
			if chat.Server == types.HiddenUserServer && !lid.IsEmpty() {
				voter = lid
			}
		}
		ts := pu.GetSenderTimestampMS()
		if ts == 0 {
			ts = msgs[0].Timestamp
		}
		ref := wajson.MessageRef{Chat: msgs[0].Chat, ID: msgs[0].ID, Sender: msgs[0].Sender, FromMe: msgs[0].FromMe}
		vote := wajson.PollVote{Chat: ref.Chat, Poll: ref, Voter: c.person(voter, types.EmptyJID), FromMe: fromMe || c.isOwn(voter),
			Options: []string{}, OptionHashes: []string{}, Timestamp: ts, History: true}
		byHash := map[string]string{}
		if msgs[0].Poll != nil {
			for _, o := range msgs[0].Poll.Options {
				byHash[OptionHash(o)] = o
			}
		}
		for _, h := range pu.GetVote().GetSelectedOptions() {
			hx := hexString(h)
			vote.OptionHashes = append(vote.OptionHashes, hx)
			if name, ok := byHash[hx]; ok {
				vote.Options = append(vote.Options, name)
			}
		}
		others = append(others, Out{Type: "pollVote", Data: vote})
	}
	return msgs, others
}

// splitConversations groups conversations into batches of at most max
// messages; a conversation larger than max is split into several entries
// with the same chat metadata.
func splitConversations(convs []wajson.HistoryConversation, max int) [][]wajson.HistoryConversation {
	var batches [][]wajson.HistoryConversation
	var cur []wajson.HistoryConversation
	count := 0
	flush := func() {
		if len(cur) > 0 {
			batches = append(batches, cur)
		}
		cur, count = nil, 0
	}
	for _, conv := range convs {
		msgs := conv.Messages
		if msgs == nil {
			msgs = []wajson.Message{}
		}
		for {
			room := max - count
			if room <= 0 {
				flush()
				room = max
			}
			part := conv
			if len(msgs) > room {
				part.Messages = msgs[:room]
				msgs = msgs[room:]
				cur = append(cur, part)
				count += room
				continue
			}
			part.Messages = msgs
			cur = append(cur, part)
			count += len(msgs)
			break
		}
	}
	flush()
	return batches
}
