// Package app owns the WhatsApp session of one bridge process: the encrypted
// store, the whatsmeow client, login, connection state, profile and proxy.
// recv and send register their RPCs against an *App and reach the client
// through the accessors here; they never create or replace the client.
//
// Locking rule: a.mu only guards fields. Never call a whatsmeow method while
// holding it (Disconnect waits for event handlers, which take a.mu).
package app

import (
	"context"
	"fmt"
	"runtime/debug"
	"sync"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/store/sqlstore"
	waLog "go.mau.fi/whatsmeow/util/log"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// EventHook receives every whatsmeow event of the current client, after the
// app handled session events. Hooks run on whatsmeow's event goroutine, in
// order: return quickly (emit and hand heavy work to a goroutine).
type EventHook func(evt any)

// ClientHook configures each new whatsmeow client before it connects (for
// example ManualHistorySyncDownload). Clients are replaced after a logout.
type ClientHook func(cli *whatsmeow.Client)

// Emitter writes protocol events; *rpc.Server implements it.
type Emitter interface {
	Emit(eventType string, data any) error
}

// App is the session of one account.
type App struct {
	log   *redact.Logger
	waLog waLog.Logger
	ctx   context.Context
	stop  context.CancelFunc

	mu          sync.Mutex
	emitter     Emitter
	store       *Store
	dataDir     string
	cli         *whatsmeow.Client
	proxyURL    string
	login       *loginAttempt
	state       string
	passive     bool
	tempBan     *wajson.TempBan
	lastError   *wajson.ConnectFailure
	hooks       []EventHook
	clientHooks []ClientHook
}

// New creates an App. Call SetEmitter before serving.
func New(log *redact.Logger) *App {
	ctx, stop := context.WithCancel(context.Background())
	return &App{
		log:   log,
		waLog: NewWALogger(log, "whatsmeow"),
		ctx:   ctx,
		stop:  stop,
		state: wajson.StateClosed,
	}
}

// SetEmitter sets where events go (the rpc server).
func (a *App) SetEmitter(e Emitter) {
	a.mu.Lock()
	a.emitter = e
	a.mu.Unlock()
}

// Log returns the redacting logger.
func (a *App) Log() *redact.Logger { return a.log }

// Context is cancelled when the bridge shuts down. Use it (not a request
// ctx) for work that outlives a request.
func (a *App) Context() context.Context { return a.ctx }

// Emit writes an event. Errors (server not serving) are logged only.
func (a *App) Emit(eventType string, data any) {
	a.mu.Lock()
	e := a.emitter
	a.mu.Unlock()
	if e == nil {
		return
	}
	if err := e.Emit(eventType, data); err != nil {
		a.log.Debugf("emit %s dropped: %v", eventType, err)
	}
}

// AddEventHook adds a hook for every whatsmeow event (see EventHook).
func (a *App) AddEventHook(h EventHook) {
	a.mu.Lock()
	a.hooks = append(a.hooks, h)
	a.mu.Unlock()
}

// AddClientHook adds a hook run on every new client (and on the current one).
func (a *App) AddClientHook(h ClientHook) {
	a.mu.Lock()
	a.clientHooks = append(a.clientHooks, h)
	cli := a.cli
	a.mu.Unlock()
	if cli != nil {
		h(cli)
	}
}

// Client returns the current client, or nil before open.
func (a *App) Client() *whatsmeow.Client {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.cli
}

// Container returns the session store container, or nil before open.
func (a *App) Container() *sqlstore.Container {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.store == nil {
		return nil
	}
	return a.store.Container
}

// DataDir returns the data dir given to open ("" before open).
func (a *App) DataDir() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.dataDir
}

// RequireLoggedIn returns the client when a linked device is stored
// (NOT_LOGGED_IN otherwise). The socket may be down.
func (a *App) RequireLoggedIn() (*whatsmeow.Client, error) {
	cli := a.Client()
	if cli == nil {
		return nil, rpc.Errorf(rpc.CodeNotLoggedIn, "session store is not open")
	}
	if cli.Store.ID == nil {
		return nil, rpc.Errorf(rpc.CodeNotLoggedIn, "not logged in")
	}
	return cli, nil
}

