/**
 * McpConnectionService: issues, verifies, edits and revokes MCP connections (one per AI agent), docs/mcp/design.md §5.1.
 *
 * Token = "dpm_" + 43 random base62 characters (~256 bits), the same recipe as the Public API's "dpk_" keys
 * (src/services/api/auth/ApiKeyService.ts). The DB only keeps a lookup prefix (12 characters after "dpm_") and the
 * SHA-256 of the whole token; the token itself is returned once, by create() / rotate(), and is never logged.
 *
 * verify() looks the prefix up (60 s cache like ApiKeyService, cleared by every change made here), compares hashes with
 * crypto.timingSafeEqual and returns the connection plus its principal (auth/scopes.ts). touch() records use.
 */
import * as crypto from 'crypto';
import { TOOLSETS_VERSION, mcpDb } from '../mcpDb';
import type { McpAuthenticator, McpRequestAuth } from '../contracts';
import { buildMcpPrincipal } from './scopes';
import { ApiError } from '../../api/types';
import { tr } from '../../../shared/i18n';
import {
    MCP_DEFAULT_SEND_MODE, MCP_DEFAULT_TOOLSETS, MCP_DEFAULT_WRITE, MCP_ERP_ROLES, MCP_SEND_MODES,
    MCP_TOKEN_PREFIX, MCP_TOKEN_RE, MCP_TOOLSETS, MCP_WRITE_KEYS,
    type McpConnectionInput, type McpConnectionSource, type McpConnectionView, type McpErpRole, type McpLastClient,
    type McpSendMode, type McpToolsetId, type McpWritePermissions,
} from '../../../shared/mcp/types';

const TOKEN_BODY_LENGTH = 43;
/** Characters of the token body kept in the DB to find the row (the full token is never stored). */
const LOOKUP_PREFIX_LENGTH = 12;
/** Characters shown in the UI to tell tokens apart: "dpm_" + 4. */
const DISPLAY_PREFIX_LENGTH = 4;
const VERIFY_CACHE_MS = 60_000;
const TOUCH_INTERVAL_MS = 60_000;
const ACTIVE_WINDOW_MS = 5 * 60_000;
const NAME_MAX = 100;
const MAX_RATE_LIMIT = 1_000_000;
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const SOURCES: McpConnectionSource[] = ['local', 'oauth', 'remote_header'];
const CLIENT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** Fallback names for the default connection name (the agent catalog of phase C has the authoritative list). */
const CLIENT_NAMES: Record<string, string> = {
    'claude-desktop': 'Claude Desktop', 'claude-code': 'Claude Code', chatgpt: 'ChatGPT web', cursor: 'Cursor',
    vscode: 'VS Code Copilot', 'gemini-cli': 'Gemini CLI', antigravity: 'Antigravity', codex: 'ChatGPT',
    windsurf: 'Windsurf', cline: 'Cline', zed: 'Zed', 'lm-studio': 'LM Studio', n8n: 'n8n', jetbrains: 'JetBrains',
    'claude-web': 'Claude web',
};

/** Fields of a connection that can change after creation (every one optional; `write` merges into the current switches). */
export type McpConnectionPatch = Partial<Omit<McpConnectionInput, 'write'>> & { write?: Partial<McpWritePermissions> };

export interface McpConnectionCreateOptions {
    /** Defaults to 'local'. 'oauth' / 'remote_header' are used by the remote phase. */
    source?: McpConnectionSource;
    oauthClientId?: string | null;
}

interface Row {
    id: string; name: string; client_id: string; token_prefix: string; token_hash: string;
    toolsets_json: string; write_json: string; send_mode: string; account_ids_json: string | null;
    erp_role: string; rate_limit_per_min: number; source: string; oauth_client_id: string | null;
    last_client_json: string | null; created_at: number; last_used_at: number | null; last_used_ip: string | null;
    expires_at: number | null; revoked_at: number | null;
}

