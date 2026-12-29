/**
 * Upkeep of the message search index (messages_fts, layout in shared/chat/messageSearch.ts).
 *
 *  - ensureMessageSearchIndex: when a DB opens. Schema only (milliseconds): an old index is renamed (dropping it frees every
 *    page of it, up to a few hundred MB, on the main thread), the v2 table and its triggers are created, and the rows to index
 *    are written down as a backfill state. Triggers that went missing are put back (a migration that rebuilt the messages
 *    table dropped them once, and 91 % of the messages were never indexed after that).
 *  - runMessageSearchBackfill: indexes the existing messages in small batches, newest first (recent messages are searchable
 *    first), with the event loop free in between. The caller decides when it may run (app settled, a few quiet minutes).
 *  - retiredIndexSlices, dropRetiredIndexTable: remove an old index, first its pages in small slices, then the empty table.
 *  - ensureMessageSearchIndex with `damaged`: the index in use is broken. Saving a message writes into it too (triggers), so nothing could be saved any
 *    more: it is put aside like an old one, a new one takes its place and fills again in the background.
 *
 * The functions take the connection, so the tests run them on node:sqlite.
 */
import {
  MESSAGE_FTS_CREATE_SQL, MESSAGE_FTS_TRIGGER_NAMES, isCurrentMessageFtsSql, messageFtsTriggerSql, messageSearchBodySql,
} from '../../../shared/chat/messageSearch';

export interface SqlConn {
  exec(sql: string): unknown;
  prepare(sql: string): { run(...params: any[]): any; get(...params: any[]): any; all(...params: any[]): any[] };
}

/** app_settings key of the backfill state; no row = nothing left to index. */
export const MESSAGE_FTS_STATE_KEY = 'messages_fts_backfill';
/** Old indexes waiting to be dropped: messages_fts_old_<time>. */
const RETIRED_PREFIX = 'messages_fts_old_';

/**
 * Rows still to index: every message with rowid ≤ `next` (going down to 0). `total` = the highest rowid when it started (for
 * the progress). 'full' = a new, empty index; 'gap' = the index existed without its triggers for a while: also drop index rows
 * of messages deleted meanwhile.
 */
export interface MessageFtsBackfillState {
  next: number;
  total: number;
  mode: 'full' | 'gap';
}

export type EnsureResult = 'ok' | 'created' | 'triggers' | 'unsupported';

function inSavepoint<T>(conn: SqlConn, fn: () => T): T {
  conn.exec('SAVEPOINT messages_fts_upkeep');
  try {
    const out = fn();
    conn.exec('RELEASE messages_fts_upkeep');
    return out;
  } catch (err) {
    try {
      conn.exec('ROLLBACK TO messages_fts_upkeep');
      conn.exec('RELEASE messages_fts_upkeep');
    } catch { /* the savepoint is gone already */ }
    throw err;
  }
}

const normalizeSql = (sql: unknown) => String(sql ?? '').replace(/\s+/g, ' ').trim();

function maxMessageRowid(conn: SqlConn): number {
  return Number(conn.prepare('SELECT max(rowid) AS n FROM messages').get()?.n) || 0;
}

function hasSettingsTable(conn: SqlConn): boolean {
  return !!conn.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'app_settings'").get();
}

/** The stored app_settings value → state (null = nothing left / unreadable). */
export function parseBackfillState(raw: unknown): MessageFtsBackfillState | null {
  if (!raw) return null;
  try {
    const state = JSON.parse(String(raw));
    const next = Math.floor(Number(state?.next));
    const total = Math.floor(Number(state?.total));
    if (!(next > 0) || !(total > 0)) return null;
    return { next, total: Math.max(total, next), mode: state?.mode === 'gap' ? 'gap' : 'full' };
  } catch {
    return null;
  }
}

export function readBackfillState(conn: SqlConn): MessageFtsBackfillState | null {
  if (!hasSettingsTable(conn)) return null;
  return parseBackfillState(conn.prepare('SELECT value FROM app_settings WHERE key = ?').get(MESSAGE_FTS_STATE_KEY)?.value);
}

export function writeBackfillState(conn: SqlConn, state: MessageFtsBackfillState | null): void {
  if (!hasSettingsTable(conn)) return;
  if (!state || state.next <= 0) {
    conn.prepare('DELETE FROM app_settings WHERE key = ?').run(MESSAGE_FTS_STATE_KEY);
    return;
  }
  conn.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(MESSAGE_FTS_STATE_KEY, JSON.stringify(state));
}

/** Share of the index already built (0-100), null when nothing is left. */
export function backfillPercent(state: MessageFtsBackfillState | null): number | null {
  if (!state) return null;
  return Math.max(0, Math.min(99, Math.floor((100 * (state.total - state.next)) / state.total)));
}

function triggersCurrent(conn: SqlConn): boolean {
  const rows = conn.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'messages'").all();
  const byName = new Map(rows.map((r: any) => [String(r.name), normalizeSql(r.sql)]));
  const expected = messageFtsTriggerSql();
  return MESSAGE_FTS_TRIGGER_NAMES.every((name, i) => byName.get(name) === normalizeSql(expected[i]));
}

