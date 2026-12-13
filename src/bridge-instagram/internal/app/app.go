// Package app owns the Instagram session of the bridge process: the
// instameow client, the persisted state, the connection loop (connect,
// reconnect with backoff, periodic refresh, account re-checks), proxy and
// status. Session events are handled here; every other client event goes to
// the event hook installed by internal/recv.
//
// Large parts of the connection logic are ported from mautrix-meta
// pkg/igconnector/client.go and handlemeta.go (AGPL-3.0, see LICENSE).
package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"github.com/rs/zerolog"
	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"
	"go.mau.fi/mautrix-meta/pkg/messagix/cookies"
	"go.mau.fi/mautrix-meta/pkg/messagix/types"
	"go.mau.fi/util/exhttp"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

// Emitter sends events to Node (*rpc.Server in production).
type Emitter interface {
	Emit(eventType string, data any) error
}

// EventHook receives every client event that is not a session event
// (slidetypes.Delta, slidetypes.TypingNotification, ...). Returning an error
// makes instameow retry the delta. Installed by internal/recv.
type EventHook func(ctx context.Context, evt slidetypes.ClientEvent) error

// MailboxHook receives the inbox loaded by LoadIndex (after login, on a
// fresh connect and after ResnapshotRequired) before the realtime socket
// starts, so it runs before any delta. viewer may be nil.
type MailboxHook func(ctx context.Context, viewer *types.PolarisViewer, mailbox *slidetypes.Mailbox)

// Config builds an App.
type Config struct {
	Emitter Emitter
	Log     *redact.Logger
	// ZLog is handed to instameow; route it through redact.NewWriter.
	ZLog zerolog.Logger
	// ForceRefreshInterval: periodic full reconnect (igconnector
	// force_refresh_interval_seconds, default 20 h). Negative disables it.
	ForceRefreshInterval time.Duration
}

const (
	DefaultForceRefreshInterval  = 72000 * time.Second
	MaxConnectRetries            = 10
	accountStateRecheckBaseDelay = 5 * time.Minute
	maxConnectBackoff            = 5 * time.Minute
)

// App is the session of one Instagram account.
type App struct {
	emitter Emitter
	log     *redact.Logger
	zlog    zerolog.Logger
	refresh time.Duration

	bg       context.Context
	bgCancel context.CancelFunc

	mu          sync.Mutex
	st          *State // nil = logged out
	cookies     *cookies.Cookies
	client      *instameow.Client
	clientGen   uint64
	indexLoaded bool
	pending     *pendingIndex
	status      string
	proxy       string

	connCtx        context.Context
	connCancel     context.CancelFunc
	periodicCancel context.CancelFunc
	rechecks       int

	eventHook   EventHook
	mailboxHook MailboxHook
	loginActive func() bool
}

type pendingIndex struct {
	viewer  *types.PolarisViewer
	mailbox *slidetypes.Mailbox
}

// New creates a logged-out App.
func New(cfg Config) *App {
	refresh := cfg.ForceRefreshInterval
	if refresh == 0 {
		refresh = DefaultForceRefreshInterval
	}
	log := cfg.Log
	if log == nil {
		log = redact.NewLogger(nil, "instagram-app")
	}
	bg, cancel := context.WithCancel(context.Background())
	return &App{
		emitter:  cfg.Emitter,
		log:      log,
		zlog:     cfg.ZLog,
		refresh:  refresh,
		bg:       bg,
		bgCancel: cancel,
		status:   igjson.StatusLoggedOut,
	}
}

// Log returns the redacted logger.
func (a *App) Log() *redact.Logger { return a.log }

// ZLog returns the logger for instameow clients.
func (a *App) ZLog() zerolog.Logger { return a.zlog }

// Emit sends an event to Node; errors (stdout closed) are logged only.
func (a *App) Emit(eventType string, data any) {
	if a.emitter == nil {
		return
	}
	if err := a.emitter.Emit(eventType, data); err != nil {
		a.log.Debugf("emit %s failed: %v", eventType, err)
	}
}

// SetEventHook installs the hook for non-session client events.
func (a *App) SetEventHook(h EventHook) {
	a.mu.Lock()
	a.eventHook = h
	a.mu.Unlock()
}

// SetMailboxHook installs the hook for inbox snapshots.
func (a *App) SetMailboxHook(h MailboxHook) {
	a.mu.Lock()
	a.mailboxHook = h
	a.mu.Unlock()
}

// SetLoginActive lets getStatus report a pending login flow.
func (a *App) SetLoginActive(fn func() bool) {
	a.mu.Lock()
	a.loginActive = fn
	a.mu.Unlock()
}

// Client returns the live client for requests. NOT_LOGGED_IN without a
// session, NOT_CONNECTED before the index (configs) is loaded.
func (a *App) Client() (*instameow.Client, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.st == nil {
		return nil, ErrNotLoggedIn
	}
	if a.client == nil || !a.indexLoaded {
		return nil, ErrNotConnected
	}
	return a.client, nil
}

