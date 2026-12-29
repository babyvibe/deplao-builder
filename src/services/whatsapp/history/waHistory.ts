/**
 * WhatsApp history (spec 2.7):
 *  - historyBatch is imported SILENTLY: no event:message, no toast, no workflow, unread counts come from the batch
 *    itself (exact, like the Telegram dialog sync), never from adding up old messages;
 *  - writes go in transactions of HISTORY_WRITE_BATCH messages with a rest in between, so the UI stays smooth;
 *  - historyProgress -> 'wa:event' historyProgress; a finished ON_DEMAND batch -> historyLoaded { threadId, inserted };
 *  - event:messagesSynced { source: 'whatsapp' } so employees reload: once per pairing / push import (progress 100 %, or
 *    WA_HISTORY_QUIET_MS after the last chunk) and once per loadMoreHistory request (its last part), only when rows were added;
 *  - loadWaMoreHistory asks the phone for older messages of one chat ("Tải thêm tin cũ").
 *
 * Depth: what the phone sends by default; 'Toàn bộ' (full history) is the app setting waHistoryFullKey(accountId) = '1'.
 */
import { normalizeWaJid } from '../../../shared/whatsapp/jid';
import type { MessagesSyncedEvent } from '../../../shared/chat/messagesSynced';
import { openWaDb, threadIdFor } from '../contacts/waIdentity';
import { queueAvatar, refreshPeopleRows, upsertConversation, upsertPerson } from '../contacts/waContacts';
import { isSelfId, personId } from '../contacts/waIdentity';
import { scheduleWaProfileSync } from '../contacts/waProfileSync';
import { saveWaMessage } from '../ingest/waMessages';
import { safeEmit, safeEmitWa, waDeps, waLog, waWarn } from '../ingest/waIngestDeps';

export const HISTORY_WRITE_BATCH = 200;

/** app_settings key: '1' = ask the phone for the whole history at pairing ("Toàn bộ"), else the phone default. */
export const waHistoryFullKey = (accountId: string): string => `wa_history_full:${accountId}`;
/** app_settings key used before an account id exists (login screen choice for the next pairing). */
export const WA_HISTORY_FULL_DEFAULT_KEY = 'wa_history_full:default';

/** Pending loadMoreHistory requests: requestId -> thread (to report the result to the right chat). */
const pendingRequests = new Map<string, { accountId: string; threadId: string }>();

/** How long the chat window waits for the phone's answer (same as its own wait): a second ask meanwhile joins the first. */
export const WA_HISTORY_ANSWER_WAIT_MS = 45_000;
/** No answer at all (phone away, or nothing older): do not ask again for the same oldest message before this. */
export const WA_HISTORY_NO_ANSWER_RETRY_MS = 10 * 60_000;
/**
 * Last "Tải thêm" request per chat (key accountId|threadId): the oldest message it was anchored at, when, its requestId and
 * what came back (null = no answer yet). Opening the chat again must not ask the phone again for the same page every time.
 */
const lastAsk = new Map<string, { anchorId: string; at: number; requestId: string; inserted: number | null }>();
const askKey = (accountId: string, threadId: string) => `${accountId}|${threadId}`;

function noteAnswer(accountId: string, threadId: string, inserted: number): void {
  const ask = lastAsk.get(askKey(accountId, threadId));
  if (ask) ask.inserted = inserted;
}

/** Callers waiting for the phone's answer to one loadMoreHistory request ("Tải tin nhắn cũ" goes chat by chat). */
const answerWaiters = new Map<string, Array<(inserted: number) => void>>();

function settleAnswer(requestId: unknown, inserted: number): void {
  const key = String(requestId || '');
  const waiters = key ? answerWaiters.get(key) : undefined;
  if (!waiters) return;
  answerWaiters.delete(key);
  for (const resolve of waiters) resolve(inserted);
}

