package igjson

// Message kinds.
const (
	KindText         = "text"
	KindImage        = "image"
	KindVideo        = "video"
	KindAlbum        = "album"
	KindVoice        = "voice"
	KindAudio        = "audio"
	KindGIF          = "gif"
	KindSticker      = "sticker"
	KindMusicSticker = "music_sticker"
	KindShare        = "share"
	KindRavenImage   = "raven_image"
	KindRavenVideo   = "raven_video"
	KindAdmin        = "admin"
	KindAI           = "ai"
	KindUnknown      = "unknown"
)

// Message is one Instagram DM message (slidetypes.Message).
type Message struct {
	ID       string `json:"id"` // "mid.…"
	ThreadID string `json:"threadId"`
	// SenderID is the FB id (SenderFBID); SenderIGID the Instagram id when known.
	SenderID   string `json:"senderId"`
	SenderIGID string `json:"senderIgid,omitempty"`
	SenderName string `json:"senderName,omitempty"`
	IsSelf     bool   `json:"isSelf"`
	Timestamp  int64  `json:"timestamp"`
	// OTID is the offline_threading_id; it matches an optimistic send.
	OTID string `json:"otid,omitempty"`
	Kind string `json:"kind"`
	// Text: the text body, an XMA text body, the alt text of a sticker or the
	// plain admin text.
	Text        string       `json:"text,omitempty"`
	Attachments []Attachment `json:"attachments,omitempty"`
	Share       *Share       `json:"share,omitempty"`
	Raven       *Raven       `json:"raven,omitempty"`
	Admin       *AdminText   `json:"admin,omitempty"`
	Mentions    []Mention    `json:"mentions,omitempty"`
	ReplyTo     *ReplyRef    `json:"replyTo,omitempty"`
	// Sender: the sender profile carried by the message (MessageSender),
	// when Instagram sent one. Node updates the contact from it.
	Sender *Participant `json:"sender,omitempty"`
	Reactions   []Reaction   `json:"reactions,omitempty"`
	IsForwarded bool         `json:"isForwarded,omitempty"`
	IsPinned    bool         `json:"isPinned,omitempty"`
	IsAI        bool         `json:"isAi,omitempty"`
	EditCount   int          `json:"editCount,omitempty"`
	EditedAt    int64        `json:"editedAt,omitempty"`
	// ExpiresAt: disappearing message (ExpirationTimestampMS).
	ExpiresAt int64 `json:"expiresAt,omitempty"`
	// ViewExpiresAt: view-once content expiry (ViewExpirationTimestampMS).
	ViewExpiresAt int64 `json:"viewExpiresAt,omitempty"`
	// UnsupportedType: the __typename of content the bridge cannot map.
	UnsupportedType string `json:"unsupportedType,omitempty"`
}

// Attachment kinds: image | video | audio | voice | gif | sticker | file.
type Attachment struct {
	Kind        string        `json:"kind"`
	Ref         AttachmentRef `json:"ref"`
	URL         string        `json:"url,omitempty"`
	FallbackURL string        `json:"fallbackUrl,omitempty"`
	PreviewURL  string        `json:"previewUrl,omitempty"`
	Mime        string        `json:"mime,omitempty"`
	Width       int           `json:"width,omitempty"`
	Height      int           `json:"height,omitempty"`
	DurationMs  int           `json:"durationMs,omitempty"`
	// Waveform: voice amplitude samples, 0..1.
	Waveform []float64 `json:"waveform,omitempty"`
	AltText  string    `json:"altText,omitempty"`
	FileName string    `json:"fileName,omitempty"`
	Size     int64     `json:"size,omitempty"`
	// URLExpiresAt: the CDN signature expiry when known (oe= parameter).
	URLExpiresAt int64 `json:"urlExpiresAt,omitempty"`
}

// AttachmentRef is enough to refresh a CDN URL or download again: the message,
// its position, and the media ids used by FetchMedia / FetchReel.
type AttachmentRef struct {
	ThreadID     string   `json:"threadId"`
	MessageID    string   `json:"messageId"`
	Index        int      `json:"index"`
	AttachmentID string   `json:"attachmentId,omitempty"` // attachment_fbid
	MediaID      string   `json:"mediaId,omitempty"`
	Shortcode    string   `json:"shortcode,omitempty"`
	ReelIDs      []string `json:"reelIds,omitempty"`
	// Source: message | share | raven | reply | reel (media resolved by
	// fetchReel, refreshed with FetchMedia / FetchReel).
	Source string `json:"source,omitempty"`
	// Timestamp: the message time (ms); bounds the history walk of
	// refreshMediaUrl / downloadMedia.
	Timestamp int64 `json:"timestamp,omitempty"`
}

