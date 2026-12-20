/**
 * McpAuditLog: log of every MCP tool call (docs/mcp/design.md §5.4, §7, §9).
 *
 * Written in batches (every 2 seconds or 100 rows) in one transaction, like the Public API's RequestLog, so a busy agent
 * does not block the main thread. Rows hold the tool, account, conversation id, outcome, error code, duration and the name
 * the calling agent gave itself: never message text, never tokens, never tool arguments.
 */
import { mcpDb } from '../mcpDb';
import { getMcpSettingInt } from '../settings';
import type { McpAuditEntry, McpAuditSink } from '../contracts';
import type { McpCallOutcome, McpToolCallLog } from '../../../shared/mcp/types';

const FLUSH_MS = 2000;
const FLUSH_ROWS = 100;
const MAX_BUFFER = 5000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 30;
const DEFAULT_LIST_LIMIT = 200;
const MAX_LIST_LIMIT = 1000;
const OUTCOMES: McpCallOutcome[] = ['ok', 'error', 'pending', 'approved', 'declined', 'expired'];

interface Row {
    at: number;
    connection_id: string;
    tool: string;
    account_id: string | null;
    thread_id: string | null;
    outcome: McpCallOutcome;
    error_code: string | null;
    took_ms: number;
    client_name: string | null;
}

interface LogRow {
    id: number;
    at: number;
    connection_id: string;
    connection_name: string | null;
    client_name: string | null;
    tool: string;
    account_id: string | null;
    thread_id: string | null;
    outcome: string;
    error_code: string | null;
    took_ms: number;
}

function text(value: unknown, max: number): string {
    return value === undefined || value === null ? '' : String(value).slice(0, max);
}

function nullableText(value: unknown, max: number): string | null {
    const s = text(value, max);
    return s ? s : null;
}

/** Normalises an entry so one malformed value can never make a whole batch fail. */
function toRow(entry: McpAuditEntry): Row {
    const at = Number(entry.at);
    const took = Number(entry.tookMs);
    return {
        at: Number.isFinite(at) && at > 0 ? Math.floor(at) : Date.now(),
        connection_id: text(entry.connectionId, 64),
        tool: text(entry.tool, 64),
        account_id: nullableText(entry.accountId, 128),
        thread_id: nullableText(entry.threadId, 128),
        outcome: OUTCOMES.includes(entry.outcome) ? entry.outcome : 'error',
        error_code: nullableText(entry.errorCode, 64),
        took_ms: Number.isFinite(took) && took > 0 ? Math.floor(took) : 0,
        client_name: nullableText(entry.clientName, 100),
    };
}

class McpAuditLog implements McpAuditSink {
    private static instance: McpAuditLog | null = null;

    private buffer: Row[] = [];
    private timer: ReturnType<typeof setTimeout> | null = null;
    /** Starts "now": the first DELETE does not land on the first tool call; McpPlatform prunes once startup has settled. */
    private lastPrune = Date.now();

    static getInstance(): McpAuditLog {
        if (!McpAuditLog.instance) McpAuditLog.instance = new McpAuditLog();
        return McpAuditLog.instance;
    }

    /** Test: drop the singleton (and its pending timer / buffer). */
    static resetForTests(): void {
        const current = McpAuditLog.instance;
        McpAuditLog.instance = null;
        if (current?.timer) clearTimeout(current.timer);
    }

    /** Adds an entry to the buffer. Never throws. */
    record(entry: McpAuditEntry): void {
        try {
            if (this.buffer.length >= MAX_BUFFER) this.buffer.shift();
            this.buffer.push(toRow(entry));
            if (this.buffer.length >= FLUSH_ROWS) {
                this.flush();
                return;
            }
            if (!this.timer) {
                this.timer = setTimeout(() => this.flush(), FLUSH_MS);
                if (typeof (this.timer as any).unref === 'function') (this.timer as any).unref();
            }
        } catch {
            /* The audit log must never break a tool call. */
        }
    }

