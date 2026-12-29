/**
 * DbReadClient: main sends the heavy SELECT statements of DatabaseService (opening a conversation, searching messages, photo / file lists, conversation
 * lists, group members, reports) to the read threads (dbReadWorker.ts) instead of running better-sqlite3 synchronously on the main thread. On a slow disk
 * (the machine just woke up, RAM full, another program using the disk) each read can take several seconds: before, the whole app froze for those seconds;
 * now only that command waits.
 *
 * Two threads (ReadLane): a report that holds a busy disk for a minute must not keep a conversation from opening or a search from answering.
 *
 * The result is never different from the old path: not enabled (tests), the worker could not be created, a statement failed in the worker (e.g. a SQL
 * function that is only registered on the main connection) → run() returns null and DatabaseService runs that statement on the main thread as before.
 *
 * What the disk or the machine is to blame for is an error instead (DbReadError): the main thread would wait just as long, fail the same way, or take the
 * whole app down (a result too large for the memory).
 *  - the disk does not answer for READ_TIMEOUT_MS: DbReadTimeoutError;
 *  - a damaged file, a full disk, an I/O error, no memory: DbReadFailedError;
 *  - a statement that has taken down two workers: DbReadFailedError, and it is not tried again for a while.
 * A worker that dies is replaced at once and the statements waiting behind the running one go on in the new one (worker/workerRest.ts: too many crashes).
 *
 * A worker that is not used for IDLE_TERMINATE_MS is stopped (saves RAM); the next read creates it again.
 */
import * as fs from 'fs';
import * as path from 'path';
import { tr } from '../../../shared/i18n';
import { dbTroubleOf } from '../open/dbOpenGuard';
import { WorkerRest } from '../worker/workerRest';
import type { ReadRequest } from './readOps';

/** Longest wait for ONE statement (the statements queued behind it do not use up their own time). */
export const READ_TIMEOUT_MS = 3 * 60_000;
export const IDLE_TERMINATE_MS = 10 * 60_000;
/** A statement that took down two workers is refused for this long. */
export const DEADLY_FOR_MS = 10 * 60_000;
/** The timer fired this much later than planned: the machine slept, the disk got no time to answer. */
const SLEEP_GAP_MS = 30_000;

/**
 * open: what the person is waiting for (opening a conversation, a page of the conversation list, the members of one group).
 * heavy: reads that can hold a busy disk for many seconds (file / link lists, reports, the whole contact list or every group member of an account).
 * search: many short reads somebody waits for (message search). They leave the open thread alone unless a heavy read is running.
 */
export type ReadLane = 'open' | 'heavy' | 'search';

export type ReadExecutor = (req: ReadRequest, lane: ReadLane) => unknown | Promise<unknown>;

/** A read that the main thread must not try again. The text is for the person. */
export class DbReadError extends Error {}

/** The disk did not answer one statement within READ_TIMEOUT_MS. */
export class DbReadTimeoutError extends DbReadError {
    constructor() {
        super(tr('Ổ đĩa đang quá bận nên chưa đọc được dữ liệu. Thử lại sau ít phút.'));
        this.name = 'DbReadTimeoutError';
    }
}

/** busy = another program holds the file; memory = the result does not fit; crash = the statement takes the worker down. */
export type ReadTrouble = 'damaged' | 'full' | 'io' | 'busy' | 'memory' | 'crash';

function readTroubleText(trouble: ReadTrouble): string {
    switch (trouble) {
        case 'damaged': return tr('File dữ liệu bị hỏng một phần nên chưa đọc được mục này.');
        case 'full': return tr('Ổ đĩa đã đầy nên chưa đọc được dữ liệu. Dọn bớt ổ đĩa rồi thử lại.');
        case 'memory': return tr('Máy đang thiếu bộ nhớ nên chưa đọc được mục này. Tắt bớt ứng dụng rồi thử lại.');
        default: return tr('Chưa đọc được dữ liệu, thử lại sau ít phút.');
    }
}

/** The statement cannot be answered because of the disk, the file or the memory. */
export class DbReadFailedError extends DbReadError {
    constructor(readonly trouble: ReadTrouble, readonly cause = '') {
        super(readTroubleText(trouble));
        this.name = 'DbReadFailedError';
    }
}

