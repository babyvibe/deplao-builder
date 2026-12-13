/**
 * InstagramService (main process): lifecycle of the Instagram accounts on the shared protocol v3 bridge client.
 *
 * - one BridgeSupervisor ('instagram') for all accounts, one deplao-instagram-bridge process per account;
 * - session state in BridgeStateStore('instagram') (safeStorage), seq id in BridgeStateStore('instagram-seq');
 *   onReady = loadState {state, seqId, seqIdTs} -> setProxy -> connect;
 * - `state` events are saved on arrival; every other event goes through the account's EventPipeline (one at a time,
 *   in order) and the `seqId` event is saved only once every event before it went through ingest, so a crash or a
 *   quit never skips a message (the bridge replays from the saved seq id; ingest dedupes);
 * - status: connected / disconnected / auth_error (re-login, data kept) / checkpoint / suspended (verify in the
 *   Instagram app, auto reconnect stopped) / rate_limited (notice). Notices in-app only (event:connected,
 *   event:disconnected, event:listenerDead, ig:event accountStatus). A manual disconnect sticks until connect;
 * - quit: stop everything, no DB writes.
 *
 * Every dependency is injectable so the lifecycle is unit-tested with a fake bridge (src/__tests__/instagram/lifecycle).
 */
import Logger from '../../utils/Logger';
import { tr } from '../../shared/i18n';
import { describeIgError } from '../../shared/instagram/loginReasons';
import type {
  IgAccountStatus, IgAccountStatusInfo, IgAuthErrorEventData, IgCheckpointEventData, IgDisconnectedEventData,
  IgLoginAccount, IgSeqIdEventData, IgSessionState, IgStateEventData, IgStatusEventData,
} from '../../models/instagram';
import type { BridgeEvent } from '../bridges/BridgeProcess';
import { EventPipeline } from '../bridges/EventPipeline';
import { IG_BRIDGE, instagramEventPriority } from './bridge/instagramBridge';
import {
  findInstagramAccount, listInstagramAccounts, saveInstagramAccount, type InstagramAccountsDb, type SavedInstagramAccount,
} from './accounts/instagramAccounts';

// ─── Dependency shapes ───────────────────────────────────────────────────────

export interface IgBridgeHandle {
  request<T = any>(method: string, params?: Record<string, any>, opts?: { timeoutMs?: number }): Promise<T>;
}

/** The BridgeSupervisor surface used here. */
export interface IgSupervisorLike {
  start(accountId: string): Promise<void>;
  stop(accountId: string, reason?: string): Promise<void>;
  restart(accountId: string, reason?: string): Promise<void>;
  get(accountId: string): IgBridgeHandle | undefined;
  status(accountId: string): string;
  stopAll(): Promise<void>;
  on(event: 'event', listener: (accountId: string, evt: BridgeEvent) => void): unknown;
  on(event: 'status', listener: (e: { accountId: string; status: string; reason?: string; error?: string }) => void): unknown;
}

export interface IgSupervisorConfig {
  bridge: string;
  onReady: (accountId: string, proc: IgBridgeHandle) => Promise<void>;
}

export interface IgStoreLike<T> {
  load(accountId: string): T | null;
  save(accountId: string, value: T): void;
  remove(accountId: string): void;
}

export interface IgStoredState { state: IgSessionState; savedAt: number }
export interface IgStoredSeq { seqId: number; seqIdTs?: number }

export interface IgBroadcaster {
  connected(accountId: string): void;
  disconnected(accountId: string, reason: string): void;
  listenerDead(accountId: string, reason: string): void;
  accountProfile(accountId: string, profile: { full_name?: string; avatar_url?: string }): void;
}

