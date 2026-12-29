/**
 * The user read a chat in Deplao: unread 0 here, then the Page's read mark on Facebook up to the newest message of the
 * customer. Whether somebody really looked at it is decided in the renderer (liveReadSync); here only repeats are held
 * back. The other way round (read elsewhere) is part of the ingest.
 */
import { ensureFbpTables, fbpThread, saveFbpThread } from '../accounts/fbpTables';
import { fbpDeps, fbpWarn, reasonOf, requireDb } from '../fbpDeps';

const told = new Map<string, number>();

export async function markFbpThreadRead(accountId: string, threadId: string): Promise<{ success: boolean; error?: string }> {
  const db = requireDb();
  ensureFbpTables(db);
  db.run(`UPDATE contacts SET unread_count = 0, marked_unread = 0, has_mention = 0 WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId]);
  const newest = Number(db.queryOne<{ ts: number | null }>(
    `SELECT MAX(timestamp) AS ts FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND is_sent = 0`, [accountId, threadId],
  )?.ts) || 0;
  const key = `${accountId}|${threadId}`;
  const before = Math.max(fbpThread(db, accountId, threadId).readAt, told.get(key) || 0);
  if (!newest || newest <= before) return { success: true };
  told.set(key, newest);
  try {
    await fbpDeps().line(accountId).markRead(threadId, newest);
    saveFbpThread(db, accountId, threadId, { readAt: newest });
    return { success: true };
  } catch (err) {
    told.delete(key); // the next look at the chat tries again
    fbpWarn(`read mark not set: ${reasonOf(err)}`);
    return { success: false, error: reasonOf(err) };
  }
}

export function resetFbpReadStateForTests(): void {
  told.clear();
}
