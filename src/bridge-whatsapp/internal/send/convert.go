package send

import (
	"strconv"
	"time"

	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

func unixMs(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UnixMilli()
}

// participantJSON converts a group member (or a per-member result).
func participantJSON(gp types.GroupParticipant) wajson.Participant {
	p := wajson.Participant{
		JID:          wajson.JID(gp.JID),
		IsAdmin:      gp.IsAdmin,
		IsSuperAdmin: gp.IsSuperAdmin,
		DisplayName:  gp.DisplayName,
		Error:        gp.Error,
	}
	person := wajson.NewPerson(gp.JID, gp.LID)
	p.LID = person.LID
	p.Phone = person.Phone
	if p.Phone == "" {
		p.Phone = wajson.Phone(gp.PhoneNumber)
	}
	return p
}

func participantsJSON(list []types.GroupParticipant) []wajson.Participant {
	out := make([]wajson.Participant, 0, len(list))
	for _, gp := range list {
		out = append(out, participantJSON(gp))
	}
	return out
}

// groupJSON converts a group / community.
func groupJSON(info *types.GroupInfo) wajson.Group {
	g := wajson.Group{
		JID:                    wajson.JID(info.JID),
		Name:                   info.Name,
		NameSetAt:              unixMs(info.NameSetAt),
		NameSetBy:              wajson.JID(info.NameSetBy),
		Topic:                  info.Topic,
		TopicID:                info.TopicID,
		TopicSetAt:             unixMs(info.TopicSetAt),
		TopicSetBy:             wajson.JID(info.TopicSetBy),
		CreatedAt:              unixMs(info.GroupCreated),
		IsAnnounce:             info.IsAnnounce,
		IsLocked:               info.IsLocked,
		IsEphemeral:            info.IsEphemeral,
		EphemeralSec:           info.DisappearingTimer,
		IsParent:               info.IsParent,
		ParentJID:              wajson.JID(info.LinkedParentJID),
		IsDefaultSubGroup:      info.IsDefaultSubGroup,
		IsJoinApprovalRequired: info.IsJoinApprovalRequired,
		MemberAddMode:          string(info.MemberAddMode),
		AddressingMode:         string(info.AddressingMode),
		Size:                   info.ParticipantCount,
		Participants:           participantsJSON(info.Participants),
	}
	if g.Size == 0 {
		g.Size = len(info.Participants)
	}
	if !info.OwnerJID.IsEmpty() {
		owner := wajson.NewPerson(info.OwnerJID, info.OwnerPN)
		g.Owner = &owner
	}
	return g
}

// NewsletterJSON is the Newsletter shape of the contract.
type NewsletterJSON struct {
	JID         string `json:"jid"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Subscribers int    `json:"subscribers,omitempty"`
	PictureID   string `json:"pictureId,omitempty"`
	Role        string `json:"role,omitempty"`
	Muted       bool   `json:"muted,omitempty"`
	Verified    bool   `json:"verified,omitempty"`
	State       string `json:"state,omitempty"`
	InviteCode  string `json:"inviteCode,omitempty"`
}

func newsletterJSON(meta *types.NewsletterMetadata) NewsletterJSON {
	tm := meta.ThreadMeta
	n := NewsletterJSON{
		JID:         wajson.JID(meta.ID),
		Name:        tm.Name.Text,
		Description: tm.Description.Text,
		Subscribers: tm.SubscriberCount,
		Verified:    tm.VerificationState == types.NewsletterVerificationStateVerified,
		State:       string(meta.State.Type),
		InviteCode:  tm.InviteCode,
	}
	if tm.Picture != nil && tm.Picture.ID != "" {
		n.PictureID = tm.Picture.ID
	} else if tm.Preview.ID != "" {
		n.PictureID = tm.Preview.ID
	}
	if meta.ViewerMeta != nil {
		n.Role = string(meta.ViewerMeta.Role)
		n.Muted = meta.ViewerMeta.Mute == types.NewsletterMuteOn
	}
	return n
}

// newsletterMessageJSON converts a fetched channel post (plain media).
func newsletterMessageJSON(chat types.JID, nm *types.NewsletterMessage) wajson.Message {
	m := wajson.Message{
		ID:        string(nm.MessageID),
		Chat:      wajson.JID(chat),
		ChatType:  wajson.ChatNewsletter,
		Sender:    wajson.JID(chat),
		Timestamp: unixMs(nm.Timestamp),
		Newsletter: &wajson.NewsletterMeta{
			ServerID:  int64(nm.MessageServerID),
			Views:     int64(nm.ViewsCount),
			Reactions: nm.ReactionCounts,
		},
	}
	if m.ID == "" {
		m.ID = strconv.Itoa(nm.MessageServerID)
	}
	fillContent(&m, nm.Message, true)
	return m
}

// mediaRefOf builds a MediaRef from a downloadable proto message.
func mediaRefOf(mediaType, url, directPath, mimetype string, key, sha, encSha []byte, length uint64, plain bool) wajson.MediaRef {
	if plain {
		mediaType = "newsletter"
	}
	return wajson.MediaRef{
		MediaType: mediaType, DirectPath: directPath, URL: url, MediaKey: key,
		FileSHA256: sha, FileEncSHA256: encSha, FileLength: length, Mimetype: mimetype,
	}
}

// fillContent fills Type / Text / Attachments / Location / Contacts / Poll of
// a message from its proto content. plain marks unencrypted channel media.
func fillContent(m *wajson.Message, msg *waE2E.Message, plain bool) {
	if msg == nil {
		m.Type = wajson.TypeUnsupported
		return
	}
	if inner := msg.GetViewOnceMessage().GetMessage(); inner != nil {
		m.ViewOnce = true
		msg = inner
	} else if inner := msg.GetViewOnceMessageV2().GetMessage(); inner != nil {
		m.ViewOnce = true
		msg = inner
	}
	switch {
	case msg.Conversation != nil:
		m.Type = wajson.TypeText
		m.Text = msg.GetConversation()
	case msg.ExtendedTextMessage != nil:
		ext := msg.GetExtendedTextMessage()
		m.Type = wajson.TypeText
		m.Text = ext.GetText()
		if ext.GetMatchedText() != "" {
			m.LinkPreview = &wajson.LinkPreview{URL: ext.GetMatchedText(), Title: ext.GetTitle(), Description: ext.GetDescription(), Thumbnail: ext.GetJPEGThumbnail()}
		}
	case msg.ImageMessage != nil:
		x := msg.GetImageMessage()
		m.Type = wajson.TypeImage
		m.Text = x.GetCaption()
		m.ViewOnce = m.ViewOnce || x.GetViewOnce()
		m.Attachments = []wajson.Attachment{{
			Kind: wajson.KindImage, Mimetype: x.GetMimetype(), Size: x.GetFileLength(),
			Width: x.GetWidth(), Height: x.GetHeight(), Thumbnail: x.GetJPEGThumbnail(),
			MediaRef: mediaRefOf("image", x.GetURL(), x.GetDirectPath(), x.GetMimetype(), x.GetMediaKey(), x.GetFileSHA256(), x.GetFileEncSHA256(), x.GetFileLength(), plain),
		}}
	case msg.VideoMessage != nil:
		x := msg.GetVideoMessage()
		kind := wajson.KindVideo
		if x.GetGifPlayback() {
			kind = wajson.KindGIF
		}
		m.Type = kind
		m.Text = x.GetCaption()
		m.ViewOnce = m.ViewOnce || x.GetViewOnce()
		m.Attachments = []wajson.Attachment{{
			Kind: kind, Mimetype: x.GetMimetype(), Size: x.GetFileLength(), Width: x.GetWidth(),
			Height: x.GetHeight(), DurationSec: x.GetSeconds(), Thumbnail: x.GetJPEGThumbnail(),
			MediaRef: mediaRefOf("video", x.GetURL(), x.GetDirectPath(), x.GetMimetype(), x.GetMediaKey(), x.GetFileSHA256(), x.GetFileEncSHA256(), x.GetFileLength(), plain),
		}}
	case msg.AudioMessage != nil:
		x := msg.GetAudioMessage()
		kind := wajson.KindAudio
		if x.GetPTT() {
			kind = wajson.KindVoice
		}
		m.Type = kind
		m.Attachments = []wajson.Attachment{{
			Kind: kind, Mimetype: x.GetMimetype(), Size: x.GetFileLength(), DurationSec: x.GetSeconds(),
			Waveform: x.GetWaveform(),
			MediaRef: mediaRefOf("audio", x.GetURL(), x.GetDirectPath(), x.GetMimetype(), x.GetMediaKey(), x.GetFileSHA256(), x.GetFileEncSHA256(), x.GetFileLength(), plain),
		}}
	case msg.DocumentMessage != nil:
		x := msg.GetDocumentMessage()
		m.Type = wajson.TypeDocument
		m.Text = x.GetCaption()
		m.Attachments = []wajson.Attachment{{
			Kind: wajson.KindDocument, Mimetype: x.GetMimetype(), FileName: x.GetFileName(), Size: x.GetFileLength(),
			PageCount: x.GetPageCount(), Thumbnail: x.GetJPEGThumbnail(),
			MediaRef: mediaRefOf("document", x.GetURL(), x.GetDirectPath(), x.GetMimetype(), x.GetMediaKey(), x.GetFileSHA256(), x.GetFileEncSHA256(), x.GetFileLength(), plain),
		}}
	case msg.StickerMessage != nil:
		x := msg.GetStickerMessage()
		m.Type = wajson.TypeSticker
		m.Attachments = []wajson.Attachment{{
			Kind: wajson.KindSticker, Mimetype: x.GetMimetype(), Size: x.GetFileLength(), Width: x.GetWidth(),
			Height: x.GetHeight(), Animated: x.GetIsAnimated(), Lottie: x.GetIsLottie(),
			MediaRef: mediaRefOf("sticker", x.GetURL(), x.GetDirectPath(), x.GetMimetype(), x.GetMediaKey(), x.GetFileSHA256(), x.GetFileEncSHA256(), x.GetFileLength(), plain),
		}}
	case msg.LocationMessage != nil:
		x := msg.GetLocationMessage()
		m.Type = wajson.TypeLocation
		m.Location = &wajson.Location{Latitude: x.GetDegreesLatitude(), Longitude: x.GetDegreesLongitude(), Name: x.GetName(), Address: x.GetAddress(), URL: x.GetURL(), Accuracy: x.GetAccuracyInMeters()}
	case msg.ContactMessage != nil:
		x := msg.GetContactMessage()
		m.Type = wajson.TypeContact
		m.Contacts = []wajson.VCard{{DisplayName: x.GetDisplayName(), VCard: x.GetVcard()}}
	case msg.ContactsArrayMessage != nil:
		m.Type = wajson.TypeContact
		for _, c := range msg.GetContactsArrayMessage().GetContacts() {
			m.Contacts = append(m.Contacts, wajson.VCard{DisplayName: c.GetDisplayName(), VCard: c.GetVcard()})
		}
	default:
		poll := msg.GetPollCreationMessage()
		if poll == nil {
			poll = msg.GetPollCreationMessageV2()
		}
		if poll == nil {
			poll = msg.GetPollCreationMessageV3()
		}
		if poll == nil {
			m.Type = wajson.TypeUnsupported
			return
		}
		m.Type = wajson.TypePoll
		p := &wajson.Poll{Name: poll.GetName(), SelectableCount: poll.GetSelectableOptionsCount(), Options: []string{}}
		for _, o := range poll.GetOptions() {
			p.Options = append(p.Options, o.GetOptionName())
		}
		m.Poll = p
	}
}

// PrivacyJSON is the Privacy shape of the contract.
type PrivacyJSON struct {
	GroupAdd     string `json:"groupAdd"`
	LastSeen     string `json:"lastSeen"`
	Status       string `json:"status"`
	Profile      string `json:"profile"`
	ReadReceipts string `json:"readReceipts"`
	Online       string `json:"online"`
	CallAdd      string `json:"callAdd"`
	Messages     string `json:"messages"`
	Defense      string `json:"defense"`
	Stickers     string `json:"stickers"`
}

func privacyJSON(ps types.PrivacySettings) PrivacyJSON {
	return PrivacyJSON{
		GroupAdd: string(ps.GroupAdd), LastSeen: string(ps.LastSeen), Status: string(ps.Status),
		Profile: string(ps.Profile), ReadReceipts: string(ps.ReadReceipts), Online: string(ps.Online),
		CallAdd: string(ps.CallAdd), Messages: string(ps.Messages), Defense: string(ps.Defense),
		Stickers: string(ps.Stickers),
	}
}
