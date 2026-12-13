package send

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"
	"go.mau.fi/util/jsontime"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/app"
	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

// fakeAPI records requests; unset responses are empty successes.
type fakeAPI struct {
	threads    map[int64]*instameow.ThreadIGIDs
	users      map[int64]*slidetypes.User
	fetchCalls int
	calls      []string
	text       *slidetypes.SendTextRequest
	media      *slidetypes.SendMediaRequest
	edit       *slidetypes.EditMessageRequest
	unsend     *slidetypes.UnsendMessageRequest
	reaction   *slidetypes.CreateReactionRequest
	markRead   []*slidetypes.MarkReadRequest
	mute       *slidetypes.MuteThreadRequest
	addMembers *slidetypes.AddMembersRequest
	admins     *slidetypes.ModifyAdminsRequest
	create     *slidetypes.CreateGroupRequest
	blocked    [2]string
	title      [2]string
	search     *slidetypes.SearchResponse
	unsendOK   bool
	err        error
}

func newFake() *fakeAPI {
	return &fakeAPI{
		threads: map[int64]*instameow.ThreadIGIDs{
			111: {ShortID: "9001", LongID: "340282366841710300949128000"},
			222: {ShortID: "222", LongID: "340282366841710300949128222"},
		},
		users: map[int64]*slidetypes.User{
			501: {InteropMessagingUserFBID: 501, ID: "7501", Username: "an", FullName: "An"},
			502: {InteropMessagingUserFBID: 502, ID: "7502", Username: "binh"},
		},
		unsendOK: true,
	}
}

func (f *fakeAPI) rec(name string) error { f.calls = append(f.calls, name); return f.err }

func sent(id string) slidetypes.SentMessage {
	return slidetypes.SentMessage{ID: id, MessageID: id, TimestampMS: jsontime.UnixMilliString{Time: time.UnixMilli(1765500000000)}}
}

