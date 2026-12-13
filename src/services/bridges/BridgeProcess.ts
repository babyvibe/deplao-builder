/**
 * BridgeProcess: one child process speaking protocol v3 (JSON lines on stdio).
 *
 * Request  (stdin):  {"id":1,"method":"x","params":{}}
 * Response (stdout): {"id":1,"ok":true,"data":{}} | {"id":1,"ok":false,"error":"...","errorCode":"CODE"}
 * Event    (stdout): {"event":{"type":"x","data":{},"timestamp":<ms>}}
 * stderr carries redacted logs only.
 *
 * Every start bumps a generation counter; output, exits and pending requests that belong to an
 * older process are dropped so a dead bridge can never answer for (or emit into) a new one.
 */
import { ChildProcess, spawn } from 'child_process';
import { EventEmitter } from 'events';
import path from 'path';
import Logger from '../../utils/Logger';
import { BridgeError, normalizeBridgeCode } from './BridgeError';
import { redactBridgeLog } from './redact';

export const BRIDGE_PROTOCOL_VERSION = 3;
export const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;
export const MAX_LINE_BYTES = 64 * 1024 * 1024;

export interface BridgeEvent<T = any> {
  type: string;
  data: T;
  timestamp: number;
}

export interface BridgeHello {
  protocolVersion: number;
  bridge: string;
  bridgeVersion: string;
  capabilities: string[];
  limits: Record<string, any>;
}

export interface BridgeExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  generation: number;
  /** true when the exit followed stop() / kill() from this side */
  expected: boolean;
  /** first Go "panic:" / "fatal error:" line seen on stderr, redacted */
  crashLine?: string;
}

export interface BridgeRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface BridgeProcessOptions {
  /** Log tag, e.g. "whatsapp:wa_8491". */
  name: string;
  binaryPath: string;
  args?: string[];
  /** Extra environment variables for this bridge (merged over process.env). */
  env?: Record<string, string>;
  /** Working directory; defaults to the binary's folder. */
  cwd?: string;
  /** Expected hello.bridge value (e.g. "whatsapp"); not checked when omitted. */
  expectedBridge?: string;
  /** Accepted bridgeVersion values; any version when omitted or empty. */
  allowedVersions?: string[];
  helloTimeoutMs?: number;
  /** Time to wait for the process to exit after shutdown before killing it. */
  stopTimeoutMs?: number;
  maxLineBytes?: number;
}

interface PendingRequest {
  method: string;
  generation: number;
  resolve: (data: any) => void;
  reject: (err: Error) => void;
  cleanup: () => void;
}

export interface BridgeProcess {
  on(event: 'event', listener: (evt: BridgeEvent) => void): this;
  on(event: 'exit', listener: (info: BridgeExitInfo) => void): this;
  once(event: 'exit', listener: (info: BridgeExitInfo) => void): this;
}

export class BridgeProcess extends EventEmitter {
  readonly options: BridgeProcessOptions;
  private child: ChildProcess | null = null;
  private gen = 0;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private helloInfo: BridgeHello | null = null;
  private stopping = false;
  private exitPromise: Promise<BridgeExitInfo> | null = null;

  constructor(options: BridgeProcessOptions) {
    super();
    this.options = options;
  }

  get generation(): number { return this.gen; }
  get running(): boolean { return this.child !== null; }
  get ready(): boolean { return this.child !== null && this.helloInfo !== null; }
  get pid(): number | undefined { return this.child?.pid; }
  get hello(): BridgeHello | null { return this.helloInfo; }
  get bridgeVersion(): string { return this.helloInfo?.bridgeVersion ?? ''; }
  get capabilities(): string[] { return this.helloInfo?.capabilities ?? []; }
  get limits(): Record<string, any> { return this.helloInfo?.limits ?? {}; }

  supports(capability: string): boolean {
    return this.capabilities.includes(capability);
  }

