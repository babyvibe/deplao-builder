package wajson

import (
	"encoding/json"
	"reflect"
	"testing"

	"go.mau.fi/whatsmeow/types"
)

func TestMessageRoundTrip(t *testing.T) {
	msg := Message{
		ID: "3EB0ABCDEF", Chat: "120363000000000000@g.us", ChatType: ChatGroup,
		Sender: "1234567890@lid", SenderLID: "1234567890@lid", SenderPhone: "84901234567",
		PushName: "An", IsGroup: true, Timestamp: 1765500000000, Type: TypeImage,
		Text: "caption *bold*",
		Attachments: []Attachment{{
			Kind: KindImage, Mimetype: "image/jpeg", Size: 1234, Width: 800, Height: 600,
			Thumbnail: []byte{0xff, 0xd8},
			MediaRef: MediaRef{
				MediaType: "image", DirectPath: "/v/t62/abc", MediaKey: []byte{1, 2, 3},
				FileSHA256: []byte{4}, FileEncSHA256: []byte{5}, FileLength: 1234, Mimetype: "image/jpeg",
			},
		}},
		Quote:    &Quote{ID: "XYZ", Sender: "84900000000@s.whatsapp.net", Type: TypeText, Text: "hi"},
		Mentions: []string{"84900000000@s.whatsapp.net"},
		ViewOnce: true, Ephemeral: true, ExpirationSec: 86400,
	}
	raw, err := json.Marshal(msg)
	if err != nil {
		t.Fatal(err)
	}
	var back Message
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(msg, back) {
		t.Fatalf("round trip differs:\n%+v\n%+v", msg, back)
	}
	var generic map[string]any
	_ = json.Unmarshal(raw, &generic)
	ref := generic["attachments"].([]any)[0].(map[string]any)["mediaRef"].(map[string]any)
	if ref["mediaKey"] != "AQID" || ref["directPath"] != "/v/t62/abc" || ref["fileLength"].(float64) != 1234 {
		t.Fatalf("mediaRef json: %v", ref)
	}
	if _, ok := generic["location"]; ok {
		t.Fatal("empty optional fields must be omitted")
	}
}

func TestTemplateRoundTrip(t *testing.T) {
	msg := Message{
		ID: "3EB0TPL", Chat: "84901234567@s.whatsapp.net", ChatType: ChatUser, Sender: "84901234567@s.whatsapp.net",
		Timestamp: 1765500000000, Type: TypeText, Text: "Mã xác minh của bạn là 482913",
		Template: &Template{
			Kind: TemplateKindInteractive, Title: "Xác minh", Footer: "Hết hạn sau 10 phút",
			Buttons: []TemplateButton{
				{Kind: ButtonCopy, Text: "Sao chép mã", Code: "482913"},
				{Kind: ButtonURL, Text: "Mở web", URL: "https://example.com"},
				{Kind: ButtonCall, Text: "Gọi", Phone: "84901234567"},
				{Kind: ButtonList, Text: "Chọn"},
			},
			Rows: []TemplateRow{{Title: "Gói tháng", Description: "99k", Section: "Gói"}, {Title: "Gói năm"}},
		},
	}
	raw, err := json.Marshal(msg)
	if err != nil {
		t.Fatal(err)
	}
	var back Message
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(msg, back) {
		t.Fatalf("round trip differs:\n%+v\n%+v", msg, back)
	}
	var generic map[string]any
	_ = json.Unmarshal(raw, &generic)
	tpl := generic["template"].(map[string]any)
	if tpl["kind"] != "interactive" || len(tpl["buttons"].([]any)) != 4 || len(tpl["rows"].([]any)) != 2 {
		t.Fatalf("template json: %v", tpl)
	}
	button := tpl["buttons"].([]any)[0].(map[string]any)
	if button["code"] != "482913" || button["url"] != nil || button["phone"] != nil {
		t.Fatalf("empty button fields must be omitted: %v", button)
	}
	row := tpl["rows"].([]any)[1].(map[string]any)
	if row["title"] != "Gói năm" || row["description"] != nil || row["section"] != nil {
		t.Fatalf("empty row fields must be omitted: %v", row)
	}

	// A message without one has no template key.
	plain, _ := json.Marshal(Message{ID: "x", Type: TypeText})
	var plainGeneric map[string]any
	_ = json.Unmarshal(plain, &plainGeneric)
	if _, ok := plainGeneric["template"]; ok {
		t.Fatal("template must be omitted when nil")
	}
}

