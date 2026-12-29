/**
 * Stores what the Page line brings in the shared contacts / messages tables (channel 'facebook_page').
 *
 * One batch = one transaction, with the place reached (cursor) inside: either all of it is stored and the next sign-in
 * goes on behind it, or nothing is and the server sends it again. The rest of the app hears about it after the commit.
 *
 * A message is news when Facebook says it just happened (`fresh`, also what came while the line was down), or when it
 * turns up in a page behind the time Deplao knew everything up to (`missed`, only after the server forgot the place
 * reached). News counts as unread and is announced. Everything else (first list, older pages) is stored in silence.
 */
import type { FbpContact, FbpEvent, FbpMessage, FbpThread } from '../../../models/facebookPage';
import { UNKNOWN_AD } from '../../../shared/chat/adChat';
import { FBP_CHANNEL, FBP_ENTRY, fbpPageId } from '../../../shared/facebookPage/ids';
import { sourceEntryOf } from '../../../shared/facebookPage/messageSource';
import { tr } from '../../../shared/i18n';
import { ensureFbpTables, fbpListState, fbpThread, saveFbpCursors, saveFbpThread } from '../accounts/fbpTables';
import { takePersonDetails } from '../contacts/fbpPerson';
import { announceFbpProfile, refreshFbpProfile, saveFbpProfile } from '../contacts/fbpProfiles';
import type { MessagesSyncedEvent } from '../../../shared/chat/messagesSynced';
import { fbpDeps, fbpLog, fbpWarn, reasonOf, requireDb, safeEmit, safeEmitFbp, type FbpDb } from '../fbpDeps';
import type { BatchSource, LineBatch } from '../line/PageLine';
import type { LineCall } from '../line/lightspeed';
import { isEmptyMessage, readEvents, shapeOfMessage } from '../line/pageEvents';
import { queueFbpDownloads } from '../media/fbpMedia';
import { addFbpAds, askAdNumberSoon, tellFbpAds } from './fbpAds';
import { NO_REACTIONS, mapFbpMessage, readReactions, setReaction, type FbpRow } from './fbpMessageMap';

/** News older than this is stored and counted, not announced: the time to answer it is over anyway. */
const NEWS_MAX_AGE_MS = 24 * 3_600_000;
/** News that got here later than this makes no sound. */
const LATE_MS = 60_000;

interface Chat {
  /** The conversation was in Deplao before this batch. */
  known: boolean;
  /** Its row exists by now. */
  created: boolean;
  name: string;
  /** Newest message stored before this batch (0 = none). */
  newest: number;
  /** The Page has read up to here, including what this batch says. */
  readAt: number;
  savedReadAt: number;
  cannotReply: boolean;
  gapAt: number;
}

interface Ctx {
  db: FbpDb;
  accountId: string;
  from: BatchSource;
  /** Facebook's time. */
  now: number;
  /** Everything up to here was known before the list was read again (0 = first time). */
  since: number;
  chats: Map<string, Chat>;
  contacts: Map<string, FbpContact>;
  threads: Map<string, FbpThread>;
  /** Chats that came from an ad, with the numbers of the ads this batch knows. */
  ads: Map<string, string[]>;
  /** Announcements: they go out after the commit. */
  after: Array<() => void>;
  inserted: number;
  /** Something changed that no announcement tells: the conversation list has to be read again. */
  silent: boolean;
}

interface StoredRow {
  id: number;
  thread_id: string;
  sender_id: string;
  content: string;
  msg_type: string;
  timestamp: number;
  is_sent: number;
  is_recalled: number;
  attachments: string;
  reactions: string;
}

const context = (db: FbpDb, accountId: string, from: BatchSource): Ctx => ({
  db, accountId, from, now: fbpDeps().serverNow(accountId), since: fbpListState(db, accountId)?.since || 0,
  chats: new Map(), contacts: new Map(), threads: new Map(), ads: new Map(), after: [], inserted: 0, silent: false,
});

/** The disk or the database itself fails: nothing of the batch may count as stored. */
const isDbDown = (err: any): boolean =>
  /^SQLITE_(BUSY|LOCKED|FULL|IOERR|CORRUPT|CANTOPEN|READONLY|NOTADB|NOMEM|PROTOCOL)/.test(String(err?.code || ''));

