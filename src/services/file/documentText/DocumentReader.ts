/**
 * DocumentReader.ts: the text of a PDF, Word or Excel file for the main process.
 *
 * Each file is opened in a process of its own (documentWorker.ts) with a deadline and a memory limit: the files come from
 * customers, and one that hangs, runs out of memory or is built to do harm must not take the app with it. A document that was
 * just read is kept for a few minutes, because an agent reads a long one in parts.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { forkElectron, pluginEnv, type ChildLike, type ForkFn } from '../../plugins/PluginSandbox';
import { DocumentError, type DocumentErrorCode, type DocumentPicture, type DocumentText } from './types';

export const READ_TIMEOUT_MS = 25_000;
const MEMORY_LIMIT_MB = 768;
/** At once: a second document does not wait for a slow first one, and a hundred do not start a hundred processes. */
const MAX_RUNNING = 2;
const KEEP_MS = 10 * 60_000;
const KEEP_CHARS = 4_000_000;

const CODES: readonly DocumentErrorCode[] = ['UNSUPPORTED', 'PASSWORD', 'BROKEN', 'TOO_LARGE', 'TIMEOUT'];

export interface DocumentReaderOptions {
    fork?: ForkFn;
    workerPath?: string;
    timeoutMs?: number;
    execArgv?: string[];
    env?: Record<string, string>;
}

/** documentWorker.js next to this file; from the copy outside app.asar when the app is packaged. */
export function documentWorkerPath(dir: string = __dirname): string {
    const file = path.join(dir, 'documentWorker.js');
    const unpacked = file.replace(/app\.asar(?!\.unpacked)/, 'app.asar.unpacked');
    return unpacked !== file && fs.existsSync(unpacked) ? unpacked : file;
}

export class DocumentReader {
    private readonly kept = new Map<string, { at: number; document: DocumentText }>();
    private running = 0;
    private readonly waiting: Array<() => void> = [];

    constructor(private readonly options: DocumentReaderOptions = {}) {}

    /** Rejects with a DocumentError when the file cannot be read. */
    async text(bytes: Buffer, signal?: AbortSignal): Promise<DocumentText> {
        const key = crypto.createHash('sha256').update(bytes).digest('hex');
        const known = this.kept.get(key);
        if (known && Date.now() - known.at < KEEP_MS) return known.document;
        const document: DocumentText = await this.inTurn(() => this.run({ op: 'text', data: bytes.toString('base64') }, signal));
        this.keep(key, document);
        return document;
    }

    /** Pages of a scanned PDF or pictures of a Word document (numbers count from 1). Empty when there is nothing to show. */
    async pictures(bytes: Buffer, numbers: readonly number[], signal?: AbortSignal): Promise<DocumentPicture[]> {
        const found: any[] = await this.inTurn(() => this.run({ op: 'pictures', data: bytes.toString('base64'), numbers }, signal));
        return found.map(picture => ({
            number: Number(picture.number), mime: String(picture.mime), data: Buffer.from(String(picture.data), 'base64'), ...(picture.incomplete ? { incomplete: true } : {}),
        }));
    }

    private keep(key: string, document: DocumentText): void {
        this.kept.delete(key);
        this.kept.set(key, { at: Date.now(), document });
        let chars = 0;
        for (const [other, { at, document: held }] of [...this.kept].reverse()) {
            chars += held.text.length;
            if (chars > KEEP_CHARS || Date.now() - at >= KEEP_MS) this.kept.delete(other);
        }
    }

    private async inTurn<T>(job: () => Promise<T>): Promise<T> {
        if (this.running >= MAX_RUNNING) await new Promise<void>(resolve => this.waiting.push(resolve));
        this.running++;
        try {
            return await job();
        } finally {
            this.running--;
            this.waiting.shift()?.();
        }
    }

    private run(job: { op: 'text' | 'pictures'; data: string; numbers?: readonly number[] }, signal?: AbortSignal): Promise<any> {
        return new Promise((resolve, reject) => {
            if (signal?.aborted) return reject(new DocumentError('TIMEOUT'));
            let child: ChildLike;
            try {
                child = (this.options.fork ?? forkElectron)(this.options.workerPath ?? documentWorkerPath(), {
                    env: { ...pluginEnv({}), ...this.options.env },
                    execArgv: this.options.execArgv ?? [`--max-old-space-size=${MEMORY_LIMIT_MB}`],
                    serviceName: 'Deplao documents',
                });
            } catch (err: any) {
                return reject(new DocumentError('BROKEN', `no process: ${err?.message || err}`));
            }
            // Nobody reads its output: without this a library that writes warnings would fill the pipe and stop
            child.stdout?.resume();
            child.stderr?.resume();

            let settled = false;
            const finish = (settle: () => void): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                signal?.removeEventListener('abort', onAbort);
                child.kill();
                settle();
            };
            const fail = (code: DocumentErrorCode): void => finish(() => reject(new DocumentError(code)));
            const onAbort = (): void => fail('TIMEOUT');
            const timer = setTimeout(() => fail('TIMEOUT'), this.options.timeoutMs ?? READ_TIMEOUT_MS);
            signal?.addEventListener('abort', onAbort, { once: true });

            child.onMessage(message => {
                if (message?.ready) child.send(job);
                else if (message?.ok) finish(() => resolve(message.result));
                else if (message) fail(CODES.includes(message.code) ? message.code : 'BROKEN');
            });
            // Ended without an answer: nearly always out of memory
            child.onExit(() => fail('TOO_LARGE'));
        });
    }
}

let shared: DocumentReader | null = null;

/** The reader of the app. */
export function documentReader(): DocumentReader {
    shared ??= new DocumentReader();
    return shared;
}
