/**
 * readOps: runs DatabaseService's SELECT statements on its own READ-ONLY SQLite connection, inside worker_threads (dbReadWorker.ts):
 * opening a conversation, searching messages, photo / file lists do not block the app's main thread when the disk is slow (the machine just woke up, RAM full).
 * The statements and parameters are built by DatabaseService as before (DbReadClient.ts); this file only runs them.
 *
 * A connection is kept per DB path and closed after IDLE_CLOSE_MS unused. Opening one again reads the whole schema (about 70 pages of a real DB, more than
 * the 43 of a conversation) and starts with an empty page cache, so it stays open between two conversations a person reads. Nothing waits for that:
 * DatabaseService calls closeAll right before the file is replaced or deleted (switching workspace, restoring, moving the folder).
 *
 * A statement that finds the file damaged or the disk failing is run once more on a new connection: a page can be read wrong once (a drive that was just
 * unplugged and plugged in again), and what this connection remembers of the file can be out of date.
 *
 * This file and dbReadWorker.ts import only Node: the worker runs even when the folder is unpacked from app.asar.
 */
import * as path from 'path';

export interface ReadConn {
    all(sql: string, params: unknown[]): unknown[];
    get(sql: string, params: unknown[]): unknown;
    close(): void;
}

export type OpenReadConn = (dbPath: string) => ReadConn;

export interface ReadRequest {
    op: 'all' | 'get';
    dbPath: string;
    sql: string;
    params: unknown[];
}

export const IDLE_CLOSE_MS = 5 * 60_000;
/** How often the worker looks for connections unused that long. */
export const IDLE_SWEEP_MS = 60_000;

/**
 * SQL function `deplao_fold` of the worker connection: the same fold as shared/chat/searchFold foldSearchText (copied, this folder
 * imports only Node). Without it a search using it fails here and runs again on the main thread.
 */
export function foldSqlText(value: unknown): string {
    if (value === null || value === undefined) return '';
    return String(value)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .toLowerCase()
        .trim();
}

export interface ReadOps {
    run(req: ReadRequest): unknown;
    closeAll(): void;
    /** Close a connection that has not been used for IDLE_CLOSE_MS (the worker calls this on a timer). */
    sweep(): void;
    openCount(): number;
}

export function createReadOps(open: OpenReadConn, opts: { idleCloseMs?: number; now?: () => number } = {}): ReadOps {
    const idleMs = opts.idleCloseMs ?? IDLE_CLOSE_MS;
    const now = opts.now ?? (() => Date.now());
    const conns = new Map<string, { conn: ReadConn; usedAt: number }>();
    const keyOf = (p: string) => {
        const resolved = path.resolve(String(p || ''));
        return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    const closeOne = (key: string) => {
        const entry = conns.get(key);
        if (!entry) return;
        conns.delete(key);
        try { entry.conn.close(); } catch { /* closed */ }
    };
    const runOnce = (key: string, req: ReadRequest): unknown => {
        let entry = conns.get(key);
        if (!entry) {
            entry = { conn: open(path.resolve(String(req.dbPath))), usedAt: now() };
            conns.set(key, entry);
        }
        entry.usedAt = now();
        const params = Array.isArray(req.params) ? req.params : [];
        return req.op === 'get' ? entry.conn.get(req.sql, params) : entry.conn.all(req.sql, params);
    };
    return {
        run(req: ReadRequest): unknown {
            const key = keyOf(req.dbPath);
            try {
                return runOnce(key, req);
            } catch (err: any) {
                if (!/^SQLITE_(CORRUPT|NOTADB|IOERR)/.test(String(err?.code || ''))) throw err;
                closeOne(key);
                return runOnce(key, req);
            }
        },
        closeAll(): void {
            for (const key of [...conns.keys()]) closeOne(key);
        },
        sweep(): void {
            const t = now();
            for (const [key, entry] of [...conns]) if (t - entry.usedAt >= idleMs) closeOne(key);
        },
        openCount: () => conns.size,
    };
}
