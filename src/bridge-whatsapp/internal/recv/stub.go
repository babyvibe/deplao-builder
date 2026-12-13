package recv

import (
	"strconv"
	"strings"

	"go.mau.fi/whatsmeow/proto/waWeb"
	"go.mau.fi/whatsmeow/types"

	"github.com/babyvibe/deplao-builder/bridge-whatsapp/internal/wajson"
)

// meaningfulStubs are the history stubs worth showing in a chat: group
// changes, missed calls, deleted messages, number changes, the disappearing
// timer. Every other stub type (encryption notices, business privacy
// modes, contact info cards, verified-name transitions...) is flagged quiet
// in System.Data: Node stores it but must not use it as the last message or
// count it as unread. Keys are WebMessageInfo.StubType names; whole
// families are matched by prefix in stubIsMeaningful.
var meaningfulStubs = map[string]bool{
	"REVOKE":       true,
	"ADMIN_REVOKE": true,

	"GROUP_CREATE":             true,
	"GROUP_DELETE":             true,
	"GROUP_CHANGE_SUBJECT":     true,
	"GROUP_CHANGE_ICON":        true,
	"GROUP_CHANGE_DESCRIPTION": true,
	"GROUP_CHANGE_INVITE_LINK": true,
	"GROUP_CHANGE_RESTRICT":    true,
	"GROUP_CHANGE_ANNOUNCE":    true,

	"GROUP_PARTICIPANT_ADD":           true,
	"GROUP_PARTICIPANT_REMOVE":        true,
	"GROUP_PARTICIPANT_PROMOTE":       true,
	"GROUP_PARTICIPANT_DEMOTE":        true,
	"GROUP_PARTICIPANT_INVITE":        true,
	"GROUP_PARTICIPANT_LEAVE":         true,
	"GROUP_PARTICIPANT_CHANGE_NUMBER": true,

	// Join requests and joins through a community.
	"GROUP_PARTICIPANT_ADD_REQUEST_JOIN":              true,
	"GROUP_PARTICIPANT_ACCEPT":                        true,
	"GROUP_PARTICIPANT_LINKED_GROUP_JOIN":             true,
	"GROUP_PARTICIPANT_JOINED_GROUP_AND_PARENT_GROUP": true,
	"GROUP_MEMBERSHIP_JOIN_APPROVAL_REQUEST":          true,

	"COMMUNITY_CREATE": true,

	"CHANGE_EPHEMERAL_SETTING": true,
	"DISAPPEARING_MODE":        true,
	"INDIVIDUAL_CHANGE_NUMBER": true,
}

// meaningfulStubPrefixes match whole stub families: every missed call
// variant and every community link / unlink variant.
var meaningfulStubPrefixes = []string{"CALL_MISSED_", "COMMUNITY_LINK_", "COMMUNITY_UNLINK_"}

func stubIsMeaningful(stub string) bool {
	if meaningfulStubs[stub] {
		return true
	}
	for _, p := range meaningfulStubPrefixes {
		if strings.HasPrefix(stub, p) {
			return true
		}
	}
	return false
}

// stubKind maps a stub type name to the System.Kind Node switches on.
func stubKind(stub string) string {
	switch {
	case stub == "REVOKE" || stub == "ADMIN_REVOKE":
		return "revoked"
	case strings.HasPrefix(stub, "CALL_MISSED_"):
		return "call"
	case strings.HasPrefix(stub, "GROUP_") || strings.HasPrefix(stub, "COMMUNITY"):
		return "groupNotice"
	case strings.HasPrefix(stub, "E2E_") || strings.Contains(stub, "ENCRYPT"):
		return "e2eNotice"
	case strings.Contains(stub, "EPHEMERAL") || stub == "DISAPPEARING_MODE":
		return "ephemeralSetting"
	case strings.Contains(stub, "IDENTITY"):
		return "identityChange"
	}
	return "notice"
}