func TestOtherShapesRoundTrip(t *testing.T) {
	pinned := true
	muted := int64(-1)
	values := []any{
		&Group{JID: "1@g.us", Name: "G", Owner: &Person{JID: "1@lid", Phone: "84901"}, Participants: []Participant{{JID: "1@lid", LID: "1@lid", Phone: "84901", IsAdmin: true}}},
		&Contact{JID: "84901@s.whatsapp.net", LID: "9@lid", Phone: "84901", PushName: "P"},
		&Receipt{Chat: "84901@s.whatsapp.net", Sender: Person{JID: "84901@s.whatsapp.net"}, IDs: []string{"a", "b"}, Type: ReceiptRead, Timestamp: 1},
		&ChatState{Chat: "84901@s.whatsapp.net", Action: StatePin, Pinned: &pinned, Timestamp: 2},
		&ChatState{Chat: "84901@s.whatsapp.net", Action: StateMute, MutedUntil: &muted},
		&Status{State: StateConnected, Opened: true, LoggedIn: true, Connected: true, Account: &Account{JID: "84901@s.whatsapp.net", Phone: "84901"}},
	}
	for _, v := range values {
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		back := reflect.New(reflect.TypeOf(v).Elem()).Interface()
		if err := json.Unmarshal(raw, back); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(v, back) {
			t.Fatalf("%T differs: %s", v, raw)
		}
	}
}

func TestJIDHelpers(t *testing.T) {
	ad := types.JID{User: "84901234567", Server: types.DefaultUserServer, Device: 12}
	if JID(ad) != "84901234567@s.whatsapp.net" || Phone(ad) != "84901234567" {
		t.Fatalf("device JID: %s %s", JID(ad), Phone(ad))
	}
	if JID(types.EmptyJID) != "" || JIDPtr(nil) != "" {
		t.Fatal("empty JID")
	}
	legacy := types.NewJID("14155550100", types.LegacyUserServer)
	if JID(legacy) != "14155550100@s.whatsapp.net" {
		t.Fatalf("legacy: %s", JID(legacy))
	}
	lid := types.NewJID("987654321", types.HiddenUserServer)
	if Phone(lid) != "" || ChatType(lid) != ChatLID {
		t.Fatal("lid")
	}
	if ChatType(types.StatusBroadcastJID) != ChatStatus || ChatType(types.NewJID("1", types.GroupServer)) != ChatGroup ||
		ChatType(types.NewJID("1", types.NewsletterServer)) != ChatNewsletter || ChatType(types.NewJID("1", types.BotServer)) != ChatOther {
		t.Fatal("chat types")
	}
	p := NewPerson(lid, ad)
	if p.JID != "987654321@lid" || p.LID != "987654321@lid" || p.Phone != "84901234567" {
		t.Fatalf("person: %+v", p)
	}

	for in, want := range map[string]string{
		"+84901234567":                 "84901234567@s.whatsapp.net",
		"84901234567:3@s.whatsapp.net": "84901234567@s.whatsapp.net",
		"123@g.us":                     "123@g.us",
		"status@broadcast":             "status@broadcast",
		"14155550100@c.us":             "14155550100@s.whatsapp.net",
	} {
		if got, ok := ParseJID(in); !ok || got.String() != want {
			t.Fatalf("ParseJID(%q) = %s %v", in, got, ok)
		}
	}
	for _, bad := range []string{"", "abc", "@g.us", "84 90"} {
		if _, ok := ParseJID(bad); ok {
			t.Fatalf("ParseJID(%q) should fail", bad)
		}
	}
}
