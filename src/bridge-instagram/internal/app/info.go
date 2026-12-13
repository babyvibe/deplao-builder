package app

import "github.com/babyvibe/deplao-builder/bridge-core/rpc"

// ServerInfo is the hello payload of the bridge.
func ServerInfo(version string) rpc.Info {
	return rpc.Info{Bridge: "instagram", Version: version, Capabilities: Capabilities, Limits: Limits()}
}

// Capabilities advertised in hello (docs/instagram/instagram-channel-spec.md
// 4.2, final). Features Instagram does not have are left out: no E2EE, polls,
// locations, archive, starred messages, calls, delete-for-me.
var Capabilities = []string{
	"password-login",
	"two-factor",
	"web-challenge",
	"text",
	"mentions",
	"reply",
	"media",
	"voice",
	"view-once",
	"share",
	"edit",
	"unsend",
	"reaction",
	"pin-message",
	"typing",
	"mark-read",
	"read-receipts",
	"message-request",
	"delete-chat",
	"pin-thread",
	"mute",
	"block",
	"group",
	"group-admins",
	"search-users",
	"backfill",
	"disappearing",
	"proxy",
}

// Instagram limits from igconnector/capabilities.go.
const (
	MaxTextLength   = 1000
	MaxFileSize     = 25 * 1000 * 1000
	EditMaxCount    = 5
	EditWindowSec   = 15 * 60
	GroupMinMembers = 2
	GroupMaxMembers = 250
)

// Limits advertised in hello (merged with maxLineBytes by bridge-core).
func Limits() map[string]any {
	return map[string]any{
		"maxTextLength":    MaxTextLength,
		"maxFileSize":      MaxFileSize,
		"editMaxCount":     EditMaxCount,
		"editWindowSec":    EditWindowSec,
		"groupMinMembers":  GroupMinMembers,
		"groupMaxMembers":  GroupMaxMembers,
		"reactionsPerUser": 1,
		"mediaCaption":     false,
		"imageMimes":       []string{"image/jpeg", "image/png", "image/gif", "image/webp"},
		"videoMimes":       []string{"video/mp4", "video/quicktime", "video/webm", "video/ogg"},
		"audioMimes":       []string{"audio/mpeg", "audio/mp4", "audio/wav"},
		"voiceMimes":       []string{"audio/mp4"},
		"stickerMimes":     []string{"image/png", "image/webp"},
	}
}
