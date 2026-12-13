package recv

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"go.mau.fi/whatsmeow"
	waBinary "go.mau.fi/whatsmeow/binary"
	"go.mau.fi/whatsmeow/proto/waCommon"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waHistorySync"
	"go.mau.fi/whatsmeow/proto/waSyncAction"
	"go.mau.fi/whatsmeow/proto/waVnameCert"
	"go.mau.fi/whatsmeow/proto/waWeb"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"google.golang.org/protobuf/proto"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

var update = flag.Bool("update", false, "rewrite the golden fixtures in testdata/events")

const goldenDir = "../../testdata/events"

// Fake identities (realistic shapes, not real people).
var (
	ownPN    = types.NewJID("84901234567", types.DefaultUserServer)
	ownLID   = types.NewJID("111111111111111", types.HiddenUserServer)
	peerPN   = types.NewJID("84912345678", types.DefaultUserServer)
	peerLID  = types.NewJID("222222222222222", types.HiddenUserServer)
	memberPN = types.NewJID("14155550123", types.DefaultUserServer)
	membLID  = types.NewJID("333333333333333", types.HiddenUserServer)
	group    = types.NewJID("120363012345678901", types.GroupServer)
	channel  = types.NewJID("120363098765432109", types.NewsletterServer)
	baseTime = time.Unix(1765500000, 0)
)

var altMap = map[types.JID]types.JID{
	ownPN: ownLID, ownLID: ownPN,
	peerPN: peerLID, peerLID: peerPN,
	memberPN: membLID, membLID: memberPN,
}

func testClient() *whatsmeow.Client {
	dev := *store.NoopDevice
	id := ownPN
	dev.ID = &id
	dev.LID = ownLID
	return whatsmeow.NewClient(&dev, nil)
}

func newTestConverter() *Converter {
	cli := testClient()
	return &Converter{
		Own: func() (types.JID, types.JID) { return ownPN, ownLID },
		Alt: func(j types.JID) types.JID { return altMap[j.ToNonAD()] },
		DecryptPollVote: func(*events.Message) (*waE2E.PollVoteMessage, error) {
			return &waE2E.PollVoteMessage{SelectedOptions: [][]byte{hashBytes("Thứ bảy")}}, nil
		},
		DecryptReaction: func(*events.Message) (*waE2E.ReactionMessage, error) {
			return nil, errors.New("not used")
		},
		ParseWeb: cli.ParseWebMessage,
	}
}

func hashBytes(s string) []byte {
	b, _ := hexDecode(OptionHash(s))
	return b
}

func hexDecode(s string) ([]byte, error) {
	out := make([]byte, len(s)/2)
	for i := 0; i < len(out); i++ {
		var v byte
		for _, ch := range s[2*i : 2*i+2] {
			v <<= 4
			switch {
			case ch >= '0' && ch <= '9':
				v |= byte(ch - '0')
			case ch >= 'a' && ch <= 'f':
				v |= byte(ch-'a') + 10
			}
		}
		out[i] = v
	}
	return out, nil
}

// dmIn is an incoming private message from the peer (LID addressing).
func dmIn(id string) types.MessageInfo {
	return types.MessageInfo{
		MessageSource: types.MessageSource{Chat: peerLID, Sender: peerLID, SenderAlt: peerPN, AddressingMode: types.AddressingModeLID},
		ID:            id, PushName: "Lan Nguyễn", Timestamp: baseTime, Type: "text",
	}
}

// groupIn is an incoming group message from a member.
func groupIn(id string) types.MessageInfo {
	return types.MessageInfo{
		MessageSource: types.MessageSource{Chat: group, Sender: dev(membLID, 3), SenderAlt: memberPN, IsGroup: true, AddressingMode: types.AddressingModeLID},
		ID:            id, PushName: "Mike", Timestamp: baseTime, Type: "text",
	}
}

func media() (string, []byte, []byte, []byte, uint64) {
	return "/v/t62.7118-24/11111111_222222222_333333333_n.enc?ccb=11-4", []byte{1, 2, 3, 4, 5, 6, 7, 8}, []byte{9, 9, 9, 9}, []byte{8, 8, 8, 8}, 123456
}

type tc struct {
	name string
	evt  any
}

func msg(info types.MessageInfo, m *waE2E.Message) *events.Message {
	return &events.Message{Info: info, Message: m, RawMessage: m}
}

