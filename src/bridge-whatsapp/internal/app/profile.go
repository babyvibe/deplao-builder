package app

import (
	"context"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/whatsmeow/appstate"
)

// MaxPushNameRunes is WhatsApp's display name limit.
const MaxPushNameRunes = 25

// getProfile {} -> Account
func (a *App) handleGetProfile(ctx context.Context, params json.RawMessage) (any, error) {
	cli, err := a.RequireLoggedIn()
	if err != nil {
		return nil, err
	}
	return accountOf(cli.Store), nil
}

// setPushName {name} -> {pushName}
func (a *App) handleSetPushName(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Name string `json:"name"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	name := strings.TrimSpace(p.Name)
	if name == "" || utf8.RuneCountInString(name) > MaxPushNameRunes {
		return nil, rpc.Errorf(rpc.CodeBadRequest, "name must have 1 to %d characters", MaxPushNameRunes)
	}
	cli, err := a.RequireConnected()
	if err != nil {
		return nil, err
	}
	if err := cli.SendAppState(ctx, appstate.BuildSettingPushName(name)); err != nil {
		return nil, MapError(err)
	}
	cli.Store.PushName = name
	if err := cli.Store.Save(ctx); err != nil {
		a.log.Warnf("save push name: %v", err)
	}
	return map[string]string{"pushName": name}, nil
}