/** The error of a statement in the worker: null = the main thread may well be able to run it (it has more SQL functions, and the DB open already). */
export function readFailureOf(err: { message?: unknown; code?: unknown } | null | undefined): DbReadFailedError | null {
    const code = String(err?.code || '');
    const cause = `${code} ${String(err?.message ?? '')}`.trim();
    if (/^SQLITE_(NOMEM|TOOBIG)/.test(code)) return new DbReadFailedError('memory', cause);
    // The worker has waited for the other program already
    if (/^SQLITE_BUSY/.test(code)) return new DbReadFailedError('busy', cause);
    const trouble = dbTroubleOf(err);
    return trouble === 'damaged' || trouble === 'full' || trouble === 'io' ? new DbReadFailedError(trouble, cause) : null;
}

type Worker = import('worker_threads').Worker;
type ReadResult = { value: unknown } | null;

interface Pending {
    req: ReadRequest;
    resolve: (v: ReadResult) => void;
    reject: (err: Error) => void;
    /** Workers that died while running this statement. */
    kills: number;
}

/** The same statement with the same values. */
const statementKey = (req: ReadRequest): string => [req.sql, ...req.params.map(String)].join('\u0001');

/** Statements that took down two workers (both threads share this): refused until the time is over. */
class DeadlyStatements {
    private readonly until = new Map<string, number>();

    add(req: ReadRequest): void {
        const now = Date.now();
        for (const [key, end] of this.until) if (end <= now) this.until.delete(key);
        this.until.set(statementKey(req), now + DEADLY_FOR_MS);
    }

    has(req: ReadRequest): boolean {
        return this.until.size > 0 && (this.until.get(statementKey(req)) ?? 0) > Date.now();
    }
}

/** Path of dbReadWorker.js next to this file (prefers the copy unpacked from app.asar: worker_threads cannot read asar). */
function resolveWorkerPath(dir: string = __dirname): string | null {
    const p = path.join(dir, 'dbReadWorker.js');
    const candidates = p.includes('app.asar') && !p.includes('app.asar.unpacked') ? [p.replace('app.asar', 'app.asar.unpacked'), p] : [p];
    for (const c of candidates) {
        try { if (fs.existsSync(c)) return c; } catch { /* ignore */ }
    }
    return null;
}

/** The real better_sqlite3.node on disk (the worker does not need the 'bindings' package inside app.asar), as in dbsync/DbOpsClient. */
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

/** Structured clone turns a Buffer into a Uint8Array: returns the Buffer as better-sqlite3 does on the main thread. */
function withBuffers(value: unknown): unknown {
    const fix = (row: unknown) => {
        if (!row || typeof row !== 'object') return;
        const r = row as Record<string, unknown>;
        for (const k of Object.keys(r)) {
            const v = r[k];
            if (v instanceof Uint8Array && !Buffer.isBuffer(v)) r[k] = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
        }
    };
    if (Array.isArray(value)) value.forEach(fix);
    else fix(value);
    return value;
}

/** One read worker: created on the first read, answers in the order asked, stopped when unused. */
class ReadThread {
    /** dbReadWorker.js is not there: nothing to try again. */
    private missing = false;
    private readonly rest = new WorkerRest();
    private worker: Worker | null = null;
    /** The worker has loaded its code: from here on a crash is the doing of the statement that runs. */
    private ready = false;
    private lastError: { message?: unknown; code?: unknown } | null = null;
    private seq = 0;
    /** In the order sent: the first one is the statement running now. */
    private readonly pending = new Map<number, Pending>();
    private idleTimer: ReturnType<typeof setTimeout> | null = null;
    private answerTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(private readonly log: (msg: string) => void, private readonly deadly: DeadlyStatements) {}

    get busy(): boolean {
        return this.pending.size > 0;
    }

    /** null = cannot run in this worker. */
    run(req: ReadRequest): Promise<ReadResult> {
        return new Promise((resolve, reject) => this.submit({ req, resolve, reject, kills: 0 }));
    }

