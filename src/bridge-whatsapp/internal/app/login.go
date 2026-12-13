package app

import (
	"context"
	"encoding/json"
	"errors"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waCompanionReg"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/types"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// Login modes.
const (
	modeQR    = "qr"
	modePhone = "phone"
)

// firstCodeWait bounds how long loginPhone waits for the login socket.
const firstCodeWait = 30 * time.Second

type loginAttempt struct {
	mode      string
	cancel    context.CancelFunc
	firstCode chan struct{}
	firstOnce sync.Once
	done      chan struct{}
	doneOnce  sync.Once
}

func (l *loginAttempt) markFirstCode() {
	l.firstOnce.Do(func() { close(l.firstCode) })
}

// open {dataDir, storeKey, deviceName?, historyDays?, fullHistory?}
func (a *App) handleOpen(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		DataDir     string `json:"dataDir"`
		StoreKey    string `json:"storeKey"`
		DeviceName  string `json:"deviceName"`
		HistoryDays int    `json:"historyDays"`
		FullHistory bool   `json:"fullHistory"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	if p.DataDir == "" {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "dataDir is required")
	}
	key, err := ParseStoreKey(p.StoreKey)
	if err != nil {
		return nil, err
	}
	if p.HistoryDays < 0 || p.HistoryDays > 3650 {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "historyDays must be between 0 and 3650")
	}

	a.mu.Lock()
	if a.store != nil {
		same := a.dataDir == p.DataDir
		a.mu.Unlock()
		if !same {
			return nil, rpc.Errorf(rpc.CodeBadRequest, "already open with another dataDir")
		}
		return a.status(), nil
	}
	a.mu.Unlock()

	configureDevice(p.DeviceName, p.HistoryDays, p.FullHistory)
	st, err := OpenStore(ctx, p.DataDir, key, a.waLog.Sub("Store"))
	if err != nil {
		return nil, err
	}
	device, err := st.Container.GetFirstDevice(ctx)
	if err != nil {
		_ = st.Close()
		return nil, MapError(err)
	}

	a.mu.Lock()
	a.store = st
	a.dataDir = p.DataDir
	cli, hooks, err := a.newClientLocked(device)
	if err != nil {
		a.store, a.dataDir = nil, ""
		a.mu.Unlock()
		_ = st.Close()
		return nil, err
	}
	if device.ID != nil {
		a.state = wajson.StateDisconnected
	} else {
		a.state = wajson.StateLoggedOut
	}
	a.mu.Unlock()
	for _, h := range hooks {
		h(cli)
	}
	return a.status(), nil
}

// configureDevice sets the companion device props sent when pairing (the
// name shown under "Linked devices" and the history sync request).
func configureDevice(name string, historyDays int, fullHistory bool) {
	name = strings.TrimSpace(name)
	if name == "" {
		name = "Deplao"
	}
	store.SetOSInfo(name, [3]uint32{1, 0, 0})
	store.DeviceProps.PlatformType = waCompanionReg.DeviceProps_DESKTOP.Enum()
	store.DeviceProps.RequireFullSync = &fullHistory
	if historyDays > 0 {
		days := uint32(historyDays)
		store.DeviceProps.HistorySyncConfig.FullSyncDaysLimit = &days
	} else {
		store.DeviceProps.HistorySyncConfig.FullSyncDaysLimit = nil
	}
}

// startPairing opens the login socket and a QR channel. Called with the
// "login" ordering key held, so attempts never overlap.
func (a *App) startPairing(mode string) (*loginAttempt, *whatsmeow.Client, error) {
	cli := a.Client()
	if cli == nil {
		return nil, nil, errNotOpen()
	}
	if cli.Store.ID != nil {
		return nil, nil, rpc.Errorf(rpc.CodeBadRequest, "already logged in, logout first")
	}
	a.cancelLogin()
	if cli.IsConnected() {
		cli.Disconnect()
	}

	ctx, cancel := context.WithCancel(a.ctx)
	att := &loginAttempt{mode: mode, cancel: cancel, firstCode: make(chan struct{}), done: make(chan struct{})}
	qrChan, err := cli.GetQRChannel(ctx)
	if err != nil {
		cancel()
		return nil, nil, MapError(err)
	}
	a.mu.Lock()
	a.login = att
	a.state = wajson.StatePairing
	a.mu.Unlock()

	go a.consumeQR(cli, att, ctx, qrChan)
	if err := cli.Connect(); err != nil && !errors.Is(err, whatsmeow.ErrAlreadyConnected) {
		a.finishLogin(att)
		return nil, nil, MapError(err)
	}
	return att, cli, nil
}

// consumeQR forwards QR codes and reports how pairing ended.
func (a *App) consumeQR(cli *whatsmeow.Client, att *loginAttempt, ctx context.Context, ch <-chan whatsmeow.QRChannelItem) {
	defer a.finishLogin(att)
	for {
		var item whatsmeow.QRChannelItem
		var ok bool
		select {
		case item, ok = <-ch:
		case <-ctx.Done():
			return
		}
		if !ok {
			return
		}
		switch item.Event {
		case whatsmeow.QRChannelEventCode:
			if att.mode == modeQR {
				a.Emit("qr", wajson.QR{Code: item.Code, TimeoutMs: item.Timeout.Milliseconds()})
			}
			att.markFirstCode()
		case whatsmeow.QRChannelSuccess.Event:
			return
		case whatsmeow.QRChannelTimeout.Event:
			a.Emit("pairError", wajson.PairError{Reason: "timeout", Fatal: true})
			return
		case whatsmeow.QRChannelClientOutdated.Event:
			a.Emit("pairError", wajson.PairError{Reason: "client-outdated", Fatal: true})
			return
		case whatsmeow.QRChannelScannedWithoutMultidevice.Event:
			a.Emit("pairError", wajson.PairError{Reason: "scanned-without-multidevice", Fatal: false})
		case whatsmeow.QRChannelErrUnexpectedEvent.Event:
			a.Emit("pairError", wajson.PairError{Reason: "unexpected-state", Fatal: true})
			return
		case whatsmeow.QRChannelEventError:
			// PairError is emitted from the event handler.
			return
		}
	}
}

// finishLogin clears the attempt; a socket left without a device is closed.
func (a *App) finishLogin(att *loginAttempt) {
	a.mu.Lock()
	cli := a.cli
	current := a.login == att
	if current {
		a.login = nil
		if a.state == wajson.StatePairing && (cli == nil || cli.Store.ID == nil) {
			a.state = wajson.StateLoggedOut
		}
	}
	a.mu.Unlock()
	att.doneOnce.Do(func() { close(att.done) })
	att.cancel()
	if current && cli != nil && cli.Store.ID == nil && cli.IsConnected() {
		cli.Disconnect()
	}
}

// cancelLogin cancels the running attempt, if any. It reports whether one ran.
func (a *App) cancelLogin() bool {
	a.mu.Lock()
	att := a.login
	a.mu.Unlock()
	if att == nil {
		return false
	}
	att.cancel()
	a.finishLogin(att)
	return true
}

// loginQR {} -> {started}; codes arrive as qr events.
func (a *App) handleLoginQR(ctx context.Context, params json.RawMessage) (any, error) {
	if _, _, err := a.startPairing(modeQR); err != nil {
		return nil, err
	}
	return map[string]bool{"started": true}, nil
}

// loginPhone {phone, showPushNotification?=true, clientDisplayName?} -> {code}
func (a *App) handleLoginPhone(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Phone                string `json:"phone"`
		ShowPushNotification *bool  `json:"showPushNotification"`
		ClientDisplayName    string `json:"clientDisplayName"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	phone, err := NormalizePhone(p.Phone)
	if err != nil {
		return nil, err
	}
	showPush := p.ShowPushNotification == nil || *p.ShowPushNotification
	display := strings.TrimSpace(p.ClientDisplayName)
	if display == "" {
		display = DefaultClientDisplayName()
	}

	att, cli, err := a.startPairing(modePhone)
	if err != nil {
		return nil, err
	}
	wait := time.NewTimer(firstCodeWait)
	defer wait.Stop()
	select {
	case <-att.firstCode:
	case <-att.done:
		return nil, rpc.Errorf(rpc.CodeNetwork, "login socket closed before pairing could start")
	case <-wait.C:
		a.cancelLogin()
		return nil, rpc.Errorf(rpc.CodeTimeout, "login socket did not get ready")
	case <-ctx.Done():
		a.cancelLogin()
		return nil, ctx.Err()
	}
	code, err := cli.PairPhone(ctx, phone, showPush, whatsmeow.PairClientChrome, display)
	if err != nil {
		a.cancelLogin()
		return nil, MapError(err)
	}
	return map[string]string{"code": code}, nil
}

// loginPasskey {response} | {confirm:true}
func (a *App) handleLoginPasskey(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Response *types.WebAuthnResponse `json:"response"`
		Confirm  bool                    `json:"confirm"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	cli := a.Client()
	if cli == nil {
		return nil, errNotOpen()
	}
	a.mu.Lock()
	pairing := a.login != nil
	a.mu.Unlock()
	if !pairing {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "no login in progress")
	}
	switch {
	case p.Confirm:
		if err := cli.SendPasskeyConfirmation(ctx); err != nil {
			return nil, MapError(err)
		}
	case p.Response != nil:
		if err := cli.SendPasskeyResponse(ctx, p.Response); err != nil {
			return nil, MapError(err)
		}
	default:
		return nil, rpc.Errorf(rpc.CodeBadRequest, "response or confirm is required")
	}
	return struct{}{}, nil
}

// loginCancel {} -> {cancelled}
func (a *App) handleLoginCancel(ctx context.Context, params json.RawMessage) (any, error) {
	return map[string]bool{"cancelled": a.cancelLogin()}, nil
}

// NormalizePhone validates a pairing phone number: international format,
// digits only after removing spaces, dashes, dots, brackets and a leading +.
// Numbers are never rewritten (no 0 -> 84 guessing).
func NormalizePhone(value string) (string, error) {
	var b strings.Builder
	for i, r := range strings.TrimSpace(value) {
		switch {
		case r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == '+' && i == 0, r == ' ', r == '-', r == '.', r == '(', r == ')':
		default:
			return "", rpc.Errorf(rpc.CodeBadRequest, "phone must contain digits only")
		}
	}
	phone := b.String()
	switch {
	case len(phone) < 7 || len(phone) > 15:
		return "", rpc.Errorf(rpc.CodeBadRequest, "phone must have 7 to 15 digits in international format")
	case phone[0] == '0':
		return "", rpc.Errorf(rpc.CodeBadRequest, "phone must be international (country code, no leading 0)")
	}
	return phone, nil
}

// DefaultClientDisplayName is the "Browser (OS)" name WhatsApp shows in the
// pairing code prompt; the server only accepts common values.
func DefaultClientDisplayName() string {
	switch runtime.GOOS {
	case "windows":
		return "Chrome (Windows)"
	case "darwin":
		return "Chrome (Mac OS)"
	default:
		return "Chrome (Linux)"
	}
}
