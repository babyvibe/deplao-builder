/**
 * Brings what the live line does not bring by itself. While a Page is connected, one after the other:
 *  1. the chat list: every chat the first time, with its newest message only; again only after the server forgot the
 *     place reached, and then no further back than what was known before;
 *  2. what is missing behind a known time (gap_at): the messages that came in between, oldest first;
 *  3. which chats came from an ad (fbpAdChats);
 *  4. slowly, a first page of messages of the most recent chats nobody opened yet, then the numbers of the ads.
 * A chat the user opens does not wait for any of this (openFbpThread). Messages missed during an ordinary interruption
 * need none of it either: the server pushes them after the sign-in.
 *
 * All of this is slow on purpose and one Page at a time (fbpTurn): steps 1, 2 and the first messages run first for the
 * recent conversations of every Page (the newest 100, written in during the last one to two days), then the rest
 * follows with long random pauses.
 *
 * Every page is stored by the line's own batch before the request resolves, so the marks here only move over stored data.
 */
import type { FbpSyncProgress } from '../../../models/facebookPage';
import { notCommentChatSql } from '../../../shared/chat/commentChat';
import { FBP_CHANNEL, fbpPageId } from '../../../shared/facebookPage/ids';
import { ensureFbpTables, fbpListState, fbpThread, saveFbpListState, saveFbpThread } from '../accounts/fbpTables';
import { refreshFbpProfile } from '../contacts/fbpProfiles';
import { fbpDeps, fbpLog, fbpWarn, reasonOf, requireDb, safeEmitFbp } from '../fbpDeps';
import { recountUnread } from '../ingest/fbpStore';
import type { MessagePage } from '../line/PageLine';
import { readEvents } from '../line/pageEvents';
import { askAdNumbers, markAdChats } from './fbpAdChats';
import { FBP_RECENT_CHATS, FbpTurn, fbpRecentSince, resetFbpTurnsForTests } from './fbpTurn';

/** Chats filled in the background: the most recent ones, whoever opens an older chat loads it then. */
const FILL_CHATS = 300;
/** Pages of missing messages per chat and run (about 20 each): the rest waits for the next run. */
const GAP_PAGES = 50;
/** A page of the chat list that stays out this often (over several runs) is taken for the end of it. */
const SILENT_PAGES = 3;

interface Run {
  stopped: boolean;
  turn: FbpTurn;
  /** Conversations of the chat list read so far. */
  listed: number;
  /** Older conversations belong to the slow part. */
  since: number;
}
const runs = new Map<string, Run>();

/** Starts over with whatever is still missing. Call when the line is live. */
export function startFbpHistory(accountId: string): Promise<void> {
  stopFbpHistory(accountId);
  const run: Run = { stopped: false, turn: new FbpTurn(accountId, 'recent'), listed: 0, since: fbpRecentSince(fbpDeps().now()) };
  runs.set(accountId, run);
  return work(accountId, run)
    .catch((err) => { if (!run.stopped) fbpWarn(`history stopped: ${reasonOf(err)}`); })
    .finally(() => { run.turn.close(); if (runs.get(accountId) === run) runs.delete(accountId); });
}

export function stopFbpHistory(accountId: string): void {
  const run = runs.get(accountId);
  if (run) { run.stopped = true; run.turn.close(); }
  runs.delete(accountId);
}

async function work(accountId: string, run: Run): Promise<void> {
  ensureFbpTables(requireDb());
  await run.turn.take();
  if (run.stopped) return;
  // The recent conversations
  await readList(accountId, run);
  await fillGaps(accountId, run);
  await askNames(accountId, run);
  if (run.stopped) return;
  await fbpDeps().settled();
  await fillChats(accountId, run);
  // Everything else
  await run.turn.slowDown();
  if (run.stopped) return;
  await readList(accountId, run);
  await fillGaps(accountId, run);
  await askNames(accountId, run);
  if (run.stopped) return;
  await markAdChats(accountId, { get stopped() { return run.stopped; }, rest: (from, to) => run.turn.rest(from, to) });
  await fillChats(accountId, run);
  await askAdNumbers(accountId, { get stopped() { return run.stopped; }, rest: (from, to) => run.turn.rest(from, to) });
}

/** In the recent part only the recent conversations are taken, in the slow part all that are left. */
function dueNow<T>(accountId: string, run: Run, chats: T[], idOf: (chat: T) => string): T[] {
  if (run.turn.tier === 'slow') return chats;
  const recent = new Set(requireDb().query<{ contact_id: string; last_message_time: number }>(
    `SELECT contact_id, last_message_time FROM contacts WHERE owner_zalo_id = ? AND channel = '${FBP_CHANNEL}' AND ${notCommentChatSql()}
     ORDER BY last_message_time DESC LIMIT ${FBP_RECENT_CHATS}`, [accountId],
  ).filter((c) => Number(c.last_message_time) >= run.since).map((c) => String(c.contact_id)));
  return chats.filter((chat) => recent.has(idOf(chat)));
}

