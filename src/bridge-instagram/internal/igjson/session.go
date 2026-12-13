package igjson

import "encoding/json"

// Event types emitted by the bridge (event.type). Session events come from
// internal/app, the rest from internal/recv.
const (
	EventState              = "state"
	EventConnected          = "connected"
	EventDisconnected       = "disconnected"
	EventAuthError          = "authError"
	EventCheckpoint         = "checkpoint"
	EventLoggedOut          = "loggedOut"
	EventSeqID              = "seqId"
	EventReconnectionState  = "reconnectionState"
	EventResnapshotRequired = "resnapshotRequired"
	EventStatus             = "status"

	EventMessage        = "message"
	EventAdminMessage   = "adminMessage"
	EventMessageEdit    = "messageEdit"
	EventMessageDelete  = "messageDelete"
	EventReaction       = "reaction"
	EventReactionDelete = "reactionDelete"
	EventPinMessage     = "pinMessage"
	EventTyping         = "typing"

	EventReadReceipt = "readReceipt"
	EventMarkRead    = "markRead"
	EventMarkUnread  = "markUnread"

	EventThreadDelete = "threadDelete"
	EventThreadPin    = "threadPin"
	EventThreadMute   = "threadMute"
	EventThreadFolder = "threadFolder"
	EventThreadResync = "threadResync"

	EventGroupName   = "groupName"
	EventGroupImage  = "groupImage"
	EventGroupJoin   = "groupJoin"
	EventGroupLeave  = "groupLeave"
	EventAdminChange = "adminChange"

	EventBackfillBatch    = "backfillBatch"
	EventBackfillProgress = "backfillProgress"
)

// Connection status values (getStatus.status, status event).
const (
	StatusLoggedOut    = "logged_out"
	StatusDisconnected = "disconnected"
	StatusConnecting   = "connecting"
	StatusConnected    = "connected"
	StatusReconnecting = "reconnecting"
	StatusAuthError    = "auth_error"
	StatusCheckpoint   = "checkpoint"
)

// StateEvent carries the whole session blob Node must persist (encrypted).
// Reason: login | reconnection_state | native_session | seq_reset | shutdown | proxy.
type StateEvent struct {
	State  json.RawMessage `json:"state"`
	Reason string          `json:"reason"`
}

type ConnectedEvent struct {
	SubscribedSeqID int64 `json:"subscribedSeqId"`
	LatestSeqID     int64 `json:"latestSeqId"`
	// CatchingUp: LatestSeqID > SubscribedSeqID, missed deltas are on the way.
	CatchingUp bool `json:"catchingUp"`
}

type DisconnectedEvent struct {
	Error        string `json:"error"`
	FailureCount int    `json:"failureCount"`
	// WillRetry: the bridge keeps reconnecting by itself.
	WillRetry bool `json:"willRetry"`
}

// AuthErrorEvent: the session is gone; the account needs "Đăng nhập lại".
// Reason: token_invalidated | redirected_to_login | user_id_zero |
// unauthorized | user_id_missing | bad_credentials.
type AuthErrorEvent struct {
	Reason  string `json:"reason"`
	Code    string `json:"code"` // AUTH_EXPIRED
	Message string `json:"message"`
}

// CheckpointEvent: Instagram wants the user to check the account in the app
// or on instagram.com. Reason: challenge_required | checkpoint_required |
// consent_required | account_suspended | account_restricted. Code is
// CHECKPOINT, or TEMP_BANNED for account_suspended. The bridge re-checks
// after RecheckInMs (5 min, doubling).
type CheckpointEvent struct {
	Reason      string `json:"reason"`
	Code        string `json:"code"`
	Message     string `json:"message"`
	URL         string `json:"url,omitempty"`
	RecheckInMs int64  `json:"recheckInMs,omitempty"`
}

// LoggedOutEvent. Reason: logout.
type LoggedOutEvent struct {
	Reason string `json:"reason"`
}

// SeqIDEvent: persist after every event emitted before it is stored.
type SeqIDEvent struct {
	SeqID     int64 `json:"seqId"`
	Timestamp int64 `json:"timestamp"`
}

type ReconnectionStateEvent struct {
	SavedAt int64 `json:"savedAt"`
}

// ResnapshotRequiredEvent: the seq id is no longer valid; the bridge drops
// it, reloads the inbox (mailbox hook) and reconnects.
type ResnapshotRequiredEvent struct{}

type StatusEvent struct {
	Status string `json:"status"`
}

// Status answers getStatus.
type Status struct {
	Status    string `json:"status"`
	LoggedIn  bool   `json:"loggedIn"`
	Connected bool   `json:"connected"`
	IGID      string `json:"igid,omitempty"`
	FBID      string `json:"fbid,omitempty"`
	Username  string `json:"username,omitempty"`
	FullName  string `json:"fullName,omitempty"`
	AvatarURL string `json:"avatarUrl,omitempty"`
	SeqID     int64  `json:"seqId,omitempty"`
	HasProxy  bool   `json:"hasProxy"`
	// LoginActive: a loginStart flow is waiting for loginSubmit.
	LoginActive bool `json:"loginActive"`
}

// Session answers getSession.
type Session struct {
	Account *LoginAccount   `json:"account,omitempty"`
	State   json.RawMessage `json:"state,omitempty"`
}