/** New rows the phone sent for this request, or null when it did not answer within `timeoutMs`. */
export function waitWaHistoryAnswer(requestId: string, timeoutMs: number): Promise<number | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      const list = answerWaiters.get(requestId)?.filter((fn) => fn !== onAnswer) || [];
      if (list.length) answerWaiters.set(requestId, list);
      else answerWaiters.delete(requestId);
      finish(null);
    }, Math.max(0, timeoutMs));
    const onAnswer = (inserted: number) => finish(inserted);
    answerWaiters.set(requestId, [...(answerWaiters.get(requestId) || []), onAnswer]);
  });
}

/** Accounts running "Tải tin nhắn cũ": one event:messagesSynced at its end instead of one per request. */
const quietAccounts = new Set<string>();

export function setWaHistoryQuiet(accountId: string, quiet: boolean): void {
  if (quiet) quietAccounts.add(accountId);
  else quietAccounts.delete(accountId);
}

// ─── event:messagesSynced (employees reload after an import, like the Telegram sync) ───

const SYNC_KEY = 'sync';
/** No historyProgress 100 % (phone went away, chunk lost): announce what was stored after this long without a chunk. */
export const WA_HISTORY_QUIET_MS = 30_000;
const syncCounts = new Map<string, number>();
const quietTimers = new Map<string, ReturnType<typeof setTimeout>>();

function addSyncCount(accountId: string, key: string, n: number): void {
  const k = `${accountId}|${key}`;
  syncCounts.set(k, (syncCounts.get(k) || 0) + n);
}

function takeSyncCount(accountId: string, key: string): number {
  const k = `${accountId}|${key}`;
  const n = syncCounts.get(k) || 0;
  syncCounts.delete(k);
  return n;
}

function armQuietFlush(accountId: string): void {
  const old = quietTimers.get(accountId);
  if (old) clearTimeout(old);
  const timer = setTimeout(() => flushWaHistorySync(accountId), WA_HISTORY_QUIET_MS);
  (timer as any).unref?.();
  quietTimers.set(accountId, timer);
}

/** Announces the messages the pairing / push history stored since the last announcement (none -> no event). */
export function flushWaHistorySync(accountId: string): number {
  const timer = quietTimers.get(accountId);
  if (timer) clearTimeout(timer);
  quietTimers.delete(accountId);
  const inserted = takeSyncCount(accountId, SYNC_KEY);
  if (inserted > 0) safeEmit('event:messagesSynced', { zaloId: accountId, source: 'whatsapp', inserted } satisfies MessagesSyncedEvent);
  // The import created conversations with phone-number names: fetch the address-book names and pictures now
  scheduleWaProfileSync(accountId, 5_000, true);
  return inserted;
}

/** Tests: drop pending counts and timers. */
export function resetWaHistoryForTests(): void {
  for (const t of quietTimers.values()) clearTimeout(t);
  quietTimers.clear();
  syncCounts.clear();
  pendingRequests.clear();
  lastAsk.clear();
  answerWaiters.clear();
  quietAccounts.clear();
}

