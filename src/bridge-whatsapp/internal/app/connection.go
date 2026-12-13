package app

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/types/events"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// handleSessionEvent turns session events into protocol events and state.
func (a *App) handleSessionEvent(cli *whatsmeow.Client, evt any) {
	switch e := evt.(type) {
	case *events.PairSuccess:
		a.setState(wajson.StateConnecting)
		a.Emit("pairSuccess", wajson.Account{
			JID:          wajson.JID(e.ID),
			LID:          wajson.JID(e.LID),
			Phone:        wajson.Phone(e.ID),
			PushName:     cli.Store.PushName,
			BusinessName: e.BusinessName,
			Platform:     e.Platform,
		})
	case *events.PairError:
		a.Emit("pairError", wajson.PairError{Reason: "pair-failed", Message: errText(e.Error), Fatal: true})
	case *events.PairPasskeyRequest:
		a.Emit("passkeyRequest", map[string]any{"publicKey": e.PublicKey})
	case *events.PairPasskeyConfirmation:
		a.Emit("passkeyConfirmation", wajson.PasskeyConfirmation{Code: e.Code, SkipHandoffUX: e.SkipHandoffUX})
	case *events.PairPasskeyError:
		a.Emit("pairError", wajson.PairError{Reason: "passkey", Message: errText(e.Error), Continuation: e.Continuation})
	case *events.Connected:
		a.mu.Lock()
		a.state = wajson.StateConnected
		a.tempBan = nil
		a.lastError = nil
		a.mu.Unlock()
		acc := accountOf(cli.Store)
		if acc == nil {
			acc = &wajson.Account{}
		}
		a.Emit("connected", acc)
	case *events.Disconnected:
		a.mu.Lock()
		if a.state == wajson.StateConnected || a.state == wajson.StateConnecting {
			a.state = wajson.StateDisconnected
		}
		a.mu.Unlock()
		a.Emit("disconnected", wajson.Disconnected{Reason: "server", WillReconnect: cli.EnableAutoReconnect && cli.Store.ID != nil})
	case *events.KeepAliveTimeout:
		a.Emit("keepAlive", wajson.KeepAlive{OK: false, ErrorCount: e.ErrorCount, LastSuccess: unixMs(e.LastSuccess)})
	case *events.KeepAliveRestored:
		a.Emit("keepAlive", wajson.KeepAlive{OK: true})
	case *events.LoggedOut:
		data := wajson.LoggedOut{
			Reason:    connectFailureReason(e.Reason),
			Code:      int(e.Reason),
			OnConnect: e.OnConnect,
			ErrorCode: rpc.CodeAuthExpired,
		}
		a.mu.Lock()
		a.state = wajson.StateLoggedOut
		a.lastError = &wajson.ConnectFailure{Code: data.Code, Reason: data.Reason, ErrorCode: data.ErrorCode}
		a.mu.Unlock()
		a.Emit("loggedOut", data)
		// whatsmeow deletes the device right after this event; give the
		// next login a fresh one.
		go a.resetDevice(cli)
	case *events.StreamReplaced:
		a.setState(wajson.StateStreamReplaced)
		a.Emit("streamReplaced", struct{}{})
	case *events.TemporaryBan:
		ban := &wajson.TempBan{
			Code:      int(e.Code),
			Reason:    tempBanReason(e.Code),
			ExpireMs:  e.Expire.Milliseconds(),
			ErrorCode: rpc.CodeTempBanned,
		}
		if e.Expire > 0 {
			ban.ExpiresAt = time.Now().Add(e.Expire).UnixMilli()
		}
		a.mu.Lock()
		a.state = wajson.StateTempBanned
		a.tempBan = ban
		a.mu.Unlock()
		a.Emit("temporaryBan", ban)
	case *events.ConnectFailure:
		failure := wajson.ConnectFailure{
			Code:      int(e.Reason),
			Reason:    connectFailureReason(e.Reason),
			Message:   redact.String(e.Message),
			ErrorCode: connectFailureCode(e.Reason),
		}
		a.mu.Lock()
		a.lastError = &failure
		if a.state == wajson.StateConnecting || a.state == wajson.StateConnected {
			a.state = wajson.StateDisconnected
		}
		a.mu.Unlock()
		a.Emit("connectFailure", failure)
	case *events.CATRefreshError:
		failure := wajson.ConnectFailure{Reason: "cat-refresh", Message: errText(e.Error), ErrorCode: rpc.CodeNetwork}
		a.mu.Lock()
		a.lastError = &failure
		a.mu.Unlock()
		a.Emit("connectFailure", failure)
	case *events.ClientOutdated:
		a.mu.Lock()
		a.state = wajson.StateClientOutdated
		a.lastError = &wajson.ConnectFailure{Code: int(events.ConnectFailureClientOutdated), Reason: "client-outdated", ErrorCode: rpc.CodeUnsupported}
		a.mu.Unlock()
		a.Emit("clientOutdated", map[string]string{"errorCode": rpc.CodeUnsupported})
	case *events.StreamError:
		a.Emit("streamError", map[string]string{"code": e.Code})
	case *events.OfflineSyncPreview:
		a.Emit("offlineSyncPreview", wajson.OfflineSyncPreview{
			Total: e.Total, Messages: e.Messages, Notifications: e.Notifications,
			Receipts: e.Receipts, AppDataChanges: e.AppDataChanges,
		})
	case *events.OfflineSyncCompleted:
		a.Emit("offlineSyncCompleted", map[string]int{"count": e.Count})
	case *events.NotifyAccountReachoutTimelock:
		a.Emit("reachoutTimelock", wajson.ReachoutTimelock{
			Active:          e.IsActive,
			EnforcementType: e.EnforcementType,
			EndsAt:          unixMs(e.TimeEnforcementEnds.Time),
		})
	}
}

