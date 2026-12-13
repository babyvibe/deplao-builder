package app

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/types/events"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

type recorded struct {
	Type string
	Data any
}

type fakeEmitter struct {
	mu     sync.Mutex
	events []recorded
}

func (f *fakeEmitter) Emit(eventType string, data any) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.events = append(f.events, recorded{eventType, data})
	return nil
}

func (f *fakeEmitter) last(t *testing.T, want string) any {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.events) == 0 || f.events[len(f.events)-1].Type != want {
		t.Fatalf("last event: want %s, got %+v", want, f.events)
	}
	return f.events[len(f.events)-1].Data
}

func newTestApp(t *testing.T) (*App, *fakeEmitter) {
	t.Helper()
	a := New(redact.NewLogger(io.Discard, "test"))
	em := &fakeEmitter{}
	a.SetEmitter(em)
	return a, em
}

// closeTestApp must run (deferred) before t.TempDir cleanups: Windows cannot
// delete an open database.
func closeTestApp(a *App) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	a.Close(ctx)
}

func call(t *testing.T, h rpc.Handler, params any) (any, error) {
	t.Helper()
	raw, _ := json.Marshal(params)
	return h(context.Background(), raw)
}

func openParams(dir string) map[string]any {
	return map[string]any{"dataDir": dir, "storeKey": strings.Repeat("0a", 32)}
}

func TestOpenValidationAndState(t *testing.T) {
	a, _ := newTestApp(t)
	defer closeTestApp(a)
	cases := []map[string]any{
		{},
		{"dataDir": t.TempDir()},
		{"dataDir": t.TempDir(), "storeKey": "short"},
		{"dataDir": "relative", "storeKey": strings.Repeat("0a", 32)},
		{"dataDir": t.TempDir(), "storeKey": strings.Repeat("0a", 32), "historyDays": -1},
	}
	for i, params := range cases {
		if _, err := call(t, a.handleOpen, params); rpc.CodeOf(err) != rpc.CodeBadRequest {
			t.Fatalf("case %d: want BAD_REQUEST, got %v", i, err)
		}
	}

	// Methods before open.
	if _, err := call(t, a.handleLoginQR, nil); rpc.CodeOf(err) != rpc.CodeBadRequest {
		t.Fatalf("loginQR before open: %v", err)
	}
	if _, err := call(t, a.handleGetProfile, nil); rpc.CodeOf(err) != rpc.CodeNotLoggedIn {
		t.Fatalf("getProfile before open: %v", err)
	}
	if st := a.status(); st.State != wajson.StateClosed || st.Opened {
		t.Fatalf("status before open: %+v", st)
	}

	dir := t.TempDir()
	got, err := call(t, a.handleOpen, openParams(dir))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	st := got.(wajson.Status)
	if !st.Opened || st.LoggedIn || st.State != wajson.StateLoggedOut || st.Account != nil {
		t.Fatalf("status after open: %+v", st)
	}
	if _, err := call(t, a.handleOpen, openParams(dir)); err != nil {
		t.Fatalf("second open, same dir: %v", err)
	}
	if _, err := call(t, a.handleOpen, openParams(t.TempDir())); rpc.CodeOf(err) != rpc.CodeBadRequest {
		t.Fatalf("second open, other dir: %v", err)
	}

	// Logged-out session.
	for name, h := range map[string]rpc.Handler{
		"connect": a.handleConnect, "logout": a.handleLogout, "getProfile": a.handleGetProfile,
	} {
		if _, err := call(t, h, nil); rpc.CodeOf(err) != rpc.CodeNotLoggedIn {
			t.Fatalf("%s: want NOT_LOGGED_IN, got %v", name, err)
		}
	}
	if _, err := call(t, a.handleSetPassive, map[string]bool{"passive": true}); rpc.CodeOf(err) != rpc.CodeNotLoggedIn {
		t.Fatalf("setPassive: %v", err)
	}
	if _, err := call(t, a.handleLoginPasskey, map[string]bool{"confirm": true}); rpc.CodeOf(err) != rpc.CodeBadRequest {
		t.Fatalf("loginPasskey without login: %v", err)
	}
	if out, err := call(t, a.handleLoginCancel, nil); err != nil || out.(map[string]bool)["cancelled"] {
		t.Fatalf("loginCancel idle: %v %v", out, err)
	}
	if _, err := call(t, a.handleLoginPhone, map[string]string{"phone": "0901234567"}); rpc.CodeOf(err) != rpc.CodeBadRequest {
		t.Fatalf("loginPhone national number: %v", err)
	}
	if _, err := call(t, a.handleSetPushName, map[string]string{"name": " "}); rpc.CodeOf(err) != rpc.CodeBadRequest {
		t.Fatalf("setPushName empty: %v", err)
	}
	if _, err := call(t, a.handleSetPushName, map[string]string{"name": strings.Repeat("ă", 26)}); rpc.CodeOf(err) != rpc.CodeBadRequest {
		t.Fatalf("setPushName long: %v", err)
	}
	if _, err := call(t, a.handleSetPushName, map[string]string{"name": "Shop"}); rpc.CodeOf(err) != rpc.CodeNotLoggedIn {
		t.Fatalf("setPushName logged out: %v", err)
	}
}

