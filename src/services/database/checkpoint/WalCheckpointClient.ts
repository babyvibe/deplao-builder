/**
 * WalCheckpointClient: main side of the checkpoint worker (walCheckpointOps.ts, walCheckpointWorker.ts). The main thread no longer copies
 * the WAL back into the DB file itself, so a busy disk cannot freeze the app every few thousand saved messages.
 *
 * attach(dbPath, conn): DatabaseService.openDb hands over each connection it opens. Once the worker has opened the same DB, the
 * connection stops checkpointing by itself (wal_autocheckpoint = 0) and gets journal_size_limit. Until then, and whenever the worker
 * cannot do it (not enabled: tests; worker file missing / crashed; the DB kept failing in the worker), SQLite's own auto-checkpoint
 * stays on, exactly as before. Except for the missing file that is not for good: the worker is asked again every few minutes.
 *
 * detachSync / detachAllSync: right before closing a connection or replacing / moving its file (Windows cannot replace an open file):
 * the worker closes its connection to that DB and main WAITS for it. pauseSync / resume: around forceFlush's TRUNCATE checkpoint, which
 * gives up ("busy") while another connection is checkpointing, and the callers copy the DB file right after it.
 *
 * A slow checkpoint (SLOW_CHECKPOINT_MS) means the disk is busy: background work backs off for a while (utils/startup/ioPressure.ts).
 */
import * as fs from 'fs';
import * as path from 'path';
import { noteIoPressure } from '../../../utils/startup/ioPressure';
import { WORKER_REST_MS, WorkerRest } from '../worker/workerRest';
import { CheckpointReport, WAL_SIZE_LIMIT_BYTES, dbPathKey } from './walCheckpointOps';

/** SQLite's default: the connection that commits copies the WAL back every 1000 pages. */
export const SQLITE_DEFAULT_AUTOCHECKPOINT = 1000;
export const SLOW_CHECKPOINT_MS = 1_500;
/** Very slow checkpoints also get a log line (at most once per VERY_SLOW_LOG_EVERY_MS). */
const VERY_SLOW_CHECKPOINT_MS = 5_000;
const VERY_SLOW_LOG_EVERY_MS = 5 * 60_000;
const REPLY_TIMEOUT_MS = 15_000;
/** checkpointNow: a very busy disk can need this long for one checkpoint. */
const CHECKPOINT_NOW_TIMEOUT_MS = 2 * 60_000;
/**
 * detach / pause wait for a checkpoint that is already running in the worker (it cannot be interrupted). Usually that takes milliseconds;
 * under a very busy disk it can take seconds, and closing / copying the DB file before it has finished would be wrong.
 */
const DETACH_WAIT_MS = 15_000;
const PAUSE_WAIT_MS = 30_000;
/** A DB the worker does not look after (it crashed too often, did not answer, could not open the file) is offered to it again after this long. */
export const HAND_OFF_RETRY_MS = WORKER_REST_MS + 5_000;

type Worker = import('worker_threads').Worker;

/** The part of a better-sqlite3 Database this client uses. */
export interface PragmaConn {
    pragma(source: string, options?: { simple?: boolean }): unknown;
    readonly open?: boolean;
}

/** In-process stand-in for the worker (tests): the same operations, run synchronously. */
export interface CheckpointExecutor {
    watch(dbPath: string): void;
    unwatch(dbPath: string): void;
    unwatchAll(): void;
    checkpointNow?(dbPath: string): boolean;
    setPaused(paused: boolean): void;
}

interface Attachment {
    key: string;
    dbPath: string;
    conn: PragmaConn;
    /** The worker checkpoints this DB; the connection's own auto-checkpoint is off. */
    handedOff: boolean;
    /** Already written to the log that the worker cannot look after this DB. */
    told?: boolean;
}

type WorkerOp =
    | { op: 'watch'; dbPath: string }
    | { op: 'unwatch'; dbPath: string }
    | { op: 'unwatchAll' }
    | { op: 'checkpoint'; dbPath: string }
    | { op: 'pause' }
    | { op: 'resume' };

/** Path of walCheckpointWorker.js next to this file (prefers the copy unpacked from app.asar: worker_threads cannot read asar). */
function resolveWorkerPath(dir: string = __dirname): string | null {
    const p = path.join(dir, 'walCheckpointWorker.js');
    const candidates = p.includes('app.asar') && !p.includes('app.asar.unpacked') ? [p.replace('app.asar', 'app.asar.unpacked'), p] : [p];
    for (const c of candidates) {
        try { if (fs.existsSync(c)) return c; } catch { /* ignore */ }
    }
    return null;
}