func errText(err error) string {
	if err == nil {
		return ""
	}
	return redact.String(err.Error())
}

func unixMs(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UnixMilli()
}

// connect {waitMs?}
func (a *App) handleConnect(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		WaitMs int `json:"waitMs"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	cli := a.Client()
	if cli == nil {
		return nil, errNotOpen()
	}
	if cli.Store.ID == nil {
		return nil, rpc.Errorf(rpc.CodeNotLoggedIn, "not logged in")
	}
	a.mu.Lock()
	if a.login != nil {
		a.mu.Unlock()
		return nil, rpc.Errorf(rpc.CodeBadRequest, "login in progress")
	}
	if a.state != wajson.StateConnected {
		a.state = wajson.StateConnecting
	}
	a.mu.Unlock()

	// Connect uses the client's background context: the connection must
	// outlive this request.
	if err := cli.Connect(); err != nil && !errors.Is(err, whatsmeow.ErrAlreadyConnected) {
		a.setState(wajson.StateDisconnected)
		return nil, MapError(err)
	}
	if p.WaitMs > 0 {
		wait := time.Duration(min(p.WaitMs, 60000)) * time.Millisecond
		if deadline, ok := ctx.Deadline(); ok && time.Until(deadline) < wait {
			wait = time.Until(deadline) - 100*time.Millisecond
		}
		cli.WaitForConnection(wait)
	}
	return map[string]bool{"connected": cli.IsConnected() && cli.IsLoggedIn(), "loggedIn": true}, nil
}

// disconnect {}
func (a *App) handleDisconnect(ctx context.Context, params json.RawMessage) (any, error) {
	cli := a.Client()
	if cli == nil {
		return struct{}{}, nil
	}
	wasConnected := cli.IsConnected()
	cli.Disconnect()
	a.mu.Lock()
	if a.cli == cli && cli.Store.ID != nil {
		a.state = wajson.StateDisconnected
	}
	a.mu.Unlock()
	if wasConnected {
		a.Emit("disconnected", wajson.Disconnected{Reason: "manual", WillReconnect: false})
	}
	return struct{}{}, nil
}

// logout {force?=true}
func (a *App) handleLogout(ctx context.Context, params json.RawMessage) (any, error) {
	p := struct {
		Force *bool `json:"force"`
	}{}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	force := p.Force == nil || *p.Force
	cli, err := a.RequireLoggedIn()
	if err != nil {
		return nil, err
	}
	if !cli.IsConnected() {
		if err := cli.Connect(); err == nil || errors.Is(err, whatsmeow.ErrAlreadyConnected) {
			cli.WaitForConnection(15 * time.Second)
		}
	}
	remote := true
	if err := cli.Logout(ctx); err != nil {
		if !force {
			return nil, MapError(err)
		}
		a.log.Warnf("remote logout failed, removing the local session: %v", err)
		remote = false
		cli.Disconnect()
		if delErr := cli.Store.Delete(ctx); delErr != nil {
			return nil, MapError(delErr)
		}
	}
	a.resetDevice(cli)
	return map[string]bool{"remote": remote}, nil
}

// setPassive {passive}
func (a *App) handleSetPassive(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Passive bool `json:"passive"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	cli, err := a.RequireConnected()
	if err != nil {
		return nil, err
	}
	if err := cli.SetPassive(ctx, p.Passive); err != nil {
		return nil, MapError(err)
	}
	a.mu.Lock()
	a.passive = p.Passive
	a.mu.Unlock()
	return map[string]bool{"passive": p.Passive}, nil
}
