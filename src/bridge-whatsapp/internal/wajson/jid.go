// Package wajson holds the JSON contract of the WhatsApp bridge: every type
// the bridge writes in replies and events and reads in params. The field
// names and meanings are documented in docs/bridges/whatsapp-rpc.md; change
// both together.
//
// Conventions: ids are strings, times are unix milliseconds, JIDs are written
// without their device part ("<user>@<server>"), byte slices are standard
// base64 (encoding/json default).
package wajson

import (
	"strings"

	"go.mau.fi/whatsmeow/types"
)

// Chat types reported in Message.ChatType and Chat.Type.
const (
	ChatUser       = "user"       // <phone>@s.whatsapp.net
	ChatLID        = "lid"        // <lid>@lid (hidden phone number)
	ChatGroup      = "group"      // <id>@g.us (also communities)
	ChatNewsletter = "newsletter" // <id>@newsletter (channels, read only)
	ChatStatus     = "status"     // status@broadcast
	ChatBroadcast  = "broadcast"  // <id>@broadcast (broadcast lists)
	ChatOther      = "other"      // bots, hosted, interop: ignored by Deplao
)

// JID returns the JID without its device part, or "" for an empty JID.
// Legacy c.us user JIDs are normalised to s.whatsapp.net.
func JID(j types.JID) string {
	if j.IsEmpty() {
		return ""
	}
	j = j.ToNonAD()
	if j.Server == types.LegacyUserServer {
		j.Server = types.DefaultUserServer
	}
	return j.String()
}

// JIDPtr is JID for an optional JID.
func JIDPtr(j *types.JID) string {
	if j == nil {
		return ""
	}
	return JID(*j)
}

// Phone returns the international phone number (digits only) of a phone
// number JID, or "" for LIDs, groups and other servers.
func Phone(j types.JID) string {
	if j.Server != types.DefaultUserServer && j.Server != types.LegacyUserServer {
		return ""
	}
	return digitsOnly(j.User)
}

// ChatType classifies a chat JID.
func ChatType(j types.JID) string {
	switch j.Server {
	case types.DefaultUserServer, types.LegacyUserServer:
		return ChatUser
	case types.HiddenUserServer:
		return ChatLID
	case types.GroupServer:
		return ChatGroup
	case types.NewsletterServer:
		return ChatNewsletter
	case types.BroadcastServer:
		if j.User == types.StatusBroadcastJID.User {
			return ChatStatus
		}
		return ChatBroadcast
	default:
		return ChatOther
	}
}

// ParseJID parses a JID string from Node params. A bare phone number (digits,
// optional leading +) becomes <digits>@s.whatsapp.net. The device part is
// dropped. ok is false for an empty or unparsable value.
func ParseJID(value string) (types.JID, bool) {
	value = strings.TrimSpace(value)
	if value == "" {
		return types.EmptyJID, false
	}
	if !strings.Contains(value, "@") {
		digits := digitsOnly(value)
		if digits == "" || len(digits) != len(strings.TrimPrefix(value, "+")) {
			return types.EmptyJID, false
		}
		return types.NewJID(digits, types.DefaultUserServer), true
	}
	j, err := types.ParseJID(value)
	if err != nil || j.User == "" || j.Server == "" {
		return types.EmptyJID, false
	}
	j = j.ToNonAD()
	if j.Server == types.LegacyUserServer {
		j.Server = types.DefaultUserServer
	}
	return j, true
}

func digitsOnly(value string) string {
	var b strings.Builder
	for _, r := range value {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// NewPerson fills a Person from a primary JID and an optional alternate JID
// (MessageSource.SenderAlt, GroupParticipant.LID / PhoneNumber...). Whichever
// of the two is a LID goes to LID; whichever is a phone JID gives Phone.
func NewPerson(primary, alt types.JID) Person {
	p := Person{JID: JID(primary)}
	for _, j := range []types.JID{primary, alt} {
		switch j.Server {
		case types.HiddenUserServer:
			if p.LID == "" {
				p.LID = JID(j)
			}
		case types.DefaultUserServer, types.LegacyUserServer:
			if p.Phone == "" {
				p.Phone = Phone(j)
			}
		}
	}
	return p
}
