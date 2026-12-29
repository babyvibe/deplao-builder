/**
 * walCheckpointOps: copies the SQLite WAL back into the DB file from a worker thread instead of the app's main thread.
 *
 * In WAL mode every commit is appended to `<db>-wal`; a checkpoint copies those pages back into the DB file: random writes into a
 * multi-GB file plus two fsyncs. By default SQLite runs it inside the connection that commits, every 1000 pages (~4 MB): in Deplao
 * that is the main thread, so while the disk was busy (another program copying files, RAM full and Windows paging) every few
 * thousand saved messages froze the whole app for hundreds of ms up to seconds, most often while Telegram loaded a lot of history.
 *
 * Now the main connection sets `wal_autocheckpoint = 0` (WalCheckpointClient.ts) and a separate connection in the worker runs
 * `PRAGMA wal_checkpoint(PASSIVE)`: PASSIVE never takes the writer lock and never waits for readers, so the main thread's reads and
 * writes never wait for it (a reader that still needs old pages only makes it stop early; it tries again later).
 *
 * When (tick, every WAL_CHECK_INTERVAL_MS): the WAL changed since the last checkpoint AND
 *  - it is at least `thresholdBytes` (at most one checkpoint per `minGapMs`), or
 *  - it has stayed unchanged for `quietMs` (what is left after a burst lands in the DB file while nothing else happens).
 * The main connection also sets journal_size_limit (below the threshold): once a checkpoint has copied everything, the next commit
 * starts the WAL over and shrinks the file, so its size keeps meaning "pages written since the last checkpoint".
 *
 * This file and walCheckpointWorker.ts import only Node: the worker runs from the folder unpacked from app.asar.
 */
import * as path from 'path';

export interface CheckpointConn {
    /** PRAGMA wal_checkpoint(PASSIVE). */
    checkpoint(): { busy: number; log: number; checkpointed: number };
    close(): void;
}

export type OpenCheckpointConn = (dbPath: string) => CheckpointConn;

export interface WalFileStat {
    size: number;
    mtimeMs: number;
}

/** null = there is no WAL file (the DB was closed cleanly / checkpointed with TRUNCATE). */
export type StatWalFile = (walPath: string) => WalFileStat | null;

export interface CheckpointReport {
    dbPath: string;
    reason: 'size' | 'quiet';
    ms: number;
    walBytes: number;
    /** 1 = another connection was checkpointing (nothing done). */
    busy: number;
    /** Frames in the WAL / frames now copied into the DB file. */
    log: number;
    checkpointed: number;
}

export interface CheckpointFailure {
    dbPath: string;
    error: string;
}

export const WAL_CHECK_INTERVAL_MS = 2_000;
export const WAL_CHECKPOINT_BYTES = 8 * 1024 * 1024;
/** journal_size_limit of the main connection: the WAL shrinks back to this size when it starts over. Must stay below WAL_CHECKPOINT_BYTES. */
export const WAL_SIZE_LIMIT_BYTES = 4 * 1024 * 1024;
export const WAL_QUIET_MS = 30_000;
export const WAL_MIN_GAP_MS = 5_000;
/** The last checkpoint could not copy everything (a reader still uses old pages, or another connection was checkpointing). */
export const WAL_RETRY_MS = 10_000;
/** After this many failures in a row the DB is given back to the main connection (WalCheckpointClient restores the auto-checkpoint). */
export const WAL_MAX_FAILURES = 5;

export interface CheckpointOpsOptions {
    thresholdBytes?: number;
    quietMs?: number;
    minGapMs?: number;
    retryMs?: number;
    maxFailures?: number;
    now?: () => number;
}

export interface CheckpointOps {
    /** Throws when the DB cannot be opened (the client then keeps SQLite's own auto-checkpoint on the main connection). */
    watch(dbPath: string): void;
    unwatch(dbPath: string): void;
    unwatchAll(): void;
    /** Copies the WAL of this DB back right now. true = everything in it has reached the DB file. */
    checkpointNow(dbPath: string): boolean;
    /** Paused: no checkpoint starts (DatabaseService.forceFlush runs its own TRUNCATE checkpoint on the main connection meanwhile). */
    setPaused(paused: boolean): void;
    tick(): { reports: CheckpointReport[]; failed: CheckpointFailure[] };
    watchedCount(): number;
    openCount(): number;
}

interface Watched {
    dbPath: string;
    conn: CheckpointConn | null;
    /** WAL size + time last seen, and when it last changed. */
    seenSig: string | null;
    changedAt: number;
    /** WAL size + time when the last checkpoint started. */
    ckptSig: string | null;
    lastRunAt: number;
    incomplete: boolean;
    failures: number;
}

