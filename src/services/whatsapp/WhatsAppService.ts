/**
 * WhatsAppService: lifecycle of the WhatsApp accounts in the main process (one Go bridge per account).
 *
 * - One BridgeSupervisor (bridge 'whatsapp') keeps a bridge per account alive; onReady sends setProxy (account proxy),
 *   open {dataDir, storeKey} and connect.
 * - Every bridge event: session events update the account status here first, then the event goes through the account's
 *   EventPipeline to handleWhatsAppEvent (ingest).
 * - Login: a temporary bridge on whatsapp/_pending/<loginId>; on pairSuccess the store moves to whatsapp/<accountId>/,
 *   the account is saved (accounts.zalo_id = 'wa_' + phone digits) and the normal supervisor starts.
 * - Status is reported like personal Telegram: event:connected / event:disconnected { zaloId, ... } plus the channel's own
 *   'wa:event' (type 'status' / 'notice' / login events). Notices are in-app only.
 * - Quit: stop every bridge, never write the DB (it is closed first).
 *
 * Everything outside the bridge (DB, events, paths) comes in through WhatsAppServiceDeps so tests run without Electron.
 */
import crypto from 'crypto';
import fs from 'fs';
import {
  BridgeProcess, BridgeStateStore, BridgeSupervisor, EventPipeline,
  type BridgeEvent, type BridgeProcessOptions, type BridgeStatusEvent, type EventPriority, type SafeStorageLike,
} from '../bridges';
import Logger from '../../utils/Logger';
import { tr } from '../../shared/i18n';
import { waAccountIdFromJid, waInternationalPhone } from '../../shared/whatsapp/jid';
import type { WaAccount, WaAccountStatus, WaBridgeStatus, WaLoginSuccess } from '../../models/whatsapp';
import {
  PendingKeyStore, WA_BRIDGE_NAME, cleanStalePendingDirs, moveDirWithRetry, removeDirWithRetry,
} from './bridge/waBridgeFiles';
import {
  WA_BLOCKING_STATES, emptyWaStatus, mapWaSessionEvent, waDisconnectReason, waPairErrorMessage, type WaNotice,
} from './accounts/waSessionStatus';
import {
  normalizeLoginPhone, type WaLoginPasskeyOptions, type WaLoginPhoneOptions, type WaLoginStartOptions,
} from './login/waLoginTypes';

export interface WaStoredAccount {
  zalo_id: string;
  channel?: string | null;
  proxy_id?: number | null;
}

export interface WaSaveAccountInput {
  zalo_id: string;
  full_name: string;
  avatar_url: string;
  phone: string;
  is_business?: number;
  imei: string;
  user_agent: string;
  cookies: string;
  is_active: number;
  created_at: string;
  channel: 'whatsapp';
}

export interface WhatsAppServiceDeps {
  userDataDir: () => string;
  /** Defaults to electron.safeStorage (inside BridgeStateStore). */
  safeStorage?: SafeStorageLike;
  /** Binary + args of the bridge; throws a user-facing error when it is missing. */
  bridgeProcess: () => Omit<BridgeProcessOptions, 'name'>;
  /** Active accounts (accounts table). */
  getAccounts: () => WaStoredAccount[];
  saveAccount: (account: WaSaveAccountInput) => void;
  /** Proxy URL of a proxy id ('' when unknown). */
  proxyUrl: (proxyId: number | null | undefined) => string;
  emitWa: (type: string, accountId: string, data: unknown) => void;
  /** Shared main -> renderer events (event:connected / event:disconnected). */
  emitApp: (channel: string, payload: unknown) => void;
  handleEvent: (accountId: string, evt: BridgeEvent) => Promise<void> | void;
  /** Supervisor timings (tests shorten them). */
  supervisor?: { pingIntervalMs?: number; backoffInitialMs?: number; backoffMaxMs?: number; stopAllBudgetMs?: number };
  /** Delay between account starts in reconnectAll. */
  staggerMs?: number;
  /** After pairSuccess: wait at most this long for 'connected' before moving the store. */
  pairSettleMs?: number;
  /** Delay before connecting again after a connect failure the library does not retry. */
  retryDelayMs?: number;
}

