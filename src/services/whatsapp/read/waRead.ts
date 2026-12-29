/**
 * Read state, typing, presence and phone app state of WhatsApp (spec 2.6, 2.10):
 *  - receipt delivered / read / played on my messages -> contacts.peer_*_ts (only forward) + event:receipt / event:seen
 *    (groups: one member is enough, like Telegram); read-self / played-self = read on the phone -> unread 0;
 *  - typing -> event:typing, presence -> event:userPresence;
 *  - chatState pin / archive / mute / read / star -> local pin, archive flag, mute, marked_unread, starred messages;
 *    delete / deleteForMe / clear from the phone keep the Deplao copy (local delete only when the user asks);
 *  - markWaChatRead: Deplao -> WhatsApp read. The renderer's liveReadSync decides when (chat on screen, user present);
 *    this sends the receipts of the unread incoming messages.
 */
import { normalizeWaJid, isWaGroupJid } from '../../../shared/whatsapp/jid';
import { openWaDb, personId, threadIdFor } from '../contacts/waIdentity';
import { WA_CHANNEL } from '../contacts/waContacts';
import { findWaMessage, parseList } from '../ingest/waMessages';
import { waPreview } from '../ingest/waMessageMap';
import { safeEmit, safeEmitWa, waDeps, type WaDb } from '../ingest/waIngestDeps';

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

function latestSentTs(db: WaDb, accountId: string, threadId: string, ids: string[]): number {
  const clean = [...new Set(ids.map(String).filter(Boolean))].slice(0, 50);
  if (!clean.length) return 0;
  const row = db.queryOne<{ ts: number | null }>(
    `SELECT MAX(timestamp) AS ts FROM messages WHERE owner_zalo_id = ? AND msg_id IN (${clean.map(() => '?').join(', ')})
       AND channel = 'whatsapp' AND thread_id = ?`,
    [accountId, ...clean, threadId]);
  return num(row?.ts);
}