func TestSetProxy(t *testing.T) {
	a, _ := newTestApp(t)
	defer closeTestApp(a)
	for _, bad := range []string{"ftp://h:1", "http://nohost", "socks4://h:1", "::"} {
		if _, err := call(t, a.handleSetProxy, map[string]string{"url": bad}); rpc.CodeOf(err) != rpc.CodeBadRequest {
			t.Fatalf("proxy %q: %v", bad, err)
		}
	}
	for _, good := range []string{"http://u:p@127.0.0.1:8080", "https://proxy.local:443", "socks5://u:p@10.0.0.1:1080", "socks5h://10.0.0.1:1080", ""} {
		if _, err := call(t, a.handleSetProxy, map[string]string{"url": good}); err != nil {
			t.Fatalf("proxy %q: %v", good, err)
		}
	}
	// Set before open, applied to the client open creates.
	if _, err := call(t, a.handleSetProxy, map[string]string{"url": "socks5://10.0.0.1:1080"}); err != nil {
		t.Fatal(err)
	}
	if _, err := call(t, a.handleOpen, openParams(t.TempDir())); err != nil {
		t.Fatal(err)
	}
	if !a.status().Proxy {
		t.Fatal("status should report a proxy")
	}
}

func TestNormalizePhone(t *testing.T) {
	ok := map[string]string{
		"+84 901 234 567":  "84901234567",
		"1 (415) 555-0100": "14155550100",
		"6281234567890":    "6281234567890",
	}
	for in, want := range ok {
		if got, err := NormalizePhone(in); err != nil || got != want {
			t.Fatalf("%q -> %q, %v", in, got, err)
		}
	}
	for _, bad := range []string{"", "0901234567", "12345", "84abc901234", "1234567890123456", "84+901234567"} {
		if _, err := NormalizePhone(bad); rpc.CodeOf(err) != rpc.CodeBadRequest {
			t.Fatalf("%q: want BAD_REQUEST, got %v", bad, err)
		}
	}
}

func TestMapError(t *testing.T) {
	cases := []struct {
		err  error
		code string
	}{
		{whatsmeow.ErrNotLoggedIn, rpc.CodeNotLoggedIn},
		{whatsmeow.ErrNotConnected, rpc.CodeNotConnected},
		{whatsmeow.ErrIQDisconnected, rpc.CodeNotConnected},
		{fmt.Errorf("wrap: %w", whatsmeow.ErrIQTimedOut), rpc.CodeTimeout},
		{context.DeadlineExceeded, rpc.CodeTimeout},
		{whatsmeow.ErrIQRateOverLimit, rpc.CodeRateLimited},
		{whatsmeow.ErrAppStateRateLimited, rpc.CodeRateLimited},
		{whatsmeow.ErrIQLocked, rpc.CodeTempBanned},
		{whatsmeow.ErrGroupNotFound, rpc.CodeNotFound},
		{whatsmeow.ErrMediaDownloadFailedWith410, rpc.CodeNotFound},
		{whatsmeow.ErrProfilePictureNotSet, rpc.CodeNotFound},
		{whatsmeow.ErrIQBadRequest, rpc.CodeBadRequest},
		{whatsmeow.ErrPhoneNumberIsNotInternational, rpc.CodeBadRequest},
		{whatsmeow.ErrNoPermissionInGroup, rpc.CodeBadRequest},
		{whatsmeow.ErrInvalidMediaHMAC, rpc.CodeFileInvalid},
		{whatsmeow.ErrIQServiceUnavailable, rpc.CodeNetwork},
		{&net.OpError{Op: "dial", Err: errors.New("refused")}, rpc.CodeNetwork},
		{store.ErrDeviceDeleted, rpc.CodeAuthExpired},
		{ErrStoreKey, rpc.CodeAuthExpired},
		{errors.New("something else"), rpc.CodeInternal},
		{rpc.Errorf(rpc.CodeFileTooLarge, "x"), rpc.CodeFileTooLarge},
	}
	for _, c := range cases {
		if got := rpc.CodeOf(MapError(c.err)); got != c.code {
			t.Fatalf("%v: want %s, got %s", c.err, c.code, got)
		}
	}
	if MapError(nil) != nil {
		t.Fatal("nil error must stay nil")
	}
}