  /** Spawn the bridge and complete the hello handshake. Throws BridgeError on failure. */
  async start(): Promise<BridgeHello> {
    if (this.child) throw new BridgeError('INTERNAL', 'Bridge already running', 'start');
    const o = this.options;
    const generation = ++this.gen;
    this.helloInfo = null;
    this.stopping = false;

    let child: ChildProcess;
    try {
      child = spawn(o.binaryPath, o.args ?? [], {
        cwd: o.cwd ?? path.dirname(o.binaryPath),
        env: { ...process.env, ...(o.env ?? {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err: any) {
      throw new BridgeError('HANDSHAKE_FAILED', `Cannot spawn bridge: ${err?.message || err}`, 'start');
    }
    this.child = child;
    this.attach(child, generation);

    try {
      const hello = await this.request<BridgeHello>('hello', { protocolVersion: BRIDGE_PROTOCOL_VERSION }, {
        timeoutMs: o.helloTimeoutMs ?? 15_000,
      });
      this.checkHello(hello);
      if (generation !== this.gen) throw new BridgeError('PROCESS_EXITED', 'Bridge restarted during hello', 'hello');
      this.helloInfo = {
        protocolVersion: hello.protocolVersion,
        bridge: String(hello.bridge ?? ''),
        bridgeVersion: String(hello.bridgeVersion ?? ''),
        capabilities: Array.isArray(hello.capabilities) ? hello.capabilities.map(String) : [],
        limits: hello.limits && typeof hello.limits === 'object' ? hello.limits : {},
      };
      Logger.log(`[Bridge:${o.name}] Ready: ${this.helloInfo.bridge} ${this.helloInfo.bridgeVersion} (pid ${child.pid})`);
      return this.helloInfo;
    } catch (err: any) {
      if (this.child === child) {
        this.kill();
        await Promise.race([
          this.exitPromise,
          new Promise((r) => { const t = setTimeout(r, 2000); t.unref?.(); }),
        ]);
        if (this.child === child) this.child = null;
      }
      if (err instanceof BridgeError && err.method === 'hello' && err.code !== 'PROCESS_EXITED' && err.code !== 'HANDSHAKE_FAILED') {
        throw new BridgeError('HANDSHAKE_FAILED', `Hello failed: ${err.message}`, 'hello');
      }
      throw err;
    }
  }

  private checkHello(hello: BridgeHello): void {
    const o = this.options;
    if (!hello || hello.protocolVersion !== BRIDGE_PROTOCOL_VERSION) {
      throw new BridgeError('HANDSHAKE_FAILED',
        `Unsupported bridge protocol ${hello?.protocolVersion} (expected ${BRIDGE_PROTOCOL_VERSION})`, 'hello');
    }
    if (o.expectedBridge && hello.bridge !== o.expectedBridge) {
      throw new BridgeError('HANDSHAKE_FAILED', `Unexpected bridge "${hello.bridge}" (expected "${o.expectedBridge}")`, 'hello');
    }
    if (o.allowedVersions?.length && !o.allowedVersions.includes(String(hello.bridgeVersion))) {
      throw new BridgeError('HANDSHAKE_FAILED', `Bridge version ${hello.bridgeVersion} is not allowed`, 'hello');
    }
  }

  /** Send a request; resolves with `data`, rejects with BridgeError. */
  request<T = any>(method: string, params: Record<string, any> = {}, opts: BridgeRequestOptions = {}): Promise<T> {
    const child = this.child;
    if (!child || !child.stdin || child.stdin.destroyed || !child.stdin.writable) {
      return Promise.reject(new BridgeError('NOT_STARTED', 'Bridge is not running', method));
    }
    if (opts.signal?.aborted) {
      return Promise.reject(new BridgeError('ABORTED', 'Request aborted', method));
    }
    const id = this.nextId++;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const onAbort = () => this.settle(id, new BridgeError('ABORTED', 'Request aborted', method));
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
      };
      this.pending.set(id, { method, generation: this.gen, resolve, reject, cleanup });
      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        timer = setTimeout(() => this.settle(id, new BridgeError('TIMEOUT', `Request timed out after ${timeoutMs} ms`, method)), timeoutMs);
      }
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      let line: string;
      try {
        line = JSON.stringify({ id, method, params: params ?? {} }) + '\n';
      } catch (err: any) {
        this.settle(id, new BridgeError('BAD_REQUEST', `Params are not serializable: ${err?.message}`, method));
        return;
      }
      child.stdin!.write(line, 'utf8', (err) => {
        if (err) this.settle(id, new BridgeError('PROCESS_EXITED', `Write failed: ${err.message}`, method));
      });
    });
  }

  /** Resolve or reject a pending request once. */
  private settle(id: number, err: Error | null, data?: any): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    p.cleanup();
    if (err) p.reject(err); else p.resolve(data);
  }

  private attach(child: ChildProcess, generation: number): void {
    const o = this.options;
    const maxLine = o.maxLineBytes ?? MAX_LINE_BYTES;
    let chunks: Buffer[] = [];
    let pendingLen = 0;
    let discarding = false;
    let crashLine: string | undefined;
    let stderrCarry = '';

    child.stdout!.on('data', (chunk: Buffer) => {
      let rest = chunk;
      while (rest.length > 0) {
        const nl = rest.indexOf(0x0a);
        if (nl === -1) {
          if (!discarding) {
            chunks.push(rest);
            pendingLen += rest.length;
            if (pendingLen > maxLine) {
              Logger.warn(`[Bridge:${o.name}] Dropping stdout line over ${maxLine} bytes`);
              chunks = [];
              pendingLen = 0;
              discarding = true;
            }
          }
          break;
        }
        const piece = rest.subarray(0, nl);
        rest = rest.subarray(nl + 1);
        if (discarding) {
          discarding = false;
          continue;
        }
        if (pendingLen + piece.length > maxLine) {
          Logger.warn(`[Bridge:${o.name}] Dropping stdout line over ${maxLine} bytes`);
        } else {
          const line = (chunks.length ? Buffer.concat([...chunks, piece]) : piece).toString('utf8');
          this.handleLine(line, generation);
        }
        chunks = [];
        pendingLen = 0;
      }
    });

    child.stderr!.on('data', (chunk: Buffer) => {
      if (generation !== this.gen) return;
      const lines = (stderrCarry + chunk.toString('utf8')).split(/\r?\n/);
      stderrCarry = (lines.pop() || '').slice(-4096);
      for (const raw of lines) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const cleaned = redactBridgeLog(trimmed);
        if (!crashLine && /^(?:panic|fatal error): /.test(trimmed)) crashLine = cleaned.slice(0, 240);
        Logger.log(`[Bridge:${o.name}:stderr] ${cleaned}`);
      }
    });