// OwnIGID is the account id ("" when logged out).
func (a *App) OwnIGID() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.st == nil {
		return ""
	}
	return a.st.IGID
}

// OwnFBID is the internal Meta id of the account (sender id of own messages).
func (a *App) OwnFBID() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.st == nil {
		return ""
	}
	if a.st.FBID == "" && a.client != nil && a.indexLoaded {
		if fbid := a.client.GetOwnFBID(); fbid != 0 {
			a.st.FBID = strconv.FormatInt(fbid, 10)
		}
	}
	return a.st.FBID
}

// Proxy returns the configured proxy URL ("" = direct).
func (a *App) Proxy() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.proxy
}

// HTTPSettings are the HTTP client settings for a new instameow client,
// proxy included.
func HTTPSettings(proxy string) (exhttp.ClientSettings, error) {
	settings, err := exhttp.SensibleClientSettings.WithProxy(proxy)
	if err != nil {
		// The parse error would echo the proxy URL, credentials included.
		return exhttp.SensibleClientSettings, rpc.Errorf(rpc.CodeBadRequest, "invalid proxy URL")
	}
	return settings, nil
}

// ValidateProxy accepts "", http, https, socks5 and socks5h URLs.
func ValidateProxy(raw string) error {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" {
		return rpc.Errorf(rpc.CodeBadRequest, "invalid proxy URL")
	}
	switch strings.ToLower(parsed.Scheme) {
	case "http", "https", "socks5", "socks5h":
		return nil
	default:
		return rpc.Errorf(rpc.CodeBadRequest, "unsupported proxy scheme %q (http, https, socks5)", parsed.Scheme)
	}
}

// LoginDevice returns the saved Android installation identity for re-login.
func (a *App) LoginDevice() *types.InstagramLoginDevice {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.st == nil || a.st.LoginDevice == nil {
		return nil
	}
	device := *a.st.LoginDevice
	return &device
}

// LoadState installs a persisted session (before connect). seqID / seqIDTS
// (unix ms) override the values inside the state when non-zero.
func (a *App) LoadState(raw json.RawMessage, seqID, seqIDTS int64) (*igjson.LoginAccount, error) {
	st, err := ParseState(raw)
	if err != nil {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "%v", err)
	}
	if seqID != 0 {
		st.SeqID, st.SeqIDTS = seqID, seqIDTS
	}
	a.stopConnection()
	a.mu.Lock()
	a.st = st
	a.cookies = &cookies.Cookies{Platform: types.Instagram}
	values := make(map[cookies.MetaCookieName]string, len(st.Cookies))
	for name, value := range st.Cookies {
		values[cookies.MetaCookieName(name)] = value
	}
	a.cookies.UpdateValues(values)
	a.client = nil
	a.indexLoaded = false
	a.pending = nil
	a.rechecks = 0
	account := a.accountLocked()
	a.mu.Unlock()
	a.setStatus(igjson.StatusDisconnected)
	return account, nil
}

// LoginOutcome is a finished login handed over by internal/login.
type LoginOutcome struct {
	IGID, FBID, Username, FullName, AvatarURL string

	Cookies       *cookies.Cookies
	NativeSession *types.InstagramNativeSession
	LoginDevice   *types.InstagramLoginDevice
	// Client already ran LoadIndex; nil in tests.
	Client  *instameow.Client
	Viewer  *types.PolarisViewer
	Mailbox *slidetypes.Mailbox
}

// AdoptLogin makes a finished login the session of this process. connect
// then reuses the loaded inbox instead of loading it again. It returns the
// state to persist and also emits it.
func (a *App) AdoptLogin(o *LoginOutcome) (json.RawMessage, error) {
	if o == nil || o.IGID == "" || o.Cookies == nil {
		return nil, rpc.Errorf(rpc.CodeInternal, "login finished without a session")
	}
	a.stopConnection()
	a.mu.Lock()
	var device *types.InstagramLoginDevice
	if o.LoginDevice != nil {
		copied := *o.LoginDevice
		device = &copied
	} else if a.st != nil && a.st.IGID == o.IGID {
		device = a.st.LoginDevice
	}
	a.st = &State{
		Version:       StateVersion,
		IGID:          o.IGID,
		FBID:          o.FBID,
		Username:      o.Username,
		FullName:      o.FullName,
		AvatarURL:     o.AvatarURL,
		NativeSession: o.NativeSession,
		LoginDevice:   device,
	}
	a.cookies = o.Cookies
	a.client = nil
	a.indexLoaded = false
	a.pending = nil
	a.rechecks = 0
	if o.Client != nil {
		a.clientGen++
		gen := a.clientGen
		o.Client.SetLogger(a.zlog)
		o.Client.SetEventHandler(a.handlerFor(gen))
		a.client = o.Client
		a.indexLoaded = true
		if dumped, err := o.Client.DumpState(); err == nil && len(dumped) > 0 {
			a.st.Client = dumped
		}
	}
	if o.Mailbox != nil || o.Viewer != nil {
		a.pending = &pendingIndex{viewer: o.Viewer, mailbox: o.Mailbox}
	}
	raw, err := a.snapshotLocked()
	a.mu.Unlock()
	if err != nil {
		return nil, err
	}
	a.Emit(igjson.EventState, igjson.StateEvent{State: raw, Reason: "login"})
	a.setStatus(igjson.StatusDisconnected)
	return raw, nil
}