func TestConnectFailureMapping(t *testing.T) {
	cases := []struct {
		reason events.ConnectFailureReason
		name   string
		code   string
	}{
		{events.ConnectFailureLoggedOut, "logged-out", rpc.CodeAuthExpired},
		{events.ConnectFailureMainDeviceGone, "main-device-gone", rpc.CodeAuthExpired},
		{events.ConnectFailureUnknownLogout, "banned", rpc.CodeAuthExpired},
		{events.ConnectFailureTempBanned, "temp-banned", rpc.CodeTempBanned},
		{events.ConnectFailureClientOutdated, "client-outdated", rpc.CodeUnsupported},
		{events.ConnectFailureServiceUnavailable, "service-unavailable", rpc.CodeNetwork},
		{events.ConnectFailureGeneric, "generic", rpc.CodeInternal},
		{events.ConnectFailureReason(499), "unknown", rpc.CodeInternal},
	}
	for _, c := range cases {
		if got := connectFailureReason(c.reason); got != c.name {
			t.Fatalf("%d name: %s", c.reason, got)
		}
		if got := connectFailureCode(c.reason); got != c.code {
			t.Fatalf("%d code: %s", c.reason, got)
		}
	}
	if tempBanReason(events.TempBanSentTooManySameMessage) != "sent-too-many-same-message" {
		t.Fatal("temp ban reason")
	}
}

func TestSessionEvents(t *testing.T) {
	a, em := newTestApp(t)
	defer closeTestApp(a)
	if _, err := call(t, a.handleOpen, openParams(t.TempDir())); err != nil {
		t.Fatal(err)
	}
	cli := a.Client()

	var hooked []any
	a.AddEventHook(func(evt any) { hooked = append(hooked, evt) })

	a.dispatch(cli, &events.TemporaryBan{Code: events.TempBanSentToTooManyPeople, Expire: time.Hour})
	ban := em.last(t, "temporaryBan").(*wajson.TempBan)
	if ban.Code != 101 || ban.Reason != "sent-to-too-many-people" || ban.ExpireMs != 3600000 || ban.ErrorCode != rpc.CodeTempBanned || ban.ExpiresAt == 0 {
		t.Fatalf("ban: %+v", ban)
	}
	if rpc.CodeOf(a.CheckSendAllowed()) != rpc.CodeTempBanned {
		t.Fatal("sends must be refused while banned")
	}
	if st := a.status(); st.State != wajson.StateTempBanned || st.TempBan == nil {
		t.Fatalf("status: %+v", st)
	}

	a.dispatch(cli, &events.ConnectFailure{Reason: events.ConnectFailureServiceUnavailable, Message: "down"})
	if f := em.last(t, "connectFailure").(wajson.ConnectFailure); f.Code != 503 || f.ErrorCode != rpc.CodeNetwork {
		t.Fatalf("failure: %+v", f)
	}

	a.dispatch(cli, &events.Connected{})
	em.last(t, "connected")
	if a.CheckSendAllowed() != nil {
		t.Fatal("connected clears the ban")
	}

	a.dispatch(cli, &events.StreamReplaced{})
	em.last(t, "streamReplaced")
	if a.status().State != wajson.StateStreamReplaced {
		t.Fatal("stream replaced state")
	}

	a.dispatch(cli, &events.OfflineSyncCompleted{Count: 4})
	if d := em.last(t, "offlineSyncCompleted").(map[string]int); d["count"] != 4 {
		t.Fatalf("offline sync: %v", d)
	}
	a.dispatch(cli, &events.ClientOutdated{})
	em.last(t, "clientOutdated")
	a.dispatch(cli, &events.PairPasskeyConfirmation{Code: "123456"})
	em.last(t, "passkeyConfirmation")

	a.dispatch(cli, &events.LoggedOut{OnConnect: true, Reason: events.ConnectFailureMainDeviceGone})
	out := em.last(t, "loggedOut").(wajson.LoggedOut)
	if out.Reason != "main-device-gone" || out.Code != 403 || out.ErrorCode != rpc.CodeAuthExpired || !out.OnConnect {
		t.Fatalf("loggedOut: %+v", out)
	}
	// The device is replaced with a fresh one for the next login.
	deadline := time.Now().Add(2 * time.Second)
	for a.Client() == cli && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if a.Client() == cli {
		t.Fatal("client was not replaced after loggedOut")
	}
	// Events of the old client are ignored.
	before := len(hooked)
	a.dispatch(cli, &events.Connected{})
	if len(hooked) != before {
		t.Fatal("stale client events must not reach hooks")
	}
	if before != 8 {
		t.Fatalf("hook saw %d events, want 8", before)
	}
}

