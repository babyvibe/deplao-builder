/**
 * Read state of Instagram conversations, both ways:
 *  - Instagram -> Deplao: readReceipt (the other side saw my messages: contacts.peer_read_ts + event:receipt / event:seen,
 *    like services/receipts/peerReceipts), markRead / markUnread from my other devices (unread count, marked_unread),
 *    typing (event:typing);
 *  - Deplao -> Instagram: markIgThreadRead, called by the chat layer (ig:markAsRead) when liveReadSync decides the user
 *    read the conversation (on screen + present); never from the receive path (no echo loop).
 * Instagram has no separate "delivered": a read mark also counts as delivered.
 */
import { IG, igDeps, igWarn, requireDb, safeEmit, type IgDb } from '../ingest/igIngestDeps';
import { ensureIgTables, igSelfId } from '../ingest/igSchema';

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/** Moves the "seen up to" mark of a conversation forward (ms). Returns true when it moved. */
export function recordIgPeerRead(db: IgDb, accountId: string, threadId: string, watermark: number): boolean {
  const readTs = num(watermark);
  if (!readTs) return false;
  const row = db.queryOne<{ peer_delivered_ts: number | null; peer_read_ts: number | null; peer_read_max_id: number | null }>(
    `SELECT peer_delivered_ts, peer_read_ts, peer_read_max_id FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`,
    [accountId, threadId],
  );
  if (!row) return false;
  const current = { deliveredTs: num(row.peer_delivered_ts), readTs: num(row.peer_read_ts), readMaxId: num(row.peer_read_max_id) };
  if (readTs <= current.readTs && readTs <= current.deliveredTs) return false;
  const next = { deliveredTs: Math.max(current.deliveredTs, readTs), readTs: Math.max(current.readTs, readTs), readMaxId: current.readMaxId };
  db.run(
    `UPDATE contacts SET peer_delivered_ts = ?, peer_read_ts = ? WHERE owner_zalo_id = ? AND contact_id = ?`,
    [next.deliveredTs, next.readTs, accountId, threadId],
  );
  safeEmit('event:receipt', { zaloId: accountId, threadId, ...next });
  return true;
}

/** readReceipt event: someone read the conversation up to `watermark`. */
export function applyIgReadReceipt(db: IgDb, accountId: string, d: { threadId?: string; readerId?: string; watermark?: number }): void {
  const threadId = String(d?.threadId || '');
  const watermark = num(d?.watermark);
  if (!threadId || !watermark) return;
  const reader = String(d.readerId || '');
  if (reader && reader === igSelfId(db, accountId)) {
    applyIgMarkRead(db, accountId, threadId, watermark);
    return;
  }
  if (!recordIgPeerRead(db, accountId, threadId, watermark)) return;
  const seen = db.queryOne<{ msg_id: string }>(
    `SELECT msg_id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = '${IG}' AND is_sent = 1 AND timestamp <= ?
     ORDER BY timestamp DESC LIMIT 1`,
    [accountId, threadId, watermark],
  );
  safeEmit('event:seen', { zaloId: accountId, threadId, msgId: seen?.msg_id || '', ...(reader ? { userId: reader } : {}), channel: IG });
}

/**
 * Read on another device up to `timestamp` (or everything): unread = incoming messages newer than the mark (never more
 * than the stored count), marked_unread cleared.
 */
export function applyIgMarkRead(db: IgDb, accountId: string, threadId: string, timestamp?: number): void {
  const row = db.queryOne<{ unread_count: number; marked_unread: number }>(
    `SELECT unread_count, marked_unread FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}'`,
    [accountId, threadId],
  );
  if (!row) return;
  const ts = num(timestamp);
  let unread = 0;
  if (ts) {
    const newer = db.queryOne<{ n: number }>(
      `SELECT COUNT(*) AS n FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = '${IG}' AND is_sent = 0
         AND msg_type != 'system' AND timestamp > ?`,
      [accountId, threadId, ts],
    );
    unread = Math.min(num(row.unread_count), num(newer?.n));
  }
  if (num(row.unread_count) === unread && !num(row.marked_unread)) return;
  db.run(
    `UPDATE contacts SET unread_count = ?, marked_unread = 0 WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}'`,
    [unread, accountId, threadId],
  );
  safeEmit('db:unreadChanged', {
    zaloId: accountId, contactId: threadId, unread, source: 'instagram_read_elsewhere', ...(num(row.marked_unread) ? { markedUnread: 0 } : {}),
  });
  if (num(row.marked_unread)) {
    safeEmit('db:contactFlagsChanged', { ownerZaloId: accountId, contactId: threadId, flags: { marked_unread: 0 } });
  }
}

