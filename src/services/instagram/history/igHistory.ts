/**
 * Instagram mailbox and history, imported silently (like Telegram history: no event:message, no automation, no
 * notification, no unread bump; Instagram's own unread count wins), in write batches that yield between them.
 *
 * Sources: the mailbox always arrives as `backfillBatch {kind: mailbox}` events (on connect, and for every getMailbox /
 * paginateMailbox call), so threads are imported only from events. Message pages arrive both as the paginateMessages
 * result and as an event: both are imported, the second one is all duplicates (cheap, idempotent).
 *
 * First sync of an account (ig_sync_state.initial_sync_at = 0), in the background: remaining inbox pages, the
 * requests folder ("Tin nhắn chờ"), then the recent messages of each conversation. Progress: ig:event historySync.
 * Messages missed while away (reconnect, resnapshotRequired → getMailbox): a conversation whose newest message was missing
 * loads page after page back to the newest message stored before (at most GAP_PAGES_MAX pages), and while an inbox page
 * still had such conversations the next page is read too (MAILBOX_CATCHUP_PAGES). "Tải thêm" in a conversation:
 * loadOlderIgMessages; a time range for every conversation: igRangeSync ("Tải tin nhắn cũ").
 */
import type { IgThread } from '../../../models/instagram';
import { igDeps, igLog, igWarn, requireDb, safeEmit, safeEmitIg, type IgDb } from '../ingest/igIngestDeps';
import { ensureIgTables, igSyncState, igThreadRow, setIgSyncState } from '../ingest/igSchema';
import { saveIgMessage } from '../ingest/igMessageStore';
import type { IgWireMessage } from '../ingest/igMessageMap';
import { applyIgThread } from '../contacts/igConversations';
import { activityMs } from '../../../shared/chat/historySync';
import type { MessagesSyncedEvent } from '../../../shared/chat/messagesSynced';

const BATCH = 50;
const INBOX_PAGES_MAX = 10;
const PENDING_PAGES_MAX = 3;
const RECENT_THREADS_MAX = 60;
const RECENT_MESSAGES = 30;
/** Missed messages of one conversation: pages of this size back to the newest stored one, at most GAP_PAGES_MAX pages. */
const GAP_PAGE_LIMIT = 50;
const GAP_PAGES_MAX = 10;
const GAP_PAGE_PAUSE_MS = 1_500;
/** Inbox pages read after the newest one while a page still had conversations with missed messages. */
const MAILBOX_CATCHUP_PAGES = 10;

const walking = new Map<string, Promise<void>>();
/** Conversations waiting for their missed messages: threadId -> newest message stored before (0 = one recent page). */
const gapQueue = new Map<string, Map<string, number>>();
const gapRunning = new Set<string>();
const mailboxCursor = new Map<string, { cursor: string; hasMore: boolean }>();
/** Rows the running first sync inserted so far (mailbox pages + recent messages), announced once at its end. */
const syncInserted = new Map<string, number>();
/** Inbox catch-up in progress: next pages requested so far (see continueIgMailboxCatchUp). */
const catchUpPages = new Map<string, number>();
/** "Tải tin nhắn cũ" is listing the inbox itself: its pages start no catch-up. */
const rangeListing = new Set<string>();

/** The conversation list changed without a live message: the renderer reads it again (lib/chat/conversations/listRefresh). */
function emitBatchDone(accountId: string, source: string): void {
  safeEmit('db:unreadChanged', { zaloId: accountId, source });
}

/** What the list shows of a conversation's messages; '' = it is not in the list. */
function listPreview(db: IgDb, accountId: string, threadId: string): string {
  const row = db.queryOne<{ last_message_time: number; last_message: string }>(
    'SELECT last_message_time, last_message FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?', [accountId, threadId]);
  return row ? `${row.last_message_time}|${row.last_message}` : '';
}