/** The real better_sqlite3.node on disk (the worker does not need the 'bindings' package inside app.asar), as in read/DbReadClient. */
function resolveNativeBinding(): string | null {
    try {
        const pkg = require.resolve('better-sqlite3/package.json');
        let p = path.join(path.dirname(pkg), 'build', 'Release', 'better_sqlite3.node');
        if (p.includes('app.asar') && !p.includes('app.asar.unpacked')) p = p.replace('app.asar', 'app.asar.unpacked');
        return fs.existsSync(p) ? p : null;
    } catch {
        return null;
    }
}

const isOpen = (conn: PragmaConn): boolean => conn.open !== false;

export class WalCheckpointClient {
    private enabled = false;
    /** walCheckpointWorker.js is not there: nothing to try again. */
    private missing = false;
    private readonly rest = new WorkerRest();
    private retryTimer: ReturnType<typeof setTimeout> | null = null;
    private executor: CheckpointExecutor | null = null;
    private worker: Worker | null = null;
    private seq = 0;
    private readonly pending = new Map<number, { resolve: (ok: boolean) => void; timer: ReturnType<typeof setTimeout> }>();
    private readonly attached = new Map<string, Attachment>();
    private pauseDepth = 0;
    private lastVerySlowLogAt = 0;
    /** One log line per error, not one per try. */
    private lastReplyError = '';
    private log: (msg: string) => void = () => undefined;
    private onReport: ((report: CheckpointReport) => void) | null = null;

    /** main.ts (after app ready): checkpoints of the connections DatabaseService opens move to the worker. */
    enable(opts: { log?: (msg: string) => void; onReport?: (report: CheckpointReport) => void } = {}): void {
        this.enabled = true;
        if (opts.log) this.log = opts.log;
        if (opts.onReport) this.onReport = opts.onReport;
        for (const a of this.attached.values()) void this.handOff(a);
    }

    /** Tests: run the worker's operations in-process (null = back to the real worker). */
    setExecutor(executor: CheckpointExecutor | null): void {
        this.executor = executor;
    }

    /** Whether the worker checkpoints this DB now (the main connection does not). */
    isHandedOff(dbPath: string): boolean {
        return !!this.attached.get(dbPathKey(dbPath))?.handedOff;
    }

    /** DatabaseService.openDb: a connection was opened. The previous connection to the same file (closed by now) gets its auto-checkpoint back. */
    attach(dbPath: string, conn: PragmaConn): void {
        if (!dbPath || dbPath === ':memory:') return;
        const key = dbPathKey(dbPath);
        const prev = this.attached.get(key);
        if (prev && prev.conn !== conn) this.restore(prev);
        const a: Attachment = { key, dbPath, conn, handedOff: false };
        this.attached.set(key, a);
        void this.handOff(a);
    }

    /** Before closing the connection of `dbPath` / replacing its file: the worker closes its connection to it (main waits, at most timeoutMs). */
    detachSync(dbPath: string, timeoutMs = DETACH_WAIT_MS): void {
        if (!dbPath) return;
        const a = this.attached.get(dbPathKey(dbPath));
        if (!a) return;
        this.attached.delete(a.key);
        this.restore(a);
        this.postSync({ op: 'unwatch', dbPath: a.dbPath }, timeoutMs);
    }

    /** Before closing every connection (quitting): as detachSync for all of them. */
    detachAllSync(timeoutMs = DETACH_WAIT_MS): void {
        if (!this.attached.size) return;
        for (const a of this.attached.values()) this.restore(a);
        this.attached.clear();
        this.postSync({ op: 'unwatchAll' }, timeoutMs);
    }

    /**
     * Copies the WAL back now, in the worker, for a long run of writes that waits in between (purge/messagePurge.ts): with no pause the worker never
     * catches up, and the WAL grows by gigabytes. false = not everything is in the DB file yet (a reader still needs it, a very slow disk).
     */
    checkpointNow(dbPath: string): Promise<boolean> {
        const a = this.attached.get(dbPathKey(dbPath));
        return a?.handedOff ? this.send({ op: 'checkpoint', dbPath: a.dbPath }, CHECKPOINT_NOW_TIMEOUT_MS) : Promise.resolve(false);
    }