// stubActor returns who the stub is about: the participant of the web
// message, else the participant of its key (groups). It is empty in private
// chats and for notices the phone made up itself.
func stubActor(web *waWeb.WebMessageInfo) types.JID {
	for _, raw := range []string{web.GetParticipant(), web.GetKey().GetParticipant()} {
		if raw == "" {
			continue
		}
		if j, err := types.ParseJID(raw); err == nil && j.User != "" && j.Server != "" {
			return j.ToNonAD()
		}
	}
	return types.EmptyJID
}

// stubMessage turns a history stub (group notice, missed call, deleted
// message...) into a system message.
//
// whatsmeow's ParseWebMessage copies key.fromMe into IsFromMe and then makes
// this account the sender. For a stub that is wrong: the phone sets fromMe
// on notices it generated locally (encryption notice, business privacy mode,
// contact info, some group notices). So a stub is attributed to its actor
// instead and never to this account by default; whether the actor is this
// account is System.Data.actorIsMe. Deleted messages (REVOKE, ADMIN_REVOKE)
// keep the author and fromMe of the message that was deleted. A CIPHERTEXT
// stub is a message the phone could not decrypt: it becomes an unavailable
// placeholder, like an undecryptable live message.
func (c *Converter) stubMessage(base wajson.Message, chat types.JID, web *waWeb.WebMessageInfo) wajson.Message {
	stubType := web.GetMessageStubType()
	stub := stubType.String()
	if stubType == waWeb.WebMessageInfo_CIPHERTEXT {
		base.Type = wajson.TypeUnavailable
		return base
	}
	keyFromMe := web.GetKey().GetFromMe()
	actor := stubActor(web)
	actorIsMe := keyFromMe
	if !actor.IsEmpty() {
		actorIsMe = c.isOwn(actor)
	}

	if stubType != waWeb.WebMessageInfo_REVOKE && stubType != waWeb.WebMessageInfo_ADMIN_REVOKE {
		base.FromMe = false
		sender := base.Sender
		switch {
		case !actor.IsEmpty():
			setSender(&base, c.person(actor, types.EmptyJID))
		case base.ChatType == wajson.ChatUser || base.ChatType == wajson.ChatLID:
			// Nobody else can be meant in a private chat.
			setSender(&base, c.person(chat, types.EmptyJID))
		default:
			setSender(&base, wajson.Person{})
		}
		if base.Sender != sender {
			// The push name that came with the stub belongs to the old sender.
			base.PushName = ""
		}
	}

	data := map[string]any{
		"stubType":  stub,
		"actorIsMe": actorIsMe,
		"keyFromMe": keyFromMe,
	}
	params := web.GetMessageStubParameters()
	if len(params) > 0 {
		data["params"] = params
	}
	if !actor.IsEmpty() {
		data["actor"] = wajson.JID(actor)
	}
	if !stubIsMeaningful(stub) {
		data["quiet"] = true
	}
	kind := stubKind(stub)
	if kind == "call" {
		data["video"] = strings.Contains(stub, "VIDEO")
		data["group"] = strings.Contains(stub, "GROUP")
		data["outcome"] = "missed"
	}
	if stubType == waWeb.WebMessageInfo_CHANGE_EPHEMERAL_SETTING || stubType == waWeb.WebMessageInfo_DISAPPEARING_MODE {
		// params[0] is the timer in seconds (0 = off) when it is a plain number.
		if len(params) > 0 {
			if sec, err := strconv.ParseUint(params[0], 10, 32); err == nil {
				data["expirationSec"] = uint32(sec)
			}
		}
	}
	base.Type = wajson.TypeSystem
	base.System = &wajson.System{Kind: kind, Data: data}
	return base
}

func setSender(msg *wajson.Message, p wajson.Person) {
	msg.Sender, msg.SenderLID, msg.SenderPhone = p.JID, p.LID, p.Phone
}