export interface InstagramServiceDeps {
  db: () => InstagramAccountsDb;
  createSupervisor: (config: IgSupervisorConfig) => IgSupervisorLike;
  stateStore: IgStoreLike<IgStoredState>;
  seqStore: IgStoreLike<IgStoredSeq>;
  ingest: (accountId: string, evt: BridgeEvent) => Promise<void>;
  emitIg: (type: string, accountId: string, data: unknown) => void;
  broadcaster: IgBroadcaster;
  /** Delay between account starts in reconnectAll (default 3 s). */
  staggerMs?: number;
  now?: () => number;
}

// ─── Status helpers ──────────────────────────────────────────────────────────

/** Statuses that stop auto reconnect until the user acts. */
const BLOCKING: ReadonlySet<IgAccountStatus> = new Set(['auth_error', 'checkpoint', 'suspended']);

function statusMessage(status: IgAccountStatus, reason?: string): string {
  switch (status) {
    case 'auth_error': return tr('Phiên Instagram đã hết hạn, cần đăng nhập lại. Dữ liệu vẫn được giữ.');
    case 'checkpoint': return tr('Instagram cần xác minh tài khoản. Mở ứng dụng Instagram để xác minh rồi bấm Kết nối lại.');
    case 'suspended': return tr('Tài khoản Instagram đang bị đình chỉ. Mở ứng dụng Instagram để xem chi tiết.');
    case 'rate_limited': return tr('Instagram tạm giới hạn thao tác. Hãy chậm lại và thử sau ít phút.');
    case 'disconnected': return reason === 'manual' ? tr('Đã ngắt kết nối.') : tr('Mất kết nối Instagram, đang thử lại.');
    default: return '';
  }
}

function errCode(err: any): string {
  return typeof err?.code === 'string' ? err.code : '';
}

// ─── Service ─────────────────────────────────────────────────────────────────

export class InstagramService {
  private readonly deps: InstagramServiceDeps;
  private supervisorInstance: IgSupervisorLike | null = null;
  private readonly pipelines = new Map<string, EventPipeline>();
  private readonly statuses = new Map<string, IgAccountStatusInfo>();
  private readonly online = new Set<string>();
  private readonly manualOff = new Set<string>();
  private readonly mailboxReload = new Set<string>();
  /** Fallback when safeStorage is unavailable: the session works until the app closes. */
  private readonly memoryState = new Map<string, IgStoredState>();
  private readonly startTimers = new Set<ReturnType<typeof setTimeout>>();
  private quitting = false;

  constructor(deps: InstagramServiceDeps) {
    this.deps = deps;
  }

  private get now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private get supervisor(): IgSupervisorLike {
    if (!this.supervisorInstance) {
      const sup = this.deps.createSupervisor({ bridge: IG_BRIDGE, onReady: (id, proc) => this.onReady(id, proc) });
      sup.on('event', (accountId, evt) => this.onBridgeEvent(accountId, evt));
      sup.on('status', (e) => this.onSupervisorStatus(e));
      this.supervisorInstance = sup;
    }
    return this.supervisorInstance;
  }

  // ─── Public: status ──────────────────────────────────────────────────────

  getStatus(accountId: string): IgAccountStatusInfo {
    return this.statuses.get(accountId) ?? { accountId, status: 'stopped', updatedAt: 0 };
  }

  listStatuses(): IgAccountStatusInfo[] {
    return listInstagramAccounts(this.deps.db()).map((a: any) => this.getStatus(a.zalo_id));
  }

  isOnline(accountId: string): boolean {
    return this.online.has(accountId);
  }

  /** The bridge of the account is running or (re)starting. */
  isConnected(accountId: string): boolean {
    if (!this.supervisorInstance) return false;
    const s = this.supervisorInstance.status(accountId);
    return s === 'ready' || s === 'starting' || s === 'restarting';
  }

  /** Mailbox reload requested by `resnapshotRequired` (ingest consumes it once). */
  consumeMailboxReload(accountId: string): boolean {
    return this.mailboxReload.delete(accountId);
  }

  needsMailboxReload(accountId: string): boolean {
    return this.mailboxReload.has(accountId);
  }