func (f *fakeAPI) SendMessage(_ context.Context, r *slidetypes.SendTextRequest) (*slidetypes.SendTextResponse, error) {
	f.text = r
	return &slidetypes.SendTextResponse{Message: sent("mid.$text")}, f.rec("SendMessage")
}
func (f *fakeAPI) SendMedia(_ context.Context, r *slidetypes.SendMediaRequest) (*slidetypes.SendMediaResponse, error) {
	f.media = r
	return &slidetypes.SendMediaResponse{Message: sent("mid.$media")}, f.rec("SendMedia")
}
func (f *fakeAPI) EditMessage(_ context.Context, r *slidetypes.EditMessageRequest) (*slidetypes.EditMessageResponse, error) {
	f.edit = r
	return &slidetypes.EditMessageResponse{}, f.rec("EditMessage")
}
func (f *fakeAPI) UnsendMessage(_ context.Context, r *slidetypes.UnsendMessageRequest) (*slidetypes.UnsendMessageResponse, error) {
	f.unsend = r
	return &slidetypes.UnsendMessageResponse{DirectUnsendMessage: f.unsendOK}, f.rec("UnsendMessage")
}
func (f *fakeAPI) SendReaction(_ context.Context, r *slidetypes.CreateReactionRequest) (*slidetypes.SendReactionResponse, error) {
	f.reaction = r
	return &slidetypes.SendReactionResponse{}, f.rec("SendReaction")
}
func (f *fakeAPI) MarkRead(_ context.Context, r *slidetypes.MarkReadRequest) (*slidetypes.MarkReadResponse, error) {
	f.markRead = append(f.markRead, r)
	return &slidetypes.MarkReadResponse{}, f.rec("MarkRead")
}
func (f *fakeAPI) MarkReadValidation(_ context.Context, r *slidetypes.MarkReadRequest) (*slidetypes.MarkReadValidationResponse, error) {
	f.markRead = append(f.markRead, r)
	return &slidetypes.MarkReadValidationResponse{}, f.rec("MarkReadValidation")
}
func (f *fakeAPI) DeleteThread(context.Context, *slidetypes.DeleteThreadRequest) (*slidetypes.DeleteThreadResponse, error) {
	return &slidetypes.DeleteThreadResponse{}, f.rec("DeleteThread")
}
func (f *fakeAPI) LeaveGroup(context.Context, *slidetypes.LeaveThreadRequest) (*slidetypes.LeaveThreadResponse, error) {
	return &slidetypes.LeaveThreadResponse{}, f.rec("LeaveGroup")
}
func (f *fakeAPI) RemoveMember(context.Context, *slidetypes.RemoveMemberRequest) (*slidetypes.RemoveMemberResponse, error) {
	return &slidetypes.RemoveMemberResponse{}, f.rec("RemoveMember")
}
func (f *fakeAPI) AddMembers(_ context.Context, r *slidetypes.AddMembersRequest) (*slidetypes.AddMembersResponse, error) {
	f.addMembers = r
	return &slidetypes.AddMembersResponse{}, f.rec("AddMembers")
}
func (f *fakeAPI) AddAdmins(_ context.Context, r *slidetypes.ModifyAdminsRequest) (*slidetypes.AddAdminsResponse, error) {
	f.admins = r
	return &slidetypes.AddAdminsResponse{}, f.rec("AddAdmins")
}
func (f *fakeAPI) RemoveAdmins(_ context.Context, r *slidetypes.ModifyAdminsRequest) (*slidetypes.RemoveAdminsResponse, error) {
	f.admins = r
	return &slidetypes.RemoveAdminsResponse{}, f.rec("RemoveAdmins")
}
func (f *fakeAPI) AcceptMessageRequest(context.Context, *slidetypes.AcceptMessageRequestRequest) (*slidetypes.AcceptMessageRequestResponse, error) {
	return &slidetypes.AcceptMessageRequestResponse{}, f.rec("AcceptMessageRequest")
}
func (f *fakeAPI) MuteThread(_ context.Context, r *slidetypes.MuteThreadRequest) (*slidetypes.MuteThreadResponse, error) {
	f.mute = r
	return &slidetypes.MuteThreadResponse{}, f.rec("MuteThread")
}
func (f *fakeAPI) PinThread(context.Context, *slidetypes.PinThreadRequest) (*slidetypes.PinThreadResponse, error) {
	return &slidetypes.PinThreadResponse{}, f.rec("PinThread")
}
func (f *fakeAPI) PinMessage(context.Context, *slidetypes.PinMessageRequest) (*slidetypes.PinMessageResponse, error) {
	return &slidetypes.PinMessageResponse{}, f.rec("PinMessage")
}
func (f *fakeAPI) UnpinMessage(context.Context, *slidetypes.PinMessageRequest) (*slidetypes.UnpinMessageResponse, error) {
	return &slidetypes.UnpinMessageResponse{}, f.rec("UnpinMessage")
}
func (f *fakeAPI) GetProfile(_ context.Context, igid string) (*slidetypes.ProfilePageResponse, error) {
	return &slidetypes.ProfilePageResponse{User: &slidetypes.User{InteropMessagingUserFBID: 501, ID: igid, Username: "an"}}, f.rec("GetProfile")
}
func (f *fakeAPI) GetUserForNewDM(_ context.Context, fbid int64) (*slidetypes.UserInfoResponse, error) {
	_ = f.rec("GetUserForNewDM")
	u, ok := f.users[fbid]
	if !ok {
		return &slidetypes.UserInfoResponse{}, nil
	}
	return &slidetypes.UserInfoResponse{Data: u}, nil
}
func (f *fakeAPI) SearchUsers(context.Context, string) (*slidetypes.SearchResponse, error) {
	return f.search, f.rec("SearchUsers")
}
func (f *fakeAPI) CreateGroup(_ context.Context, r *slidetypes.CreateGroupRequest) (*slidetypes.CreateGroupResponse, error) {
	f.create = r
	resp := &slidetypes.CreateGroupResponse{}
	resp.Data.ID = "333"
	return resp, f.rec("CreateGroup")
}
func (f *fakeAPI) EditGroupTitle(_ context.Context, id, title string) error {
	f.title = [2]string{id, title}
	return f.rec("EditGroupTitle")
}
func (f *fakeAPI) SetUserBlocked(_ context.Context, id string, b bool) error {
	f.blocked = [2]string{id, map[bool]string{true: "1", false: "0"}[b]}
	return f.rec("SetUserBlocked")
}
func (f *fakeAPI) EditGroupAvatar(context.Context, string, []byte) error { return f.rec("EditGroupAvatar") }
func (f *fakeAPI) RemoveGroupAvatar(context.Context, string) error       { return f.rec("RemoveGroupAvatar") }
func (f *fakeAPI) SetTyping(context.Context, string, bool) error         { return f.rec("SetTyping") }
func (f *fakeAPI) FetchThreadID(_ context.Context, id int64) (*instameow.ThreadIGIDs, error) {
	f.fetchCalls++
	if ids, ok := f.threads[id]; ok {
		return ids, nil
	}
	return nil, instameow.ErrThreadNotFound
}

