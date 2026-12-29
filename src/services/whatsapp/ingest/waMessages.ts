/**
 * WhatsApp messages into the shared messages / contacts tables (channel 'whatsapp') with the same events as personal
 * Telegram, so useZaloEvents, the employee relay, API events and workflow triggers take them unchanged:
 *  - saveWaMessage: dedupe on (account, thread_id, msg_id) -> new | duplicate | repaired; event:message only for a NEW
 *    message (and for a placeholder that just got decrypted: its first real content), never for duplicates;
 *  - edits (event:messageEdited), revokes (event:messagesDeleted), reactions (event:telegramReaction: aggregated
 *    { total, lastReact, emoji: { e: { total, users } } }, one emoji per person), poll votes (event:messagesRepaired);
 *  - undecryptable -> placeholder row + one requestUnavailable within a small budget.
 */
import {
  isWaGroupJid, isWaNewsletterJid, isWaStatusJid, waThreadType,
} from '../../../shared/whatsapp/jid';
import type { WaMessage } from '../../../models/whatsapp';
import {
  isSelfId, openWaDb, personId, selfIds, threadIdFor,
} from '../contacts/waIdentity';
import {
  WA_CHANNEL, conversationExists, getPerson, personName, queueAvatar, refreshPeopleRows, senderName, upsertConversation, upsertPerson,
} from '../contacts/waContacts';
import { notePhoneSender } from '../contacts/waSenderMove';
import {
  isQuietWaSystem, keepsQuietWaSystem, mapWaMessage, waPreview, type WaStoredMeta, type WaStoredPoll, type WaTextContext,
} from './waMessageMap';
import { safeEmit, safeEmitWa, waDeps, waWarn, type WaDb } from './waIngestDeps';
import { tr } from '../../../shared/i18n';

export type WaSaveOutcome = 'new' | 'duplicate' | 'repaired';

export interface WaSaveResult {
  outcome: WaSaveOutcome;
  threadId: string;
  msgId: string;
}

export interface WaSaveOptions {
  /** History import: no event:message, no unread bump, no notification, no workflow. */
  history?: boolean;
}

/** Messages older than this when they arrive (offline catch-up) are stored and announced without a desktop toast. */
const LIVE_NOTIFY_WINDOW_MS = 2 * 60_000;

interface StoredRow {
  msg_id: string; msg_type: string; content: string; attachments: string; is_sent: number; sender_id: string;
  timestamp: number; reactions?: string; is_recalled?: number;
}

export function findWaMessage(db: WaDb, accountId: string, threadId: string, msgId: string): StoredRow | null {
  return db.queryOne<StoredRow>(
    `SELECT msg_id, msg_type, content, attachments, is_sent, sender_id, timestamp, reactions, is_recalled FROM messages
     WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`,
    [accountId, threadId, msgId],
  ) || null;
}