  /**
   * Request on the account's bridge for the chat layer (send, threads...). CHECKPOINT / TEMP_BANNED / AUTH_EXPIRED /
   * RATE_LIMITED update the account status, then the error is rethrown.
   */
  async request<T = any>(accountId: string, method: string, params: Record<string, any> = {}, opts?: { timeoutMs?: number }): Promise<T> {
    const proc = this.supervisorInstance?.get(accountId);
    if (!proc) {
      const err: any = new Error(tr('Tài khoản Instagram chưa kết nối.'));
      err.code = 'NOT_STARTED';
      throw err;
    }
    try {
      return await proc.request<T>(method, params, opts);
    } catch (err: any) {
      this.noteRequestError(accountId, err);
      throw err;
    }
  }

  /** Map a request error onto the account status (used by request and by callers with their own bridge calls). */
  noteRequestError(accountId: string, err: any): void {
    const code = errCode(err);
    if (code === 'RATE_LIMITED') {
      this.setStatus(accountId, 'rate_limited', { reason: 'rate_limited', keepOnline: true });
    } else if (code === 'CHECKPOINT') {
      this.block(accountId, 'checkpoint', { reason: 'checkpoint' });
    } else if (code === 'TEMP_BANNED') {
      this.block(accountId, 'suspended', { reason: 'account_suspended' });
    } else if (code === 'AUTH_EXPIRED') {
      this.block(accountId, 'auth_error', { reason: 'token_invalidated' });
    }
  }

  // ─── Public: lifecycle ───────────────────────────────────────────────────

  /** Start (or restart) the bridge of an account with its saved session. false = no saved session. */
  async connect(accountId: string): Promise<boolean> {
    if (this.quitting) return false;
    this.manualOff.delete(accountId);
    if (!this.loadState(accountId)) {
      this.setStatus(accountId, 'auth_error', { reason: 'missing_state' });
      return false;
    }
    this.ensurePipeline(accountId);
    this.setStatus(accountId, 'connecting', { reason: 'start' });
    await this.supervisor.start(accountId);
    return true;
  }

  /** App start: every saved Instagram account, staggered so the bridges do not all spawn at once. */
  async reconnectAll(): Promise<void> {
    const accounts = listInstagramAccounts(this.deps.db());
    const stagger = this.deps.staggerMs ?? 3_000;
    let slot = 0;
    for (const acc of accounts) {
      const accountId = String(acc.zalo_id);
      if (this.manualOff.has(accountId)) continue;
      if (!this.loadState(accountId)) {
        Logger.warn(`[Instagram] ${accountId}: no saved session, needs re-login`);
        this.setStatus(accountId, 'auth_error', { reason: 'missing_state' });
        continue;
      }
      const delay = slot++ * stagger;
      const run = () => {
        if (this.quitting || this.manualOff.has(accountId)) return;
        this.connect(accountId).catch((err: any) => Logger.warn(`[Instagram] ${accountId}: start failed: ${err?.message || err}`));
      };
      if (delay === 0) run();
      else {
        const timer = setTimeout(() => { this.startTimers.delete(timer); run(); }, delay);
        (timer as any).unref?.();
        this.startTimers.add(timer);
      }
    }
  }

  /**
   * After sleep / unlock: stale bridges are restarted by the shared bridges runtime (they load the saved seq id);
   * the healthy ones drop their client and reconnect from the saved state so missed deltas are caught up.
   */
  onResume(): void {
    if (this.quitting || !this.supervisorInstance) return;
    for (const acc of listInstagramAccounts(this.deps.db())) {
      const accountId = String(acc.zalo_id);
      if (this.manualOff.has(accountId) || BLOCKING.has(this.getStatus(accountId).status)) continue;
      const proc = this.supervisorInstance.get(accountId);
      if (!proc) continue;
      proc.request('reconnect', { full: true }).catch((err: any) => {
        Logger.warn(`[Instagram] ${accountId}: reconnect after resume failed: ${err?.code || err?.message}`);
      });
    }
  }

