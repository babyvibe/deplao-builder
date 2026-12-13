package send

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waMmsRetry"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/app"
	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

const (
	userChat  = "84901234567@s.whatsapp.net"
	groupChat = "120363012345678901@g.us"
	member    = "84907654321@s.whatsapp.net"
)

func mustJID(t *testing.T, s string) types.JID {
	t.Helper()
	j, ok := wajson.ParseJID(s)
	if !ok {
		t.Fatalf("bad jid %s", s)
	}
	return j
}

func codeOf(err error) string {
	if err == nil {
		return ""
	}
	return rpc.CodeOf(err)
}

func TestTextWithMentionsAndQuote(t *testing.T) {
	chat := mustJID(t, groupChat)
	ci, err := buildContextInfo(ContextInput{
		Chat:     chat,
		Own:      mustJID(t, userChat),
		Quote:    &QuoteParam{MessageRef: wajson.MessageRef{ID: "3EB0AAAA", Sender: member}, Text: "hello"},
		Mentions: []types.JID{mustJID(t, member)},
	})
	if err != nil {
		t.Fatal(err)
	}
	msg := buildText("hi @84907654321", ci, nil)
	ext := msg.GetExtendedTextMessage()
	if ext == nil || msg.Conversation != nil {
		t.Fatalf("want ExtendedTextMessage, got %v", msg)
	}
	c := ext.GetContextInfo()
	if c.GetStanzaID() != "3EB0AAAA" || c.GetParticipant() != member {
		t.Fatalf("quote: %v", c)
	}
	if c.GetQuotedMessage().GetConversation() != "hello" {
		t.Fatalf("quoted content: %v", c.GetQuotedMessage())
	}
	if len(c.GetMentionedJID()) != 1 || c.GetMentionedJID()[0] != member {
		t.Fatalf("mentions: %v", c.GetMentionedJID())
	}

	// Own quoted message: participant = own JID.
	ci, err = buildContextInfo(ContextInput{Chat: chat, Own: mustJID(t, userChat), Quote: &QuoteParam{MessageRef: wajson.MessageRef{ID: "X1", FromMe: true}, Type: wajson.TypeImage, Text: "cap"}})
	if err != nil {
		t.Fatal(err)
	}
	if ci.GetParticipant() != userChat || ci.GetQuotedMessage().GetImageMessage().GetCaption() != "cap" {
		t.Fatalf("own quote: %v", ci)
	}

	// Group quote without sender is refused.
	_, err = buildContextInfo(ContextInput{Chat: chat, Quote: &QuoteParam{MessageRef: wajson.MessageRef{ID: "X2"}}})
	if codeOf(err) != rpc.CodeBadRequest {
		t.Fatalf("want BAD_REQUEST, got %v", err)
	}
	// Private quote without sender: the chat is the sender.
	ci, err = buildContextInfo(ContextInput{Chat: mustJID(t, userChat), Quote: &QuoteParam{MessageRef: wajson.MessageRef{ID: "X3"}}})
	if err != nil || ci.GetParticipant() != userChat {
		t.Fatalf("private quote: %v %v", ci, err)
	}
}

func TestPlainTextAndLinkPreview(t *testing.T) {
	msg := buildText("plain", nil, nil)
	if msg.GetConversation() != "plain" || msg.ExtendedTextMessage != nil {
		t.Fatalf("plain: %v", msg)
	}
	msg = buildText("see https://a.example", nil, &LinkPreviewInput{URL: "https://a.example", Title: "A", Thumbnail: []byte{1}})
	ext := msg.GetExtendedTextMessage()
	if ext.GetMatchedText() != "https://a.example" || ext.GetTitle() != "A" || len(ext.GetJPEGThumbnail()) != 1 {
		t.Fatalf("preview: %v", ext)
	}
	ci, _ := buildContextInfo(ContextInput{Chat: mustJID(t, userChat), Expiration: 86400, Forwarded: true, ForwardingScore: 3})
	if ci.GetExpiration() != 86400 || !ci.GetIsForwarded() || ci.GetForwardingScore() != 3 {
		t.Fatalf("context: %v", ci)
	}
	if err := checkText("", true); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("empty text accepted")
	}
	if err := checkText(strings.Repeat("a", maxTextRunes+1), true); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("long text accepted")
	}
}