// Session returns the account and the current state blob.
func (a *App) Session() (*igjson.Session, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.st == nil {
		return &igjson.Session{}, nil
	}
	raw, err := a.snapshotLocked()
	if err != nil {
		return nil, err
	}
	return &igjson.Session{Account: a.accountLocked(), State: raw}, nil
}

// Status answers getStatus.
func (a *App) Status() igjson.Status {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := igjson.Status{
		Status:    a.status,
		LoggedIn:  a.st != nil,
		Connected: a.status == igjson.StatusConnected,
		HasProxy:  a.proxy != "",
	}
	if a.loginActive != nil {
		out.LoginActive = a.loginActive()
	}
	if a.st != nil {
		out.IGID, out.FBID = a.st.IGID, a.st.FBID
		out.Username, out.FullName, out.AvatarURL = a.st.Username, a.st.FullName, a.st.AvatarURL
		out.SeqID = a.st.SeqID
	}
	return out
}

// Logout drops the session. Instagram has no remote logout call in
// instameow (igconnector LogoutRemote only disconnects), so the cookies are
// simply forgotten; Node deletes the stored state.
func (a *App) Logout() {
	a.stopConnection()
	a.mu.Lock()
	wasLoggedIn := a.st != nil
	a.st, a.cookies, a.client, a.pending = nil, nil, nil, nil
	a.indexLoaded = false
	a.mu.Unlock()
	a.setStatus(igjson.StatusLoggedOut)
	if wasLoggedIn {
		a.Emit(igjson.EventLoggedOut, igjson.LoggedOutEvent{Reason: "logout"})
	}
}

// SetProxy changes the proxy for HTTP and the realtime socket. A running
// connection reconnects with the saved state (no new login).
func (a *App) SetProxy(proxy string) (bool, error) {
	proxy = strings.TrimSpace(proxy)
	if err := ValidateProxy(proxy); err != nil {
		return false, err
	}
	if _, err := HTTPSettings(proxy); err != nil {
		return false, err
	}
	a.mu.Lock()
	changed := a.proxy != proxy
	a.proxy = proxy
	active := a.connCtx != nil && a.connCtx.Err() == nil
	a.mu.Unlock()
	if !changed || !active {
		return false, nil
	}
	go a.FullReconnect(false, false)
	return true, nil
}

// Shutdown stops the connection, emits the final state and ends background
// work. Called from rpc.Config.OnShutdown.
func (a *App) Shutdown() {
	a.stopConnection()
	a.mu.Lock()
	var raw json.RawMessage
	if a.st != nil {
		if a.client != nil && a.indexLoaded {
			if dumped, err := a.client.DumpState(); err == nil && len(dumped) > 0 {
				a.st.Client = dumped
			}
		}
		raw, _ = a.snapshotLocked()
	}
	a.mu.Unlock()
	if raw != nil {
		a.Emit(igjson.EventState, igjson.StateEvent{State: raw, Reason: "shutdown"})
	}
	a.bgCancel()
}

func (a *App) accountLocked() *igjson.LoginAccount {
	if a.st == nil {
		return nil
	}
	return &igjson.LoginAccount{
		IGID: a.st.IGID, FBID: a.st.FBID, Username: a.st.Username,
		FullName: a.st.FullName, AvatarURL: a.st.AvatarURL,
	}
}

// snapshotLocked refreshes the cookies in the state and encodes it.
func (a *App) snapshotLocked() (json.RawMessage, error) {
	if a.st == nil {
		return nil, errors.New("not logged in")
	}
	if a.cookies != nil {
		values := a.cookies.GetAll()
		a.st.Cookies = make(map[string]string, len(values))
		for name, value := range values {
			if value != "" {
				a.st.Cookies[string(name)] = value
			}
		}
	}
	a.st.SavedAt = time.Now().UnixMilli()
	return a.st.Marshal()
}

// emitState emits the current state blob.
func (a *App) emitState(reason string) {
	a.mu.Lock()
	if a.st == nil {
		a.mu.Unlock()
		return
	}
	raw, err := a.snapshotLocked()
	a.mu.Unlock()
	if err != nil {
		a.log.Warnf("failed to encode state: %v", err)
		return
	}
	a.Emit(igjson.EventState, igjson.StateEvent{State: raw, Reason: reason})
}

func (a *App) setStatus(status string) {
	a.mu.Lock()
	changed := a.status != status
	a.status = status
	a.mu.Unlock()
	if changed {
		a.Emit(igjson.EventStatus, igjson.StatusEvent{Status: status})
	}
}

func (a *App) currentStatus() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.status
}

func msToTime(ms int64) time.Time {
	if ms <= 0 {
		return time.Time{}
	}
	return time.UnixMilli(ms)
}
