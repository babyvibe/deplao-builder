package wajson

import (
	"time"

	"go.mau.fi/whatsmeow/types"
)

// UnixMs converts a time to unix milliseconds (0 for the zero time).
func UnixMs(t time.Time) int64 {
	if t.IsZero() || t.Unix() <= 0 {
		return 0
	}
	return t.UnixMilli()
}

// NewParticipant converts a group participant (JID plus LID / PhoneNumber).
func NewParticipant(p types.GroupParticipant) Participant {
	alt := p.LID
	if alt.IsEmpty() || alt == p.JID {
		alt = p.PhoneNumber
	}
	person := NewPerson(p.JID, alt)
	if person.Phone == "" && !p.PhoneNumber.IsEmpty() {
		person.Phone = Phone(p.PhoneNumber)
	}
	if person.LID == "" && p.LID.Server == types.HiddenUserServer {
		person.LID = JID(p.LID)
	}
	return Participant{
		JID:          person.JID,
		LID:          person.LID,
		Phone:        person.Phone,
		IsAdmin:      p.IsAdmin || p.IsSuperAdmin,
		IsSuperAdmin: p.IsSuperAdmin,
		DisplayName:  p.DisplayName,
		Error:        p.Error,
	}
}

// NewGroup converts group metadata. Participants are included when present.
func NewGroup(info *types.GroupInfo) Group {
	g := Group{
		JID:                    JID(info.JID),
		Name:                   info.Name,
		NameSetAt:              UnixMs(info.NameSetAt),
		NameSetBy:              JID(info.NameSetBy),
		Topic:                  info.Topic,
		TopicID:                info.TopicID,
		TopicSetAt:             UnixMs(info.TopicSetAt),
		TopicSetBy:             JID(info.TopicSetBy),
		CreatedAt:              UnixMs(info.GroupCreated),
		IsAnnounce:             info.IsAnnounce,
		IsLocked:               info.IsLocked,
		IsEphemeral:            info.IsEphemeral,
		EphemeralSec:           info.DisappearingTimer,
		IsParent:               info.IsParent,
		ParentJID:              JID(info.LinkedParentJID),
		IsDefaultSubGroup:      info.IsDefaultSubGroup,
		IsJoinApprovalRequired: info.IsJoinApprovalRequired,
		MemberAddMode:          string(info.MemberAddMode),
		AddressingMode:         string(info.AddressingMode),
		Size:                   info.ParticipantCount,
	}
	if !info.OwnerJID.IsEmpty() {
		owner := NewPerson(info.OwnerJID, info.OwnerPN)
		g.Owner = &owner
	}
	if len(info.Participants) > 0 {
		g.Participants = make([]Participant, 0, len(info.Participants))
		for _, p := range info.Participants {
			g.Participants = append(g.Participants, NewParticipant(p))
		}
		if g.Size == 0 {
			g.Size = len(info.Participants)
		}
	}
	return g
}

// NewNewsletter converts newsletter metadata.
func NewNewsletter(meta *types.NewsletterMetadata) Newsletter {
	n := Newsletter{
		JID:         JID(meta.ID),
		Name:        meta.ThreadMeta.Name.Text,
		Description: meta.ThreadMeta.Description.Text,
		Subscribers: meta.ThreadMeta.SubscriberCount,
		Verified:    meta.ThreadMeta.VerificationState == types.NewsletterVerificationStateVerified,
		State:       string(meta.State.Type),
		InviteCode:  meta.ThreadMeta.InviteCode,
		CreatedAt:   UnixMs(meta.ThreadMeta.CreationTime.Time),
	}
	if meta.ThreadMeta.Picture != nil {
		n.PictureID = meta.ThreadMeta.Picture.ID
	} else {
		n.PictureID = meta.ThreadMeta.Preview.ID
	}
	if meta.ViewerMeta != nil {
		n.Role = string(meta.ViewerMeta.Role)
		n.Muted = meta.ViewerMeta.Mute == types.NewsletterMuteOn
	}
	return n
}

// NewPrivacy converts privacy settings.
func NewPrivacy(s types.PrivacySettings) Privacy {
	return Privacy{
		GroupAdd:     string(s.GroupAdd),
		LastSeen:     string(s.LastSeen),
		Status:       string(s.Status),
		Profile:      string(s.Profile),
		ReadReceipts: string(s.ReadReceipts),
		Online:       string(s.Online),
		CallAdd:      string(s.CallAdd),
		Messages:     string(s.Messages),
		Defense:      string(s.Defense),
		Stickers:     string(s.Stickers),
	}
}
