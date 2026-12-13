// Package recv turns instameow events into bridge events (message, reaction,
// read, thread, group) and serves the inbox, history and media methods
// (getMailbox, paginateMailbox, getThread, paginateMessages, downloadMedia,
// refreshMediaUrl, fetchReel). See docs/bridges/instagram-rpc.md.
//
// Hooks: Register installs app.SetEventHook (every non-session client
// event, mainly *slidetypes.Delta and *slidetypes.TypingNotification) and
// app.SetMailboxHook (the inbox loaded on connect, before any delta).
//
// Ids: every threadId sent to Node is the thread key (ThreadInfo.thread_key:
// the group id, or the other user's FB id for a DM), the same id the send
// methods take. Deltas and messages carry the short chat id; the directory
// maps it, a thread fetch fills unknown ones.
//
// Ordering: events are emitted synchronously inside the hooks, so every
// event of a delta is written before instameow reports the seq id that
// covers it (spec 4.5: Node stores seqId only after the events before it).
package recv

import (
	"context"
	"net/http"
	"sync"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/redact"
	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"
	"go.mau.fi/mautrix-meta/pkg/messagix/responses"
	"go.mau.fi/mautrix-meta/pkg/messagix/types"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/app"
)

// api is the part of *instameow.Client the receive side uses (fakes in tests).
type api interface {
	GetMailbox(ctx context.Context) (*slidetypes.MailboxResponse, error)
	PaginateMailbox(ctx context.Context, req *slidetypes.PaginateMailboxRequest) (*slidetypes.PaginateMailboxResponse, error)
	GetThread(ctx context.Context, req *slidetypes.GetThreadInfoRequest) (*slidetypes.ThreadInfoResponse, error)
	PaginateMessages(ctx context.Context, req *slidetypes.PaginateMessagesRequest) (*slidetypes.PaginateMessagesResponse, error)
	FetchThreadID(ctx context.Context, threadFBID int64) (*instameow.ThreadIGIDs, error)
	FetchMedia(ctx context.Context, mediaID, mediaShortcode string) (*responses.FetchMediaResponse, error)
	FetchReel(ctx context.Context, reelIDs []string, mediaID string) (*responses.ReelInfoResponse, error)
}

var _ api = (*instameow.Client)(nil)

// emitter sends one event to Node.
type emitter func(eventType string, data any)

// Receiver is the receive side of one account.
type Receiver struct {
	client func() (api, error)
	self   func() string
	emit   emitter
	log    *redact.Logger
	http   func() *http.Client
	now    func() time.Time
	dir    *directory

	mu sync.Mutex
	// mailboxDone counts threads delivered since the last first page;
	// messagesDone per thread since its last first page.
	mailboxDone  int
	messagesDone map[string]int
}

func newReceiver(client func() (api, error), self func() string, emit emitter, log *redact.Logger, httpClient func() *http.Client) *Receiver {
	if log == nil {
		log = redact.NewLogger(nil, "instagram-recv")
	}
	return &Receiver{
		client: client, self: self, emit: emit, log: log, http: httpClient,
		now: time.Now, dir: newDirectory(), messagesDone: map[string]int{},
	}
}

// Register wires the receive side into srv and a.
func Register(srv *rpc.Server, a *app.App) {
	r := newReceiver(func() (api, error) {
		cli, err := a.Client()
		if err != nil {
			return nil, err
		}
		return cli, nil
	}, a.OwnFBID, a.Emit, a.Log(), func() *http.Client { return mediaHTTPClient(a.Proxy()) })
	a.SetEventHook(r.HandleEvent)
	a.SetMailboxHook(func(ctx context.Context, viewer *types.PolarisViewer, mailbox *slidetypes.Mailbox) {
		r.HandleMailbox(ctx, mailbox)
	})
	r.register(srv)
}

func (r *Receiver) conv(threadKey string) converter {
	return converter{self: r.self(), threadID: threadKey}
}