    private submit(p: Pending): void {
        const w = this.spawn();
        if (!w) {
            p.resolve(null);
            return;
        }
        this.touch();
        const id = ++this.seq;
        this.pending.set(id, p);
        if (this.pending.size === 1) this.watchAnswer();
        try {
            w.postMessage({ id, op: p.req.op, dbPath: p.req.dbPath, sql: p.req.sql, params: p.req.params });
        } catch {
            this.pending.delete(id);
            this.watchAnswer();
            p.resolve(null);
        }
    }

    /** Asks the worker to close its connections; the flag turns 1 once it did (the reads sent before finish first). null = no worker. */
    requestClose(): Int32Array | null {
        const w = this.worker;
        if (!w) return null;
        const shared = new SharedArrayBuffer(4);
        try {
            w.postMessage({ id: ++this.seq, op: 'closeAll', flag: shared });
        } catch {
            return null;
        }
        return new Int32Array(shared);
    }

    private spawn(): Worker | null {
        if (this.worker) return this.worker;
        if (this.missing || this.rest.leftMs() > 0) return null;
        const file = resolveWorkerPath();
        if (!file) {
            this.missing = true;
            this.log('[DbRead] Không tìm thấy dbReadWorker.js: đọc trên luồng chính như cũ');
            return null;
        }
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { Worker } = require('worker_threads') as typeof import('worker_threads');
            const w = new Worker(file, { workerData: { nativeBinding: resolveNativeBinding() } });
            w.on('message', (m: any) => { if (this.worker === w) this.onMessage(m); });
            w.on('error', (err: any) => {
                if (this.worker === w) this.lastError = err;
                this.log(`[DbRead] Worker lỗi: ${err?.message || err}`);
            });
            // A worker stopped because nobody used it is not this.worker any more: a new one may be at work already
            w.on('exit', (code) => { if (this.worker === w) this.onCrash(code); });
            // Do not keep the process alive just for the worker (exiting the app does not have to wait)
            w.unref();
            this.worker = w;
            this.ready = false;
            this.lastError = null;
            return w;
        } catch (err: any) {
            this.rest.begin();
            this.log(`[DbRead] Không tạo được worker (${err?.message || err}): tạm đọc trên luồng chính`);
            return null;
        }
    }

    private onMessage(m: any): void {
        this.ready = true;
        const p = m && typeof m.id === 'number' ? this.pending.get(m.id) : undefined;
        if (!p) return;
        this.pending.delete(m.id);
        this.watchAnswer();
        const failure = m.ok ? null : readFailureOf(m.error);
        if (failure) {
            this.log(`[DbRead] Không đọc được (${failure.cause}) | SQL: ${p.req.sql}`);
            p.reject(failure);
        } else {
            p.resolve(m.ok ? { value: withBuffers(m.result) } : null);
        }
        if (!this.pending.size) this.touch();
    }

    /** The worker died by itself: the statement it was running is the likely reason, the ones behind it have done nothing and go on in a new worker. */
    private onCrash(code: number): void {
        const waiting = [...this.pending.values()];
        this.pending.clear();
        this.watchAnswer();
        this.worker = null;
        const running = this.ready ? waiting.shift() : undefined;
        const noMemory = /OUT_OF_MEMORY/.test(String(this.lastError?.code || ''));
        let resting = false;
        if (running && (noMemory || running.kills > 0)) {
            this.log(`[DbRead] Bỏ một lệnh đọc làm chết luồng đọc (mã ${code}${noMemory ? ', hết bộ nhớ' : ''}) | SQL: ${running.req.sql}`);
            this.deadly.add(running.req);
            running.reject(new DbReadFailedError(noMemory ? 'memory' : 'crash', `exit ${code}`));
        } else {
            resting = this.rest.crashed(running ? statementKey(running.req) : '');
            if (running) {
                running.kills++;
                // Last in the line: the others must not wait for it to fail once more
                waiting.push(running);
            }
        }
        if (resting) this.log(`[DbRead] Worker chết nhiều lần (mã ${code}): tạm đọc trên luồng chính`);
        for (const p of waiting) this.submit(p);
    }

    /** Restarted for the next statement each time the worker answers: only a statement that itself takes READ_TIMEOUT_MS runs out of time. */
    private watchAnswer(): void {
        if (this.answerTimer) clearTimeout(this.answerTimer);
        this.answerTimer = null;
        if (!this.pending.size) return;
        const due = Date.now() + READ_TIMEOUT_MS;
        this.answerTimer = setTimeout(() => {
            const first = this.pending.entries().next().value;
            if (first && Date.now() - due < SLEEP_GAP_MS) {
                this.pending.delete(first[0]);
                this.log(`[DbRead] Ổ đĩa không trả lời sau ${READ_TIMEOUT_MS / 1000} giây: bỏ qua một lệnh đọc`);
                first[1].reject(new DbReadTimeoutError());
            }
            this.watchAnswer();
        }, READ_TIMEOUT_MS);
        (this.answerTimer as any).unref?.();
    }

    /** Without IDLE_TERMINATE_MS → stop the worker (saves RAM); the next read creates it again. */
    private touch(): void {
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = setTimeout(() => {
            this.idleTimer = null;
            const w = this.worker;
            if (!w || this.pending.size) return;
            this.worker = null;
            void w.terminate().catch(() => undefined);
        }, IDLE_TERMINATE_MS);
        (this.idleTimer as any).unref?.();
    }
}

