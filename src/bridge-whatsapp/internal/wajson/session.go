package wajson

// Session states (Status.State).
const (
	StateClosed         = "closed"         // open not called yet
	StateLoggedOut      = "loggedOut"      // store open, no linked device
	StatePairing        = "pairing"        // loginQR / loginPhone running
	StateConnecting     = "connecting"     // connect called or reconnecting
	StateConnected      = "connected"      // socket up and authenticated
	StateDisconnected   = "disconnected"   // logged in, socket down
	StateStreamReplaced = "streamReplaced" // another client took the session; no auto reconnect
	StateTempBanned     = "tempBanned"     // TemporaryBan until Status.TempBan.ExpiresAt
	StateClientOutdated = "clientOutdated" // the bridge must be updated
)

// Account is the logged-in account (open, getProfile, pairSuccess, connected).
type Account struct {
	JID          string `json:"jid"`
	LID          string `json:"lid,omitempty"`
	Phone        string `json:"phone"`
	PushName     string `json:"pushName,omitempty"`
	BusinessName string `json:"businessName,omitempty"`
	Platform     string `json:"platform,omitempty"`
}

// QR is the qr event.
type QR struct {
	Code      string `json:"code"`
	TimeoutMs int64  `json:"timeoutMs"`
}

// PairError is the pairError event.
type PairError struct {
	// Reason: timeout | pair-failed | passkey | client-outdated |
	// scanned-without-multidevice | unexpected-state.
	Reason       string `json:"reason"`
	Message      string `json:"message,omitempty"`
	Fatal        bool   `json:"fatal"` // false: the same QR / code still works
	Continuation bool   `json:"continuation,omitempty"`
}

// PasskeyConfirmation is the passkeyConfirmation event.
type PasskeyConfirmation struct {
	Code          string `json:"code"`
	SkipHandoffUX bool   `json:"skipHandoffUx"`
}

// LoggedOut is the loggedOut event.
type LoggedOut struct {
	Reason    string `json:"reason"`
	Code      int    `json:"code"`
	OnConnect bool   `json:"onConnect"`
	ErrorCode string `json:"errorCode"`
}

// TempBan is the temporaryBan event and Status.TempBan.
type TempBan struct {
	Code      int    `json:"code"`
	Reason    string `json:"reason"`
	ExpireMs  int64  `json:"expireMs"`  // duration from the event
	ExpiresAt int64  `json:"expiresAt"` // unix ms (0 = unknown)
	ErrorCode string `json:"errorCode"`
}

// ConnectFailure is the connectFailure event.
type ConnectFailure struct {
	Code      int    `json:"code"`
	Reason    string `json:"reason"`
	Message   string `json:"message,omitempty"`
	ErrorCode string `json:"errorCode"`
}

// Disconnected is the disconnected event.
type Disconnected struct {
	Reason        string `json:"reason"` // server | manual | network
	WillReconnect bool   `json:"willReconnect"`
}

// KeepAlive is the keepAlive event.
type KeepAlive struct {
	OK          bool  `json:"ok"`
	ErrorCount  int   `json:"errorCount,omitempty"`
	LastSuccess int64 `json:"lastSuccess,omitempty"`
}

// OfflineSyncPreview is the offlineSyncPreview event.
type OfflineSyncPreview struct {
	Total          int `json:"total"`
	Messages       int `json:"messages"`
	Notifications  int `json:"notifications"`
	Receipts       int `json:"receipts"`
	AppDataChanges int `json:"appDataChanges"`
}

// ReachoutTimelock is the reachoutTimelock event.
type ReachoutTimelock struct {
	Active          bool   `json:"active"`
	EnforcementType string `json:"enforcementType,omitempty"`
	EndsAt          int64  `json:"endsAt,omitempty"`
}

// Status is the getStatus reply (and open's reply).
type Status struct {
	State     string          `json:"state"`
	Opened    bool            `json:"opened"`
	LoggedIn  bool            `json:"loggedIn"`  // a linked device is stored
	Connected bool            `json:"connected"` // socket up and authenticated
	Pairing   string          `json:"pairing,omitempty"`
	Account   *Account        `json:"account,omitempty"`
	Proxy     bool            `json:"proxy"`
	Passive   bool            `json:"passive,omitempty"`
	TempBan   *TempBan        `json:"tempBan,omitempty"`
	LastError *ConnectFailure `json:"lastError,omitempty"`
}