func cases() []tc {
	dp, mk, sha, encSha, size := media()
	ctxQuote := &waE2E.ContextInfo{
		StanzaID: proto.String("3EB0AAAAAAAAAAAAAAAA"), Participant: proto.String(ownPN.String()),
		QuotedMessage: &waE2E.Message{Conversation: proto.String("Giá áo này bao nhiêu?")},
	}
	poll := &waE2E.PollCreationMessage{
		Name: proto.String("Họp nhóm ngày nào?"), SelectableOptionsCount: proto.Uint32(1),
		Options: []*waE2E.PollCreationMessage_Option{{OptionName: proto.String("Thứ bảy")}, {OptionName: proto.String("Chủ nhật")}},
	}
	ownDM := types.MessageInfo{
		MessageSource: types.MessageSource{Chat: peerPN, Sender: dev(ownPN, 2), IsFromMe: true, RecipientAlt: peerLID},
		ID:            "3EB0OWN000000000001", Timestamp: baseTime,
	}
	viewOnce := msg(dmIn("3EB0VIEWONCE00001"), &waE2E.Message{ImageMessage: &waE2E.ImageMessage{
		Mimetype: proto.String("image/jpeg"), DirectPath: proto.String(dp), MediaKey: mk, FileSHA256: sha, FileEncSHA256: encSha,
		FileLength: proto.Uint64(size), Width: proto.Uint32(720), Height: proto.Uint32(1280), ViewOnce: proto.Bool(true),
	}})
	viewOnce.IsViewOnce, viewOnce.IsViewOnceV2 = true, true
	ephemeral := msg(dmIn("3EB0EPHEMERAL0001"), &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{
		Text: proto.String("Tin này tự huỷ sau 7 ngày"), ContextInfo: &waE2E.ContextInfo{Expiration: proto.Uint32(604800)},
	}})
	ephemeral.IsEphemeral = true
	sticker := msg(dmIn("3EB0STICKER00001"), &waE2E.Message{StickerMessage: &waE2E.StickerMessage{
		Mimetype: proto.String("image/webp"), DirectPath: proto.String(dp), MediaKey: mk, FileSHA256: sha, FileEncSHA256: encSha,
		FileLength: proto.Uint64(24680), Width: proto.Uint32(512), Height: proto.Uint32(512), IsAnimated: proto.Bool(true),
	}})
	newsletterInfo := types.MessageInfo{
		MessageSource: types.MessageSource{Chat: channel, Sender: channel},
		ID:            "99", ServerID: 128, Timestamp: baseTime,
	}
	statusInfo := types.MessageInfo{
		MessageSource: types.MessageSource{Chat: types.StatusBroadcastJID, Sender: peerLID, SenderAlt: peerPN},
		ID:            "3EB0STATUS000001", PushName: "Lan Nguyễn", Timestamp: baseTime,
	}
	ownEdit := ownDM
	ownEdit.ID = "3EB0EDIT0000000001"
	ownEdit.Edit = types.EditAttributeMessageEdit
	callOffer := &events.CallOffer{
		BasicCallMeta: types.BasicCallMeta{From: dev(peerLID, 1), Timestamp: baseTime, CallCreator: peerLID, CallCreatorAlt: peerPN, CallID: "C0FFEE1234567890"},
		Data:          &waBinary.Node{Tag: "offer", Content: []waBinary.Node{{Tag: "video"}}},
	}
	name := "Nhóm khách sỉ"
	return []tc{
		{"message_text", msg(dmIn("3EB0TEXT000000001"), &waE2E.Message{Conversation: proto.String("Chào shop, *còn hàng* _không_ ạ? ~giá cũ~ ```code```")})},
		{"message_mentions", msg(groupIn("3EB0MENTION00001"), &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{
			Text:        proto.String("@84901234567 @all xem giúp đơn này"),
			ContextInfo: &waE2E.ContextInfo{MentionedJID: []string{ownPN.String()}, NonJIDMentions: proto.Uint32(1)},
		}})},
		{"message_quote_reply", msg(dmIn("3EB0REPLY0000001"), &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{
			Text: proto.String("150k nha chị"), ContextInfo: ctxQuote,
		}})},
		{"message_forwarded", msg(dmIn("3EB0FORWARD00001"), &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{
			Text: proto.String("Khuyến mãi cuối tuần"), ContextInfo: &waE2E.ContextInfo{IsForwarded: proto.Bool(true), ForwardingScore: proto.Uint32(5)},
		}})},
		{"message_link_preview", msg(dmIn("3EB0LINK00000001"), &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{
			Text: proto.String("Xem ở đây https://example.com/san-pham/ao-thun"), MatchedText: proto.String("https://example.com/san-pham/ao-thun"),
			Title: proto.String("Áo thun cotton"), Description: proto.String("Áo thun 100% cotton"), JPEGThumbnail: []byte{0xff, 0xd8, 0xff},
		}})},
		{"message_image", msg(dmIn("3EB0IMAGE0000001"), &waE2E.Message{ImageMessage: &waE2E.ImageMessage{
			Caption: proto.String("Mẫu mới"), Mimetype: proto.String("image/jpeg"), URL: proto.String("https://mmg.whatsapp.net" + dp),
			DirectPath: proto.String(dp), MediaKey: mk, FileSHA256: sha, FileEncSHA256: encSha, FileLength: proto.Uint64(size),
			Width: proto.Uint32(1080), Height: proto.Uint32(1350), JPEGThumbnail: []byte{0xff, 0xd8, 0xff},
		}})},
		{"message_video", msg(dmIn("3EB0VIDEO0000001"), &waE2E.Message{VideoMessage: &waE2E.VideoMessage{
			Caption: proto.String("Video thử đồ"), Mimetype: proto.String("video/mp4"), DirectPath: proto.String(dp), MediaKey: mk,
			FileSHA256: sha, FileEncSHA256: encSha, FileLength: proto.Uint64(4567890), Seconds: proto.Uint32(32), Width: proto.Uint32(720), Height: proto.Uint32(1280),
		}})},
		{"message_gif", msg(dmIn("3EB0GIF000000001"), &waE2E.Message{VideoMessage: &waE2E.VideoMessage{
			Mimetype: proto.String("video/mp4"), DirectPath: proto.String(dp), MediaKey: mk, FileSHA256: sha, FileEncSHA256: encSha,
			FileLength: proto.Uint64(345678), Seconds: proto.Uint32(3), GifPlayback: proto.Bool(true), Width: proto.Uint32(480), Height: proto.Uint32(270),
		}})},
		{"message_audio", msg(dmIn("3EB0AUDIO0000001"), &waE2E.Message{AudioMessage: &waE2E.AudioMessage{
			Mimetype: proto.String("audio/mpeg"), DirectPath: proto.String(dp), MediaKey: mk, FileSHA256: sha, FileEncSHA256: encSha,
			FileLength: proto.Uint64(2345678), Seconds: proto.Uint32(185),
		}})},
		{"message_voice", msg(dmIn("3EB0VOICE0000001"), &waE2E.Message{AudioMessage: &waE2E.AudioMessage{
			Mimetype: proto.String("audio/ogg; codecs=opus"), DirectPath: proto.String(dp), MediaKey: mk, FileSHA256: sha, FileEncSHA256: encSha,
			FileLength: proto.Uint64(23456), Seconds: proto.Uint32(7), PTT: proto.Bool(true), Waveform: bytes.Repeat([]byte{0, 25, 50, 75, 100, 75, 50, 25}, 8),
		}})},
		{"message_document", msg(dmIn("3EB0DOC000000001"), &waE2E.Message{DocumentMessage: &waE2E.DocumentMessage{
			Caption: proto.String("Báo giá tháng 12"), FileName: proto.String("bao-gia-12.pdf"), Mimetype: proto.String("application/pdf"),
			DirectPath: proto.String(dp), MediaKey: mk, FileSHA256: sha, FileEncSHA256: encSha, FileLength: proto.Uint64(987654), PageCount: proto.Uint32(4),
		}})},
		{"message_sticker", sticker},
		{"message_location", msg(dmIn("3EB0LOCATION0001"), &waE2E.Message{LocationMessage: &waE2E.LocationMessage{
			DegreesLatitude: proto.Float64(21.028511), DegreesLongitude: proto.Float64(105.804817), Name: proto.String("Hồ Gươm"),
			Address: proto.String("Hoàn Kiếm, Hà Nội"), AccuracyInMeters: proto.Uint32(12),
		}})},
		{"message_live_location", msg(dmIn("3EB0LIVELOC00001"), &waE2E.Message{LiveLocationMessage: &waE2E.LiveLocationMessage{
			DegreesLatitude: proto.Float64(10.776889), DegreesLongitude: proto.Float64(106.700806), Caption: proto.String("Đang tới"),
			AccuracyInMeters: proto.Uint32(20), SequenceNumber: proto.Int64(3),
		}})},
		{"message_contact", msg(dmIn("3EB0CONTACT00001"), &waE2E.Message{ContactMessage: &waE2E.ContactMessage{
			DisplayName: proto.String("Kho Hà Nội"), Vcard: proto.String("BEGIN:VCARD\nVERSION:3.0\nFN:Kho Hà Nội\nTEL;type=CELL;waid=84987000111:+84 987 000 111\nEND:VCARD"),
		}})},
		{"message_contacts_array", msg(dmIn("3EB0CONTACTS0001"), &waE2E.Message{ContactsArrayMessage: &waE2E.ContactsArrayMessage{
			DisplayName: proto.String("2 liên hệ"),
			Contacts: []*waE2E.ContactMessage{
				{DisplayName: proto.String("Anh Tuấn"), Vcard: proto.String("BEGIN:VCARD\nVERSION:3.0\nFN:Anh Tuấn\nTEL;waid=84987000222:+84 987 000 222\nEND:VCARD")},
				{DisplayName: proto.String("Chị Hoa"), Vcard: proto.String("BEGIN:VCARD\nVERSION:3.0\nFN:Chị Hoa\nTEL;waid=6281234567890:+62 812 3456 7890\nEND:VCARD")},
			},
		}})},
		{"message_poll", msg(groupIn("3EB0POLL00000001"), &waE2E.Message{PollCreationMessageV3: poll})},
		{"message_event", msg(groupIn("3EB0EVENT0000001"), &waE2E.Message{EventMessage: &waE2E.EventMessage{
			Name: proto.String("Livestream xả kho"), Description: proto.String("Giảm 50%"), StartTime: proto.Int64(1765900000), EndTime: proto.Int64(1765907200),
			Location: &waE2E.LocationMessage{DegreesLatitude: proto.Float64(21.0), DegreesLongitude: proto.Float64(105.8), Name: proto.String("Kho")},
		}})},
		{"message_view_once", viewOnce},
		{"message_ephemeral", ephemeral},
		{"message_system_ephemeral_setting", msg(dmIn("3EB0EPHSET000001"), &waE2E.Message{ProtocolMessage: &waE2E.ProtocolMessage{
			Type: waE2E.ProtocolMessage_EPHEMERAL_SETTING.Enum(), EphemeralExpiration: proto.Uint32(86400),
		}})},
		{"message_system_call_log", msg(dmIn("3EB0CALLLOG00001"), &waE2E.Message{CallLogMesssage: &waE2E.CallLogMessage{
			IsVideo: proto.Bool(false), CallOutcome: waE2E.CallLogMessage_MISSED.Enum(), DurationSecs: proto.Int64(0),
		}})},
		{"message_system_pin", msg(groupIn("3EB0PIN000000001"), &waE2E.Message{PinInChatMessage: &waE2E.PinInChatMessage{
			Key:  &waCommon.MessageKey{RemoteJID: proto.String(group.String()), FromMe: proto.Bool(false), ID: proto.String("3EB0POLL00000001"), Participant: proto.String(membLID.String())},
			Type: waE2E.PinInChatMessage_PIN_FOR_ALL.Enum(), SenderTimestampMS: proto.Int64(1765500000000),
		}})},
		{"message_unsupported", msg(dmIn("3EB0ORDER0000001"), &waE2E.Message{OrderMessage: &waE2E.OrderMessage{OrderID: proto.String("123")}})},
		{"message_group_invite", msg(dmIn("3EB0INVITE000001"), &waE2E.Message{GroupInviteMessage: &waE2E.GroupInviteMessage{
			GroupJID: proto.String(group.String()), InviteCode: proto.String("AbCdEfGh123"), GroupName: proto.String(name),
			Caption: proto.String("Vào nhóm nhé"), InviteExpiration: proto.Int64(1766000000),
		}})},
		{"message_placeholder", msg(dmIn("3EB0PLACEHOLD001"), &waE2E.Message{PlaceholderMessage: &waE2E.PlaceholderMessage{}})},
		{"message_own_dm", msg(ownDM, &waE2E.Message{Conversation: proto.String("Dạ shop gửi ạ")})},
		{"message_group", msg(groupIn("3EB0GROUP0000001"), &waE2E.Message{Conversation: proto.String("Đơn của mình tới chưa?")})},
		{"message_newsletter", msg(newsletterInfo, &waE2E.Message{ImageMessage: &waE2E.ImageMessage{
			Caption: proto.String("Bộ sưu tập mới"), Mimetype: proto.String("image/jpeg"), DirectPath: proto.String("/o1/v/t24/f2/m233/newsletter-image"),
			FileSHA256: sha, FileLength: proto.Uint64(54321), Width: proto.Uint32(1080), Height: proto.Uint32(1080),
		}})},
		{"message_status", msg(statusInfo, &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{Text: proto.String("Hôm nay nghỉ bán")}})},
		{"messageEdit", msg(ownEdit, &waE2E.Message{ProtocolMessage: &waE2E.ProtocolMessage{
			Type: waE2E.ProtocolMessage_MESSAGE_EDIT.Enum(), TimestampMS: proto.Int64(1765500060000),
			Key:           &waCommon.MessageKey{RemoteJID: proto.String(peerPN.String()), FromMe: proto.Bool(true), ID: proto.String("3EB0OWN000000000001")},
			EditedMessage: &waE2E.Message{Conversation: proto.String("Dạ shop gửi rồi ạ")},
		}})},
		{"messageRevoke", msg(dmIn("3EB0REVOKE000001"), &waE2E.Message{ProtocolMessage: &waE2E.ProtocolMessage{
			Type: waE2E.ProtocolMessage_REVOKE.Enum(),
			Key:  &waCommon.MessageKey{RemoteJID: proto.String(peerLID.String()), FromMe: proto.Bool(true), ID: proto.String("3EB0TEXT000000001")},
		}})},
		{"reaction", msg(dmIn("3EB0REACT0000001"), &waE2E.Message{ReactionMessage: &waE2E.ReactionMessage{
			Key:  &waCommon.MessageKey{RemoteJID: proto.String(peerLID.String()), FromMe: proto.Bool(false), ID: proto.String("3EB0OWN000000000001")},
			Text: proto.String("❤️"), SenderTimestampMS: proto.Int64(1765500030000),
		}})},
		{"reaction_removed", msg(groupIn("3EB0REACT0000002"), &waE2E.Message{ReactionMessage: &waE2E.ReactionMessage{
			Key:  &waCommon.MessageKey{RemoteJID: proto.String(group.String()), FromMe: proto.Bool(false), ID: proto.String("3EB0OWN000000000001"), Participant: proto.String(ownLID.String())},
			Text: proto.String(""), SenderTimestampMS: proto.Int64(1765500031000),
		}})},
		{"pollVote", msg(groupIn("3EB0VOTE00000001"), &waE2E.Message{PollUpdateMessage: &waE2E.PollUpdateMessage{
			PollCreationMessageKey: &waCommon.MessageKey{RemoteJID: proto.String(group.String()), FromMe: proto.Bool(false), ID: proto.String("3EB0POLL00000001"), Participant: proto.String(membLID.String())},
			Vote:                   &waE2E.PollEncValue{EncPayload: []byte{1}, EncIV: []byte{2}}, SenderTimestampMS: proto.Int64(1765500040000),
		}})},
		{"undecryptable", &events.UndecryptableMessage{Info: groupIn("3EB0UNDECRYPT001"), IsUnavailable: true, UnavailableType: events.UnavailableTypeViewOnce}},
		{"receipt_read", &events.Receipt{MessageSource: types.MessageSource{Chat: peerLID, Sender: dev(peerLID, 0), SenderAlt: peerPN},
			MessageIDs: []types.MessageID{"3EB0OWN000000000001", "3EB0OWN000000000002"}, Timestamp: baseTime, Type: types.ReceiptTypeRead}},
		{"receipt_group_delivered", &events.Receipt{MessageSource: types.MessageSource{Chat: group, Sender: dev(membLID, 3), SenderAlt: memberPN, IsGroup: true},
			MessageIDs: []types.MessageID{"3EB0OWN000000000003"}, Timestamp: baseTime, Type: types.ReceiptTypeDelivered}},
		{"receipt_played", &events.Receipt{MessageSource: types.MessageSource{Chat: peerLID, Sender: peerLID},
			MessageIDs: []types.MessageID{"3EB0OWNVOICE00001"}, Timestamp: baseTime, Type: types.ReceiptTypePlayed}},
		{"typing", &events.ChatPresence{MessageSource: types.MessageSource{Chat: peerLID, Sender: peerLID}, State: types.ChatPresenceComposing}},
		{"typing_recording", &events.ChatPresence{MessageSource: types.MessageSource{Chat: group, Sender: membLID, SenderAlt: memberPN, IsGroup: true},
			State: types.ChatPresenceComposing, Media: types.ChatPresenceMediaAudio}},
		{"presence", &events.Presence{From: peerLID, Unavailable: true, LastSeen: baseTime}},
		{"identityChange", &events.IdentityChange{JID: peerLID, Timestamp: baseTime}},
		{"chatState_pin", &events.Pin{JID: peerLID, Timestamp: baseTime, Action: &waSyncAction.PinAction{Pinned: proto.Bool(true)}}},
		{"chatState_archive", &events.Archive{JID: group, Timestamp: baseTime, Action: &waSyncAction.ArchiveChatAction{Archived: proto.Bool(true)}, FromFullSync: true}},
		{"chatState_mute", &events.Mute{JID: group, Timestamp: baseTime, Action: &waSyncAction.MuteAction{Muted: proto.Bool(true), MuteEndTimestamp: proto.Int64(1765528800000)}}},
		{"chatState_mute_forever", &events.Mute{JID: peerLID, Timestamp: baseTime, Action: &waSyncAction.MuteAction{Muted: proto.Bool(true), MuteEndTimestamp: proto.Int64(-1)}}},
		{"chatState_read", &events.MarkChatAsRead{JID: peerLID, Timestamp: baseTime, Action: &waSyncAction.MarkChatAsReadAction{Read: proto.Bool(false)}}},
		{"chatState_star", &events.Star{ChatJID: group, SenderJID: membLID, MessageID: "3EB0IMAGE0000001", Timestamp: baseTime, Action: &waSyncAction.StarAction{Starred: proto.Bool(true)}}},
		{"chatState_delete", &events.DeleteChat{JID: peerLID, Timestamp: baseTime, DeleteMedia: true}},
		{"chatState_deleteForMe", &events.DeleteForMe{ChatJID: peerLID, IsFromMe: true, MessageID: "3EB0OWN000000000001", Timestamp: baseTime,
			Action: &waSyncAction.DeleteMessageForMeAction{DeleteMedia: proto.Bool(false)}}},
		{"chatState_clear", &events.ClearChat{JID: peerLID, Timestamp: baseTime}},
		{"chatState_label", &events.LabelAssociationChat{JID: peerLID, LabelID: "5", Timestamp: baseTime, Action: &waSyncAction.LabelAssociationAction{Labeled: proto.Bool(true)}}},
		{"chatState_labelEdit", &events.LabelEdit{LabelID: "5", Timestamp: baseTime, Action: &waSyncAction.LabelEditAction{Name: proto.String("Khách VIP"), Color: proto.Int32(3)}}},
		{"contact", &events.Contact{JID: peerPN, Timestamp: baseTime, Action: &waSyncAction.ContactAction{
			FullName: proto.String("Lan Nguyễn (Khách sỉ)"), FirstName: proto.String("Lan"), LidJID: proto.String(peerLID.String()),
		}}},
		{"contact_business", &events.BusinessName{JID: memberPN, NewBusinessName: "Mike's Store"}},
		{"pushName", &events.PushName{JID: peerLID, JIDAlt: peerPN, OldPushName: "Lan", NewPushName: "Lan Nguyễn"}},
		{"picture", &events.Picture{JID: group, Author: membLID, Timestamp: baseTime, PictureID: "1765500000"}},
		{"about", &events.UserAbout{JID: peerPN, Status: "Bán sỉ quần áo", Timestamp: baseTime}},
		{"blocklist", &events.Blocklist{Action: events.BlocklistActionModify, Changes: []events.BlocklistChange{{JID: memberPN, Action: events.BlocklistChangeActionBlock}}}},
		{"privacy", &events.PrivacySettings{NewSettings: types.PrivacySettings{
			GroupAdd: types.PrivacySettingContacts, LastSeen: types.PrivacySettingNone, Status: types.PrivacySettingContacts, Profile: types.PrivacySettingAll,
			ReadReceipts: types.PrivacySettingAll, Online: types.PrivacySettingMatchLastSeen, CallAdd: types.PrivacySettingAll, Messages: types.PrivacySettingAll,
			Defense: types.PrivacySettingOff, Stickers: types.PrivacySettingContacts,
		}, LastSeenChanged: true}},
		{"groupInfo", &events.GroupInfo{JID: group, Sender: &membLID, SenderPN: &memberPN, Timestamp: baseTime,
			Name: &types.GroupName{Name: name}, Announce: &types.GroupAnnounce{IsAnnounce: true},
			Ephemeral: &types.GroupEphemeral{IsEphemeral: true, DisappearingTimer: 604800},
			Join:      []types.JID{peerLID}, Leave: []types.JID{types.NewJID("444444444444444", types.HiddenUserServer)}, Promote: []types.JID{membLID}}},
		{"joinedGroup", &events.JoinedGroup{Reason: "invite", Sender: &membLID, SenderPN: &memberPN, GroupInfo: types.GroupInfo{
			JID: group, OwnerJID: membLID, OwnerPN: memberPN, GroupName: types.GroupName{Name: name},
			GroupTopic: types.GroupTopic{Topic: "Nhóm báo giá sỉ"}, GroupCreated: baseTime, AddressingMode: types.AddressingModeLID,
			MemberAddMode: types.GroupMemberAddModeAdmin,
			Participants: []types.GroupParticipant{
				{JID: membLID, LID: membLID, PhoneNumber: memberPN, IsAdmin: true, IsSuperAdmin: true},
				{JID: ownLID, LID: ownLID, PhoneNumber: ownPN},
				{JID: peerLID, LID: peerLID},
			},
		}}},
		{"newsletterLive", &events.NewsletterLiveUpdate{JID: channel, Time: baseTime, Messages: []*types.NewsletterMessage{
			{MessageServerID: 128, ViewsCount: 1520, ReactionCounts: map[string]int{"❤️": 42, "👍": 7}},
		}}},
		{"newsletterJoin", &events.NewsletterJoin{NewsletterMetadata: types.NewsletterMetadata{
			ID: channel, State: types.WrappedNewsletterState{Type: types.NewsletterStateActive},
			ThreadMeta: types.NewsletterThreadMetadata{Name: types.NewsletterText{Text: "Shop Lan - Hàng mới"}, SubscriberCount: 1234,
				InviteCode: "0029VaAbCdEf", VerificationState: types.NewsletterVerificationStateUnverified},
			ViewerMeta: &types.NewsletterViewerMetadata{Role: types.NewsletterRoleSubscriber, Mute: types.NewsletterMuteOff},
		}}},
		{"newsletterLeave", &events.NewsletterLeave{ID: channel, Role: types.NewsletterRoleSubscriber}},
		{"newsletterMute", &events.NewsletterMuteChange{ID: channel, Mute: types.NewsletterMuteOn}},
		{"call_offer", callOffer},
		{"call_terminate", &events.CallTerminate{BasicCallMeta: types.BasicCallMeta{From: dev(peerLID, 1), Timestamp: baseTime.Add(30 * time.Second),
			CallCreator: peerLID, CallID: "C0FFEE1234567890"}, Reason: "timeout"}},
		{"historyBatch", historySync()},
	}
}