/** Chats that came without a name (it usually arrives with them). */
async function askNames(accountId: string, run: Run): Promise<void> {
  const chats = requireDb().query<{ contact_id: string }>(
    `SELECT contact_id FROM contacts WHERE owner_zalo_id = ? AND channel = '${FBP_CHANNEL}' AND ${notCommentChatSql()} AND display_name = contact_id
     ORDER BY last_message_time DESC LIMIT 100`, [accountId],
  );
  for (const chat of dueNow(accountId, run, chats, (c) => String(c.contact_id))) {
    if (run.stopped) return;
    await refreshFbpProfile(accountId, String(chat.contact_id));
    await run.turn.rest(900, 2600);
  }
}

const progress = (accountId: string, data: FbpSyncProgress): void => safeEmitFbp('sync', accountId, data);
// ─── 1. The chat list ───────────────────────────────────────────────────────

async function readList(accountId: string, run: Run): Promise<void> {
  const db = requireDb();
  let list = fbpListState(db, accountId);
  while (list && !run.stopped) {
    // Further down than the recent conversations: the slow part goes on from here
    if (run.turn.tier !== 'slow' && list.mark
      && (list.mark.at < run.since || (list.kind === 'first' ? countChats(accountId) : run.listed) >= FBP_RECENT_CHATS)) return;
    const line = fbpDeps().line(accountId);
    const page = await line.loadThreads(list.mark).catch((err) => {
      if (!line.isOpen || run.stopped) throw err;
      fbpWarn(`a page of the chat list stayed out: ${reasonOf(err)}`);
      return null;
    });
    if (run.stopped) return;
    if (page) {
      run.listed += page.threads.length;
      const oldest = Math.min(...page.threads.map((t) => t.at));
      const end = !page.next || (list.kind === 'again' && oldest <= list.since);
      list = end ? null : { kind: list.kind, mark: page.next, since: list.since };
    } else {
      const silent: number = (list.silent || 0) + 1;
      list = silent < SILENT_PAGES ? { ...list, silent } : null;
    }
    saveFbpListState(db, accountId, list, list ? 0 : fbpDeps().now());
    progress(accountId, { phase: 'list', done: run.listed, finished: !list });
    if (!list) { fbpLog(`chat list of ${accountId} read (${run.listed})`); return; }
    await run.turn.rest(1200, 3500);
  }
}

const countChats = (accountId: string): number => Number(requireDb().queryOne<{ n: number }>(
  `SELECT COUNT(*) AS n FROM contacts WHERE owner_zalo_id = ? AND channel = '${FBP_CHANNEL}' AND ${notCommentChatSql()}`, [accountId],
)?.n) || 0;

// ─── 2. What is missing ─────────────────────────────────────────────────────

async function fillGaps(accountId: string, run: Run): Promise<void> {
  const db = requireDb();
  const chats = db.query<{ thread_id: string }>(
    `SELECT t.thread_id FROM fbp_threads t LEFT JOIN contacts c ON c.owner_zalo_id = t.owner_zalo_id AND c.contact_id = t.thread_id
     WHERE t.owner_zalo_id = ? AND t.gap_at > 0 ORDER BY c.last_message_time DESC`, [accountId],
  );
  const due = dueNow(accountId, run, chats, (c) => String(c.thread_id));
  let done = 0;
  for (const chat of due) {
    if (run.stopped) return;
    await fillGap(accountId, String(chat.thread_id), run);
    progress(accountId, { phase: 'missed', done: ++done, total: due.length, finished: done === due.length });
  }
}

async function fillGap(accountId: string, threadId: string, run: Run): Promise<void> {
  const db = requireDb();
  for (let pages = 0; pages < GAP_PAGES && !run.stopped; pages++) {
    const { gapAt } = fbpThread(db, accountId, threadId);
    if (!gapAt) return;
    const line = fbpDeps().line(accountId);
    let page: MessagePage;
    try {
      page = await line.loadMessages(threadId, { at: gapAt, newer: true });
    } catch (err) {
      if (!line.isOpen) throw err;
      fbpWarn(`missing messages of a chat could not be loaded: ${reasonOf(err)}`);
      return; // its mark stays: the next run tries again
    }
    const newest = Math.max(0, ...messageTimes(accountId, page));
    saveFbpThread(db, accountId, threadId, { gapAt: page.more && newest > gapAt ? newest : 0 });
    await run.turn.rest(900, 2600);
  }
}

/** When the messages of a page were written. */
export const messageTimes = (accountId: string, page: MessagePage): number[] =>
  readEvents(fbpPageId(accountId), page.calls).filter((e) => e.kind === 'message' && e.at > 0).map((e) => e.at);

// ─── 4. First messages of the recent chats ──────────────────────────────────