func upl() Uploaded {
	return Uploaded{URL: "https://mmg.example/x", DirectPath: "/v/t62/x", MediaKey: []byte{1}, FileEncSHA256: []byte{2}, FileSHA256: []byte{3}, FileLength: 10}
}

func TestMediaBuilders(t *testing.T) {
	msg, att, err := buildMedia(upl(), MediaInput{Kind: wajson.KindImage, Mimetype: "image/jpeg", Caption: "c", ViewOnce: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	img := msg.GetImageMessage()
	if img == nil || !img.GetViewOnce() || img.GetCaption() != "c" || img.GetDirectPath() != "/v/t62/x" || img.GetFileLength() != 10 {
		t.Fatalf("image: %v", img)
	}
	if att.Kind != wajson.KindImage || att.MediaRef.MediaType != "image" || string(att.MediaRef.MediaKey) != "\x01" {
		t.Fatalf("attachment: %+v", att)
	}

	msg, att, err = buildMedia(upl(), MediaInput{Kind: wajson.KindGIF, Mimetype: "video/mp4"}, nil)
	if err != nil || !msg.GetVideoMessage().GetGifPlayback() || att.MediaRef.MediaType != "video" {
		t.Fatalf("gif: %v %v", msg, err)
	}
	msg, _, err = buildMedia(upl(), MediaInput{Kind: wajson.KindVoice, Mimetype: "audio/ogg; codecs=opus", DurationSec: 7, Waveform: []byte{0, 50, 100}, ViewOnce: true}, nil)
	a := msg.GetAudioMessage()
	if err != nil || !a.GetPTT() || a.GetSeconds() != 7 || len(a.GetWaveform()) != 3 || !a.GetViewOnce() {
		t.Fatalf("voice: %v %v", a, err)
	}
	msg, att, err = buildMedia(upl(), MediaInput{Kind: wajson.KindDocument, Mimetype: "application/pdf"}, nil)
	if err != nil || msg.GetDocumentMessage().GetFileName() != "file" || att.FileName != "file" {
		t.Fatalf("document: %v %v", msg, err)
	}
	msg, att, err = buildMedia(upl(), MediaInput{Kind: wajson.KindSticker, Mimetype: "image/webp", Animated: true}, nil)
	if err != nil || !msg.GetStickerMessage().GetIsAnimated() || att.Width != 512 {
		t.Fatalf("sticker: %v %v", msg, err)
	}
	for _, in := range []MediaInput{
		{Kind: wajson.KindDocument, ViewOnce: true},
		{Kind: wajson.KindGIF, ViewOnce: true},
		{Kind: wajson.KindAudio, ViewOnce: true},
		{Kind: wajson.KindSticker, Caption: "x"},
		{Kind: "pdf"},
	} {
		if _, _, err := buildMedia(upl(), in, nil); codeOf(err) != rpc.CodeBadRequest {
			t.Fatalf("%+v accepted", in)
		}
	}
	up := upl()
	up.Newsletter = true
	_, att, _ = buildMedia(up, MediaInput{Kind: wajson.KindImage}, nil)
	if att.MediaRef.MediaType != "newsletter" {
		t.Fatalf("newsletter media type: %s", att.MediaRef.MediaType)
	}
}

func TestPoll(t *testing.T) {
	if err := checkPoll("Q", []string{"a"}, 0); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("1 option accepted")
	}
	many := make([]string, 13)
	for i := range many {
		many[i] = fmt.Sprint(i)
	}
	if err := checkPoll("Q", many, 0); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("13 options accepted")
	}
	if err := checkPoll("Q", []string{"a", "a"}, 0); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("duplicate options accepted")
	}
	if err := checkPoll("Q", []string{"a", "b"}, 3); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("selectableCount over options accepted")
	}
	if err := checkPoll("Q", many[:12], 1); err != nil {
		t.Fatal(err)
	}
	var cli *whatsmeow.Client
	msg := cli.BuildPollCreation("Q", []string{"a", "b"}, 1)
	ci, _ := buildContextInfo(ContextInput{Chat: mustJID(t, userChat), Expiration: 604800})
	attachPollContext(msg, ci)
	pc := msg.GetPollCreationMessage()
	if pc.GetName() != "Q" || len(pc.GetOptions()) != 2 || pc.GetSelectableOptionsCount() != 1 {
		t.Fatalf("poll: %v", pc)
	}
	if len(msg.GetMessageContextInfo().GetMessageSecret()) != 32 || pc.GetContextInfo().GetExpiration() != 604800 {
		t.Fatalf("poll secret / context: %v", msg)
	}
}