func historySync() *events.HistorySync {
	web := func(id string, fromMe bool, ts uint64, m *waE2E.Message) *waHistorySync.HistorySyncMsg {
		return &waHistorySync.HistorySyncMsg{Message: &waWeb.WebMessageInfo{
			Key:              &waCommon.MessageKey{RemoteJID: proto.String(peerLID.String()), FromMe: proto.Bool(fromMe), ID: proto.String(id)},
			MessageTimestamp: proto.Uint64(ts), Message: m,
		}}
	}
	withReaction := web("3EB0HIST00000002", true, 1765400100, &waE2E.Message{Conversation: proto.String("Có ạ, size M còn 3 cái")})
	withReaction.Message.Reactions = []*waWeb.Reaction{{
		Key:  &waCommon.MessageKey{RemoteJID: proto.String(peerLID.String()), FromMe: proto.Bool(false), ID: proto.String("3EB0HIST00000002")},
		Text: proto.String("👍"), SenderTimestampMS: proto.Int64(1765400200000),
	}}
	groupMsg := &waHistorySync.HistorySyncMsg{Message: &waWeb.WebMessageInfo{
		Key:              &waCommon.MessageKey{RemoteJID: proto.String(group.String()), FromMe: proto.Bool(false), ID: proto.String("3EB0HIST00000003"), Participant: proto.String(membLID.String())},
		MessageTimestamp: proto.Uint64(1765400300), PushName: proto.String("Mike"),
		Message: &waE2E.Message{Conversation: proto.String("Chốt đơn 20 cái")},
	}}
	stub := &waHistorySync.HistorySyncMsg{Message: &waWeb.WebMessageInfo{
		Key:              &waCommon.MessageKey{RemoteJID: proto.String(group.String()), FromMe: proto.Bool(false), ID: proto.String("3EB0HIST00000004"), Participant: proto.String(membLID.String())},
		MessageTimestamp: proto.Uint64(1765400000), MessageStubType: waWeb.WebMessageInfo_GROUP_PARTICIPANT_ADD.Enum(),
		MessageStubParameters: []string{peerLID.String()},
	}}
	return &events.HistorySync{Data: &waHistorySync.HistorySync{
		SyncType: waHistorySync.HistorySync_RECENT.Enum(), ChunkOrder: proto.Uint32(1), Progress: proto.Uint32(40),
		PhoneNumberToLidMappings: []*waHistorySync.PhoneNumberToLIDMapping{{PnJID: proto.String("84933333333@s.whatsapp.net"), LidJID: proto.String("555555555555555@lid")}},
		Conversations: []*waHistorySync.Conversation{
			{
				ID: proto.String(peerLID.String()), PnJID: proto.String(peerPN.String()), UnreadCount: proto.Uint32(1), Pinned: proto.Uint32(1765400000),
				ConversationTimestamp: proto.Uint64(1765400100), EphemeralExpiration: proto.Uint32(0),
				Messages: []*waHistorySync.HistorySyncMsg{
					web("3EB0HIST00000001", false, 1765400000, &waE2E.Message{Conversation: proto.String("Còn size M không shop?")}),
					withReaction,
				},
			},
			{
				ID: proto.String(group.String()), Name: proto.String("Nhóm khách sỉ"), Archived: proto.Bool(true), ConversationTimestamp: proto.Uint64(1765400300),
				Messages: []*waHistorySync.HistorySyncMsg{groupMsg, stub},
			},
		},
		Pushnames: []*waHistorySync.Pushname{{ID: proto.String(peerPN.String()), Pushname: proto.String("Lan Nguyễn")}},
	}}
}

type golden struct {
	Type string `json:"type"`
	Data any    `json:"data"`
}