interface PendingLogin {
  loginId: string;
  dir: string;
  proc: BridgeProcess;
  expectedAccountId?: string;
  account?: WaAccount;
  settleTimer?: ReturnType<typeof setTimeout>;
  finishing: boolean;
  done: boolean;
}

const OPEN_TIMEOUT_MS = 65_000;
const CONNECT_TIMEOUT_MS = 75_000;
const LOGOUT_TIMEOUT_MS = 50_000;
const LOGIN_QR_TIMEOUT_MS = 35_000;
const LOGIN_PHONE_TIMEOUT_MS = 65_000;
const PENDING_MAX_AGE_MS = 60 * 60_000;

/** Pipeline priorities: chatter that can be dropped under pressure is low; session events are never dropped. */
function eventPriority(type: string): EventPriority | undefined {
  switch (type) {
    case 'typing': case 'presence': case 'keepAlive': case 'historyProgress': case 'offlineSyncPreview':
      return 'low';
    case 'connected': case 'disconnected': case 'loggedOut': case 'streamReplaced': case 'temporaryBan':
    case 'connectFailure': case 'clientOutdated': case 'offlineSyncCompleted': case 'reachoutTimelock':
      return 'high';
    default:
      return undefined;
  }
}

export class WhatsAppService {
  private readonly deps: WhatsAppServiceDeps;
  private storeInstance: BridgeStateStore | null = null;
  private pendingStoreInstance: PendingKeyStore | null = null;
  private supervisorInstance: BridgeSupervisor | null = null;
  private readonly statuses = new Map<string, WaAccountStatus>();
  private readonly pipelines = new Map<string, EventPipeline>();
  private readonly manual = new Set<string>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly startTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly pending = new Map<string, PendingLogin>();
  private quitting = false;

  constructor(deps: WhatsAppServiceDeps) {
    this.deps = deps;
  }

  // ─── Plumbing ──────────────────────────────────────────────────────────

  get store(): BridgeStateStore {
    return (this.storeInstance ??= new BridgeStateStore(WA_BRIDGE_NAME, {
      baseDir: this.deps.userDataDir(),
      ...(this.deps.safeStorage ? { safeStorage: this.deps.safeStorage } : {}),
    }));
  }

  private get pendingStore(): PendingKeyStore {
    return (this.pendingStoreInstance ??= new PendingKeyStore(this.deps.userDataDir(), this.deps.safeStorage ? { safeStorage: this.deps.safeStorage } : {}));
  }

  get supervisor(): BridgeSupervisor {
    if (this.supervisorInstance) return this.supervisorInstance;
    const s = new BridgeSupervisor({
      bridge: WA_BRIDGE_NAME,
      processOptions: (accountId) => ({ name: `whatsapp:${accountId}`, expectedBridge: WA_BRIDGE_NAME, ...this.deps.bridgeProcess() }),
      onReady: (accountId, proc) => this.onBridgeReady(accountId, proc),
      ...(this.deps.supervisor || {}),
    });
    s.on('event', (accountId, evt) => this.onBridgeEvent(accountId, evt));
    s.on('status', (e) => this.onSupervisorStatus(e));
    this.supervisorInstance = s;
    return s;
  }

  private accountProxyUrl(accountId: string): string {
    const acc = this.deps.getAccounts().find((a) => a.zalo_id === accountId);
    return acc?.proxy_id ? this.deps.proxyUrl(acc.proxy_id) : '';
  }

  private pipeline(accountId: string): EventPipeline {
    let p = this.pipelines.get(accountId);
    if (!p) {
      p = new EventPipeline({
        name: `whatsapp:${accountId}`,
        handler: (evt) => this.deps.handleEvent(accountId, evt),
        priorities: eventPriority,
      });
      this.pipelines.set(accountId, p);
    }
    return p;
  }

