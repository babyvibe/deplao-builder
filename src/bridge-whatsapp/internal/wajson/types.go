package wajson

// Person identifies a WhatsApp user. JID is the identity the event used
// (phone JID or LID); LID and Phone are filled when known so Node can key
// private chats by LID and match customers by phone number.
type Person struct {
	JID   string `json:"jid"`
	LID   string `json:"lid,omitempty"`   // <lid>@lid
	Phone string `json:"phone,omitempty"` // international digits only, no +
}

// MessageRef points at one message (targets of reactions, edits, pins...).
type MessageRef struct {
	Chat      string `json:"chat"`
	ID        string `json:"id"`
	Sender    string `json:"sender,omitempty"` // required in groups for messages of others
	FromMe    bool   `json:"fromMe,omitempty"`
	Timestamp int64  `json:"timestamp,omitempty"` // unix ms; app state patches need it
}

// MediaRef is everything needed to download (or re-send without upload) one
// encrypted media blob later, even after a restart.
type MediaRef struct {
	// MediaType: image, video, audio, document, sticker, history, appstate,
	// link-thumbnail, sticker-pack, newsletter (plain, not encrypted).
	MediaType     string `json:"mediaType"`
	DirectPath    string `json:"directPath"`
	URL           string `json:"url,omitempty"`
	MediaKey      []byte `json:"mediaKey,omitempty"`
	FileSHA256    []byte `json:"fileSha256,omitempty"`
	FileEncSHA256 []byte `json:"fileEncSha256,omitempty"`
	FileLength    uint64 `json:"fileLength,omitempty"`
	Mimetype      string `json:"mimetype,omitempty"`
}

// Attachment kinds.
const (
	KindImage    = "image"
	KindVideo    = "video"
	KindGIF      = "gif"
	KindAudio    = "audio"
	KindVoice    = "voice"
	KindDocument = "document"
	KindSticker  = "sticker"
)

// Attachment is one media item of a message.
type Attachment struct {
	Kind        string   `json:"kind"`
	Mimetype    string   `json:"mimetype,omitempty"`
	FileName    string   `json:"fileName,omitempty"`
	Size        uint64   `json:"size,omitempty"`
	Width       uint32   `json:"width,omitempty"`
	Height      uint32   `json:"height,omitempty"`
	DurationSec uint32   `json:"durationSec,omitempty"`
	PageCount   uint32   `json:"pageCount,omitempty"`
	Waveform    []byte   `json:"waveform,omitempty"`  // voice notes, 64 samples 0-100
	Thumbnail   []byte   `json:"thumbnail,omitempty"` // inline JPEG thumbnail
	Animated    bool     `json:"animated,omitempty"`  // stickers
	Lottie      bool     `json:"lottie,omitempty"`    // stickers
	MediaRef    MediaRef `json:"mediaRef"`
}

// Location is a static (or live, converted to static) location.
type Location struct {
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
	Name      string  `json:"name,omitempty"`
	Address   string  `json:"address,omitempty"`
	URL       string  `json:"url,omitempty"`
	Live      bool    `json:"live,omitempty"`
	Accuracy  uint32  `json:"accuracyMeters,omitempty"`
}

// VCard is one shared contact.
type VCard struct {
	DisplayName string `json:"displayName"`
	VCard       string `json:"vcard"`
}

// Poll is a poll creation message.
type Poll struct {
	Name            string   `json:"name"`
	Options         []string `json:"options"`
	SelectableCount uint32   `json:"selectableCount"` // 0 = any number, 1 = single choice
}