func render(outs []Out) []byte {
	g := make([]golden, 0, len(outs))
	for _, o := range outs {
		g = append(g, golden{Type: o.Type, Data: o.Data})
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	_ = enc.Encode(g)
	return buf.Bytes()
}

// TestGoldenEvents converts one fake event per contract event / message type
// and compares the JSON with testdata/events/<name>.json (go test -update
// rewrites them). The Node ingest tests load the same files.
func TestGoldenEvents(t *testing.T) {
	seen := map[string]bool{}
	for _, c := range cases() {
		t.Run(c.name, func(t *testing.T) {
			conv := newTestConverter()
			if c.name == "pollVote" {
				// The poll creation was seen earlier, so option names resolve.
				conv.Convert(msg(groupIn("3EB0POLL00000001"), &waE2E.Message{PollCreationMessageV3: &waE2E.PollCreationMessage{
					Name:    proto.String("Họp nhóm ngày nào?"),
					Options: []*waE2E.PollCreationMessage_Option{{OptionName: proto.String("Thứ bảy")}, {OptionName: proto.String("Chủ nhật")}},
				}}))
				conv.takePending()
			}
			outs := conv.Convert(c.evt)
			if len(outs) == 0 {
				t.Fatalf("no output")
			}
			for _, o := range outs {
				seen[o.Type] = true
			}
			got := render(outs)
			path := filepath.Join(goldenDir, c.name+".json")
			if *update {
				if err := os.MkdirAll(goldenDir, 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, got, 0o644); err != nil {
					t.Fatal(err)
				}
				return
			}
			want, err := os.ReadFile(path)
			if err != nil {
				t.Fatalf("missing golden %s (run go test ./internal/recv -update): %v", path, err)
			}
			if !bytes.Equal(bytes.ReplaceAll(want, []byte("\r\n"), []byte("\n")), got) {
				t.Fatalf("%s differs from golden:\n%s", c.name, got)
			}
		})
	}
	for _, typ := range []string{
		"message", "messageEdit", "messageRevoke", "reaction", "pollVote", "undecryptable", "receipt", "typing",
		"presence", "identityChange", "historyBatch", "historyProgress", "chatState", "contact", "pushName",
		"picture", "about", "lidMapping", "blocklist", "privacy", "groupInfo", "joinedGroup", "newsletterLive",
		"newsletterJoin", "newsletterLeave", "call",
	} {
		if !seen[typ] {
			t.Errorf("no golden case emits %q", typ)
		}
	}
}

func TestMessageDetails(t *testing.T) {
	conv := newTestConverter()
	outs := conv.Convert(msg(dmIn("X1"), &waE2E.Message{Conversation: proto.String("hi")}))
	if len(outs) != 2 || outs[0].Type != "lidMapping" || outs[1].Type != "message" {
		t.Fatalf("want lidMapping then message, got %+v", outs)
	}
	m := outs[1].Data.(wajson.Message)
	if m.Chat != "222222222222222@lid" || m.SenderPhone != "84912345678" || m.ChatPhone != "84912345678" || m.ChatType != wajson.ChatLID {
		t.Fatalf("identity: %+v", m)
	}
	// A second message from the same person does not repeat the mapping.
	if outs := conv.Convert(msg(dmIn("X2"), &waE2E.Message{Conversation: proto.String("again")})); len(outs) != 1 {
		t.Fatalf("mapping repeated: %+v", outs)
	}
	// Key distribution only: nothing to show.
	if outs := conv.Convert(msg(dmIn("X3"), &waE2E.Message{SenderKeyDistributionMessage: &waE2E.SenderKeyDistributionMessage{}})); len(outs) != 0 {
		t.Fatalf("skdm only should be dropped: %+v", outs)
	}
	// Bots / interop chats are ignored.
	bot := dmIn("X4")
	bot.Chat = types.NewJID("1313555", types.BotServer)
	if outs := conv.Convert(msg(bot, &waE2E.Message{Conversation: proto.String("x")})); len(outs) != 0 {
		t.Fatalf("bot chat should be dropped: %+v", outs)
	}
	// Incoming broadcast list messages land in the private chat.
	bc := dmIn("X5")
	bc.Chat = types.NewJID("1765500000", types.BroadcastServer)
	outs = conv.Convert(msg(bc, &waE2E.Message{Conversation: proto.String("x")}))
	if got := outs[len(outs)-1].Data.(wajson.Message).Chat; got != "222222222222222@lid" {
		t.Fatalf("broadcast chat: %s", got)
	}
}

func TestSplitConversations(t *testing.T) {
	mk := func(chat string, n int) wajson.HistoryConversation {
		c := wajson.HistoryConversation{Chat: chat, Messages: []wajson.Message{}}
		for i := 0; i < n; i++ {
			c.Messages = append(c.Messages, wajson.Message{ID: chat})
		}
		return c
	}
	batches := splitConversations([]wajson.HistoryConversation{mk("a", 3), mk("b", 7), mk("c", 0)}, 4)
	total := 0
	for _, b := range batches {
		n := 0
		for _, c := range b {
			n += len(c.Messages)
			if c.Messages == nil {
				t.Fatal("nil messages")
			}
		}
		if n > 4 {
			t.Fatalf("batch too large: %d", n)
		}
		total += n
	}
	if total != 10 || len(batches) != 3 {
		t.Fatalf("total %d batches %d", total, len(batches))
	}
}

func TestMutedUntil(t *testing.T) {
	if mutedUntil(false, 123) != 0 || mutedUntil(true, -1) != -1 || mutedUntil(true, 0) != -1 || mutedUntil(true, 1765528800000) != 1765528800000 {
		t.Fatal("mutedUntil")
	}
	if mutedUntilMs(store.MutedForever) != -1 || mutedUntilMs(time.Time{}) != 0 {
		t.Fatal("mutedUntilMs")
	}
}

func TestContentKind(t *testing.T) {
	if k := contentKind(&waE2E.Message{PaymentInviteMessage: &waE2E.PaymentInviteMessage{}}); k != "paymentInvite" {
		t.Fatalf("kind %q", k)
	}
	if k := contentKind(&waE2E.Message{MessageContextInfo: &waE2E.MessageContextInfo{}}); k != "" {
		t.Fatalf("kind %q", k)
	}
}

// dev returns j with a device number (multi-device sender JID).
func dev(j types.JID, device uint16) types.JID {
	j.Device = device
	return j
}

// stubWeb builds a history stub: a WebMessageInfo with a messageStubType and
// no message.
func stubWeb(chat types.JID, id string, fromMe bool, stub waWeb.WebMessageInfo_StubType, params ...string) *waWeb.WebMessageInfo {
	return &waWeb.WebMessageInfo{
		Key:                   &waCommon.MessageKey{RemoteJID: proto.String(chat.String()), FromMe: proto.Bool(fromMe), ID: proto.String(id)},
		MessageTimestamp:      proto.Uint64(1765400000),
		MessageStubType:       stub.Enum(),
		MessageStubParameters: params,
	}
}

func stubByName(t *testing.T, name string) waWeb.WebMessageInfo_StubType {
	t.Helper()
	v, ok := waWeb.WebMessageInfo_StubType_value[name]
	if !ok {
		t.Fatalf("no stub type %q in the whatsmeow enum", name)
	}
	return waWeb.WebMessageInfo_StubType(v)
}

// historyMessages converts messages through a history sync of one chat, the
// way the bridge receives them from the phone (ParseWebMessage included).
func historyMessages(t *testing.T, conv *Converter, chat types.JID, webs ...*waWeb.WebMessageInfo) []wajson.Message {
	t.Helper()
	var items []*waHistorySync.HistorySyncMsg
	for _, w := range webs {
		items = append(items, &waHistorySync.HistorySyncMsg{Message: w})
	}
	outs := conv.Convert(&events.HistorySync{Data: &waHistorySync.HistorySync{
		SyncType:      waHistorySync.HistorySync_RECENT.Enum(),
		Conversations: []*waHistorySync.Conversation{{ID: proto.String(chat.String()), Messages: items}},
	}})
	var msgs []wajson.Message
	for _, o := range outs {
		if hb, ok := o.Data.(wajson.HistoryBatch); ok {
			for _, hc := range hb.Conversations {
				msgs = append(msgs, hc.Messages...)
			}
		}
	}
	return msgs
}

// historyMessage is historyMessages for exactly one message.
func historyMessage(t *testing.T, conv *Converter, chat types.JID, web *waWeb.WebMessageInfo) wajson.Message {
	t.Helper()
	msgs := historyMessages(t, conv, chat, web)
	if len(msgs) != 1 {
		t.Fatalf("want 1 history message, got %d", len(msgs))
	}
	return msgs[0]
}

func systemOf(t *testing.T, m wajson.Message) *wajson.System {
	t.Helper()
	if m.Type != wajson.TypeSystem || m.System == nil {
		t.Fatalf("not a system message: %+v", m)
	}
	return m.System
}

func TestStubAttribution(t *testing.T) {
	type want struct {
		sender, senderPhone, pushName, actor string
		actorIsMe, keyFromMe                 bool
	}
	cases := []struct {
		name                           string
		chat                           types.JID
		fromMe                         bool
		webParticipant, keyParticipant string
		pushName                       string
		stub                           waWeb.WebMessageInfo_StubType
		want                           want
	}{
		{name: "private lid chat, notice the phone made up (key.fromMe)", chat: peerLID, fromMe: true, pushName: "Tôi",
			stub: waWeb.WebMessageInfo_E2E_ENCRYPTED,
			want: want{sender: peerLID.String(), senderPhone: "84912345678", actorIsMe: true, keyFromMe: true}},
		{name: "private lid chat, from the peer", chat: peerLID, pushName: "Lan Nguyễn",
			stub: waWeb.WebMessageInfo_E2E_ENCRYPTED,
			want: want{sender: peerLID.String(), senderPhone: "84912345678", pushName: "Lan Nguyễn"}},
		{name: "private phone chat, key.fromMe", chat: peerPN, fromMe: true,
			stub: waWeb.WebMessageInfo_CONTACT_INFO,
			want: want{sender: peerPN.String(), senderPhone: "84912345678", actorIsMe: true, keyFromMe: true}},
		{name: "group, no actor, key.fromMe: nobody to blame", chat: group, fromMe: true, pushName: "Tôi",
			stub: waWeb.WebMessageInfo_GROUP_PARTICIPANT_INVITE,
			want: want{actorIsMe: true, keyFromMe: true}},
		{name: "group, actor in the key", chat: group, keyParticipant: membLID.String(),
			stub: waWeb.WebMessageInfo_GROUP_PARTICIPANT_ADD,
			want: want{sender: membLID.String(), senderPhone: "14155550123", actor: membLID.String()}},
		{name: "group, participant of the web message wins over the key", chat: group, webParticipant: memberPN.String(), keyParticipant: peerLID.String(),
			stub: waWeb.WebMessageInfo_GROUP_CHANGE_SUBJECT,
			want: want{sender: memberPN.String(), senderPhone: "14155550123", actor: memberPN.String()}},
		{name: "group, this account is the actor (device dropped)", chat: group, fromMe: true, webParticipant: dev(ownLID, 5).String(),
			stub: waWeb.WebMessageInfo_GROUP_CHANGE_ANNOUNCE,
			want: want{sender: ownLID.String(), senderPhone: "84901234567", actor: ownLID.String(), actorIsMe: true, keyFromMe: true}},
		{name: "group, actor is a stranger but key.fromMe is set", chat: group, fromMe: true, webParticipant: membLID.String(),
			stub: waWeb.WebMessageInfo_GROUP_PARTICIPANT_REMOVE,
			want: want{sender: membLID.String(), senderPhone: "14155550123", actor: membLID.String(), keyFromMe: true}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			conv := newTestConverter()
			web := stubWeb(tc.chat, "2782817318", tc.fromMe, tc.stub, "119886261022846@lid")
			web.PushName = proto.String(tc.pushName)
			if tc.webParticipant != "" {
				web.Participant = proto.String(tc.webParticipant)
			}
			if tc.keyParticipant != "" {
				web.Key.Participant = proto.String(tc.keyParticipant)
			}
			m := historyMessage(t, conv, tc.chat, web)
			data := systemOf(t, m).Data
			if m.FromMe {
				t.Errorf("a stub must not be ours by default")
			}
			if m.Sender != tc.want.sender || m.SenderPhone != tc.want.senderPhone || m.PushName != tc.want.pushName {
				t.Errorf("sender %q phone %q push %q, want %q %q %q", m.Sender, m.SenderPhone, m.PushName, tc.want.sender, tc.want.senderPhone, tc.want.pushName)
			}
			if tc.want.sender == "" && (m.SenderLID != "" || m.SenderPhone != "") {
				t.Errorf("an unknown actor leaves every sender field empty: %+v", m)
			}
			actor, _ := data["actor"].(string)
			if actor != tc.want.actor {
				t.Errorf("actor %q, want %q", actor, tc.want.actor)
			}
			if _, has := data["actor"]; has != (tc.want.actor != "") {
				t.Errorf("actor present = %v", has)
			}
			if data["actorIsMe"] != tc.want.actorIsMe || data["keyFromMe"] != tc.want.keyFromMe {
				t.Errorf("actorIsMe %v keyFromMe %v, want %v %v", data["actorIsMe"], data["keyFromMe"], tc.want.actorIsMe, tc.want.keyFromMe)
			}
			if !m.History {
				t.Errorf("history flag lost")
			}
		})
	}
}

func TestStubRevokeKeepsTheAuthor(t *testing.T) {
	conv := newTestConverter()
	// Our own message deleted in a private chat: still ours.
	own := historyMessage(t, conv, peerLID, stubWeb(peerLID, "3EB0REV0000000001", true, waWeb.WebMessageInfo_REVOKE))
	if sys := systemOf(t, own); sys.Kind != "revoked" || sys.Data["stubType"] != "REVOKE" || sys.Data["quiet"] != nil {
		t.Errorf("own revoke: %+v", sys)
	}
	if !own.FromMe || own.Sender != ownLID.String() {
		t.Errorf("own revoke keeps fromMe and our sender: %+v", own)
	}
	// A member's message removed by an admin: still the member's.
	web := stubWeb(group, "3EB0REV0000000002", false, waWeb.WebMessageInfo_ADMIN_REVOKE, memberPN.String())
	web.Key.Participant = proto.String(membLID.String())
	other := historyMessage(t, conv, group, web)
	if sys := systemOf(t, other); sys.Kind != "revoked" || sys.Data["quiet"] != nil {
		t.Errorf("admin revoke: %+v", sys)
	}
	if other.FromMe || other.Sender != membLID.String() || other.SenderPhone != "14155550123" {
		t.Errorf("admin revoke keeps the author: %+v", other)
	}
	// A message of ours deleted in a group.
	ours := stubWeb(group, "3EB0REV0000000003", true, waWeb.WebMessageInfo_REVOKE)
	if m := historyMessage(t, conv, group, ours); !m.FromMe || m.Sender != ownPN.String() {
		t.Errorf("own message deleted in a group: %+v", m)
	}
}

func TestStubCiphertextIsAPlaceholder(t *testing.T) {
	conv := newTestConverter()
	web := stubWeb(group, "3EB0CIPHER0000001", false, waWeb.WebMessageInfo_CIPHERTEXT)
	web.Key.Participant = proto.String(membLID.String())
	m := historyMessage(t, conv, group, web)
	if m.Type != wajson.TypeUnavailable || m.System != nil || m.FromMe || m.Sender != membLID.String() {
		t.Fatalf("group ciphertext: %+v", m)
	}
	m = historyMessage(t, conv, peerLID, stubWeb(peerLID, "3EB0CIPHER0000002", false, waWeb.WebMessageInfo_CIPHERTEXT))
	if m.Type != wajson.TypeUnavailable || m.System != nil || m.FromMe || m.Sender != peerLID.String() {
		t.Fatalf("private ciphertext: %+v", m)
	}
}