func TestReactionKeys(t *testing.T) {
	now := time.Now()
	key, err := buildMessageKey(wajson.MessageRef{Chat: groupChat, ID: "ABC123", Sender: member})
	if err != nil {
		t.Fatal(err)
	}
	msg := buildReaction(key, "👍", now)
	r := msg.GetReactionMessage()
	if r.GetText() != "👍" || r.GetKey().GetFromMe() || r.GetKey().GetParticipant() != member || r.GetKey().GetRemoteJID() != groupChat {
		t.Fatalf("reaction: %v", r)
	}
	if buildReaction(key, "", now).GetReactionMessage().GetText() != "" {
		t.Fatal("removal must send an empty reaction")
	}
	if _, err := buildMessageKey(wajson.MessageRef{Chat: groupChat, ID: "ABC123"}); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("group key without sender accepted")
	}
	own, err := buildMessageKey(wajson.MessageRef{Chat: groupChat, ID: "ABC123", FromMe: true})
	if err != nil || !own.GetFromMe() || own.Participant != nil {
		t.Fatalf("own key: %v %v", own, err)
	}
	priv, err := buildMessageKey(wajson.MessageRef{Chat: userChat, ID: "ABC123"})
	if err != nil || priv.GetFromMe() || priv.Participant != nil {
		t.Fatalf("private key: %v %v", priv, err)
	}
}

func TestEditRevokeWindows(t *testing.T) {
	now := time.Now()
	ms := func(d time.Duration) int64 { return now.Add(-d).UnixMilli() }
	if err := checkWindow(ms(10*time.Minute), editWindowSec, now, "edit"); err != nil {
		t.Fatal(err)
	}
	if err := checkWindow(ms(16*time.Minute), editWindowSec, now, "edit"); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("edit after 15 minutes accepted")
	}
	if err := checkWindow(0, editWindowSec, now, "edit"); err != nil {
		t.Fatal("unknown timestamp must be left to the server")
	}
	if err := checkWindow(ms(47*time.Hour), revokeWindowSec, now, "revoke"); err != nil {
		t.Fatal(err)
	}
	if err := checkWindow(ms(49*time.Hour), revokeWindowSec, now, "revoke"); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("revoke after 48 hours accepted")
	}

	chat := mustJID(t, userChat)
	edit := buildEdit(chat, "MSG1", editContent("new", "", nil), now)
	pm := edit.GetEditedMessage().GetMessage().GetProtocolMessage()
	if pm.GetType() != waE2E.ProtocolMessage_MESSAGE_EDIT || pm.GetKey().GetID() != "MSG1" || !pm.GetKey().GetFromMe() || pm.GetEditedMessage().GetConversation() != "new" {
		t.Fatalf("edit: %v", pm)
	}
	if editContent("cap", wajson.TypeImage, nil).GetImageMessage().GetCaption() != "cap" {
		t.Fatal("caption edit")
	}
	key, _ := buildMessageKey(wajson.MessageRef{Chat: groupChat, ID: "M2", Sender: member})
	rv := buildRevoke(key).GetProtocolMessage()
	if rv.GetType() != waE2E.ProtocolMessage_REVOKE || rv.GetKey().GetParticipant() != member {
		t.Fatalf("revoke: %v", rv)
	}
}

