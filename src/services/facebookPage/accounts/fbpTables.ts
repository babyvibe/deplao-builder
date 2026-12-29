/**
 * What the Facebook Page channel keeps beside the shared accounts / contacts / messages tables:
 *  - fbp_accounts: which Messenger account of this Deplao opens the Page (its session is borrowed, never copied);
 *  - fbp_sync_state: the place this computer reached (device id + cursors belong together) and how far the chat list was
 *    read. Not part of the running cloud copy: a restored database goes on from the place of its base copy, and starts over
 *    when Facebook no longer knows that place;
 *  - fbp_threads: per chat, whether its messages were loaded, the Page's read mark, the time after which messages
 *    are known to be missing, and when Facebook was asked for the number of the ad it came from;
 *  - fbp_posts, fbp_comments: posts of the Page and every comment seen under them (comments/commentTables);
 *  - fbp_people: what Facebook tells about a customer (contacts/fbpCard).
 */
import type { FbpDb } from '../fbpDeps';
import type { LineCursors, ThreadMark } from '../line/PageLine';

const TABLES = [
  `CREATE TABLE IF NOT EXISTS fbp_accounts (
    account_id TEXT PRIMARY KEY,
    page_id TEXT NOT NULL,
    profile_id TEXT NOT NULL DEFAULT '',
    host_account_id TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL DEFAULT 0,
    comments_on INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS fbp_sync_state (
    account_id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    cursors TEXT NOT NULL DEFAULT '{}',
    list_state TEXT NOT NULL DEFAULT '',
    list_done_at INTEGER NOT NULL DEFAULT 0,
    seen_at INTEGER NOT NULL DEFAULT 0,
    comments_at INTEGER NOT NULL DEFAULT 0,
    ads_at INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS fbp_threads (
    owner_zalo_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    loaded INTEGER NOT NULL DEFAULT 0,
    has_older INTEGER NOT NULL DEFAULT 1,
    cannot_reply INTEGER NOT NULL DEFAULT 0,
    read_at INTEGER NOT NULL DEFAULT 0,
    gap_at INTEGER NOT NULL DEFAULT 0,
    ad_asked INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner_zalo_id, thread_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_fbp_threads_gap ON fbp_threads(owner_zalo_id) WHERE gap_at > 0`,
  // post_id: number of the post, or item:<row of Facebook's list> while the number is not known.
  `CREATE TABLE IF NOT EXISTS fbp_posts (
    owner_zalo_id TEXT NOT NULL,
    post_id TEXT NOT NULL,
    item_id TEXT NOT NULL DEFAULT '',
    story_id TEXT NOT NULL DEFAULT '',
    feedback_id TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL DEFAULT '',
    picture TEXT NOT NULL DEFAULT '',
    link TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT '',
    posted_at INTEGER NOT NULL DEFAULT 0,
    comments INTEGER NOT NULL DEFAULT 0,
    reactions INTEGER NOT NULL DEFAULT 0,
    shares INTEGER NOT NULL DEFAULT 0,
    changed_at INTEGER NOT NULL DEFAULT 0,
    newest_comment TEXT NOT NULL DEFAULT '',
    is_read INTEGER NOT NULL DEFAULT 1,
    read_to INTEGER NOT NULL DEFAULT 0,
    older TEXT,
    PRIMARY KEY (owner_zalo_id, post_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_fbp_posts_changed ON fbp_posts(owner_zalo_id, changed_at)`,
  // thread_id: the conversation it is shown in, '' = only under the post. data: the rest of FbpStoredComment.
  `CREATE TABLE IF NOT EXISTS fbp_comments (
    owner_zalo_id TEXT NOT NULL,
    comment_id TEXT NOT NULL,
    post_id TEXT NOT NULL,
    parent_id TEXT NOT NULL DEFAULT '',
    root_id TEXT NOT NULL,
    depth INTEGER NOT NULL DEFAULT 0,
    thread_id TEXT NOT NULL DEFAULT '',
    author_id TEXT NOT NULL,
    from_page INTEGER NOT NULL DEFAULT 0,
    at INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    data TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (owner_zalo_id, comment_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_fbp_comments_post ON fbp_comments(owner_zalo_id, post_id, depth, at)`,
  `CREATE INDEX IF NOT EXISTS idx_fbp_comments_root ON fbp_comments(owner_zalo_id, root_id, at)`,
  `CREATE INDEX IF NOT EXISTS idx_fbp_comments_author ON fbp_comments(owner_zalo_id, author_id, at)`,
  // lines: FbpCustomerCard.lines. utc_offset: NULL = not known.
  `CREATE TABLE IF NOT EXISTS fbp_people (
    owner_zalo_id TEXT NOT NULL,
    person_id TEXT NOT NULL,
    link TEXT NOT NULL DEFAULT '',
    lines TEXT NOT NULL DEFAULT '[]',
    utc_offset INTEGER,
    read_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner_zalo_id, person_id)
  )`,
];

