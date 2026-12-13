package app

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"
	"go.mau.fi/mautrix-meta/pkg/messagix/cookies"
	"go.mau.fi/mautrix-meta/pkg/messagix/dgw"
	"go.mau.fi/mautrix-meta/pkg/messagix/httpclient"
	"go.mau.fi/mautrix-meta/pkg/messagix/types"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

type event struct {
	typ  string
	data any
}

type recorder struct {
	mu     sync.Mutex
	events []event
}

func (r *recorder) Emit(eventType string, data any) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, event{eventType, data})
	return nil
}

func (r *recorder) last(typ string) (any, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := len(r.events) - 1; i >= 0; i-- {
		if r.events[i].typ == typ {
			return r.events[i].data, true
		}
	}
	return nil, false
}

func sampleState() json.RawMessage {
	st := &State{
		Version: StateVersion, IGID: "1001", FBID: "17841400000000001", Username: "shop.demo", FullName: "Shop Demo",
		Cookies:       map[string]string{"sessionid": "s", "csrftoken": "c", "ds_user_id": "1001"},
		NativeSession: &types.InstagramNativeSession{Authorization: "Bearer x", UserID: "1001", Device: types.InstagramLoginDevice{DeviceID: "android-1"}},
		LoginDevice:   &types.InstagramLoginDevice{DeviceID: "android-1", PhoneID: "p"},
		Client:        json.RawMessage(`{"Configs":null,"Timestamp":"2026-12-12T00:00:00Z"}`),
		SeqID:         42, SeqIDTS: 1765500000000,
	}
	raw, _ := st.Marshal()
	return raw
}

func newTestApp() (*App, *recorder) {
	rec := &recorder{}
	return New(Config{Emitter: rec, ForceRefreshInterval: -1}), rec
}

