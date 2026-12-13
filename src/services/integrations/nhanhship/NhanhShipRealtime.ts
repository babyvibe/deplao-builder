/**
 * NhanhShipRealtime: WebSocket to the Deplao Ship Nhanh live hub (`/live?since=`), with a polling fallback.
 *
 *  - Sends `ping` every 30 s; 75 s without any message → close and reconnect.
 *  - Reconnects after 1, 2, 5, 10, 30, 60 s (+ up to 20% jitter); `resumeNow()` (OS resume / unlock) reconnects at once.
 *  - Upgrade refused with 401 or a close with code 4001 ("device revoked") → revoked, stop reconnecting.
 *    Upgrade refused with 403 → locked, stop.
 *  - 3 failed WebSocket attempts in a row → polling `GET /changes` every 60 s, still retrying the WebSocket every 5 min.
 *  - `lastSeq = 0` → `GET /changes?since=0&limit=1` first (drop the items) so a fresh machine does not replay old events.
 */
import WebSocket from 'ws';
import Logger from '../../../utils/Logger';
import type { ShipChangesResult, ShipWireMessage } from '../../../shared/integrations/nhanhship/types';
import { NHANH_SHIP_LIVE_URL } from '../../../shared/integrations/nhanhship/constants';
import type NhanhShipApi from './NhanhShipApi';

export type RealtimeMode = 'live' | 'polling' | 'offline';

export interface NhanhShipRealtimeOptions {
  api: NhanhShipApi;
  getShipKey: () => string;
  getLastSeq: () => number;
  /** A change / ready / resync message arrived on the wire. */
  onWireMessage: (message: ShipWireMessage) => void;
  /** Result of `/changes` at start (reason 'start') or while polling ('poll'). */
  onChanges: (result: ShipChangesResult, reason: 'start' | 'poll') => void;
  onMode: (mode: RealtimeMode) => void;
  onRevoked: () => void;
  onLocked: () => void;
  url?: string;
  now?: () => number;
  WebSocketImpl?: typeof WebSocket;
  random?: () => number;
  backoffMs?: readonly number[];
  pingEveryMs?: number;
  silenceMs?: number;
  pollEveryMs?: number;
  wsRetryInPollingMs?: number;
}

const DEFAULT_BACKOFF = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000];

export class NhanhShipRealtime {
  private readonly opts: NhanhShipRealtimeOptions;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly WebSocketImpl: typeof WebSocket;
  private readonly backoff: readonly number[];
  private readonly pingEveryMs: number;
  private readonly silenceMs: number;
  private readonly pollEveryMs: number;
  private readonly wsRetryInPollingMs: number;