    /**
     * forceFlush: no checkpoint may run in the worker until resume() (a checkpoint already running finishes first; main waits for
     * it, at most timeoutMs). false = the worker did not answer in time.
     */
    pauseSync(timeoutMs = PAUSE_WAIT_MS): boolean {
        this.pauseDepth++;
        if (this.pauseDepth > 1) return true;
        return this.postSync({ op: 'pause' }, timeoutMs);
    }

    resume(): void {
        if (this.pauseDepth === 0) return;
        this.pauseDepth--;
        if (this.pauseDepth > 0) return;
        if (this.executor) {
            try { this.executor.setPaused(false); } catch { /* ignore */ }
            return;
        }
        try { this.worker?.postMessage({ id: ++this.seq, op: 'resume' }); } catch { /* the worker is gone: nothing is paused */ }
    }

    private usable(): boolean {
        return !!this.executor || (this.enabled && !this.missing);
    }

    /** Offers the DBs that checkpoint on the main thread to the worker again, a little later. */
    private retryLater(): void {
        if (this.retryTimer) return;
        this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            for (const a of this.attached.values()) if (!a.handedOff) void this.handOff(a);
        }, HAND_OFF_RETRY_MS);
        (this.retryTimer as { unref?: () => void }).unref?.();
    }

    private async handOff(a: Attachment): Promise<void> {
        if (!this.usable()) return;
        const ok = await this.send({ op: 'watch', dbPath: a.dbPath });
        if (this.attached.get(a.key) !== a || !isOpen(a.conn)) return;
        if (!ok) {
            if (!a.told) this.log('[WAL] Luồng phụ chưa nhận việc ghi dồn: tạm ghi trên luồng chính, sẽ thử lại');
            a.told = true;
            if (this.usable()) this.retryLater();
            return;
        }
        a.told = false;
        try {
            a.conn.pragma(`journal_size_limit = ${WAL_SIZE_LIMIT_BYTES}`);
            a.conn.pragma('wal_autocheckpoint = 0');
            a.handedOff = true;
        } catch (err: any) {
            this.log(`[WAL] Không chuyển được việc ghi dồn sang luồng phụ (${err?.message || err}): ghi trên luồng chính như cũ`);
            this.restore(a);
        }
    }

    /** The connection checkpoints by itself again (SQLite's default). */
    private restore(a: Attachment): void {
        if (!a.handedOff) return;
        a.handedOff = false;
        if (!isOpen(a.conn)) return;
        try { a.conn.pragma(`wal_autocheckpoint = ${SQLITE_DEFAULT_AUTOCHECKPOINT}`); } catch { /* closing */ }
    }

    private runExecutor(msg: WorkerOp): boolean {
        const ex = this.executor!;
        switch (msg.op) {
            case 'watch': ex.watch(msg.dbPath); break;
            case 'unwatch': ex.unwatch(msg.dbPath); break;
            case 'unwatchAll': ex.unwatchAll(); break;
            case 'checkpoint': return !!ex.checkpointNow?.(msg.dbPath);
            case 'pause': ex.setPaused(true); break;
            case 'resume': ex.setPaused(false); break;
        }
        return true;
    }

    private send(msg: WorkerOp, timeoutMs = REPLY_TIMEOUT_MS): Promise<boolean> {
        if (this.executor) {
            try {
                return Promise.resolve(this.runExecutor(msg));
            } catch (err: any) {
                this.log(`[WAL] ${err?.message || err}`);
                return Promise.resolve(false);
            }
        }
        const w = this.spawn();
        if (!w) return Promise.resolve(false);
        return new Promise(resolve => {
            const id = ++this.seq;
            const timer = setTimeout(() => {
                if (this.pending.delete(id)) resolve(false);
            }, timeoutMs);
            (timer as { unref?: () => void }).unref?.();
            this.pending.set(id, { resolve, timer });
            try {
                w.postMessage({ ...msg, id });
            } catch {
                clearTimeout(timer);
                this.pending.delete(id);
                resolve(false);
            }
        });
    }

    /** Sends and WAITS until the worker has done it (Atomics.wait, at most timeoutMs). No worker = nothing to wait for. */
    private postSync(msg: WorkerOp, timeoutMs: number): boolean {
        if (this.executor) {
            try { this.runExecutor(msg); } catch { /* ignore */ }
            return true;
        }
        const w = this.worker;
        if (!w) return true;
        const shared = new SharedArrayBuffer(4);
        const flag = new Int32Array(shared);
        try {
            w.postMessage({ ...msg, id: ++this.seq, flag: shared });
        } catch {
            return false;
        }
        const deadline = Date.now() + timeoutMs;
        try {
            return Atomics.wait(flag, 0, 0, timeoutMs) !== 'timed-out';
        } catch {
            // This thread must not use Atomics.wait: wait while busy, at most timeoutMs
            while (Atomics.load(flag, 0) === 0 && Date.now() < deadline) { /* wait */ }
            return Atomics.load(flag, 0) === 1;
        }
    }

    private spawn(): Worker | null {
        if (this.worker) return this.worker;
        if (this.missing || this.rest.leftMs() > 0) return null;
        const file = resolveWorkerPath();
        if (!file) {
            this.missing = true;
            this.log('[WAL] Không tìm thấy walCheckpointWorker.js: ghi dồn trên luồng chính như cũ');
            return null;
        }
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { Worker } = require('worker_threads') as typeof import('worker_threads');
            const w = new Worker(file, { workerData: { nativeBinding: resolveNativeBinding() } });
            w.on('message', (m: any) => this.onMessage(m));
            w.on('error', (err: any) => this.log(`[WAL] Worker lỗi: ${err?.message || err}`));
            w.on('exit', code => this.onExit(w, code));
            // Do not keep the process alive just for the worker (quitting does not wait for it)
            w.unref();
            this.worker = w;
            return w;
        } catch (err: any) {
            this.rest.begin();
            this.log(`[WAL] Không tạo được worker (${err?.message || err}): tạm ghi dồn trên luồng chính`);
            return null;
        }
    }

    private onExit(w: Worker, code: number): void {
        if (this.worker === w) this.worker = null;
        const waiting = [...this.pending.values()];
        this.pending.clear();
        for (const p of waiting) {
            clearTimeout(p.timer);
            p.resolve(false);
        }
        // Every connection checkpoints by itself again until a new worker has opened its DB
        for (const a of this.attached.values()) this.restore(a);
        if (this.rest.crashed()) {
            this.log(`[WAL] Worker chết nhiều lần (mã ${code}): tạm ghi dồn trên luồng chính`);
            this.retryLater();
            return;
        }
        for (const a of this.attached.values()) void this.handOff(a);
    }

    private onMessage(m: any): void {
        if (!m) return;
        if (m.type === 'checkpoint') {
            this.handleReport(m as CheckpointReport);
            return;
        }
        if (m.type === 'failed') {
            const a = this.attached.get(dbPathKey(String(m.dbPath || '')));
            if (a) this.restore(a);
            this.log(`[WAL] Luồng phụ không ghi dồn được ${m.dbPath} (${m.error}): tạm ghi trên luồng chính`);
            this.retryLater();
            return;
        }
        if (m.type === 'error') {
            this.log(`[WAL] ${m.error}`);
            return;
        }
        if (typeof m.id !== 'number') return;
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        clearTimeout(p.timer);
        if (!m.ok && m.error && this.lastReplyError !== m.error) this.log(`[WAL] Luồng phụ báo lỗi: ${m.error}`);
        this.lastReplyError = m.ok ? '' : String(m.error || '');
        p.resolve(!!m.ok);
    }

    private handleReport(r: CheckpointReport): void {
        if (r.ms >= SLOW_CHECKPOINT_MS) noteIoPressure('checkpoint', r.ms);
        if (r.ms >= VERY_SLOW_CHECKPOINT_MS && Date.now() - this.lastVerySlowLogAt >= VERY_SLOW_LOG_EVERY_MS) {
            this.lastVerySlowLogAt = Date.now();
            const mb = (r.walBytes / (1024 * 1024)).toFixed(1);
            this.log(`[Hiệu năng] Ghi dồn DB (${mb} MB) mất ${(r.ms / 1000).toFixed(1)} s ở luồng phụ: ổ đĩa đang rất bận, luồng chính không phải chờ`);
        }
        try { this.onReport?.(r); } catch { /* a listener's error does not affect the worker */ }
    }
}

export const walCheckpoints = new WalCheckpointClient();