  /** App quit: stop every bridge, no DB writes (the `state` saved on shutdown is a file, not the DB). */
  async onQuit(): Promise<void> {
    this.quitting = true;
    for (const t of this.startTimers) clearTimeout(t);
    this.startTimers.clear();
    for (const p of this.pipelines.values()) p.close();
    this.pipelines.clear();
    if (this.supervisorInstance) await this.supervisorInstance.stopAll();
  }

  /** Manual disconnect: sticks until connect (no auto reconnect, not at resume, not at reconnectAll). */
  async disconnect(accountId: string): Promise<void> {
    this.manualOff.add(accountId);
    if (this.supervisorInstance) await this.supervisorInstance.stop(accountId, 'manual');
    this.online.delete(accountId);
    this.setStatus(accountId, 'stopped', { reason: 'manual', manual: true });
    this.deps.broadcaster.disconnected(accountId, 'manual');
  }

  /** Remove the account: logout when connected, stop, forget the stored session. Messages are handled by the caller. */
  async remove(accountId: string): Promise<void> {
    const proc = this.supervisorInstance?.get(accountId);
    if (proc) {
      try { await proc.request('logout', {}, { timeoutMs: 15_000 }); } catch (err: any) {
        Logger.warn(`[Instagram] ${accountId}: logout failed: ${err?.code || err?.message}`);
      }
    }
    if (this.supervisorInstance) await this.supervisorInstance.stop(accountId, 'remove');
    this.pipelines.get(accountId)?.close();
    this.pipelines.delete(accountId);
    this.deps.stateStore.remove(accountId);
    this.deps.seqStore.remove(accountId);
    this.memoryState.delete(accountId);
    this.statuses.delete(accountId);
    this.online.delete(accountId);
    this.manualOff.delete(accountId);
    this.mailboxReload.delete(accountId);
  }

  /** New proxy for the account: the running bridge reconnects through it with the saved session (no re-login). */
  async applyProxy(accountId: string, proxyId: number | null): Promise<void> {
    const proxyUrl = this.proxyUrlFromId(proxyId);
    const proc = this.supervisorInstance?.get(accountId);
    if (proc) {
      await proc.request('setProxy', { proxyUrl });
      return;
    }
    if (this.manualOff.has(accountId) || this.quitting) return;
    // Not running (failed, blocked): start again, onReady applies the account proxy.
    await this.connect(accountId);
  }

  /**
   * Login finished: save the account (upsert by ig_<igid>, data kept on re-login), the session, then start the bridge.
   * The seq id of an older session is dropped: the new state carries its own.
   */
  async adoptLogin(info: { account: IgLoginAccount; state: IgSessionState; proxyId?: number | null }): Promise<SavedInstagramAccount> {
    const saved = saveInstagramAccount(this.deps.db(), info.account, { proxyId: info.proxyId, now: this.now });
    const accountId = saved.accountId;
    this.saveState(accountId, info.state);
    this.deps.seqStore.remove(accountId);
    this.manualOff.delete(accountId);
    this.statuses.delete(accountId);
    this.deps.broadcaster.accountProfile(accountId, { full_name: saved.name, avatar_url: saved.avatarUrl });
    this.ensurePipeline(accountId);
    this.setStatus(accountId, 'connecting', { reason: 'login' });
    const sup = this.supervisor;
    if (sup.status(accountId) !== 'stopped') await sup.restart(accountId, 'login');
    else await sup.start(accountId);
    return saved;
  }

  // ─── Bridge callbacks ────────────────────────────────────────────────────