  /** Wait until the account's queued events are handled (tests, shutdown of one account). */
  drain(accountId: string): Promise<void> {
    return this.pipelines.get(accountId)?.drain() ?? Promise.resolve();
  }

  private emitWa(type: string, accountId: string, data: unknown): void {
    if (this.quitting) return;
    try { this.deps.emitWa(type, accountId, data); } catch (err: any) {
      Logger.warn(`[WhatsApp] emit ${type} failed: ${err?.message || err}`);
    }
  }

  private emitApp(channel: string, payload: unknown): void {
    if (this.quitting) return;
    try { this.deps.emitApp(channel, payload); } catch (err: any) {
      Logger.warn(`[WhatsApp] emit ${channel} failed: ${err?.message || err}`);
    }
  }

  // ─── Status ────────────────────────────────────────────────────────────

  getStatus(accountId: string): WaAccountStatus {
    const st = this.statuses.get(accountId) ?? emptyWaStatus(accountId);
    return { ...st, manual: this.manual.has(accountId) || undefined };
  }

  listStatuses(): WaAccountStatus[] {
    return [...this.statuses.keys()].map((id) => this.getStatus(id));
  }

  isOnline(accountId: string): boolean {
    return !!this.statuses.get(accountId)?.online;
  }

  /** Bridge running for the account (it may still be connecting). */
  isConnected(accountId: string): boolean {
    return !!this.supervisorInstance?.get(accountId);
  }

  isCaughtUp(accountId: string): boolean {
    return !!this.statuses.get(accountId)?.caughtUp;
  }

  private isBlocked(accountId: string): boolean {
    const st = this.statuses.get(accountId);
    return this.manual.has(accountId) || (!!st && WA_BLOCKING_STATES.has(st.state));
  }

  private update(accountId: string, patch: Partial<WaAccountStatus>, notice?: WaNotice): void {
    const prev = this.statuses.get(accountId) ?? emptyWaStatus(accountId);
    const next: WaAccountStatus = { ...prev, ...patch, accountId, updatedAt: Date.now() };
    for (const k of Object.keys(next) as Array<keyof WaAccountStatus>) if (next[k] === undefined) delete next[k];
    this.statuses.set(accountId, next);

    if (!prev.online && next.online) {
      this.emitApp('event:connected', { zaloId: accountId, accountInfo: { channel: 'whatsapp' } });
    } else if ((prev.online && !next.online) || (prev.state !== next.state && WA_BLOCKING_STATES.has(next.state))) {
      this.emitApp('event:disconnected', {
        zaloId: accountId,
        reason: this.manual.has(accountId) ? 'manual' : waDisconnectReason(next.state),
        ...(next.message ? { message: next.message } : {}),
      });
    }
    this.emitWa('status', accountId, this.getStatus(accountId));
    if (notice) this.emitWa('notice', accountId, notice);
  }

  // ─── Account bridge ────────────────────────────────────────────────────

  private async onBridgeReady(accountId: string, proc: BridgeProcess): Promise<void> {
    const url = this.accountProxyUrl(accountId);
    if (url) await proc.request('setProxy', { url });
    const storeKey = this.store.getOrCreateKey(accountId);
    const status = await proc.request<WaBridgeStatus>('open', { dataDir: this.store.accountDir(accountId), storeKey }, { timeoutMs: OPEN_TIMEOUT_MS });
    if (!status?.loggedIn) {
      const outcome = mapWaSessionEvent({ type: 'loggedOut', data: {}, timestamp: Date.now() })!;
      this.update(accountId, outcome.patch, outcome.notice);
      setImmediate(() => { void this.supervisorInstance?.stop(accountId, 'loggedOut'); });
      return;
    }
    if (this.isBlocked(accountId)) return;
    this.update(accountId, { state: 'connecting' });
    try {
      await proc.request('connect', {}, { timeoutMs: CONNECT_TIMEOUT_MS });
    } catch (err: any) {
      if (err?.code === 'NOT_LOGGED_IN' || err?.code === 'AUTH_EXPIRED') {
        const outcome = mapWaSessionEvent({ type: 'loggedOut', data: {}, timestamp: Date.now() })!;
        this.update(accountId, outcome.patch, outcome.notice);
        setImmediate(() => { void this.supervisorInstance?.stop(accountId, 'loggedOut'); });
        return;
      }
      throw err; // the supervisor restarts the bridge with backoff
    }
  }