interface TouchState {
    /** epoch ms of the last last_used_at write (0 = never written). */
    writtenAt: number;
    client: McpLastClient | null;
    /** No call recorded yet on this connection (last_used_at was NULL when first seen). */
    firstEver: boolean;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function validation(message: string, details?: any): ApiError {
    return new ApiError(400, 'VALIDATION_ERROR', message, details);
}

function sha256(value: string): string {
    return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function randomBase62(length: number): string {
    let out = '';
    while (out.length < length) {
        const bytes = crypto.randomBytes(length * 2);
        for (const b of bytes) {
            // Drop bytes >= 248 so the distribution is not skewed (248 = 62 * 4).
            if (b >= 248) continue;
            out += BASE62[b % 62];
            if (out.length === length) break;
        }
    }
    return out;
}

/** Whether a string has the shape of an MCP token ("dpm_" + 43 base62). API keys ("dpk_") never match. */
export function looksLikeMcpToken(token: unknown): token is string {
    return typeof token === 'string' && MCP_TOKEN_RE.test(token);
}

function parseJson(raw: string | null | undefined): unknown {
    if (raw === null || raw === undefined || raw === '') return undefined;
    try { return JSON.parse(raw); } catch { return undefined; }
}

function uniqueStrings(list: unknown[]): string[] {
    return Array.from(new Set(list.map(v => String(v ?? '').trim()).filter(Boolean)));
}

function normalizeToolsets(value: unknown): McpToolsetId[] {
    const set = new Set(Array.isArray(value) ? value.map(String) : []);
    return MCP_TOOLSETS.filter(t => set.has(t));
}

function normalizeWrite(value: unknown, base: McpWritePermissions = MCP_DEFAULT_WRITE): McpWritePermissions {
    const src = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    const pick = (key: keyof McpWritePermissions): boolean => (key in src ? src[key] === true : base[key]);
    const out = { ...MCP_DEFAULT_WRITE };
    for (const key of MCP_WRITE_KEYS) out[key] = pick(key);
    return out;
}

/** null = every account. A stored value that is not a list denies every account instead of widening access. */
function parseAccounts(raw: string | null): string[] | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const v = parseJson(raw);
    return Array.isArray(v) ? uniqueStrings(v) : [];
}

function str(value: unknown, max: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    // Strip control characters: these strings come from the agent and end up in the UI.
    const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
    return clean || undefined;
}

function cleanClient(value: Partial<McpLastClient> | null | undefined): Partial<McpLastClient> {
    const out: Partial<McpLastClient> = {};
    if (!value || typeof value !== 'object') return out;
    const name = str(value.name, 100);
    const version = str(value.version, 50);
    const userAgent = str(value.userAgent, 200);
    const protocolVersion = str(value.protocolVersion, 30);
    if (name) out.name = name;
    if (version) out.version = version;
    if (userAgent) out.userAgent = userAgent;
    if (protocolVersion) out.protocolVersion = protocolVersion;
    return out;
}

function parseLastClient(raw: string | null): McpLastClient | null {
    const v = parseJson(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const c = cleanClient(v as Partial<McpLastClient>);
    return { ...c, at: Number((v as any).at) || 0 };
}

/** New agent name / version (or user agent, for clients that never say their name) compared with what was recorded. */
function agentChanged(prev: McpLastClient | null, inc: Partial<McpLastClient>): boolean {
    if (inc.name || inc.version) {
        return !prev || (prev.name || '') !== (inc.name || '') || (prev.version || '') !== (inc.version || '');
    }
    if (inc.userAgent) {
        // A call that only carries a User-Agent never overrides a known name / version (stateless servers see clientInfo once).
        return !prev || (!prev.name && !prev.version && (prev.userAgent || '') !== inc.userAgent);
    }
    return false;
}

function mergeClient(prev: McpLastClient | null, inc: Partial<McpLastClient>, now: number): McpLastClient | null {
    const named = !!(inc.name || inc.version);
    const identity = named ? { name: inc.name, version: inc.version } : { name: prev?.name, version: prev?.version };
    const merged: McpLastClient = { at: now };
    if (identity.name) merged.name = identity.name;
    if (identity.version) merged.version = identity.version;
    // The User-Agent stays the one that came with the recorded name, so the pair still identifies that agent (agentNames.ts).
    const keepPrevUa = !named && !!(prev?.name || prev?.version);
    const userAgent = keepPrevUa ? (prev?.userAgent || inc.userAgent) : (inc.userAgent || prev?.userAgent);
    if (userAgent) merged.userAgent = userAgent;
    const protocolVersion = inc.protocolVersion || prev?.protocolVersion;
    if (protocolVersion) merged.protocolVersion = protocolVersion;
    return merged.name || merged.version || merged.userAgent || merged.protocolVersion ? merged : null;
}

function toView(row: Row): McpConnectionView {
    const sendMode = (MCP_SEND_MODES as readonly string[]).includes(row.send_mode) ? row.send_mode as McpSendMode : 'none';
    const erpRole = (MCP_ERP_ROLES as readonly string[]).includes(row.erp_role) ? row.erp_role as McpErpRole : 'guest';
    return {
        id: row.id,
        name: row.name,
        clientId: row.client_id || 'other',
        tokenPrefix: MCP_TOKEN_PREFIX + String(row.token_prefix || '').slice(0, DISPLAY_PREFIX_LENGTH),
        toolsets: normalizeToolsets(parseJson(row.toolsets_json)),
        write: normalizeWrite(parseJson(row.write_json), { ...MCP_DEFAULT_WRITE }),
        sendMode,
        accountIds: parseAccounts(row.account_ids_json),
        erpRole,
        rateLimitPerMin: Math.max(0, Number(row.rate_limit_per_min) || 0),
        source: SOURCES.includes(row.source as McpConnectionSource) ? row.source as McpConnectionSource : 'local',
        lastClient: parseLastClient(row.last_client_json),
        createdAt: Number(row.created_at) || 0,
        lastUsedAt: row.last_used_at ?? null,
        lastUsedIp: row.last_used_ip ?? null,
        expiresAt: row.expires_at ?? null,
        revokedAt: row.revoked_at ?? null,
    };
}

function defaultNameFor(clientId: string): string {
    if (CLIENT_NAMES[clientId]) return CLIENT_NAMES[clientId];
    if (!clientId || clientId === 'other') return tr('AI agent');
    return clientId.split(/[-_.]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
}

// ─── Input validation ────────────────────────────────────────────────────────

function sanitizeClientId(input: unknown): string {
    if (input === undefined || input === null || input === '') return 'other';
    const id = String(input).trim().toLowerCase();
    if (!CLIENT_ID_RE.test(id)) throw validation(tr('Mã AI agent không hợp lệ'));
    return id;
}

/** `fallbackClientId` set = creating: an empty name becomes the agent's name. Editing never accepts an empty name. */
function sanitizeName(input: unknown, fallbackClientId?: string): string {
    const name = String(input ?? '').trim();
    if (!name) {
        if (fallbackClientId === undefined) throw validation(tr('Thiếu tên kết nối'));
        return defaultNameFor(fallbackClientId);
    }
    if (name.length > NAME_MAX) throw validation(tr('Tên kết nối tối đa {{max}} ký tự', { max: NAME_MAX }));
    return name;
}

function sanitizeToolsets(input: unknown): McpToolsetId[] {
    if (!Array.isArray(input)) throw validation(tr('Danh sách nhóm công cụ không hợp lệ'));
    const invalid = input.map(String).filter(t => !(MCP_TOOLSETS as readonly string[]).includes(t));
    if (invalid.length > 0) throw validation(tr('Nhóm công cụ không hợp lệ: {{list}}', { list: invalid.join(', ') }));
    return normalizeToolsets(input);
}

function sanitizeSendMode(input: unknown): McpSendMode {
    if (!(MCP_SEND_MODES as readonly string[]).includes(String(input))) {
        throw validation(tr('Chế độ gửi phải là: {{list}}', { list: MCP_SEND_MODES.join(', ') }));
    }
    return input as McpSendMode;
}

function sanitizeErpRole(input: unknown): McpErpRole {
    if (!(MCP_ERP_ROLES as readonly string[]).includes(String(input))) {
        throw validation(tr('Vai trò ERP phải là: {{list}}', { list: MCP_ERP_ROLES.join(', ') }));
    }
    return input as McpErpRole;
}

/** null = every account. A list must name at least one account: an empty list is refused, never read as "all". */
function sanitizeAccountIds(input: unknown): string[] | null {
    if (input === null || input === undefined) return null;
    if (!Array.isArray(input)) throw validation(tr('Danh sách tài khoản không hợp lệ'));
    const list = uniqueStrings(input);
    if (list.length === 0) throw validation(tr('Chọn ít nhất một tài khoản'));
    return list;
}

function sanitizeRateLimit(input: unknown): number {
    if (input === undefined || input === null || input === '') return 0;
    const n = Number(input);
    if (!Number.isFinite(n) || n < 0 || n > MAX_RATE_LIMIT) {
        throw validation(tr('Giới hạn mỗi phút phải là số từ 0 đến {{max}} (0 là không giới hạn)', { max: MAX_RATE_LIMIT }));
    }
    return Math.floor(n);
}

/** null / 0 = never expires; otherwise a moment in the future (epoch ms). */
function sanitizeExpiresAt(input: unknown): number | null {
    if (input === undefined || input === null || input === '' || input === 0) return null;
    const n = Number(input);
    if (!Number.isFinite(n) || n <= Date.now()) throw validation(tr('Hạn dùng phải là thời điểm trong tương lai'));
    return Math.floor(n);
}

// ─── Service ─────────────────────────────────────────────────────────────────

class McpConnectionService implements McpAuthenticator {
    private static instance: McpConnectionService | null = null;
    /** `${dbPath}|${lookup prefix}` → rows with that prefix. */
    private verifyCache = new Map<string, { rows: Row[]; at: number }>();
    private touchState = new Map<string, TouchState>();

    static getInstance(): McpConnectionService {
        if (!McpConnectionService.instance) McpConnectionService.instance = new McpConnectionService();
        return McpConnectionService.instance;
    }

    /** Test: forget the singleton and its caches. */
    static resetForTests(): void {
        McpConnectionService.instance = null;
    }

    // ── Create / read ──

    /** Creates a connection. The token is in the result once: it cannot be read back later. */
    create(input: McpConnectionPatch, opts: McpConnectionCreateOptions = {}): { connection: McpConnectionView; token: string } {
        const src = input || {};
        const clientId = sanitizeClientId(src.clientId);
        const name = sanitizeName(src.name, clientId);
        const toolsets = src.toolsets === undefined ? [...MCP_DEFAULT_TOOLSETS] : sanitizeToolsets(src.toolsets);
        const write = normalizeWrite(src.write, MCP_DEFAULT_WRITE);
        const sendMode = src.sendMode === undefined ? MCP_DEFAULT_SEND_MODE : sanitizeSendMode(src.sendMode);
        const accountIds = sanitizeAccountIds(src.accountIds);
        const erpRole = src.erpRole === undefined ? 'member' : sanitizeErpRole(src.erpRole);
        const rateLimit = sanitizeRateLimit(src.rateLimitPerMin);
        const expiresAt = sanitizeExpiresAt(src.expiresAt);
        const source = opts.source === undefined ? 'local' : opts.source;
        if (!SOURCES.includes(source)) throw validation(tr('Nguồn kết nối không hợp lệ'));

        const body = randomBase62(TOKEN_BODY_LENGTH);
        const token = MCP_TOKEN_PREFIX + body;
        const id = crypto.randomUUID();
        mcpDb().run(
            `INSERT INTO mcp_connections (id, name, client_id, token_prefix, token_hash, toolsets_json, write_json, send_mode,
               account_ids_json, erp_role, rate_limit_per_min, source, oauth_client_id, created_at, expires_at, toolsets_version)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            [
                id, name, clientId, body.slice(0, LOOKUP_PREFIX_LENGTH), sha256(token), JSON.stringify(toolsets), JSON.stringify(write), sendMode,
                accountIds ? JSON.stringify(accountIds) : null, erpRole, rateLimit, source, opts.oauthClientId || null, Date.now(), expiresAt,
                TOOLSETS_VERSION,
            ],
        );
        this.verifyCache.clear();
        return { connection: this.get(id)!, token };
    }

    /** Newest first. Revoked connections are hidden unless asked for. */
    list(includeRevoked: boolean | { includeRevoked?: boolean } = false): McpConnectionView[] {
        const withRevoked = typeof includeRevoked === 'object' ? !!includeRevoked?.includeRevoked : includeRevoked === true;
        const sql = `SELECT * FROM mcp_connections ${withRevoked ? '' : 'WHERE revoked_at IS NULL'} ORDER BY created_at DESC, rowid DESC`;
        return mcpDb().query<Row>(sql).map(toView);
    }

    get(id: string): McpConnectionView | null {
        const row = this.getRow(id);
        return row ? toView(row) : null;
    }

    private getRow(id: string): Row | undefined {
        return mcpDb().queryOne<Row>('SELECT * FROM mcp_connections WHERE id = ?', [String(id)]);
    }

    // ── Change ──

    update(id: string, patch: McpConnectionPatch): McpConnectionView {
        const row = this.getRow(id);
        if (!row) throw new ApiError(404, 'NOT_FOUND', tr('Không tìm thấy kết nối'));
        if (row.revoked_at) throw new ApiError(409, 'CONFLICT', tr('Kết nối đã bị thu hồi'));
        const current = toView(row);
        const p = patch || {};
        const sets: string[] = [];
        const params: any[] = [];
        if (p.name !== undefined) { sets.push('name = ?'); params.push(sanitizeName(p.name)); }
        if (p.clientId !== undefined) { sets.push('client_id = ?'); params.push(sanitizeClientId(p.clientId)); }
        if (p.toolsets !== undefined) { sets.push('toolsets_json = ?'); params.push(JSON.stringify(sanitizeToolsets(p.toolsets))); }
        if (p.write !== undefined) { sets.push('write_json = ?'); params.push(JSON.stringify(normalizeWrite(p.write, current.write))); }
        if (p.sendMode !== undefined) { sets.push('send_mode = ?'); params.push(sanitizeSendMode(p.sendMode)); }
        if (p.accountIds !== undefined) {
            const v = sanitizeAccountIds(p.accountIds);
            sets.push('account_ids_json = ?'); params.push(v ? JSON.stringify(v) : null);
        }
        if (p.erpRole !== undefined) { sets.push('erp_role = ?'); params.push(sanitizeErpRole(p.erpRole)); }
        if (p.rateLimitPerMin !== undefined) { sets.push('rate_limit_per_min = ?'); params.push(sanitizeRateLimit(p.rateLimitPerMin)); }
        if (p.expiresAt !== undefined) { sets.push('expires_at = ?'); params.push(sanitizeExpiresAt(p.expiresAt)); }
        if (sets.length > 0) {
            mcpDb().run(`UPDATE mcp_connections SET ${sets.join(', ')} WHERE id = ? AND revoked_at IS NULL`, [...params, id]);
            this.verifyCache.clear();
        }
        return this.get(id)!;
    }

    /** Kills the token right away. false = unknown or already revoked. */
    revoke(id: string): boolean {
        const changed = mcpDb().runChanges('UPDATE mcp_connections SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [Date.now(), String(id)]);
        this.verifyCache.clear();
        this.touchState.delete(String(id));
        return changed > 0;
    }

    /** Revokes every active connection ("Ngắt tất cả AI agent"). Returns how many were revoked. */
    revokeAll(): number {
        const changed = mcpDb().runChanges('UPDATE mcp_connections SET revoked_at = ? WHERE revoked_at IS NULL', [Date.now()]);
        this.verifyCache.clear();
        this.touchState.clear();
        return changed;
    }

    /**
     * New token, same permissions. The old token stops working immediately. The usage fields reset so the first call
     * with the new token counts as "first call" again (the UI waits for it after a reinstall).
     */
    rotate(id: string): { connection: McpConnectionView; token: string } {
        const row = this.getRow(id);
        if (!row) throw new ApiError(404, 'NOT_FOUND', tr('Không tìm thấy kết nối'));
        if (row.revoked_at) throw new ApiError(409, 'CONFLICT', tr('Kết nối đã bị thu hồi'));
        if (row.expires_at && Number(row.expires_at) <= Date.now()) {
            throw new ApiError(409, 'CONFLICT', tr('Kết nối đã hết hạn: đặt lại hạn dùng trước khi tạo lại token'));
        }
        const body = randomBase62(TOKEN_BODY_LENGTH);
        const token = MCP_TOKEN_PREFIX + body;
        mcpDb().run(
            `UPDATE mcp_connections SET token_prefix = ?, token_hash = ?, last_used_at = NULL, last_used_ip = NULL, last_client_json = NULL
             WHERE id = ? AND revoked_at IS NULL`,
            [body.slice(0, LOOKUP_PREFIX_LENGTH), sha256(token), id],
        );
        this.verifyCache.clear();
        this.touchState.delete(id);
        return { connection: this.get(id)!, token };
    }

    // ── Authentication ──

    /** Token → connection + principal. null when the token is malformed, unknown, revoked or expired. */
    verify(token: string): McpRequestAuth | null {
        if (!looksLikeMcpToken(token)) return null;
        const db = mcpDb();
        const prefix = token.slice(MCP_TOKEN_PREFIX.length, MCP_TOKEN_PREFIX.length + LOOKUP_PREFIX_LENGTH);
        const cacheKey = `${(db.getDbPath && db.getDbPath()) || 'default'}|${prefix}`;
        const now = Date.now();
        let cached = this.verifyCache.get(cacheKey);
        if (!cached || now - cached.at > VERIFY_CACHE_MS) {
            cached = { rows: db.query<Row>('SELECT * FROM mcp_connections WHERE token_prefix = ?', [prefix]), at: now };
            this.verifyCache.set(cacheKey, cached);
            if (this.verifyCache.size > 1000) {
                const first = this.verifyCache.keys().next().value;
                if (first !== undefined) this.verifyCache.delete(first);
            }
        }
        const hash = Buffer.from(sha256(token), 'hex');
        for (const row of cached.rows) {
            const stored = Buffer.from(String(row.token_hash || ''), 'hex');
            if (stored.length !== hash.length || !crypto.timingSafeEqual(stored, hash)) continue;
            if (row.revoked_at) return null;
            if (row.expires_at && Number(row.expires_at) <= now) return null;
            const connection = toView(row);
            return { connection, principal: buildMcpPrincipal(connection) };
        }
        return null;
    }

    /**
     * Records a call. last_used_at / last_used_ip are written at most once a minute per connection; last_client_json is written
     * at once when the agent name / version changes. true = first call ever on this connection, or the agent changed.
     */
    touch(connectionId: string, info: { ip: string; client?: Partial<McpLastClient> }): boolean {
        try {
            const id = String(connectionId);
            const now = Date.now();
            let state = this.touchState.get(id);
            if (!state) {
                const row = mcpDb().queryOne<{ last_used_at: number | null; last_client_json: string | null }>(
                    'SELECT last_used_at, last_client_json FROM mcp_connections WHERE id = ?', [id],
                );
                if (!row) return false;
                state = { writtenAt: Number(row.last_used_at) || 0, client: parseLastClient(row.last_client_json), firstEver: row.last_used_at === null || row.last_used_at === undefined };
                this.touchState.set(id, state);
            }
            const incoming = cleanClient(info?.client);
            const changed = agentChanged(state.client, incoming);
            const notable = state.firstEver || changed;
            if (!notable && now - state.writtenAt < TOUCH_INTERVAL_MS) return false;

            const merged = mergeClient(state.client, incoming, now);
            const ip = str(info?.ip, 64) || null;
            if (merged) {
                mcpDb().run('UPDATE mcp_connections SET last_used_at = ?, last_used_ip = ?, last_client_json = ? WHERE id = ?', [now, ip, JSON.stringify(merged), id]);
            } else {
                mcpDb().run('UPDATE mcp_connections SET last_used_at = ?, last_used_ip = ? WHERE id = ?', [now, ip, id]);
            }
            state.writtenAt = now;
            state.client = merged;
            state.firstEver = false;
            this.patchCachedRow(id, { last_used_at: now, last_used_ip: ip, ...(merged ? { last_client_json: JSON.stringify(merged) } : {}) });
            return notable;
        } catch {
            // A failed stats write never blocks the request.
            return false;
        }
    }

    private patchCachedRow(id: string, patch: Partial<Row>): void {
        for (const entry of this.verifyCache.values()) {
            for (const row of entry.rows) {
                if (row.id === id) Object.assign(row, patch);
            }
        }
    }

    // ── Status ──

    /** Connections that can still be used, and those used in the last 5 minutes (last_used_at has a one-minute resolution). */
    counts(): { connections: number; activeConnections: number } {
        try {
            const now = Date.now();
            const row = mcpDb().queryOne<{ total: number; active: number }>(
                `SELECT COUNT(*) AS total,
                        COALESCE(SUM(CASE WHEN last_used_at IS NOT NULL AND last_used_at >= ? THEN 1 ELSE 0 END), 0) AS active
                 FROM mcp_connections WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
                [now - ACTIVE_WINDOW_MS, now],
            );
            return { connections: Number(row?.total) || 0, activeConnections: Number(row?.active) || 0 };
        } catch {
            return { connections: 0, activeConnections: 0 };
        }
    }
}

export default McpConnectionService;
