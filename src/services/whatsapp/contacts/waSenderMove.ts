/**
 * Messages stored under a person's phone id move to the LID once WhatsApp tells it (spec 3.3 rule 4).
 *
 * Which messages a person sent can only be found by reading every message of the account. That is done for everybody at once,
 * in the read worker, and the rows found are changed by id, a few at a time: the bridge names each person's LID again after
 * every start, so a look per person kept the app busy for as long as the account has messages.
 *
 * `wa_people` is the register: a phone id that is not in it has no message stored under it, and its mapping costs nothing. The
 * first pass of an account completes the register for messages stored by older versions. Until a pass has finished, the setting
 * `wa_sender_ids_v1:<account>` is not 'done' and the next connection runs it again.
 */
import { waPhoneDigits, waPhoneJid } from '../../../shared/whatsapp/jid';
import { whenStartupSettled } from '../../../utils/startup/startupSettle';
import {
  readWaRows, readWaSetting, safeEmit, waDeps, waLog, waWarn, writeWaSetting, type WaDb,
} from '../ingest/waIngestDeps';
import { lidForPhone, openWaDb } from './waIdentity';

const PHONE_ID = '%@s.whatsapp.net';
const settingKey = (accountId: string) => `wa_sender_ids_v1:${accountId}`;

/** Mappings that arrive together (history import, a group opening) share one pass. */
const PASS_DELAY_MS = 3_000;
/** Messages given their new sender per step (only the row itself changes). */
const SENDER_ROWS = 200;
/** Messages given their new conversation per step (every index of the table changes with them). */
const THREAD_ROWS = 25;

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const running = new Set<string>();
/** Accounts with a mapping that came after their pass had read the messages. */
const again = new Set<string>();
/** Phone ids already in the register (account|id). */
const registered = new Set<string>();

/** A message is stored under a phone id: remembered, so its LID moves it later. */
export function notePhoneSender(accountId: string, senderId: string): void {
  if (!senderId.endsWith('@s.whatsapp.net')) return;
  const key = `${accountId}|${senderId}`;
  if (registered.has(key)) return;
  const db = openWaDb();
  if (!db) return;
  registerPhoneId(db, accountId, senderId);
  registered.add(key);
}

function registerPhoneId(db: WaDb, accountId: string, id: string): void {
  db.run(`INSERT OR IGNORE INTO wa_people (owner_zalo_id, person_id, phone, updated_at) VALUES (?, ?, ?, ?)`,
    [accountId, id, waPhoneDigits(id), waDeps().now()]);
}

/** The person's register row was merged into the LID one. */
export function forgetPhoneSender(accountId: string, senderId: string): void {
  registered.delete(`${accountId}|${senderId}`);
}

/**
 * Moves the newest `limit` messages of a conversation into another one; copies the other one already has are dropped.
 * true = the conversation may hold more.
 */
export function moveThreadMessages(db: WaDb, accountId: string, from: string, to: string, limit: number): boolean {
  const ids = db.query<{ id: number }>(
    `SELECT id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC LIMIT ?`, [accountId, from, limit])
    .map((r) => Number(r.id));
  if (!ids.length) return false;
  const list = ids.join(',');
  db.run(`UPDATE OR IGNORE messages SET thread_id = ? WHERE id IN (${list}) AND owner_zalo_id = ?`, [to, accountId]);
  db.run(`DELETE FROM messages WHERE id IN (${list}) AND owner_zalo_id = ? AND thread_id = ?`, [accountId, from]);
  return ids.length === limit;
}

/** Runs a pass soon (after the app has settled). Until it has finished, the next connection starts it again. */
export function scheduleSenderMove(accountId: string): void {
  if (running.has(accountId)) again.add(accountId);
  if (timers.has(accountId)) return;
  const db = openWaDb();
  if (db && readWaSetting(db, settingKey(accountId)) === 'done') writeWaSetting(db, settingKey(accountId), 'pending');
  const timer = setTimeout(() => {
    timers.delete(accountId);
    whenStartupSettled(() => {
      runSenderMove(accountId).catch((err: any) => waWarn(`${accountId}: moving sender ids failed: ${err?.message || err}`));
    });
  }, PASS_DELAY_MS);
  (timer as any).unref?.();
  timers.set(accountId, timer);
}