  private onBridgeEvent(accountId: string, evt: BridgeEvent): void {
    if (this.quitting) return;
    const outcome = mapWaSessionEvent(evt);
    if (outcome) {
      if (evt.type === 'disconnected' && this.manual.has(accountId)) outcome.patch.state = 'disconnected';
      this.update(accountId, outcome.patch, outcome.notice);
      if (evt.type === 'offlineSyncCompleted') this.emitWa('caughtUp', accountId, { count: Number(evt.data?.count) || 0 });
      if (evt.type === 'connected') this.clearRetry(accountId);
      if (outcome.stop) setImmediate(() => { void this.supervisorInstance?.stop(accountId, evt.type); });
      if (outcome.retry) this.scheduleRetry(accountId);
    }
    this.pipeline(accountId).push(evt);
  }

  private onSupervisorStatus(e: BridgeStatusEvent): void {
    if (this.quitting) return;
    const st = this.statuses.get(e.accountId);
    const blocking = !!st && WA_BLOCKING_STATES.has(st.state);
    switch (e.status) {
      case 'starting':
        if (!blocking) this.update(e.accountId, { state: 'starting', online: false });
        break;
      case 'restarting':
        if (!blocking) {
          this.update(e.accountId, {
            state: 'disconnected', online: false,
            ...(e.error ? { message: tr('Thành phần WhatsApp gặp lỗi, Deplao đang khởi động lại.') } : {}),
          });
        }
        break;
      case 'failed':
        this.update(e.accountId, {
          state: 'failed', online: false, errorCode: 'INTERNAL',
          message: e.reason === 'config' && e.error ? e.error : tr('Không khởi động được thành phần WhatsApp.'),
        });
        break;
      case 'stopped':
        if (!blocking && st && st.state !== 'stopped') {
          this.update(e.accountId, { state: this.manual.has(e.accountId) ? 'disconnected' : 'stopped', online: false });
        }
        break;
      default:
        break;
    }
  }

  private clearRetry(accountId: string): void {
    const t = this.retryTimers.get(accountId);
    if (t) clearTimeout(t);
    this.retryTimers.delete(accountId);
  }

  private scheduleRetry(accountId: string): void {
    this.clearRetry(accountId);
    const t = setTimeout(() => {
      this.retryTimers.delete(accountId);
      if (this.quitting || this.isBlocked(accountId) || this.isOnline(accountId)) return;
      void this.supervisor.restart(accountId, 'connect-failure').catch(() => undefined);
    }, this.deps.retryDelayMs ?? 60_000);
    t.unref?.();
    this.retryTimers.set(accountId, t);
  }

  /** Start (or reconnect after a manual disconnect / a replaced session) one account. */
  async connect(accountId: string): Promise<void> {
    this.manual.delete(accountId);
    const st = this.statuses.get(accountId);
    if (st?.state === 'loggedOut') throw new Error(tr('Tài khoản WhatsApp cần đăng nhập lại'));
    if (st && (st.state === 'streamReplaced' || st.state === 'clientOutdated')) this.update(accountId, { state: 'stopped', message: undefined, errorCode: undefined });
    if (!fs.existsSync(this.store.accountDir(accountId))) {
      this.update(accountId, mapWaSessionEvent({ type: 'loggedOut', data: {}, timestamp: Date.now() })!.patch);
      throw new Error(tr('Tài khoản WhatsApp cần đăng nhập lại'));
    }
    await this.supervisor.start(accountId);
  }