    /** Writes the buffered rows now (also call it when the app quits). Never throws. */
    flush(): void {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (this.buffer.length === 0) return;
        const rows = this.buffer;
        this.buffer = [];
        try {
            const db = mcpDb();
            db.transaction(() => {
                for (const r of rows) {
                    db.run(
                        `INSERT INTO mcp_tool_calls (at, connection_id, tool, account_id, thread_id, outcome, error_code, took_ms, client_name)
                         VALUES (?,?,?,?,?,?,?,?,?)`,
                        [r.at, r.connection_id, r.tool, r.account_id, r.thread_id, r.outcome, r.error_code, r.took_ms, r.client_name],
                    );
                }
            });
        } catch {
            /* A failed log write must not affect the call. */
        }
        this.maybePrune();
    }

    /**
     * Newest first. `sinceMs` is an epoch-ms lower bound (not a duration). Each row carries the connection name and the name
     * of the agent that made that call (null for rows written before it was recorded, or when the agent never said).
     */
    list(opts: { connectionId?: string; limit?: number; sinceMs?: number } = {}): McpToolCallLog[] {
        this.flush();
        try {
            const requested = Math.floor(Number(opts.limit) || DEFAULT_LIST_LIMIT);
            const limit = Math.min(Math.max(1, requested), MAX_LIST_LIMIT);
            const where: string[] = [];
            const params: any[] = [];
            if (opts.connectionId) {
                where.push('c.connection_id = ?');
                params.push(String(opts.connectionId));
            }
            if (opts.sinceMs !== undefined && opts.sinceMs !== null && Number.isFinite(Number(opts.sinceMs))) {
                where.push('c.at >= ?');
                params.push(Number(opts.sinceMs));
            }
            const rows = mcpDb().query<LogRow>(
                `SELECT c.id, c.at, c.connection_id, k.name AS connection_name, c.client_name,
                        c.tool, c.account_id, c.thread_id, c.outcome, c.error_code, c.took_ms
                 FROM mcp_tool_calls c LEFT JOIN mcp_connections k ON k.id = c.connection_id
                 ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                 ORDER BY c.at DESC, c.id DESC LIMIT ?`,
                [...params, limit],
            );
            return rows.map(r => ({
                id: Number(r.id),
                at: Number(r.at),
                connectionId: r.connection_id,
                connectionName: r.connection_name ?? r.connection_id,
                clientName: r.client_name || null,
                tool: r.tool,
                accountId: r.account_id ?? null,
                threadId: r.thread_id ?? null,
                outcome: (OUTCOMES.includes(r.outcome as McpCallOutcome) ? r.outcome : 'error') as McpCallOutcome,
                errorCode: r.error_code ?? null,
                tookMs: Number(r.took_ms) || 0,
            }));
        } catch {
            return [];
        }
    }

    /**
     * Deletes rows older than `retentionDays` (default: the mcp_log_retention_days setting, 30). Returns how many were deleted.
     * Run after startup has settled and hourly after a flush.
     */
    prune(retentionDays?: number, now = Date.now()): number {
        const raw = retentionDays === undefined ? this.settingDays() : Number(retentionDays);
        const days = Number.isFinite(raw) && raw > 0 ? Math.max(1, Math.floor(raw)) : DEFAULT_RETENTION_DAYS;
        try {
            return mcpDb().runChanges('DELETE FROM mcp_tool_calls WHERE at < ?', [now - days * 86_400_000]);
        } catch {
            return 0;
        }
    }

    private settingDays(): number {
        try { return getMcpSettingInt('mcp_log_retention_days'); } catch { return DEFAULT_RETENTION_DAYS; }
    }

    private maybePrune(now = Date.now()): void {
        if (now - this.lastPrune < PRUNE_EVERY_MS) return;
        this.lastPrune = now;
        this.prune(undefined, now);
    }
}

export default McpAuditLog;
