/**
 * TelegramCryptoWorker: main sends the AES-256-IGE step of big MTProto packets (file downloads and uploads) to a worker thread
 * (igeWorker.ts) instead of running GramJS's pure-JavaScript cipher on the main thread. mtprotoCryptoPatch.ts decides which
 * packets come here.
 *
 * Every failure returns null and the caller runs GramJS's own code on the main thread, so results never change: not enabled
 * (tests), worker file missing, worker error / exit / timeout. Unused for IDLE_TERMINATE_MS → the worker stops (RAM); the next
 * big packet starts it again. After MAX_CRASHES unexpected exits it stays off until the app restarts.
 */
import * as fs from 'fs';
import * as path from 'path';

export const IGE_TIMEOUT_MS = 30_000;
export const IGE_IDLE_TERMINATE_MS = 5 * 60_000;
const MAX_CRASHES = 3;

export type IgeOp = 'encrypt' | 'decrypt';

/** What mtprotoCryptoPatch needs; tests pass an in-process runner. */
export interface IgeRunner {
    /** false = do not even prepare a job (no worker possible), GramJS runs as before. */
    readonly available: boolean;
    /** null = could not run off the main thread, the caller computes it itself. */
    run(op: IgeOp, key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Buffer | null>;
}

type Worker = import('worker_threads').Worker;

interface Pending {
    resolve: (v: Buffer | null) => void;
    timer: ReturnType<typeof setTimeout>;
}

/** Path of igeWorker.js next to this file (prefers the copy unpacked from app.asar: worker_threads cannot read asar). */
function resolveWorkerPath(dir: string = __dirname): string | null {
    const p = path.join(dir, 'igeWorker.js');
    const candidates = p.includes('app.asar') && !p.includes('app.asar.unpacked') ? [p.replace('app.asar', 'app.asar.unpacked'), p] : [p];
    for (const c of candidates) {
        try { if (fs.existsSync(c)) return c; } catch { /* ignore */ }
    }
    return null;
}

/** A copy with its own ArrayBuffer, sent by transfer: posting a view would clone its whole backing buffer (Node pools small Buffers). */
function ownCopy(src: Uint8Array): Uint8Array {
    const out = new Uint8Array(src.byteLength);
    out.set(src);
    return out;
}

export class TelegramCryptoWorker implements IgeRunner {
    private enabled = false;
    private disabled = false;
    private crashes = 0;
    private worker: Worker | null = null;
    private stopping: Worker | null = null;
    private seq = 0;
    private readonly pending = new Map<number, Pending>();
    private idleTimer: ReturnType<typeof setTimeout> | null = null;
    private log: (msg: string) => void = () => undefined;
    private readonly workerFile: string | undefined;
    private readonly timeoutMs: number;

    /** workerFile / timeoutMs: tests only. */
    constructor(opts: { workerFile?: string; timeoutMs?: number } = {}) {
        this.workerFile = opts.workerFile;
        this.timeoutMs = opts.timeoutMs ?? IGE_TIMEOUT_MS;
    }

    /** main.ts (after app ready). */
    enable(opts: { log?: (msg: string) => void } = {}): void {
        this.enabled = true;
        if (opts.log) this.log = opts.log;
    }

    get available(): boolean {
        return this.enabled && !this.disabled;
    }

    run(op: IgeOp, key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Buffer | null> {
        if (!this.available) return Promise.resolve(null);
        const w = this.spawn();
        if (!w) return Promise.resolve(null);
        this.touch();
        return new Promise(resolve => {
            const id = ++this.seq;
            const timer = setTimeout(() => {
                if (!this.pending.delete(id)) return;
                resolve(null);
                // Stuck worker: stop it (counts as a crash), the next job starts a fresh one
                this.log(`[TelegramCrypto] Luồng phụ không trả lời sau ${Math.round(this.timeoutMs / 1000)} s: giải mã trên luồng chính`);
                if (this.worker === w) void w.terminate().catch(() => undefined);
            }, this.timeoutMs);
            (timer as any).unref?.();
            this.pending.set(id, { resolve, timer });
            try {
                const payload = ownCopy(data);
                w.postMessage({ id, op, key: ownCopy(key), iv: ownCopy(iv), data: payload }, [payload.buffer as ArrayBuffer]);
            } catch {
                clearTimeout(timer);
                this.pending.delete(id);
                resolve(null);
            }
        });
    }

    /** Tests / shutdown: stops the worker now (pending jobs resolve null). */
    async stop(): Promise<void> {
        const w = this.worker;
        if (!w) return;
        this.worker = null;
        this.stopping = w;
        await w.terminate().catch(() => undefined);
    }

    private spawn(): Worker | null {
        if (this.worker) return this.worker;
        const file = this.workerFile === undefined ? resolveWorkerPath() : (fs.existsSync(this.workerFile) ? this.workerFile : null);
        if (!file) {
            this.disabled = true;
            this.log('[TelegramCrypto] Không tìm thấy igeWorker.js: giải mã Telegram trên luồng chính như cũ');
            return null;
        }
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { Worker } = require('worker_threads') as typeof import('worker_threads');
            const w = new Worker(file);
            w.on('message', (m: any) => this.onMessage(m));
            w.on('error', (err: any) => this.log(`[TelegramCrypto] Worker lỗi: ${err?.message || err}`));
            w.on('exit', code => {
                if (this.worker === w) this.worker = null;
                this.failPending();
                if (this.stopping === w) {
                    this.stopping = null;
                    return;
                }
                this.crashes++;
                if (this.crashes >= MAX_CRASHES) {
                    this.disabled = true;
                    this.log(`[TelegramCrypto] Worker dừng ${this.crashes} lần (mã ${code}): giải mã Telegram trên luồng chính như cũ`);
                }
            });
            // Do not keep the process alive just for the worker (exiting the app does not have to wait)
            w.unref();
            this.worker = w;
            return w;
        } catch (err: any) {
            this.disabled = true;
            this.log(`[TelegramCrypto] Không tạo được worker (${err?.message || err}): giải mã Telegram trên luồng chính như cũ`);
            return null;
        }
    }

    private onMessage(m: any): void {
        const p = m && typeof m.id === 'number' ? this.pending.get(m.id) : undefined;
        if (!p) return;
        this.pending.delete(m.id);
        clearTimeout(p.timer);
        const d = m.ok ? m.data : null;
        // Structured clone turns the Buffer into a Uint8Array: same bytes, no copy
        p.resolve(d instanceof Uint8Array ? Buffer.from(d.buffer, d.byteOffset, d.byteLength) : null);
        if (!this.pending.size) this.touch();
    }

    private failPending(): void {
        const list = [...this.pending.values()];
        this.pending.clear();
        for (const p of list) {
            clearTimeout(p.timer);
            p.resolve(null);
        }
    }

    /** Idle for IGE_IDLE_TERMINATE_MS → stop the worker (saves RAM); the next big packet creates it again. */
    private touch(): void {
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = setTimeout(() => {
            this.idleTimer = null;
            const w = this.worker;
            if (!w || this.pending.size) return;
            this.worker = null;
            this.stopping = w;
            void w.terminate().catch(() => undefined);
        }, IGE_IDLE_TERMINATE_MS);
        (this.idleTimer as any).unref?.();
    }
}

export const telegramCrypto = new TelegramCryptoWorker();