/** One entry nobody could foresee must not hold up the ones around it. */
export function each<T>(what: string, list: Iterable<T>, work: (item: T) => void): void {
  for (const item of list) {
    try { work(item); } catch (err) {
      if (isDbDown(err)) throw err;
      fbpWarn(`${what} skipped: ${reasonOf(err)}`);
    }
  }
}

export interface IngestResult {
  /** Messages Deplao did not have. */
  inserted: number;
}

export function ingestBatch(accountId: string, batch: LineBatch): IngestResult {
  const events = readEvents(fbpPageId(accountId), batch.calls);
  if (!events.length && !batch.cursors) return { inserted: 0 };
  const db = requireDb();
  ensureFbpTables(db);
  const c = context(db, accountId, batch.from);
  db.transaction(() => {
    saveFbpCursors(db, accountId, batch.cursors, c.now);
    for (const e of events) {
      if (e.kind === 'contact') c.contacts.set(e.threadId, e);
      else if (e.kind === 'thread') c.threads.set(e.threadId, e);
      else if (e.kind === 'ad') cameFromAd(c, e.threadId, e.adIds);
    }
    each('entry', events, (e) => takeEvent(c, e));
    each('chat', c.threads.values(), (t) => takeThread(c, t));
    each('contact', c.contacts.values(), (p) => takeContact(c, p));
    each('ad', c.ads, ([threadId, adIds]) => takeAd(c, threadId, adIds));
  });
  settle(c);
  noteEmpty(events, batch.calls);
  return { inserted: c.inserted };
}

/** Some messages of customers arrive without anything to show, and nobody knows why yet: the log keeps what the first ones were made of. */
const EMPTY_NOTED = 30;
let emptyNoted = 0;

function noteEmpty(events: FbpEvent[], calls: LineCall[]): void {
  for (const e of events) {
    if (e.kind !== 'message' || e.fromPage || e.pressed || !isEmptyMessage(e) || emptyNoted >= EMPTY_NOTED) continue;
    emptyNoted++;
    fbpLog(`message without content: ${shapeOfMessage(calls, e.messageId)}`);
  }
}

/** After the commit: tells the rest of the app. */
function settle(c: Ctx): void {
  for (const run of c.after) run();
  if (c.silent) refreshListSoon(c.accountId, c.inserted);
}

function takeEvent(c: Ctx, e: FbpEvent): void {
  switch (e.kind) {
    case 'message': takeMessage(c, e); return;
    case 'unsend': recall(c, e.messageId); return;
    case 'reaction': takeReaction(c, e.messageId, e.fromPage ? c.accountId : e.senderId, e.reaction); return;
    case 'delivery': if (!e.fromPage) takeReceipt(c, e.threadId, e.upTo, 0); return;
    case 'read':
      if (e.fromPage) moveReadMark(c, e.threadId, e.upTo);
      else takeReceipt(c, e.threadId, e.upTo, e.upTo);
  }
}

// ─── Chats ──────────────────────────────────────────────────────────────────