func TestPinAndForward(t *testing.T) {
	key, _ := buildMessageKey(wajson.MessageRef{Chat: userChat, ID: "M1", FromMe: true})
	msg, err := buildPin(key, true, 0, time.Now())
	if err != nil || msg.GetPinInChatMessage().GetType() != waE2E.PinInChatMessage_PIN_FOR_ALL || msg.GetMessageContextInfo().GetMessageAddOnDurationInSecs() != defaultPinSec {
		t.Fatalf("pin: %v %v", msg, err)
	}
	if _, err := buildPin(key, true, 3600, time.Now()); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("bad pin duration accepted")
	}
	msg, _ = buildPin(key, false, 0, time.Now())
	if msg.GetPinInChatMessage().GetType() != waE2E.PinInChatMessage_UNPIN_FOR_ALL || msg.MessageContextInfo != nil {
		t.Fatalf("unpin: %v", msg)
	}

	chat := mustJID(t, userChat)
	stored := wajson.Message{Type: wajson.TypeImage, Text: "cap", ForwardingScore: 2, Attachments: []wajson.Attachment{{
		Kind: wajson.KindImage, Mimetype: "image/jpeg",
		MediaRef: wajson.MediaRef{MediaType: "image", DirectPath: "/v/x", MediaKey: []byte{1}, FileSHA256: []byte{2}, FileEncSHA256: []byte{3}, FileLength: 5},
	}}}
	fwd, att, err := buildForward(stored, chat)
	if err != nil || att == nil {
		t.Fatal(err)
	}
	img := fwd.GetImageMessage()
	if img.GetDirectPath() != "/v/x" || !img.GetContextInfo().GetIsForwarded() || img.GetContextInfo().GetForwardingScore() != 3 || img.GetCaption() != "cap" {
		t.Fatalf("forward media: %v", img)
	}
	fwd, _, err = buildForward(wajson.Message{Type: wajson.TypeText, Text: "hi"}, chat)
	if err != nil || fwd.GetExtendedTextMessage().GetText() != "hi" || !fwd.GetExtendedTextMessage().GetContextInfo().GetIsForwarded() {
		t.Fatalf("forward text: %v %v", fwd, err)
	}
	if _, _, err := buildForward(wajson.Message{}, chat); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("empty forward accepted")
	}
	if _, _, err := buildForward(stored, mustJID(t, "123@newsletter")); codeOf(err) != rpc.CodeUnsupported {
		t.Fatal("media forward to channel accepted")
	}
}

