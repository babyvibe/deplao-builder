package wajson

// Receive-side event payloads (docs/bridges/whatsapp-rpc.md sections 7.2 -
// 7.5) and the replies of the receive / sync RPCs (section 6.2).

// EventInfo is the content of a WhatsApp event (calendar) message.
type EventInfo struct {
	Name        string    `json:"name"`
	Description string    `json:"description,omitempty"`
	StartTime   int64     `json:"startTime,omitempty"` // unix ms
	EndTime     int64     `json:"endTime,omitempty"`   // unix ms
	Location    *Location `json:"location,omitempty"`
	JoinLink    string    `json:"joinLink,omitempty"`
	Canceled    bool      `json:"canceled,omitempty"`
}

// MessageEdit is the messageEdit event.
type MessageEdit struct {
	Chat        string  `json:"chat"`
	ID          string  `json:"id"` // original message id
	Sender      string  `json:"sender"`
	SenderLID   string  `json:"senderLid,omitempty"`
	SenderPhone string  `json:"senderPhone,omitempty"`
	FromMe      bool    `json:"fromMe"`
	Timestamp   int64   `json:"timestamp"`
	EditedAt    int64   `json:"editedAt"`
	Message     Message `json:"message"` // new content, same id
	History     bool    `json:"history,omitempty"`
}

// MessageRevoke is the messageRevoke event.
type MessageRevoke struct {
	Chat      string `json:"chat"`
	ID        string `json:"id"`
	Sender    string `json:"sender,omitempty"` // sender of the revoked message
	RevokedBy Person `json:"revokedBy"`
	FromMe    bool   `json:"fromMe"` // the revoked message was ours
	Timestamp int64  `json:"timestamp"`
}

// Reaction is the reaction event.
type Reaction struct {
	Chat      string     `json:"chat"`
	Target    MessageRef `json:"target"`
	Sender    Person     `json:"sender"`
	FromMe    bool       `json:"fromMe"`
	Emoji     string     `json:"emoji"` // "" = removed
	Timestamp int64      `json:"timestamp"`
	History   bool       `json:"history,omitempty"`
}

// PollVote is the pollVote event. Options holds the option names when the
// poll is known to the bridge; OptionHashes (hex SHA-256 of each option
// name) is always set so Node can match against the stored poll.
type PollVote struct {
	Chat         string     `json:"chat"`
	Poll         MessageRef `json:"poll"`
	Voter        Person     `json:"voter"`
	FromMe       bool       `json:"fromMe"`
	Options      []string   `json:"options"`
	OptionHashes []string   `json:"optionHashes"`
	Timestamp    int64      `json:"timestamp"`
	History      bool       `json:"history,omitempty"`
}

// Undecryptable is the undecryptable event (placeholder of a message the
// bridge could not decrypt; the real one may follow with the same id).
type Undecryptable struct {
	Chat            string `json:"chat"`
	ID              string `json:"id"`
	Sender          Person `json:"sender"`
	IsGroup         bool   `json:"isGroup,omitempty"`
	FromMe          bool   `json:"fromMe,omitempty"`
	Timestamp       int64  `json:"timestamp"`
	IsUnavailable   bool   `json:"isUnavailable"`
	UnavailableType string `json:"unavailableType,omitempty"` // "" | view_once
	DecryptFailMode string `json:"decryptFailMode,omitempty"` // "" (show) | hide
}

// IdentityChange is the identityChange event ("security code changed").
type IdentityChange struct {
	Person
	Implicit  bool  `json:"implicit"`
	Timestamp int64 `json:"timestamp"`
}

// HistoryConversation is one chat of a historyBatch.
type HistoryConversation struct {
	Chat          string    `json:"chat"`
	ChatType      string    `json:"chatType"`
	ChatLID       string    `json:"chatLid,omitempty"`
	ChatPhone     string    `json:"chatPhone,omitempty"`
	Name          string    `json:"name,omitempty"`
	UnreadCount   uint32    `json:"unreadCount,omitempty"`
	MarkedUnread  bool      `json:"markedUnread,omitempty"`
	Archived      bool      `json:"archived,omitempty"`
	Pinned        bool      `json:"pinned,omitempty"`
	MutedUntil    int64     `json:"mutedUntil,omitempty"` // unix ms, -1 forever
	EphemeralSec  uint32    `json:"ephemeralSec,omitempty"`
	LastMessageAt int64     `json:"lastMessageAt,omitempty"`
	ReadOnly      bool      `json:"readOnly,omitempty"`
	Messages      []Message `json:"messages"`
}