// RequireConnected returns the client when it is logged in and connected
// (NOT_LOGGED_IN / NOT_CONNECTED otherwise).
func (a *App) RequireConnected() (*whatsmeow.Client, error) {
	cli, err := a.RequireLoggedIn()
	if err != nil {
		return nil, err
	}
	if !cli.IsConnected() || !cli.IsLoggedIn() {
		return nil, rpc.Errorf(rpc.CodeNotConnected, "not connected")
	}
	return cli, nil
}

// CheckSendAllowed returns TEMP_BANNED while a temporary ban is active. Send
// handlers call it before sending to other people.
func (a *App) CheckSendAllowed() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.tempBan != nil && (a.tempBan.ExpiresAt == 0 || time.Now().UnixMilli() < a.tempBan.ExpiresAt) {
		return rpc.Errorf(rpc.CodeTempBanned, "account is temporarily banned (%s)", a.tempBan.Reason)
	}
	return nil
}

// Close disconnects and closes the store (shutdown).
func (a *App) Close(ctx context.Context) {
	a.mu.Lock()
	cli, st, att := a.cli, a.store, a.login
	a.login = nil
	a.mu.Unlock()
	if att != nil {
		att.cancel()
	}
	if cli != nil {
		done := make(chan struct{})
		go func() {
			cli.Disconnect()
			close(done)
		}()
		select {
		case <-done:
		case <-ctx.Done():
		}
	}
	a.stop()
	if st != nil {
		_ = st.Close()
	}
}

// newClientLocked builds a client for device; callers hold a.mu and must
// run the returned hooks after unlocking.
func (a *App) newClientLocked(device *store.Device) (*whatsmeow.Client, []ClientHook, error) {
	cli := whatsmeow.NewClient(device, a.waLog.Sub("Client"))
	cli.EnableAutoReconnect = true
	cli.InitialAutoReconnect = true
	cli.AutomaticMessageRerequestFromPhone = true
	if err := applyProxy(cli, a.proxyURL); err != nil {
		return nil, nil, err
	}
	cli.AddEventHandler(func(evt any) { a.dispatch(cli, evt) })
	a.cli = cli
	return cli, append([]ClientHook(nil), a.clientHooks...), nil
}

// resetDevice replaces a deleted / logged-out device with a fresh one so a
// new login can start.
func (a *App) resetDevice(old *whatsmeow.Client) {
	a.mu.Lock()
	if a.cli != old || a.store == nil {
		a.mu.Unlock()
		return
	}
	device := a.store.Container.NewDevice()
	cli, hooks, err := a.newClientLocked(device)
	if err == nil {
		a.state = wajson.StateLoggedOut
	}
	a.mu.Unlock()
	if old != nil {
		old.RemoveEventHandlers()
		old.Disconnect()
	}
	if err != nil {
		a.log.Errorf("reset device: %v", err)
		return
	}
	for _, h := range hooks {
		h(cli)
	}
}

// dispatch runs for every event of cli.
func (a *App) dispatch(cli *whatsmeow.Client, evt any) {
	a.mu.Lock()
	current := a.cli == cli
	hooks := append([]EventHook(nil), a.hooks...)
	a.mu.Unlock()
	if !current {
		return
	}
	a.safe("session", func() { a.handleSessionEvent(cli, evt) })
	for _, h := range hooks {
		a.safe("hook", func() { h(evt) })
	}
}

func (a *App) safe(where string, fn func()) {
	defer func() {
		if r := recover(); r != nil {
			a.log.Errorf("panic in %s event handler: %v\n%s", where, r, debug.Stack())
		}
	}()
	fn()
}

func (a *App) setState(state string) {
	a.mu.Lock()
	a.state = state
	a.mu.Unlock()
}

// accountOf reads the account from a device store.
func accountOf(device *store.Device) *wajson.Account {
	if device == nil || device.ID == nil {
		return nil
	}
	return &wajson.Account{
		JID:          wajson.JID(*device.ID),
		LID:          wajson.JID(device.LID),
		Phone:        wajson.Phone(*device.ID),
		PushName:     device.PushName,
		BusinessName: device.BusinessName,
		Platform:     device.Platform,
	}
}

// errNotOpen is returned by login and connection methods before open.
func errNotOpen() error {
	return rpc.Errorf(rpc.CodeBadRequest, "call open first")
}

func wrapf(code, format string, args ...any) error {
	return &rpc.Error{Code: code, Message: fmt.Sprintf(format, args...)}
}