function chatOf(c: Ctx, threadId: string): Chat {
  let chat = c.chats.get(threadId);
  if (chat) return chat;
  const contact = c.db.queryOne<{ display_name: string }>(
    `SELECT display_name FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [c.accountId, threadId],
  );
  const state = fbpThread(c.db, c.accountId, threadId);
  chat = {
    known: !!contact, created: !!contact, name: contact?.display_name || '',
    newest: Number(c.db.queryOne<{ ts: number | null }>(
      `SELECT MAX(timestamp) AS ts FROM messages WHERE owner_zalo_id = ? AND thread_id = ?`, [c.accountId, threadId],
    )?.ts) || 0,
    readAt: Math.max(state.readAt, c.threads.get(threadId)?.readAt || 0), savedReadAt: state.readAt,
    cannotReply: state.cannotReply, gapAt: state.gapAt,
  };
  c.chats.set(threadId, chat);
  return chat;
}

/** The conversation row: preview and time only move forward. */
function saveConversation(c: Ctx, threadId: string, chat: Chat, preview: string, at: number, unread: number): void {
  const person = c.contacts.get(threadId);
  const name = person?.name || chat.name || threadId;
  c.db.run(
    `INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, is_friend, contact_type, unread_count, last_message,
       last_message_time, channel)
     VALUES (?, ?, ?, ?, 0, 'user', ?, ?, ?, '${FBP_CHANNEL}')
     ON CONFLICT(owner_zalo_id, contact_id) DO UPDATE SET
       last_message = CASE WHEN excluded.last_message_time >= COALESCE(contacts.last_message_time, 0) THEN excluded.last_message ELSE contacts.last_message END,
       last_message_time = MAX(excluded.last_message_time, COALESCE(contacts.last_message_time, 0)),
       unread_count = COALESCE(contacts.unread_count, 0) + excluded.unread_count, channel = excluded.channel`,
    [c.accountId, threadId, name, person?.picture || c.threads.get(threadId)?.picture || '', unread, preview.slice(0, 200), at],
  );
  if (!chat.created) {
    chat.created = true;
    takePersonDetails(c.db, c.accountId, threadId);
    chat.name = name;
    c.silent = true;
    // A chat that was deleted here and comes back: older messages can be loaded again.
    saveFbpThread(c.db, c.accountId, threadId, { hasOlder: true });
    if (name === threadId) c.after.push(() => { void refreshFbpProfile(c.accountId, threadId); });
  }
}

function takeThread(c: Ctx, t: FbpThread): void {
  const chat = chatOf(c, t.threadId);
  if (!chat.created) saveConversation(c, t.threadId, chat, t.snippet, t.at, 0);
  if (t.cannotReply !== chat.cannotReply) saveFbpThread(c.db, c.accountId, t.threadId, { cannotReply: t.cannotReply });
  moveReadMark(c, t.threadId, t.readAt);
}

const cameFromAd = (c: Ctx, threadId: string, adIds: string[] = []): void => { c.ads.set(threadId, [...(c.ads.get(threadId) ?? []), ...adIds]); };

/** More rows than this at once: the screens read the list again. */
const TELL_ADS = 5;

function takeAd(c: Ctx, threadId: string, found: string[]): void {
  const adIds = addFbpAds(c.db, c.accountId, threadId, found);
  if (!adIds) return;
  if (c.ads.size > TELL_ADS) c.silent = true;
  else c.after.push(() => tellFbpAds(c.accountId, threadId, adIds));
  if (c.from === 'live' && adIds === UNKNOWN_AD) c.after.push(() => askAdNumberSoon(c.accountId, threadId));
}

function takeContact(c: Ctx, p: FbpContact): void {
  const person = { id: p.threadId, name: p.name, picture: p.picture };
  if (saveFbpProfile(c.db, c.accountId, person)) c.after.push(() => announceFbpProfile(c.accountId, person));
}

/**
 * The Page read the chat somewhere: what is newer than the mark stays unread, never more than before. "Marked unread" is
 * Deplao's own and only goes when the chat is read here (services/chat/unread/markedUnread): the table keeps it at one.
 */
function moveReadMark(c: Ctx, threadId: string, upTo: number): void {
  const chat = chatOf(c, threadId);
  if (upTo <= chat.savedReadAt) return;
  chat.savedReadAt = upTo;
  chat.readAt = Math.max(chat.readAt, upTo);
  saveFbpThread(c.db, c.accountId, threadId, { readAt: upTo });
  const before = unreadOf(c.db, c.accountId, threadId);
  if (!before) return;
  c.db.run(`UPDATE contacts SET unread_count = ? WHERE owner_zalo_id = ? AND contact_id = ?`,
    [Math.min(before, countNewer(c.db, c.accountId, threadId, upTo)), c.accountId, threadId]);
  if (unreadOf(c.db, c.accountId, threadId) !== before) tellUnread(c, threadId);
}

const unreadOf = (db: FbpDb, accountId: string, threadId: string): number => Number(db.queryOne<{ n: number }>(
  `SELECT unread_count AS n FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId],
)?.n) || 0;

const countNewer = (db: FbpDb, accountId: string, threadId: string, than: number): number => Number(db.queryOne<{ n: number }>(
  `SELECT COUNT(*) AS n FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND timestamp > ? AND is_sent = 0
     AND msg_type NOT IN ('system', 'recalled')`, [accountId, threadId, than],
)?.n) || 0;

/** The count as it is stored, for the screens that show one ("read_progress": it only went down). */
function tellUnread(c: Ctx, threadId: string): void {
  const unread = unreadOf(c.db, c.accountId, threadId);
  c.after.push(() => safeEmit('db:unreadChanged', { zaloId: c.accountId, contactId: threadId, unread, source: 'read_progress' }));
}

