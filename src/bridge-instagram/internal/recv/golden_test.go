package recv

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"
	"go.mau.fi/mautrix-meta/pkg/messagix/responses"
)

// go test ./internal/recv -run TestGolden -update rewrites the "events" (and
// "result") of every fixture from its "input".
var update = flag.Bool("update", false, "rewrite the golden fixtures in testdata/events")

const (
	testSelf = "100000000000001"
	testNow  = 1797000000000
)

type recorded struct {
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}

type fixture struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Input       struct {
		Kind    string          `json:"kind"`
		Delta   json.RawMessage `json:"delta,omitempty"`
		Mailbox string          `json:"mailbox,omitempty"`
		Typing  *struct {
			ThreadID       string `json:"threadId"`
			SenderID       int64  `json:"senderId"`
			ActivityStatus int    `json:"activityStatus"`
		} `json:"typing,omitempty"`
		Method string          `json:"method,omitempty"`
		Params json.RawMessage `json:"params,omitempty"`
	} `json:"input"`
	Result json.RawMessage `json:"result,omitempty"`
	Events []recorded      `json:"events"`
}

// fakeAPI serves threads from testdata/threads.json.
type fakeAPI struct {
	threads map[string]*slidetypes.ThreadInfo // by chat id
	media   *responses.FetchMediaResponse
	reels   *responses.ReelInfoResponse
	pages   map[string]*slidetypes.SlideMessages // cursor -> page
	calls   []string
}

func (f *fakeAPI) GetMailbox(ctx context.Context) (*slidetypes.MailboxResponse, error) {
	return nil, errors.New("not used")
}

func (f *fakeAPI) PaginateMailbox(ctx context.Context, req *slidetypes.PaginateMailboxRequest) (*slidetypes.PaginateMailboxResponse, error) {
	f.calls = append(f.calls, "PaginateMailbox "+req.Folder+" "+req.Cursor)
	resp := &slidetypes.PaginateMailboxResponse{Mailbox: &slidetypes.MailboxPage{}}
	for _, t := range f.threads {
		if mapFolder(t.SystemFolder) == "pending" && req.Folder == "PENDING" {
			resp.Mailbox.ThreadsByFolder.Edges = append(resp.Mailbox.ThreadsByFolder.Edges,
				slidetypes.Node[slidetypes.WrappedThreadInfo]{Node: slidetypes.WrappedThreadInfo{AsIGDirectThread: t, ID: t.ID}})
		}
	}
	return resp, nil
}

func (f *fakeAPI) GetThread(ctx context.Context, req *slidetypes.GetThreadInfoRequest) (*slidetypes.ThreadInfoResponse, error) {
	f.calls = append(f.calls, "GetThread "+req.ThreadFBID)
	resp := &slidetypes.ThreadInfoResponse{}
	if t, ok := f.threads[req.ThreadFBID]; ok {
		resp.ThreadInfo.AsIGDirectThread = t
	}
	return resp, nil
}

func (f *fakeAPI) PaginateMessages(ctx context.Context, req *slidetypes.PaginateMessagesRequest) (*slidetypes.PaginateMessagesResponse, error) {
	cursor := ""
	if req.AfterCursor != nil {
		cursor = *req.AfterCursor
	}
	f.calls = append(f.calls, "PaginateMessages "+req.ThreadID+" "+cursor)
	resp := &slidetypes.PaginateMessagesResponse{}
	page := f.pages[cursor]
	if page == nil {
		page = &slidetypes.SlideMessages{}
	}
	resp.ThreadInfo.AsIGDirectThread = &slidetypes.MessagesOnlyThread{ID: req.ThreadID, Messages: page}
	return resp, nil
}

func (f *fakeAPI) FetchThreadID(ctx context.Context, fbid int64) (*instameow.ThreadIGIDs, error) {
	key := strconv.FormatInt(fbid, 10)
	for _, t := range f.threads {
		if threadKeyOf(t) == key {
			return &instameow.ThreadIGIDs{ShortID: t.ID, LongID: t.ThreadID}, nil
		}
	}
	return nil, instameow.ErrThreadNotFound
}

func (f *fakeAPI) FetchMedia(ctx context.Context, mediaID, shortcode string) (*responses.FetchMediaResponse, error) {
	f.calls = append(f.calls, "FetchMedia "+mediaID+" "+shortcode)
	if f.media == nil {
		return &responses.FetchMediaResponse{}, nil
	}
	return f.media, nil
}

func (f *fakeAPI) FetchReel(ctx context.Context, reelIDs []string, mediaID string) (*responses.ReelInfoResponse, error) {
	f.calls = append(f.calls, "FetchReel "+strings.Join(reelIDs, ",")+" "+mediaID)
	if f.reels == nil {
		return &responses.ReelInfoResponse{}, nil
	}
	return f.reels, nil
}

