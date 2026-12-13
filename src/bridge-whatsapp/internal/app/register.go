package app

import (
	"encoding/json"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
)

// Ordering keys (docs/bridges/whatsapp-rpc.md, "Ordering").
const (
	KeyLogin    = "login"    // open, login*, connect, disconnect, logout, setProxy
	KeyAppState = "appstate" // every app state patch (setPushName, archiveChat...)
)

// Fixed returns an ordering key function with a constant key.
func Fixed(key string) func(json.RawMessage) string {
	return func(json.RawMessage) string { return key }
}

// ChatKey orders requests by their "chat" param (sends, edits, reactions).
var ChatKey = rpc.KeyField("chat")

// Limits reported by hello (final numbers of the WhatsApp contract).
var Limits = map[string]any{
	"maxTextLength":          65536,
	"maxCaptionLength":       65536,
	"maxUploadBytes":         int64(2) << 30, // documents; other kinds are checked by the server
	"editWindowSec":          900,
	"revokeWindowSec":        172800,
	"maxPollOptions":         12,
	"maxReactionsPerUser":    1,
	"maxPushNameLength":      MaxPushNameRunes,
	"maxGroupSize":           1024,
	"maxPinnedChats":         3,
	"disappearingTimersSec":  []int{0, 86400, 604800, 7776000},
	"pinDurationsSec":        []int{86400, 604800, 2592000},
	"historyRequestMaxCount": 50,
	"qrTimeoutFirstMs":       60000,
	"qrTimeoutNextMs":        20000,
	"pairingWindowSec":       160,
}

// Capabilities reported by hello. They describe the whole bridge contract;
// "methods" in hello lists what this build actually registered.
var Capabilities = []string{
	"qr-login", "pair-code", "passkey", "proxy", "push-name", "passive",
	"text", "mentions", "link-preview", "media", "voice", "sticker", "location",
	"contact", "poll", "poll-vote", "reaction", "edit", "revoke", "forward",
	"pin-message", "disappearing", "view-once", "typing", "presence", "receipts",
	"history-sync", "history-on-demand", "app-state", "lid", "groups",
	"community", "newsletter", "status-read", "blocklist", "privacy",
	"calls-notify", "media-retry",
}

// Info returns the hello info for this bridge.
func Info(version string) rpc.Info {
	return rpc.Info{
		Bridge:       "whatsapp",
		Version:      version,
		Capabilities: Capabilities,
		Limits:       Limits,
	}
}

// Register adds the session methods (W1a group).
func (a *App) Register(srv *rpc.Server) {
	login := rpc.Ordered(Fixed(KeyLogin))
	srv.Register("open", a.handleOpen, login, rpc.Timeout(60*time.Second))
	srv.Register("loginQR", a.handleLoginQR, login, rpc.Timeout(30*time.Second))
	srv.Register("loginPhone", a.handleLoginPhone, login, rpc.Timeout(60*time.Second))
	srv.Register("loginPasskey", a.handleLoginPasskey, login, rpc.Timeout(30*time.Second))
	// Not ordered: it must interrupt a loginPhone waiting for the socket.
	srv.Register("loginCancel", a.handleLoginCancel, rpc.Timeout(10*time.Second))
	srv.Register("connect", a.handleConnect, login, rpc.Timeout(70*time.Second))
	srv.Register("disconnect", a.handleDisconnect, login, rpc.Timeout(10*time.Second))
	srv.Register("logout", a.handleLogout, login, rpc.Timeout(45*time.Second))
	srv.Register("setProxy", a.handleSetProxy, login, rpc.Timeout(10*time.Second))
	srv.Register("setPassive", a.handleSetPassive, rpc.Timeout(30*time.Second))
	srv.Register("getStatus", a.handleGetStatus)
	srv.Register("getProfile", a.handleGetProfile)
	srv.Register("setPushName", a.handleSetPushName, rpc.Ordered(Fixed(KeyAppState)), rpc.Timeout(30*time.Second))
}