/** The list brings only the newest message of a chat, so its unread count starts as one: the first page of messages tells. */
export function recountUnread(accountId: string, threadId: string): void {
  const db = requireDb();
  const before = unreadOf(db, accountId, threadId);
  if (!before) return;
  const unread = Math.max(1, countNewer(db, accountId, threadId, fbpThread(db, accountId, threadId).readAt));
  if (unread === before) return;
  db.run(`UPDATE contacts SET unread_count = ? WHERE owner_zalo_id = ? AND contact_id = ?`, [unread, accountId, threadId]);
  refreshListSoon(accountId);
}

// ─── Messages ───────────────────────────────────────────────────────────────

const findRow = (c: Ctx, messageId: string): StoredRow | null => c.db.queryOne<StoredRow>(
  `SELECT id, thread_id, sender_id, content, msg_type, timestamp, is_sent, is_recalled, attachments, reactions FROM messages
   WHERE owner_zalo_id = ? AND msg_id = ? AND channel = '${FBP_CHANNEL}'`, [c.accountId, messageId],
) ?? null;

/** A page shows a message Deplao should have had: it came while the place reached was lost. Remembers from where to look. */
function isMissed(c: Ctx, m: FbpMessage, chat: Chat): boolean {
  if (m.fresh) return false;
  if (c.from === 'history') return chat.gapAt > 0 && m.at > chat.gapAt;
  const since = chat.newest || c.since;
  if (!since || m.at <= since) return false;
  if (!chat.gapAt || since < chat.gapAt) {
    chat.gapAt = since;
    saveFbpThread(c.db, c.accountId, m.threadId, { gapAt: since });
  }
  return true;
}

function takeMessage(c: Ctx, message: FbpMessage): void {
  const m = message.at ? message : { ...message, at: c.now };
  const row = findRow(c, m.messageId);
  const mapped = mapFbpMessage(m, m.replyTo ? findRow(c, m.replyTo.messageId) : null);
  if (m.system && sourceEntryOf(mapped.attachments)?.kind === 'ad') cameFromAd(c, m.threadId);
  if (row) { refreshRow(c, message, row, mapped); return; }

  const chat = chatOf(c, m.threadId);
  const missed = isMissed(c, m, chat);
  const gone = !!m.unsent;
  const preview = gone ? tr('↩ Tin nhắn đã thu hồi') : mapped.preview;
  c.db.run(
    `INSERT INTO messages (msg_id, cli_msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent,
       attachments, reactions, status, channel, reply_to_id, quote_data, is_recalled)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, '${FBP_CHANNEL}', ?, ?, ?)`,
    [m.messageId, m.clientId || null, c.accountId, m.threadId, m.system ? 'system' : m.senderId, gone ? '' : mapped.content,
      gone ? 'recalled' : mapped.msgType, m.at, m.fromPage ? 1 : 0, gone ? '[]' : JSON.stringify(mapped.attachments), NO_REACTIONS,
      gone ? 'recalled' : m.fromPage ? 'sent' : 'received', mapped.replyToId, mapped.quoteData, gone ? 1 : 0],
  );
  c.inserted++;
  const unread = !m.fromPage && !m.system && !gone && m.at > chat.readAt && (m.fresh || missed || !chat.known);
  saveConversation(c, m.threadId, chat, preview, m.at, unread ? 1 : 0);
  if (!(m.fresh || missed) || gone || c.now - m.at > NEWS_MAX_AGE_MS) { c.silent = true; return; }
  c.after.push(() => {
    announce(c, m, mapped, { quiet: m.fromPage || missed || c.now - m.at > LATE_MS });
    if (c.from !== 'sent') queueFbpDownloads(c.accountId, m.threadId, m.messageId, mapped.attachments);
  });
  // The Page read it elsewhere before it got here: the screens counted it with the announcement.
  if (!unread && !m.fromPage && !m.system) tellUnread(c, m.threadId);
}

function announce(c: Ctx, m: FbpMessage, mapped: FbpRow, { quiet }: { quiet: boolean }): void {
  safeEmit('event:message', {
    zaloId: c.accountId,
    channel: FBP_CHANNEL,
    message: {
      channel: FBP_CHANNEL, type: 0, threadId: m.threadId, isSelf: m.fromPage, _silentNotification: quiet,
      data: {
        uidFrom: m.system ? 'system' : m.senderId, idTo: m.threadId, msgId: m.messageId, ...(m.clientId ? { cliMsgId: m.clientId } : {}),
        content: mapped.content, preview: mapped.preview, msgType: mapped.msgType, channel: FBP_CHANNEL, ts: String(m.at),
        dName: m.fromPage || m.system ? '' : c.contacts.get(m.threadId)?.name || c.chats.get(m.threadId)?.name || '',
        ...(mapped.replyToId ? { replyToId: mapped.replyToId, quoteData: mapped.quoteData } : {}),
        attachments: mapped.attachments,
      },
    },
  });
}