/** event:messagesSynced: once per finished sync / 'Tải thêm' page (asked), only when rows were inserted (relayed to employees). */
function announceSynced(accountId: string, inserted: number, asked = false): void {
  if (inserted > 0) {
    safeEmit('event:messagesSynced', { zaloId: accountId, source: 'instagram', inserted, ...(asked ? { asked: true } : {}) } satisfies MessagesSyncedEvent);
  }
}

function countForFirstSync(accountId: string, inserted: number): void {
  if (inserted > 0) syncInserted.set(accountId, (syncInserted.get(accountId) || 0) + inserted);
}

/** Imports message rows in write batches; returns how many were new. */
async function importMessages(db: IgDb, accountId: string, messages: IgWireMessage[]): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < messages.length; i += BATCH) {
    const commit = db.beginWriteBatch();
    try {
      for (const m of messages.slice(i, i + BATCH)) {
        if (saveIgMessage(db, accountId, m, 'backfill').status === 'new') inserted++;
      }
    } finally {
      commit();
    }
    if (i + BATCH < messages.length) await igDeps().rest();
  }
  return inserted;
}

/** `backfillBatch {kind: mailbox}`: conversations (+ their newest message). */
export async function importIgMailboxBatch(
  accountId: string, data: { threads?: IgThread[]; cursor?: string; hasMore?: boolean },
): Promise<{ threads: number; inserted: number }> {
  const db = requireDb();
  ensureIgTables(db);
  const threads = Array.isArray(data?.threads) ? data.threads : [];
  const initialDone = !!igSyncState(db, accountId).initialSyncAt;
  let inserted = 0;
  const gaps: Array<{ threadId: string; sinceTs: number }> = [];
  for (let i = 0; i < threads.length; i += BATCH) {
    const commit = db.beginWriteBatch();
    try {
      for (const t of threads.slice(i, i + BATCH)) {
        const threadId = String(t?.threadId || '');
        if (!threadId) continue;
        // Newest stored message of the conversation before this page (0 = nothing stored yet). No condition on the channel (the account has one):
        // the index answers alone
        const prevNewest = Number(db.queryOne<{ ts: number | null }>(
          'SELECT MAX(timestamp) AS ts FROM messages WHERE owner_zalo_id = ? AND thread_id = ?', [accountId, threadId],
        )?.ts) || 0;
        applyIgThread(db, accountId, t, { authoritativeUnread: true });
        if (t.lastMessage) {
          const status = saveIgMessage(db, accountId, { ...(t.lastMessage as IgWireMessage), threadId }, 'backfill').status;
          if (status === 'new') {
            inserted++;
            // Messages came while Deplao was away: load back to the newest stored one. A conversation new to the machine
            // (started while away, or beyond what the first sync loaded) gets one page of recent messages.
            if (prevNewest > 0) gaps.push({ threadId, sinceTs: prevNewest });
            else if (initialDone) gaps.push({ threadId, sinceTs: 0 });
          }
        }
      }
    } finally {
      commit();
    }
    if (i + BATCH < threads.length) await igDeps().rest();
  }
  setIgSyncState(db, accountId, { mailboxAt: igDeps().now() });
  if (data?.cursor !== undefined || data?.hasMore !== undefined) {
    mailboxCursor.set(accountId, { cursor: String(data.cursor || ''), hasMore: !!data.hasMore });
  }
  emitBatchDone(accountId, 'instagram_mailbox');
  safeEmitIg('mailboxSync', accountId, { threads: threads.length, inserted, hasMore: !!data?.hasMore });
  for (const gap of gaps) queueIgGapFill(accountId, gap.threadId, gap.sinceTs);
  if (!initialDone) {
    countForFirstSync(accountId, inserted);
    startIgInitialSync(accountId);
  } else if (walking.has(accountId)) {
    countForFirstSync(accountId, inserted);
  } else {
    continueIgMailboxCatchUp(accountId, threads, data, inserted);
  }
  return { threads: threads.length, inserted };
}

/**
 * The inbox is sorted by last activity: while a page still had conversations whose newest message was missing (inserted
 * > 0), the next page may too, so it is read as well (its event comes back here), at most MAILBOX_CATCHUP_PAGES pages.
 * Message request pages and the pages "Tải tin nhắn cũ" lists itself start nothing.
 */