  /** Manual disconnect: sticks until the user reconnects. */
  async disconnect(accountId: string): Promise<void> {
    this.manual.add(accountId);
    this.clearRetry(accountId);
    const proc = this.supervisorInstance?.get(accountId);
    if (proc) await proc.request('disconnect', {}, { timeoutMs: 10_000 }).catch(() => undefined);
    await this.supervisorInstance?.stop(accountId, 'manual');
    this.update(accountId, { state: 'disconnected', online: false });
  }

  /** Startup: every WhatsApp account with a session store, staggered. */
  async reconnectAll(): Promise<void> {
    cleanStalePendingDirs(this.pendingStore.pendingRoot, PENDING_MAX_AGE_MS, new Set(this.pending.keys()));
    const accounts = this.deps.getAccounts().filter((a) => a.channel === 'whatsapp');
    const stagger = this.deps.staggerMs ?? 2_000;
    let i = 0;
    for (const acc of accounts) {
      const id = acc.zalo_id;
      if (this.manual.has(id) || this.supervisorInstance?.get(id)) continue;
      if (!fs.existsSync(this.store.accountDir(id))) {
        this.update(id, mapWaSessionEvent({ type: 'loggedOut', data: {}, timestamp: Date.now() })!.patch);
        continue;
      }
      const delay = i++ * stagger;
      const run = () => {
        if (this.quitting || this.isBlocked(id)) return;
        this.supervisor.start(id).catch((err: any) => Logger.warn(`[WhatsApp] start ${id} failed: ${err?.message || err}`));
      };
      if (delay === 0) run();
      else {
        const t = setTimeout(() => { this.startTimers.delete(t); run(); }, delay);
        t.unref?.();
        this.startTimers.add(t);
      }
    }
  }

  /** OS wake / unlock: the supervisors restart stale bridges themselves (resumeAllBridges); here only the catch-up mark resets. */
  onResume(): void {
    for (const [id, st] of this.statuses) if (st.online && st.caughtUp) this.update(id, { caughtUp: false });
  }

  /** App quit: stop every bridge. No DB writes and no renderer events (the DB is closed first). */
  async onQuit(): Promise<void> {
    this.quitting = true;
    for (const t of this.startTimers) clearTimeout(t);
    this.startTimers.clear();
    for (const t of this.retryTimers.values()) clearTimeout(t);
    this.retryTimers.clear();
    for (const p of this.pipelines.values()) p.close();
    const logins = [...this.pending.values()].map((p) => { p.done = true; return p.proc.stop().catch(() => undefined); });
    await Promise.all([this.supervisorInstance?.stopAll(), ...logins]);
  }

  /** Remove the account: unlink the device, stop, delete its session store. The caller deletes the account data. */
  async remove(accountId: string): Promise<void> {
    this.clearRetry(accountId);
    const dir = this.store.accountDir(accountId);
    const st = this.statuses.get(accountId);
    const proc = this.supervisorInstance?.get(accountId);
    if (proc) {
      await proc.request('logout', { force: true }, { timeoutMs: LOGOUT_TIMEOUT_MS })
        .catch((err: any) => Logger.warn(`[WhatsApp] logout ${accountId} failed: ${err?.code || err?.message}`));
    } else if (st?.state !== 'loggedOut' && fs.existsSync(dir)) {
      // Not running (manual disconnect, replaced session): unlink with a short-lived bridge so the phone forgets the device.
      await this.logoutDetached(accountId).catch((err: any) => Logger.warn(`[WhatsApp] detached logout ${accountId} failed: ${err?.code || err?.message}`));
    }
    await this.supervisorInstance?.stop(accountId, 'remove');
    this.pipelines.get(accountId)?.close();
    this.pipelines.delete(accountId);
    try { removeDirWithRetry(dir); } catch (err: any) { Logger.warn(`[WhatsApp] remove store ${accountId}: ${err?.message || err}`); }
    this.store.remove(accountId);
    this.manual.delete(accountId);
    this.statuses.delete(accountId);
  }