// Share is an XMA card: a shared post, reel, story, profile or link.
// Type: post | reel | story | profile | link | unknown.
type Share struct {
	Type           string        `json:"type"`
	Title          string        `json:"title,omitempty"`
	Subtitle       string        `json:"subtitle,omitempty"`
	Caption        string        `json:"caption,omitempty"`
	HeaderTitle    string        `json:"headerTitle,omitempty"`
	HeaderSubtitle string        `json:"headerSubtitle,omitempty"`
	HeaderIconURL  string        `json:"headerIconUrl,omitempty"`
	// Eyebrow: the quote line above the card ("Replied to your story").
	Eyebrow string `json:"eyebrow,omitempty"`
	TargetURL      string        `json:"targetUrl,omitempty"`
	TargetID       string        `json:"targetId,omitempty"`
	Preview        *Attachment   `json:"preview,omitempty"`
	Buttons        []ShareButton `json:"buttons,omitempty"`
	// Media: the playable reel / post media when it was resolved.
	Media []Attachment `json:"media,omitempty"`
	// Unavailable: the shared item was deleted or is private.
	Unavailable bool `json:"unavailable,omitempty"`
}

type ShareButton struct {
	Title string `json:"title"`
	URL   string `json:"url,omitempty"`
	Type  string `json:"type,omitempty"`
}

// Raven is view-once / replayable media.
// ViewMode: view_once | view_twice | keep_in_chat.
type Raven struct {
	ViewMode   string      `json:"viewMode"`
	Expired    bool        `json:"expired,omitempty"`
	Attachment *Attachment `json:"attachment,omitempty"`
}

// AdminText is a system line ("X named the group …").
type AdminText struct {
	Text          string   `json:"text"`
	IsReactionLog bool     `json:"isReactionLog,omitempty"`
	Links         []string `json:"links,omitempty"`
}

// Mention offsets and lengths count UTF-16 code units.
// Type: person | thread | silent.
type Mention struct {
	UserID string `json:"userId"`
	Offset int    `json:"offset"`
	Length int    `json:"length"`
	Type   string `json:"type,omitempty"`
}

type ReplyRef struct {
	MessageID string `json:"messageId"`
	SenderID  string `json:"senderId,omitempty"`
	Text      string `json:"text,omitempty"`
	Kind      string `json:"kind,omitempty"`
}

type Reaction struct {
	SenderID  string `json:"senderId"`
	Emoji     string `json:"emoji"`
	Timestamp int64  `json:"timestamp,omitempty"`
	// ReactionID: Instagram's log message id of the reaction; a later
	// reactionDelete may carry only this id.
	ReactionID string `json:"reactionId,omitempty"`
}

// Thread folders.
const (
	FolderInbox   = "inbox"
	FolderPending = "pending" // message requests ("OTHER")
	FolderGeneral = "general"
	FolderHidden  = "hidden"
)

// Thread is a DM or group (slidetypes.ThreadInfo).
type Thread struct {
	ID string `json:"threadId"` // thread FB id
	// IGThreadID: the Instagram thread id when known (FetchThreadID).
	IGThreadID   string        `json:"igThreadId,omitempty"`
	// IGChatID: the short Instagram chat id (ThreadInfo.id, the
	// thread_fbid of deltas and messages). ID itself is the thread key
	// (ThreadInfo.thread_key: the group id, or the other user's FB id).
	IGChatID string `json:"igChatId,omitempty"`
	IsGroup      bool          `json:"isGroup"`
	Name         string        `json:"name,omitempty"`
	AvatarURL    string        `json:"avatarUrl,omitempty"`
	Folder       string        `json:"folder"`
	Participants []Participant `json:"participants,omitempty"`
	AdminIDs     []string      `json:"adminIds,omitempty"`
	LastActivity int64         `json:"lastActivity,omitempty"`
	LastMessage  *Message      `json:"lastMessage,omitempty"`
	UnreadCount  int           `json:"unreadCount,omitempty"`
	MarkedUnread bool          `json:"markedUnread,omitempty"`
	// MutedUntil: 0 = not muted, -1 = forever, else unix ms.
	MutedUntil int64 `json:"mutedUntil,omitempty"`
	Pinned     bool  `json:"pinned,omitempty"`
	// ReadWatermark: the own read position (unix ms).
	ReadWatermark int64 `json:"readWatermark,omitempty"`
	CanReply      bool  `json:"canReply"`
	// DisappearingSec: disappearing-message timer, 0 = off.
	DisappearingSec int64 `json:"disappearingSec,omitempty"`
}

// Participant is a thread member or a search result.
type Participant struct {
	ID         string `json:"id"` // FB id
	IGID       string `json:"igid,omitempty"`
	Username   string `json:"username,omitempty"`
	FullName   string `json:"fullName,omitempty"`
	AvatarURL  string `json:"avatarUrl,omitempty"`
	IsSelf     bool   `json:"isSelf,omitempty"`
	IsAdmin    bool   `json:"isAdmin,omitempty"`
	IsVerified bool   `json:"isVerified,omitempty"`
	IsPrivate  bool   `json:"isPrivate,omitempty"`
	// ReadAt: this member's read watermark (unix ms).
	ReadAt int64 `json:"readAt,omitempty"`
}
