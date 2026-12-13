package recv

import (
	"strconv"
	"sync"

	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"
)

// maxDirectory caps every map; past it the map starts over (ids come back
// with the next inbox page or thread fetch).
const maxDirectory = 50000

// directory maps the three thread ids Instagram uses (deltas and messages
// carry the short chat id, typing the long IG thread id, Deplao keys threads
// by the thread key) and user IG ids to FB ids, for the process lifetime
// (igconnector keeps these in its database: PutFBIDForIGChat / IGThread /
// IGUser).
type directory struct {
	mu        sync.Mutex
	keyByChat map[string]string
	keyByLong map[string]string
	chatByKey map[string]string
	fbByIGID  map[string]string
	// reactions: reaction log message id -> target, for deletes that carry
	// only the log id (igconnector PutIGReaction).
	reactions map[string]reactionTarget
}

type reactionTarget struct {
	messageID string
	senderID  string
}

func newDirectory() *directory {
	return &directory{
		keyByChat: map[string]string{}, keyByLong: map[string]string{}, chatByKey: map[string]string{},
		fbByIGID: map[string]string{}, reactions: map[string]reactionTarget{},
	}
}

func put[V any](m map[string]V, k string, v V) map[string]V {
	if len(m) >= maxDirectory {
		m = map[string]V{}
	}
	m[k] = v
	return m
}

// threadKeyOf is the Deplao thread id of a thread (thread_key, else the id).
func threadKeyOf(t *slidetypes.ThreadInfo) string {
	if t.ThreadKey != 0 {
		return strconv.FormatInt(t.ThreadKey, 10)
	}
	if t.ThreadFBID != "" {
		return t.ThreadFBID
	}
	return t.ID
}

func chatIDOf(t *slidetypes.ThreadInfo) string {
	if t.ID != "" {
		return t.ID
	}
	return t.ThreadFBID
}

func (d *directory) addThread(t *slidetypes.ThreadInfo) {
	if t == nil {
		return
	}
	key, chat := threadKeyOf(t), chatIDOf(t)
	d.mu.Lock()
	if key != "" && chat != "" {
		d.keyByChat = put(d.keyByChat, chat, key)
		d.chatByKey = put(d.chatByKey, key, chat)
	}
	if t.ThreadFBID != "" && t.ThreadFBID != chat && key != "" {
		d.keyByChat = put(d.keyByChat, t.ThreadFBID, key)
	}
	if t.ThreadID != "" && key != "" {
		d.keyByLong = put(d.keyByLong, t.ThreadID, key)
	}
	d.mu.Unlock()
	for _, u := range t.Users {
		d.addUser(u)
	}
	if t.Viewer != nil {
		d.addUser(t.Viewer)
	}
}

func (d *directory) addUser(u *slidetypes.User) {
	if u == nil || u.InteropMessagingUserFBID == 0 {
		return
	}
	igid := u.ID
	if igid == "" {
		igid = u.PK
	}
	if igid == "" {
		return
	}
	d.mu.Lock()
	d.fbByIGID = put(d.fbByIGID, igid, strconv.FormatInt(u.InteropMessagingUserFBID, 10))
	d.mu.Unlock()
}

// keyForChat returns the thread key of a chat id ("" = unknown).
func (d *directory) keyForChat(chat string) string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.keyByChat[chat]
}

func (d *directory) keyForLong(long string) string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.keyByLong[long]
}

func (d *directory) chatForKey(key string) string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.chatByKey[key]
}

func (d *directory) putChat(key, chat string) {
	if key == "" || chat == "" {
		return
	}
	d.mu.Lock()
	d.keyByChat = put(d.keyByChat, chat, key)
	d.chatByKey = put(d.chatByKey, key, chat)
	d.mu.Unlock()
}

func (d *directory) fbidForIGID(igid string) string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.fbByIGID[igid]
}

func (d *directory) putReaction(logID, messageID, senderID string) {
	if logID == "" || messageID == "" {
		return
	}
	d.mu.Lock()
	d.reactions = put(d.reactions, logID, reactionTarget{messageID: messageID, senderID: senderID})
	d.mu.Unlock()
}

func (d *directory) reaction(logID string) (reactionTarget, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	t, ok := d.reactions[logID]
	return t, ok
}