function continueIgMailboxCatchUp(
  accountId: string, threads: IgThread[], data: { cursor?: string; hasMore?: boolean }, inserted: number,
): void {
  if (rangeListing.has(accountId) || threads.some((t) => t?.folder === 'pending')) return;
  const pages = catchUpPages.get(accountId) ?? 0;
  if (inserted > 0 && data?.hasMore && data.cursor && pages < MAILBOX_CATCHUP_PAGES) {
    catchUpPages.set(accountId, pages + 1);
    void igDeps().rpc(accountId, 'paginateMailbox', { cursor: String(data.cursor) }, 120_000).catch((err: any) => {
      igWarn(`inbox catch-up page of ${accountId} failed: ${err?.code || err?.message || err}`);
      catchUpPages.delete(accountId);
    });
    return;
  }
  if (inserted > 0 && data?.hasMore && pages >= MAILBOX_CATCHUP_PAGES) igWarn(`inbox catch-up of ${accountId} stopped after ${pages} more pages`);
  catchUpPages.delete(accountId);
}

/** "Tải tin nhắn cũ" lists the inbox itself (igRangeSync): no catch-up from its pages meanwhile. */
export function setIgRangeListing(accountId: string, listing: boolean): void {
  if (listing) rangeListing.add(accountId);
  else rangeListing.delete(accountId);
}

/** `backfillBatch {kind: messages}` (or a paginateMessages result): one page of a conversation. */
export async function importIgMessagesBatch(
  accountId: string, data: { threadId?: string; messages?: IgWireMessage[]; cursor?: string; hasMore?: boolean },
  opts: { countForSync?: boolean } = {},
): Promise<number> {
  const db = requireDb();
  ensureIgTables(db);
  const threadId = String(data?.threadId || '');
  const messages = (Array.isArray(data?.messages) ? data.messages : []).map((m) => ({ ...m, threadId: m.threadId || threadId }));
  const before = listPreview(db, accountId, threadId);
  const inserted = await importMessages(db, accountId, messages);
  if (threadId) {
    db.run(
      `INSERT INTO ig_threads (owner_zalo_id, thread_id, history_cursor, history_has_more, history_synced_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(owner_zalo_id, thread_id) DO UPDATE SET history_cursor = excluded.history_cursor,
         history_has_more = excluded.history_has_more, history_synced_at = excluded.history_synced_at`,
      [accountId, threadId, String(data?.cursor || ''), data?.hasMore ? 1 : 0, igDeps().now(), igDeps().now()],
    );
    safeEmitIg('historyBatch', accountId, { threadId, inserted, hasMore: !!data?.hasMore });
  }
  // Older messages leave the list as it is, and most pages are older ones
  if (listPreview(db, accountId, threadId) !== before) emitBatchDone(accountId, 'instagram_history');
  // Pages of the first sync (its own fetches and their echo events) count toward its single announcement.
  if (opts.countForSync !== false && walking.has(accountId)) countForFirstSync(accountId, inserted);
  return inserted;
}

/**
 * Messages stored for one conversation. The bridge also sends every page it returns as a backfillBatch event, imported on
 * its own path, so "new rows" of one import can miss rows the event saved first: count the rows before and after instead.
 */
export function countIgThreadMessages(accountId: string, threadId: string): number {
  const row = requireDb().queryOne<{ n: number }>(
    `SELECT COUNT(*) AS n FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'instagram'`, [accountId, threadId],
  );
  return Number(row?.n) || 0;
}

/** Recent messages of one conversation (first sync, gap after a reconnect). */
async function fetchRecent(accountId: string, threadId: string): Promise<number> {
  const res: any = await igDeps().rpc(accountId, 'paginateMessages', { threadId, limit: RECENT_MESSAGES }, 120_000);
  return importIgMessagesBatch(accountId, { threadId, messages: res?.messages, cursor: res?.cursor, hasMore: res?.hasMore });
}