export class DbReadClient {
    private enabled = false;
    private executor: ReadExecutor | null = null;
    private executorCloseAll: (() => void) | null = null;
    private log: (msg: string) => void = () => undefined;
    private readonly deadly = new DeadlyStatements();
    private readonly openThread = new ReadThread((msg) => this.log(msg), this.deadly);
    private readonly heavyThread = new ReadThread((msg) => this.log(msg), this.deadly);

    /** main.ts (after app ready): heavy reads go through the workers. */
    enable(opts: { log?: (msg: string) => void } = {}): void {
        this.enabled = true;
        if (opts.log) this.log = opts.log;
    }

    /** Test: run the read statement in-process (e.g. readOps + node:sqlite); null = use the default. */
    setExecutor(fn: ReadExecutor | null, closeAll?: () => void): void {
        this.executor = fn;
        this.executorCloseAll = fn ? closeAll || null : null;
    }

    /** null = cannot run off the main thread (the caller reads as before). Rejects with a DbReadError when the main thread must not try it either. */
    async run(req: ReadRequest, lane: ReadLane = 'open'): Promise<ReadResult> {
        // Binary parameters: the main thread handles them (structured clone changes the Buffer type)
        if (req.params.some(p => p instanceof Uint8Array)) return null;
        if (this.executor) {
            try {
                return { value: withBuffers(await this.executor(req, lane)) };
            } catch (err: any) {
                const failure = err instanceof DbReadError ? err : readFailureOf(err);
                if (failure) throw failure;
                return null;
            }
        }
        if (!this.enabled) return null;
        if (this.deadly.has(req)) throw new DbReadFailedError('crash', 'refused');
        // An idle heavy thread helps out when the person opens several things at once; a heavy read never takes the open thread
        const heavyIdle = !this.heavyThread.busy;
        const thread = lane === 'heavy' || (heavyIdle && (lane === 'search' || this.openThread.busy)) ? this.heavyThread : this.openThread;
        return thread.run(req);
    }

    /**
     * Closes every connection of the workers and WAITS for it (at most timeoutMs), DatabaseService calls this right before closing / replacing / moving
     * the DB file (Windows does not allow replacing an open file). Read commands sent before it finish first.
     */
    closeAllSync(timeoutMs = 2000): void {
        if (this.executor) {
            try { this.executorCloseAll?.(); } catch { /* ignore */ }
            return;
        }
        const deadline = Date.now() + timeoutMs;
        const flags = [this.openThread.requestClose(), this.heavyThread.requestClose()];
        for (const flag of flags) {
            if (!flag) continue;
            try {
                Atomics.wait(flag, 0, 0, Math.max(0, deadline - Date.now()));
            } catch {
                // This thread must not use Atomics.wait: wait while busy, at most until the deadline
                while (Atomics.load(flag, 0) === 0 && Date.now() < deadline) { /* wait */ }
            }
        }
    }
}

export const dbReads = new DbReadClient();