var testNow = time.UnixMilli(1765500000000)

func newTestService(f *fakeAPI) *Service {
	s := newService(func() (api, error) { return f, nil }, func() string { return "17841400000000001" }, nil)
	s.now = func() time.Time { return testNow }
	s.newOTID = func() int64 { return 7000000000000000001 }
	s.upload = func(_ context.Context, _ api, _ int64, spec uploadSpec) (int64, error) { return 4242, nil }
	return s
}

func call(t *testing.T, h rpc.Handler, params string) (any, error) {
	t.Helper()
	return h(context.Background(), json.RawMessage(params))
}

func codeOf(err error) string { return rpc.CodeOf(err) }

func mustCode(t *testing.T, err error, code string) {
	t.Helper()
	if err == nil || codeOf(err) != code {
		t.Fatalf("want %s, got %v", code, err)
	}
}

func TestMethodsAndOrderingKeys(t *testing.T) {
	s := newTestService(newFake())
	ordered := map[string]bool{
		"sendText": true, "sendMedia": true, "sendVoice": true, "react": true, "editMessage": true,
		"unsendMessage": true, "markRead": true, "pinMessage": true, "unpinMessage": true,
		"acceptRequest": true, "deleteChat": true, "pinChat": true, "muteChat": true,
		"updateGroupTitle": true, "updateGroupAvatar": true, "addMembers": true, "removeMember": true,
		"updateAdmins": true, "leaveGroup": true,
		"sendTyping": false, "blockUser": false, "getProfile": false, "searchUsers": false,
		"startChat": false, "createGroup": false,
	}
	seen := map[string]bool{}
	for _, m := range s.methods() {
		want, ok := ordered[m.name]
		if !ok {
			t.Errorf("unexpected method %s", m.name)
			continue
		}
		if m.ordered != want {
			t.Errorf("%s ordered=%v, want %v", m.name, m.ordered, want)
		}
		if m.timeout <= 0 || m.timeout > 120*time.Second {
			t.Errorf("%s timeout %v", m.name, m.timeout)
		}
		seen[m.name] = true
	}
	for name := range ordered {
		if !seen[name] {
			t.Errorf("method %s missing", name)
		}
	}
	srv := rpc.NewServer(rpc.Config{})
	for _, m := range s.methods() {
		srv.Register(m.name, m.handler) // panics on duplicates
	}
	if got := rpc.KeyField(ThreadKey)(json.RawMessage(`{"threadId":"111"}`)); got != "111" {
		t.Fatalf("ordering key %q", got)
	}
}

func TestSendTextBuildsRequestAndCachesThread(t *testing.T) {
	f := newFake()
	s := newTestService(f)
	out, err := call(t, s.sendText, `{"threadId":"111","text":"chào @An","replyTo":"mid.$r","mentions":[{"userId":"501","offset":5,"length":3}]}`)
	if err != nil {
		t.Fatal(err)
	}
	res := out.(SendResult)
	if res.MessageID != "mid.$text" || res.OTID != "7000000000000000001" || res.Timestamp != 1765500000000 {
		t.Fatalf("result %+v", res)
	}
	if f.text.IGThreadIGID == nil || *f.text.IGThreadIGID != "9001" || f.text.RecipientIGIDs != nil {
		t.Fatalf("target %+v", f.text)
	}
	if *f.text.ReplyToMessageID != "mid.$r" || len(f.text.Mentions) != 1 || f.text.Mentions[0].FBID != 501 || f.text.MentionedUserIDs[0] != "501" {
		t.Fatalf("reply/mentions %+v", f.text)
	}
	if _, err := call(t, s.sendText, `{"threadId":"111","text":"lần 2","otid":"123"}`); err != nil {
		t.Fatal(err)
	}
	if f.fetchCalls != 1 {
		t.Fatalf("thread ids fetched %d times, want 1 (cache)", f.fetchCalls)
	}
	if f.text.OfflineThreadingID != "123" {
		t.Fatalf("otid not kept: %s", f.text.OfflineThreadingID)
	}
}