/**
 * Messages missed in one conversation, newest first, page after page back to the newest message stored before (sinceTs),
 * at most GAP_PAGES_MAX pages (older ones: "Tải tin nhắn cũ"). sinceTs 0 = one page of recent messages.
 */
async function fillGap(accountId: string, threadId: string, sinceTs: number): Promise<number> {
  const before = countIgThreadMessages(accountId, threadId);
  const added = () => Math.max(0, countIgThreadMessages(accountId, threadId) - before);
  let params: Record<string, any> = { threadId, limit: sinceTs > 0 ? GAP_PAGE_LIMIT : RECENT_MESSAGES };
  for (let page = 1; ; page++) {
    const res: any = await igDeps().rpc(accountId, 'paginateMessages', params, 120_000);
    const messages: IgWireMessage[] = Array.isArray(res?.messages) ? res.messages : [];
    await importIgMessagesBatch(accountId, { threadId, messages, cursor: res?.cursor, hasMore: res?.hasMore });
    if (sinceTs <= 0 || !res?.hasMore || !res?.cursor || !messages.length) return added();
    const times = messages.map((m) => activityMs(m.timestamp)).filter((n) => n > 0);
    if (!times.length || Math.min(...times) <= sinceTs) return added();
    if (page >= GAP_PAGES_MAX) {
      igWarn(`gap fill ${threadId}: stopped after ${page} pages, older missed messages remain`);
      return added();
    }
    params = { threadId, limit: GAP_PAGE_LIMIT, cursor: String(res.cursor) };
    await igDeps().pause(GAP_PAGE_PAUSE_MS);
  }
}

export function queueIgGapFill(accountId: string, threadId: string, sinceTs = 0): void {
  const queue = gapQueue.get(accountId) || new Map<string, number>();
  const prev = queue.get(threadId);
  // Two reasons to load one conversation: go back to the older boundary
  queue.set(threadId, prev === undefined ? sinceTs : prev > 0 && sinceTs > 0 ? Math.min(prev, sinceTs) : Math.max(prev, sinceTs));
  gapQueue.set(accountId, queue);
  if (gapRunning.has(accountId) || walking.has(accountId)) return;
  gapRunning.add(accountId);
  void (async () => {
    let inserted = 0;
    try {
      for (;;) {
        const pending = gapQueue.get(accountId);
        const next = pending?.entries().next().value as [string, number] | undefined;
        if (!next) break;
        pending!.delete(next[0]);
        try { inserted += await fillGap(accountId, next[0], next[1]); } catch (err: any) { igWarn(`gap fill ${next[0]} failed: ${err?.code || err?.message}`); break; }
        await igDeps().rest();
      }
    } finally {
      gapRunning.delete(accountId);
      // One announcement per catch-up run.
      announceSynced(accountId, inserted);
    }
  })();
}

/** First sync after login, in the background (one at a time per account). */
export function startIgInitialSync(accountId: string): Promise<void> {
  const running = walking.get(accountId);
  if (running) return running;
  const task = runInitialSync(accountId)
    .catch((err: any) => igWarn(`first sync of ${accountId} stopped: ${err?.code || err?.message || err}`))
    .finally(() => {
      walking.delete(accountId);
      announceSynced(accountId, syncInserted.get(accountId) || 0);
      syncInserted.delete(accountId);
      // Gaps found while the first sync ran wait for it.
      const first = gapQueue.get(accountId)?.entries().next().value as [string, number] | undefined;
      if (first) queueIgGapFill(accountId, first[0], first[1]);
    });
  walking.set(accountId, task);
  return task;
}