  private socket: any = null;
  private started = false;
  private stopped = false;
  private mode: RealtimeMode = 'offline';
  private failures = 0;
  private lastReceivedAt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pollRetryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: NhanhShipRealtimeOptions) {
    this.opts = opts;
    this.now = opts.now || Date.now;
    this.random = opts.random || Math.random;
    this.WebSocketImpl = opts.WebSocketImpl || WebSocket;
    this.backoff = opts.backoffMs || DEFAULT_BACKOFF;
    this.pingEveryMs = opts.pingEveryMs ?? 30_000;
    this.silenceMs = opts.silenceMs ?? 75_000;
    this.pollEveryMs = opts.pollEveryMs ?? 60_000;
    this.wsRetryInPollingMs = opts.wsRetryInPollingMs ?? 5 * 60_000;
  }

  getMode(): RealtimeMode {
    return this.mode;
  }

  async start(): Promise<void> {
    if (this.started || this.stopped) return;
    this.started = true;
    if (this.opts.getLastSeq() <= 0) {
      try {
        const result = await this.opts.api.getChanges(0, 1);
        if (this.stopped) return;
        this.opts.onChanges(result, 'start');
      } catch (err: any) {
        if (this.stopped) return;
        this.failures += 1;
        Logger.warn(`[NhanhShip] Không lấy được mốc seq đầu: ${err?.code || err?.message || err}`);
        this.scheduleReconnect();
        return;
      }
    }
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    this.closeSocket();
    this.setMode('offline');
  }

  /** OS resume / unlock: try the WebSocket again right away. */
  resumeNow(): void {
    if (this.stopped) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearPollingTimers();
    this.failures = 0;
    if (!this.socket) this.connect();
  }

  private setMode(mode: RealtimeMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.opts.onMode(mode);
  }

  private url(): string {
    const base = this.opts.url || NHANH_SHIP_LIVE_URL;
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}since=${this.opts.getLastSeq()}`;
  }

  private connect(): void {
    if (this.stopped || this.socket) return;
    const headers: Record<string, string> = {};
    const shipKey = this.opts.getShipKey();
    if (shipKey) headers['x-ship-key'] = shipKey;
    let socket: any;
    try {
      socket = new this.WebSocketImpl(this.url(), {
        headers: { ...headers, 'x-api-key': this.apiKey() },
        handshakeTimeout: 20_000,
      } as any);
    } catch (err: any) {
      this.failures += 1;
      Logger.warn(`[NhanhShip] Không mở được WebSocket: ${err?.message || err}`);
      this.afterFailure();
      return;
    }
    this.socket = socket;

    socket.on('open', () => {
      if (this.socket !== socket) return;
      this.failures = 0;
      this.lastReceivedAt = this.now();
      this.setMode('live');
      this.startPing();
    });

    socket.on('message', (data: any) => {
      if (this.socket !== socket) return;
      this.lastReceivedAt = this.now();
      let message: ShipWireMessage;
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      if (!message || typeof message !== 'object') return;
      if (message.type === 'pong') return;
      if (message.type === 'ready' || message.type === 'resync' || message.type === 'change'
        || (!message.type && typeof message.seq === 'number')) {
        this.opts.onWireMessage(message);
      }
    });

    socket.on('unexpected-response', (_req: any, res: any) => {
      const status = Number(res?.statusCode);
      if (status === 401) this.revoked();
      else if (status === 403) this.locked();
      else this.afterFailure();
    });

    socket.on('error', () => { /* the close handler decides what to do */ });

    socket.on('close', (code: number) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.stopPing();
      if (this.stopped) return;
      if (Number(code) === 4001) {
        this.revoked();
        return;
      }
      this.afterFailure();
    });
  }

  private apiKey(): string {
    try {
      return this.opts.api.getApiKey();
    } catch {
      return '';
    }
  }

  private revoked(): void {
    this.stopped = true;
    this.clearTimers();
    this.closeSocket();
    this.setMode('offline');
    this.opts.onRevoked();
  }

  private locked(): void {
    this.stopped = true;
    this.clearTimers();
    this.closeSocket();
    this.setMode('offline');
    this.opts.onLocked();
  }

  private afterFailure(): void {
    if (this.stopped) return;
    this.failures += 1;
    if (this.failures >= 3) {
      this.enterPolling();
      return;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const index = Math.min(Math.max(this.failures - 1, 0), this.backoff.length - 1);
    const base = this.backoff[index];
    const delay = Math.round(base * (1 + this.random() * 0.2));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    (this.reconnectTimer as any).unref?.();
  }

  private enterPolling(): void {
    if (this.stopped) return;
    this.closeSocket();
    this.setMode('polling');
    if (!this.pollTimer) {
      this.pollTimer = setInterval(() => { void this.pollOnce(); }, this.pollEveryMs);
      (this.pollTimer as any).unref?.();
    }
    if (!this.pollRetryTimer) {
      this.pollRetryTimer = setTimeout(() => {
        this.pollRetryTimer = null;
        if (!this.stopped && !this.socket) this.connect();
      }, this.wsRetryInPollingMs);
      (this.pollRetryTimer as any).unref?.();
    }
    void this.pollOnce();
  }

  private async pollOnce(): Promise<void> {
    if (this.stopped) return;
    for (let page = 0; page < 10; page++) {
      let result: ShipChangesResult;
      try {
        result = await this.opts.api.getChanges(this.opts.getLastSeq(), 200);
      } catch (err: any) {
        Logger.warn(`[NhanhShip] /changes lỗi: ${err?.code || err?.message || err}`);
        return;
      }
      if (this.stopped) return;
      this.opts.onChanges(result, 'poll');
      if (result.resync) return;
      if (!result.hasMore) return;
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (!this.socket) return;
      if (this.now() - this.lastReceivedAt > this.silenceMs) {
        // Silent server: drop the socket; the close handler reconnects (or falls back to polling).
        try { this.socket.terminate?.(); } catch { /* already gone */ }
        return;
      }
      try { this.socket.send('ping'); } catch { /* close handler will run */ }
    }, this.pingEveryMs);
    (this.pingTimer as any).unref?.();
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearPollingTimers(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.pollRetryTimer) {
      clearTimeout(this.pollRetryTimer);
      this.pollRetryTimer = null;
    }
  }

  private clearTimers(): void {
    this.stopPing();
    this.clearPollingTimers();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeSocket(): void {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    try { socket.close(); } catch { /* ignore */ }
  }
}

export default NhanhShipRealtime;
