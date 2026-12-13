package recv

// Inbox and history (igconnector chatsync.go processMailbox / doChatBackfill,
// backfill.go fetchForwardBackfill / fetchBackwardBackfill).
//
// Every page goes back as the RPC result and is also emitted as
// backfillBatch + backfillProgress (silent import, no automation). The
// inbox loaded on connect only goes out as events.

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/babyvibe/deplao-builder/bridge-core/rpc"
	"go.mau.fi/mautrix-meta/pkg/instameow"
	"go.mau.fi/mautrix-meta/pkg/instameow/slidetypes"

	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/app"
	"github.com/babyvibe/deplao-builder/bridge-instagram/internal/igjson"
)

// BackfillKey orders the history methods among themselves.
const BackfillKey = "backfill"

const (
	defaultMessagePage = 20
	maxMessagePage     = 100
	defaultMailboxPage = 20
	maxMailboxPage     = 50
	// maxPagesPerCall bounds one paginateMessages call (beforeTs walks).
	maxPagesPerCall = 10
	historyTimeout  = 2 * time.Minute
	mediaTimeout    = 5 * time.Minute
)

func (r *Receiver) register(srv *rpc.Server) {
	ordered := rpc.Ordered(func(json.RawMessage) string { return BackfillKey })
	slow := rpc.Timeout(historyTimeout)
	srv.Register("getMailbox", r.rpcGetMailbox, ordered, slow)
	srv.Register("paginateMailbox", r.rpcPaginateMailbox, ordered, slow)
	srv.Register("paginateMessages", r.rpcPaginateMessages, ordered, slow)
	srv.Register("getThread", r.rpcGetThread, rpc.Timeout(time.Minute))
	srv.Register("downloadMedia", r.rpcDownloadMedia, rpc.Timeout(mediaTimeout))
	srv.Register("refreshMediaUrl", r.rpcRefreshMediaURL, slow)
	srv.Register("fetchReel", r.rpcFetchReel, rpc.Timeout(mediaTimeout))
}

// MailboxPage is the result of getMailbox / paginateMailbox.
type MailboxPage struct {
	Threads []igjson.Thread `json:"threads"`
	Cursor  string          `json:"cursor,omitempty"`
	HasMore bool            `json:"hasMore"`
}

// MessagesPage is the result of paginateMessages (oldest first).
type MessagesPage struct {
	Messages []igjson.Message `json:"messages"`
	Cursor   string           `json:"cursor,omitempty"`
	HasMore  bool             `json:"hasMore"`
}

func (r *Receiver) apiClient() (api, error) {
	cli, err := r.client()
	if err != nil {
		return nil, app.MapError(err)
	}
	return cli, nil
}

// threadsOf converts a page of the thread list; pinned threads not in the
// page are added (PinnedThreadsV2).
func (r *Receiver) threadsOf(edges []slidetypes.Node[slidetypes.WrappedThreadInfo], pinned []slidetypes.WrappedThreadInfo) []igjson.Thread {
	c := r.conv("")
	out := make([]igjson.Thread, 0, len(edges)+len(pinned))
	seen := map[string]bool{}
	add := func(w slidetypes.WrappedThreadInfo, pin bool) {
		t := w.AsIGDirectThread
		if t == nil {
			return
		}
		r.dir.addThread(t)
		th := c.thread(t)
		if th.ID == "" || seen[th.ID] {
			return
		}
		if pin {
			th.Pinned = true
		}
		seen[th.ID] = true
		out = append(out, th)
	}
	for _, e := range edges {
		add(e.Node, false)
	}
	for _, w := range pinned {
		add(w, true)
	}
	return out
}

// HandleMailbox is the mailbox hook: the inbox loaded on connect goes out
// as one backfillBatch before the socket starts.
func (r *Receiver) HandleMailbox(ctx context.Context, mailbox *slidetypes.Mailbox) {
	if mailbox == nil {
		return
	}
	page := MailboxPage{
		Threads: r.threadsOf(mailbox.ThreadsByFolder.Edges, mailbox.PinnedThreadsV2),
		Cursor:  mailbox.ThreadsByFolder.PageInfo.EndCursor,
		HasMore: mailbox.ThreadsByFolder.PageInfo.HasNextPage,
	}
	r.emitMailbox(page, true)
}

func (r *Receiver) emitMailbox(page MailboxPage, first bool) {
	r.mu.Lock()
	if first {
		r.mailboxDone = 0
	}
	r.mailboxDone += len(page.Threads)
	done := r.mailboxDone
	r.mu.Unlock()
	r.emit(igjson.EventBackfillBatch, igjson.BackfillBatchEvent{
		Kind: "mailbox", Threads: page.Threads, Cursor: page.Cursor, HasMore: page.HasMore,
	})
	r.emit(igjson.EventBackfillProgress, igjson.BackfillProgressEvent{Kind: "mailbox", Done: done, Finished: !page.HasMore})
}