export function parseList(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw;
  try {
    const v = JSON.parse(String(raw || '[]'));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const nameResolver = (accountId: string) => (jid: string) => senderName(accountId, personId(accountId, jid));

/** Names for system lines ("Lan đã thêm Minh"): '' for someone nothing is known about (the line then says "Một thành viên"). */
export function waTextContext(accountId: string): WaTextContext {
  return {
    nameOf: (jid: string) => personName(accountId, personId(accountId, jid)),
    isSelf: (jid: string) => isSelfId(accountId, jid),
  };
}

/** History stub (group change, end-to-end notice...): the phone marks most of them as "sent by me", which they are not. */
function isWaStub(m: WaMessage & Record<string, any>): boolean {
  return m.type === 'system' && !!m.system?.data?.stubType && m.system?.kind !== 'revoked';
}

/** Sender id stored in messages.sender_id: the account id for own messages, the person (LID first) otherwise. */
function senderIdOf(accountId: string, m: WaMessage & Record<string, any>, threadId: string, isSelf: boolean): string {
  if (isSelf) return accountId;
  if (isWaNewsletterJid(threadId)) return threadId;
  if (isWaStub(m)) {
    // The person who made the change, when the stub names one
    const actor = m.system?.data?.actor;
    if (actor) return isSelfId(accountId, actor) ? accountId : personId(accountId, actor);
    return isWaGroupJid(threadId) ? '' : threadId;
  }
  if (isWaGroupJid(threadId) || isWaStatusJid(threadId)) return personId(accountId, m.sender, m.senderLid, m.senderPhone);
  return threadId;
}

function quoteDataOf(db: WaDb, accountId: string, threadId: string, meta: WaStoredMeta): string | null {
  const q = meta.quote;
  if (!q?.id) return null;
  const orig = findWaMessage(db, accountId, threadId, q.id);
  const sender = orig ? String(orig.sender_id || '') : (q.sender ? (isSelfId(accountId, q.sender) ? accountId : personId(accountId, q.sender)) : '');
  return JSON.stringify({
    msgId: q.id,
    msg: orig ? orig.content || '' : q.text || '',
    senderId: sender,
    msgType: orig?.msg_type || q.type || 'text',
  });
}

function mentionsSelf(accountId: string, meta: WaStoredMeta): boolean {
  if (meta.mentionAll) return true;
  if (!meta.mentions?.length) return false;
  const self = selfIds(accountId);
  return meta.mentions.some((j) => self.has(j) || self.has(personId(accountId, j)));
}

function messageEnvelope(accountId: string, threadId: string, row: {
  msgId: string; senderId: string; isSelf: boolean; content: string; preview: string; msgType: string; ts: number;
  dName: string; replyToId?: string; quoteData?: string | null; attachments: any[];
}, extra: Record<string, unknown> = {}) {
  return {
    zaloId: accountId,
    channel: WA_CHANNEL,
    message: {
      channel: WA_CHANNEL,
      type: waThreadType(threadId),
      threadId,
      isSelf: row.isSelf,
      ...extra,
      data: {
        uidFrom: row.senderId,
        idTo: threadId,
        msgId: row.msgId,
        content: row.content,
        preview: row.preview,
        msgType: row.msgType,
        channel: WA_CHANNEL,
        isChannel: isWaNewsletterJid(threadId),
        ts: String(row.ts),
        dName: row.dName,
        ...(row.replyToId ? { replyToId: row.replyToId } : {}),
        ...(row.quoteData ? { quoteData: row.quoteData } : {}),
        attachments: row.attachments,
      },
    },
  };
}

/** Stores one bridge Message. null = not stored (broadcast list / ignored server / no DB). */
export function saveWaMessage(accountId: string, m: WaMessage & Record<string, any>, opts: WaSaveOptions = {}): WaSaveResult | null {
  const db = openWaDb();
  if (!db || !m?.id) return null;
  const threadId = threadIdFor(accountId, m.chat, m.chatLid, m.chatPhone);
  if (!threadId) return null;
  const msgId = String(m.id);
  const stub = isWaStub(m);
  // Keep the key's own "from me" for older-history requests (the phone finds its anchor by chat + id + fromMe)
  if (stub && m.system?.data && m.system.data.keyFromMe === undefined) m.system.data.keyFromMe = !!m.fromMe;
  const isSelf = !!m.fromMe && !stub;
  const senderId = senderIdOf(accountId, m, threadId, isSelf);
  notePhoneSender(accountId, senderId);
  if (!isSelf && !stub && (m.pushName || m.verifiedName) && senderId && !isWaNewsletterJid(senderId)) {
    const known = getPerson(accountId, senderId);
    upsertPerson(accountId, senderId, { pushName: m.pushName || '', businessName: m.verifiedName || '', phone: m.senderPhone });
    // A name this account did not know yet: rename the conversation / member rows still showing a number
    if ((m.verifiedName && !known?.business_name) || (m.pushName && !known?.push_name)) refreshPeopleRows(accountId, [senderId]);
  }
  const mapped = mapWaMessage(m, waTextContext(accountId));
  const quiet = mapped.msgType === 'system' && isQuietWaSystem(mapped.meta.system);
  // Business / verification notices: nothing a user needs, and they would bury the real last message
  if (quiet && !keepsQuietWaSystem(mapped.meta.system)) return null;
  const recalled = mapped.msgType === 'recalled';
  const quoteData = quoteDataOf(db, accountId, threadId, mapped.meta);
  const ts = Number(m.timestamp) || waDeps().now();
  const history = !!(opts.history || m.history);
  const existing = findWaMessage(db, accountId, threadId, msgId);
  let outcome: WaSaveOutcome = 'new';
  const fromPlaceholder = existing?.msg_type === 'unavailable' && mapped.msgType !== 'unavailable';
  // A message an older version could not read, sent again by the phone (requestUnavailable): fill it in quietly
  const fromUnsupported = existing?.msg_type === 'unsupported' && mapped.msgType !== 'unsupported' && mapped.msgType !== 'unavailable';

  if (existing) {
    const storedAtts = parseList(existing.attachments);
    const storedHasMedia = storedAtts.some((a) => a?.mediaRef);
    const newHasMedia = mapped.attachments.some((a: any) => a?.mediaRef);
    if (fromPlaceholder || fromUnsupported || (!storedHasMedia && newHasMedia && !existing.is_recalled)) {
      db.run(
        `UPDATE messages SET content = ?, msg_type = ?, attachments = ?, reply_to_id = COALESCE(?, reply_to_id), quote_data = COALESCE(?, quote_data)
         WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`,
        [mapped.content, mapped.msgType, JSON.stringify(mapped.attachments), mapped.replyToId || null, quoteData,
          accountId, threadId, msgId],
      );
      outcome = 'repaired';
    } else {
      return { outcome: 'duplicate', threadId, msgId };
    }
  } else {
    try {
      db.run(
        `INSERT INTO messages (msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent,
           attachments, reactions, status, channel, reply_to_id, quote_data, is_edited, is_recalled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'whatsapp', ?, ?, ?, ?)`,
        [msgId, accountId, threadId, waThreadType(threadId), senderId, mapped.content, mapped.msgType, ts, isSelf ? 1 : 0,
          JSON.stringify(mapped.attachments), JSON.stringify({ total: 0, lastReact: '', emoji: {} }),
          recalled ? 'recalled' : (isSelf ? 'sent' : 'received'), mapped.replyToId || null, quoteData, m.edited ? 1 : 0, recalled ? 1 : 0],
      );
    } catch (err: any) {
      if (String(err?.message || '').includes('UNIQUE')) return { outcome: 'duplicate', threadId, msgId };
      throw err;
    }
  }

  if (mapped.msgType === 'poll') applyPollVotes(db, accountId, threadId, msgId, false);

  const nameOf = nameResolver(accountId);
  const preview = waPreview(mapped.msgType, mapped.content, mapped.attachments, nameOf);
  const system = mapped.msgType === 'system';
  const dName = isSelf || system ? '' : (isWaNewsletterJid(threadId) ? '' : senderName(accountId, senderId, m.pushName));
  const group = waThreadType(threadId) === 1 || isWaStatusJid(threadId);
  const lastMessage = (group && !isSelf && dName && !isWaNewsletterJid(threadId)) ? `${dName}: ${preview}` : preview;
  const isNewConversation = !conversationExists(accountId, threadId);
  const placeholder = mapped.msgType === 'unavailable';
  const announce = !history && !placeholder && !quiet && (outcome === 'new' || fromPlaceholder);
  const mention = announce && !isSelf && mentionsSelf(accountId, mapped.meta);

  if (outcome === 'new' || fromPlaceholder) {
    upsertConversation(accountId, threadId, {
      // An end-to-end notice is kept in the chat but never shown as its last message
      ...(quiet ? {} : { lastMessage, lastMessageTime: ts }),
      unreadInc: announce && !isSelf && !system && !isWaStatusJid(threadId) ? 1 : 0,
      hasMention: mention,
    });
    if (isNewConversation && !isWaStatusJid(threadId)) queueAvatar(accountId, threadId);
    if (mapped.meta.system?.kind === 'pinMessage') applyPinNotice(db, accountId, threadId, mapped.meta, senderId, ts);
  }
  if (fromUnsupported) {
    refreshPreviewIfLatest(db, accountId, threadId, msgId, existing?.timestamp || ts, mapped.msgType, mapped.content, mapped.attachments,
      existing?.is_sent === 1, existing?.sender_id || senderId);
  }

  if (outcome === 'repaired') {
    safeEmit('event:messagesRepaired', {
      zaloId: accountId, threadId,
      items: [{ msgId, content: mapped.content, msgType: mapped.msgType, attachments: mapped.attachments }],
    });
  }

  if (isWaStatusJid(threadId)) {
    // Status updates live in one virtual conversation, apart from chats: no unread, no automation, no toast.
    if (outcome === 'new') safeEmitWa('statusUpdate', accountId, { accountId, threadId, msgId, senderId, ts, preview });
  } else if (announce || (outcome === 'new' && !history && placeholder)) {
    safeEmit('event:message', messageEnvelope(accountId, threadId, {
      msgId, senderId, isSelf, content: mapped.content, preview, msgType: mapped.msgType, ts, dName,
      replyToId: mapped.replyToId, quoteData, attachments: mapped.attachments,
    }, {
      _silentNotification: isSelf || system || placeholder || waDeps().now() - ts > LIVE_NOTIFY_WINDOW_MS,
      // A placeholder only reserves the row: workflows wait for its real content (sent again when it is decrypted).
      ...(placeholder ? { _repeat: true } : {}),
    }));
  }

  if ((outcome === 'new' || outcome === 'repaired') && mapped.attachments.some((a: any) => a?.mediaRef)) {
    // Lazy require: media -> ingest -> media would be a cycle at load time.
    /* eslint-disable-next-line @typescript-eslint/no-var-requires */
    require('../media/waMedia').scheduleAutoDownload(accountId, threadId, msgId, mapped.attachments, ts, history);
  }
  return { outcome, threadId, msgId };
}

// ─── Pins (system line "pinned a message") ────────────────────────────────

function applyPinNotice(db: WaDb, accountId: string, threadId: string, meta: WaStoredMeta, actorId: string, ts: number): void {
  const data: any = meta.system?.data || {};
  const targetId = String(data.targetId || '');
  if (!targetId) return;
  if (data.pin === false) {
    db.run(`DELETE FROM pinned_messages WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ?`, [accountId, threadId, targetId]);
  } else {
    const target = findWaMessage(db, accountId, threadId, targetId);
    const atts = parseList(target?.attachments);
    db.run(
      `INSERT OR REPLACE INTO pinned_messages (owner_zalo_id, thread_id, msg_id, msg_type, content, preview_text, preview_image, sender_id, sender_name, timestamp, pinned_at)
       VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)`,
      [accountId, threadId, targetId, target?.msg_type || 'text', target?.content || '',
        target ? waPreview(target.msg_type, target.content, atts) : '', target?.sender_id || '',
        target?.sender_id ? senderName(accountId, target.sender_id) : '', target?.timestamp || 0, ts],
    );
  }
  safeEmit('event:pinsUpdated', { zaloId: accountId, threadId, actorId });
}

// ─── Edits ────────────────────────────────────────────────────────────────

export function handleMessageEdit(accountId: string, data: any): void {
  const db = openWaDb();
  const msg = data?.message;
  if (!db || !data?.id || !msg) return;
  const threadId = threadIdFor(accountId, data.chat || msg.chat, msg.chatLid, msg.chatPhone);
  if (!threadId) return;
  const msgId = String(data.id);
  const row = findWaMessage(db, accountId, threadId, msgId);
  if (!row) {
    saveWaMessage(accountId, { ...msg, id: msgId, edited: true }, { history: !!data.history });
    return;
  }
  const mapped = mapWaMessage({ ...msg, id: msgId });
  // Edits change text / caption only: keep the stored media and poll, refresh the meta.
  const kept = parseList(row.attachments).filter((a) => a?.type !== 'wa');
  const meta = { ...(parseList(row.attachments).find((a) => a?.type === 'wa') || { type: 'wa' }), ...mapped.meta, edited: true };
  const attachments = [...kept, meta];
  db.run(
    `UPDATE messages SET content = ?, is_edited = 1, attachments = ? WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`,
    [mapped.content, JSON.stringify(attachments), accountId, threadId, msgId],
  );
  safeEmit('event:messageEdited', { zaloId: accountId, msgId, newText: mapped.content, threadId, channel: WA_CHANNEL });
  refreshPreviewIfLatest(db, accountId, threadId, msgId, row.timestamp, row.msg_type, mapped.content, attachments, row.is_sent === 1, row.sender_id);
}

function refreshPreviewIfLatest(db: WaDb, accountId: string, threadId: string, msgId: string, ts: number, msgType: string,
  content: string, attachments: any[], isSelf: boolean, senderId: string): void {
  const latest = db.queryOne<{ msg_id: string }>(
    `SELECT msg_id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'whatsapp' ORDER BY timestamp DESC LIMIT 1`,
    [accountId, threadId]);
  if (latest?.msg_id !== msgId) return;
  const preview = waPreview(msgType, content, attachments, nameResolver(accountId));
  const dName = !isSelf && waThreadType(threadId) === 1 && !isWaNewsletterJid(threadId) ? senderName(accountId, senderId) : '';
  const lastMessage = dName ? `${dName}: ${preview}` : preview;
  db.run(`UPDATE contacts SET last_message = ? WHERE owner_zalo_id = ? AND contact_id = ? AND last_message_time <= ?`,
    [lastMessage, accountId, threadId, ts]);
  safeEmit('event:contactPreview', { zaloId: accountId, contactId: threadId, lastMessage });
}

// ─── Revokes ──────────────────────────────────────────────────────────────

export function handleMessageRevoke(accountId: string, data: any): void {
  const db = openWaDb();
  if (!db || !data?.id) return;
  const threadId = threadIdFor(accountId, data.chat);
  if (!threadId) return;
  const msgId = String(data.id);
  const changed = db.runChanges(
    `UPDATE messages SET msg_type = 'recalled', status = 'recalled', is_recalled = 1,
       recalled_content = CASE WHEN recalled_content IS NULL OR recalled_content = '' THEN content ELSE recalled_content END,
       recalled_msg_type = CASE WHEN recalled_msg_type IS NULL OR recalled_msg_type = '' THEN msg_type ELSE recalled_msg_type END,
       deleted_by = ?
     WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp' AND COALESCE(is_recalled, 0) = 0`,
    [data.revokedBy ? personId(accountId, data.revokedBy.jid, data.revokedBy.lid, data.revokedBy.phone) : null, accountId, threadId, msgId],
  );
  if (changed > 0) {
    safeEmit('event:messagesDeleted', { zaloId: accountId, messageIds: [msgId], threadId, channel: WA_CHANNEL });
    recalledPreviewIfLatest(db, accountId, threadId, msgId);
  }
}

/** The conversation list showed the recalled message: it now says it was recalled (like Zalo and Messenger). */
function recalledPreviewIfLatest(db: WaDb, accountId: string, threadId: string, msgId: string): void {
  // The account id is WhatsApp's own, so owner + thread needs no channel (keeps the thread index seek)
  const latest = db.queryOne<{ msg_id: string; timestamp: number }>(
    `SELECT msg_id, timestamp FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC LIMIT 1`,
    [accountId, threadId]);
  if (!latest || latest.msg_id !== msgId) return;
  const lastMessage = tr('↩ Tin nhắn đã thu hồi');
  db.run(`UPDATE contacts SET last_message = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'whatsapp' AND last_message_time <= ?`,
    [lastMessage, accountId, threadId, Number(latest.timestamp) || 0]);
  safeEmit('event:contactPreview', { zaloId: accountId, contactId: threadId, lastMessage });
}

// ─── Reactions ────────────────────────────────────────────────────────────

export interface WaReactions { total: number; lastReact: string; emoji: Record<string, { total: number; users: Record<string, number> }> }

export function parseReactions(raw: unknown): WaReactions {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw;
    if (v && typeof v === 'object' && (v as any).emoji && typeof (v as any).emoji === 'object') return v as WaReactions;
  } catch { /* empty */ }
  return { total: 0, lastReact: '', emoji: {} };
}

/** One emoji per person: replaces the person's reaction ('' removes it). */
export function applyPersonReaction(prev: WaReactions, userId: string, emoji: string): WaReactions {
  const next: WaReactions = { total: 0, lastReact: prev.lastReact, emoji: {} };
  for (const [e, entry] of Object.entries(prev.emoji || {})) {
    const users = { ...(entry?.users || {}) };
    const hadUser = !!users[userId];
    delete users[userId];
    const total = Math.max(0, Number(entry?.total || 0) - (hadUser ? 1 : 0));
    if (total > 0) next.emoji[e] = { total, users };
  }
  if (emoji) {
    const entry = next.emoji[emoji] || { total: 0, users: {} };
    entry.users[userId] = 1;
    entry.total += 1;
    next.emoji[emoji] = entry;
    next.lastReact = emoji;
  }
  next.total = Object.values(next.emoji).reduce((s, e) => s + e.total, 0);
  if (!next.total) next.lastReact = '';
  return next;
}

export function handleReaction(accountId: string, data: any): void {
  const db = openWaDb();
  const target = data?.target;
  if (!db || !target?.id) return;
  const threadId = threadIdFor(accountId, data.chat || target.chat);
  if (!threadId) return;
  const msgId = String(target.id);
  const row = findWaMessage(db, accountId, threadId, msgId);
  if (!row) return;
  const userId = data.fromMe ? accountId : personId(accountId, data.sender?.jid, data.sender?.lid, data.sender?.phone);
  if (!userId) return;
  const reactions = applyPersonReaction(parseReactions(row.reactions), userId, String(data.emoji || ''));
  db.run(`UPDATE messages SET reactions = ? WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`,
    [JSON.stringify(reactions), accountId, threadId, msgId]);
  safeEmit('event:telegramReaction', { zaloId: accountId, threadId, msgId, reactions, channel: WA_CHANNEL });
}

// ─── Polls ────────────────────────────────────────────────────────────────

/** Re-aggregates the stored votes of a poll into its `poll` attachment. Emits event:messagesRepaired when asked. */
export function applyPollVotes(db: WaDb, accountId: string, threadId: string, msgId: string, emit = true): void {
  const row = findWaMessage(db, accountId, threadId, msgId);
  if (!row) return;
  const atts = parseList(row.attachments);
  const index = atts.findIndex((a) => a?.type === 'poll');
  if (index < 0) return;
  const poll = atts[index] as WaStoredPoll;
  const votes = db.query<{ voter_id: string; options: string }>(
    `SELECT voter_id, options FROM wa_poll_votes WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? ORDER BY voted_at`,
    [accountId, threadId, msgId]);
  const counts = new Map<string, string[]>();
  let voters = 0;
  for (const v of votes) {
    const options = parseList(v.options).map(String);
    if (!options.length) continue;
    voters += 1;
    for (const o of options) counts.set(o, [...(counts.get(o) || []), v.voter_id]);
  }
  const next: WaStoredPoll = {
    ...poll,
    total_voters: voters,
    answers: poll.answers.map((a) => {
      const who = counts.get(a.option) || [];
      return { ...a, voters: who.length, chosen: who.includes(accountId), recent_voters: who.slice(-3) };
    }),
  };
  atts[index] = next;
  db.run(`UPDATE messages SET attachments = ? WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`,
    [JSON.stringify(atts), accountId, threadId, msgId]);
  if (emit) safeEmit('event:messagesRepaired', { zaloId: accountId, threadId, items: [{ msgId, attachments: atts }] });
}

export function handlePollVote(accountId: string, data: any): void {
  const db = openWaDb();
  const poll = data?.poll;
  if (!db || !poll?.id) return;
  const threadId = threadIdFor(accountId, data.chat || poll.chat);
  if (!threadId) return;
  const voterId = data.fromMe ? accountId : personId(accountId, data.voter?.jid, data.voter?.lid, data.voter?.phone);
  if (!voterId) return;
  const ts = Number(data.timestamp) || waDeps().now();
  db.run(
    `INSERT INTO wa_poll_votes (owner_zalo_id, thread_id, msg_id, voter_id, options, voted_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_zalo_id, thread_id, msg_id, voter_id) DO UPDATE SET options = excluded.options, voted_at = excluded.voted_at
     WHERE excluded.voted_at >= wa_poll_votes.voted_at`,
    [accountId, threadId, String(poll.id), voterId, JSON.stringify((data.options || []).map(String)), ts],
  );
  applyPollVotes(db, accountId, threadId, String(poll.id), true);
}

// ─── Undecryptable ────────────────────────────────────────────────────────

/** requestUnavailable budget: once per message, at most this many per account per window. */
const UNAVAILABLE_BUDGET = 10;
const UNAVAILABLE_WINDOW_MS = 10 * 60_000;
const unavailableAsked = new Set<string>();
const unavailableWindow = new Map<string, { start: number; count: number }>();

function takeUnavailableBudget(accountId: string): boolean {
  const now = waDeps().now();
  const w = unavailableWindow.get(accountId);
  if (!w || now - w.start > UNAVAILABLE_WINDOW_MS) {
    unavailableWindow.set(accountId, { start: now, count: 1 });
    return true;
  }
  if (w.count >= UNAVAILABLE_BUDGET) return false;
  w.count += 1;
  return true;
}

export function handleUndecryptable(accountId: string, data: any): void {
  if (!data?.id || !data?.chat) return;
  const sender = data.sender || {};
  const res = saveWaMessage(accountId, {
    id: String(data.id), chat: data.chat, chatType: isWaGroupJid(data.chat) ? 'group' : 'user', sender: sender.jid || data.chat,
    senderLid: sender.lid, senderPhone: sender.phone, fromMe: false, isGroup: !!data.isGroup,
    timestamp: Number(data.timestamp) || waDeps().now(), type: 'unavailable',
  } as any);
  if (!res || res.outcome !== 'new') return;
  const key = `${accountId}|${res.threadId}|${res.msgId}`;
  if (unavailableAsked.has(key) || !takeUnavailableBudget(accountId)) return;
  unavailableAsked.add(key);
  waDeps().rpc(accountId, 'requestUnavailable', {
    chat: data.chat, ...(data.isGroup && sender.jid ? { sender: sender.jid } : {}), id: String(data.id),
  }).catch((err: any) => waWarn(`requestUnavailable failed: ${err?.code || err?.message || err}`));
}

// ─── Newsletter counters ──────────────────────────────────────────────────

/** Newest posts of a channel looked through for the one a live counter belongs to. */
const NEWSLETTER_LIVE_POSTS = 300;

export function handleNewsletterLive(accountId: string, data: any): void {
  const db = openWaDb();
  const threadId = threadIdFor(accountId, data?.jid);
  if (!db || !threadId) return;
  const items: any[] = [];
  for (const upd of data?.messages || []) {
    const serverId = Number(upd?.serverId);
    if (!serverId) continue;
    // Only posts near the newest are updated live; an unknown one must not have the whole channel read
    const row = db.queryOne<{ msg_id: string; attachments: string }>(
      `SELECT msg_id, attachments FROM (
         SELECT msg_id, attachments, timestamp FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC LIMIT ?
       ) WHERE attachments LIKE ? ORDER BY timestamp DESC LIMIT 1`,
      [accountId, threadId, NEWSLETTER_LIVE_POSTS, `%"serverId":${serverId}%`]);
    if (!row) continue;
    const atts = parseList(row.attachments);
    const meta = atts.find((a) => a?.type === 'wa');
    if (!meta?.newsletter || Number(meta.newsletter.serverId) !== serverId) continue;
    meta.newsletter = { ...meta.newsletter, ...(upd.views !== undefined ? { views: upd.views } : {}), ...(upd.reactions ? { reactions: upd.reactions } : {}) };
    const reactions: WaReactions = { total: 0, lastReact: '', emoji: {} };
    for (const [e, n] of Object.entries(meta.newsletter.reactions || {})) {
      const total = Number(n) || 0;
      if (total > 0) { reactions.emoji[e] = { total, users: {} }; reactions.total += total; reactions.lastReact = e; }
    }
    db.run(`UPDATE messages SET attachments = ?, reactions = ? WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`,
      [JSON.stringify(atts), JSON.stringify(reactions), accountId, threadId, row.msg_id]);
    items.push({ msgId: row.msg_id, attachments: atts });
    safeEmit('event:telegramReaction', { zaloId: accountId, threadId, msgId: row.msg_id, reactions, channel: WA_CHANNEL });
  }
  if (items.length) safeEmit('event:messagesRepaired', { zaloId: accountId, threadId, items });
}

// ─── System lines Deplao writes itself (identity change, group changes) ───

/** Stores a system line (msg_type 'system') and shows it like a message (no unread, no toast, workflows skip it). */
export function saveWaSystemLine(accountId: string, threadId: string, id: string, text: string, ts: number, system: WaStoredMeta['system']): void {
  const db = openWaDb();
  if (!db || !threadId || !id) return;
  const attachments = [{ type: 'wa', system }];
  const inserted = db.runChanges(
    `INSERT OR IGNORE INTO messages (msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent, attachments, status, channel)
     VALUES (?, ?, ?, ?, '', ?, 'system', ?, 0, ?, 'received', 'whatsapp')`,
    [id, accountId, threadId, waThreadType(threadId), text, ts, JSON.stringify(attachments)]);
  if (!inserted) return;
  safeEmit('event:message', messageEnvelope(accountId, threadId, {
    msgId: id, senderId: '', isSelf: false, content: text, preview: text, msgType: 'system', ts, dName: '', attachments,
  }, { _silentNotification: true, _repeat: true }));
}

/** Tests: forget the requestUnavailable budget. */
export function resetWaMessagesForTests(): void {
  unavailableAsked.clear();
  unavailableWindow.clear();
}