    child.stdin!.on('error', (err) => {
      if (generation === this.gen) Logger.warn(`[Bridge:${o.name}] stdin error: ${err.message}`);
    });

    let exited = false;
    this.exitPromise = new Promise<BridgeExitInfo>((resolve) => {
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        if (exited) return;
        exited = true;
        const info: BridgeExitInfo = { code, signal, generation, expected: this.stopping, crashLine };
        resolve(info);
        if (generation !== this.gen || this.child !== child) return;
        this.child = null;
        this.helloInfo = null;
        for (const [id, p] of this.pending) {
          if (p.generation === generation) {
            this.settle(id, new BridgeError('PROCESS_EXITED',
              `Bridge exited (code ${code}${signal ? `, ${signal}` : ''})${crashLine ? `: ${crashLine}` : ''}`, p.method));
          }
        }
        const log = info.expected ? Logger.log.bind(Logger) : Logger.warn.bind(Logger);
        log(`[Bridge:${o.name}] Exited code=${code} signal=${signal}${crashLine ? ` crash=${crashLine}` : ''}`);
        this.emit('exit', info);
      };
      child.once('exit', onExit);
      child.once('error', (err: Error) => {
        Logger.warn(`[Bridge:${o.name}] Process error: ${err.message}`);
        onExit(null, null);
      });
    });
  }

  /** Parse one stdout line; output from an older generation is dropped. */
  protected handleLine(line: string, generation: number): void {
    if (generation !== this.gen) return;
    const text = line.trim();
    if (!text) return;
    let msg: any;
    try {
      msg = JSON.parse(text);
    } catch {
      Logger.warn(`[Bridge:${this.options.name}] Ignoring non-JSON stdout line (${text.length} chars)`);
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.event && typeof msg.event === 'object') {
      const evt: BridgeEvent = {
        type: String(msg.event.type ?? ''),
        data: msg.event.data ?? {},
        timestamp: Number(msg.event.timestamp) || Date.now(),
      };
      if (!evt.type) return;
      try {
        this.emit('event', evt);
      } catch (err: any) {
        Logger.warn(`[Bridge:${this.options.name}] Event listener failed for ${evt.type}: ${err?.message || err}`);
      }
      return;
    }

    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id);
      if (!p || p.generation !== generation) return;
      if (msg.ok === true) {
        this.settle(msg.id, null, msg.data ?? {});
      } else {
        this.settle(msg.id, new BridgeError(normalizeBridgeCode(msg.errorCode),
          redactBridgeLog(String(msg.error ?? 'Bridge error')), p.method));
      }
    }
  }

  /**
   * Graceful stop: `shutdown`, close stdin, wait up to stopTimeoutMs (5 s) for the exit, then kill.
   */
  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    const exitPromise = this.exitPromise;
    const budget = this.options.stopTimeoutMs ?? 5000;
    const deadline = Date.now() + budget;

    try {
      await this.request('shutdown', {}, { timeoutMs: Math.max(100, Math.min(2000, budget)) });
    } catch { /* already gone or hung: fall through to the exit wait */ }
    try { child.stdin?.end(); } catch { /* ignore */ }

    const remaining = Math.max(0, deadline - Date.now());
    const exited = await Promise.race([
      exitPromise?.then(() => true) ?? Promise.resolve(true),
      new Promise<boolean>((r) => { const t = setTimeout(() => r(false), remaining); t.unref?.(); }),
    ]);
    if (!exited && this.child === child) {
      Logger.warn(`[Bridge:${this.options.name}] No exit ${budget} ms after shutdown, killing`);
      this.kill();
      await Promise.race([
        exitPromise,
        new Promise((r) => { const t = setTimeout(r, 1000); t.unref?.(); }),
      ]);
    }
  }

  /** Kill immediately (no shutdown request). */
  kill(): void {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    try { child.stdin?.destroy(); } catch { /* ignore */ }
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
}