// PushNameEntry is one push name of a history batch.
type PushNameEntry struct {
	JID      string `json:"jid"`
	PushName string `json:"pushName"`
}

// HistoryBatch is the historyBatch event (one per chunk, large chunks split
// into parts: Part counts from 0, Parts is the total).
type HistoryBatch struct {
	SyncType      string                `json:"syncType"`
	ChunkOrder    uint32                `json:"chunkOrder"`
	Progress      uint32                `json:"progress,omitempty"`
	RequestID     string                `json:"requestId,omitempty"` // ON_DEMAND: id returned by loadMoreHistory
	Part          int                   `json:"part"`
	Parts         int                   `json:"parts"`
	Conversations []HistoryConversation `json:"conversations"`
	PushNames     []PushNameEntry       `json:"pushNames,omitempty"`
}

// HistoryProgress is the historyProgress event.
type HistoryProgress struct {
	SyncType   string `json:"syncType"`
	Progress   uint32 `json:"progress"`
	ChunkOrder uint32 `json:"chunkOrder"`
	RequestID  string `json:"requestId,omitempty"`
}

// PushName is the pushName event.
type PushName struct {
	Person
	PushName    string `json:"pushName"`
	OldPushName string `json:"oldPushName,omitempty"`
}

// Picture is the picture event (profile or group photo changed).
type Picture struct {
	JID       string  `json:"jid"`
	Author    *Person `json:"author,omitempty"`
	Removed   bool    `json:"removed"`
	PictureID string  `json:"pictureId,omitempty"`
	Timestamp int64   `json:"timestamp"`
}

// About is the about event.
type About struct {
	Person
	About     string `json:"about"`
	Timestamp int64  `json:"timestamp"`
}

// LIDMapping is the lidMapping event and one entry of lidMappings.
type LIDMapping struct {
	LID      string `json:"lid"`
	PhoneJID string `json:"phoneJid"`
	Phone    string `json:"phone"`
}

// BlocklistChange is one change of the blocklist event.
type BlocklistChange struct {
	Person
	Action string `json:"action"` // block | unblock
}

// Blocklist is the blocklist event.
type Blocklist struct {
	Action  string            `json:"action"` // set | modify
	Changes []BlocklistChange `json:"changes"`
}

// Privacy holds the privacy settings (values as WhatsApp names them).
type Privacy struct {
	GroupAdd     string `json:"groupAdd"`
	LastSeen     string `json:"lastSeen"`
	Status       string `json:"status"`
	Profile      string `json:"profile"`
	ReadReceipts string `json:"readReceipts"`
	Online       string `json:"online"`
	CallAdd      string `json:"callAdd"`
	Messages     string `json:"messages"`
	Defense      string `json:"defense"`
	Stickers     string `json:"stickers"`
}

// PrivacyEvent is the privacy event.
type PrivacyEvent struct {
	Settings Privacy  `json:"settings"`
	Changed  []string `json:"changed"`
}

// GroupLink is a community link / unlink of a groupInfo event.
type GroupLink struct {
	JID               string `json:"jid"`
	Type              string `json:"type"` // parent_group | sub_group | sibling_group
	Name              string `json:"name,omitempty"`
	IsDefaultSubGroup bool   `json:"isDefaultSubGroup,omitempty"`
	UnlinkReason      string `json:"unlinkReason,omitempty"`
}

// GroupInfoEvent is the groupInfo event (a change of a group).
type GroupInfoEvent struct {
	JID           string        `json:"jid"`
	Sender        *Person       `json:"sender,omitempty"`
	Timestamp     int64         `json:"timestamp"`
	Name          *string       `json:"name,omitempty"`
	Topic         *string       `json:"topic,omitempty"`
	Locked        *bool         `json:"locked,omitempty"`
	Announce      *bool         `json:"announce,omitempty"`
	EphemeralSec  *uint32       `json:"ephemeralSec,omitempty"` // 0 = off
	JoinApproval  *bool         `json:"joinApproval,omitempty"`
	Join          []Participant `json:"join,omitempty"`
	JoinReason    string        `json:"joinReason,omitempty"`
	Leave         []Participant `json:"leave,omitempty"`
	Promote       []Participant `json:"promote,omitempty"`
	Demote        []Participant `json:"demote,omitempty"`
	Link          *GroupLink    `json:"link,omitempty"`
	Unlink        *GroupLink    `json:"unlink,omitempty"`
	Deleted       bool          `json:"deleted,omitempty"`
	NewInviteLink string        `json:"newInviteLink,omitempty"`
	Suspended     *bool         `json:"suspended,omitempty"`
}