async function fillChats(accountId: string, run: Run): Promise<void> {
  const chats = requireDb().query<{ contact_id: string }>(
    `SELECT c.contact_id FROM (SELECT owner_zalo_id, contact_id, last_message_time FROM contacts
       WHERE owner_zalo_id = ? AND channel = '${FBP_CHANNEL}' AND ${notCommentChatSql()} ORDER BY last_message_time DESC LIMIT ${FILL_CHATS}) c
     LEFT JOIN fbp_threads t ON t.owner_zalo_id = c.owner_zalo_id AND t.thread_id = c.contact_id
     WHERE COALESCE(t.loaded, 0) = 0 ORDER BY c.last_message_time DESC`, [accountId],
  );
  const due = dueNow(accountId, run, chats, (c) => String(c.contact_id));
  let done = 0;
  for (const chat of due) {
    if (run.stopped) return;
    const line = fbpDeps().line(accountId);
    try {
      await openFbpThread(accountId, String(chat.contact_id));
    } catch (err) {
      if (!line.isOpen) throw err;
      fbpWarn(`first messages of a chat could not be loaded: ${reasonOf(err)}`);
    }
    progress(accountId, { phase: 'messages', done: ++done, total: due.length, finished: done === due.length });
    await run.turn.rest(2500, 7500);
  }
}

// ─── One chat, on request ───────────────────────────────────────────────────

export interface FbpLoadResult {
  /** Messages Deplao did not have. */
  inserted: number;
  hasMore: boolean;
}

const countMessages = (accountId: string, threadId: string): number => Number(requireDb().queryOne<{ n: number }>(
  `SELECT COUNT(*) AS n FROM messages WHERE owner_zalo_id = ? AND thread_id = ?`, [accountId, threadId],
)?.n) || 0;

/** Asks for messages of a chat and counts what is new: they are stored by the time the answer is here. */
export async function loadFbpPage(accountId: string, threadId: string, at: number): Promise<MessagePage & { inserted: number }> {
  const before = countMessages(accountId, threadId);
  const page = await fbpDeps().line(accountId).loadMessages(threadId, { at });
  return { ...page, inserted: Math.max(0, countMessages(accountId, threadId) - before) };
}

/** The newest page of a chat. Any time in the future will do as a start. */
export const loadNewestFbpPage = (accountId: string, threadId: string): Promise<MessagePage & { inserted: number }> =>
  loadFbpPage(accountId, threadId, fbpDeps().serverNow(accountId) + 60_000);

const opening = new Map<string, Promise<FbpLoadResult>>();

/** A chat is opened: its newest messages, once. Later openings ask nothing, the live line keeps it current. */
export function openFbpThread(accountId: string, threadId: string): Promise<FbpLoadResult> {
  const db = requireDb();
  ensureFbpTables(db);
  const state = fbpThread(db, accountId, threadId);
  if (state.loaded && !state.gapAt) return Promise.resolve({ inserted: 0, hasMore: state.hasOlder });
  const key = `${accountId}|${threadId}`;
  let running = opening.get(key);
  if (!running) {
    running = loadNewestFbpPage(accountId, threadId).then((page) => {
      saveFbpThread(db, accountId, threadId, { loaded: true, ...(state.loaded ? {} : { hasOlder: page.more }) });
      if (!state.loaded) recountUnread(accountId, threadId);
      return { inserted: page.inserted, hasMore: state.loaded ? state.hasOlder : page.more };
    }).finally(() => opening.delete(key));
    opening.set(key, running);
  }
  return running;
}

/** Scrolled to the top: the page before the oldest message stored here. */
export async function loadOlderFbpMessages(accountId: string, threadId: string): Promise<FbpLoadResult> {
  // The chat was opened a moment ago: that page may be the one asked for.
  const opened = await opening.get(`${accountId}|${threadId}`);
  if (opened?.inserted) return opened;
  const db = requireDb();
  ensureFbpTables(db);
  const oldest = Number(db.queryOne<{ ts: number | null }>(
    `SELECT MIN(timestamp) AS ts FROM messages WHERE owner_zalo_id = ? AND thread_id = ?`, [accountId, threadId],
  )?.ts) || 0;
  if (!oldest) return openFbpThread(accountId, threadId);
  if (!fbpThread(db, accountId, threadId).hasOlder) return { inserted: 0, hasMore: false };
  // The time asked for is left out, and several messages may share one: ask from just behind it.
  const page = await loadFbpPage(accountId, threadId, oldest + 1);
  const hasMore = page.more && Math.min(oldest, ...messageTimes(accountId, page)) < oldest;
  saveFbpThread(db, accountId, threadId, { loaded: true, hasOlder: hasMore });
  return { inserted: page.inserted, hasMore };
}

export function resetFbpHistoryForTests(): void {
  for (const accountId of [...runs.keys()]) stopFbpHistory(accountId);
  opening.clear();
  resetFbpTurnsForTests();
}