export function walPathOf(dbPath: string): string {
    return `${dbPath}-wal`;
}

export function dbPathKey(dbPath: string): string {
    const resolved = path.resolve(String(dbPath || ''));
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function createCheckpointOps(open: OpenCheckpointConn, stat: StatWalFile, opts: CheckpointOpsOptions = {}): CheckpointOps {
    const thresholdBytes = opts.thresholdBytes ?? WAL_CHECKPOINT_BYTES;
    const quietMs = opts.quietMs ?? WAL_QUIET_MS;
    const minGapMs = opts.minGapMs ?? WAL_MIN_GAP_MS;
    const retryMs = opts.retryMs ?? WAL_RETRY_MS;
    const maxFailures = opts.maxFailures ?? WAL_MAX_FAILURES;
    const now = opts.now ?? (() => Date.now());
    const watched = new Map<string, Watched>();
    let paused = false;

    const closeConn = (w: Watched) => {
        if (!w.conn) return;
        try { w.conn.close(); } catch { /* closed already */ }
        w.conn = null;
    };

    function watch(dbPath: string): void {
        const key = dbPathKey(dbPath);
        const existing = watched.get(key);
        if (existing) {
            if (!existing.conn) existing.conn = open(existing.dbPath);
            return;
        }
        const conn = open(dbPath);
        watched.set(key, {
            dbPath, conn, seenSig: null, changedAt: now(), ckptSig: null, lastRunAt: 0, incomplete: false, failures: 0,
        });
    }

    function unwatch(dbPath: string): void {
        const key = dbPathKey(dbPath);
        const w = watched.get(key);
        if (!w) return;
        closeConn(w);
        watched.delete(key);
    }

    function unwatchAll(): void {
        for (const w of watched.values()) closeConn(w);
        watched.clear();
    }

    function checkpointNow(dbPath: string): boolean {
        const w = watched.get(dbPathKey(dbPath));
        if (paused || !w) return false;
        if (!w.conn) w.conn = open(w.dbPath);
        w.lastRunAt = now();
        const r = w.conn.checkpoint();
        return r.busy === 0 && r.checkpointed >= r.log;
    }

    function dueReason(w: Watched, st: WalFileStat, at: number): CheckpointReport['reason'] | null {
        const sig = `${st.size}:${st.mtimeMs}`;
        if (sig !== w.seenSig) {
            w.seenSig = sig;
            w.changedAt = at;
        }
        if (!w.incomplete && sig === w.ckptSig) return null;
        const reason = st.size >= thresholdBytes ? 'size' : st.size > 0 && at - w.changedAt >= quietMs ? 'quiet' : null;
        if (!reason) return null;
        if (at - w.lastRunAt < (w.incomplete ? retryMs : minGapMs)) return null;
        return reason;
    }

    function tick(): { reports: CheckpointReport[]; failed: CheckpointFailure[] } {
        const reports: CheckpointReport[] = [];
        const failed: CheckpointFailure[] = [];
        if (paused) return { reports, failed };
        for (const [key, w] of [...watched.entries()]) {
            let st: WalFileStat | null = null;
            try { st = stat(walPathOf(w.dbPath)); } catch { st = null; }
            const at = now();
            if (!st) {
                w.seenSig = null;
                w.ckptSig = null;
                w.incomplete = false;
                continue;
            }
            const reason = dueReason(w, st, at);
            if (!reason) continue;
            w.lastRunAt = at;
            try {
                if (!w.conn) w.conn = open(w.dbPath);
                const t0 = now();
                const r = w.conn.checkpoint();
                const ms = now() - t0;
                w.failures = 0;
                w.ckptSig = w.seenSig;
                w.incomplete = r.busy !== 0 || r.checkpointed < r.log;
                reports.push({ dbPath: w.dbPath, reason, ms, walBytes: st.size, busy: r.busy, log: r.log, checkpointed: r.checkpointed });
            } catch (err: any) {
                closeConn(w);
                w.failures++;
                w.incomplete = true;
                if (w.failures >= maxFailures) {
                    watched.delete(key);
                    failed.push({ dbPath: w.dbPath, error: String(err?.message || err) });
                }
            }
        }
        return { reports, failed };
    }

    return {
        watch,
        unwatch,
        unwatchAll,
        checkpointNow,
        setPaused: (p: boolean) => { paused = p; },
        tick,
        watchedCount: () => watched.size,
        openCount: () => [...watched.values()].filter(w => !!w.conn).length,
    };
}