// JoinedGroup is the joinedGroup event.
type JoinedGroup struct {
	Group  Group   `json:"group"`
	Reason string  `json:"reason,omitempty"` // invite...
	Type   string  `json:"type,omitempty"`   // new = created by us
	Sender *Person `json:"sender,omitempty"`
}

// Newsletter is a channel.
type Newsletter struct {
	JID         string `json:"jid"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Subscribers int    `json:"subscribers,omitempty"`
	PictureID   string `json:"pictureId,omitempty"`
	Role        string `json:"role,omitempty"` // owner | admin | subscriber | guest
	Muted       bool   `json:"muted,omitempty"`
	Verified    bool   `json:"verified,omitempty"`
	State       string `json:"state,omitempty"`
	InviteCode  string `json:"inviteCode,omitempty"`
	CreatedAt   int64  `json:"createdAt,omitempty"`
}

// NewsletterLiveMessage is one message counter update of newsletterLive.
type NewsletterLiveMessage struct {
	ServerID  int64          `json:"serverId"`
	Views     int            `json:"views,omitempty"`
	Reactions map[string]int `json:"reactions,omitempty"`
}

// NewsletterLive is the newsletterLive event.
type NewsletterLive struct {
	JID       string                  `json:"jid"`
	Timestamp int64                   `json:"timestamp,omitempty"`
	Messages  []NewsletterLiveMessage `json:"messages"`
}

// NewsletterJoin is the newsletterJoin event.
type NewsletterJoin struct {
	Newsletter Newsletter `json:"newsletter"`
}

// NewsletterLeave is the newsletterLeave event.
type NewsletterLeave struct {
	JID  string `json:"jid"`
	Role string `json:"role,omitempty"`
}

// NewsletterMute is the newsletterMute event.
type NewsletterMute struct {
	JID   string `json:"jid"`
	Muted bool   `json:"muted"`
}

// Call kinds (Call.Kind).
const (
	CallOffer       = "offer"
	CallOfferNotice = "offerNotice"
	CallAccept      = "accept"
	CallReject      = "reject"
	CallTerminate   = "terminate"
)

// Call is the call event (notification only, Deplao never answers).
type Call struct {
	Kind      string `json:"kind"`
	CallID    string `json:"callId"`
	From      Person `json:"from"`
	Chat      string `json:"chat"`
	IsGroup   bool   `json:"isGroup,omitempty"`
	Media     string `json:"media,omitempty"` // audio | video
	Reason    string `json:"reason,omitempty"`
	Timestamp int64  `json:"timestamp"`
}

// Chat is one entry of getChats.
type Chat struct {
	JID           string `json:"jid"`
	Type          string `json:"type"`
	LID           string `json:"lid,omitempty"`
	Phone         string `json:"phone,omitempty"`
	Name          string `json:"name,omitempty"`
	Pinned        bool   `json:"pinned,omitempty"`
	Archived      bool   `json:"archived,omitempty"`
	MutedUntil    int64  `json:"mutedUntil,omitempty"`
	UnreadCount   int    `json:"unreadCount,omitempty"`
	MarkedUnread  bool   `json:"markedUnread,omitempty"`
	EphemeralSec  uint32 `json:"ephemeralSec,omitempty"`
	LastMessageAt int64  `json:"lastMessageAt,omitempty"`
	IsParent      bool   `json:"isParent,omitempty"`
	ParentJID     string `json:"parentJid,omitempty"`
}

// UserInfo is one entry of getUserInfo.
type UserInfo struct {
	JID          string `json:"jid"`
	LID          string `json:"lid,omitempty"`
	Phone        string `json:"phone,omitempty"`
	Status       string `json:"status,omitempty"`
	PictureID    string `json:"pictureId,omitempty"`
	VerifiedName string `json:"verifiedName,omitempty"`
	IsBusiness   bool   `json:"isBusiness,omitempty"`
	Devices      int    `json:"devices,omitempty"`
}

// OnWhatsApp is one result of isOnWhatsApp.
type OnWhatsApp struct {
	Query        string `json:"query"`
	Phone        string `json:"phone,omitempty"`
	JID          string `json:"jid,omitempty"`
	LID          string `json:"lid,omitempty"`
	IsIn         bool   `json:"isIn"`
	VerifiedName string `json:"verifiedName,omitempty"`
}

// ProfilePicture is the getProfilePicture reply.
type ProfilePicture struct {
	ID         string `json:"id,omitempty"`
	URL        string `json:"url,omitempty"`
	DirectPath string `json:"directPath,omitempty"`
	Type       string `json:"type,omitempty"`
	Unchanged  bool   `json:"unchanged,omitempty"`
}
