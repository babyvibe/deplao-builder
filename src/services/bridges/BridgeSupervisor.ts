/**
 * BridgeSupervisor: one BridgeProcess per account, kept alive.
 *
 * - start / stop / restart per account;
 * - heartbeat: `ping` every 30 s, 3 missed pings -> restart;
 * - crash restart with backoff 5 s doubling up to 5 min, reset after 10 min healthy;
 * - onResume() after sleep restarts only bridges whose last good ping is older than 60 s;
 * - stopAll() for app quit (parallel, 6 s budget, then kill);
 * - 'status' events that channel services map to account status.
 */
import { EventEmitter } from 'events';
import Logger from '../../utils/Logger';
import { BridgeError } from './BridgeError';
import { BridgeEvent, BridgeHello, BridgeProcess, BridgeProcessOptions, BridgeRequestOptions } from './BridgeProcess';
import { registerSupervisor, unregisterSupervisor } from './registry';

export type BridgeStatus = 'starting' | 'ready' | 'restarting' | 'stopped' | 'failed';

export interface BridgeStatusEvent {
  accountId: string;
  status: BridgeStatus;
  /** crash | heartbeat | resume | manual | start-failed | handshake | stop | ... */
  reason?: string;
  /** delay before the next start when status = restarting */
  delayMs?: number;
  /** consecutive restart attempts since the last healthy period */
  attempt?: number;
  error?: string;
}

export interface BridgeSupervisorOptions {
  /** Bridge name used in logs and the registry, e.g. "whatsapp". */
  bridge: string;
  /** Build the process options for an account (binary, env, allowed versions...). */
  processOptions: (accountId: string) => BridgeProcessOptions;
  /** Optional hook after hello (e.g. connect with the saved session); a throw counts as a failed start. */
  onReady?: (accountId: string, proc: BridgeProcess, hello: BridgeHello) => Promise<void> | void;
  pingIntervalMs?: number;
  pingTimeoutMs?: number;
  maxMissedPings?: number;
  backoffInitialMs?: number;
  backoffMaxMs?: number;
  healthyResetMs?: number;
  resumeStaleMs?: number;
  stopAllBudgetMs?: number;
}

interface Entry {
  accountId: string;
  proc: BridgeProcess | null;
  desired: boolean;
  status: BridgeStatus;
  pingTimer: ReturnType<typeof setInterval> | null;
  restartTimer: ReturnType<typeof setTimeout> | null;
  healthyTimer: ReturnType<typeof setTimeout> | null;
  pingInFlight: boolean;
  missed: number;
  lastGoodPing: number;
  backoffMs: number;
  attempt: number;
  /** bumps on every launch so late callbacks from an old launch are ignored */
  launchSeq: number;
}

export interface BridgeSupervisor {
  on(event: 'status', listener: (e: BridgeStatusEvent) => void): this;
  on(event: 'event', listener: (accountId: string, evt: BridgeEvent) => void): this;
}

export class BridgeSupervisor extends EventEmitter {
  readonly bridge: string;
  private readonly o: Required<Omit<BridgeSupervisorOptions, 'onReady'>> & Pick<BridgeSupervisorOptions, 'onReady'>;
  private entries = new Map<string, Entry>();

  constructor(options: BridgeSupervisorOptions) {
    super();
    this.bridge = options.bridge;
    this.o = {
      pingIntervalMs: 30_000,
      pingTimeoutMs: 10_000,
      maxMissedPings: 3,
      backoffInitialMs: 5_000,
      backoffMaxMs: 5 * 60_000,
      healthyResetMs: 10 * 60_000,
      resumeStaleMs: 60_000,
      stopAllBudgetMs: 6_000,
      ...options,
    } as any;
    registerSupervisor(this);
  }

  /** Remove from the global registry (tests, or a channel that is torn down for good). */
  dispose(): void {
    unregisterSupervisor(this);
  }

  get(accountId: string): BridgeProcess | undefined {
    const e = this.entries.get(accountId);
    return e?.proc && e.status === 'ready' ? e.proc : undefined;
  }

  status(accountId: string): BridgeStatus {
    return this.entries.get(accountId)?.status ?? 'stopped';
  }

  accountIds(): string[] {
    return [...this.entries.keys()];
  }