func TestStubKindAndQuiet(t *testing.T) {
	cases := []struct {
		stub  string
		kind  string
		quiet bool
	}{
		{"E2E_ENCRYPTED", "e2eNotice", true},
		{"E2E_ENCRYPTED_NOW", "e2eNotice", true},
		{"E2E_IDENTITY_CHANGED", "e2eNotice", true},
		{"BIZ_PRIVACY_MODE_INIT_FB", "notice", true},
		{"BIZ_PRIVACY_MODE_TO_BSP", "notice", true},
		{"CONTACT_INFO", "notice", true},
		{"GENERIC_NOTIFICATION", "notice", true},
		{"BLUE_MSG_TO_CONSUMER", "notice", true},
		{"VERIFIED_HIGH", "notice", true},
		{"NON_VERIFIED_TRANSITION", "notice", true},
		{"UNVERIFIED_TRANSITION", "notice", true},
		{"IDENTITY_TRUST_MARKED", "identityChange", true},
		{"EPHEMERAL_SETTING_NOT_APPLIED", "ephemeralSetting", true},
		// Not calls: they only have "CALL" in their name.
		{"BIZ_CALLBACK_ENABLED", "notice", true},
		{"SCHEDULED_CALL_START_MESSAGE", "notice", true},
		{"SILENCED_UNKNOWN_CALLER_AUDIO", "notice", true},
		{"GROUP_CHANGE_NO_FREQUENTLY_FORWARDED", "groupNotice", true},
		{"GROUP_PUSHNAME_SHARED", "groupNotice", true},
		{"COMMUNITY_CHANGE_DESCRIPTION", "groupNotice", true},
		{"COMMUNITY_PARTICIPANT_PROMOTE", "groupNotice", true},

		{"REVOKE", "revoked", false},
		{"ADMIN_REVOKE", "revoked", false},
		{"CALL_MISSED_VOICE", "call", false},
		{"CALL_MISSED_VIDEO", "call", false},
		{"CALL_MISSED_GROUP_VOICE", "call", false},
		{"CALL_MISSED_GROUP_VIDEO", "call", false},
		{"GROUP_CREATE", "groupNotice", false},
		{"GROUP_DELETE", "groupNotice", false},
		{"GROUP_CHANGE_SUBJECT", "groupNotice", false},
		{"GROUP_CHANGE_ICON", "groupNotice", false},
		{"GROUP_CHANGE_DESCRIPTION", "groupNotice", false},
		{"GROUP_CHANGE_INVITE_LINK", "groupNotice", false},
		{"GROUP_CHANGE_RESTRICT", "groupNotice", false},
		{"GROUP_CHANGE_ANNOUNCE", "groupNotice", false},
		{"GROUP_PARTICIPANT_ADD", "groupNotice", false},
		{"GROUP_PARTICIPANT_REMOVE", "groupNotice", false},
		{"GROUP_PARTICIPANT_PROMOTE", "groupNotice", false},
		{"GROUP_PARTICIPANT_DEMOTE", "groupNotice", false},
		{"GROUP_PARTICIPANT_INVITE", "groupNotice", false},
		{"GROUP_PARTICIPANT_LEAVE", "groupNotice", false},
		{"GROUP_PARTICIPANT_CHANGE_NUMBER", "groupNotice", false},
		{"GROUP_PARTICIPANT_ADD_REQUEST_JOIN", "groupNotice", false},
		{"GROUP_PARTICIPANT_ACCEPT", "groupNotice", false},
		{"GROUP_PARTICIPANT_LINKED_GROUP_JOIN", "groupNotice", false},
		{"GROUP_PARTICIPANT_JOINED_GROUP_AND_PARENT_GROUP", "groupNotice", false},
		{"GROUP_MEMBERSHIP_JOIN_APPROVAL_REQUEST", "groupNotice", false},
		{"COMMUNITY_CREATE", "groupNotice", false},
		{"COMMUNITY_LINK_PARENT_GROUP", "groupNotice", false},
		{"COMMUNITY_LINK_SIBLING_GROUP", "groupNotice", false},
		{"COMMUNITY_LINK_SUB_GROUP", "groupNotice", false},
		{"COMMUNITY_UNLINK_PARENT_GROUP", "groupNotice", false},
		{"COMMUNITY_UNLINK_SIBLING_GROUP", "groupNotice", false},
		{"COMMUNITY_UNLINK_SUB_GROUP", "groupNotice", false},
		{"CHANGE_EPHEMERAL_SETTING", "ephemeralSetting", false},
		{"DISAPPEARING_MODE", "ephemeralSetting", false},
		{"INDIVIDUAL_CHANGE_NUMBER", "notice", false},
	}
	for _, tc := range cases {
		t.Run(tc.stub, func(t *testing.T) {
			conv := newTestConverter()
			sys := systemOf(t, historyMessage(t, conv, group, stubWeb(group, "3EB0KIND0000000001", true, stubByName(t, tc.stub))))
			if sys.Kind != tc.kind || sys.Data["stubType"] != tc.stub {
				t.Errorf("kind %q stubType %v, want %q %q", sys.Kind, sys.Data["stubType"], tc.kind, tc.stub)
			}
			if quiet := sys.Data["quiet"] == true; quiet != tc.quiet {
				t.Errorf("quiet = %v, want %v", quiet, tc.quiet)
			}
			if v, has := sys.Data["quiet"]; has && v != true {
				t.Errorf("quiet is only ever set to true, got %v", v)
			}
		})
	}
}

// Every stub type of the pinned whatsmeow enum converts without a panic, and
// the meaningful list only names stub types that exist.
func TestStubEnumSweep(t *testing.T) {
	for name := range meaningfulStubs {
		if _, ok := waWeb.WebMessageInfo_StubType_value[name]; !ok {
			t.Errorf("meaningfulStubs names %q, which is not a stub type", name)
		}
	}
	for _, prefix := range meaningfulStubPrefixes {
		found := false
		for name := range waWeb.WebMessageInfo_StubType_value {
			found = found || strings.HasPrefix(name, prefix)
		}
		if !found {
			t.Errorf("no stub type starts with %q", prefix)
		}
	}
	conv := newTestConverter()
	for value, name := range waWeb.WebMessageInfo_StubType_name {
		if value == int32(waWeb.WebMessageInfo_UNKNOWN) || value == int32(waWeb.WebMessageInfo_CIPHERTEXT) {
			continue
		}
		m := historyMessage(t, conv, group, stubWeb(group, "3EB0SWEEP0000000001", true, waWeb.WebMessageInfo_StubType(value)))
		sys := systemOf(t, m)
		deleted := name == "REVOKE" || name == "ADMIN_REVOKE" // keep the fromMe of the deleted message
		if sys.Data["stubType"] != name || m.FromMe != deleted {
			t.Errorf("%s: %+v", name, m)
		}
		if _, quiet := sys.Data["quiet"]; quiet == stubIsMeaningful(name) {
			t.Errorf("%s: quiet = %v but meaningful = %v", name, quiet, stubIsMeaningful(name))
		}
	}
	// A stub type this whatsmeow does not know yet is a quiet notice.
	sys := systemOf(t, historyMessage(t, conv, group, stubWeb(group, "3EB0SWEEP0000000002", true, waWeb.WebMessageInfo_StubType(9999))))
	if sys.Kind != "notice" || sys.Data["quiet"] != true || sys.Data["stubType"] != "9999" {
		t.Errorf("unknown stub type: %+v", sys)
	}
}

func TestStubCallData(t *testing.T) {
	cases := []struct {
		stub         string
		chat         types.JID
		video, group bool
	}{
		{"CALL_MISSED_VOICE", peerLID, false, false},
		{"CALL_MISSED_VIDEO", peerLID, true, false},
		{"CALL_MISSED_GROUP_VOICE", group, false, true},
		{"CALL_MISSED_GROUP_VIDEO", group, true, true},
	}
	for _, tc := range cases {
		t.Run(tc.stub, func(t *testing.T) {
			conv := newTestConverter()
			web := stubWeb(tc.chat, "3EB0CALL00000000001", false, stubByName(t, tc.stub))
			if tc.group {
				// whatsmeow needs the caller to place a stub of someone else in a group.
				web.Key.Participant = proto.String(membLID.String())
			}
			m := historyMessage(t, conv, tc.chat, web)
			sys := systemOf(t, m)
			if sys.Kind != "call" || sys.Data["outcome"] != "missed" || sys.Data["video"] != tc.video || sys.Data["group"] != tc.group {
				t.Errorf("call stub: %+v", sys)
			}
			if tc.group && (m.Sender != membLID.String() || sys.Data["actor"] != membLID.String()) {
				t.Errorf("the caller of a missed group call is the actor: %+v", m)
			}
			if _, quiet := sys.Data["quiet"]; quiet {
				t.Errorf("a missed call is not quiet")
			}
		})
	}
}

func TestStubEphemeralTimer(t *testing.T) {
	conv := newTestConverter()
	for _, tc := range []struct {
		stub   waWeb.WebMessageInfo_StubType
		params []string
		want   any
	}{
		{waWeb.WebMessageInfo_CHANGE_EPHEMERAL_SETTING, []string{"604800"}, uint32(604800)},
		{waWeb.WebMessageInfo_CHANGE_EPHEMERAL_SETTING, []string{"0"}, uint32(0)},
		{waWeb.WebMessageInfo_DISAPPEARING_MODE, []string{"86400", "x"}, uint32(86400)},
		{waWeb.WebMessageInfo_DISAPPEARING_MODE, []string{"66909605577@s.whatsapp.net"}, nil},
		{waWeb.WebMessageInfo_CHANGE_EPHEMERAL_SETTING, []string{"-5"}, nil},
		{waWeb.WebMessageInfo_CHANGE_EPHEMERAL_SETTING, nil, nil},
		// Only the two timer stubs carry the field.
		{waWeb.WebMessageInfo_GROUP_CHANGE_SUBJECT, []string{"3600"}, nil},
	} {
		sys := systemOf(t, historyMessage(t, conv, group, stubWeb(group, "3EB0TIMER0000000001", true, tc.stub, tc.params...)))
		got, has := sys.Data["expirationSec"]
		if tc.want == nil && has || tc.want != nil && got != tc.want {
			t.Errorf("%s %v: expirationSec = %v (present %v), want %v", tc.stub, tc.params, got, has, tc.want)
		}
	}
}

// assertJSON compares the JSON form of v with want (key order ignored).
func assertJSON(t *testing.T, v any, want string) {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var got, exp any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(want), &exp); err != nil {
		t.Fatalf("bad expectation: %v", err)
	}
	if !reflect.DeepEqual(got, exp) {
		t.Fatalf("json differs\n got: %s\nwant: %s", raw, want)
	}
}

// The wire shape of stubs that Node switches on.
func TestStubJSONShapes(t *testing.T) {
	conv := newTestConverter()
	invite := historyMessage(t, conv, group, stubWeb(group, "2782817318", true, waWeb.WebMessageInfo_GROUP_PARTICIPANT_INVITE, "119886261022846@lid"))
	assertJSON(t, invite, `{
		"id": "2782817318", "chat": "120363012345678901@g.us", "chatType": "group", "sender": "", "fromMe": false, "isGroup": true,
		"timestamp": 1765400000000, "type": "system", "history": true,
		"system": {"kind": "groupNotice", "data": {
			"stubType": "GROUP_PARTICIPANT_INVITE", "params": ["119886261022846@lid"], "actorIsMe": true, "keyFromMe": true
		}}
	}`)
	e2e := historyMessage(t, conv, peerLID, stubWeb(peerLID, "3EB0E2E000000001", true, waWeb.WebMessageInfo_E2E_ENCRYPTED))
	assertJSON(t, e2e, `{
		"id": "3EB0E2E000000001", "chat": "222222222222222@lid", "chatType": "lid",
		"sender": "222222222222222@lid", "senderLid": "222222222222222@lid", "senderPhone": "84912345678", "fromMe": false,
		"chatLid": "222222222222222@lid", "chatPhone": "84912345678",
		"timestamp": 1765400000000, "type": "system", "history": true,
		"system": {"kind": "e2eNotice", "data": {"stubType": "E2E_ENCRYPTED", "actorIsMe": true, "keyFromMe": true, "quiet": true}}
	}`)
}

// templateImage is a header picture of a business template.
func templateImage() *waE2E.ImageMessage {
	dp, mk, sha, encSha, size := media()
	return &waE2E.ImageMessage{
		Mimetype: proto.String("image/jpeg"), DirectPath: proto.String(dp), MediaKey: mk, FileSHA256: sha, FileEncSHA256: encSha,
		FileLength: proto.Uint64(size), Width: proto.Uint32(800), Height: proto.Uint32(418), JPEGThumbnail: []byte{0xff, 0xd8, 0xff},
	}
}