/**
 * Moves the old index out of the way: a rename is instant, the DROP of a large index is not (done later when the machine is
 * idle). A rename re-checks every trigger / view of the schema, so a broken one elsewhere makes it fail: then drop it now.
 */
function retireOldIndex(conn: SqlConn, newName: string): void {
  conn.exec('SAVEPOINT messages_fts_retire');
  try {
    conn.exec(`ALTER TABLE messages_fts RENAME TO ${newName}`);
    conn.exec('RELEASE messages_fts_retire');
  } catch {
    conn.exec('ROLLBACK TO messages_fts_retire');
    conn.exec('RELEASE messages_fts_retire');
    conn.exec('DROP TABLE messages_fts');
  }
}

function installTriggers(conn: SqlConn): void {
  for (const name of MESSAGE_FTS_TRIGGER_NAMES) conn.exec(`DROP TRIGGER IF EXISTS ${name}`);
  for (const sql of messageFtsTriggerSql()) conn.exec(sql);
}

/** A statement failed because the search index is broken, not the messages themselves. */
export function isSearchIndexDamage(err: any): boolean {
  return /^SQLITE_CORRUPT_VTAB/.test(String(err?.code || '')) || /^fts5: corruption/i.test(String(err?.message || ''));
}

/** When a DB opens (after createTables / migrate). Schema work only; the rows are indexed later by runMessageSearchBackfill. */
export function ensureMessageSearchIndex(conn: SqlConn, now = Date.now(), opts: { damaged?: boolean } = {}): EnsureResult {
  if (!conn.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'messages'").get()) return 'ok';
  const table = conn.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts'").get();
  if (!table || opts.damaged || !isCurrentMessageFtsSql(table.sql)) {
    let noFts5 = false;
    try {
      inSavepoint(conn, () => {
        // Old triggers first: they write into "messages_fts" by name, which is about to be the new table
        for (const name of MESSAGE_FTS_TRIGGER_NAMES) conn.exec(`DROP TRIGGER IF EXISTS ${name}`);
        if (table) retireOldIndex(conn, `${RETIRED_PREFIX}${Math.floor(now)}`);
        try {
          conn.exec(MESSAGE_FTS_CREATE_SQL);
        } catch (err) {
          noFts5 = true;
          throw err;
        }
        installTriggers(conn);
        const max = maxMessageRowid(conn);
        writeBackfillState(conn, max > 0 ? { next: max, total: max, mode: 'full' } : null);
      });
      return 'created';
    } catch (err) {
      // This SQLite build has no FTS5: the search uses LIKE on recent messages
      if (noFts5) return 'unsupported';
      throw err;
    }
  }
  if (!triggersCurrent(conn)) {
    inSavepoint(conn, () => {
      installTriggers(conn);
      if (!readBackfillState(conn)) {
        const max = maxMessageRowid(conn);
        if (max > 0) writeBackfillState(conn, { next: max, total: max, mode: 'gap' });
      }
    });
    return 'triggers';
  }
  return 'ok';
}

let insertSqlCache = '';
function insertWindowSql(): string {
  if (!insertSqlCache) {
    insertSqlCache = `INSERT INTO messages_fts(rowid, body, owner_zalo_id, thread_id)
      SELECT m.rowid, ${messageSearchBodySql('m')}, m.owner_zalo_id, m.thread_id FROM messages AS m
      WHERE m.rowid > ? AND m.rowid <= ? AND NOT EXISTS (SELECT 1 FROM messages_fts AS f WHERE f.rowid = m.rowid)`;
  }
  return insertSqlCache;
}

const DELETE_STALE_SQL = `DELETE FROM messages_fts WHERE rowid IN (
  SELECT f.rowid FROM messages_fts AS f WHERE f.rowid > ? AND f.rowid <= ?
    AND NOT EXISTS (SELECT 1 FROM messages AS m WHERE m.rowid = f.rowid))`;

/**
 * One batch: indexes the messages with rowid in (next - span, next] that are not indexed yet (the triggers already index the
 * new and edited ones), 'gap' also drops index rows of deleted messages, and moves the state down, all in one savepoint.
 */
export function backfillStep(conn: SqlConn, state: MessageFtsBackfillState, span: number): {
  state: MessageFtsBackfillState | null; inserted: number; removed: number;
} {
  const hi = state.next;
  const lo = Math.max(0, hi - Math.max(1, Math.floor(span)));
  return inSavepoint(conn, () => {
    const inserted = Number(conn.prepare(insertWindowSql()).run(lo, hi)?.changes) || 0;
    const removed = state.mode === 'gap' ? Number(conn.prepare(DELETE_STALE_SQL).run(lo, hi)?.changes) || 0 : 0;
    const next: MessageFtsBackfillState | null = lo > 0 ? { ...state, next: lo } : null;
    writeBackfillState(conn, next);
    return { state: next, inserted, removed };
  });
}

export interface BackfillRunDeps {
  /** The DB to fill; null or another connection = the DB was switched: stop (the state stays in that DB for its next open). */
  conn: () => SqlConn | null;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** > 0 = wait this long before the next batch (the machine just woke up, is asleep…). */
  holdMs: () => number;
  /** After a batch: merges the index segments it left behind (messageSearchMerge.ts), in small steps. */
  merge?: () => Promise<unknown>;
  log: (message: string) => void;
}

export interface BackfillRunOptions {
  /** rowids per batch at the start (adapted to keep one batch around 10-30 ms). */
  span?: number;
  /** Pause between two batches. */
  pauseMs?: number;
}

const MIN_SPAN = 100;
const MAX_SPAN = 20_000;
/** A pause that came back this much later than asked = the main thread is busy (UI, sync…): wait longer. */
const BUSY_LAG_MS = 80;
const BUSY_BACKOFF_MS = 2_000;

/** Fills the index batch by batch. 'idle' = nothing to do, 'done' = finished, 'stopped' = the DB changed. */
export async function runMessageSearchBackfill(deps: BackfillRunDeps, options: BackfillRunOptions = {}): Promise<'idle' | 'done' | 'stopped'> {
  const target = deps.conn();
  if (!target) return 'stopped';
  let state = readBackfillState(target);
  if (!state) return 'idle';
  const pauseMs = Math.max(0, options.pauseMs ?? 200);
  let span = Math.min(MAX_SPAN, Math.max(1, Math.floor(options.span ?? 2_000)));
  const started = deps.now();
  let inserted = 0;
  let removed = 0;
  let loggedTenth = Math.floor((backfillPercent(state) ?? 0) / 10);
  deps.log(`[Tìm kiếm] Lập chỉ mục tin nhắn: bắt đầu (${state.mode === 'gap' ? 'bù chỗ thiếu' : 'toàn bộ'}, đã xong ${backfillPercent(state)}%)`);
  while (state) {
    const hold = deps.holdMs();
    if (hold > 0) {
      await deps.sleep(hold);
      continue;
    }
    if (deps.conn() !== target) return 'stopped';
    const t0 = deps.now();
    const step = backfillStep(target, state, span);
    const took = deps.now() - t0;
    inserted += step.inserted;
    removed += step.removed;
    state = step.state;
    if (took < 10 && span < MAX_SPAN) span = Math.min(MAX_SPAN, Math.ceil(span * 1.5));
    else if (took > 30 && span > MIN_SPAN) span = Math.max(MIN_SPAN, Math.round(span / 2));
    const tenth = Math.floor((backfillPercent(state) ?? 100) / 10);
    if (state && tenth > loggedTenth) {
      loggedTenth = tenth;
      deps.log(`[Tìm kiếm] Lập chỉ mục tin nhắn: ${tenth * 10}%`);
    }
    if (!state) break;
    await deps.merge?.();
    const before = deps.now();
    await deps.sleep(pauseMs);
    if (deps.now() - before - pauseMs > BUSY_LAG_MS) await deps.sleep(BUSY_BACKOFF_MS);
  }
  const seconds = Math.round((deps.now() - started) / 1000);
  deps.log(`[Tìm kiếm] Lập chỉ mục tin nhắn xong: ${inserted} tin${removed ? `, bỏ ${removed} dòng của tin đã xoá` : ''}, ${seconds} s`);
  return 'done';
}

/** Old indexes renamed by ensureMessageSearchIndex. */
export function listRetiredIndexTables(conn: SqlConn): string[] {
  return conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%'").all()
    .map((r: any) => String(r.name))
    .filter(name => name.startsWith(RETIRED_PREFIX) && /^messages_fts_old_\d+$/.test(name));
}

/** Tables of an FTS5 index that hold its pages. */
const INDEX_PAGE_TABLES = ['data', 'content', 'docsize'] as const;

/**
 * Deletes that empty an old index bit by bit (each returns how many rows went): dropping it in one go frees a few hundred MB on the main thread. The
 * tables belong to a virtual table: better-sqlite3 lets nobody write into them unless the connection is in "unsafe" mode (the caller sees to that).
 */
export function retiredIndexSlices(conn: SqlConn, name: string): Array<(limit: number) => number> {
  if (!/^messages_fts_old_\d+$/.test(name)) return [];
  return INDEX_PAGE_TABLES
    .map(part => `${name}_${part}`)
    .filter(table => !!conn.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(table))
    // Ids up to 10 of _data describe the index itself: the DROP still needs them
    .map(table => (limit: number) => Number(conn.prepare(
      `DELETE FROM "${table}" WHERE id IN (SELECT id FROM "${table}" WHERE id > ${table.endsWith('_data') ? 10 : 0} LIMIT ?)`,
    ).run(limit)?.changes) || 0);
}

/** Drops one old index: quick once retiredIndexSlices has emptied it. */
export function dropRetiredIndexTable(conn: SqlConn, name: string): void {
  if (!/^messages_fts_old_\d+$/.test(name)) return;
  conn.exec(`DROP TABLE IF EXISTS "${name}"`);
}