async function runInitialSync(accountId: string): Promise<void> {
  const progress = (phase: string, done: number, total?: number, finished = false) =>
    safeEmitIg('historySync', accountId, { phase, done, ...(total !== undefined ? { total } : {}), finished });
  // 1. Remaining inbox pages (each page also arrives as a mailbox event, imported there).
  let page = mailboxCursor.get(accountId);
  for (let n = 0; page?.hasMore && page.cursor && n < INBOX_PAGES_MAX; n++) {
    const res: any = await igDeps().rpc(accountId, 'paginateMailbox', { cursor: page.cursor }, 120_000);
    page = { cursor: String(res?.cursor || ''), hasMore: !!res?.hasMore };
    progress('inbox', n + 1);
    await igDeps().rest();
  }
  // 2. Message requests.
  let cursor = '';
  for (let n = 0; n < PENDING_PAGES_MAX; n++) {
    const res: any = await igDeps().rpc(accountId, 'paginateMailbox', { cursor, folder: 'pending' }, 120_000);
    progress('requests', n + 1);
    cursor = String(res?.cursor || '');
    if (!res?.hasMore || !cursor) break;
    await igDeps().rest();
  }
  // 3. Recent messages of the most recent conversations.
  const db = requireDb();
  const threads = db.query<{ contact_id: string }>(
    `SELECT c.contact_id FROM contacts c
     LEFT JOIN ig_threads t ON t.owner_zalo_id = c.owner_zalo_id AND t.thread_id = c.contact_id
     WHERE c.owner_zalo_id = ? AND c.channel = 'instagram' AND COALESCE(t.history_synced_at, 0) = 0
     ORDER BY c.last_message_time DESC LIMIT ?`,
    [accountId, RECENT_THREADS_MAX],
  ).map((r) => String(r.contact_id));
  let done = 0;
  for (const threadId of threads) {
    try {
      await fetchRecent(accountId, threadId);
    } catch (err: any) {
      if (err?.code === 'NOT_FOUND') continue;
      throw err;
    }
    progress('messages', ++done, threads.length);
    await igDeps().rest();
  }
  setIgSyncState(db, accountId, { initialSyncAt: igDeps().now() });
  progress('messages', done, threads.length, true);
  igLog(`first sync of ${accountId} done (${threads.length} conversations)`);
}

/** resnapshotRequired: reload the mailbox (its event imports it and queues the conversations with missing messages). */
export async function reloadIgMailbox(accountId: string): Promise<void> {
  try {
    await igDeps().rpc(accountId, 'getMailbox', {}, 120_000);
  } catch (err: any) {
    igWarn(`mailbox reload of ${accountId} failed: ${err?.code || err?.message || err}`);
  }
}

/**
 * "Tải thêm tin cũ": the page before the oldest stored message (stored cursor when the last page came from Instagram).
 * Returns the number of new rows and whether older messages remain.
 */
export async function loadOlderIgMessages(accountId: string, threadId: string, limit = RECENT_MESSAGES): Promise<{ inserted: number; hasMore: boolean }> {
  const db = requireDb();
  ensureIgTables(db);
  const oldest = db.queryOne<{ msg_id: string; timestamp: number }>(
    `SELECT msg_id, timestamp FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id LIKE 'mid.%' ORDER BY timestamp ASC LIMIT 1`,
    [accountId, threadId],
  );
  const row = igThreadRow(db, accountId, threadId);
  if (row && !Number(row.history_has_more) && Number(row.history_synced_at) > 0 && oldest) return { inserted: 0, hasMore: false };
  const params: Record<string, any> = { threadId, limit };
  if (oldest?.msg_id) params.beforeMessageId = oldest.msg_id;
  else if (row?.history_cursor) params.cursor = row.history_cursor;
  const res: any = await igDeps().rpc(accountId, 'paginateMessages', params, 120_000);
  const inserted = await importIgMessagesBatch(
    accountId, { threadId, messages: res?.messages, cursor: res?.cursor, hasMore: res?.hasMore }, { countForSync: false },
  );
  announceSynced(accountId, inserted, true);
  return { inserted, hasMore: !!res?.hasMore };
}

/** Tests. */
export function resetIgHistoryForTests(): void {
  walking.clear();
  gapQueue.clear();
  gapRunning.clear();
  mailboxCursor.clear();
  syncInserted.clear();
  catchUpPages.clear();
  rangeListing.clear();
}
