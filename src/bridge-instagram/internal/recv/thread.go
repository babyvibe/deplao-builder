package recv

// Thread conversion (igconnector chatinfo.go wrapChatInfo).

import (
	"cmp"
	"slices"
	"strconv"
	"strings"

	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

// mapFolder turns Instagram folder names into contract folders. PENDING,
// SPAM and OTHER are message requests (igconnector handleThreadFolder).
func mapFolder(raw string) string {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "PENDING", "SPAM", "OTHER", "REQUESTS", "MESSAGE_REQUESTS", "HIDDEN_REQUESTS":
		return igjson.FolderPending
	case "GENERAL":
		return igjson.FolderGeneral
	case "HIDDEN":
		return igjson.FolderHidden
	}
	return igjson.FolderInbox
}

// threadFolder prefers the system folder (requests), then the inbox tab.
func threadFolder(t *slidetypes.ThreadInfo) string {
	for _, raw := range []string{t.SystemFolder, t.Folder, t.MessagingFolderTag} {
		if raw == "" {
			continue
		}
		if f := mapFolder(raw); f != igjson.FolderInbox {
			return f
		}
	}
	return igjson.FolderInbox
}

func participantOf(u *slidetypes.User) igjson.Participant {
	return igjson.Participant{
		ID:         fbidString(u.InteropMessagingUserFBID),
		IGID:       cmp.Or(u.ID, u.PK),
		Username:   u.Username,
		FullName:   u.FullName,
		AvatarURL:  u.ProfilePicURL,
		IsVerified: u.IsVerified,
	}
}

func (c converter) thread(t *slidetypes.ThreadInfo) igjson.Thread {
	key := threadKeyOf(t)
	out := igjson.Thread{
		ID:           key,
		IGThreadID:   t.ThreadID,
		IGChatID:     chatIDOf(t),
		IsGroup:      t.IsGroup || len(t.Users) > 1,
		Name:         t.ThreadTitle,
		Folder:       threadFolder(t),
		LastActivity: msOf(t.LastActivityTimestampMS),
		MarkedUnread: t.MarkedAsUnread,
		CanReply:     t.TakedownData == nil,
	}
	if out.IGChatID == key {
		out.IGChatID = ""
	}
	if t.IsMuted != nil && *t.IsMuted {
		out.MutedUntil = -1
	}
	if t.IsPin != nil {
		out.Pinned = *t.IsPin
	}
	self := c.self
	if t.Viewer != nil && t.Viewer.InteropMessagingUserFBID != 0 {
		self = fbidString(t.Viewer.InteropMessagingUserFBID)
	}
	reads := map[string]int64{}
	for _, rr := range t.SlideReadReceipts {
		reads[fbidString(rr.ParticipantFBID)] = msOf(rr.WatermarkTimestampMS)
	}
	out.ReadWatermark = reads[self]
	adminSet := map[string]bool{}
	for _, id := range t.AdminUserIDs {
		adminSet[id] = true
	}
	add := func(u *slidetypes.User, isSelf bool) {
		if u == nil {
			return
		}
		p := participantOf(u)
		p.IsSelf = isSelf || (self != "" && p.ID == self)
		p.IsAdmin = adminSet[p.IGID]
		p.ReadAt = reads[p.ID]
		if p.ID == "" && p.IGID == "" {
			return
		}
		if p.IsAdmin && p.ID != "" {
			out.AdminIDs = append(out.AdminIDs, p.ID)
		}
		out.Participants = append(out.Participants, p)
	}
	for _, u := range t.Users {
		add(u, false)
	}
	if t.Viewer != nil && (t.Viewer.InteropMessagingUserFBID != 0 || t.Viewer.ID != "") {
		add(t.Viewer, true)
	}
	if out.IsGroup {
		out.AvatarURL = t.ThreadImageURL
	} else if len(t.Users) == 1 && t.Users[0] != nil {
		out.AvatarURL = t.Users[0].ProfilePicURL
		out.Name = cmp.Or(t.Users[0].FullName, t.Users[0].Username, out.Name)
	}
	slices.Sort(out.AdminIDs)
	if t.SlideMessages != nil {
		cc := converter{self: self, threadID: key}
		for i, edge := range t.SlideMessages.Edges {
			msg := cc.message(edge.Node)
			if msg == nil {
				continue
			}
			if i == 0 {
				out.LastMessage = msg
			}
			if !msg.IsSelf && msg.Kind != igjson.KindAdmin && msg.Timestamp > out.ReadWatermark {
				out.UnreadCount++
			}
		}
	}
	return out
}

func parseInt(s string) int64 {
	n, _ := strconv.ParseInt(s, 10, 64)
	return n
}