func hydratedURL(text, url string) *waE2E.HydratedTemplateButton {
	return &waE2E.HydratedTemplateButton{HydratedButton: &waE2E.HydratedTemplateButton_UrlButton{
		UrlButton: &waE2E.HydratedTemplateButton_HydratedURLButton{DisplayText: proto.String(text), URL: proto.String(url)}}}
}

func hydratedCall(text, phone string) *waE2E.HydratedTemplateButton {
	return &waE2E.HydratedTemplateButton{HydratedButton: &waE2E.HydratedTemplateButton_CallButton{
		CallButton: &waE2E.HydratedTemplateButton_HydratedCallButton{DisplayText: proto.String(text), PhoneNumber: proto.String(phone)}}}
}

func hydratedReply(text, id string) *waE2E.HydratedTemplateButton {
	return &waE2E.HydratedTemplateButton{HydratedButton: &waE2E.HydratedTemplateButton_QuickReplyButton{
		QuickReplyButton: &waE2E.HydratedTemplateButton_HydratedQuickReplyButton{DisplayText: proto.String(text), ID: proto.String(id)}}}
}

func nativeFlow(buttons ...[2]string) *waE2E.InteractiveMessage_NativeFlowMessage_ {
	nf := &waE2E.InteractiveMessage_NativeFlowMessage{}
	for _, b := range buttons {
		nf.Buttons = append(nf.Buttons, &waE2E.InteractiveMessage_NativeFlowMessage_NativeFlowButton{
			Name: proto.String(b[0]), ButtonParamsJSON: proto.String(b[1]),
		})
	}
	return &waE2E.InteractiveMessage_NativeFlowMessage_{NativeFlowMessage: nf}
}

// convertOne converts one live message and returns the message event it gives.
func convertOne(t *testing.T, conv *Converter, info types.MessageInfo, m *waE2E.Message) wajson.Message {
	t.Helper()
	var found []wajson.Message
	for _, o := range conv.Convert(msg(info, m)) {
		if got, ok := o.Data.(wajson.Message); ok && o.Type == "message" {
			found = append(found, got)
		}
	}
	if len(found) != 1 {
		t.Fatalf("want one message, got %d", len(found))
	}
	return found[0]
}

func business(t *testing.T, m *waE2E.Message) wajson.Message {
	t.Helper()
	return convertOne(t, newTestConverter(), dmIn("3EB0BUSINESS00001"), m)
}

func wantTemplate(t *testing.T, got wajson.Message, want wajson.Template) {
	t.Helper()
	if got.Template == nil || !reflect.DeepEqual(*got.Template, want) {
		t.Fatalf("template\n got: %+v\nwant: %+v", got.Template, want)
	}
}

func TestBusinessHydratedTemplate(t *testing.T) {
	hydrated := &waE2E.TemplateMessage_HydratedFourRowTemplate{
		Title:               &waE2E.TemplateMessage_HydratedFourRowTemplate_ImageMessage{ImageMessage: templateImage()},
		HydratedContentText: proto.String("Đơn hàng #1234 đã được giao"),
		HydratedFooterText:  proto.String("Shop Lan"),
		HydratedButtons: []*waE2E.HydratedTemplateButton{
			hydratedURL("Theo dõi đơn", "https://example.com/don/1234"),
			hydratedCall("Gọi shop", "+84 28 1234 5678"),
			hydratedReply("Đã nhận", "ok"),
		},
	}
	got := business(t, &waE2E.Message{TemplateMessage: &waE2E.TemplateMessage{HydratedTemplate: hydrated}})
	if got.Type != wajson.TypeImage || got.Text != "Đơn hàng #1234 đã được giao" || len(got.Attachments) != 1 {
		t.Fatalf("image header: %+v", got)
	}
	if a := got.Attachments[0]; a.Kind != wajson.KindImage || a.Width != 800 || a.MediaRef.MediaType != "image" || a.MediaRef.DirectPath == "" || len(a.MediaRef.MediaKey) == 0 {
		t.Fatalf("header attachment: %+v", a)
	}
	wantTemplate(t, got, wajson.Template{Kind: "template", Footer: "Shop Lan", Buttons: []wajson.TemplateButton{
		{Kind: "url", Text: "Theo dõi đơn", URL: "https://example.com/don/1234"},
		{Kind: "call", Text: "Gọi shop", Phone: "842812345678"},
		{Kind: "reply", Text: "Đã nhận"},
	}})

	// The wire shape of a hydrated template with an image header and a URL button.
	one := business(t, &waE2E.Message{TemplateMessage: &waE2E.TemplateMessage{HydratedTemplate: &waE2E.TemplateMessage_HydratedFourRowTemplate{
		Title:               &waE2E.TemplateMessage_HydratedFourRowTemplate_ImageMessage{ImageMessage: templateImage()},
		HydratedContentText: proto.String("Đơn hàng #1234 đã được giao"),
		HydratedFooterText:  proto.String("Shop Lan"),
		HydratedButtons:     []*waE2E.HydratedTemplateButton{hydratedURL("Theo dõi đơn", "https://example.com/don/1234")},
	}}})
	assertJSON(t, one, `{
		"id": "3EB0BUSINESS00001", "chat": "222222222222222@lid", "chatType": "lid",
		"sender": "222222222222222@lid", "senderLid": "222222222222222@lid", "senderPhone": "84912345678", "pushName": "Lan Nguyễn",
		"fromMe": false, "chatLid": "222222222222222@lid", "chatPhone": "84912345678", "timestamp": 1765500000000,
		"type": "image", "text": "Đơn hàng #1234 đã được giao",
		"attachments": [{
			"kind": "image", "mimetype": "image/jpeg", "size": 123456, "width": 800, "height": 418, "thumbnail": "/9j/",
			"mediaRef": {"mediaType": "image", "directPath": "/v/t62.7118-24/11111111_222222222_333333333_n.enc?ccb=11-4",
				"mediaKey": "AQIDBAUGBwg=", "fileSha256": "CQkJCQ==", "fileEncSha256": "CAgICA==", "fileLength": 123456, "mimetype": "image/jpeg"}
		}],
		"template": {"kind": "template", "footer": "Shop Lan", "buttons": [{"kind": "url", "text": "Theo dõi đơn", "url": "https://example.com/don/1234"}]}
	}`)
}

func TestBusinessHydratedTemplateVariants(t *testing.T) {
	// format.hydratedFourRowTemplate (the older place) with a text title.
	four := &waE2E.TemplateMessage{Format: &waE2E.TemplateMessage_HydratedFourRowTemplate_{
		HydratedFourRowTemplate: &waE2E.TemplateMessage_HydratedFourRowTemplate{
			Title:               &waE2E.TemplateMessage_HydratedFourRowTemplate_HydratedTitleText{HydratedTitleText: "Xác nhận đơn hàng"},
			HydratedContentText: proto.String("Đơn #1234 đang được chuẩn bị."),
			HydratedButtons:     []*waE2E.HydratedTemplateButton{hydratedReply("Huỷ đơn", "cancel")},
		}}}
	got := business(t, &waE2E.Message{TemplateMessage: four})
	if got.Type != wajson.TypeText || got.Text != "Đơn #1234 đang được chuẩn bị." {
		t.Fatalf("four row template: %+v", got)
	}
	wantTemplate(t, got, wajson.Template{Kind: "template", Title: "Xác nhận đơn hàng", Buttons: []wajson.TemplateButton{{Kind: "reply", Text: "Huỷ đơn"}}})

	// No body: the title is the text and Template.title is dropped.
	titleOnly := &waE2E.TemplateMessage{HydratedTemplate: &waE2E.TemplateMessage_HydratedFourRowTemplate{
		Title:           &waE2E.TemplateMessage_HydratedFourRowTemplate_HydratedTitleText{HydratedTitleText: "Khuyến mãi hôm nay"},
		HydratedButtons: []*waE2E.HydratedTemplateButton{hydratedURL("Xem ngay", "https://example.com/sale")},
	}}
	got = business(t, &waE2E.Message{TemplateMessage: titleOnly})
	if got.Type != wajson.TypeText || got.Text != "Khuyến mãi hôm nay" {
		t.Fatalf("title only: %+v", got)
	}
	wantTemplate(t, got, wajson.Template{Kind: "template", Buttons: []wajson.TemplateButton{{Kind: "url", Text: "Xem ngay", URL: "https://example.com/sale"}}})

	// Other header media.
	dp, mk, sha, encSha, size := media()
	doc := &waE2E.TemplateMessage_HydratedFourRowTemplate_DocumentMessage{DocumentMessage: &waE2E.DocumentMessage{
		FileName: proto.String("hoa-don.pdf"), Mimetype: proto.String("application/pdf"), DirectPath: proto.String(dp), MediaKey: mk,
		FileSHA256: sha, FileEncSHA256: encSha, FileLength: proto.Uint64(size), PageCount: proto.Uint32(2),
	}}
	got = business(t, &waE2E.Message{TemplateMessage: &waE2E.TemplateMessage{HydratedTemplate: &waE2E.TemplateMessage_HydratedFourRowTemplate{
		Title: doc, HydratedContentText: proto.String("Hoá đơn của bạn"),
	}}})
	if got.Type != wajson.TypeDocument || got.Text != "Hoá đơn của bạn" || len(got.Attachments) != 1 ||
		got.Attachments[0].Kind != wajson.KindDocument || got.Attachments[0].FileName != "hoa-don.pdf" || got.Attachments[0].PageCount != 2 {
		t.Fatalf("document header: %+v", got)
	}
	video := &waE2E.TemplateMessage_HydratedFourRowTemplate_VideoMessage{VideoMessage: &waE2E.VideoMessage{
		Mimetype: proto.String("video/mp4"), DirectPath: proto.String(dp), MediaKey: mk, FileSHA256: sha, FileEncSHA256: encSha,
		FileLength: proto.Uint64(size), Seconds: proto.Uint32(12),
	}}
	got = business(t, &waE2E.Message{TemplateMessage: &waE2E.TemplateMessage{HydratedTemplate: &waE2E.TemplateMessage_HydratedFourRowTemplate{
		Title: video, HydratedContentText: proto.String("Xem video giới thiệu"),
	}}})
	if got.Type != wajson.TypeVideo || len(got.Attachments) != 1 || got.Attachments[0].DurationSec != 12 {
		t.Fatalf("video header: %+v", got)
	}
	loc := &waE2E.TemplateMessage_HydratedFourRowTemplate_LocationMessage{LocationMessage: &waE2E.LocationMessage{
		DegreesLatitude: proto.Float64(10.776889), DegreesLongitude: proto.Float64(106.700806), Name: proto.String("Cửa hàng Quận 1"),
	}}
	got = business(t, &waE2E.Message{TemplateMessage: &waE2E.TemplateMessage{HydratedTemplate: &waE2E.TemplateMessage_HydratedFourRowTemplate{
		Title: loc, HydratedContentText: proto.String("Mời bạn ghé cửa hàng"),
	}}})
	if got.Type != wajson.TypeLocation || got.Text != "Mời bạn ghé cửa hàng" || got.Location == nil ||
		got.Location.Latitude != 10.776889 || got.Location.Name != "Cửa hàng Quận 1" || len(got.Attachments) != 0 {
		t.Fatalf("location header: %+v", got)
	}
}

func TestBusinessHSM(t *testing.T) {
	hsm := &waE2E.HighlyStructuredMessage{
		ElementName: proto.String("order_update"),
		HydratedHsm: &waE2E.TemplateMessage{
			HydratedTemplate: &waE2E.TemplateMessage_HydratedFourRowTemplate{
				HydratedContentText: proto.String("Mã xác minh của bạn là 482913"),
				HydratedFooterText:  proto.String("Mã hết hạn sau 10 phút"),
			},
			ContextInfo: &waE2E.ContextInfo{IsForwarded: proto.Bool(true), ForwardingScore: proto.Uint32(2)},
		},
	}
	got := business(t, &waE2E.Message{HighlyStructuredMessage: hsm})
	if got.Type != wajson.TypeText || got.Text != "Mã xác minh của bạn là 482913" || !got.Forwarded {
		t.Fatalf("hsm: %+v", got)
	}
	wantTemplate(t, got, wajson.Template{Kind: "hsm", Footer: "Mã hết hạn sau 10 phút"})

	// Without the hydrated form there is nothing readable.
	bare := business(t, &waE2E.Message{HighlyStructuredMessage: &waE2E.HighlyStructuredMessage{ElementName: proto.String("order_update"), Params: []string{"1234"}}})
	if bare.Type != wajson.TypeUnsupported || bare.Unsupported != "highlyStructured" || bare.Template != nil {
		t.Fatalf("bare hsm: %+v", bare)
	}
}