/** Columns that came after a table was first made. */
const LATER: Array<[table: string, column: string, type: string]> = [
  ['fbp_accounts', 'comments_on', 'INTEGER NOT NULL DEFAULT 1'],
  ['fbp_sync_state', 'comments_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['fbp_sync_state', 'ads_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['fbp_threads', 'ad_asked', 'INTEGER NOT NULL DEFAULT 0'],
];

const ready = new Set<string>();

/** Creates the tables, once per database file. */
export function ensureFbpTables(db: FbpDb): void {
  const key = String((db as any).getDbPath?.() ?? 'default');
  if (ready.has(key)) return;
  for (const sql of TABLES) db.run(sql);
  for (const [table, column, type] of LATER) {
    if (!db.query<{ name: string }>(`PRAGMA table_info(${table})`).some((c) => c.name === column)) db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  ready.add(key);
}

export function resetFbpTablesForTests(): void {
  ready.clear();
}

/** Everything of an account that only this channel knows (called when the account and its data are removed). */
export function deleteFbpAccountRows(db: FbpDb, accountId: string): void {
  ensureFbpTables(db);
  for (const table of ['fbp_threads', 'fbp_posts', 'fbp_comments', 'fbp_people']) db.run(`DELETE FROM ${table} WHERE owner_zalo_id = ?`, [accountId]);
  db.run(`DELETE FROM fbp_sync_state WHERE account_id = ?`, [accountId]);
  db.run(`DELETE FROM fbp_accounts WHERE account_id = ?`, [accountId]);
}

// ─── Which Messenger account opens the Page ─────────────────────────────────

export interface FbpBinding { accountId: string; pageId: string; profileId: string; hostAccountId: string }

const toBinding = (r: any): FbpBinding => ({
  accountId: String(r.account_id), pageId: String(r.page_id), profileId: String(r.profile_id || ''), hostAccountId: String(r.host_account_id || ''),
});

export function fbpBinding(db: FbpDb, accountId: string): FbpBinding | null {
  const row = db.queryOne<any>(`SELECT account_id, page_id, profile_id, host_account_id FROM fbp_accounts WHERE account_id = ?`, [accountId]);
  return row ? toBinding(row) : null;
}

/** The Pages opened with one Messenger account. */
export function fbpBindingsOfHost(db: FbpDb, hostAccountId: string): FbpBinding[] {
  return db.query<any>(`SELECT account_id, page_id, profile_id, host_account_id FROM fbp_accounts WHERE host_account_id = ?`, [hostAccountId]).map(toBinding);
}

export function saveFbpBinding(db: FbpDb, b: FbpBinding, now: number): void {
  db.run(
    `INSERT INTO fbp_accounts (account_id, page_id, profile_id, host_account_id, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(account_id) DO UPDATE SET host_account_id = excluded.host_account_id, updated_at = excluded.updated_at,
       profile_id = CASE WHEN excluded.profile_id != '' THEN excluded.profile_id ELSE fbp_accounts.profile_id END`,
    [b.accountId, b.pageId, b.profileId, b.hostAccountId, now],
  );
}

// ─── Place reached ──────────────────────────────────────────────────────────

/** Reading the chat list, page by page. Kept until it is done, so an interrupted run goes on where it stopped. */
export interface FbpListState {
  /** first: every chat. again: the server forgot the place reached, so only chats with news since then. */
  kind: 'first' | 'again';
  /** The last chat read; null = from the top. */
  mark: ThreadMark | null;
  /** Everything up to here was known before (0 = nothing was). */
  since: number;
  /** How often the page behind the mark stayed out. */
  silent?: number;
}

export interface FbpSyncState {
  deviceId: string;
  cursors: LineCursors;
  /** null = the list needs no reading. */
  list: FbpListState | null;
  listDoneAt: number;
  /** When the server last told us something: whatever is newer may have been missed. */
  seenAt: number;
}

function parse<T>(raw: unknown, fallback: T): T {
  try { return (JSON.parse(String(raw || '')) as T) ?? fallback; } catch { return fallback; }
}

const FIRST: FbpListState = { kind: 'first', mark: null, since: 0 };

/** The state of a Page on this machine; a Page without one gets it with a new device id. */
export function fbpSyncState(db: FbpDb, accountId: string, newDeviceId: () => string): FbpSyncState {
  const read = () => db.queryOne<any>(`SELECT device_id, cursors, list_state, list_done_at, seen_at FROM fbp_sync_state WHERE account_id = ?`, [accountId]);
  let row = read();
  if (!row) {
    db.run(`INSERT OR IGNORE INTO fbp_sync_state (account_id, device_id, list_state) VALUES (?, ?, ?)`, [accountId, newDeviceId(), JSON.stringify(FIRST)]);
    row = read();
  }
  return {
    deviceId: String(row?.device_id || ''), cursors: parse<LineCursors>(row?.cursors, {}), list: parse<FbpListState | null>(row?.list_state, null),
    listDoneAt: Number(row?.list_done_at) || 0, seenAt: Number(row?.seen_at) || 0,
  };
}

export function fbpListState(db: FbpDb, accountId: string): FbpListState | null {
  return parse<FbpListState | null>(db.queryOne<any>(`SELECT list_state FROM fbp_sync_state WHERE account_id = ?`, [accountId])?.list_state, null);
}

/** The place a batch moved to, or nothing: always a write, so that a transaction that starts with it holds the write lock. */
export function saveFbpCursors(db: FbpDb, accountId: string, cursors: LineCursors | null, seenAt: number): void {
  db.run(
    `UPDATE fbp_sync_state SET cursors = COALESCE(?, cursors), seen_at = MAX(seen_at, ?) WHERE account_id = ?`,
    [cursors ? JSON.stringify(cursors) : null, cursors ? seenAt : 0, accountId],
  );
}

export function saveFbpListState(db: FbpDb, accountId: string, list: FbpListState | null, doneAt = 0): void {
  db.run(`UPDATE fbp_sync_state SET list_state = ?, list_done_at = MAX(list_done_at, ?) WHERE account_id = ?`, [list ? JSON.stringify(list) : '', doneAt, accountId]);
}

/** The two clocks may disagree a little: what came just before the last news is looked at again. */
const CLOCK_MARGIN_MS = 60_000;

/** The server does not know the place reached any more: the list has to show what came since then. */
export function restartFbpList(db: FbpDb, accountId: string): void {
  const row = db.queryOne<any>(`SELECT list_state, list_done_at, seen_at FROM fbp_sync_state WHERE account_id = ?`, [accountId]);
  const running = parse<FbpListState | null>(row?.list_state, null);
  // A run that never finished keeps its own, older beginning.
  const since = running?.since || Math.max(0, (Number(row?.seen_at) || 0) - CLOCK_MARGIN_MS);
  const kind = running?.kind === 'first' || !Number(row?.list_done_at) ? 'first' : 'again';
  saveFbpListState(db, accountId, { kind, mark: null, since });
}

/** Conversations from ads with a message up to this time are marked (0 = nobody looked for them yet). */
export const fbpAdsAt = (db: FbpDb, accountId: string): number =>
  Number(db.queryOne<any>(`SELECT ads_at FROM fbp_sync_state WHERE account_id = ?`, [accountId])?.ads_at) || 0;

export function saveFbpAdsAt(db: FbpDb, accountId: string, at: number): void {
  db.run(`UPDATE fbp_sync_state SET ads_at = MAX(ads_at, ?) WHERE account_id = ?`, [at, accountId]);
}

// ─── Chats ──────────────────────────────────────────────────────────────────

export interface FbpThreadState {
  /** At least one page of its messages was loaded (the list alone brings only the newest one). */
  loaded: boolean;
  hasOlder: boolean;
  cannotReply: boolean;
  /** The Page has read up to here. */
  readAt: number;
  /** Messages after this time are missing (0 = none). */
  gapAt: number;
  /** When Facebook was asked for the number of the ad it came from (0 = never). */
  adAsked: number;
}

export function fbpThread(db: FbpDb, accountId: string, threadId: string): FbpThreadState {
  const r = db.queryOne<any>(
    `SELECT loaded, has_older, cannot_reply, read_at, gap_at, ad_asked FROM fbp_threads WHERE owner_zalo_id = ? AND thread_id = ?`, [accountId, threadId],
  );
  return {
    loaded: Number(r?.loaded) === 1, hasOlder: r ? Number(r.has_older) === 1 : true, cannotReply: Number(r?.cannot_reply) === 1,
    readAt: Number(r?.read_at) || 0, gapAt: Number(r?.gap_at) || 0, adAsked: Number(r?.ad_asked) || 0,
  };
}

const COLUMNS: Record<keyof FbpThreadState, string> = {
  loaded: 'loaded', hasOlder: 'has_older', cannotReply: 'cannot_reply', readAt: 'read_at', gapAt: 'gap_at', adAsked: 'ad_asked',
};

export function saveFbpThread(db: FbpDb, accountId: string, threadId: string, patch: Partial<FbpThreadState>): void {
  const entries = Object.entries(patch) as Array<[keyof FbpThreadState, boolean | number]>;
  if (!entries.length) return;
  const names = entries.map(([key]) => COLUMNS[key]);
  db.run(
    `INSERT INTO fbp_threads (owner_zalo_id, thread_id, ${names.join(', ')}) VALUES (?, ?, ${names.map(() => '?').join(', ')})
     ON CONFLICT(owner_zalo_id, thread_id) DO UPDATE SET ${names.map((n) => `${n} = excluded.${n}`).join(', ')}`,
    [accountId, threadId, ...entries.map(([, value]) => Number(value))],
  );
}