func testdataDir() string { return filepath.Join("..", "..", "testdata") }

func readJSON(t *testing.T, path string, v any) {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, v); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
}

// newTestReceiver: own FB id testSelf, a fixed clock, the "known" threads
// already in the directory, the "remote" ones only on the fake client.
func newTestReceiver(t *testing.T) (*Receiver, *fakeAPI, *[]recorded) {
	t.Helper()
	var data struct {
		Known  []*slidetypes.ThreadInfo `json:"known"`
		Remote []*slidetypes.ThreadInfo `json:"remote"`
	}
	readJSON(t, filepath.Join(testdataDir(), "threads.json"), &data)
	fake := &fakeAPI{threads: map[string]*slidetypes.ThreadInfo{}, pages: map[string]*slidetypes.SlideMessages{}}
	var events []recorded
	r := newReceiver(func() (api, error) { return fake, nil }, func() string { return testSelf },
		func(typ string, d any) {
			raw, err := json.Marshal(d)
			if err != nil {
				t.Fatalf("marshal %s: %v", typ, err)
			}
			events = append(events, recorded{Type: typ, Data: raw})
		}, nil, nil)
	r.now = func() time.Time { return time.UnixMilli(testNow) }
	for _, th := range data.Known {
		fake.threads[th.ID] = th
		r.dir.addThread(th)
	}
	for _, th := range data.Remote {
		fake.threads[th.ID] = th
	}
	return r, fake, &events
}

func runFixture(t *testing.T, f *fixture) (json.RawMessage, []recorded) {
	r, _, events := newTestReceiver(t)
	ctx := context.Background()
	var result json.RawMessage
	switch f.Input.Kind {
	case "delta":
		var d slidetypes.Delta
		if err := json.Unmarshal(f.Input.Delta, &d); err != nil {
			t.Fatalf("delta: %v", err)
		}
		if err := r.HandleEvent(ctx, &d); err != nil {
			t.Fatal(err)
		}
	case "typing":
		tp := f.Input.Typing
		if err := r.HandleEvent(ctx, &slidetypes.TypingNotification{ThreadID: tp.ThreadID, SenderID: tp.SenderID, ActivityStatus: tp.ActivityStatus}); err != nil {
			t.Fatal(err)
		}
	case "mailbox":
		var mb slidetypes.Mailbox
		readJSON(t, filepath.Join(testdataDir(), f.Input.Mailbox), &mb)
		r.dir = newDirectory()
		r.HandleMailbox(ctx, &mb)
	case "rpc":
		var handler func(context.Context, json.RawMessage) (any, error)
		switch f.Input.Method {
		case "paginateMessages":
			handler = r.rpcPaginateMessages
		case "getThread":
			handler = r.rpcGetThread
		case "paginateMailbox":
			handler = r.rpcPaginateMailbox
		default:
			t.Fatalf("unknown method %s", f.Input.Method)
		}
		res, err := handler(ctx, f.Input.Params)
		if err != nil {
			t.Fatal(err)
		}
		result, _ = json.Marshal(res)
	default:
		t.Fatalf("unknown input kind %q", f.Input.Kind)
	}
	if *events == nil {
		*events = []recorded{}
	}
	return result, *events
}

func indent(t *testing.T, raw []byte) string {
	t.Helper()
	var buf bytes.Buffer
	if err := json.Indent(&buf, raw, "", "  "); err != nil {
		t.Fatal(err)
	}
	return buf.String()
}

func TestGolden(t *testing.T) {
	dir := filepath.Join(testdataDir(), "events")
	paths, err := filepath.Glob(filepath.Join(dir, "*.json"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("no fixtures in %s: %v", dir, err)
	}
	sort.Strings(paths)
	for _, path := range paths {
		t.Run(strings.TrimSuffix(filepath.Base(path), ".json"), func(t *testing.T) {
			var f fixture
			readJSON(t, path, &f)
			result, events := runFixture(t, &f)
			if *update {
				f.Result, f.Events = result, events
				var buf bytes.Buffer
				enc := json.NewEncoder(&buf)
				enc.SetEscapeHTML(false)
				enc.SetIndent("", "  ")
				if err := enc.Encode(&f); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
					t.Fatal(err)
				}
				return
			}
			if len(events) == 0 && f.Input.Kind != "rpc" {
				t.Fatalf("fixture produced no events")
			}
			got, _ := json.Marshal(events)
			want, _ := json.Marshal(f.Events)
			if indent(t, got) != indent(t, want) {
				t.Errorf("events differ (run with -update after checking):\n got: %s\nwant: %s", indent(t, got), indent(t, want))
			}
			if len(f.Result) > 0 || len(result) > 0 {
				if indent(t, result) != indent(t, f.Result) {
					t.Errorf("result differs:\n got: %s\nwant: %s", indent(t, result), indent(t, f.Result))
				}
			}
		})
	}
}
