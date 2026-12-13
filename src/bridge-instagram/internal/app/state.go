package app

import (
	"encoding/json"
	"errors"
	"fmt"

	"go.mau.fi/mautrix-meta/pkg/messagix/types"
)

// StateVersion is bumped when State changes incompatibly.
const StateVersion = 1

// State is the whole session Node keeps encrypted (BridgeStateStore,
// safeStorage) and hands back with loadState. It is opaque to Node apart from
// igid. It holds secrets (cookies, native authorization): never log it.
//
// Account id: IGID is the Instagram user id (PolarisViewer.ID, equal to the
// ds_user_id cookie and to the native session user_id). It is the same across
// logins of one account; Deplao stores accounts.zalo_id = "ig_" + IGID. FBID
// (Client.GetOwnFBID) is the internal Meta id used as the sender id of own
// messages.
type State struct {
	Version   int    `json:"v"`
	IGID      string `json:"igid"`
	FBID      string `json:"fbid,omitempty"`
	Username  string `json:"username,omitempty"`
	FullName  string `json:"fullName,omitempty"`
	AvatarURL string `json:"avatarUrl,omitempty"`

	Cookies       map[string]string             `json:"cookies"`
	NativeSession *types.InstagramNativeSession `json:"nativeSession,omitempty"`
	// LoginDevice is the Android installation identity; reused on re-login.
	LoginDevice *types.InstagramLoginDevice `json:"loginDevice,omitempty"`
	// Client is instameow Client.DumpState (configs + timestamp, 24 h life).
	Client json.RawMessage `json:"client,omitempty"`
	SeqID  int64           `json:"seqId,omitempty"`
	// SeqIDTS is the time of the seq id (unix ms).
	SeqIDTS int64 `json:"seqIdTs,omitempty"`
	SavedAt int64 `json:"savedAt"`
}

// ParseState validates a state blob from Node.
func ParseState(raw json.RawMessage) (*State, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, errors.New("state is empty")
	}
	var st State
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, fmt.Errorf("state is not valid JSON: %w", err)
	}
	if st.Version > StateVersion {
		return nil, fmt.Errorf("state version %d is newer than this bridge (%d)", st.Version, StateVersion)
	}
	if st.IGID == "" {
		return nil, errors.New("state has no igid")
	}
	if len(st.Cookies) == 0 {
		return nil, errors.New("state has no session")
	}
	return &st, nil
}

// Marshal encodes the state for Node.
func (st *State) Marshal() (json.RawMessage, error) {
	if st == nil {
		return nil, nil
	}
	copied := *st
	copied.Version = StateVersion
	return json.Marshal(&copied)
}