  private async logoutDetached(accountId: string): Promise<void> {
    const proc = new BridgeProcess({ name: `whatsapp:${accountId}:logout`, expectedBridge: WA_BRIDGE_NAME, ...this.deps.bridgeProcess() });
    try {
      await proc.start();
      const url = this.accountProxyUrl(accountId);
      if (url) await proc.request('setProxy', { url });
      const status = await proc.request<WaBridgeStatus>('open', {
        dataDir: this.store.accountDir(accountId), storeKey: this.store.getOrCreateKey(accountId),
      }, { timeoutMs: OPEN_TIMEOUT_MS });
      if (status?.loggedIn) await proc.request('logout', { force: true }, { timeoutMs: LOGOUT_TIMEOUT_MS });
    } finally {
      await proc.stop().catch(() => undefined);
    }
  }

  /** New proxy for the account (accounts.proxy_id already saved): setProxy + reconnect, no re-login. */
  async applyProxy(accountId: string, proxyId: number | null): Promise<void> {
    const proc = this.supervisorInstance?.get(accountId);
    if (!proc) return; // not running: the next start reads accounts.proxy_id
    const url = proxyId ? this.deps.proxyUrl(proxyId) : '';
    if (proxyId && !url) throw new Error(tr('Proxy không còn tồn tại'));
    const res = await proc.request<{ reconnectNeeded?: boolean }>('setProxy', { url });
    if (!res?.reconnectNeeded || this.isBlocked(accountId)) return;
    await proc.request('disconnect', {}, { timeoutMs: 10_000 }).catch(() => undefined);
    const out = await proc.request<{ connected?: boolean }>('connect', { waitMs: 30_000 }, { timeoutMs: CONNECT_TIMEOUT_MS });
    if (!out?.connected) {
      throw new Error(proxyId ? tr('Không kết nối được WhatsApp qua proxy này') : tr('Không kết nối lại được WhatsApp'));
    }
  }

  // ─── Login ─────────────────────────────────────────────────────────────

  private async startPending(opts: WaLoginStartOptions): Promise<PendingLogin> {
    const loginId = crypto.randomUUID();
    const dir = this.pendingStore.accountDir(loginId);
    const storeKey = this.pendingStore.getOrCreateKey(loginId);
    const proc = new BridgeProcess({ name: 'whatsapp:login', expectedBridge: WA_BRIDGE_NAME, ...this.deps.bridgeProcess() });
    const p: PendingLogin = { loginId, dir, proc, expectedAccountId: opts.accountId || undefined, finishing: false, done: false };
    this.pending.set(loginId, p);
    proc.on('event', (evt) => this.onPendingEvent(p, evt));
    proc.on('exit', (info) => {
      if (p.done || p.finishing || info.expected) return;
      this.emitWa('loginFailed', loginId, { loginId, message: tr('Thành phần WhatsApp dừng giữa chừng. Thử lại.') });
      void this.dropPending(p);
    });
    try {
      await proc.start();
      const url = opts.proxyId ? this.deps.proxyUrl(opts.proxyId) : '';
      if (url) await proc.request('setProxy', { url });
      await proc.request('open', {
        dataDir: dir, storeKey,
        ...(opts.historyDays != null ? { historyDays: opts.historyDays } : {}),
        ...(opts.fullHistory ? { fullHistory: true } : {}),
      }, { timeoutMs: OPEN_TIMEOUT_MS });
      return p;
    } catch (err) {
      await this.dropPending(p);
      throw err;
    }
  }

  private async dropPending(p: PendingLogin): Promise<void> {
    p.done = true;
    if (p.settleTimer) clearTimeout(p.settleTimer);
    this.pending.delete(p.loginId);
    await p.proc.stop().catch(() => undefined);
    try { removeDirWithRetry(p.dir); } catch (err: any) { Logger.warn(`[WhatsApp] pending cleanup failed: ${err?.message || err}`); }
  }

