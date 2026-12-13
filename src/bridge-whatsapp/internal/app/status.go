package app

import (
	"context"
	"encoding/json"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// status snapshots the session state.
func (a *App) status() wajson.Status {
	a.mu.Lock()
	st := wajson.Status{
		State:  a.state,
		Opened: a.store != nil,
		Proxy:  a.proxyURL != "",
	}
	cli := a.cli
	if a.login != nil {
		st.Pairing = a.login.mode
	}
	st.Passive = a.passive
	if a.tempBan != nil {
		ban := *a.tempBan
		st.TempBan = &ban
	}
	if a.lastError != nil {
		failure := *a.lastError
		st.LastError = &failure
	}
	a.mu.Unlock()
	if cli != nil {
		st.Account = accountOf(cli.Store)
		st.LoggedIn = st.Account != nil
		st.Connected = cli.IsConnected() && cli.IsLoggedIn()
	}
	return st
}

// Status is the public snapshot (also used by recv / send if needed).
func (a *App) Status() wajson.Status { return a.status() }

// getStatus {} -> Status
func (a *App) handleGetStatus(ctx context.Context, params json.RawMessage) (any, error) {
	return a.status(), nil
}
