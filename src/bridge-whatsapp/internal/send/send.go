// Package send serves outgoing and management RPCs (W1c): sends, edits,
// reactions, downloads, chat state, groups, communities, newsletters,
// blocklist, privacy and calls. Contract: docs/bridges/whatsapp-rpc.md.
//
// Use a.RequireConnected() for the client, a.CheckSendAllowed() before
// sending to other people, app.MapError for library errors, app.ChatKey /
// app.Fixed(app.KeyAppState) as ordering keys. The mediaRetry event is
// emitted from here through a.AddEventHook (it needs the media key kept by
// requestMediaRetry).
//
// File layout: build.go holds the pure waE2E builders (unit tested),
// messages.go the send handlers, media.go uploads / downloads / media retry,
// chatstate.go the app state patches, groups.go groups, communities and
// newsletters, privacy.go presence, blocklist, privacy and calls, convert.go
// the library -> JSON conversions.
package send

import (
	"context"
	"encoding/json"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/whatsmeow"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/app"
)

// Handler timeouts (contract section 3).
const (
	sendTimeout     = 90 * time.Second
	transferTimeout = 30 * time.Minute
	networkTimeout  = 30 * time.Second
)

// Service holds the state shared by the handlers (pending media retries).
type Service struct {
	a       *app.App
	retries *retryStore
}

// Register adds the send / manage RPCs and the media retry event hook.
func Register(srv *rpc.Server, a *app.App) {
	s := &Service{a: a, retries: newRetryStore()}
	a.AddEventHook(s.handleEvent)

	byChat := rpc.Ordered(MessageChatKey)
	appState := rpc.Ordered(app.Fixed(app.KeyAppState))
	byJID := rpc.Ordered(rpc.KeyField("jid"))
	sendT := rpc.Timeout(sendTimeout)
	transferT := rpc.Timeout(transferTimeout)
	netT := rpc.Timeout(networkTimeout)

	// 6.3 Send.
	srv.Register("sendText", s.handleSendText, byChat, sendT)
	srv.Register("sendMedia", s.handleSendMedia, byChat, transferT)
	srv.Register("sendVoice", s.handleSendVoice, byChat, transferT)
	srv.Register("sendSticker", s.handleSendSticker, byChat, transferT)
	srv.Register("sendLocation", s.handleSendLocation, byChat, sendT)
	srv.Register("sendContact", s.handleSendContact, byChat, sendT)
	srv.Register("sendPoll", s.handleSendPoll, byChat, sendT)
	srv.Register("votePoll", s.handleVotePoll, byChat, sendT)
	srv.Register("react", s.handleReact, byChat, sendT)
	srv.Register("editMessage", s.handleEditMessage, byChat, sendT)
	srv.Register("revokeMessage", s.handleRevokeMessage, byChat, sendT)
	srv.Register("forwardMessage", s.handleForwardMessage, byChat, sendT)
	srv.Register("pinMessage", s.handlePinMessage, byChat, sendT)
	srv.Register("setDisappearing", s.handleSetDisappearing, byChat, sendT)
	srv.Register("sendTyping", s.handleSendTyping, rpc.Timeout(10*time.Second))
	srv.Register("setPresence", s.handleSetPresence, netT)
	srv.Register("subscribePresence", s.handleSubscribePresence, netT)

	// 6.4 Download.
	srv.Register("downloadMedia", s.handleDownloadMedia, transferT)
	srv.Register("downloadAvatar", s.handleDownloadAvatar, transferT)
	srv.Register("fetchStickerPack", s.handleFetchStickerPack, netT)
	srv.Register("requestMediaRetry", s.handleRequestMediaRetry, netT)

	// 6.5 Chat state.
	srv.Register("archiveChat", s.handleArchiveChat, appState, netT)
	srv.Register("pinChat", s.handlePinChat, appState, netT)
	srv.Register("muteChat", s.handleMuteChat, appState, netT)
	srv.Register("markChatUnread", s.handleMarkChatUnread, appState, netT)
	srv.Register("starMessage", s.handleStarMessage, appState, netT)
	srv.Register("deleteChat", s.handleDeleteChat, appState, netT)
	srv.Register("labelChat", s.handleLabelChat, appState, netT)

	// 6.6 Groups, communities, newsletters.
	srv.Register("getJoinedGroups", s.handleGetJoinedGroups, netT)
	srv.Register("createGroup", s.handleCreateGroup, netT)
	srv.Register("getGroupInfo", s.handleGetGroupInfo, netT)
	srv.Register("updateGroup", s.handleUpdateGroup, byJID, rpc.Timeout(2*time.Minute))
	srv.Register("updateGroupMembers", s.handleUpdateGroupMembers, byJID, netT)
	srv.Register("groupInviteLink", s.handleGroupInviteLink, netT)
	srv.Register("joinGroup", s.handleJoinGroup, netT)
	srv.Register("leaveGroup", s.handleLeaveGroup, netT)
	srv.Register("groupRequests", s.handleGroupRequests, byJID, netT)
	srv.Register("getCommunityGroups", s.handleGetCommunityGroups, netT)
	srv.Register("newsletterList", s.handleNewsletterList, netT)
	srv.Register("newsletterInfo", s.handleNewsletterInfo, netT)
	srv.Register("newsletterFollow", s.handleNewsletterFollow, netT)
	srv.Register("newsletterMessages", s.handleNewsletterMessages, netT)
	srv.Register("newsletterMarkViewed", s.handleNewsletterMarkViewed, netT)

	// 6.7 Blocklist, privacy, calls.
	srv.Register("getBlocklist", s.handleGetBlocklist, netT)
	srv.Register("blockUser", s.handleBlockUser, netT)
	srv.Register("getPrivacy", s.handleGetPrivacy, netT)
	srv.Register("setPrivacy", s.handleSetPrivacy, netT)
	srv.Register("rejectCall", s.handleRejectCall, netT)
}