// LinkPreview comes with ExtendedTextMessage.
type LinkPreview struct {
	URL         string `json:"url"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	Thumbnail   []byte `json:"thumbnail,omitempty"`
}

// Quote is the message a reply points at.
type Quote struct {
	ID     string `json:"id"`
	Sender string `json:"sender,omitempty"`
	Chat   string `json:"chat,omitempty"` // only when it differs from the message chat
	Type   string `json:"type,omitempty"` // Message.Type of the quoted message when known
	Text   string `json:"text,omitempty"` // quoted text / caption when known
}

// NewsletterMeta is extra data of a channel (newsletter) message.
type NewsletterMeta struct {
	ServerID  int64          `json:"serverId"`
	Views     int64          `json:"views,omitempty"`
	Reactions map[string]int `json:"reactions,omitempty"` // emoji -> count
}

// System describes a non-chat message (call, group change, security code...).
type System struct {
	Kind string         `json:"kind"`
	Data map[string]any `json:"data,omitempty"`
}

// Template kinds (Template.Kind).
const (
	TemplateKindTemplate    = "template"    // TemplateMessage (business template, hydrated)
	TemplateKindHSM         = "hsm"         // HighlyStructuredMessage wrapping a hydrated template
	TemplateKindButtons     = "buttons"     // ButtonsMessage
	TemplateKindList        = "list"        // ListMessage
	TemplateKindInteractive = "interactive" // InteractiveMessage (native flow, carousel...)
	TemplateKindProduct     = "product"     // ProductMessage (catalog item)
	TemplateKindOrder       = "order"       // OrderMessage (cart sent to a business)
)

// Template button kinds (TemplateButton.Kind).
const (
	ButtonURL   = "url"
	ButtonCall  = "call"
	ButtonReply = "reply"
	ButtonCopy  = "copy"
	ButtonList  = "list"
	ButtonOther = "other"
)

// Template is the readable form of a business / interactive message. The
// body is Message.Text and header media is a normal attachment (or
// Message.Location), so a client that ignores Template still shows the
// content. Buttons are shown only: Deplao does not press them.
type Template struct {
	Kind    string           `json:"kind"`
	Title   string           `json:"title,omitempty"`
	Footer  string           `json:"footer,omitempty"`
	Buttons []TemplateButton `json:"buttons,omitempty"`
	Rows    []TemplateRow    `json:"rows,omitempty"` // list messages
}

// TemplateButton is one button of a Template.
type TemplateButton struct {
	Kind  string `json:"kind"`
	Text  string `json:"text"`
	URL   string `json:"url,omitempty"`
	Phone string `json:"phone,omitempty"` // call buttons, digits only
	Code  string `json:"code,omitempty"`  // copy-code buttons
}

// TemplateRow is one row of a list message.
type TemplateRow struct {
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
	Section     string `json:"section,omitempty"`
}

// Message types (Message.Type).
const (
	TypeText         = "text"
	TypeImage        = "image"
	TypeVideo        = "video"
	TypeGIF          = "gif"
	TypeVoice        = "voice"
	TypeAudio        = "audio"
	TypeDocument     = "document"
	TypeSticker      = "sticker"
	TypeLocation     = "location"
	TypeContact      = "contact"
	TypePoll         = "poll"
	TypeSystem       = "system"
	TypeUnsupported  = "unsupported"
	TypeUnavailable  = "unavailable"
	TypeEventMessage = "event"
)

// Message is one chat message as Deplao stores it.
type Message struct {
	ID          string `json:"id"`
	Chat        string `json:"chat"`
	ChatType    string `json:"chatType"`
	Sender      string `json:"sender"`
	SenderLID   string `json:"senderLid,omitempty"`
	SenderPhone string `json:"senderPhone,omitempty"`
	PushName    string `json:"pushName,omitempty"`
	// VerifiedName is the verified business name of the sender (business accounts only).
	VerifiedName string `json:"verifiedName,omitempty"`
	FromMe       bool   `json:"fromMe"`
	IsGroup      bool   `json:"isGroup,omitempty"`
	ChatLID      string `json:"chatLid,omitempty"`   // private chats: LID of the other person when known
	ChatPhone    string `json:"chatPhone,omitempty"` // private chats: phone of the other person when known
	Timestamp    int64  `json:"timestamp"`
	Type         string `json:"type"`
	// Unsupported names the WhatsApp content kind of a TypeUnsupported
	// placeholder (groupInvite, order, payment...).
	Unsupported string `json:"unsupported,omitempty"`

	Text        string          `json:"text,omitempty"` // text, or caption of media
	Attachments []Attachment    `json:"attachments,omitempty"`
	Location    *Location       `json:"location,omitempty"`
	Contacts    []VCard         `json:"contacts,omitempty"`
	Poll        *Poll           `json:"poll,omitempty"`
	Event       *EventInfo      `json:"event,omitempty"`
	Template    *Template       `json:"template,omitempty"`
	LinkPreview *LinkPreview    `json:"linkPreview,omitempty"`
	Quote       *Quote          `json:"quote,omitempty"`
	Mentions    []string        `json:"mentions,omitempty"` // JIDs
	MentionAll  bool            `json:"mentionAll,omitempty"`
	Newsletter  *NewsletterMeta `json:"newsletter,omitempty"`
	System      *System         `json:"system,omitempty"`

	Forwarded       bool   `json:"forwarded,omitempty"`
	ForwardingScore uint32 `json:"forwardingScore,omitempty"`
	ViewOnce        bool   `json:"viewOnce,omitempty"`
	Ephemeral       bool   `json:"ephemeral,omitempty"`
	ExpirationSec   uint32 `json:"expirationSec,omitempty"`
	History         bool   `json:"history,omitempty"` // from a history sync batch, import silently
	Edited          bool   `json:"edited,omitempty"`  // content is the latest edit
}

// Contact is one entry of the synced address book / push names.
type Contact struct {
	JID          string `json:"jid"`
	LID          string `json:"lid,omitempty"`
	Phone        string `json:"phone,omitempty"`
	FullName     string `json:"fullName,omitempty"`  // address book name on the phone
	FirstName    string `json:"firstName,omitempty"` // address book
	PushName     string `json:"pushName,omitempty"`  // name the user set
	BusinessName string `json:"businessName,omitempty"`
	About        string `json:"about,omitempty"`
	PictureID    string `json:"pictureId,omitempty"`
	IsBusiness   bool   `json:"isBusiness,omitempty"`
	Blocked      bool   `json:"blocked,omitempty"`
}

// Participant is one group member.
type Participant struct {
	JID          string `json:"jid"`
	LID          string `json:"lid,omitempty"`
	Phone        string `json:"phone,omitempty"`
	IsAdmin      bool   `json:"isAdmin,omitempty"`
	IsSuperAdmin bool   `json:"isSuperAdmin,omitempty"` // group creator
	DisplayName  string `json:"displayName,omitempty"`
	Error        int    `json:"error,omitempty"` // per-member error of updateGroupMembers (403, 408, 409...)
}

// Group is a group or community.
type Group struct {
	JID                    string        `json:"jid"`
	Name                   string        `json:"name"`
	NameSetAt              int64         `json:"nameSetAt,omitempty"`
	NameSetBy              string        `json:"nameSetBy,omitempty"`
	Topic                  string        `json:"topic,omitempty"` // description
	TopicID                string        `json:"topicId,omitempty"`
	TopicSetAt             int64         `json:"topicSetAt,omitempty"`
	TopicSetBy             string        `json:"topicSetBy,omitempty"`
	Owner                  *Person       `json:"owner,omitempty"`
	CreatedAt              int64         `json:"createdAt,omitempty"`
	IsAnnounce             bool          `json:"isAnnounce,omitempty"` // only admins send
	IsLocked               bool          `json:"isLocked,omitempty"`   // only admins edit info
	IsEphemeral            bool          `json:"isEphemeral,omitempty"`
	EphemeralSec           uint32        `json:"ephemeralSec,omitempty"`
	IsParent               bool          `json:"isParent,omitempty"` // community
	ParentJID              string        `json:"parentJid,omitempty"`
	IsDefaultSubGroup      bool          `json:"isDefaultSubGroup,omitempty"` // community announcements
	IsJoinApprovalRequired bool          `json:"isJoinApprovalRequired,omitempty"`
	MemberAddMode          string        `json:"memberAddMode,omitempty"`  // admin_add | all_member_add
	AddressingMode         string        `json:"addressingMode,omitempty"` // pn | lid
	Size                   int           `json:"size,omitempty"`
	Participants           []Participant `json:"participants,omitempty"`
}

// Receipt types (Receipt.Type).
const (
	ReceiptDelivered  = "delivered"
	ReceiptRead       = "read"
	ReceiptReadSelf   = "read-self"
	ReceiptPlayed     = "played"
	ReceiptPlayedSelf = "played-self"
	ReceiptSender     = "sender"
	ReceiptRetry      = "retry"
	ReceiptOther      = "other"
)

// Receipt is a delivery / read / played receipt for one or more messages.
type Receipt struct {
	Chat      string   `json:"chat"`
	Sender    Person   `json:"sender"` // who read / received (in groups: the member)
	IsGroup   bool     `json:"isGroup,omitempty"`
	FromMe    bool     `json:"fromMe,omitempty"` // receipt sent by another device of ours
	IDs       []string `json:"ids"`
	Type      string   `json:"type"`
	Timestamp int64    `json:"timestamp"`
}

// Chat state actions (ChatState.Action), synced through app state.
const (
	StatePin         = "pin"
	StateArchive     = "archive"
	StateMute        = "mute"
	StateRead        = "read"
	StateStar        = "star"
	StateDelete      = "delete"
	StateDeleteForMe = "deleteForMe"
	StateLabel       = "label"
	StateLabelEdit   = "labelEdit"
	StateClear       = "clear"        // chat history cleared (chat kept)
	StateLabelMsg    = "labelMessage" // label on one message (labelId, labeled, messageId)
)

// ChatState is one app state change of a chat (from the phone or another
// device, or echoed after a Deplao change).
type ChatState struct {
	Chat         string `json:"chat"`
	Action       string `json:"action"`
	Timestamp    int64  `json:"timestamp"`
	FromFullSync bool   `json:"fromFullSync,omitempty"`

	Pinned      *bool  `json:"pinned,omitempty"`
	Archived    *bool  `json:"archived,omitempty"`
	MutedUntil  *int64 `json:"mutedUntil,omitempty"` // unix ms, -1 = forever, 0 = unmuted
	Read        *bool  `json:"read,omitempty"`       // false = marked unread
	Starred     *bool  `json:"starred,omitempty"`
	MessageID   string `json:"messageId,omitempty"` // star / deleteForMe target
	Sender      string `json:"sender,omitempty"`    // star / deleteForMe target sender
	FromMe      bool   `json:"fromMe,omitempty"`
	LabelID     string `json:"labelId,omitempty"`
	Labeled     *bool  `json:"labeled,omitempty"`
	LabelName   string `json:"labelName,omitempty"`   // labelEdit
	LabelColor  int32  `json:"labelColor,omitempty"`  // labelEdit
	Deleted     bool   `json:"deleted,omitempty"`     // labelEdit: label removed
	DeleteMedia bool   `json:"deleteMedia,omitempty"` // delete / clear / deleteForMe: media files too
}

// Typing is a chat presence (typing / recording) of someone in a chat.
type Typing struct {
	Chat   string `json:"chat"`
	Sender Person `json:"sender"`
	State  string `json:"state"`           // composing | paused
	Media  string `json:"media,omitempty"` // "" (text) | audio
}

// Presence is the online state of a user the bridge subscribed to.
type Presence struct {
	Person
	Online   bool  `json:"online"`
	LastSeen int64 `json:"lastSeen,omitempty"`
}