  private async onReady(accountId: string, proc: IgBridgeHandle): Promise<void> {
    const stored = this.loadState(accountId);
    if (!stored) {
      this.block(accountId, 'auth_error', { reason: 'missing_state' });
      throw new Error('No saved Instagram session');
    }
    const seq = this.deps.seqStore.load(accountId);
    try {
      await proc.request('loadState', {
        state: stored.state,
        ...(seq && Number.isFinite(seq.seqId) ? { seqId: seq.seqId, ...(seq.seqIdTs ? { seqIdTs: seq.seqIdTs } : {}) } : {}),
      });
      await proc.request('setProxy', { proxyUrl: this.accountProxyUrl(accountId) });
      await proc.request('connect', {});
    } catch (err: any) {
      const code = errCode(err);
      if (code === 'BAD_REQUEST' || code === 'NOT_LOGGED_IN' || code === 'AUTH_EXPIRED') {
        this.block(accountId, 'auth_error', { reason: code === 'BAD_REQUEST' ? 'invalid_state' : 'token_invalidated' });
      } else if (code === 'CHECKPOINT') {
        this.block(accountId, 'checkpoint', { reason: 'checkpoint' });
      } else if (code === 'TEMP_BANNED') {
        this.block(accountId, 'suspended', { reason: 'account_suspended' });
      }
      throw err;
    }
  }

  private onBridgeEvent(accountId: string, evt: BridgeEvent): void {
    if (!evt || typeof evt.type !== 'string') return;
    // The session blob is saved right away (also while quitting: it is a file, and the seq id stays separate).
    if (evt.type === 'state') {
      const data = evt.data as IgStateEventData;
      if (data?.state && typeof data.state === 'object') this.saveState(accountId, data.state);
      return;
    }
    if (this.quitting) return;
    this.ensurePipeline(accountId).push(evt);
  }

  /** Runs inside the account pipeline, one event at a time. */
  private async dispatch(accountId: string, evt: BridgeEvent): Promise<void> {
    if (this.quitting) return;
    const data: any = evt.data ?? {};
    switch (evt.type) {
      case 'seqId': {
        const d = data as IgSeqIdEventData;
        const seqId = Number(d.seqId);
        if (!Number.isFinite(seqId)) return;
        this.deps.seqStore.save(accountId, { seqId, ...(d.timestamp ? { seqIdTs: Number(d.timestamp) } : {}) });
        return;
      }
      case 'connected':
        this.online.add(accountId);
        this.setStatus(accountId, 'connected', { reason: data.catchingUp ? 'catching_up' : 'connected' });
        return;
      case 'disconnected': {
        const d = data as IgDisconnectedEventData;
        const wasOnline = this.online.delete(accountId);
        this.setStatus(accountId, 'disconnected', { reason: d.willRetry === false ? 'stopped' : 'network' });
        if (wasOnline) this.deps.broadcaster.disconnected(accountId, d.error ? 'network' : 'disconnected');
        if (d.willRetry === false) {
          this.deps.db().setListenerActive(accountId, false);
          this.deps.broadcaster.listenerDead(accountId, 'connect_failed');
        }
        return;
      }
      case 'authError': {
        const d = data as IgAuthErrorEventData;
        this.block(accountId, 'auth_error', { reason: d.reason || 'token_invalidated' });
        return;
      }
      case 'checkpoint': {
        const d = data as IgCheckpointEventData;
        const suspended = d.code === 'TEMP_BANNED' || d.reason === 'account_suspended';
        this.block(accountId, suspended ? 'suspended' : 'checkpoint', { reason: d.reason, url: d.url });
        return;
      }
      case 'status': {
        const s = (data as IgStatusEventData).status;
        if (s === 'auth_error') this.block(accountId, 'auth_error', { reason: 'token_invalidated' });
        else if (s === 'checkpoint') this.block(accountId, 'checkpoint', { reason: 'checkpoint' });
        else if (s === 'connecting' || s === 'reconnecting') {
          if (!this.online.has(accountId)) this.setStatus(accountId, 'connecting', { reason: s });
        }
        return;
      }
      case 'loggedOut':
        this.online.delete(accountId);
        this.setStatus(accountId, 'stopped', { reason: 'logout' });
        return;
      case 'reconnectionState':
        return;
      case 'resnapshotRequired':
        this.mailboxReload.add(accountId);
        await this.deps.ingest(accountId, evt);
        return;
      default:
        await this.deps.ingest(accountId, evt);
    }
  }