func TestLocationContactsAndMisc(t *testing.T) {
	if _, err := buildLocation(91, 0, "", "", "", nil); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("bad latitude accepted")
	}
	loc, err := buildLocation(10.77, 106.7, "HCM", "", "", nil)
	if err != nil || loc.GetLocationMessage().GetName() != "HCM" {
		t.Fatal(err)
	}
	card := wajson.VCard{DisplayName: "A", VCard: "BEGIN:VCARD\nVERSION:3.0\nFN:A\nEND:VCARD"}
	one, _ := buildContacts([]wajson.VCard{card}, nil)
	if one.GetContactMessage().GetDisplayName() != "A" {
		t.Fatal("single contact")
	}
	two, _ := buildContacts([]wajson.VCard{card, card}, nil)
	if len(two.GetContactsArrayMessage().GetContacts()) != 2 {
		t.Fatal("contacts array")
	}
	if _, err := buildContacts([]wajson.VCard{{DisplayName: "A", VCard: "x"}}, nil); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("bad vcard accepted")
	}
	if _, err := parseChat("123@broadcast"); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("broadcast list accepted")
	}
	if j, err := parseChat("+84 901234567"); err == nil {
		t.Fatalf("spaces in phone accepted: %v", j)
	}
	if err := checkMessageID("3EB0C767D26A1D8D"); err != nil {
		t.Fatal(err)
	}
	if err := checkMessageID("bad id!"); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("bad id accepted")
	}
	if s, m, _ := typingState("recording", ""); s != types.ChatPresenceComposing || m != types.ChatPresenceMediaAudio {
		t.Fatal("recording state")
	}
	if mutedUntil(true, 0, time.Now()) != -1 || mutedUntil(false, 60, time.Now()) != 0 {
		t.Fatal("mutedUntil")
	}
	if _, v, err := checkPrivacy("lastSeen", "contacts"); err != nil || v != types.PrivacySettingContacts {
		t.Fatal("privacy valid")
	}
	if _, _, err := checkPrivacy("readReceipts", "contacts"); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("privacy invalid value accepted")
	}
	for in, want := range map[string]string{
		"https://chat.whatsapp.com/AbCdEf123":    "AbCdEf123",
		"chat.whatsapp.com/invite/AbCdEf123?x=1": "AbCdEf123",
		"AbCdEf123":                              "AbCdEf123",
	} {
		if got, err := inviteCode(in, ""); err != nil || got != want {
			t.Fatalf("invite %s -> %s %v", in, got, err)
		}
	}
	if _, err := inviteCode("https://evil.example/AbC", ""); codeOf(err) != rpc.CodeBadRequest {
		t.Fatal("foreign link accepted")
	}
}

func TestMessageChatKey(t *testing.T) {
	cases := map[string]string{
		`{"chat":"a@g.us","text":"x"}`:            "a@g.us",
		`{"target":{"chat":"b@g.us","id":"1"}}`:   "b@g.us",
		`{"poll":{"chat":"c@s.whatsapp.net"}}`:    "c@s.whatsapp.net",
		`{"chat":"d@g.us","target":{"chat":"x"}}`: "d@g.us",
		`{"state":"paused"}`:                      "",
		`not json`:                                "",
	}
	for in, want := range cases {
		if got := MessageChatKey(json.RawMessage(in)); got != want {
			t.Fatalf("%s -> %q, want %q", in, got, want)
		}
	}
}

func TestNewsletterContent(t *testing.T) {
	nm := &types.NewsletterMessage{MessageServerID: 42, Timestamp: time.UnixMilli(1000), ViewsCount: 7, Message: &waE2E.Message{
		ImageMessage: &waE2E.ImageMessage{Caption: ptr("c"), DirectPath: ptr("/n/x"), Mimetype: ptr("image/jpeg"), FileSHA256: []byte{1}},
	}}
	m := newsletterMessageJSON(mustJID(t, "123@newsletter"), nm)
	if m.ID != "42" || m.Type != wajson.TypeImage || m.Text != "c" || m.Newsletter.ServerID != 42 || m.Newsletter.Views != 7 {
		t.Fatalf("newsletter message: %+v", m)
	}
	if m.Attachments[0].MediaRef.MediaType != "newsletter" || m.Attachments[0].MediaRef.DirectPath != "/n/x" {
		t.Fatalf("newsletter media: %+v", m.Attachments[0])
	}
	mt, err := downloadMediaType(m.Attachments[0].MediaRef)
	if err != nil || mt != whatsmeow.MediaImage {
		t.Fatalf("download type: %v %v", mt, err)
	}
	var poll wajson.Message
	fillContent(&poll, &waE2E.Message{PollCreationMessageV3: &waE2E.PollCreationMessage{Name: ptr("Q"), Options: []*waE2E.PollCreationMessage_Option{{OptionName: ptr("a")}}}}, false)
	if poll.Type != wajson.TypePoll || poll.Poll.Name != "Q" || poll.Poll.Options[0] != "a" {
		t.Fatalf("poll: %+v", poll)
	}
}

