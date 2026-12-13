package igjson

// Event data of the message, read, thread, group and history events.

// MessageEvent (message, adminMessage). Source: live | backfill | catchup.
type MessageEvent struct {
	Message Message `json:"message"`
	Source  string  `json:"source"`
}

type MessageEditEvent struct {
	ThreadID  string `json:"threadId"`
	MessageID string `json:"messageId"`
	Text      string `json:"text"`
	EditCount int    `json:"editCount,omitempty"`
	Timestamp int64  `json:"timestamp"`
}

type MessageDeleteEvent struct {
	ThreadID  string `json:"threadId"`
	MessageID string `json:"messageId"`
	ActorID   string `json:"actorId,omitempty"`
	Timestamp int64  `json:"timestamp,omitempty"`
}

// ReactionEvent (reaction, reactionDelete; Emoji empty on delete).
type ReactionEvent struct {
	ThreadID  string `json:"threadId"`
	MessageID string `json:"messageId"`
	SenderID  string `json:"senderId"`
	Emoji     string `json:"emoji,omitempty"`
	IsSelf    bool   `json:"isSelf,omitempty"`
	Timestamp int64  `json:"timestamp,omitempty"`
	// ReactionID: Instagram's log message id of the reaction. A delete whose
	// sender is unknown carries it (match it to the stored reaction), with
	// senderId and possibly messageId empty.
	ReactionID string `json:"reactionId,omitempty"`
}

type PinMessageEvent struct {
	ThreadID  string `json:"threadId"`
	MessageID string `json:"messageId"`
	Pinned    bool   `json:"pinned"`
	ActorID   string `json:"actorId,omitempty"`
}

type TypingEvent struct {
	ThreadID string `json:"threadId"`
	SenderID string `json:"senderId"`
	Typing   bool   `json:"typing"`
}

type ReadReceiptEvent struct {
	ThreadID  string `json:"threadId"`
	ReaderID  string `json:"readerId"`
	Watermark int64  `json:"watermark"`
}

// ThreadEvent (markRead, markUnread, threadDelete, threadPin, threadMute,
// threadFolder). Only the field of the event type is set.
type ThreadEvent struct {
	ThreadID   string `json:"threadId"`
	Timestamp  int64  `json:"timestamp,omitempty"`
	Pinned     bool   `json:"pinned,omitempty"`
	MutedUntil int64  `json:"mutedUntil,omitempty"`
	Folder     string `json:"folder,omitempty"`
	// MarkedUnread (markUnread): true = marked unread, false = mark cleared.
	MarkedUnread *bool `json:"markedUnread,omitempty"`
}

type ThreadResyncEvent struct {
	Thread Thread `json:"thread"`
}

// GroupEvent (groupName, groupImage, groupJoin, groupLeave, adminChange).
type GroupEvent struct {
	ThreadID  string   `json:"threadId"`
	ActorID   string   `json:"actorId,omitempty"`
	Name      string   `json:"name,omitempty"`
	AvatarURL string   `json:"avatarUrl,omitempty"`
	UserIDs   []string `json:"userIds,omitempty"`
	IsAdmin   bool     `json:"isAdmin,omitempty"`
	Timestamp int64    `json:"timestamp,omitempty"`
	// Full (adminChange): userIds is the complete admin list after the change.
	Full bool `json:"full,omitempty"`
	// MessageID / Text: the system line that came with the change, if any.
	MessageID string `json:"messageId,omitempty"`
	Text      string `json:"text,omitempty"`
	// Participants (groupJoin): profiles of the members, when sent.
	Participants []Participant `json:"participants,omitempty"`
}

// BackfillBatchEvent. Kind: mailbox | messages.
type BackfillBatchEvent struct {
	Kind     string    `json:"kind"`
	ThreadID string    `json:"threadId,omitempty"`
	Threads  []Thread  `json:"threads,omitempty"`
	Messages []Message `json:"messages,omitempty"`
	Cursor   string    `json:"cursor,omitempty"`
	HasMore  bool      `json:"hasMore"`
}

type BackfillProgressEvent struct {
	Kind     string `json:"kind"`
	ThreadID string `json:"threadId,omitempty"`
	Done  int    `json:"done"`
	Total int    `json:"total,omitempty"`
	// Finished: the whole mailbox / thread history has been walked.
	Finished bool `json:"finished,omitempty"`
}
