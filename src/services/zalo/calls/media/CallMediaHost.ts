/**
 * Main-process handle of the call media process (callMediaWorker.ts in an Electron utilityProcess, one per call): forks it,
 * sends prepare / start / stop and waits for the answers, hands the call window a MessagePort straight to it, and makes sure it
 * goes away after the call.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { CallMediaControl, CallMediaPrepared } from '../ZaloCallSession';
import type { CallMediaParams, CallMediaStats } from './callMediaSession';

export interface CallMediaHostHooks {
    onPeerMedia(server: string): void;
    onDiag(line: string): void;
    /** The process died during the call. */
    onCrash(detail: string): void;
}

interface Pending {
    resolve: (value: any) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
}

const PREPARE_TIMEOUT_MS = 10_000;
const START_TIMEOUT_MS = 5_000;
const STOP_TIMEOUT_MS = 2_000;
const MAX_LOG_LINES = 40;

/** callMediaWorker.js next to this file, the copy unpacked from app.asar when there is one. */
export function callMediaWorkerPath(dir: string = __dirname): string {
    const p = path.join(dir, 'callMediaWorker.js');
    if (p.includes('app.asar') && !p.includes('app.asar.unpacked')) {
        const unpacked = p.replace('app.asar', 'app.asar.unpacked');
        if (fs.existsSync(unpacked)) return unpacked;
    }
    return p;
}

export class CallMediaHost implements CallMediaControl {
    private child: any = null;
    private readonly pending = new Map<number, Pending>();
    private seq = 0;
    private stopped = false;
    private logLines = 0;

    constructor(private readonly hooks: CallMediaHostHooks) {}

    /** Fork now: an incoming call has the process ready by the time it is answered. */
    warmUp(): void {
        try {
            this.ensure();
        } catch (err: any) {
            this.hooks.onDiag(`media: ${err?.message || err}`);
        }
    }

    private ensure(): any {
        if (this.child) return this.child;
        if (this.stopped) throw new Error('media stopped');
        const { utilityProcess } = require('electron');
        const child = utilityProcess.fork(callMediaWorkerPath(), [], { serviceName: 'Deplao Zalo call', stdio: 'pipe' });
        child.on('message', (msg: any) => this.onMessage(msg));
        child.on('exit', (code: number) => {
            if (this.child !== child) return;
            this.child = null;
            for (const [id, p] of this.pending) {
                clearTimeout(p.timer);
                p.reject(new Error(`media process exited (${code})`));
                this.pending.delete(id);
            }
            if (!this.stopped) this.hooks.onCrash(`exit ${code}`);
        });
        const log = (chunk: Buffer) => {
            if (this.logLines >= MAX_LOG_LINES) return;
            this.logLines++;
            this.hooks.onDiag(`worker: ${String(chunk).trim().slice(0, 300)}`);
        };
        child.stdout?.on('data', log);
        child.stderr?.on('data', log);
        this.child = child;
        return child;
    }

    private onMessage(msg: any): void {
        if (!msg || typeof msg !== 'object') return;
        if (msg.event === 'peerMedia') this.hooks.onPeerMedia(String(msg.server || ''));
        else if (msg.event === 'diag') this.hooks.onDiag(String(msg.line || ''));
        else if (typeof msg.id === 'number') {
            const p = this.pending.get(msg.id);
            if (!p) return;
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.ok) p.resolve(msg);
            else p.reject(new Error(String(msg.error || 'media error')));
        }
    }

    private request(op: string, payload: Record<string, unknown>, timeoutMs: number, child: any = this.ensure()): Promise<any> {
        const id = ++this.seq;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`media ${op} timed out`));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            try {
                child.postMessage({ id, op, ...payload });
            } catch (err: any) {
                clearTimeout(timer);
                this.pending.delete(id);
                reject(err instanceof Error ? err : new Error(String(err)));
            }
        });
    }

    async prepare(params: CallMediaParams): Promise<CallMediaPrepared> {
        const r = await this.request('prepare', { params }, PREPARE_TIMEOUT_MS);
        return { best: r.best ?? null, answered: Number(r.answered) || 0, refused: Number(r.refused) || 0 };
    }

    async start(server: string | null): Promise<string> {
        const r = await this.request('start', { server }, START_TIMEOUT_MS);
        return String(r.server || '');
    }

    /** EndCall through the process, then it goes away. Safe to call more than once. */
    async stop(): Promise<CallMediaStats | null> {
        const child = this.child;
        this.stopped = true;
        if (!child) return null;
        try {
            const r = await this.request('stop', {}, STOP_TIMEOUT_MS, child);
            return r.stats ?? null;
        } catch {
            return null;
        } finally {
            this.kill();
        }
    }

    /** Give the call window a MessagePort straight to the media process (the Opus frames never pass through main). */
    connectWindow(webContents: { postMessage(channel: string, message: unknown, transfer?: unknown[]): void }): boolean {
        try {
            const child = this.ensure();
            const { MessageChannelMain } = require('electron');
            const { port1, port2 } = new MessageChannelMain();
            child.postMessage({ op: 'port' }, [port1]);
            webContents.postMessage('zaloCall:win:port', null, [port2]);
            return true;
        } catch (err: any) {
            this.hooks.onDiag(`media: ${err?.message || err}`);
            return false;
        }
    }

    kill(): void {
        this.stopped = true;
        const child = this.child;
        this.child = null;
        for (const [id, p] of this.pending) {
            clearTimeout(p.timer);
            p.reject(new Error('media stopped'));
            this.pending.delete(id);
        }
        try {
            child?.kill();
        } catch { /* already gone */ }
    }
}