export async function handleHistoryBatch(accountId: string, data: any): Promise<number> {
  const db = openWaDb();
  if (!db) return 0;
  const conversations: any[] = Array.isArray(data?.conversations) ? data.conversations : [];
  const named: string[] = [];
  for (const p of data?.pushNames || []) {
    const id = personId(accountId, p?.jid);
    // The account's own push name belongs to the account (refreshWaAccountProfile), not to a person row
    if (id && p?.pushName && !isSelfId(accountId, id)) {
      upsertPerson(accountId, id, { pushName: String(p.pushName) });
      named.push(id);
    }
  }
  // The PUSH_NAME chunk comes after the conversations: rename the ones still showing a phone number
  if (named.length) refreshPeopleRows(accountId, named);
  let inserted = 0;
  let inBatch = 0;
  let failed = 0;
  let end: (() => void) | null = null;
  const touched = new Set<string>();
  // The phone sends each history chunk once: one unreadable message or conversation must not drop the rest of the chunk
  const skip = (what: string, err: any) => {
    failed += 1;
    if (failed <= 3) waWarn(`${accountId}: history ${what} skipped: ${err?.message || err}`);
  };
  try {
    for (const conv of conversations) {
      const threadId = threadIdFor(accountId, conv?.chat, conv?.chatLid, conv?.chatPhone);
      if (!threadId) continue;
      touched.add(threadId);
      if (!end) end = db.beginWriteBatch();
      try {
        upsertConversation(accountId, threadId, {
          name: conv.name || '',
          ...(conv.unreadCount !== undefined ? { unreadExact: Number(conv.unreadCount) || 0 } : {}),
        });
        applyConversationFlags(accountId, threadId, conv);
      } catch (err: any) {
        skip(`conversation ${threadId}`, err);
      }
      const messages: any[] = Array.isArray(conv.messages) ? [...conv.messages] : [];
      messages.sort((a, b) => Number(a?.timestamp || 0) - Number(b?.timestamp || 0));
      for (const m of messages) {
        if (inBatch >= HISTORY_WRITE_BATCH) {
          end?.();
          end = null;
          inBatch = 0;
          await waDeps().rest();
          end = db.beginWriteBatch();
        }
        inBatch += 1;
        try {
          const res = saveWaMessage(accountId, { ...m, chatLid: m.chatLid || conv.chatLid, chatPhone: m.chatPhone || conv.chatPhone, history: true }, { history: true });
          if (res?.outcome === 'new') inserted += 1;
        } catch (err: any) {
          skip(`message ${m?.id || '?'}`, err);
        }
      }
    }
  } finally {
    end?.();
  }
  if (failed > 3) waWarn(`${accountId}: history chunk: ${failed} items skipped in total`);
  // Older messages of a chat ("Tải thêm tin cũ") leave the conversation list as it is
  if ((inserted > 0 || touched.size) && data?.syncType !== 'ON_DEMAND') {
    safeEmit('db:unreadChanged', { zaloId: accountId, source: 'whatsapp_history' });
  }
  // History conversations exist before their first message, so saveWaMessage never asks for their picture
  for (const threadId of touched) {
    const row = db.queryOne<{ avatar_url: string }>(`SELECT avatar_url FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId]);
    if (!row?.avatar_url) queueAvatar(accountId, threadId);
  }
  const lastPart = Number(data?.part ?? 0) >= Number(data?.parts ?? 1) - 1;
  const req = data?.requestId ? pendingRequests.get(String(data.requestId)) : undefined;
  if (data?.syncType === 'ON_DEMAND') {
    // One "Tải thêm" request = one messagesSynced, when its last part is stored.
    const key = `od:${data?.requestId || ''}`;
    addSyncCount(accountId, key, inserted);
    if (lastPart) {
      const total = takeSyncCount(accountId, key);
      if (total > 0 && !quietAccounts.has(accountId)) {
        safeEmit('event:messagesSynced', { zaloId: accountId, source: 'whatsapp', inserted: total, asked: true } satisfies MessagesSyncedEvent);
      }
      if (req) pendingRequests.delete(String(data.requestId));
      const threadId = req?.threadId || (touched.size === 1 ? [...touched][0] : '');
      if (threadId) noteAnswer(accountId, threadId, total);
      settleAnswer(data?.requestId, total);
      safeEmitWa('historyLoaded', accountId, { accountId, threadId, inserted: total, requestId: data?.requestId || '' });
    }
  } else {
    // Pairing / push history comes as many chunks: one messagesSynced when the phone says 100 %, or after a quiet spell.
    addSyncCount(accountId, SYNC_KEY, inserted);
    if (lastPart && Number(data?.progress) >= 100) flushWaHistorySync(accountId);
    else armQuietFlush(accountId);
  }
  waLog(`${accountId}: history ${data?.syncType || '?'} chunk ${data?.chunkOrder ?? '?'} part ${data?.part ?? 0}/${data?.parts ?? 1}: ${inserted} new`);
  return inserted;
}

function applyConversationFlags(accountId: string, threadId: string, conv: any): void {
  const db = openWaDb();
  if (!db) return;
  if (conv.pinned) {
    db.run(`INSERT OR IGNORE INTO local_pinned_conversations (owner_zalo_id, thread_id, pinned_at) VALUES (?, ?, ?)`,
      [accountId, threadId, Number(conv.lastMessageAt) || waDeps().now()]);
  }
  if (conv.archived !== undefined) {
    db.run(`UPDATE contacts SET telegram_archived = ? WHERE owner_zalo_id = ? AND contact_id = ?`, [conv.archived ? 1 : 0, accountId, threadId]);
  }
  if (conv.mutedUntil) {
    const until = Number(conv.mutedUntil);
    db.run(`UPDATE contacts SET is_muted = ?, mute_until = ? WHERE owner_zalo_id = ? AND contact_id = ?`,
      [until < 0 ? 1 : 0, until < 0 ? 0 : until, accountId, threadId]);
  }
  if (conv.markedUnread) {
    db.run(`UPDATE contacts SET marked_unread = 1, unread_count = MAX(COALESCE(unread_count, 0), 1) WHERE owner_zalo_id = ? AND contact_id = ?`,
      [accountId, threadId]);
  }
}

export function handleHistoryProgress(accountId: string, data: any): void {
  if (data?.syncType !== 'ON_DEMAND' && Number(data?.progress) >= 100) flushWaHistorySync(accountId);
  // An empty answer has no historyBatch, only this progress (events arrive in order, a batch would have settled the request
  // already): the phone has nothing older, tell the waiting chat window now instead of letting it wait for nothing.
  const req = data?.syncType === 'ON_DEMAND' && data?.requestId ? pendingRequests.get(String(data.requestId)) : undefined;
  if (req && req.accountId === accountId) {
    pendingRequests.delete(String(data.requestId));
    noteAnswer(accountId, req.threadId, 0);
    settleAnswer(data.requestId, 0);
    safeEmitWa('historyLoaded', accountId, { accountId, threadId: req.threadId, inserted: 0, requestId: String(data.requestId) });
  }
  safeEmitWa('historyProgress', accountId, {
    accountId, syncType: data?.syncType || '', progress: Number(data?.progress) || 0, chunkOrder: Number(data?.chunkOrder) || 0,
    ...(data?.requestId ? { requestId: String(data.requestId) } : {}),
  });
}

/**
 * Asks the phone for up to `count` (<= 50) messages older than the oldest one stored in the chat. Messages arrive later
 * as an ON_DEMAND historyBatch (then 'historyLoaded'). The phone must be online.
 * `end` (requested false): nothing older to ask for: the chat starts at its oldest message, the phone already answered
 * "nothing" for that message, or it did not answer at all a moment ago (asked again after WA_HISTORY_NO_ANSWER_RETRY_MS).
 */
export async function loadWaMoreHistory(accountId: string, threadId: string, count = 50): Promise<{ requested: boolean; requestId?: string; end?: boolean }> {
  const db = openWaDb();
  if (!db || !threadId) return { requested: false };
  const oldest = db.queryOne<WaHistoryAnchor>(
    `SELECT msg_id, sender_id, is_sent, timestamp, msg_type, attachments FROM messages
     WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'whatsapp' AND msg_id NOT LIKE 'wa_sys_%'
     ORDER BY timestamp ASC LIMIT 1`,
    [accountId, threadId]);
  if (!oldest) return { requested: false };
  // The chat starts here (encryption notice, group created, joined): nothing older exists on the phone
  if (isWaChatStart(accountId, oldest)) return { requested: false, end: true };
  const key = askKey(accountId, threadId);
  const prev = lastAsk.get(key);
  if (prev && prev.anchorId === oldest.msg_id) {
    // The phone already answered "nothing older" for this page
    if (prev.inserted === 0) return { requested: false, end: true };
    if (prev.inserted === null) {
      const age = waDeps().now() - prev.at;
      // Still waiting for that answer: wait for the same one instead of asking twice
      if (age < WA_HISTORY_ANSWER_WAIT_MS && prev.requestId) return { requested: true, requestId: prev.requestId };
      if (age < WA_HISTORY_NO_ANSWER_RETRY_MS) return { requested: false, end: true };
    }
  }
  const res = await requestWaHistoryBefore(accountId, threadId, oldest, count);
  if (res.requested) lastAsk.set(key, { anchorId: oldest.msg_id, at: waDeps().now(), requestId: res.requestId || '', inserted: null });
  return res;
}

/** Notices that open a chat for this account: nothing older than them can come from the phone. */
const CHAT_START_STUBS = new Set(['E2E_ENCRYPTED', 'GROUP_CREATE']);
/** Group notices that open the chat only when they are about the account itself (it joined: older messages were never sent to it). */
const SELF_JOIN_STUBS = new Set(['GROUP_PARTICIPANT_ADD', 'GROUP_PARTICIPANT_INVITE', 'GROUP_PARTICIPANT_ADD_REQUEST_JOIN', 'GROUP_PARTICIPANT_LINKED_GROUP_JOIN']);

/** The stored message is the first one of the chat for this account (see CHAT_START_STUBS / SELF_JOIN_STUBS). */
export function isWaChatStart(accountId: string, anchor: Pick<WaHistoryAnchor, 'msg_type' | 'attachments'>): boolean {
  if (anchor.msg_type !== 'system') return false;
  try {
    const meta = (JSON.parse(anchor.attachments || '[]') as any[]).find((a) => a?.type === 'wa');
    const data = meta?.system?.data || {};
    const stub = String(data.stubType || '');
    if (CHAT_START_STUBS.has(stub)) return true;
    if (!SELF_JOIN_STUBS.has(stub)) return false;
    const params: unknown[] = Array.isArray(data.params) ? data.params : [];
    return params.some((p) => isSelfId(accountId, p));
  } catch {
    return false;
  }
}

/** A stored message used as the anchor of an ON_DEMAND history request. */
export interface WaHistoryAnchor { msg_id: string; sender_id: string; is_sent: number; timestamp: number; msg_type: string; attachments: string }

/**
 * Asks the phone for up to `count` (<= 50) messages older than `anchor`, a stored message of the chat. They arrive later as an
 * ON_DEMAND historyBatch (then 'historyLoaded'); rows already stored are filled in when they were unreadable before.
 */
export async function requestWaHistoryBefore(accountId: string, threadId: string, anchor: WaHistoryAnchor, count = 50): Promise<{ requested: boolean; requestId?: string }> {
  const chat = normalizeWaJid(threadId);
  const group = chat.endsWith('@g.us');
  // A history notice is stored as not ours, but the phone finds the anchor by its original key (keyFromMe)
  let fromMe = anchor.is_sent === 1;
  if (anchor.msg_type === 'system') {
    try {
      const meta = (JSON.parse(anchor.attachments || '[]') as any[]).find((a) => a?.type === 'wa');
      if (typeof meta?.system?.data?.keyFromMe === 'boolean') fromMe = meta.system.data.keyFromMe;
    } catch { /* keep is_sent */ }
  }
  const res: any = await waDeps().rpc(accountId, 'loadMoreHistory', {
    chat,
    oldest: {
      chat, id: anchor.msg_id, fromMe, timestamp: anchor.timestamp,
      ...(group && !fromMe && anchor.sender_id && anchor.sender_id !== accountId ? { sender: anchor.sender_id } : {}),
    },
    count: Math.min(50, Math.max(1, Math.floor(count))),
  });
  const requestId = res?.requestId ? String(res.requestId) : undefined;
  if (requestId) pendingRequests.set(requestId, { accountId, threadId });
  return { requested: !!res?.requested, ...(requestId ? { requestId } : {}) };
}
