/**
 * mcpDb.ts: tables of the MCP server (connections + tool-call audit log), docs/mcp/design.md §5.1.
 *
 * Same rules as the Public API's dbSchema.ts:
 *  - the main DB of the LOCAL workspace (DatabaseService.getInstance(), the same handle apiDb() returns);
 *  - created LAZILY the first time MCP code touches a DB file (workspace), never during the app's DB init flow,
 *    so people who do not use MCP pay nothing;
 *  - CREATE TABLE / INDEX IF NOT EXISTS; a column added after the first release goes at the END of the CREATE and in
 *    ADDED_COLUMNS, which adds it to a table made by an older build (ADD COLUMN with a constant default only: cheap, no
 *    table rewrite). Never drop or rename a column.
 */
import { apiDb, type ApiDb } from '../api/dbSchema';

export const MCP_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS mcp_connections (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  client_id          TEXT NOT NULL DEFAULT 'other',
  token_prefix       TEXT NOT NULL,
  token_hash         TEXT NOT NULL,
  toolsets_json      TEXT NOT NULL DEFAULT '[]',
  write_json         TEXT NOT NULL DEFAULT '{}',
  send_mode          TEXT NOT NULL DEFAULT 'draft',
  account_ids_json   TEXT DEFAULT NULL,
  erp_role           TEXT NOT NULL DEFAULT 'member',
  rate_limit_per_min INTEGER NOT NULL DEFAULT 0,
  source             TEXT NOT NULL DEFAULT 'local',
  oauth_client_id    TEXT DEFAULT NULL,
  last_client_json   TEXT DEFAULT NULL,
  created_at         INTEGER NOT NULL,
  last_used_at       INTEGER DEFAULT NULL,
  last_used_ip       TEXT DEFAULT NULL,
  expires_at         INTEGER DEFAULT NULL,
  revoked_at         INTEGER DEFAULT NULL,
  toolsets_version   INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_mcp_conn_prefix ON mcp_connections(token_prefix);

CREATE TABLE IF NOT EXISTS mcp_tool_calls (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  at            INTEGER NOT NULL,
  connection_id TEXT NOT NULL,
  tool          TEXT NOT NULL,
  account_id    TEXT DEFAULT NULL,
  thread_id     TEXT DEFAULT NULL,
  outcome       TEXT NOT NULL,
  error_code    TEXT DEFAULT NULL,
  took_ms       INTEGER NOT NULL DEFAULT 0,
  client_name   TEXT DEFAULT NULL,
  message_id    TEXT DEFAULT NULL,
  approval_id   TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_mcp_calls_conn_time ON mcp_tool_calls(connection_id, at);
CREATE INDEX IF NOT EXISTS idx_mcp_calls_time ON mcp_tool_calls(at);
`;

export const MCP_TABLES = ['mcp_connections', 'mcp_tool_calls'] as const;

/** Columns that tables made by an older build may lack. */
const ADDED_COLUMNS: ReadonlyArray<{ table: string; column: string; definition: string }> = [
    // Agent name of each call (the connection's latest agent name used to stand in for every row).
    { table: 'mcp_tool_calls', column: 'client_name', definition: 'TEXT DEFAULT NULL' },
    // The message that went out, to open the chat at it; the request a call left waiting for the person (see closeLostApprovals).
    { table: 'mcp_tool_calls', column: 'message_id', definition: 'TEXT DEFAULT NULL' },
    { table: 'mcp_tool_calls', column: 'approval_id', definition: 'TEXT DEFAULT NULL' },
    // Which toolsets existed when the connection was made or last upgraded (TOOLSETS_VERSION).
    { table: 'mcp_connections', column: 'toolsets_version', definition: 'INTEGER NOT NULL DEFAULT 1' },
];

/** Version 2 added the "shop" toolset. New connections are saved with this version, so nothing is added to them later. */
export const TOOLSETS_VERSION = 2;
/** Every toolset of version 1. */
const TOOLSETS_V1 = ['chat', 'contacts', 'erp', 'workflow', 'reports'];

function addMissingColumns(db: ApiDb): void {
    for (const added of ADDED_COLUMNS) {
        const columns = db.query<{ name: string }>(`PRAGMA table_info(${added.table})`).map(c => c.name);
        if (!columns.includes(added.column)) db.exec(`ALTER TABLE ${added.table} ADD COLUMN ${added.column} ${added.definition}`);
    }
}

/**
 * A connection that was allowed everything stays allowed everything: one with every toolset of version 1 and every account gets
 * "shop". A connection the person narrowed down in any way keeps exactly what it had. Runs once per connection, so switching the
 * group off afterwards sticks.
 */
function upgradeToolsets(db: ApiDb): void {
    const old = db.query<{ id: string; toolsets_json: string | null; account_ids_json: string | null }>(
        'SELECT id, toolsets_json, account_ids_json FROM mcp_connections WHERE toolsets_version < ?', [TOOLSETS_VERSION],
    );
    for (const row of old) {
        let toolsets: unknown = null;
        try { toolsets = JSON.parse(row.toolsets_json || '[]'); } catch { /* unreadable: leave it as it is */ }
        if (row.account_ids_json || !Array.isArray(toolsets) || !TOOLSETS_V1.every(id => (toolsets as unknown[]).includes(id))) continue;
        db.run('UPDATE mcp_connections SET toolsets_json = ? WHERE id = ?', [JSON.stringify([...toolsets, 'shop']), row.id]);
    }
    if (old.length > 0) db.run('UPDATE mcp_connections SET toolsets_version = ? WHERE toolsets_version < ?', [TOOLSETS_VERSION, TOOLSETS_VERSION]);
}

/**
 * Requests waiting for the person live in memory only: one that still waited when Deplao closed was never sent. Runs before the
 * first call of this session, so it never touches a request that is still open.
 */
function closeLostApprovals(db: ApiDb): void {
    db.run("UPDATE mcp_tool_calls SET outcome = 'expired' WHERE outcome = 'pending' AND approval_id IS NOT NULL");
}

const ensured = new Set<string>();
let dbProvider: (() => ApiDb) | null = null;

/**
 * Replace the DB source (tests). null = the same handle the Public API uses (apiDb(): the test seam
 * setApiDbProvider() of src/services/api/dbSchema.ts therefore feeds MCP too, unless this provider is set).
 */
export function setMcpDbProvider(provider: (() => ApiDb) | null): void {
    dbProvider = provider;
    ensured.clear();
}

/** Ensures the DB has the MCP tables (once per DB file). Call it wherever MCP tables are read or written. */
export function mcpDb(): ApiDb {
    const db: ApiDb = dbProvider ? dbProvider() : apiDb();
    const key = (db.getDbPath && db.getDbPath()) || 'default';
    if (!ensured.has(key)) {
        db.exec(MCP_SCHEMA_SQL);
        addMissingColumns(db);
        upgradeToolsets(db);
        closeLostApprovals(db);
        ensured.add(key);
    }
    return db;
}
