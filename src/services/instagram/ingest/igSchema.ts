/**
 * Instagram-only side tables. Conversations and messages live in the shared contacts / messages tables (channel
 * 'instagram'); these keep what has no shared column (additive only, CREATE IF NOT EXISTS):
 *  - ig_threads: thread ids (long / short), raw folder, group flag, admins, history cursor, platform delete time;
 *  - ig_people: FB id <-> IG id, username, name, picture of every person seen (group senders, mentions, participants);
 *  - ig_sync_state: per account: own FB id, first history walk done.
 *
 * Message requests use the existing contacts columns the Messenger requests use: is_in_others = 1 + fb_request = 1.
 */
import type { IgDb } from './igIngestDeps';

const ready = new Set<string>();

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS ig_threads (
    owner_zalo_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    ig_thread_id TEXT NOT NULL DEFAULT '',
    ig_chat_id TEXT NOT NULL DEFAULT '',
    is_group INTEGER NOT NULL DEFAULT 0,
    folder TEXT NOT NULL DEFAULT 'inbox',
    can_reply INTEGER NOT NULL DEFAULT 1,
    disappearing_sec INTEGER NOT NULL DEFAULT 0,
    admin_ids TEXT NOT NULL DEFAULT '[]',
    pinned INTEGER NOT NULL DEFAULT 0,
    muted_until INTEGER NOT NULL DEFAULT 0,
    history_cursor TEXT NOT NULL DEFAULT '',
    history_has_more INTEGER NOT NULL DEFAULT 1,
    history_synced_at INTEGER NOT NULL DEFAULT 0,
    deleted_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner_zalo_id, thread_id)
  );
  CREATE TABLE IF NOT EXISTS ig_people (
    owner_zalo_id TEXT NOT NULL,
    person_id TEXT NOT NULL,
    igid TEXT NOT NULL DEFAULT '',
    username TEXT NOT NULL DEFAULT '',
    full_name TEXT NOT NULL DEFAULT '',
    avatar TEXT NOT NULL DEFAULT '',
    is_verified INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner_zalo_id, person_id)
  );
  CREATE INDEX IF NOT EXISTS idx_ig_people_igid ON ig_people(owner_zalo_id, igid);
  CREATE TABLE IF NOT EXISTS ig_sync_state (
    owner_zalo_id TEXT PRIMARY KEY,
    self_id TEXT NOT NULL DEFAULT '',
    initial_sync_at INTEGER NOT NULL DEFAULT 0,
    mailbox_at INTEGER NOT NULL DEFAULT 0
  );
`;

/** Creates the side tables once per database file. */
export function ensureIgTables(db: IgDb): void {
  const key = String((db as any).getDbPath?.() ?? 'default');
  if (ready.has(key)) return;
  for (const stmt of SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) db.run(stmt);
  ready.add(key);
}

/** Tests: forget which databases already have the tables. */
export function resetIgSchemaCacheForTests(): void {
  ready.clear();
}

// ─── ig_sync_state helpers ──────────────────────────────────────────────────

export function igSelfId(db: IgDb, accountId: string): string {
  return String(db.queryOne<{ self_id: string }>(`SELECT self_id FROM ig_sync_state WHERE owner_zalo_id = ?`, [accountId])?.self_id || '');
}

export function rememberIgSelfId(db: IgDb, accountId: string, selfId: string): void {
  if (!selfId) return;
  db.run(
    `INSERT INTO ig_sync_state (owner_zalo_id, self_id) VALUES (?, ?)
     ON CONFLICT(owner_zalo_id) DO UPDATE SET self_id = excluded.self_id WHERE ig_sync_state.self_id != excluded.self_id`,
    [accountId, selfId],
  );
}

export function igSyncState(db: IgDb, accountId: string): { initialSyncAt: number; mailboxAt: number } {
  const row = db.queryOne<{ initial_sync_at: number; mailbox_at: number }>(
    `SELECT initial_sync_at, mailbox_at FROM ig_sync_state WHERE owner_zalo_id = ?`, [accountId],
  );
  return { initialSyncAt: Number(row?.initial_sync_at) || 0, mailboxAt: Number(row?.mailbox_at) || 0 };
}

export function setIgSyncState(db: IgDb, accountId: string, patch: { initialSyncAt?: number; mailboxAt?: number }): void {
  db.run(`INSERT OR IGNORE INTO ig_sync_state (owner_zalo_id) VALUES (?)`, [accountId]);
  if (patch.initialSyncAt !== undefined) {
    db.run(`UPDATE ig_sync_state SET initial_sync_at = ? WHERE owner_zalo_id = ?`, [patch.initialSyncAt, accountId]);
  }
  if (patch.mailboxAt !== undefined) {
    db.run(`UPDATE ig_sync_state SET mailbox_at = ? WHERE owner_zalo_id = ?`, [patch.mailboxAt, accountId]);
  }
}

/** Stored ig_threads row (null when the thread was never seen). */
export interface IgThreadRow {
  thread_id: string;
  is_group: number;
  folder: string;
  admin_ids: string;
  history_cursor: string;
  history_has_more: number;
  history_synced_at: number;
}

export function igThreadRow(db: IgDb, accountId: string, threadId: string): IgThreadRow | null {
  return db.queryOne<IgThreadRow>(
    `SELECT thread_id, is_group, folder, admin_ids, history_cursor, history_has_more, history_synced_at
     FROM ig_threads WHERE owner_zalo_id = ? AND thread_id = ?`,
    [accountId, threadId],
  ) ?? null;
}