/** After connecting: the first pass of the account, or one that was interrupted (app closed, workspace switched). */
export async function resumeSenderMove(accountId: string): Promise<void> {
  const db = openWaDb();
  if (!db || timers.has(accountId) || readWaSetting(db, settingKey(accountId)) === 'done') return;
  await runSenderMove(accountId);
}

/** Moves every message still stored under a phone id whose LID is known. Returns how many messages changed. */
export async function runSenderMove(accountId: string): Promise<number> {
  const db = openWaDb();
  if (!db || running.has(accountId)) return 0;
  running.add(accountId);
  let moved = 0;
  try {
    do {
      again.delete(accountId);
      const changed = await movePass(db, accountId);
      if (changed === null) return moved;
      moved += changed;
    } while (again.has(accountId));
    writeWaSetting(db, settingKey(accountId), 'done');
  } finally {
    running.delete(accountId);
    again.delete(accountId);
  }
  if (moved) {
    waLog(`${accountId}: ${moved} messages moved from phone ids to LIDs`);
    safeEmit('db:unreadChanged', { zaloId: accountId, source: 'whatsapp_lid_merge' });
  }
  return moved;
}

const pathOf = (db: WaDb): string => String((db as any).getDbPath?.() ?? '');

/** One look through the account's messages. null = another workspace was opened meanwhile (its next connection goes on). */
async function movePass(db: WaDb, accountId: string): Promise<number | null> {
  const home = pathOf(db);
  // The conversation index alone answers the first one
  const threads = await readWaRows<{ thread_id: string; n: number }>(db,
    `SELECT thread_id, COUNT(*) AS n FROM messages WHERE owner_zalo_id = ? AND thread_id LIKE ? GROUP BY thread_id`, [accountId, PHONE_ID]);
  const senders = await readWaRows<{ sender_id: string; ids: string }>(db,
    `SELECT sender_id, group_concat(id) AS ids FROM messages
     WHERE owner_zalo_id = ? AND channel = 'whatsapp' AND sender_id LIKE ? GROUP BY sender_id`, [accountId, PHONE_ID]);
  if (pathOf(db) !== home) return null;

  let moved = 0;
  for (const { thread_id: from, n } of threads) {
    const to = lidOfPhoneId(accountId, from);
    // Its conversation row is still there: the mapping merges the two (mergePhoneConversation) and asks for a pass again
    if (!to || db.queryOne(`SELECT 1 AS x FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, from])) continue;
    while (moveThreadMessages(db, accountId, from, to, THREAD_ROWS)) {
      await waDeps().rest();
      if (pathOf(db) !== home) return null;
    }
    moved += Number(n) || 0;
  }

  const unknown: string[] = [];
  for (const { sender_id: from, ids } of senders) {
    const to = lidOfPhoneId(accountId, from);
    if (!to) { unknown.push(from); continue; }
    const rows = String(ids || '').split(',').map(Number).filter(Number.isInteger);
    for (let i = 0; i < rows.length; i += SENDER_ROWS) {
      db.run(`UPDATE messages SET sender_id = ? WHERE id IN (${rows.slice(i, i + SENDER_ROWS).join(',')}) AND owner_zalo_id = ? AND sender_id = ?`,
        [to, accountId, from]);
      await waDeps().rest();
      if (pathOf(db) !== home) return null;
    }
    moved += rows.length;
  }

  // No LID yet: into the register, so the LID finds them when it comes
  for (let i = 0; i < unknown.length; i += SENDER_ROWS) {
    const end = db.beginWriteBatch();
    try {
      for (const id of unknown.slice(i, i + SENDER_ROWS)) registerPhoneId(db, accountId, id);
    } finally {
      end();
    }
    await waDeps().rest();
    if (pathOf(db) !== home) return null;
  }
  return moved;
}

function lidOfPhoneId(accountId: string, id: string): string {
  const digits = waPhoneDigits(id);
  return digits && waPhoneJid(digits) === id ? lidForPhone(accountId, digits) : '';
}

/** Tests: forget timers and what was remembered. */
export function resetWaSenderMoveForTests(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  running.clear();
  again.clear();
  registered.clear();
}