  /** QR login: codes arrive as wa:event 'qr' (accountId = loginId). */
  async loginQR(opts: WaLoginStartOptions = {}): Promise<{ loginId: string }> {
    const p = await this.startPending(opts);
    try {
      await p.proc.request('loginQR', {}, { timeoutMs: LOGIN_QR_TIMEOUT_MS });
    } catch (err) {
      await this.dropPending(p);
      throw err;
    }
    return { loginId: p.loginId };
  }

  /** Pairing code login: returns the code to type on the phone (Linked devices -> Link with phone number). */
  async loginPhone(opts: WaLoginPhoneOptions): Promise<{ loginId: string; code: string }> {
    const phone = normalizeLoginPhone(opts.phone);
    const p = await this.startPending(opts);
    try {
      const res = await p.proc.request<{ code: string }>('loginPhone', { phone, showPushNotification: true }, { timeoutMs: LOGIN_PHONE_TIMEOUT_MS });
      return { loginId: p.loginId, code: String(res?.code || '') };
    } catch (err) {
      await this.dropPending(p);
      throw err;
    }
  }

  async loginPasskey(opts: WaLoginPasskeyOptions): Promise<void> {
    const p = this.pending.get(opts.loginId);
    if (!p || p.done) throw new Error(tr('Phiên đăng nhập đã kết thúc. Thử lại.'));
    await p.proc.request('loginPasskey', opts.confirm ? { confirm: true } : { response: opts.response ?? {} });
  }

  /** Cancel one login (or every login without an id) and delete its pending store. */
  async loginCancel(loginId?: string): Promise<void> {
    const targets = loginId ? [this.pending.get(loginId)].filter(Boolean) as PendingLogin[] : [...this.pending.values()];
    for (const p of targets) {
      if (p.finishing) continue;
      await p.proc.request('loginCancel', {}, { timeoutMs: 5_000 }).catch(() => undefined);
      await this.dropPending(p);
    }
  }

  private onPendingEvent(p: PendingLogin, evt: BridgeEvent): void {
    if (p.done) return;
    const d: any = evt.data ?? {};
    switch (evt.type) {
      case 'qr':
      case 'passkeyRequest':
      case 'passkeyConfirmation':
        this.emitWa(evt.type, p.loginId, { loginId: p.loginId, ...d });
        break;
      case 'pairError':
        this.emitWa('pairError', p.loginId, { loginId: p.loginId, ...d, message: waPairErrorMessage(String(d.reason || '')) });
        if (d.fatal) void this.dropPending(p);
        break;
      case 'pairSuccess':
        p.account = d as WaAccount;
        this.emitWa('paired', p.loginId, { loginId: p.loginId, phone: waInternationalPhone(d.phone || d.jid) });
        p.settleTimer = setTimeout(() => { void this.finishPending(p); }, this.deps.pairSettleMs ?? 15_000);
        p.settleTimer.unref?.();
        break;
      case 'connected':
        if (p.account) void this.finishPending(p);
        break;
      case 'clientOutdated':
        this.emitWa('pairError', p.loginId, { loginId: p.loginId, reason: 'client-outdated', fatal: true, message: waPairErrorMessage('client-outdated') });
        void this.dropPending(p);
        break;
      default:
        break;
    }
  }