func TestSendTextNewDMUsesRecipient(t *testing.T) {
	f := newFake()
	s := newTestService(f)
	if _, err := call(t, s.sendText, `{"threadId":"501","text":"hi"}`); err != nil {
		t.Fatal(err)
	}
	if f.text.IGThreadIGID != nil || len(f.text.RecipientIGIDs) != 1 || f.text.RecipientIGIDs[0] != "501" {
		t.Fatalf("want recipient send, got %+v", f.text)
	}
}

func TestSendTextValidation(t *testing.T) {
	s := newTestService(newFake())
	cases := []string{
		`{"threadId":"111","text":"   "}`,
		`{"threadId":"","text":"a"}`,
		`{"threadId":"abc","text":"a"}`,
		`{"threadId":"111","text":"a","otid":"x"}`,
		`{"threadId":"111","text":"ab","mentions":[{"userId":"501","offset":1,"length":5}]}`,
		`{"threadId":"111","text":"ab","mentions":[{"userId":"x","offset":0,"length":1}]}`,
	}
	for _, c := range cases {
		_, err := call(t, s.sendText, c)
		mustCode(t, err, rpc.CodeBadRequest)
	}
	long := strings.Repeat("ă", app.MaxTextLength+1)
	_, err := call(t, s.sendText, `{"threadId":"111","text":"`+long+`"}`)
	mustCode(t, err, rpc.CodeBadRequest)
	if !strings.Contains(err.Error(), "1000") {
		t.Fatalf("error should name the limit: %v", err)
	}
	if _, err := call(t, s.sendText, `{"threadId":"111","text":"`+strings.Repeat("ă", app.MaxTextLength)+`"}`); err != nil {
		t.Fatalf("1000 characters must pass: %v", err)
	}
}