/** Marked unread on another device, or that taken back. The list shows the count: at least 1 with the mark, and a 1 that was only the mark goes with it. */
export function applyIgMarkUnread(db: IgDb, accountId: string, threadId: string, markedUnread: boolean): void {
  const mark = markedUnread ? 1 : 0;
  const count = markedUnread ? 'MAX(COALESCE(unread_count, 0), 1)' : 'CASE WHEN COALESCE(unread_count, 0) > 1 THEN unread_count ELSE 0 END';
  const changed = db.runChanges(
    `UPDATE contacts SET marked_unread = ?, unread_count = ${count}
     WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}' AND COALESCE(marked_unread, 0) != ?`,
    [mark, accountId, threadId, mark],
  );
  if (changed <= 0) return;
  const row = db.queryOne<{ unread_count: number }>(`SELECT unread_count FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId]);
  safeEmit('db:contactFlagsChanged', { ownerZaloId: accountId, contactId: threadId, flags: { marked_unread: mark, unread_count: num(row?.unread_count) } });
}

/** typing event -> event:typing (only "started": the renderer clears it on its own timer, like Telegram). */
export function emitIgTyping(accountId: string, d: { threadId?: string; senderId?: string; typing?: boolean }): void {
  const threadId = String(d?.threadId || '');
  const userId = String(d?.senderId || '');
  if (!threadId || !userId || d.typing === false) return;
  safeEmit('event:typing', { zaloId: accountId, threadId, userId, channel: IG });
}

// ─── Deplao -> Instagram ────────────────────────────────────────────────────

const lastReadSent = new Map<string, { at: number; marker: string }>();
const READ_MIN_INTERVAL_MS = 2_000;

/**
 * The user read the conversation in Deplao: unread 0 here, then Instagram's markRead up to the newest received message.
 * The presence / on-screen gate lives in the renderer (liveReadSync); this only throttles repeats (2 s, same marker).
 */
export async function markIgThreadRead(accountId: string, threadId: string): Promise<{ success: boolean; error?: string }> {
  const db = requireDb();
  ensureIgTables(db);
  const now = igDeps().now();
  db.run(
    `UPDATE contacts SET unread_count = 0, marked_unread = 0, has_mention = 0
     WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}'`,
    [accountId, threadId],
  );
  const newest = db.queryOne<{ msg_id: string; timestamp: number }>(
    `SELECT msg_id, timestamp FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = '${IG}' AND is_sent = 0
       AND msg_type != 'system' ORDER BY timestamp DESC LIMIT 1`,
    [accountId, threadId],
  );
  const key = `${accountId}|${threadId}`;
  const marker = newest?.msg_id || `open:${now}`;
  const last = lastReadSent.get(key);
  if (last && (last.marker === marker || now - last.at < READ_MIN_INTERVAL_MS)) return { success: true };
  try {
    await igDeps().rpc(accountId, 'markRead', {
      threadId,
      ...(newest?.msg_id ? { messageId: newest.msg_id } : {}),
      timestamp: Number(newest?.timestamp) || now,
    });
    lastReadSent.set(key, { at: now, marker });
    return { success: true };
  } catch (err: any) {
    igWarn(`markRead ${threadId} failed: ${err?.code || err?.message || err}`);
    return { success: false, error: err?.message || String(err) };
  }
}

/** Tests. */
export function resetIgReadStateForTests(): void {
  lastReadSent.clear();
}