  /** Request on the account's bridge; NOT_STARTED when it is not ready. */
  request<T = any>(accountId: string, method: string, params: Record<string, any> = {}, opts?: BridgeRequestOptions): Promise<T> {
    const proc = this.get(accountId);
    if (!proc) return Promise.reject(new BridgeError('NOT_STARTED', `Bridge for ${accountId} is not ready`, method));
    return proc.request<T>(method, params, opts);
  }

  /** Start (or keep) the bridge of an account. Resolves when the first launch attempt settles. */
  async start(accountId: string): Promise<void> {
    let e = this.entries.get(accountId);
    if (e?.desired && e.status !== 'failed' && e.status !== 'stopped') return;
    if (!e) {
      e = {
        accountId, proc: null, desired: true, status: 'stopped', pingTimer: null, restartTimer: null,
        healthyTimer: null, pingInFlight: false, missed: 0, lastGoodPing: 0,
        backoffMs: this.o.backoffInitialMs, attempt: 0, launchSeq: 0,
      };
      this.entries.set(accountId, e);
    }
    e.desired = true;
    e.backoffMs = this.o.backoffInitialMs;
    e.attempt = 0;
    await this.launch(e, 'start');
  }

  /** Stop the bridge of an account and forget it. */
  async stop(accountId: string, reason = 'stop'): Promise<void> {
    const e = this.entries.get(accountId);
    if (!e) return;
    e.desired = false;
    e.launchSeq++;
    this.clearTimers(e);
    const proc = e.proc;
    e.proc = null;
    if (proc) await proc.stop();
    this.entries.delete(accountId);
    this.setStatus(e, 'stopped', { reason });
  }

  /** Manual restart: stop now, start again right away, backoff reset. */
  async restart(accountId: string, reason = 'manual'): Promise<void> {
    const e = this.entries.get(accountId);
    if (!e) return this.start(accountId);
    e.desired = true;
    e.launchSeq++;
    this.clearTimers(e);
    this.setStatus(e, 'restarting', { reason, delayMs: 0 });
    const proc = e.proc;
    e.proc = null;
    if (proc) await proc.stop();
    e.backoffMs = this.o.backoffInitialMs;
    e.attempt = 0;
    await this.launch(e, reason);
  }

  /** After system sleep: restart only bridges with no good ping for resumeStaleMs. */
  onResume(): void {
    const now = Date.now();
    for (const e of this.entries.values()) {
      if (!e.desired || e.status !== 'ready') continue;
      if (now - e.lastGoodPing > this.o.resumeStaleMs) {
        Logger.log(`[BridgeSupervisor:${this.bridge}] ${e.accountId}: stale after resume, restarting`);
        void this.restart(e.accountId, 'resume');
      }
    }
  }

  /** Stop every bridge in parallel; anything still alive after the budget is killed. */
  async stopAll(): Promise<void> {
    const entries = [...this.entries.values()];
    const procs = entries.map((e) => e.proc).filter((p): p is BridgeProcess => !!p);
    const stops = entries.map((e) => this.stop(e.accountId, 'quit').catch(() => undefined));
    await Promise.race([
      Promise.all(stops),
      new Promise((r) => { const t = setTimeout(r, this.o.stopAllBudgetMs); t.unref?.(); }),
    ]);
    for (const p of procs) if (p.running) p.kill();
  }

  // ─── internals ─────────────────────────────────────────────────────────