func TestMediaRetryResult(t *testing.T) {
	target := wajson.MessageRef{Chat: userChat, ID: "M1"}
	out := mediaRetryResult(&events.MediaRetry{MessageID: "M1", Error: &events.MediaRetryError{Code: 2}}, retryEntry{target: target, key: make([]byte, 32)})
	if out.OK || out.ErrorCode != rpc.CodeNotFound || out.Target.ID != "M1" {
		t.Fatalf("retry not on phone: %+v", out)
	}
	_ = waMmsRetry.MediaRetryNotification_SUCCESS
	store := newRetryStore()
	store.put("A", retryEntry{target: target, expires: time.Now().Add(time.Minute)})
	if _, ok := store.take("A"); !ok {
		t.Fatal("retry entry lost")
	}
	if _, ok := store.take("A"); ok {
		t.Fatal("retry entry taken twice")
	}
	store.put("B", retryEntry{expires: time.Now().Add(-time.Second)})
	if _, ok := store.take("B"); ok {
		t.Fatal("expired retry entry used")
	}
}

// rpcClient drives a served rpc.Server with send registered on a closed app.
type rpcClient struct {
	t      *testing.T
	in     *io.PipeWriter
	out    *bufio.Reader
	nextID int
}

func (c *rpcClient) call(method string, params any) map[string]any {
	c.t.Helper()
	c.nextID++
	raw, _ := json.Marshal(params)
	line := fmt.Sprintf(`{"id":%d,"method":%q,"params":%s}`, c.nextID, method, raw)
	if _, err := io.WriteString(c.in, line+"\n"); err != nil {
		c.t.Fatal(err)
	}
	for {
		b, err := c.out.ReadBytes('\n')
		if err != nil {
			c.t.Fatal(err)
		}
		var reply map[string]any
		if err := json.Unmarshal(b, &reply); err != nil {
			c.t.Fatal(err)
		}
		if _, isEvent := reply["event"]; isEvent {
			continue
		}
		return reply
	}
}