func TestBusinessTemplateWithInteractiveFormat(t *testing.T) {
	tpl := &waE2E.TemplateMessage{Format: &waE2E.TemplateMessage_InteractiveMessageTemplate{InteractiveMessageTemplate: &waE2E.InteractiveMessage{
		Body:               &waE2E.InteractiveMessage_Body{Text: proto.String("482913 là mã xác minh của bạn.")},
		Footer:             &waE2E.InteractiveMessage_Footer{Text: proto.String("Mã hết hạn sau 10 phút.")},
		InteractiveMessage: nativeFlow([2]string{"cta_copy", `{"display_text":"Sao chép mã","copy_code":"482913"}`}),
	}}}
	got := business(t, &waE2E.Message{TemplateMessage: tpl})
	if got.Type != wajson.TypeText || got.Text != "482913 là mã xác minh của bạn." {
		t.Fatalf("interactive template: %+v", got)
	}
	wantTemplate(t, got, wajson.Template{Kind: "template", Footer: "Mã hết hạn sau 10 phút.", Buttons: []wajson.TemplateButton{
		{Kind: "copy", Text: "Sao chép mã", Code: "482913"},
	}})
}

func TestBusinessButtonsMessage(t *testing.T) {
	buttons := &waE2E.ButtonsMessage{
		Header:      &waE2E.ButtonsMessage_Text{Text: "Hỗ trợ khách hàng"},
		ContentText: proto.String("Bạn cần hỗ trợ gì?"),
		FooterText:  proto.String("Shop Lan"),
		Buttons: []*waE2E.ButtonsMessage_Button{
			{ButtonID: proto.String("1"), ButtonText: &waE2E.ButtonsMessage_Button_ButtonText{DisplayText: proto.String("Đặt hàng")}, Type: waE2E.ButtonsMessage_Button_RESPONSE.Enum()},
			{ButtonID: proto.String("2"), ButtonText: &waE2E.ButtonsMessage_Button_ButtonText{DisplayText: proto.String("Đổi trả")}},
			{ButtonID: proto.String("3"), Type: waE2E.ButtonsMessage_Button_NATIVE_FLOW.Enum(), NativeFlowInfo: &waE2E.ButtonsMessage_Button_NativeFlowInfo{
				Name: proto.String("cta_url"), ParamsJSON: proto.String(`{"display_text":"Mở website","url":"https://example.com"}`)}},
		},
		ContextInfo: &waE2E.ContextInfo{IsForwarded: proto.Bool(true)},
	}
	got := business(t, &waE2E.Message{ButtonsMessage: buttons})
	if got.Type != wajson.TypeText || got.Text != "Bạn cần hỗ trợ gì?" || !got.Forwarded {
		t.Fatalf("buttons message: %+v", got)
	}
	wantTemplate(t, got, wajson.Template{Kind: "buttons", Title: "Hỗ trợ khách hàng", Footer: "Shop Lan", Buttons: []wajson.TemplateButton{
		{Kind: "reply", Text: "Đặt hàng"}, {Kind: "reply", Text: "Đổi trả"}, {Kind: "other", Text: "Mở website"},
	}})

	// A picture header.
	withImage := &waE2E.ButtonsMessage{
		Header:      &waE2E.ButtonsMessage_ImageMessage{ImageMessage: templateImage()},
		ContentText: proto.String("Chọn mẫu bạn thích"),
		Buttons:     []*waE2E.ButtonsMessage_Button{{ButtonText: &waE2E.ButtonsMessage_Button_ButtonText{DisplayText: proto.String("Mẫu 1")}}},
	}
	got = business(t, &waE2E.Message{ButtonsMessage: withImage})
	if got.Type != wajson.TypeImage || got.Text != "Chọn mẫu bạn thích" || len(got.Attachments) != 1 || got.Template == nil || got.Template.Kind != "buttons" {
		t.Fatalf("buttons with image: %+v", got)
	}
}

func TestBusinessListMessage(t *testing.T) {
	list := &waE2E.ListMessage{
		Title: proto.String("Danh mục"), Description: proto.String("Chọn sản phẩm bạn quan tâm"), ButtonText: proto.String("Xem danh sách"),
		ListType: waE2E.ListMessage_SINGLE_SELECT.Enum(), FooterText: proto.String("Shop Lan"),
		Sections: []*waE2E.ListMessage_Section{
			{Title: proto.String("Áo"), Rows: []*waE2E.ListMessage_Row{
				{Title: proto.String("Áo thun"), Description: proto.String("150k"), RowID: proto.String("r1")},
				{Title: proto.String("Áo sơ mi"), RowID: proto.String("r2")},
			}},
			{Title: proto.String("Quần"), Rows: []*waE2E.ListMessage_Row{{Title: proto.String("Quần jean"), RowID: proto.String("r3")}}},
		},
	}
	got := business(t, &waE2E.Message{ListMessage: list})
	if got.Type != wajson.TypeText || got.Text != "Chọn sản phẩm bạn quan tâm" {
		t.Fatalf("list: %+v", got)
	}
	wantTemplate(t, got, wajson.Template{
		Kind: "list", Title: "Danh mục", Footer: "Shop Lan",
		Buttons: []wajson.TemplateButton{{Kind: "list", Text: "Xem danh sách"}},
		Rows: []wajson.TemplateRow{
			{Title: "Áo thun", Description: "150k", Section: "Áo"},
			{Title: "Áo sơ mi", Section: "Áo"},
			{Title: "Quần jean", Section: "Quần"},
		},
	})
}

func TestBusinessInteractiveMessage(t *testing.T) {
	im := &waE2E.InteractiveMessage{
		Header: &waE2E.InteractiveMessage_Header{
			Title: proto.String("Ưu đãi tháng 12"), Subtitle: proto.String("Giảm đến 50%"),
			Media: &waE2E.InteractiveMessage_Header_ImageMessage{ImageMessage: templateImage()},
		},
		Body:   &waE2E.InteractiveMessage_Body{Text: proto.String("Bấm để nhận ưu đãi")},
		Footer: &waE2E.InteractiveMessage_Footer{Text: proto.String("Shop Lan")},
		InteractiveMessage: nativeFlow(
			[2]string{"cta_url", `{"display_text":"Mua ngay","url":"https://example.com/shop","merchant_url":"https://example.com/m"}`},
			[2]string{"cta_url", `{"display_text":"Chỉ có merchant","merchant_url":"https://example.com/m"}`},
			[2]string{"cta_call", `{"display_text":"Gọi","phone_number":"+84 90 123 4567"}`},
			[2]string{"cta_copy", `{"display_text":"Chép mã","copy_code":"SALE50"}`},
			[2]string{"quick_reply", `{"display_text":"Để sau","id":"later"}`},
			[2]string{"send_location", `{"display_text":"Gửi vị trí"}`},
			[2]string{"unknown_thing", `not json`},
			[2]string{"open_webview", ``},
		),
	}
	got := business(t, &waE2E.Message{InteractiveMessage: im})
	if got.Type != wajson.TypeImage || got.Text != "Bấm để nhận ưu đãi" || len(got.Attachments) != 1 {
		t.Fatalf("interactive: %+v", got)
	}
	wantTemplate(t, got, wajson.Template{Kind: "interactive", Title: "Ưu đãi tháng 12\nGiảm đến 50%", Footer: "Shop Lan", Buttons: []wajson.TemplateButton{
		{Kind: "url", Text: "Mua ngay", URL: "https://example.com/shop"},
		{Kind: "url", Text: "Chỉ có merchant", URL: "https://example.com/m"},
		{Kind: "call", Text: "Gọi", Phone: "84901234567"},
		{Kind: "copy", Text: "Chép mã", Code: "SALE50"},
		{Kind: "reply", Text: "Để sau"},
		{Kind: "other", Text: "Gửi vị trí"},
	}})
}

func TestBusinessInteractiveSingleSelect(t *testing.T) {
	params := `{"title":"Chọn gói","sections":[{"title":"Gói tháng","rows":[{"id":"m1","title":"Cơ bản","description":"99k"},{"id":"m2","title":"Nâng cao"}]},{"title":"Gói năm","rows":[{"id":"y1","title":"Cơ bản"}]}]}`
	got := business(t, &waE2E.Message{InteractiveMessage: &waE2E.InteractiveMessage{
		Body:               &waE2E.InteractiveMessage_Body{Text: proto.String("Bạn muốn dùng gói nào?")},
		InteractiveMessage: nativeFlow([2]string{"single_select", params}),
	}})
	wantTemplate(t, got, wajson.Template{
		Kind:    "interactive",
		Buttons: []wajson.TemplateButton{{Kind: "list", Text: "Chọn gói"}},
		Rows: []wajson.TemplateRow{
			{Title: "Cơ bản", Description: "99k", Section: "Gói tháng"},
			{Title: "Nâng cao", Section: "Gói tháng"},
			{Title: "Cơ bản", Section: "Gói năm"},
		},
	})
	if got.Type != wajson.TypeText || got.Text != "Bạn muốn dùng gói nào?" {
		t.Fatalf("single select: %+v", got)
	}
}

func TestBusinessInteractiveCarousel(t *testing.T) {
	card := func(text string) *waE2E.InteractiveMessage {
		return &waE2E.InteractiveMessage{Body: &waE2E.InteractiveMessage_Body{Text: proto.String(text)}}
	}
	cards := []*waE2E.InteractiveMessage{card("Áo thun 150k"), card("Quần jean 350k"), card("")}
	for i := 0; i < 12; i++ {
		cards = append(cards, card("Mẫu khác"))
	}
	got := business(t, &waE2E.Message{InteractiveMessage: &waE2E.InteractiveMessage{
		Body:               &waE2E.InteractiveMessage_Body{Text: proto.String("Hàng mới về")},
		InteractiveMessage: &waE2E.InteractiveMessage_CarouselMessage_{CarouselMessage: &waE2E.InteractiveMessage_CarouselMessage{Cards: cards}},
	}})
	lines := strings.Split(got.Text, "\n")
	// The body, then the card bodies of the first ten slides (one is empty).
	if len(lines) != 10 || lines[0] != "Hàng mới về" || lines[1] != "Áo thun 150k" || lines[2] != "Quần jean 350k" || lines[3] != "Mẫu khác" {
		t.Fatalf("carousel text: %q", got.Text)
	}
	if got.Template == nil || got.Template.Kind != "interactive" {
		t.Fatalf("carousel template: %+v", got.Template)
	}
	// No body of its own: the first slide opens the text.
	got = business(t, &waE2E.Message{InteractiveMessage: &waE2E.InteractiveMessage{
		InteractiveMessage: &waE2E.InteractiveMessage_CarouselMessage_{CarouselMessage: &waE2E.InteractiveMessage_CarouselMessage{Cards: cards[:2]}},
	}})
	if got.Text != "Áo thun 150k\nQuần jean 350k" {
		t.Fatalf("carousel without body: %q", got.Text)
	}
}

func TestBusinessInteractiveResponse(t *testing.T) {
	got := business(t, &waE2E.Message{InteractiveResponseMessage: &waE2E.InteractiveResponseMessage{
		Body:        &waE2E.InteractiveResponseMessage_Body{Text: proto.String("Gói năm - Cơ bản")},
		ContextInfo: &waE2E.ContextInfo{StanzaID: proto.String("3EB0AAAAAAAAAAAAAAAA"), Participant: proto.String(ownPN.String())},
	}})
	if got.Type != wajson.TypeText || got.Text != "Gói năm - Cơ bản" || got.Template != nil || got.Quote == nil || got.Quote.ID != "3EB0AAAAAAAAAAAAAAAA" {
		t.Fatalf("interactive response: %+v", got)
	}
	empty := business(t, &waE2E.Message{InteractiveResponseMessage: &waE2E.InteractiveResponseMessage{}})
	if empty.Type != wajson.TypeUnsupported || empty.Unsupported != "interactiveResponse" {
		t.Fatalf("empty interactive response: %+v", empty)
	}
}