/** Same rule as services/receipts/peerReceipts.recordPeerReceipt: marks only move forward, seen implies delivered. */
export function recordWaPeerReceipt(accountId: string, threadId: string, update: { deliveredTs?: number; readTs?: number }): boolean {
  const db = openWaDb();
  if (!db) return false;
  const row = db.queryOne<{ peer_delivered_ts: number | null; peer_read_ts: number | null; peer_read_max_id: number | null }>(
    `SELECT peer_delivered_ts, peer_read_ts, peer_read_max_id FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId]);
  if (!row) return false;
  const readTs = Math.max(num(row.peer_read_ts), num(update.readTs));
  const deliveredTs = Math.max(num(row.peer_delivered_ts), num(update.deliveredTs), num(update.readTs));
  if (readTs === num(row.peer_read_ts) && deliveredTs === num(row.peer_delivered_ts)) return false;
  db.run(`UPDATE contacts SET peer_delivered_ts = ?, peer_read_ts = ? WHERE owner_zalo_id = ? AND contact_id = ?`,
    [deliveredTs, readTs, accountId, threadId]);
  safeEmit('event:receipt', { zaloId: accountId, threadId, deliveredTs, readTs, readMaxId: num(row.peer_read_max_id) });
  return true;
}

export function handleReceipt(accountId: string, data: any): void {
  const db = openWaDb();
  if (!db || !data?.chat) return;
  const threadId = threadIdFor(accountId, data.chat, data.sender?.lid, isWaGroupJid(data.chat) ? undefined : data.sender?.phone);
  if (!threadId) return;
  const ids: string[] = Array.isArray(data.ids) ? data.ids.map(String) : [];
  const type = String(data.type || '');
  if (type === 'read-self' || type === 'played-self') {
    markReadLocally(db, accountId, threadId, 'whatsapp_read_elsewhere');
    return;
  }
  if (type !== 'delivered' && type !== 'read' && type !== 'played') return;
  const ts = latestSentTs(db, accountId, threadId, ids) || num(data.timestamp);
  if (!ts) return;
  const seen = type !== 'delivered';
  recordWaPeerReceipt(accountId, threadId, seen ? { readTs: ts } : { deliveredTs: ts });
  if (seen) {
    const reader = personId(accountId, data.sender?.jid, data.sender?.lid, data.sender?.phone);
    safeEmit('event:seen', {
      zaloId: accountId, threadId, msgId: ids[ids.length - 1] || '', isGroup: isWaGroupJid(threadId),
      seenUids: reader ? [reader] : [], channel: WA_CHANNEL,
    });
  }
}

/** `unmarked`: the "chưa đọc" mark went too (without it a marked conversation stays at 1, in the database and on screen). */
function markReadLocally(db: WaDb, accountId: string, threadId: string, source: string, unmarked = false): void {
  const changed = db.runChanges(
    `UPDATE contacts SET unread_count = 0, has_mention = 0 WHERE owner_zalo_id = ? AND contact_id = ? AND (COALESCE(unread_count, 0) <> 0 OR COALESCE(has_mention, 0) <> 0)`,
    [accountId, threadId]);
  if (changed > 0) safeEmit('db:unreadChanged', { zaloId: accountId, contactId: threadId, unread: 0, source, ...(unmarked ? { markedUnread: 0 } : {}) });
}

export function handleTyping(accountId: string, data: any): void {
  const threadId = threadIdFor(accountId, data?.chat, isWaGroupJid(data?.chat) ? undefined : data?.sender?.lid,
    isWaGroupJid(data?.chat) ? undefined : data?.sender?.phone);
  const userId = personId(accountId, data?.sender?.jid, data?.sender?.lid, data?.sender?.phone);
  if (!threadId || !userId || data?.state !== 'composing') return;
  safeEmit('event:typing', { zaloId: accountId, threadId, userId, channel: WA_CHANNEL, ...(data.media === 'audio' ? { recording: true } : {}) });
}

export function handlePresence(accountId: string, data: any): void {
  const userId = personId(accountId, data?.jid, data?.lid, data?.phone);
  if (!userId) return;
  safeEmit('event:userPresence', {
    zaloId: accountId, userId, status: data.online ? 'online' : 'offline',
    wasOnline: data.lastSeen ? Math.floor(Number(data.lastSeen) / 1000) : undefined, channel: WA_CHANNEL,
  });
}

// ─── App state from the phone ─────────────────────────────────────────────

export function handleChatState(accountId: string, data: any): void {
  const db = openWaDb();
  if (!db || !data?.action) return;
  const threadId = data.chat ? threadIdFor(accountId, data.chat) : '';
  const now = waDeps().now();
  // After pairing the phone sends the state of every chat: the list is read again once or twice instead of being told about each
  const tell = (channel: string, payload: unknown) => (data.fromFullSync
    ? safeEmit('db:unreadChanged', { zaloId: accountId, source: 'whatsapp_state' })
    : safeEmit(channel, payload));
  switch (data.action) {
    case 'pin':
      if (!threadId) return;
      if (data.pinned) {
        db.run(`INSERT OR IGNORE INTO local_pinned_conversations (owner_zalo_id, thread_id, pinned_at) VALUES (?, ?, ?)`,
          [accountId, threadId, num(data.timestamp) || now]);
      } else {
        db.run(`DELETE FROM local_pinned_conversations WHERE owner_zalo_id = ? AND thread_id = ?`, [accountId, threadId]);
      }
      tell('db:pinnedConversationChanged', { ownerZaloId: accountId, threadId, isPinned: !!data.pinned });
      break;
    case 'archive': {
      if (!threadId) return;
      // Shared "archived" flag of the conversation list (named after Telegram, used by every channel that has archives).
      db.run(`UPDATE contacts SET telegram_archived = ? WHERE owner_zalo_id = ? AND contact_id = ?`, [data.archived ? 1 : 0, accountId, threadId]);
      // The list has one folder for both: a chat put into "Khác" in Deplao stays there when the phone takes it out of its archive
      const row = db.queryOne<{ is_in_others: number | null }>(`SELECT is_in_others FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId]);
      tell('db:contactFlagsChanged', { ownerZaloId: accountId, contactId: threadId, flags: { is_in_others: data.archived || Number(row?.is_in_others) === 1 ? 1 : 0 } });
      break;
    }
    case 'mute': {
      if (!threadId) return;
      const until = Number(data.mutedUntil) || 0;
      const forever = until < 0;
      const flags = { is_muted: forever ? 1 : 0, mute_until: forever ? 0 : Math.max(0, until) };
      db.run(`UPDATE contacts SET is_muted = ?, mute_until = ? WHERE owner_zalo_id = ? AND contact_id = ?`,
        [flags.is_muted, flags.mute_until, accountId, threadId]);
      tell('db:contactFlagsChanged', { ownerZaloId: accountId, zaloId: accountId, contactId: threadId, flags });
      break;
    }
    case 'read':
      if (!threadId) return;
      if (data.read) {
        db.run(`UPDATE contacts SET marked_unread = 0 WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId]);
        markReadLocally(db, accountId, threadId, 'whatsapp_read_elsewhere', true);
      } else {
        db.run(`UPDATE contacts SET marked_unread = 1, unread_count = MAX(COALESCE(unread_count, 0), 1) WHERE owner_zalo_id = ? AND contact_id = ?`,
          [accountId, threadId]);
        const row = db.queryOne<{ unread_count: number }>(`SELECT unread_count FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId]);
        if (row) tell('db:contactFlagsChanged', { ownerZaloId: accountId, contactId: threadId, flags: { marked_unread: 1, unread_count: num(row.unread_count) } });
      }
      break;
    case 'star': {
      if (!threadId || !data.messageId) return;
      const msgId = String(data.messageId);
      if (data.starred) {
        const row = findWaMessage(db, accountId, threadId, msgId);
        const snapshot = row ? JSON.stringify({ content: row.content, msg_type: row.msg_type, sender_id: row.sender_id, timestamp: row.timestamp,
          preview: waPreview(row.msg_type, row.content, parseList(row.attachments)) }) : null;
        db.run(`INSERT OR IGNORE INTO starred_messages (owner_zalo_id, thread_id, msg_id, starred_at, snapshot) VALUES (?, ?, ?, ?, ?)`,
          [accountId, threadId, msgId, num(data.timestamp) || now, snapshot]);
      } else {
        db.run(`DELETE FROM starred_messages WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ?`, [accountId, threadId, msgId]);
      }
      safeEmit('db:starredMessageChanged', { zaloId: accountId, threadId, msgId, starred: !!data.starred });
      break;
    }
    default:
      // delete / deleteForMe / clear / label / labelEdit / labelMessage / deleteMedia: the Deplao copy stays; the UI may
      // offer the same action locally.
      break;
  }
  safeEmitWa('chatState', accountId, { accountId, ...data, ...(threadId ? { threadId } : {}) });
}