  private async launch(e: Entry, reason: string): Promise<void> {
    const seq = ++e.launchSeq;
    this.clearTimers(e);
    this.setStatus(e, 'starting', { reason, attempt: e.attempt });

    let proc: BridgeProcess;
    try {
      proc = new BridgeProcess(this.o.processOptions(e.accountId));
    } catch (err: any) {
      this.setStatus(e, 'failed', { reason: 'config', error: String(err?.message || err) });
      return;
    }
    e.proc = proc;
    proc.on('event', (evt) => {
      if (e.proc !== proc) return;
      this.emit('event', e.accountId, evt);
    });
    proc.on('exit', (info) => {
      if (e.proc !== proc || !e.desired || info.expected) return;
      Logger.warn(`[BridgeSupervisor:${this.bridge}] ${e.accountId}: bridge exited unexpectedly (code ${info.code})`);
      e.proc = null;
      this.scheduleRestart(e, 'crash', info.crashLine);
    });

    try {
      const hello = await proc.start();
      if (seq !== e.launchSeq || !e.desired) { await proc.stop(); return; }
      if (this.o.onReady) await this.o.onReady(e.accountId, proc, hello);
      if (seq !== e.launchSeq || !e.desired) return;
    } catch (err: any) {
      if (seq !== e.launchSeq || !e.desired) return;
      if (e.proc === proc) e.proc = null;
      if (proc.running) await proc.stop();
      const msg = String(err?.message || err);
      if (err instanceof BridgeError && err.code === 'HANDSHAKE_FAILED') {
        Logger.warn(`[BridgeSupervisor:${this.bridge}] ${e.accountId}: handshake failed: ${msg}`);
        this.setStatus(e, 'failed', { reason: 'handshake', error: msg });
        return;
      }
      this.scheduleRestart(e, 'start-failed', msg);
      return;
    }

    e.missed = 0;
    e.lastGoodPing = Date.now();
    this.setStatus(e, 'ready', { reason });
    e.pingTimer = setInterval(() => this.ping(e, proc), this.o.pingIntervalMs);
    e.pingTimer.unref?.();
    e.healthyTimer = setTimeout(() => {
      e.healthyTimer = null;
      e.backoffMs = this.o.backoffInitialMs;
      e.attempt = 0;
    }, this.o.healthyResetMs);
    e.healthyTimer.unref?.();
  }

  private async ping(e: Entry, proc: BridgeProcess): Promise<void> {
    if (e.proc !== proc || e.status !== 'ready') return;
    if (e.pingInFlight) return;
    e.pingInFlight = true;
    try {
      await proc.request('ping', {}, { timeoutMs: Math.min(this.o.pingTimeoutMs, this.o.pingIntervalMs) });
      if (e.proc !== proc) return;
      e.missed = 0;
      e.lastGoodPing = Date.now();
    } catch (err: any) {
      if (e.proc !== proc || e.status !== 'ready') return;
      e.missed++;
      Logger.warn(`[BridgeSupervisor:${this.bridge}] ${e.accountId}: ping missed (${e.missed}/${this.o.maxMissedPings}): ${err?.code || err?.message}`);
      if (e.missed >= this.o.maxMissedPings) {
        e.proc = null;
        this.clearTimers(e);
        proc.kill();
        this.scheduleRestart(e, 'heartbeat');
      }
    } finally {
      e.pingInFlight = false;
    }
  }

  private scheduleRestart(e: Entry, reason: string, error?: string): void {
    if (!e.desired) return;
    this.clearTimers(e);
    const delayMs = e.backoffMs;
    e.attempt++;
    e.backoffMs = Math.min(e.backoffMs * 2, this.o.backoffMaxMs);
    this.setStatus(e, 'restarting', { reason, delayMs, attempt: e.attempt, error });
    const seq = ++e.launchSeq;
    e.restartTimer = setTimeout(() => {
      e.restartTimer = null;
      if (seq !== e.launchSeq || !e.desired) return;
      void this.launch(e, reason);
    }, delayMs);
    e.restartTimer.unref?.();
  }

  private clearTimers(e: Entry): void {
    if (e.pingTimer) clearInterval(e.pingTimer);
    if (e.restartTimer) clearTimeout(e.restartTimer);
    if (e.healthyTimer) clearTimeout(e.healthyTimer);
    e.pingTimer = e.restartTimer = e.healthyTimer = null;
    e.pingInFlight = false;
  }

  private setStatus(e: Entry, status: BridgeStatus, extra: Omit<BridgeStatusEvent, 'accountId' | 'status'> = {}): void {
    e.status = status;
    const evt: BridgeStatusEvent = { accountId: e.accountId, status, ...extra };
    Logger.log(`[BridgeSupervisor:${this.bridge}] ${e.accountId}: ${status}${extra.reason ? ` (${extra.reason})` : ''}${extra.delayMs ? ` in ${extra.delayMs} ms` : ''}`);
    try {
      this.emit('status', evt);
    } catch (err: any) {
      Logger.warn(`[BridgeSupervisor:${this.bridge}] status listener failed: ${err?.message || err}`);
    }
  }
}
