package recv

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"
	"go.mau.fi/mautrix-meta/pkg/messagix/responses"
	"go.mau.fi/util/jsontime"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

// cdn serves /fresh.jpg, answers 403 for /expired.jpg and checks the
// Referer of /reel.mp4.
func cdn(t *testing.T) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		switch req.URL.Path {
		case "/fresh.jpg":
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write([]byte("\xff\xd8\xffjpegdata"))
		case "/reel.mp4":
			if req.Header.Get("Referer") != igReferer {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write([]byte("mp4data"))
		default:
			w.WriteHeader(http.StatusForbidden)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func imageMessage(id, link string, ts int64) *slidetypes.Message {
	return &slidetypes.Message{
		ID: id, MessageID: id, ThreadFBID: "113546890001", SenderFBID: 100000000000002,
		TimestampMS: jsontime.UnixMilliString{Time: time.UnixMilli(ts)},
		Content: slidetypes.MessageContentWrapper{TypeName: "SlideMessageImageContent", Content: &slidetypes.MessageContentImage{
			Attachments: []*slidetypes.Attachment{{AttachmentFBID: "991", AttachmentType: 2, AttachmentCDNURL: link}},
		}},
	}
}

func call(t *testing.T, h func(context.Context, json.RawMessage) (any, error), params any) (any, error) {
	t.Helper()
	raw, _ := json.Marshal(params)
	return h(context.Background(), raw)
}

func TestDownloadMediaRefreshesExpiredURL(t *testing.T) {
	srv := cdn(t)
	r, fake, _ := newTestReceiver(t)
	r.http = func() *http.Client { return srv.Client() }
	// Newest page lacks the message; the second page has it with a fresh URL.
	fake.threads["113546890001"].SlideMessages = &slidetypes.SlideMessages{
		Edges:    []slidetypes.Node[*slidetypes.Message]{{Node: imageMessage("mid.$new", srv.URL+"/fresh.jpg", testNow-1000)}},
		PageInfo: slidetypes.PageInfo{EndCursor: "c1", HasNextPage: true},
	}
	fake.pages["c1"] = &slidetypes.SlideMessages{Edges: []slidetypes.Node[*slidetypes.Message]{{Node: imageMessage("mid.$old", srv.URL+"/fresh.jpg", testNow-50000)}}}
	path := filepath.Join(t.TempDir(), "media", "a.jpg")
	res, err := call(t, r.rpcDownloadMedia, map[string]any{
		"ref":  igjson.AttachmentRef{ThreadID: "100000000000002", MessageID: "mid.$old", Index: 0, AttachmentID: "991", Source: "message", Timestamp: testNow - 50000},
		"path": path, "url": srv.URL + "/expired.jpg", "kind": "image",
	})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(res)
	if !strings.Contains(string(raw), `"mime":"image/jpeg"`) {
		t.Fatalf("unexpected result %s", raw)
	}
	if data, _ := os.ReadFile(path); !strings.Contains(string(data), "jpegdata") {
		t.Fatalf("file not written")
	}
}

func TestDownloadMediaGoneIsNotFound(t *testing.T) {
	srv := cdn(t)
	r, fake, _ := newTestReceiver(t)
	r.http = func() *http.Client { return srv.Client() }
	fake.threads["113546890001"].SlideMessages = &slidetypes.SlideMessages{
		Edges: []slidetypes.Node[*slidetypes.Message]{{Node: imageMessage("mid.$x", srv.URL+"/expired.jpg", testNow)}},
	}
	_, err := call(t, r.rpcDownloadMedia, map[string]any{
		"ref":  igjson.AttachmentRef{ThreadID: "100000000000002", MessageID: "mid.$x", Source: "message"},
		"path": filepath.Join(t.TempDir(), "b.jpg"),
	})
	if rpc.CodeOf(err) != rpc.CodeNotFound {
		t.Fatalf("want NOT_FOUND, got %v", err)
	}
	// A message that is gone from the history is NOT_FOUND too.
	_, err = call(t, r.rpcRefreshMediaURL, map[string]any{"ref": igjson.AttachmentRef{ThreadID: "100000000000002", MessageID: "mid.$missing"}})
	if rpc.CodeOf(err) != rpc.CodeNotFound {
		t.Fatalf("want NOT_FOUND, got %v", err)
	}
}

func TestRavenExpiredIsNotFound(t *testing.T) {
	msg := &igjson.Message{Raven: &igjson.Raven{ViewMode: "view_once", Expired: true}}
	if _, err := pickAttachment(msg, igjson.AttachmentRef{Source: SourceRaven}); rpc.CodeOf(err) != rpc.CodeNotFound {
		t.Fatalf("want NOT_FOUND, got %v", err)
	}
}

func TestFetchReelFromURLWithReferer(t *testing.T) {
	srv := cdn(t)
	r, fake, _ := newTestReceiver(t)
	r.http = func() *http.Client { return srv.Client() }
	fake.media = &responses.FetchMediaResponse{Items: []*responses.Items{{
		Code: "C9xYzReel01", VideoDuration: 12.5,
		VideoVersions:  []responses.VideoVersions{{Width: 360, Height: 640, URL: srv.URL + "/small.mp4"}, {Width: 720, Height: 1280, URL: srv.URL + "/reel.mp4"}},
		ImageVersions2: responses.ImageVersions2{Candidates: []responses.Candidates{{Width: 720, Height: 1280, URL: srv.URL + "/fresh.jpg"}}},
	}}}
	path := filepath.Join(t.TempDir(), "reel.mp4")
	res, err := call(t, r.rpcFetchReel, map[string]any{"url": "https://www.instagram.com/reel/C9xYzReel01/?igsh=x", "path": path})
	if err != nil {
		t.Fatal(err)
	}
	out := res.(map[string]any)
	media := out["media"].([]igjson.Attachment)
	if len(media) != 1 || media[0].Kind != igjson.KindVideo || media[0].DurationMs != 12500 || media[0].Ref.Source != SourceReel {
		t.Fatalf("unexpected media %+v", media)
	}
	if out["mime"] != "video/mp4" || out["path"] != path {
		t.Fatalf("unexpected download %+v", out)
	}
	if want := "FetchMedia " + shortcodeToMediaID("C9xYzReel01") + " C9xYzReel01"; fake.calls[len(fake.calls)-1] != want {
		t.Fatalf("calls %v", fake.calls)
	}
}

func TestFetchReelStoryExpired(t *testing.T) {
	r, _, _ := newTestReceiver(t)
	_, err := call(t, r.rpcFetchReel, map[string]any{"url": "https://www.instagram.com/stories/hoa.shop/3456789012345600001/?reel_id=5550002"})
	if rpc.CodeOf(err) != rpc.CodeNotFound {
		t.Fatalf("want NOT_FOUND, got %v", err)
	}
}

func TestShortcodeToMediaID(t *testing.T) {
	// Known pair: shortcode "B" = 1, "BA" = 64.
	if got := shortcodeToMediaID("BA"); got != "64" {
		t.Fatalf("got %s", got)
	}
	if got := shortcodeToMediaID("b!"); got != "" {
		t.Fatalf("invalid shortcode decoded to %s", got)
	}
}

func TestClassifyTarget(t *testing.T) {
	cases := map[string]string{
		"https://www.instagram.com/p/C0dE/":                    "post",
		"https://www.instagram.com/reel/C0dE/":                 "reel",
		"https://www.instagram.com/stories/a/123/?reel_id=9":   "story",
		"https://www.instagram.com/lan.nguyen/":                "profile",
		"https://l.facebook.com/l.php?u=https%3A%2F%2Fa.vn%2F": "link",
		"": "unknown",
	}
	for in, want := range cases {
		if got := classifyTarget(in, "").Type; got != want {
			t.Errorf("%q: got %s want %s", in, got, want)
		}
	}
	if u := classifyTarget("https://l.facebook.com/l.php?u=https%3A%2F%2Fa.vn%2Fx", "").URL; u != "https://a.vn/x" {
		t.Errorf("shim not unwrapped: %s", u)
	}
}

func TestPaginateMessagesBeforeTs(t *testing.T) {
	r, fake, events := newTestReceiver(t)
	fake.threads["113546890001"].SlideMessages = &slidetypes.SlideMessages{
		Edges: []slidetypes.Node[*slidetypes.Message]{
			{Node: imageMessage("mid.$3", "https://x/3.jpg", testNow-1000)},
			{Node: imageMessage("mid.$2", "https://x/2.jpg", testNow-2000)},
		},
		PageInfo: slidetypes.PageInfo{EndCursor: "c1", HasNextPage: true},
	}
	fake.pages["c1"] = &slidetypes.SlideMessages{Edges: []slidetypes.Node[*slidetypes.Message]{{Node: imageMessage("mid.$1", "https://x/1.jpg", testNow-3000)}}}
	res, err := call(t, r.rpcPaginateMessages, map[string]any{"threadId": "100000000000002", "beforeTs": testNow - 1500, "limit": 5})
	if err != nil {
		t.Fatal(err)
	}
	page := res.(MessagesPage)
	if len(page.Messages) != 2 || page.Messages[0].ID != "mid.$1" || page.Messages[1].ID != "mid.$2" || page.HasMore {
		t.Fatalf("unexpected page %+v", page)
	}
	if len(*events) != 2 || (*events)[0].Type != igjson.EventBackfillBatch || (*events)[1].Type != igjson.EventBackfillProgress {
		t.Fatalf("events %+v", *events)
	}
}

func TestPaginateMailboxPending(t *testing.T) {
	r, _, _ := newTestReceiver(t)
	res, err := call(t, r.rpcPaginateMailbox, map[string]any{"folder": "pending"})
	if err != nil {
		t.Fatal(err)
	}
	page := res.(MailboxPage)
	if len(page.Threads) != 1 || page.Threads[0].Folder != igjson.FolderPending || page.Threads[0].ID != "100000000000009" {
		t.Fatalf("unexpected page %+v", page)
	}
	if _, err := call(t, r.rpcPaginateMailbox, map[string]any{"folder": "archive"}); rpc.CodeOf(err) != rpc.CodeBadRequest {
		t.Fatalf("want BAD_REQUEST, got %v", err)
	}
}

func TestDeltaWithoutPanicOnNilMessage(t *testing.T) {
	r, _, events := newTestReceiver(t)
	d := &slidetypes.Delta{TypeName: "SlideUQPPNewMessage", ThreadIGID: "113546890001", Data: &slidetypes.NewMessageEvent{}}
	if err := r.HandleEvent(context.Background(), d); err != nil || len(*events) != 0 {
		t.Fatalf("err %v events %v", err, *events)
	}
}