// ─── Deplao -> WhatsApp read ──────────────────────────────────────────────

/**
 * Marks a conversation read on WhatsApp: receipts for the incoming messages after the last one we read, grouped by
 * sender in groups (WhatsApp needs the participant). Clears the local unread count too. Returns how many ids were sent.
 */
export async function markWaChatRead(accountId: string, threadId: string, opts: { limit?: number } = {}): Promise<number> {
  const db = openWaDb();
  if (!db || !threadId) return 0;
  const unread = num(db.queryOne<{ unread_count: number }>(
    `SELECT unread_count FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId])?.unread_count);
  const limit = Math.min(Math.max(unread, 1), opts.limit ?? 50);
  const rows = db.query<{ msg_id: string; sender_id: string; timestamp: number; msg_type: string }>(
    `SELECT msg_id, sender_id, timestamp, msg_type FROM messages
     WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'whatsapp' AND COALESCE(is_sent, 0) = 0 AND msg_type NOT IN ('system', 'unavailable')
     ORDER BY timestamp DESC LIMIT ?`,
    [accountId, threadId, limit]);
  markReadLocally(db, accountId, threadId, 'whatsapp_read');
  if (!rows.length) return 0;
  const group = isWaGroupJid(threadId);
  const bySender = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = group ? r.sender_id : '';
    bySender.set(key, [...(bySender.get(key) || []), r]);
  }
  let sent = 0;
  for (const [sender, list] of bySender) {
    if (group && !sender) continue;
    await waDeps().rpc(accountId, 'markRead', {
      chat: normalizeWaJid(threadId), ...(group ? { sender } : {}), ids: list.map((r) => r.msg_id),
      timestamp: Math.max(...list.map((r) => num(r.timestamp))),
    });
    sent += list.length;
  }
  return sent;
}