func TestBusinessProduct(t *testing.T) {
	product := &waE2E.ProductMessage{
		Product: &waE2E.ProductMessage_ProductSnapshot{
			ProductImage: templateImage(), ProductID: proto.String("p1"), Title: proto.String("Áo thun cotton"),
			Description: proto.String("Áo thun 100% cotton"), CurrencyCode: proto.String("VND"), PriceAmount1000: proto.Int64(150000000),
		},
		Body: proto.String("Mẫu mới về"), Footer: proto.String("Shop Lan"),
	}
	got := business(t, &waE2E.Message{ProductMessage: product})
	if got.Type != wajson.TypeImage || got.Text != "Mẫu mới về\nÁo thun 100% cotton\n150000 VND" || len(got.Attachments) != 1 {
		t.Fatalf("product: %+v", got)
	}
	wantTemplate(t, got, wajson.Template{Kind: "product", Title: "Áo thun cotton", Footer: "Shop Lan"})

	// A sale price comes first, the regular price struck through; no picture = text.
	product.Product.ProductImage = nil
	product.Product.SalePriceAmount1000 = proto.Int64(120500000)
	product.Body = nil
	got = business(t, &waE2E.Message{ProductMessage: product})
	if got.Type != wajson.TypeText || got.Text != "Áo thun 100% cotton\n120500 VND ~150000 VND~" || len(got.Attachments) != 0 {
		t.Fatalf("product on sale: %+v", got)
	}

	// A whole catalog.
	catalog := &waE2E.ProductMessage{Catalog: &waE2E.ProductMessage_CatalogSnapshot{
		CatalogImage: templateImage(), Title: proto.String("Danh mục mùa đông"), Description: proto.String("120 sản phẩm"),
	}}
	got = business(t, &waE2E.Message{ProductMessage: catalog})
	if got.Type != wajson.TypeImage || got.Text != "120 sản phẩm" {
		t.Fatalf("catalog: %+v", got)
	}
	wantTemplate(t, got, wajson.Template{Kind: "product", Title: "Danh mục mùa đông"})

	if bare := business(t, &waE2E.Message{ProductMessage: &waE2E.ProductMessage{}}); bare.Type != wajson.TypeUnsupported || bare.Unsupported != "product" {
		t.Fatalf("empty product: %+v", bare)
	}
}

func TestBusinessOrder(t *testing.T) {
	got := business(t, &waE2E.Message{OrderMessage: &waE2E.OrderMessage{
		OrderID: proto.String("9981"), OrderTitle: proto.String("Shop Lan"), ItemCount: proto.Int32(3),
		Message: proto.String("Giao giờ hành chính nhé"), TotalAmount1000: proto.Int64(250000000), TotalCurrencyCode: proto.String("VND"),
	}})
	if got.Type != wajson.TypeText || got.Text != "Giao giờ hành chính nhé\n×3 · 250000 VND" {
		t.Fatalf("order: %+v", got)
	}
	wantTemplate(t, got, wajson.Template{Kind: "order", Title: "Shop Lan"})

	// An order id alone is not readable.
	bare := business(t, &waE2E.Message{OrderMessage: &waE2E.OrderMessage{OrderID: proto.String("9981")}})
	if bare.Type != wajson.TypeUnsupported || bare.Unsupported != "order" || bare.Template != nil {
		t.Fatalf("bare order: %+v", bare)
	}
}

func TestBusinessSystemMessages(t *testing.T) {
	got := business(t, &waE2E.Message{RequestPhoneNumberMessage: &waE2E.RequestPhoneNumberMessage{}})
	if sys := systemOf(t, got); sys.Kind != "requestPhoneNumber" || len(sys.Data) != 0 {
		t.Fatalf("request phone number: %+v", sys)
	}
	got = business(t, &waE2E.Message{ScheduledCallCreationMessage: &waE2E.ScheduledCallCreationMessage{
		Title: proto.String("Tư vấn sản phẩm"), ScheduledTimestampMS: proto.Int64(1765900000000), CallType: waE2E.ScheduledCallCreationMessage_VIDEO.Enum(),
	}})
	sys := systemOf(t, got)
	if sys.Kind != "scheduledCall" || sys.Data["title"] != "Tư vấn sản phẩm" || sys.Data["scheduledTimestampMs"] != int64(1765900000000) || sys.Data["video"] != true {
		t.Fatalf("scheduled call: %+v", sys)
	}
	got = business(t, &waE2E.Message{ScheduledCallCreationMessage: &waE2E.ScheduledCallCreationMessage{
		ScheduledTimestampMS: proto.Int64(1765900000000), CallType: waE2E.ScheduledCallCreationMessage_VOICE.Enum(),
	}})
	if sys := systemOf(t, got); sys.Data["video"] != false {
		t.Fatalf("voice call: %+v", sys)
	}
}

func TestBusinessIgnoredMessages(t *testing.T) {
	for name, m := range map[string]*waE2E.Message{
		"event response": {EncEventResponseMessage: &waE2E.EncEventResponseMessage{EncPayload: []byte{1}, EncIV: []byte{2}}},
		"comment":        {EncCommentMessage: &waE2E.EncCommentMessage{EncPayload: []byte{1}, EncIV: []byte{2}}},
	} {
		for _, o := range newTestConverter().Convert(msg(dmIn("3EB0IGNORED00001"), m)) {
			if o.Type == "message" {
				t.Errorf("%s should show nothing, got %+v", name, o.Data)
			}
		}
	}
}

// Nothing to show: the unsupported placeholder stays.
func TestBusinessEmptyStaysUnsupported(t *testing.T) {
	for kind, m := range map[string]*waE2E.Message{
		"template":    {TemplateMessage: &waE2E.TemplateMessage{}},
		"buttons":     {ButtonsMessage: &waE2E.ButtonsMessage{}},
		"list":        {ListMessage: &waE2E.ListMessage{}},
		"interactive": {InteractiveMessage: &waE2E.InteractiveMessage{}},
		"product":     {ProductMessage: &waE2E.ProductMessage{}},
		"order":       {OrderMessage: &waE2E.OrderMessage{}},
	} {
		got := business(t, m)
		if got.Type != wajson.TypeUnsupported || got.Unsupported != kind || got.Template != nil || got.Text != "" {
			t.Errorf("%s: %+v", kind, got)
		}
	}
}

func TestBusinessQuotedTemplate(t *testing.T) {
	quoted := &waE2E.Message{TemplateMessage: &waE2E.TemplateMessage{HydratedTemplate: &waE2E.TemplateMessage_HydratedFourRowTemplate{
		HydratedContentText: proto.String("Đơn hàng #1234 đã được giao"),
		HydratedButtons:     []*waE2E.HydratedTemplateButton{hydratedURL("Theo dõi đơn", "https://example.com/don/1234")},
	}}}
	reply := func(quoted *waE2E.Message) wajson.Message {
		return business(t, &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{
			Text: proto.String("Cảm ơn shop"),
			ContextInfo: &waE2E.ContextInfo{
				StanzaID: proto.String("3EB0AAAAAAAAAAAAAAAA"), Participant: proto.String(ownPN.String()), QuotedMessage: quoted,
			},
		}})
	}
	got := reply(quoted)
	if got.Quote == nil || got.Quote.Type != wajson.TypeText || got.Quote.Text != "Đơn hàng #1234 đã được giao" {
		t.Fatalf("quote of a template: %+v", got.Quote)
	}
	// A template with a picture is quoted as that picture, its body the caption.
	quoted.TemplateMessage.HydratedTemplate.Title = &waE2E.TemplateMessage_HydratedFourRowTemplate_ImageMessage{ImageMessage: templateImage()}
	got = reply(quoted)
	if got.Quote == nil || got.Quote.Type != wajson.TypeImage || got.Quote.Text != "Đơn hàng #1234 đã được giao" {
		t.Fatalf("quote of a template with a picture: %+v", got.Quote)
	}
	// Quoting a list, buttons and an interactive message gives their text.
	for name, q := range map[string]*waE2E.Message{
		"list":        {ListMessage: &waE2E.ListMessage{Title: proto.String("Danh mục"), Description: proto.String("Chọn sản phẩm")}},
		"buttons":     {ButtonsMessage: &waE2E.ButtonsMessage{ContentText: proto.String("Chọn sản phẩm")}},
		"interactive": {InteractiveMessage: &waE2E.InteractiveMessage{Body: &waE2E.InteractiveMessage_Body{Text: proto.String("Chọn sản phẩm")}}},
	} {
		if got := reply(q); got.Quote == nil || got.Quote.Text != "Chọn sản phẩm" || got.Quote.Type != wajson.TypeText {
			t.Errorf("quote of %s: %+v", name, got.Quote)
		}
	}
}

func TestBusinessViewOnceEnvelope(t *testing.T) {
	conv := newTestConverter()
	body := &waE2E.Message{InteractiveMessage: &waE2E.InteractiveMessage{Body: &waE2E.InteractiveMessage_Body{Text: proto.String("Xin chào")}}}
	evt := msg(dmIn("3EB0ENVELOPE00001"), body)
	evt.IsViewOnce, evt.IsViewOnceV2 = true, true
	var got wajson.Message
	for _, o := range conv.Convert(evt) {
		if m, ok := o.Data.(wajson.Message); ok {
			got = m
		}
	}
	if got.Template == nil || got.ViewOnce {
		t.Fatalf("an interactive message in a view-once envelope is not view once: %+v", got)
	}
}

func TestFormatAmount1000(t *testing.T) {
	for _, tc := range []struct {
		code   string
		amount int64
		want   string
	}{
		{"VND", 150000000, "150000 VND"},
		{"USD", 12990, "12.99 USD"},
		{"USD", 12500, "12.5 USD"},
		{"USD", 12005, "12.005 USD"},
		{"", 3000, "3"},
		{"VND", 500, "0.5 VND"},
		{"VND", 0, ""},
		{"VND", -1000, ""},
	} {
		if got := formatAmount1000(tc.code, tc.amount); got != tc.want {
			t.Errorf("formatAmount1000(%q, %d) = %q, want %q", tc.code, tc.amount, got, tc.want)
		}
	}
}

func TestVerifiedBusinessName(t *testing.T) {
	conv := newTestConverter()
	last := func(outs []Out) wajson.Message {
		t.Helper()
		if len(outs) == 0 || outs[len(outs)-1].Type != "message" {
			t.Fatalf("no message: %+v", outs)
		}
		return outs[len(outs)-1].Data.(wajson.Message)
	}
	// Live: the sender's verified name certificate.
	live := dmIn("VN1")
	live.VerifiedName = &types.VerifiedName{Details: &waVnameCert.VerifiedNameCertificate_Details{VerifiedName: proto.String("Shop Lan")}}
	if got := last(conv.Convert(msg(live, &waE2E.Message{Conversation: proto.String("hi")}))); got.VerifiedName != "Shop Lan" {
		t.Fatalf("live verified name: %q", got.VerifiedName)
	}
	// History: the plain name copied into the web message.
	hist := &events.Message{Info: dmIn("VN2"), Message: &waE2E.Message{Conversation: proto.String("old")},
		SourceWebMsg: &waWeb.WebMessageInfo{VerifiedBizName: proto.String("Shop Lan")}}
	if got := last(conv.Message(hist, true)); got.VerifiedName != "Shop Lan" {
		t.Fatalf("history verified name: %q", got.VerifiedName)
	}
	// Own messages never carry it, and a plain person has none.
	own := dmIn("VN3")
	own.IsFromMe = true
	own.VerifiedName = live.VerifiedName
	if got := last(conv.Convert(msg(own, &waE2E.Message{Conversation: proto.String("x")}))); got.VerifiedName != "" {
		t.Fatalf("own message: %q", got.VerifiedName)
	}
	if got := last(conv.Convert(msg(dmIn("VN4"), &waE2E.Message{Conversation: proto.String("x")}))); got.VerifiedName != "" {
		t.Fatalf("plain person: %q", got.VerifiedName)
	}
}