  private onSupervisorStatus(e: { accountId: string; status: string; reason?: string; error?: string }): void {
    if (this.quitting) return;
    if (e.status === 'restarting' || e.status === 'failed') {
      const wasOnline = this.online.delete(e.accountId);
      const current = this.getStatus(e.accountId).status;
      if (BLOCKING.has(current) || this.manualOff.has(e.accountId)) return;
      this.setStatus(e.accountId, 'disconnected', { reason: e.reason || e.status });
      if (wasOnline) this.deps.broadcaster.disconnected(e.accountId, e.reason || 'crash');
      if (e.status === 'failed') {
        this.deps.db().setListenerActive(e.accountId, false);
        this.deps.broadcaster.listenerDead(e.accountId, 'connect_failed');
      }
    }
  }

  // ─── internals ───────────────────────────────────────────────────────────

  private ensurePipeline(accountId: string): EventPipeline {
    let p = this.pipelines.get(accountId);
    if (!p) {
      p = new EventPipeline({
        name: `instagram:${accountId}`,
        handler: (evt) => this.dispatch(accountId, evt),
        priorities: instagramEventPriority,
      });
      this.pipelines.set(accountId, p);
    }
    return p;
  }

  /** Resolves when the account's queued events have been handled (tests, shutdown checks). */
  drain(accountId: string): Promise<void> {
    return this.pipelines.get(accountId)?.drain() ?? Promise.resolve();
  }

  private loadState(accountId: string): IgStoredState | null {
    const stored = this.deps.stateStore.load(accountId);
    if (stored?.state && typeof stored.state === 'object') return stored;
    return this.memoryState.get(accountId) ?? null;
  }

  private saveState(accountId: string, state: IgSessionState): void {
    const value: IgStoredState = { state, savedAt: this.now };
    try {
      this.deps.stateStore.save(accountId, value);
      this.memoryState.delete(accountId);
    } catch (err: any) {
      // safeStorage unavailable: keep the session for this run only (the store already logged why).
      Logger.warn(`[Instagram] ${accountId}: session not persisted: ${err?.message || err}`);
      this.memoryState.set(accountId, value);
    }
  }

  /** Blocking status: stop the bridge (no auto reconnect), keep the data and the session for a later reconnect. */
  private block(accountId: string, status: IgAccountStatus, extra: { reason?: string; url?: string }): void {
    if (this.quitting) return;
    const wasOnline = this.online.delete(accountId);
    this.setStatus(accountId, status, extra);
    this.deps.db().setListenerActive(accountId, false);
    if (wasOnline) this.deps.broadcaster.disconnected(accountId, status);
    this.deps.broadcaster.listenerDead(accountId, status === 'auth_error' ? 'session_invalid' : status);
    if (this.supervisorInstance) {
      // stop() bumps the launch sequence synchronously, so a pending restart of the failed launch is cancelled too.
      this.supervisorInstance.stop(accountId, status).catch(() => undefined);
    }
  }

  private setStatus(
    accountId: string,
    status: IgAccountStatus,
    extra: { reason?: string; url?: string; manual?: boolean; keepOnline?: boolean } = {},
  ): void {
    if (this.quitting) return;
    const prev = this.statuses.get(accountId);
    const info: IgAccountStatusInfo = {
      accountId,
      status,
      ...(extra.reason ? { reason: extra.reason } : {}),
      message: statusMessage(status, extra.reason) || undefined,
      ...(extra.url ? { url: extra.url } : {}),
      ...(extra.manual ? { manual: true } : {}),
      updatedAt: this.now,
    };
    this.statuses.set(accountId, info);
    if (status === 'connected' && prev?.status !== 'connected') {
      this.deps.db().setListenerActive(accountId, true);
      this.deps.broadcaster.connected(accountId);
    }
    this.deps.emitIg('accountStatus', accountId, { ...info, online: this.online.has(accountId) });
  }