func TestHello(t *testing.T) {
	a, _ := newTestApp(t)
	defer closeTestApp(a)
	srv := rpc.NewServer(rpc.Config{Info: Info("1.2.3"), Logger: redact.NewLogger(io.Discard, "test")})
	a.Register(srv)

	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	done := make(chan error, 1)
	go func() { done <- srv.Serve(context.Background(), inR, outW) }()
	reader := bufio.NewReader(outR)
	send := func(line string) map[string]any {
		if _, err := io.WriteString(inW, line+"\n"); err != nil {
			t.Fatal(err)
		}
		raw, err := reader.ReadBytes('\n')
		if err != nil {
			t.Fatal(err)
		}
		var reply map[string]any
		if err := json.Unmarshal(raw, &reply); err != nil {
			t.Fatal(err)
		}
		return reply
	}

	hello := send(`{"id":1,"method":"hello"}`)
	data := hello["data"].(map[string]any)
	if data["protocolVersion"].(float64) != 3 || data["bridge"] != "whatsapp" || data["bridgeVersion"] != "1.2.3" {
		t.Fatalf("hello: %v", data)
	}
	limits := data["limits"].(map[string]any)
	for key, want := range map[string]float64{"maxTextLength": 65536, "editWindowSec": 900, "revokeWindowSec": 172800, "maxPollOptions": 12} {
		if limits[key].(float64) != want {
			t.Fatalf("limit %s = %v", key, limits[key])
		}
	}
	methods := fmt.Sprint(data["methods"])
	for _, m := range []string{"open", "loginQR", "loginPhone", "loginPasskey", "loginCancel", "connect", "disconnect", "logout", "getStatus", "getProfile", "setPushName", "setProxy"} {
		if !strings.Contains(methods, m) {
			t.Fatalf("method %s missing from %s", m, methods)
		}
	}
	caps := fmt.Sprint(data["capabilities"])
	for _, c := range []string{"qr-login", "pair-code", "passkey"} {
		if !strings.Contains(caps, c) {
			t.Fatalf("capability %s missing", c)
		}
	}

	status := send(`{"id":2,"method":"getStatus"}`)
	if status["ok"] != true || status["data"].(map[string]any)["state"] != wajson.StateClosed {
		t.Fatalf("getStatus: %v", status)
	}
	bad := send(`{"id":3,"method":"open","params":{"dataDir":"x"}}`)
	if bad["ok"] != false || bad["errorCode"] != rpc.CodeBadRequest {
		t.Fatalf("open bad: %v", bad)
	}

	_ = inW.Close()
	go func() { _, _ = io.Copy(io.Discard, outR) }()
	select {
	case <-done:
	case <-time.After(6 * time.Second):
		t.Fatal("server did not stop on EOF")
	}
}