func TestRegisteredMethodsAndValidation(t *testing.T) {
	log := redact.NewLogger(io.Discard, "test")
	a := app.New(log)
	defer a.Close(context.Background())
	srv := rpc.NewServer(rpc.Config{Info: app.Info("0.0.0"), Logger: log})
	a.SetEmitter(srv)
	Register(srv, a)

	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	done := make(chan error, 1)
	go func() { done <- srv.Serve(context.Background(), inR, outW) }()
	c := &rpcClient{t: t, in: inW, out: bufio.NewReader(outR)}

	hello := c.call("hello", map[string]any{})
	methods := fmt.Sprint(hello["data"].(map[string]any)["methods"])
	for _, m := range []string{
		"sendText", "sendMedia", "sendVoice", "sendSticker", "sendLocation", "sendContact", "sendPoll", "votePoll",
		"react", "editMessage", "revokeMessage", "forwardMessage", "pinMessage", "setDisappearing", "sendTyping",
		"setPresence", "subscribePresence", "downloadMedia", "downloadAvatar", "fetchStickerPack", "requestMediaRetry",
		"archiveChat", "pinChat", "muteChat", "markChatUnread", "starMessage", "deleteChat", "labelChat",
		"getJoinedGroups", "createGroup", "getGroupInfo", "updateGroup", "updateGroupMembers", "groupInviteLink",
		"joinGroup", "leaveGroup", "groupRequests", "getCommunityGroups", "newsletterList", "newsletterInfo",
		"newsletterFollow", "newsletterMessages", "newsletterMarkViewed", "getBlocklist", "blockUser",
		"getPrivacy", "setPrivacy", "rejectCall",
	} {
		if !strings.Contains(methods, m) {
			t.Fatalf("method %s not registered", m)
		}
	}

	dir := t.TempDir()
	file := filepath.Join(dir, "a.jpg")
	if err := os.WriteFile(file, []byte("\xff\xd8\xff jpeg"), 0o600); err != nil {
		t.Fatal(err)
	}
	emptyFile := filepath.Join(dir, "empty.jpg")
	if err := os.WriteFile(emptyFile, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	expect := func(method string, params any, code string) {
		t.Helper()
		reply := c.call(method, params)
		if reply["ok"] != false || reply["errorCode"] != code {
			t.Fatalf("%s %v: want %s, got %v", method, params, code, reply)
		}
	}
	expect("sendMedia", map[string]any{"chat": userChat, "kind": "image", "path": "relative.jpg"}, rpc.CodeFileInvalid)
	expect("sendMedia", map[string]any{"chat": userChat, "kind": "image", "path": filepath.Join(dir, "missing.jpg")}, rpc.CodeFileInvalid)
	expect("sendMedia", map[string]any{"chat": userChat, "kind": "image", "path": emptyFile}, rpc.CodeFileInvalid)
	expect("sendMedia", map[string]any{"chat": userChat, "kind": "image", "path": dir}, rpc.CodeFileInvalid)
	expect("sendMedia", map[string]any{"chat": userChat, "kind": "voice", "path": file}, rpc.CodeBadRequest)
	expect("sendSticker", map[string]any{"chat": userChat, "path": file}, rpc.CodeFileInvalid)
	expect("sendMedia", map[string]any{"chat": userChat, "kind": "image", "path": file}, rpc.CodeNotLoggedIn)
	expect("sendText", map[string]any{"chat": userChat, "text": ""}, rpc.CodeBadRequest)
	expect("sendText", map[string]any{"chat": "nope", "text": "x"}, rpc.CodeBadRequest)
	expect("sendText", map[string]any{"chat": userChat, "text": "x"}, rpc.CodeNotLoggedIn)
	expect("sendPoll", map[string]any{"chat": userChat, "name": "Q", "options": []string{"a"}}, rpc.CodeBadRequest)
	expect("editMessage", map[string]any{"target": map[string]any{"chat": userChat, "id": "M1", "fromMe": true, "timestamp": time.Now().Add(-20 * time.Minute).UnixMilli()}, "text": "x"}, rpc.CodeBadRequest)
	expect("editMessage", map[string]any{"target": map[string]any{"chat": userChat, "id": "M1"}, "text": "x"}, rpc.CodeBadRequest)
	expect("revokeMessage", map[string]any{"target": map[string]any{"chat": userChat, "id": "M1", "fromMe": true, "timestamp": time.Now().Add(-50 * time.Hour).UnixMilli()}}, rpc.CodeBadRequest)
	expect("setDisappearing", map[string]any{"chat": userChat, "timerSec": 3600}, rpc.CodeBadRequest)
	expect("downloadMedia", map[string]any{"mediaRef": map[string]any{"mediaType": "image", "directPath": "/v/x"}, "path": "rel.jpg"}, rpc.CodeFileInvalid)
	expect("downloadMedia", map[string]any{"mediaRef": map[string]any{"mediaType": "image", "directPath": "/v/x"}, "path": filepath.Join(dir, "out.jpg")}, rpc.CodeNotLoggedIn)
	expect("updateGroupMembers", map[string]any{"jid": groupChat, "action": "kick", "participants": []string{member}}, rpc.CodeBadRequest)
	expect("setPrivacy", map[string]any{"setting": "online", "value": "none"}, rpc.CodeBadRequest)
	expect("joinGroup", map[string]any{"link": "https://evil.example/x"}, rpc.CodeBadRequest)
	expect("archiveChat", map[string]any{"chat": userChat, "archive": true}, rpc.CodeNotLoggedIn)

	_ = inW.Close()
	go func() { _, _ = io.Copy(io.Discard, outR) }()
	select {
	case <-done:
	case <-time.After(6 * time.Second):
		t.Fatal("server did not stop on EOF")
	}
}
