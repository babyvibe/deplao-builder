package send

import (
	"sync"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/app"
)

// maxTracked bounds the in-memory caches; the oldest half is dropped when
// full (a long-running account sends far fewer messages than this per run).
const maxTracked = 5000

// editWindow is how long Instagram allows edits after sending.
const editWindow = time.Duration(app.EditWindowSec) * time.Second

type ownMessage struct {
	sentAt time.Time
	edits  int
}

// editTracker remembers own messages sent or edited in this process, so
// editMessage can refuse the 6th edit or an edit after 15 minutes without a
// round trip. Node may also pass sentAt / editCount for older messages.
type editTracker struct {
	mu   sync.Mutex
	msgs map[string]*ownMessage
	ord  []string
}

func newEditTracker() *editTracker {
	return &editTracker{msgs: make(map[string]*ownMessage)}
}

func (t *editTracker) recordSent(msgID string, at time.Time) {
	if msgID == "" {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if _, ok := t.msgs[msgID]; ok {
		return
	}
	if len(t.ord) >= maxTracked {
		drop := t.ord[:maxTracked/2]
		for _, id := range drop {
			delete(t.msgs, id)
		}
		t.ord = append([]string(nil), t.ord[maxTracked/2:]...)
	}
	t.msgs[msgID] = &ownMessage{sentAt: at}
	t.ord = append(t.ord, msgID)
}

// check validates one more edit. sentAtMs / editCount come from Node
// (0 = unknown); the larger known count wins.
func (t *editTracker) check(msgID string, sentAtMs int64, editCount int, now time.Time) error {
	t.mu.Lock()
	known := t.msgs[msgID]
	var sentAt time.Time
	edits := editCount
	if known != nil {
		sentAt = known.sentAt
		edits = max(edits, known.edits)
	}
	t.mu.Unlock()
	if sentAt.IsZero() && sentAtMs > 0 {
		sentAt = time.UnixMilli(sentAtMs)
	}
	if edits >= app.EditMaxCount {
		return badRequest("this message was already edited %d times, Instagram allows %d", edits, app.EditMaxCount)
	}
	if !sentAt.IsZero() && now.Sub(sentAt) > editWindow {
		return badRequest("Instagram only allows edits within %d minutes of sending", app.EditWindowSec/60)
	}
	return nil
}

// recordEdit counts a successful edit. editCount is Node's count before it.
func (t *editTracker) recordEdit(msgID string, sentAtMs int64, editCount int) {
	t.mu.Lock()
	defer t.mu.Unlock()
	m := t.msgs[msgID]
	if m == nil {
		var at time.Time
		if sentAtMs > 0 {
			at = time.UnixMilli(sentAtMs)
		}
		m = &ownMessage{sentAt: at}
		t.msgs[msgID] = m
		t.ord = append(t.ord, msgID)
	}
	m.edits = max(m.edits, editCount) + 1
}

// threadIDs are the Instagram ids of one thread: chat is the short IG chat
// id (thread_fbid of the GraphQL mutations), long the IG thread id
// (ig_thread_igid / send_data.thread_id).
type threadIDs struct {
	chat string
	long string
}

// idCache maps thread keys to their Instagram ids and user FB ids to
// Instagram user ids for the life of the process.
type idCache struct {
	mu      sync.Mutex
	threads map[string]threadIDs
	users   map[string]string
}

func newIDCache() *idCache {
	return &idCache{threads: make(map[string]threadIDs), users: make(map[string]string)}
}

func (c *idCache) thread(key string) (threadIDs, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	ids, ok := c.threads[key]
	return ids, ok
}

func (c *idCache) putThread(key string, ids threadIDs) {
	if key == "" || ids.chat == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.threads) >= maxTracked {
		c.threads = make(map[string]threadIDs)
	}
	c.threads[key] = ids
}

func (c *idCache) dropThread(key string) {
	c.mu.Lock()
	delete(c.threads, key)
	c.mu.Unlock()
}

func (c *idCache) user(fbid string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.users[fbid]
}

func (c *idCache) putUser(fbid, igid string) {
	if fbid == "" || igid == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.users) >= maxTracked {
		c.users = make(map[string]string)
	}
	c.users[fbid] = igid
}