  private async finishPending(p: PendingLogin): Promise<void> {
    if (p.finishing || p.done || !p.account) return;
    p.finishing = true;
    if (p.settleTimer) clearTimeout(p.settleTimer);
    const account = p.account;
    const accountId = waAccountIdFromJid(account.jid) || waAccountIdFromJid(account.phone);
    try {
      if (!accountId) throw new Error(tr('Không đọc được số điện thoại của tài khoản WhatsApp'));
      if (p.expectedAccountId && p.expectedAccountId !== accountId) {
        await p.proc.request('logout', { force: true }, { timeoutMs: LOGOUT_TIMEOUT_MS }).catch(() => undefined);
        throw new Error(tr('Bạn vừa liên kết một số WhatsApp khác với tài khoản cần đăng nhập lại.'));
      }
      // The pending bridge closes its store before the folder moves.
      await p.proc.stop();
      const existing = this.deps.getAccounts().some((a) => a.zalo_id === accountId);
      const finalDir = this.store.accountDir(accountId);
      // Re-login: the old store holds a dead device; Deplao data (DB, media) is elsewhere and stays.
      await this.supervisorInstance?.stop(accountId, 'relogin');
      if (fs.existsSync(finalDir)) removeDirWithRetry(finalDir);
      moveDirWithRetry(p.dir, finalDir);
      this.pending.delete(p.loginId);
      p.done = true;

      const phone = waInternationalPhone(account.phone || account.jid);
      const name = (account.pushName || account.businessName || phone).trim();
      this.deps.saveAccount({
        zalo_id: accountId,
        full_name: name,
        avatar_url: '',
        phone,
        ...(account.businessName ? { is_business: 1 } : {}),
        imei: '',
        user_agent: '',
        cookies: '',
        is_active: 1,
        created_at: new Date().toISOString(),
        channel: 'whatsapp',
      });

      this.manual.delete(accountId);
      this.statuses.set(accountId, emptyWaStatus(accountId));
      const success: WaLoginSuccess = { loginId: p.loginId, accountId, phone, name, isNew: !existing };
      this.emitWa('loginSuccess', p.loginId, success);
      this.supervisor.start(accountId).catch((err: any) => Logger.warn(`[WhatsApp] start ${accountId} after login failed: ${err?.message || err}`));
    } catch (err: any) {
      this.emitWa('loginFailed', p.loginId, { loginId: p.loginId, message: err?.message || tr('Không lưu được tài khoản WhatsApp') });
      p.finishing = false;
      await this.dropPending(p);
    }
  }

  /** Tests: pending login ids. */
  pendingLoginIds(): string[] {
    return [...this.pending.keys()];
  }
}

// ─── Default instance (Electron) ────────────────────────────────────────────

let instance: WhatsAppService | null = null;

function defaultDeps(): WhatsAppServiceDeps {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const electron = require('electron');
  const DatabaseService = require('../database/DatabaseService').default;
  const { buildProxyUrl } = require('../../utils/connection/ProxyHelper');
  const { emitWaEvent } = require('./waEvents');
  const EventBroadcaster = require('../event/EventBroadcaster').default;
  const { resolveWhatsAppBinary } = require('./bridge/waBridgeFiles');
  /* eslint-enable @typescript-eslint/no-var-requires */
  return {
    userDataDir: () => electron.app.getPath('userData'),
    bridgeProcess: () => ({ binaryPath: resolveWhatsAppBinary() }),
    getAccounts: () => DatabaseService.getInstance().getAccounts(),
    saveAccount: (acc) => DatabaseService.getInstance().saveAccount(acc),
    proxyUrl: (proxyId) => {
      if (!proxyId) return '';
      const proxy = DatabaseService.getInstance().getProxyById(proxyId);
      return proxy ? buildProxyUrl(proxy) : '';
    },
    emitWa: (type, accountId, data) => emitWaEvent(type, accountId, data),
    emitApp: (channel, payload) => EventBroadcaster.emit(channel, payload),
    handleEvent: (accountId, evt) => require('./ingest').handleWhatsAppEvent(accountId, evt),
  };
}

export function getWhatsAppService(): WhatsAppService {
  return (instance ??= new WhatsAppService(defaultDeps()));
}

/** Whether the default service exists (quit / resume must not create it just to do nothing). */
export function hasWhatsAppService(): boolean {
  return instance !== null;
}

/** Tests only. */
export function setWhatsAppServiceForTests(service: WhatsAppService | null): void {
  instance = service;
}