func TestStateRoundTrip(t *testing.T) {
	a, _ := newTestApp()
	account, err := a.LoadState(sampleState(), 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if account.IGID != "1001" || account.Username != "shop.demo" {
		t.Fatalf("account %+v", account)
	}
	sess, err := a.Session()
	if err != nil {
		t.Fatal(err)
	}
	back, err := ParseState(sess.State)
	if err != nil {
		t.Fatal(err)
	}
	orig, _ := ParseState(sampleState())
	orig.SavedAt, back.SavedAt = 0, 0
	a1, _ := json.Marshal(orig)
	a2, _ := json.Marshal(back)
	if string(a1) != string(a2) {
		t.Fatalf("state changed in round trip:\n%s\n%s", a1, a2)
	}
	if a.LoginDevice() == nil || a.LoginDevice().DeviceID != "android-1" {
		t.Fatal("login device lost")
	}
	if st := a.Status(); !st.LoggedIn || st.SeqID != 42 || st.Status != igjson.StatusDisconnected {
		t.Fatalf("status %+v", st)
	}
}

func TestLoadStateSeqOverride(t *testing.T) {
	a, _ := newTestApp()
	if _, err := a.LoadState(sampleState(), 99, 1765500001000); err != nil {
		t.Fatal(err)
	}
	if a.Status().SeqID != 99 {
		t.Fatal("seqId param must override the state")
	}
}

func TestParseStateRejects(t *testing.T) {
	for name, raw := range map[string]string{
		"empty":     ``,
		"null":      `null`,
		"no igid":   `{"v":1,"cookies":{"sessionid":"s"}}`,
		"no cookie": `{"v":1,"igid":"1"}`,
		"newer":     `{"v":99,"igid":"1","cookies":{"sessionid":"s"}}`,
		"garbage":   `{`,
	} {
		if _, err := ParseState(json.RawMessage(raw)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	a, _ := newTestApp()
	if _, err := a.LoadState(json.RawMessage(`{}`), 0, 0); rpc.CodeOf(err) != rpc.CodeBadRequest {
		t.Fatalf("bad state should be BAD_REQUEST, got %v", err)
	}
}

func TestClientRequiresSession(t *testing.T) {
	a, _ := newTestApp()
	if _, err := a.Client(); rpc.CodeOf(err) != rpc.CodeNotLoggedIn {
		t.Fatalf("got %v", err)
	}
	if _, err := a.Connect(); rpc.CodeOf(err) != rpc.CodeNotLoggedIn {
		t.Fatalf("connect without session: %v", err)
	}
	if _, err := a.LoadState(sampleState(), 0, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Client(); rpc.CodeOf(err) != rpc.CodeNotConnected {
		t.Fatalf("got %v", err)
	}
}

func TestSessionEvents(t *testing.T) {
	a, rec := newTestApp()
	if _, err := a.LoadState(sampleState(), 0, 0); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	_ = a.HandleEvent(ctx, &slidetypes.Connected{SubscribedSeqID: 40, LatestSeqID: 45})
	data, ok := rec.last(igjson.EventConnected)
	if !ok || !data.(igjson.ConnectedEvent).CatchingUp || a.Status().Status != igjson.StatusConnected {
		t.Fatalf("connected event %+v", data)
	}

	ts := time.UnixMilli(1765500002000)
	_ = a.HandleEvent(ctx, &slidetypes.SeqIDUpdate{SeqID: 46, Timestamp: ts})
	data, _ = rec.last(igjson.EventSeqID)
	if data.(igjson.SeqIDEvent).SeqID != 46 || data.(igjson.SeqIDEvent).Timestamp != ts.UnixMilli() || a.Status().SeqID != 46 {
		t.Fatalf("seqId event %+v", data)
	}

	_ = a.HandleEvent(ctx, &slidetypes.ReconnectionStateUpdate{State: json.RawMessage(`{"Configs":null,"Timestamp":"2026-12-12T01:00:00Z"}`)})
	data, ok = rec.last(igjson.EventState)
	if !ok {
		t.Fatal("no state event")
	}
	st, err := ParseState(data.(igjson.StateEvent).State)
	if err != nil || st.SeqID != 46 || string(st.Client) != `{"Configs":null,"Timestamp":"2026-12-12T01:00:00Z"}` {
		t.Fatalf("state after reconnection update: %v %+v", err, st)
	}
	if _, ok := rec.last(igjson.EventReconnectionState); !ok {
		t.Fatal("no reconnectionState event")
	}

	// A disconnect while no loop runs is ignored (manual disconnect).
	_ = a.HandleEvent(ctx, &slidetypes.Disconnected{Error: errors.New("x"), FailureCount: 1})
	if _, ok := rec.last(igjson.EventDisconnected); ok {
		t.Fatal("disconnect without a running loop should be ignored")
	}
}

func TestAuthErrorEvents(t *testing.T) {
	a, rec := newTestApp()
	if _, err := a.LoadState(sampleState(), 0, 0); err != nil {
		t.Fatal(err)
	}
	_ = a.HandleEvent(context.Background(), &slidetypes.AuthError{Error: httpclient.ErrTokenInvalidatedRedirect})
	data, ok := rec.last(igjson.EventAuthError)
	if !ok || data.(igjson.AuthErrorEvent).Reason != "redirected_to_login" || data.(igjson.AuthErrorEvent).Code != rpc.CodeAuthExpired {
		t.Fatalf("auth error %+v", data)
	}
	if a.Status().Status != igjson.StatusAuthError {
		t.Fatal("status not auth_error")
	}

	_ = a.HandleEvent(context.Background(), &slidetypes.AuthError{Error: httpclient.ErrAccountSuspended})
	data, ok = rec.last(igjson.EventCheckpoint)
	cp := data.(igjson.CheckpointEvent)
	if !ok || cp.Reason != "account_suspended" || cp.Code != rpc.CodeTempBanned || cp.RecheckInMs != (5*time.Minute).Milliseconds() {
		t.Fatalf("checkpoint %+v", cp)
	}
	a.Shutdown()
}

func TestUnauthorizedDisconnectStopsReconnects(t *testing.T) {
	a, rec := newTestApp()
	if _, err := a.LoadState(sampleState(), 0, 0); err != nil {
		t.Fatal(err)
	}
	a.mu.Lock()
	a.connCtx, a.connCancel = context.WithCancel(context.Background())
	a.mu.Unlock()
	if err := a.HandleEvent(context.Background(), &slidetypes.Disconnected{Error: dgw.ErrUnauthorized, FailureCount: 1}); err == nil {
		t.Fatal("unauthorized must return an error to stop reconnects")
	}
	data, _ := rec.last(igjson.EventAuthError)
	if data.(igjson.AuthErrorEvent).Reason != "unauthorized" {
		t.Fatalf("auth error %+v", data)
	}

	a.mu.Lock()
	a.connCtx, a.connCancel = context.WithCancel(context.Background())
	a.mu.Unlock()
	if err := a.HandleEvent(context.Background(), &slidetypes.Disconnected{Error: errors.New("reset"), FailureCount: 2}); err != nil {
		t.Fatal(err)
	}
	data, _ = rec.last(igjson.EventDisconnected)
	if ev := data.(igjson.DisconnectedEvent); !ev.WillRetry || ev.FailureCount != 2 {
		t.Fatalf("disconnected %+v", ev)
	}
	if err := a.HandleEvent(context.Background(), &slidetypes.Disconnected{Error: instameow.ErrMainStreamClosed, FailureCount: 6}); err == nil {
		t.Fatal("main stream closed 6 times must stop reconnects")
	}
}

func TestEventHookGetsDeltas(t *testing.T) {
	a, _ := newTestApp()
	var got slidetypes.ClientEvent
	a.SetEventHook(func(_ context.Context, evt slidetypes.ClientEvent) error {
		got = evt
		return nil
	})
	delta := &slidetypes.Delta{}
	if err := a.HandleEvent(context.Background(), delta); err != nil {
		t.Fatal(err)
	}
	if got != delta {
		t.Fatal("delta not forwarded to the hook")
	}
}

func TestAdoptLoginAndLogout(t *testing.T) {
	a, rec := newTestApp()
	c := &cookies.Cookies{Platform: types.Instagram}
	c.UpdateValues(map[cookies.MetaCookieName]string{"sessionid": "s", "csrftoken": "c", "ds_user_id": "1001"})
	raw, err := a.AdoptLogin(&LoginOutcome{IGID: "1001", Username: "shop.demo", Cookies: c})
	if err != nil {
		t.Fatal(err)
	}
	st, err := ParseState(raw)
	if err != nil || st.Cookies["sessionid"] != "s" {
		t.Fatalf("adopted state %v %+v", err, st)
	}
	if _, ok := rec.last(igjson.EventState); !ok {
		t.Fatal("login must emit state")
	}
	a.Logout()
	if _, ok := rec.last(igjson.EventLoggedOut); !ok || a.Status().LoggedIn {
		t.Fatal("logout did not clear the session")
	}
}

func TestSetProxyValidation(t *testing.T) {
	a, _ := newTestApp()
	for _, good := range []string{"", "http://u:p@127.0.0.1:8080", "https://proxy.example:443", "socks5://127.0.0.1:1080"} {
		if _, err := a.SetProxy(good); err != nil {
			t.Errorf("%q rejected: %v", good, err)
		}
	}
	for _, bad := range []string{"ftp://x:1", "127.0.0.1:8080", "http://"} {
		if _, err := a.SetProxy(bad); rpc.CodeOf(err) != rpc.CodeBadRequest {
			t.Errorf("%q accepted: %v", bad, err)
		}
	}
	if !a.Status().HasProxy {
		t.Fatal("last valid proxy should be kept")
	}
}

func TestMapError(t *testing.T) {
	cases := []struct {
		in   error
		code string
	}{
		{instameow.ErrClientIsNil, rpc.CodeNotConnected},
		{dgw.ErrSocketNotOpen, rpc.CodeNotConnected},
		{dgw.ErrAckTimeout, rpc.CodeTimeout},
		{context.DeadlineExceeded, rpc.CodeTimeout},
		{httpclient.ErrRateLimited, rpc.CodeRateLimited},
		{httpclient.ErrTokenInvalidated, rpc.CodeAuthExpired},
		{httpclient.ErrAccountSuspended, rpc.CodeTempBanned},
		{httpclient.ErrChallengeRequired, rpc.CodeCheckpoint},
		{httpclient.ErrCheckpointRequired, rpc.CodeCheckpoint},
		{httpclient.ErrConsentRequired, rpc.CodeCheckpoint},
		{types.ErrContentUnavailable, rpc.CodeCheckpoint},
		{instameow.ErrThreadNotFound, rpc.CodeNotFound},
		{httpclient.ErrRequestFailed, rpc.CodeNetwork},
		{httpclient.ErrUnexpectedError, rpc.CodeNetwork},
		{errors.New("odd"), rpc.CodeInternal},
		{rpc.Errorf(rpc.CodeFileTooLarge, "big"), rpc.CodeFileTooLarge},
	}
	for _, tc := range cases {
		if got := rpc.CodeOf(MapError(tc.in)); got != tc.code {
			t.Errorf("%v: got %s, want %s", tc.in, got, tc.code)
		}
	}
	if MapError(nil) != nil {
		t.Fatal("nil must stay nil")
	}
}

func TestLimits(t *testing.T) {
	limits := Limits()
	if limits["maxTextLength"] != 1000 || limits["maxFileSize"] != 25000000 || limits["editMaxCount"] != 5 ||
		limits["editWindowSec"] != 900 || limits["groupMaxMembers"] != 250 {
		t.Fatalf("limits %+v", limits)
	}
}