const parseList = (raw: string): any[] => { try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const linkEnd = (list: any[]): number => Math.max(0, ...list.map((a) => Number(a?.urlExpiresAt) || 0));
const isHidden = (list: any[]): boolean => list.some((a) => a?.type === FBP_ENTRY.unavailable);
/** A line of Facebook got its link: those stored before Deplao read links have none. */
const gotLink = (old: any[], next: any[]): boolean => !!sourceEntryOf(next)?.url && !sourceEntryOf(old)?.url;

/** The same message again (a page of history, a second look): what it knows better replaces what is stored. */
function refreshRow(c: Ctx, m: FbpMessage, row: StoredRow, mapped: FbpRow): void {
  if (Number(row.is_recalled)) return;
  if (m.unsent) { recall(c, m.messageId); return; }
  const old = parseList(row.attachments);
  const next = mapped.attachments;
  const better = linkEnd(next) > linkEnd(old) || (next.length > 0 && !old.length) || (isHidden(old) && !isHidden(next)) || gotLink(old, next);
  // Messages sent from here carry this computer's idea of the time until Facebook's own is known.
  const at = Number(row.is_sent) === 1 && m.at ? m.at : Number(row.timestamp);
  if (!better && at === Number(row.timestamp)) return;
  if (!better) { c.db.run(`UPDATE messages SET timestamp = ? WHERE id = ?`, [at, row.id]); return; }
  c.db.run(
    `UPDATE messages SET timestamp = ?, content = ?, msg_type = ?, attachments = ?, media_expired = 0 WHERE id = ?`,
    [at, mapped.content || row.content, mapped.msgType, JSON.stringify(next), row.id],
  );
  c.after.push(() => safeEmitFbp('mediaRefreshed', c.accountId, { threadId: row.thread_id, msgId: m.messageId, attachments: next }));
}

/** Unsent by the customer or the Page: the text stays readable here, marked as recalled. */
function recall(c: Ctx, messageId: string): void {
  const row = findRow(c, messageId);
  if (!row || Number(row.is_recalled)) return;
  c.db.run(
    `UPDATE messages SET msg_type = 'recalled', status = 'recalled', is_recalled = 1, recalled_content = ?, recalled_msg_type = ? WHERE id = ?`,
    [row.content || null, row.msg_type, row.id],
  );
  const threadId = String(row.thread_id);
  c.after.push(() => safeEmit('event:messagesDeleted', { zaloId: c.accountId, messageIds: [messageId], threadId }));
  const newest = c.db.queryOne<{ id: number }>(
    `SELECT id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC, id DESC LIMIT 1`, [c.accountId, threadId],
  );
  if (newest?.id !== row.id) return;
  const lastMessage = tr('↩ Tin nhắn đã thu hồi');
  c.db.run(`UPDATE contacts SET last_message = ? WHERE owner_zalo_id = ? AND contact_id = ?`, [lastMessage, c.accountId, threadId]);
  c.after.push(() => safeEmit('event:contactPreview', { zaloId: c.accountId, contactId: threadId, lastMessage }));
}

function takeReaction(c: Ctx, messageId: string, userId: string, emoji: string): void {
  const row = findRow(c, messageId);
  if (!row || !userId) return;
  const reactions = readReactions(row.reactions);
  const before = JSON.stringify(reactions);
  setReaction(reactions, userId, emoji);
  const next = JSON.stringify(reactions);
  if (next === before) return;
  c.db.run(`UPDATE messages SET reactions = ? WHERE id = ?`, [next, row.id]);
  c.after.push(() => safeEmit('event:telegramReaction', {
    zaloId: c.accountId, threadId: String(row.thread_id), msgId: messageId, reactions, channel: FBP_CHANNEL,
  }));
}

/** How far the customer got the Page's messages, and how far they saw them. */
function takeReceipt(c: Ctx, threadId: string, delivered: number, read: number): void {
  const row = c.db.queryOne<{ d: number; r: number }>(
    `SELECT COALESCE(peer_delivered_ts, 0) AS d, COALESCE(peer_read_ts, 0) AS r FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`,
    [c.accountId, threadId],
  );
  if (!row) return;
  const deliveredTs = Math.max(Number(row.d), delivered);
  const readTs = Math.max(Number(row.r), read);
  if (deliveredTs === Number(row.d) && readTs === Number(row.r)) return;
  c.db.run(`UPDATE contacts SET peer_delivered_ts = ?, peer_read_ts = ? WHERE owner_zalo_id = ? AND contact_id = ?`, [deliveredTs, readTs, c.accountId, threadId]);
  const seen = readTs > Number(row.r) ? c.db.queryOne<{ msg_id: string }>(
    `SELECT msg_id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND is_sent = 1 AND timestamp <= ? ORDER BY timestamp DESC LIMIT 1`,
    [c.accountId, threadId, readTs],
  ) : null;
  c.after.push(() => {
    safeEmit('event:receipt', { zaloId: c.accountId, threadId, deliveredTs, readTs, readMaxId: 0 });
    if (seen) safeEmit('event:seen', { zaloId: c.accountId, threadId, msgId: seen.msg_id, userId: threadId, channel: FBP_CHANNEL });
  });
}

// ─── What Deplao itself did ─────────────────────────────────────────────────

/** A change made here (sent message, own reaction), stored the same way as one that comes in. */
function own(accountId: string, work: (c: Ctx) => void): void {
  const db = requireDb();
  ensureFbpTables(db);
  const c = context(db, accountId, 'sent');
  db.transaction(() => {
    saveFbpCursors(db, accountId, null, 0);
    work(c);
  });
  settle(c);
}

export type SentMessage = Pick<FbpMessage, 'threadId' | 'messageId' | 'clientId' | 'text' | 'attachments' | 'replyTo'>;

/** A message Facebook confirmed. `files`: the local copies of its attachments, in order. Returns its time. */
export function storeSent(accountId: string, sent: SentMessage, files: string[] = []): number {
  let at = 0;
  own(accountId, (c) => {
    // The line may have brought it already, with its real time. Else Facebook names none in its answer: now, but never
    // before what is already there.
    at = Number(findRow(c, sent.messageId)?.timestamp) || 0;
    if (!at) {
      at = Math.max(c.now, chatOf(c, sent.threadId).newest + 1);
      takeMessage(c, { ...sent, kind: 'message', at, senderId: fbpPageId(accountId), fromPage: true, fresh: true });
    }
    if (!files.length) return;
    const localPaths: Record<string, string> = Object.fromEntries(files.map((file, i) => [`att_${i}`, file]));
    localPaths.main = files[0];
    c.db.run(`UPDATE messages SET local_paths = ? WHERE owner_zalo_id = ? AND msg_id = ? AND channel = '${FBP_CHANNEL}'`,
      [JSON.stringify(localPaths), accountId, sent.messageId]);
    c.after.push(() => safeEmit('event:localPath', { zaloId: accountId, msgId: sent.messageId, threadId: sent.threadId, localPaths }));
  });
  return at;
}

export function storeOwnReaction(accountId: string, messageId: string, emoji: string): void {
  own(accountId, (c) => takeReaction(c, messageId, accountId, emoji));
}

// ─── List refresh ───────────────────────────────────────────────────────────

/** Pages come in quick succession while the list is read: the first shows soon, then the screens follow now and then. */
const REFRESH_MS = 1_000;
const REFRESH_AGAIN_MS = 5_000;

interface Refresh { timer: ReturnType<typeof setTimeout> | null; inserted: number; lastAt: number }
const refreshes = new Map<string, Refresh>();

/** Tells the screens (also of employees) to read the conversation list and the open chat again. */
export function refreshListSoon(accountId: string, inserted = 0): void {
  const r = refreshes.get(accountId) ?? { timer: null, inserted: 0, lastAt: 0 };
  refreshes.set(accountId, r);
  r.inserted += inserted;
  if (r.timer) return;
  r.timer = setTimeout(() => {
    const event: MessagesSyncedEvent = { zaloId: accountId, source: FBP_CHANNEL, inserted: r.inserted };
    Object.assign(r, { timer: null, inserted: 0, lastAt: Date.now() });
    safeEmit('event:messagesSynced', event);
  }, Date.now() - r.lastAt < 2 * REFRESH_AGAIN_MS ? REFRESH_AGAIN_MS : REFRESH_MS);
  (r.timer as any).unref?.();
}

export function resetFbpStoreForTests(): void {
  for (const { timer } of refreshes.values()) if (timer) clearTimeout(timer);
  refreshes.clear();
}