func writeFile(t *testing.T, name string, data []byte) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(p, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func jsonPath(p string) string {
	b, _ := json.Marshal(p)
	return string(b)
}

func TestMediaFileChecks(t *testing.T) {
	png := writeFile(t, "a.png", []byte("\x89PNG\r\n\x1a\nxxxx"))
	if f, err := checkMediaFile(png, "", ""); err != nil || f.Kind != KindImage || f.Mime != "image/png" {
		t.Fatalf("png: %+v %v", f, err)
	}
	gif := writeFile(t, "a.gif", []byte("GIF89a"))
	if f, err := checkMediaFile(gif, "", ""); err != nil || f.Kind != KindGIF {
		t.Fatalf("gif: %+v %v", f, err)
	}
	if _, err := checkMediaFile(png, "", KindVideo); codeOf(err) != rpc.CodeFileInvalid {
		t.Fatalf("png as video: %v", err)
	}
	jpg := writeFile(t, "a.jpg", []byte{0xff, 0xd8, 0xff})
	if _, err := checkMediaFile(jpg, "", KindSticker); codeOf(err) != rpc.CodeFileInvalid {
		t.Fatalf("jpeg sticker: %v", err)
	}
	mp3 := writeFile(t, "a.mp3", []byte("ID3"))
	if _, err := checkMediaFile(mp3, "", KindVoice); codeOf(err) != rpc.CodeFileInvalid {
		t.Fatalf("mp3 voice: %v", err)
	}
	m4a := writeFile(t, "v.m4a", []byte("xxxxftypM4A "))
	if f, err := checkMediaFile(m4a, "", KindVoice); err != nil || f.Mime != "audio/mp4" {
		t.Fatalf("m4a voice: %+v %v", f, err)
	}
	pdf := writeFile(t, "a.pdf", []byte("%PDF-1.4"))
	if _, err := checkMediaFile(pdf, "", ""); codeOf(err) != rpc.CodeFileInvalid {
		t.Fatalf("pdf: %v", err)
	}
	if _, err := checkMediaFile("relative.png", "", ""); codeOf(err) != rpc.CodeFileInvalid {
		t.Fatalf("relative: %v", err)
	}
	empty := writeFile(t, "e.png", nil)
	if _, err := checkMediaFile(empty, "", ""); codeOf(err) != rpc.CodeFileInvalid {
		t.Fatalf("empty: %v", err)
	}
	big := filepath.Join(t.TempDir(), "big.mp4")
	fh, err := os.Create(big)
	if err != nil {
		t.Fatal(err)
	}
	if err := fh.Truncate(app.MaxFileSize + 1); err != nil {
		t.Fatal(err)
	}
	fh.Close()
	if _, err := checkMediaFile(big, "", ""); codeOf(err) != rpc.CodeFileTooLarge {
		t.Fatalf("big: %v", err)
	}
}

func TestSendMediaAndVoice(t *testing.T) {
	f := newFake()
	s := newTestService(f)
	var got uploadSpec
	s.upload = func(_ context.Context, _ api, key int64, spec uploadSpec) (int64, error) {
		if key != 111 {
			t.Fatalf("upload thread key %d", key)
		}
		got = spec
		return 4242, nil
	}
	png := writeFile(t, "a.png", []byte("\x89PNG\r\n\x1a\nxxxx"))
	out, err := call(t, s.sendMedia, `{"threadId":"111","path":`+jsonPath(png)+`,"replyTo":"mid.$r"}`)
	if err != nil {
		t.Fatal(err)
	}
	if f.media.AttachmentFBID != "4242" || f.media.ThreadID != "9001" || *f.media.ReplyToMessageID != "mid.$r" {
		t.Fatalf("media req %+v", f.media)
	}
	if out.(SendResult).MessageID != "mid.$media" || got.Voice {
		t.Fatalf("result %+v spec %+v", out, got)
	}
	_, err = call(t, s.sendMedia, `{"threadId":"111","path":`+jsonPath(png)+`,"kind":"document"}`)
	mustCode(t, err, rpc.CodeBadRequest)

	m4a := writeFile(t, "v.m4a", []byte("xxxxftypM4A "))
	if _, err := call(t, s.sendVoice, `{"threadId":"111","path":`+jsonPath(m4a)+`,"waveform":[0,128,255]}`); err != nil {
		t.Fatal(err)
	}
	if !got.Voice || len(got.Waveform) != 3 || got.Waveform[2] != 1 || got.Waveform[1] <= 0.4 {
		t.Fatalf("voice spec %+v", got)
	}
}

func TestWaveformScale(t *testing.T) {
	if w := waveform([]float64{0, 0.5, 1}); w[1] != 0.5 {
		t.Fatalf("0..1 kept: %v", w)
	}
	if w := waveform([]float64{-3, 255}); w[0] != 0 || w[1] != 1 {
		t.Fatalf("clamped: %v", w)
	}
	if waveform(nil) != nil {
		t.Fatal("nil")
	}
}

func TestEditLimits(t *testing.T) {
	f := newFake()
	s := newTestService(f)
	if _, err := call(t, s.sendText, `{"threadId":"111","text":"a"}`); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < app.EditMaxCount; i++ {
		if _, err := call(t, s.editMessage, `{"threadId":"111","messageId":"mid.$text","text":"b"}`); err != nil {
			t.Fatalf("edit %d: %v", i+1, err)
		}
	}
	if f.edit.ThreadID != "9001" || f.edit.TargetMessageID != "mid.$text" || f.edit.Body.Value != "b" {
		t.Fatalf("edit req %+v", f.edit)
	}
	_, err := call(t, s.editMessage, `{"threadId":"111","messageId":"mid.$text","text":"c"}`)
	mustCode(t, err, rpc.CodeBadRequest)

	_, err = call(t, s.editMessage, `{"threadId":"111","messageId":"mid.$old","text":"c","editCount":5}`)
	mustCode(t, err, rpc.CodeBadRequest)

	old := testNow.Add(-16 * time.Minute).UnixMilli()
	_, err = call(t, s.editMessage, `{"threadId":"111","messageId":"mid.$x","text":"c","sentAt":`+itoa(old)+`}`)
	mustCode(t, err, rpc.CodeBadRequest)
	ok := testNow.Add(-14 * time.Minute).UnixMilli()
	if _, err := call(t, s.editMessage, `{"threadId":"111","messageId":"mid.$y","text":"c","sentAt":`+itoa(ok)+`}`); err != nil {
		t.Fatal(err)
	}
	_, err = call(t, s.editMessage, `{"threadId":"111","messageId":"mid.$y","text":"   "}`)
	mustCode(t, err, rpc.CodeBadRequest)
}

func itoa(n int64) string { b, _ := json.Marshal(n); return string(b) }

func TestEditTrackerWindow(t *testing.T) {
	tr := newEditTracker()
	tr.recordSent("m", testNow)
	if err := tr.check("m", 0, 0, testNow.Add(15*time.Minute)); err != nil {
		t.Fatalf("at 15 min: %v", err)
	}
	if err := tr.check("m", 0, 0, testNow.Add(15*time.Minute+time.Second)); err == nil {
		t.Fatal("after 15 min must fail")
	}
	if err := tr.check("unknown", 0, 0, testNow); err != nil {
		t.Fatalf("unknown passes to Instagram: %v", err)
	}
}

func TestUnsendReactMarkRead(t *testing.T) {
	f := newFake()
	s := newTestService(f)
	if _, err := call(t, s.unsendMessage, `{"threadId":"111","messageId":"mid.$a"}`); err != nil {
		t.Fatal(err)
	}
	if f.unsend.SendData.ThreadID != "340282366841710300949128000" {
		t.Fatalf("unsend uses long id: %+v", f.unsend)
	}
	_, err := call(t, s.unsendMessage, `{"threadId":"111","messageId":"mid.$a","isSelf":false}`)
	mustCode(t, err, rpc.CodeBadRequest)
	_, err = call(t, s.unsendMessage, `{"threadId":"111","messageId":"mid.$a","senderId":"999"}`)
	mustCode(t, err, rpc.CodeBadRequest)
	f.unsendOK = false
	_, err = call(t, s.unsendMessage, `{"threadId":"111","messageId":"mid.$a"}`)
	mustCode(t, err, rpc.CodeBadRequest)

	if _, err := call(t, s.react, `{"threadId":"111","messageId":"mid.$a","emoji":"❤️"}`); err != nil {
		t.Fatal(err)
	}
	if in := f.reaction.Input; in.ThreadID != "9001" || in.ReactionStatus != slidetypes.ReactionStatusCreated || in.Emoji != "❤" {
		t.Fatalf("reaction %+v", in)
	}
	if _, err := call(t, s.react, `{"threadId":"111","messageId":"mid.$a","emoji":"","previous":"😂"}`); err != nil {
		t.Fatal(err)
	}
	if in := f.reaction.Input; in.ReactionStatus != slidetypes.ReactionStatusDeleted || in.Emoji != "😂" {
		t.Fatalf("reaction remove %+v", in)
	}

	if _, err := call(t, s.markRead, `{"threadId":"111","messageId":"mid.$a","timestamp":1765500000000}`); err != nil {
		t.Fatal(err)
	}
	if len(f.markRead) != 2 || f.markRead[0].Metadata.IGThreadIGID != "340282366841710300949128000" || f.markRead[1].Data.MessageTimestampMS.UnixMilli() != 1765500000000 {
		t.Fatalf("markRead %+v", f.markRead)
	}
	_, err = call(t, s.markRead, `{"threadId":"111"}`)
	mustCode(t, err, rpc.CodeBadRequest)
}

func TestThreadActions(t *testing.T) {
	f := newFake()
	s := newTestService(f)
	for _, c := range []struct {
		h      rpc.Handler
		params string
		want   string
	}{
		{s.acceptRequest, `{"threadId":"111"}`, "AcceptMessageRequest"},
		{s.pinChat, `{"threadId":"111","pinned":true}`, "PinThread"},
		{s.pinMessage, `{"threadId":"111","messageId":"mid.$a"}`, "PinMessage"},
		{s.unpinMessage, `{"threadId":"111","messageId":"mid.$a"}`, "UnpinMessage"},
		{s.sendTyping, `{"threadId":"111","typing":true}`, "SetTyping"},
		{s.deleteChat, `{"threadId":"111"}`, "DeleteThread"},
	} {
		f.calls = nil
		if _, err := call(t, c.h, c.params); err != nil {
			t.Fatalf("%s: %v", c.want, err)
		}
		if len(f.calls) != 1 || f.calls[0] != c.want {
			t.Fatalf("calls %v, want %s", f.calls, c.want)
		}
	}
	// Unknown thread: delete succeeds without a call, others are NOT_FOUND.
	f.calls = nil
	if _, err := call(t, s.deleteChat, `{"threadId":"999"}`); err != nil || len(f.calls) != 0 {
		t.Fatalf("delete unknown: %v %v", err, f.calls)
	}
	_, err := call(t, s.pinChat, `{"threadId":"999","pinned":true}`)
	mustCode(t, err, rpc.CodeNotFound)

	if _, err := call(t, s.muteChat, `{"threadId":"111","mutedUntil":-1}`); err != nil || f.mute.MuteSeconds != -1 {
		t.Fatalf("mute forever %v %+v", err, f.mute)
	}
	until := testNow.Add(time.Hour).UnixMilli()
	if _, err := call(t, s.muteChat, `{"threadId":"111","mutedUntil":`+itoa(until)+`}`); err != nil || f.mute.MuteSeconds != 3600 {
		t.Fatalf("mute 1h %v %+v", err, f.mute)
	}
	if _, err := call(t, s.muteChat, `{"threadId":"111","until":0}`); err != nil || f.mute.MuteSeconds != 0 {
		t.Fatalf("unmute %v %+v", err, f.mute)
	}
	_, err = call(t, s.muteChat, `{"threadId":"111","mutedUntil":1000}`)
	mustCode(t, err, rpc.CodeBadRequest)
	_, err = call(t, s.muteChat, `{"threadId":"111"}`)
	mustCode(t, err, rpc.CodeBadRequest)

	if _, err := call(t, s.blockUser, `{"userId":"501","blocked":true}`); err != nil || f.blocked != [2]string{"7501", "1"} {
		t.Fatalf("block %v %v", err, f.blocked)
	}
	if _, err := call(t, s.blockUser, `{"igid":"8888","block":false}`); err != nil || f.blocked != [2]string{"8888", "0"} {
		t.Fatalf("unblock %v %v", err, f.blocked)
	}
	_, err = call(t, s.blockUser, `{"userId":"501"}`)
	mustCode(t, err, rpc.CodeBadRequest)
	_, err = call(t, s.blockUser, `{"userId":"404","blocked":true}`)
	mustCode(t, err, rpc.CodeNotFound)
}

func TestGroups(t *testing.T) {
	f := newFake()
	s := newTestService(f)
	out, err := call(t, s.createGroup, `{"userIds":["501","502"],"name":" Nhóm bán hàng "}`)
	if err != nil {
		t.Fatal(err)
	}
	th := out.(ThreadResult).Thread
	if th.ID != "333" || !th.IsGroup || th.Name != "Nhóm bán hàng" || len(th.Participants) != 3 {
		t.Fatalf("thread %+v", th)
	}
	if f.create.RecipientFBIDs[1] != "502" || f.title != [2]string{"333", "Nhóm bán hàng"} {
		t.Fatalf("create %+v title %v", f.create, f.title)
	}
	for _, bad := range []string{`{"userIds":["501"]}`, `{"userIds":["501","501"]}`, `{"userIds":["501","x"]}`} {
		_, err := call(t, s.createGroup, bad)
		mustCode(t, err, rpc.CodeBadRequest)
	}
	many := make([]string, app.GroupMaxMembers+1)
	for i := range many {
		many[i] = itoa(int64(1000 + i))
	}
	b, _ := json.Marshal(map[string]any{"userIds": many})
	_, err = call(t, s.createGroup, string(b))
	mustCode(t, err, rpc.CodeBadRequest)

	if _, err := call(t, s.addMembers, `{"threadId":"222","userIds":["501","502"],"igids":["","9502"]}`); err != nil {
		t.Fatal(err)
	}
	if f.addMembers.ThreadID != "222" || strings.Join(f.addMembers.UserIGIDs, ",") != "7501,9502" {
		t.Fatalf("add %+v", f.addMembers)
	}
	_, err = call(t, s.addMembers, `{"threadId":"222","userIds":["501"],"igids":["1","2"]}`)
	mustCode(t, err, rpc.CodeBadRequest)

	if _, err := call(t, s.updateAdmins, `{"threadId":"222","userIds":["501"],"admin":true}`); err != nil || f.calls[len(f.calls)-1] != "AddAdmins" {
		t.Fatalf("admins %v %v", err, f.calls)
	}
	if _, err := call(t, s.updateAdmins, `{"threadId":"222","userIds":["501"],"admin":false}`); err != nil || f.calls[len(f.calls)-1] != "RemoveAdmins" {
		t.Fatalf("admins %v %v", err, f.calls)
	}
	if _, err := call(t, s.removeMember, `{"threadId":"222","userId":"502"}`); err != nil {
		t.Fatal(err)
	}
	_, err = call(t, s.removeMember, `{"threadId":"222","userId":"17841400000000001"}`)
	mustCode(t, err, rpc.CodeBadRequest)
	if _, err := call(t, s.updateGroupTitle, `{"threadId":"222","name":"Mới"}`); err != nil || f.title != [2]string{"222", "Mới"} {
		t.Fatalf("title %v %v", err, f.title)
	}
	_, err = call(t, s.updateGroupTitle, `{"threadId":"222","name":"  "}`)
	mustCode(t, err, rpc.CodeBadRequest)
	if _, err := call(t, s.updateGroupAvatar, `{"threadId":"222"}`); err != nil || f.calls[len(f.calls)-1] != "RemoveGroupAvatar" {
		t.Fatalf("remove avatar %v", err)
	}
	png := writeFile(t, "a.png", []byte("\x89PNG\r\n\x1a\nxxxx"))
	if _, err := call(t, s.updateGroupAvatar, `{"threadId":"222","path":`+jsonPath(png)+`}`); err != nil || f.calls[len(f.calls)-1] != "EditGroupAvatar" {
		t.Fatalf("avatar %v", err)
	}
	webp := writeFile(t, "a.webp", []byte("RIFFxxxxWEBP"))
	_, err = call(t, s.updateGroupAvatar, `{"threadId":"222","path":`+jsonPath(webp)+`}`)
	mustCode(t, err, rpc.CodeFileInvalid)
	if _, err := call(t, s.leaveGroup, `{"threadId":"222"}`); err != nil {
		t.Fatal(err)
	}
}

func TestSearchAndStartChat(t *testing.T) {
	f := newFake()
	s := newTestService(f)
	f.search = &slidetypes.SearchResponse{}
	f.search.Data.Results = []*slidetypes.SearchResult{
		{InteropMessagingUserFBID: 0, Username: "ghost"},
		{InteropMessagingUserFBID: 111, Username: "Shop.Demo", FullName: "Shop", PK: "6111", ProfilePicURL: "https://cdn/a.jpg"},
	}
	out, err := call(t, s.searchUsers, `{"query":" shop "}`)
	if err != nil {
		t.Fatal(err)
	}
	users := out.(map[string]any)["users"].([]igjson.Participant)
	if len(users) != 1 || users[0].ID != "111" || users[0].IGID != "6111" || users[0].AvatarURL == "" {
		t.Fatalf("users %+v", users)
	}
	_, err = call(t, s.searchUsers, `{"query":"  "}`)
	mustCode(t, err, rpc.CodeBadRequest)

	out, err = call(t, s.startChat, `{"username":"@shop.demo"}`)
	if err != nil {
		t.Fatal(err)
	}
	th := out.(ThreadResult).Thread
	if th.ID != "111" || th.IsGroup || th.IGThreadID != "340282366841710300949128000" || th.Name != "Shop" {
		t.Fatalf("start by username %+v", th)
	}
	out, err = call(t, s.startChat, `{"userId":"501"}`)
	if err != nil {
		t.Fatal(err)
	}
	th = out.(ThreadResult).Thread
	if th.ID != "501" || th.IGThreadID != "" || th.Name != "An" || len(th.Participants) != 1 {
		t.Fatalf("new DM %+v", th)
	}
	_, err = call(t, s.startChat, `{"username":"nobody"}`)
	mustCode(t, err, rpc.CodeNotFound)
	_, err = call(t, s.startChat, `{}`)
	mustCode(t, err, rpc.CodeBadRequest)

	out, err = call(t, s.getProfile, `{"igid":"7501"}`)
	if err != nil {
		t.Fatal(err)
	}
	if p := out.(ProfileResult).Participant; p.ID != "501" || p.IGID != "7501" {
		t.Fatalf("profile %+v", p)
	}
}

func TestClientErrorsAreMapped(t *testing.T) {
	s := newService(func() (api, error) { return nil, app.ErrNotLoggedIn }, func() string { return "" }, nil)
	_, err := call(t, s.pinChat, `{"threadId":"111","pinned":true}`)
	mustCode(t, err, rpc.CodeNotLoggedIn)

	f := newFake()
	s = newTestService(f)
	f.err = errors.New("boom")
	_, err = call(t, s.pinChat, `{"threadId":"111","pinned":true}`)
	mustCode(t, err, rpc.CodeInternal)
}
