package recv

import (
	"strings"

	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// Convert turns one whatsmeow event into protocol events. lidMapping events
// learned while converting come first. Session events (handled by package
// app) and unknown events give nil.
func (c *Converter) Convert(evt any) []Out {
	outs := c.convert(evt)
	if pending := c.takePending(); len(pending) > 0 {
		return append(pending, outs...)
	}
	return outs
}

func one(t string, data any) []Out { return []Out{{Type: t, Data: data}} }

func boolPtr(v bool) *bool { return &v }

func (c *Converter) convert(evt any) []Out {
	switch e := evt.(type) {
	case *events.Message:
		return c.Message(e, false)
	case *events.UndecryptableMessage:
		return c.undecryptable(e)
	case *events.HistorySync:
		return c.History(e)
	case *events.Receipt:
		return c.receipt(e)
	case *events.ChatPresence:
		state := string(e.State)
		if state != string(types.ChatPresenceComposing) {
			state = string(types.ChatPresencePaused)
		}
		return one("typing", wajson.Typing{
			Chat:   wajson.JID(e.Chat),
			Sender: c.person(e.Sender, e.SenderAlt),
			State:  state,
			Media:  string(e.Media),
		})
	case *events.Presence:
		return one("presence", wajson.Presence{
			Person:   c.person(e.From, types.EmptyJID),
			Online:   !e.Unavailable,
			LastSeen: ms(e.LastSeen),
		})
	case *events.IdentityChange:
		return one("identityChange", wajson.IdentityChange{
			Person: c.person(e.JID, types.EmptyJID), Implicit: e.Implicit, Timestamp: ms(e.Timestamp),
		})

	// App state.
	case *events.Pin:
		return c.chatState(e.JID, wajson.StatePin, e.Timestamp, e.FromFullSync, func(s *wajson.ChatState) {
			s.Pinned = boolPtr(e.Action.GetPinned())
		})
	case *events.Archive:
		return c.chatState(e.JID, wajson.StateArchive, e.Timestamp, e.FromFullSync, func(s *wajson.ChatState) {
			s.Archived = boolPtr(e.Action.GetArchived())
		})
	case *events.Mute:
		return c.chatState(e.JID, wajson.StateMute, e.Timestamp, e.FromFullSync, func(s *wajson.ChatState) {
			until := mutedUntil(e.Action.GetMuted(), e.Action.GetMuteEndTimestamp())
			s.MutedUntil = &until
		})
	case *events.MarkChatAsRead:
		return c.chatState(e.JID, wajson.StateRead, e.Timestamp, e.FromFullSync, func(s *wajson.ChatState) {
			s.Read = boolPtr(e.Action.GetRead())
		})
	case *events.Star:
		return c.chatState(e.ChatJID, wajson.StateStar, e.Timestamp, e.FromFullSync, func(s *wajson.ChatState) {
			s.Starred = boolPtr(e.Action.GetStarred())
			s.MessageID, s.Sender, s.FromMe = e.MessageID, wajson.JID(e.SenderJID), e.IsFromMe
		})
	case *events.DeleteForMe:
		return c.chatState(e.ChatJID, wajson.StateDeleteForMe, e.Timestamp, e.FromFullSync, func(s *wajson.ChatState) {
			s.MessageID, s.Sender, s.FromMe = e.MessageID, wajson.JID(e.SenderJID), e.IsFromMe
			s.DeleteMedia = e.Action.GetDeleteMedia()
		})
	case *events.DeleteChat:
		return c.chatState(e.JID, wajson.StateDelete, e.Timestamp, e.FromFullSync, func(s *wajson.ChatState) {
			s.DeleteMedia = e.DeleteMedia
		})
	case *events.ClearChat:
		return c.chatState(e.JID, wajson.StateClear, e.Timestamp, e.FromFullSync, func(s *wajson.ChatState) {
			s.DeleteMedia = e.DeleteMedia
		})
	case *events.LabelEdit:
		return one("chatState", wajson.ChatState{
			Action: wajson.StateLabelEdit, Timestamp: ms(e.Timestamp), FromFullSync: e.FromFullSync,
			LabelID: e.LabelID, LabelName: e.Action.GetName(), LabelColor: e.Action.GetColor(), Deleted: e.Action.GetDeleted(),
		})
	case *events.LabelAssociationChat:
		return c.chatState(e.JID, wajson.StateLabel, e.Timestamp, e.FromFullSync, func(s *wajson.ChatState) {
			s.LabelID, s.Labeled = e.LabelID, boolPtr(e.Action.GetLabeled())
		})
	case *events.LabelAssociationMessage:
		return c.chatState(e.JID, wajson.StateLabelMsg, e.Timestamp, e.FromFullSync, func(s *wajson.ChatState) {
			s.LabelID, s.Labeled, s.MessageID = e.LabelID, boolPtr(e.Action.GetLabeled()), e.MessageID
		})

	// Contacts and profiles.
	case *events.Contact:
		var alt types.JID
		if e.Action != nil {
			for _, raw := range []string{e.Action.GetLidJID(), e.Action.GetPnJID()} {
				if j, ok := wajson.ParseJID(raw); ok && j.Server != e.JID.Server {
					alt = j
				}
			}
		}
		p := c.person(e.JID, alt)
		return one("contact", wajson.Contact{
			JID: p.JID, LID: p.LID, Phone: p.Phone,
			FullName: e.Action.GetFullName(), FirstName: e.Action.GetFirstName(),
		})
	case *events.PushName:
		return one("pushName", wajson.PushName{
			Person: c.person(e.JID, e.JIDAlt), PushName: e.NewPushName, OldPushName: e.OldPushName,
		})
	case *events.BusinessName:
		p := c.person(e.JID, types.EmptyJID)
		return one("contact", wajson.Contact{JID: p.JID, LID: p.LID, Phone: p.Phone, BusinessName: e.NewBusinessName, IsBusiness: true})
	case *events.Picture:
		return one("picture", wajson.Picture{
			JID: wajson.JID(e.JID), Author: c.personPtr(e.Author, types.EmptyJID),
			Removed: e.Remove, PictureID: e.PictureID, Timestamp: ms(e.Timestamp),
		})
	case *events.UserAbout:
		return one("about", wajson.About{Person: c.person(e.JID, types.EmptyJID), About: e.Status, Timestamp: ms(e.Timestamp)})
	case *events.Blocklist:
		action := "set"
		if e.Action == events.BlocklistActionModify {
			action = "modify"
		}
		data := wajson.Blocklist{Action: action, Changes: []wajson.BlocklistChange{}}
		for _, ch := range e.Changes {
			data.Changes = append(data.Changes, wajson.BlocklistChange{Person: c.person(ch.JID, types.EmptyJID), Action: string(ch.Action)})
		}
		return one("blocklist", data)
	case *events.PrivacySettings:
		return one("privacy", wajson.PrivacyEvent{Settings: wajson.NewPrivacy(e.NewSettings), Changed: privacyChanged(e)})

	// Groups, newsletters, calls.
	case *events.GroupInfo:
		return c.groupInfo(e)
	case *events.JoinedGroup:
		g := wajson.NewGroup(&e.GroupInfo)
		for _, p := range e.GroupInfo.Participants {
			c.noteMapping(p.LID, p.PhoneNumber)
			c.noteMapping(p.JID, p.PhoneNumber)
		}
		return one("joinedGroup", wajson.JoinedGroup{Group: g, Reason: e.Reason, Type: e.Type, Sender: c.personOpt(e.Sender, e.SenderPN)})
	case *events.NewsletterJoin:
		return one("newsletterJoin", wajson.NewsletterJoin{Newsletter: wajson.NewNewsletter(&e.NewsletterMetadata)})
	case *events.NewsletterLeave:
		return one("newsletterLeave", wajson.NewsletterLeave{JID: wajson.JID(e.ID), Role: string(e.Role)})
	case *events.NewsletterMuteChange:
		return one("newsletterMute", wajson.NewsletterMute{JID: wajson.JID(e.ID), Muted: e.Mute == types.NewsletterMuteOn})
	case *events.NewsletterLiveUpdate:
		data := wajson.NewsletterLive{JID: wajson.JID(e.JID), Timestamp: ms(e.Time), Messages: []wajson.NewsletterLiveMessage{}}
		for _, m := range e.Messages {
			data.Messages = append(data.Messages, wajson.NewsletterLiveMessage{ServerID: int64(m.MessageServerID), Views: m.ViewsCount, Reactions: m.ReactionCounts})
		}
		return one("newsletterLive", data)
	case *events.CallOffer:
		media := "audio"
		if e.Data != nil {
			if _, ok := e.Data.GetOptionalChildByTag("video"); ok {
				media = "video"
			}
		}
		return c.call(wajson.CallOffer, e.BasicCallMeta, media, "")
	case *events.CallOfferNotice:
		return c.call(wajson.CallOfferNotice, e.BasicCallMeta, e.Media, "")
	case *events.CallAccept:
		return c.call(wajson.CallAccept, e.BasicCallMeta, "", "")
	case *events.CallReject:
		return c.call(wajson.CallReject, e.BasicCallMeta, "", "")
	case *events.CallTerminate:
		return c.call(wajson.CallTerminate, e.BasicCallMeta, "", e.Reason)
	}
	return nil
}

// mutedUntil converts a MuteAction to unix ms (-1 forever, 0 unmuted).
func mutedUntil(muted bool, end int64) int64 {
	switch {
	case !muted:
		return 0
	case end <= 0 || end >= store.MutedForever.UnixMilli():
		return -1
	}
	return end
}

func (c *Converter) chatState(chat types.JID, action string, ts interface{ UnixMilli() int64 }, full bool, fill func(*wajson.ChatState)) []Out {
	s := wajson.ChatState{Chat: wajson.JID(chat), Action: action, FromFullSync: full}
	if v := ts.UnixMilli(); v > 0 {
		s.Timestamp = v
	}
	fill(&s)
	return one("chatState", s)
}

func (c *Converter) undecryptable(e *events.UndecryptableMessage) []Out {
	chat := chatOf(&e.Info)
	if wajson.ChatType(chat) == wajson.ChatOther {
		return nil
	}
	return one("undecryptable", wajson.Undecryptable{
		Chat:            wajson.JID(chat),
		ID:              e.Info.ID,
		Sender:          c.person(e.Info.Sender, e.Info.SenderAlt),
		IsGroup:         e.Info.IsGroup && chat.Server == types.GroupServer,
		FromMe:          e.Info.IsFromMe,
		Timestamp:       ms(e.Info.Timestamp),
		IsUnavailable:   e.IsUnavailable,
		UnavailableType: string(e.UnavailableType),
		DecryptFailMode: string(e.DecryptFailMode),
	})
}

func receiptType(t types.ReceiptType) string {
	switch t {
	case types.ReceiptTypeDelivered:
		return wajson.ReceiptDelivered
	case types.ReceiptTypeRead:
		return wajson.ReceiptRead
	case types.ReceiptTypeReadSelf:
		return wajson.ReceiptReadSelf
	case types.ReceiptTypePlayed:
		return wajson.ReceiptPlayed
	case types.ReceiptTypePlayedSelf:
		return wajson.ReceiptPlayedSelf
	case types.ReceiptTypeSender:
		return wajson.ReceiptSender
	case types.ReceiptTypeRetry:
		return wajson.ReceiptRetry
	}
	return wajson.ReceiptOther
}

func (c *Converter) receipt(e *events.Receipt) []Out {
	chat := e.Chat.ToNonAD()
	if wajson.ChatType(chat) == wajson.ChatOther {
		return nil
	}
	ids := append([]string{}, e.MessageIDs...)
	return one("receipt", wajson.Receipt{
		Chat:      wajson.JID(chat),
		Sender:    c.person(e.Sender, e.SenderAlt),
		IsGroup:   e.IsGroup,
		FromMe:    e.IsFromMe,
		IDs:       ids,
		Type:      receiptType(e.Type),
		Timestamp: ms(e.Timestamp),
	})
}

func privacyChanged(e *events.PrivacySettings) []string {
	changed := []string{}
	for _, f := range []struct {
		on   bool
		name string
	}{
		{e.GroupAddChanged, "groupAdd"}, {e.LastSeenChanged, "lastSeen"}, {e.StatusChanged, "status"},
		{e.ProfileChanged, "profile"}, {e.ReadReceiptsChanged, "readReceipts"}, {e.OnlineChanged, "online"},
		{e.CallAddChanged, "callAdd"}, {e.MessagesChanged, "messages"}, {e.DefenseChanged, "defense"},
		{e.StickersChanged, "stickers"},
	} {
		if f.on {
			changed = append(changed, f.name)
		}
	}
	return changed
}

func (c *Converter) participants(jids []types.JID) []wajson.Participant {
	if len(jids) == 0 {
		return nil
	}
	out := make([]wajson.Participant, 0, len(jids))
	for _, j := range jids {
		p := c.person(j, types.EmptyJID)
		out = append(out, wajson.Participant{JID: p.JID, LID: p.LID, Phone: p.Phone})
	}
	return out
}

func groupLink(l *types.GroupLinkChange) *wajson.GroupLink {
	if l == nil {
		return nil
	}
	return &wajson.GroupLink{
		JID: wajson.JID(l.Group.JID), Type: string(l.Type), Name: l.Group.Name,
		IsDefaultSubGroup: l.Group.IsDefaultSubGroup, UnlinkReason: string(l.UnlinkReason),
	}
}

func (c *Converter) groupInfo(e *events.GroupInfo) []Out {
	g := wajson.GroupInfoEvent{
		JID:        wajson.JID(e.JID),
		Sender:     c.personOpt(e.Sender, e.SenderPN),
		Timestamp:  ms(e.Timestamp),
		Join:       c.participants(e.Join),
		JoinReason: e.JoinReason,
		Leave:      c.participants(e.Leave),
		Promote:    c.participants(e.Promote),
		Demote:     c.participants(e.Demote),
		Link:       groupLink(e.Link),
		Unlink:     groupLink(e.Unlink),
	}
	if e.Name != nil {
		g.Name = &e.Name.Name
	}
	if e.Topic != nil {
		topic := e.Topic.Topic
		if e.Topic.TopicDeleted {
			topic = ""
		}
		g.Topic = &topic
	}
	if e.Locked != nil {
		g.Locked = boolPtr(e.Locked.IsLocked)
	}
	if e.Announce != nil {
		g.Announce = boolPtr(e.Announce.IsAnnounce)
	}
	if e.Ephemeral != nil {
		sec := uint32(0)
		if e.Ephemeral.IsEphemeral {
			sec = e.Ephemeral.DisappearingTimer
		}
		g.EphemeralSec = &sec
	}
	if e.MembershipApprovalMode != nil {
		g.JoinApproval = boolPtr(e.MembershipApprovalMode.IsJoinApprovalRequired)
	}
	if e.Delete != nil && e.Delete.Deleted {
		g.Deleted = true
	}
	if e.NewInviteLink != nil {
		g.NewInviteLink = *e.NewInviteLink
	}
	if e.Suspended || e.Unsuspended {
		g.Suspended = boolPtr(e.Suspended)
	}
	return one("groupInfo", g)
}

func (c *Converter) call(kind string, meta types.BasicCallMeta, media, reason string) []Out {
	from := meta.From.ToNonAD()
	alt := types.EmptyJID
	if meta.CallCreator.User == from.User && meta.CallCreator.Server == from.Server {
		alt = meta.CallCreatorAlt
	} else if meta.CallCreatorAlt.User == from.User && meta.CallCreatorAlt.Server == from.Server {
		alt = meta.CallCreator
	}
	chat := from
	isGroup := !meta.GroupJID.IsEmpty()
	if isGroup {
		chat = meta.GroupJID.ToNonAD()
	}
	return one("call", wajson.Call{
		Kind:      kind,
		CallID:    meta.CallID,
		From:      c.person(from, alt),
		Chat:      wajson.JID(chat),
		IsGroup:   isGroup,
		Media:     strings.ToLower(media),
		Reason:    reason,
		Timestamp: ms(meta.Timestamp),
	})
}