  private proxyUrlFromId(proxyId: number | null | undefined): string {
    if (!proxyId) return '';
    const proxy = this.deps.db().getProxyById(proxyId);
    return proxy ? buildIgProxyUrl(proxy) : '';
  }

  private accountProxyUrl(accountId: string): string {
    const proxy = this.deps.db().getAccountProxy(accountId);
    return proxy ? buildIgProxyUrl(proxy) : '';
  }
}

/** protocol://user:pass@host:port, the format the bridge setProxy expects (same as ProxyHelper.buildProxyUrl). */
export function buildIgProxyUrl(proxy: { type?: string; host?: string; port?: number | string; username?: string; password?: string }): string {
  if (!proxy?.host || !proxy.port) return '';
  const auth = proxy.username
    ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password || '')}@`
    : '';
  return `${proxy.type || 'http'}://${auth}${proxy.host}:${proxy.port}`;
}

/** Text of a bridge error for the UI (Vietnamese). */
export function describeInstagramError(err: any, fallback: string): string {
  return describeIgError(err, fallback);
}

// ─── Default instance (real Electron dependencies, loaded lazily) ─────────────

let instance: InstagramService | null = null;

export function getInstagramService(): InstagramService {
  if (instance) return instance;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { BridgeSupervisor } = require('../bridges/BridgeSupervisor') as typeof import('../bridges/BridgeSupervisor');
  const { BridgeStateStore } = require('../bridges/BridgeStateStore') as typeof import('../bridges/BridgeStateStore');
  const { instagramProcessOptions } = require('./bridge/instagramBridge') as typeof import('./bridge/instagramBridge');
  const { handleInstagramEvent } = require('./ingest') as typeof import('./ingest');
  const { emitIgEvent } = require('./igEvents') as typeof import('./igEvents');
  const EventBroadcaster = (require('../event/EventBroadcaster') as typeof import('../event/EventBroadcaster')).default;
  const DatabaseService = (require('../database/DatabaseService') as typeof import('../database/DatabaseService')).default;
  /* eslint-enable @typescript-eslint/no-var-requires */
  instance = new InstagramService({
    db: () => DatabaseService.getInstance() as unknown as InstagramAccountsDb,
    createSupervisor: (config) => new BridgeSupervisor({
      bridge: config.bridge,
      processOptions: (accountId) => instagramProcessOptions(accountId),
      onReady: (accountId, proc) => config.onReady(accountId, proc),
    }) as unknown as IgSupervisorLike,
    stateStore: new BridgeStateStore<IgStoredState>('instagram'),
    seqStore: new BridgeStateStore<IgStoredSeq>('instagram-seq'),
    ingest: handleInstagramEvent,
    emitIg: emitIgEvent,
    broadcaster: {
      connected: (id) => EventBroadcaster.broadcastConnected(id, { channel: 'instagram' }),
      disconnected: (id, reason) => EventBroadcaster.broadcastDisconnected(id, reason),
      listenerDead: (id, reason) => EventBroadcaster.broadcastListenerDead(id, reason),
      accountProfile: (id, profile) => EventBroadcaster.broadcastAccountProfile(id, profile),
    },
  });
  return instance;
}

/** The service only if it was already created (runtime hooks must not spawn anything when no account exists). */
export function peekInstagramService(): InstagramService | null {
  return instance;
}

/** Tests only. */
export function __setInstagramServiceForTests(service: InstagramService | null): void {
  instance = service;
}

export { findInstagramAccount };