// MessageChatKey orders send-group requests by their chat: the "chat" param,
// else the chat of "target", "poll" or "message" (react, edit, revoke, vote,
// forward carry the chat inside the referenced message). Empty = unordered.
func MessageChatKey(params json.RawMessage) string {
	var p struct {
		Chat   string `json:"chat"`
		Target *struct {
			Chat string `json:"chat"`
		} `json:"target"`
		Poll *struct {
			Chat string `json:"chat"`
		} `json:"poll"`
	}
	if json.Unmarshal(params, &p) != nil {
		return ""
	}
	switch {
	case p.Chat != "":
		return p.Chat
	case p.Target != nil && p.Target.Chat != "":
		return p.Target.Chat
	case p.Poll != nil && p.Poll.Chat != "":
		return p.Poll.Chat
	}
	return ""
}

// connected returns the connected client (NOT_LOGGED_IN / NOT_CONNECTED).
func (s *Service) connected() (*whatsmeow.Client, error) {
	return s.a.RequireConnected()
}

// sendClient returns the connected client after the temporary ban check.
func (s *Service) sendClient() (*whatsmeow.Client, error) {
	cli, err := s.a.RequireConnected()
	if err != nil {
		return nil, err
	}
	if err := s.a.CheckSendAllowed(); err != nil {
		return nil, err
	}
	return cli, nil
}

func decode(params json.RawMessage, v any) error { return rpc.Decode(params, v) }

func badRequest(format string, args ...any) error {
	return rpc.Errorf(rpc.CodeBadRequest, format, args...)
}

func unsupported(format string, args ...any) error {
	return rpc.Errorf(rpc.CodeUnsupported, format, args...)
}

// empty is the {} result.
var empty = map[string]any{}

// ctxErr maps a library error, keeping handler timeouts as TIMEOUT.
func ctxErr(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if ctx.Err() == context.DeadlineExceeded {
		return rpc.Errorf(rpc.CodeTimeout, "request timed out")
	}
	return app.MapError(err)
}