func (r *Receiver) rpcGetMailbox(ctx context.Context, _ json.RawMessage) (any, error) {
	cli, err := r.apiClient()
	if err != nil {
		return nil, err
	}
	resp, err := cli.GetMailbox(ctx)
	if err != nil {
		return nil, app.MapError(err)
	}
	mb := resp.GetMailbox()
	if mb == nil {
		return nil, rpc.Errorf(rpc.CodeNetwork, "Instagram returned no inbox")
	}
	page := MailboxPage{
		Threads: r.threadsOf(mb.ThreadsByFolder.Edges, mb.PinnedThreadsV2),
		Cursor:  mb.ThreadsByFolder.PageInfo.EndCursor,
		HasMore: mb.ThreadsByFolder.PageInfo.HasNextPage,
	}
	r.emitMailbox(page, true)
	return page, nil
}

// igFolder maps a contract folder to the PaginateMailbox folder.
func igFolder(folder string) (string, error) {
	switch strings.ToLower(folder) {
	case "", igjson.FolderInbox:
		return "INBOX", nil
	case igjson.FolderPending:
		return "PENDING", nil
	case igjson.FolderGeneral:
		return "GENERAL", nil
	case igjson.FolderHidden:
		return "HIDDEN", nil
	}
	return "", rpc.Errorf(rpc.CodeBadRequest, "unknown folder %q (inbox, pending, general, hidden)", folder)
}

