package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
)

// SessionKey orders the session methods among themselves.
const SessionKey = "session"

func sessionKey(json.RawMessage) string { return SessionKey }

// Register adds the session methods: loadState, connect, disconnect,
// reconnect, logout, getStatus, getSession, setProxy.
func Register(srv *rpc.Server, a *App) {
	ordered := rpc.Ordered(sessionKey)
	quick := rpc.Timeout(30 * time.Second)

	srv.Register("loadState", func(ctx context.Context, params json.RawMessage) (any, error) {
		var p struct {
			State   json.RawMessage `json:"state"`
			SeqID   int64           `json:"seqId"`
			SeqIDTS int64           `json:"seqIdTs"`
		}
		if err := rpc.Decode(params, &p); err != nil {
			return nil, err
		}
		account, err := a.LoadState(p.State, p.SeqID, p.SeqIDTS)
		if err != nil {
			return nil, err
		}
		return map[string]any{"account": account}, nil
	}, ordered, quick)

	srv.Register("connect", func(ctx context.Context, params json.RawMessage) (any, error) {
		return a.Connect()
	}, ordered, quick)

	srv.Register("disconnect", func(ctx context.Context, params json.RawMessage) (any, error) {
		a.Disconnect()
		return struct{}{}, nil
	}, ordered, quick)

	srv.Register("reconnect", func(ctx context.Context, params json.RawMessage) (any, error) {
		var p struct {
			Full bool `json:"full"`
		}
		if err := rpc.Decode(params, &p); err != nil {
			return nil, err
		}
		if err := a.Reconnect(p.Full); err != nil {
			return nil, err
		}
		return struct{}{}, nil
	}, ordered, quick)

	srv.Register("logout", func(ctx context.Context, params json.RawMessage) (any, error) {
		a.Logout()
		return struct{}{}, nil
	}, ordered, quick)

	srv.Register("getStatus", func(ctx context.Context, params json.RawMessage) (any, error) {
		return a.Status(), nil
	}, quick)

	srv.Register("getSession", func(ctx context.Context, params json.RawMessage) (any, error) {
		return a.Session()
	}, ordered, quick)

	srv.Register("setProxy", func(ctx context.Context, params json.RawMessage) (any, error) {
		var p struct {
			ProxyURL string `json:"proxyUrl"`
		}
		if err := rpc.Decode(params, &p); err != nil {
			return nil, err
		}
		reconnecting, err := a.SetProxy(p.ProxyURL)
		if err != nil {
			return nil, err
		}
		return map[string]bool{"reconnecting": reconnecting}, nil
	}, ordered, quick)
}