func (r *Receiver) rpcPaginateMailbox(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		Cursor string `json:"cursor"`
		Folder string `json:"folder"`
		Limit  int    `json:"limit"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	folder, err := igFolder(p.Folder)
	if err != nil {
		return nil, err
	}
	if p.Cursor == "" && folder == "INBOX" {
		return r.rpcGetMailbox(ctx, nil)
	}
	viewer := parseInt(r.self())
	if viewer == 0 {
		return nil, rpc.Errorf(rpc.CodeNotConnected, "own Instagram id not known yet")
	}
	cli, err := r.apiClient()
	if err != nil {
		return nil, err
	}
	req := slidetypes.MakePaginateMailboxRequest(viewer, p.Cursor, folder, nil)
	req.Count = clamp(p.Limit, defaultMailboxPage, maxMailboxPage)
	resp, err := cli.PaginateMailbox(ctx, req)
	if err != nil && (resp == nil || resp.Mailbox == nil) {
		return nil, app.MapError(err)
	} else if err != nil {
		r.log.Warnf("Instagram inbox page contained errors, ignoring: %v", err)
	}
	if resp == nil || resp.Mailbox == nil {
		return nil, rpc.Errorf(rpc.CodeNetwork, "Instagram returned no inbox page")
	}
	page := MailboxPage{
		Threads: r.threadsOf(resp.Mailbox.ThreadsByFolder.Edges, nil),
		Cursor:  resp.Mailbox.ThreadsByFolder.PageInfo.EndCursor,
		HasMore: resp.Mailbox.ThreadsByFolder.PageInfo.HasNextPage,
	}
	if folder == "PENDING" {
		// Threads listed from the requests folder are requests whatever
		// their own folder field says.
		for i := range page.Threads {
			page.Threads[i].Folder = igjson.FolderPending
		}
	}
	r.emitMailbox(page, p.Cursor == "")
	return page, nil
}

func clamp(v, def, maxV int) int {
	if v <= 0 {
		return def
	}
	return min(v, maxV)
}

// chatID returns the short chat id of a thread key (FetchThreadID when not
// seen yet, igconnector ensureIGID).
func (r *Receiver) chatID(ctx context.Context, cli api, key string) (string, error) {
	if chat := r.dir.chatForKey(key); chat != "" {
		return chat, nil
	}
	n := parseInt(key)
	if n == 0 {
		// Not a number: the caller passed a chat id.
		return key, nil
	}
	ids, err := cli.FetchThreadID(ctx, n)
	if err != nil {
		return "", app.MapError(err)
	}
	if ids == nil || ids.ShortID == "" {
		return "", app.MapError(instameow.ErrThreadNotFound)
	}
	r.dir.putChat(key, ids.ShortID)
	return ids.ShortID, nil
}

func checkThreadID(id string) error {
	if strings.TrimSpace(id) == "" {
		return rpc.Errorf(rpc.CodeBadRequest, "threadId is required")
	}
	return nil
}

func (r *Receiver) rpcGetThread(ctx context.Context, params json.RawMessage) (any, error) {
	var p struct {
		ThreadID string `json:"threadId"`
	}
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	if err := checkThreadID(p.ThreadID); err != nil {
		return nil, err
	}
	cli, err := r.apiClient()
	if err != nil {
		return nil, err
	}
	chat, err := r.chatID(ctx, cli, p.ThreadID)
	if err != nil {
		return nil, err
	}
	resp, err := cli.GetThread(ctx, slidetypes.MakeGetThreadInfoRequest(chat))
	if err != nil {
		return nil, app.MapError(err)
	}
	if resp == nil || resp.ThreadInfo.AsIGDirectThread == nil {
		return nil, rpc.Errorf(rpc.CodeNotFound, "chat not found on Instagram")
	}
	r.dir.addThread(resp.ThreadInfo.AsIGDirectThread)
	return map[string]any{"thread": r.conv("").thread(resp.ThreadInfo.AsIGDirectThread)}, nil
}

type paginateParams struct {
	ThreadID        string `json:"threadId"`
	Cursor          string `json:"cursor"`
	BeforeTs        int64  `json:"beforeTs"`
	BeforeMessageID string `json:"beforeMessageId"`
	Limit           int    `json:"limit"`
	Count           int    `json:"count"`
}

func (r *Receiver) rpcPaginateMessages(ctx context.Context, params json.RawMessage) (any, error) {
	var p paginateParams
	if err := rpc.Decode(params, &p); err != nil {
		return nil, err
	}
	if err := checkThreadID(p.ThreadID); err != nil {
		return nil, err
	}
	cli, err := r.apiClient()
	if err != nil {
		return nil, err
	}
	page, err := r.paginateMessages(ctx, cli, p)
	if err != nil {
		return nil, err
	}
	first := p.Cursor == "" && p.BeforeMessageID == "" && p.BeforeTs == 0
	r.mu.Lock()
	if first {
		r.messagesDone[p.ThreadID] = 0
	}
	r.messagesDone[p.ThreadID] += len(page.Messages)
	done := r.messagesDone[p.ThreadID]
	if !page.HasMore {
		delete(r.messagesDone, p.ThreadID)
	}
	r.mu.Unlock()
	r.emit(igjson.EventBackfillBatch, igjson.BackfillBatchEvent{
		Kind: "messages", ThreadID: p.ThreadID, Messages: page.Messages, Cursor: page.Cursor, HasMore: page.HasMore,
	})
	r.emit(igjson.EventBackfillProgress, igjson.BackfillProgressEvent{
		Kind: "messages", ThreadID: p.ThreadID, Done: done, Finished: !page.HasMore,
	})
	return page, nil
}

// paginateMessages walks back from the newest message (no cursor), a
// cursor, or a message id; beforeTs skips newer messages and keeps paging
// until limit older ones are collected.
func (r *Receiver) paginateMessages(ctx context.Context, cli api, p paginateParams) (MessagesPage, error) {
	limit := clamp(cmpInt(p.Limit, p.Count), defaultMessagePage, maxMessagePage)
	chat, err := r.chatID(ctx, cli, p.ThreadID)
	if err != nil {
		return MessagesPage{}, err
	}
	var collected []*slidetypes.Message
	cursor := p.Cursor
	hasMore := true
	for pages := 0; hasMore && len(collected) < limit && pages < maxPagesPerCall; pages++ {
		var batch *slidetypes.SlideMessages
		if pages == 0 && cursor == "" && p.BeforeMessageID == "" {
			resp, err := cli.GetThread(ctx, slidetypes.MakeGetThreadInfoRequest(chat))
			if err != nil {
				return MessagesPage{}, app.MapError(err)
			}
			if resp == nil || resp.ThreadInfo.AsIGDirectThread == nil {
				return MessagesPage{}, rpc.Errorf(rpc.CodeNotFound, "chat not found on Instagram")
			}
			r.dir.addThread(resp.ThreadInfo.AsIGDirectThread)
			batch = resp.ThreadInfo.AsIGDirectThread.SlideMessages
		} else {
			req := &slidetypes.PaginateMessagesRequest{ThreadID: chat, FirstN: defaultMessagePage, InitialMessagePageCount: defaultMessagePage}
			if cursor != "" {
				c := cursor
				req.AfterCursor = &c
			} else if p.BeforeMessageID != "" && pages == 0 {
				id := p.BeforeMessageID
				req.OlderThanMessageID = &id
			}
			resp, err := cli.PaginateMessages(ctx, req)
			if err != nil {
				return MessagesPage{}, app.MapError(err)
			}
			if resp == nil || resp.ThreadInfo.AsIGDirectThread == nil {
				return MessagesPage{}, rpc.Errorf(rpc.CodeNotFound, "chat not found on Instagram")
			}
			batch = resp.ThreadInfo.AsIGDirectThread.Messages
		}
		if batch == nil {
			hasMore = false
			break
		}
		// Instagram returns newest first.
		for _, edge := range batch.Edges {
			if edge.Node == nil {
				continue
			}
			if p.BeforeTs > 0 && msOf(edge.Node.TimestampMS) >= p.BeforeTs {
				continue
			}
			collected = append(collected, edge.Node)
		}
		cursor = batch.PageInfo.EndCursor
		hasMore = batch.PageInfo.HasNextPage && cursor != ""
	}
	c := r.conv(p.ThreadID)
	out := MessagesPage{Messages: make([]igjson.Message, 0, len(collected)), Cursor: cursor, HasMore: hasMore}
	for _, m := range collected {
		if msg := c.message(m); msg != nil {
			for _, re := range msg.Reactions {
				r.dir.putReaction(re.ReactionID, msg.ID, re.SenderID)
			}
			out.Messages = append(out.Messages, *msg)
		}
	}
	slices.Reverse(out.Messages)
	if !hasMore {
		out.Cursor = ""
	}
	return out, nil
}

func cmpInt(a, b int) int {
	if a > 0 {
		return a
	}
	return b
}
