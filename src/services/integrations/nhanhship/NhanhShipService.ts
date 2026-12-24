/**
 * NhanhShipService: the one Ship Nhanh connection of this machine (singleton).
 *
 * Boss / shop machine only: keeps `NhanhShipState`, runs the OAuth connect flow (section 3.2), starts the realtime
 * stream after the app has settled, writes changes into `shipping_orders` and emits the four `nhanhship:*` channels.
 * An employee machine (remote workspace) never starts the stream, never calls the Deplao server and never emits.
 */
import { powerMonitor, shell } from 'electron';
import Logger from '../../../utils/Logger';
import EventBroadcaster from '../../event/EventBroadcaster';
import DatabaseService from '../../database/DatabaseService';
import IntegrationRegistry from '../IntegrationRegistry';
import type { IntegrationConfig } from '../IntegrationAdapter';
import { cloudSettings } from '../../cloudflare/cloudSettings';
import WorkspaceManager from '../../../utils/app/WorkspaceManager';
import { whenStartupSettled } from '../../../utils/startup/startupSettle';
import {
  NHANH_SHIP_TYPE,
} from '../../../shared/integrations/nhanhship/constants';
import { accountIdOfPage, shipChannelOf } from '../../../shared/integrations/nhanhship/ids';
import { feesTotal } from '../../../shared/integrations/nhanhship/rate';
import { isFinalGroup, SHIP_GROUP_ORDER } from '../../../shared/integrations/nhanhship/status';
import { cleanReplacedWarehouses, type ReplacedWarehouses } from '../../../shared/integrations/nhanhship/warehouses';
import type {
  NhanhShipPage, NhanhShipState, ShipChangeEvent, ShipChangesResult, ShipConnectionInfo, ShipFees,
  ShipLocationMethod, ShipOrderView, ShipWireMessage,
} from '../../../shared/integrations/nhanhship/types';
import { NhanhShipApi, NhanhShipError } from './NhanhShipApi';
import { NhanhShipRealtime, type RealtimeMode } from './NhanhShipRealtime';
import { RealtimeSeq } from './realtimeSeq';
import {
  applyServerOrder, getByAppOrderId, getByOrderCode, toShipOrderView, serverOnlyView, markNotified,
  type ShipDb,
} from './shippingOrdersRepo';
import { getLastSeq, resetLocalState, setLastSeq } from './localState';
import { AutoNotifier, type AutoNotifyEvent } from './autoNotify';
import { bumpShipOrderCard } from './shipCard';
import AccountSendQueue from '../../workflow/AccountSendQueue';

export interface NhanhShipServiceLike {
  getState(): NhanhShipState;
  getPages(): NhanhShipPage[];
  getPageForAccount(accountId: string): NhanhShipPage | null;
  findPageByPageId(pageId: string): NhanhShipPage | null;
  api(): NhanhShipApi;
  refreshConnection(): Promise<NhanhShipState>;
  emitLocalChange(event: ShipChangeEvent): void;
  noteApiError(err: unknown): void;
  getConfigId(): string | null;
  accountChannelOf(accountId: string): string | null;
  isBossMachine(): boolean;
  /** Runs the automatic customer notice rules for a status written into `shipping_orders` on this machine. */
  notifyOrderChanged(event: AutoNotifyEvent): void;
  /** Hoả tốc location settings of this shop (Ship Nhanh config on the boss machine), with the raw Google key. */
  getLocationSettings?(): ShipLocationSettings;
  /** `googleApiKey`: a new key, null removes it, undefined keeps it. */
  saveLocationSettings?(patch: { method?: ShipLocationMethod; googleApiKey?: string | null }): ShipLocationSettings;
  /** Warehouses this shop replaced through the app (old id → new id), see shared `warehouses.ts`. */
  getReplacedWarehouses?(): ReplacedWarehouses;
  saveReplacedWarehouse?(oldId: number, newId: number): void;
}

export interface ShipLocationSettings {
  method: ShipLocationMethod;
  googleKey: string;
}

interface PendingConnect {
  verifyCode: string;
  pollToken: string;
  oauthUrl: string;
  expiresAt: string;
}

interface PollState {
  timer: ReturnType<typeof setTimeout> | null;
  polling: boolean;
}

const REALTIME_UNFINISHED_GROUPS = SHIP_GROUP_ORDER.filter((group) => !isFinalGroup(group)).join(',');

function parseFees(raw: string | null | undefined): ShipFees {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

export class NhanhShipService implements NhanhShipServiceLike {
  private static instance: NhanhShipService | null = null;

  private state: NhanhShipState = {
    status: 'not_connected',
    isBossMachine: true,
    pages: [],
    realtime: 'offline',
    connecting: null,
    updatedAt: Date.now(),
  };
  private configId: string | null = null;
  private shipKey = '';
  private apiClient: NhanhShipApi | null = null;
  private pending: PendingConnect | null = null;
  private poll: PollState = { timer: null, polling: false };
  private realtime: NhanhShipRealtime | null = null;
  private autoNotifier: AutoNotifier | null = null;
  private carrierCache: { at: number; names: Map<number, string> } | null = null;
  private seq: RealtimeSeq<ShipWireMessage> | null = null;
  private started = false;
  private powerWatched = false;
  private fillingGap = false;
  private resyncRunning = false;
  private awaitingResyncReady = false;

  private constructor() {}

  static getInstance(): NhanhShipService {
    if (!NhanhShipService.instance) NhanhShipService.instance = new NhanhShipService();
    return NhanhShipService.instance;
  }

  /** Automatic customer notice: the shared rules live in autoNotify.ts, this wires them to the real services. */
  private autoNotify(): AutoNotifier {
    if (this.autoNotifier) return this.autoNotifier;
    this.autoNotifier = new AutoNotifier({
      getRow: (appOrderId) => getByAppOrderId(this.shipDb(), appOrderId),
      getPage: (pageId, accountId) => this.findPageByPageId(pageId) || this.getPageForAccount(accountId),
      carrierName: (carrierId) => this.carrierNameOf(carrierId),
      conversationName: (accountId, threadId) => {
        try { return DatabaseService.getInstance().getContactById(accountId, threadId)?.display_name || ''; } catch { return ''; }
      },
      // Internal send path (not invoke()): works for every channel and does not depend on the public API switch.
      pageName: async (accountId) => {
        try {
          const { default: ApiPlatform } = await import('../../api/ApiPlatform');
          const { systemPrincipal } = await import('../../api/ApiRouter');
          const ctx = ApiPlatform.getInstance().getRouter().buildContext(systemPrincipal(), {}, {}, null, 'nhanhship-auto', 'system');
          return (await ctx.account(accountId)).display_name || '';
        } catch { return ''; }
      },
      isOnline: async (accountId) => {
        const { default: ApiPlatform } = await import('../../api/ApiPlatform');
        const { systemPrincipal } = await import('../../api/ApiRouter');
        const ctx = ApiPlatform.getInstance().getRouter().buildContext(systemPrincipal(), {}, {}, null, 'nhanhship-auto', 'system');
        return !!(await ctx.account(accountId)).online;
      },
      sendText: async (accountId, threadId, text) => {
        const { default: ApiPlatform } = await import('../../api/ApiPlatform');
        const { systemPrincipal } = await import('../../api/ApiRouter');
        const { sendText } = await import('../../api/channels/ChannelActions');
        const ctx = ApiPlatform.getInstance().getRouter().buildContext(systemPrincipal(), {}, {}, null, 'nhanhship-auto', 'system');
        const acc = await ctx.account(accountId);
        await sendText(ctx, acc, { threadId, threadType: 'user', text });
      },
      markNotified: (appOrderId, group, by, at, error) => markNotified(this.shipDb(), appOrderId, group, by, at, error),
      emit: (event) => this.emitLocalChange(event),
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      whenSettled: (task) => whenStartupSettled(task),
      enqueue: (accountId, task, minMs, maxMs) => AccountSendQueue.getInstance().enqueue(accountId, task, minMs, maxMs),
      log: (message) => Logger.log(message),
    });
    return this.autoNotifier;
  }

  /**
   * Every path that writes a server status into `shipping_orders` reports here (wire, create, send, cancel, detail
   * refresh, resync): a status applied locally first would look unchanged when the wire message arrives later, and
   * that notice would be lost. AutoNotifier keeps the rules; employee machines never send. The chat card also moves
   * down to the change here, so it sits right above the notice that follows.
   */
  notifyOrderChanged(event: AutoNotifyEvent): void {
    if (this.isEmployeeMachine()) return;
    try {
      bumpShipOrderCard(this.shipDb(), event);
    } catch (err) {
      Logger.warn(`[NhanhShip] Không chuyển được thẻ đơn xuống theo hội thoại: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.autoNotify().onOrderChanged(event);
  }

  /** Carrier display name from the carrier list (cached 10 minutes); '' when unknown or offline. */
  private async carrierNameOf(carrierId: number | null): Promise<string> {
    if (carrierId === null || carrierId === undefined) return '';
    const cache = this.carrierCache;
    if (!cache || Date.now() - cache.at > 600_000) {
      try {
        const res = await this.ensureApi().getCarriers();
        this.carrierCache = { at: Date.now(), names: new Map((res.items || []).map((item) => [item.carrierId, item.name])) };
      } catch {
        this.carrierCache = { at: Date.now() - 540_000, names: cache?.names || new Map() };
      }
    }
    return this.carrierCache?.names.get(carrierId) || '';
  }

  // ─── Machine / config ──────────────────────────────────────────────────────

  isBossMachine(): boolean {
    try {
      return WorkspaceManager.getInstance().getActiveWorkspace()?.type !== 'remote';
    } catch {
      return true;
    }
  }

  private isEmployeeMachine(): boolean {
    return !this.isBossMachine();
  }

  private shipConfig(): IntegrationConfig | null {
    try {
      const list = IntegrationRegistry.listConfigs();
      const row = list.find((item) => item.type === NHANH_SHIP_TYPE && item.enabled);
      if (!row) return null;
      return IntegrationRegistry.getConfigWithCredentials(row.id);
    } catch {
      return null;
    }
  }

  private anyShipConfigId(): string | null {
    try {
      return IntegrationRegistry.listConfigs().find((item) => item.type === NHANH_SHIP_TYPE)?.id ?? null;
    } catch {
      return null;
    }
  }

  getLocationSettings(): ShipLocationSettings {
    const cfg = this.shipConfig();
    return {
      method: cfg?.settings?.locationMethod === 'google' ? 'google' : 'free',
      googleKey: String(cfg?.credentials?.googleGeocodingKey || ''),
    };
  }

  saveLocationSettings(patch: { method?: ShipLocationMethod; googleApiKey?: string | null }): ShipLocationSettings {
    const cfg = this.shipConfig();
    if (!cfg) throw new Error('Ship Nhanh is not connected');
    const credentials: Record<string, string> = { ...(cfg.credentials || {}) };
    if (patch.googleApiKey === null) delete credentials.googleGeocodingKey;
    else if (typeof patch.googleApiKey === 'string' && patch.googleApiKey.trim()) {
      credentials.googleGeocodingKey = patch.googleApiKey.trim();
    }
    const settings: Record<string, any> = { ...(cfg.settings || {}) };
    if (patch.method === 'google' || patch.method === 'free') settings.locationMethod = patch.method;
    IntegrationRegistry.saveConfig({
      id: cfg.id,
      type: cfg.type,
      name: cfg.name,
      enabled: cfg.enabled,
      settings,
      credentials,
      connectedAt: cfg.connectedAt,
      createdAt: cfg.createdAt,
    }, { replaceCredentials: true });
    return this.getLocationSettings();
  }

  getReplacedWarehouses(): ReplacedWarehouses {
    return cleanReplacedWarehouses(this.shipConfig()?.settings?.replacedWarehouses);
  }

  /** Kept with the Ship Nhanh settings of this machine; credentials untouched (an empty patch keeps them). */
  saveReplacedWarehouse(oldId: number, newId: number): void {
    const cfg = this.shipConfig();
    if (!cfg) return;
    const replacedWarehouses = cleanReplacedWarehouses({
      ...cleanReplacedWarehouses(cfg.settings?.replacedWarehouses),
      [String(oldId)]: newId,
    });
    IntegrationRegistry.saveConfig({
      id: cfg.id,
      type: cfg.type,
      name: cfg.name,
      enabled: cfg.enabled,
      settings: { ...(cfg.settings || {}), replacedWarehouses },
      credentials: {},
      connectedAt: cfg.connectedAt,
      createdAt: cfg.createdAt,
    });
  }

  getConfigId(): string | null {
    return this.configId;
  }

  api(): NhanhShipApi {
    return this.ensureApi();
  }

  shipDb(): ShipDb {
    return DatabaseService.getInstance() as unknown as ShipDb;
  }

  accountChannelOf(accountId: string): string | null {
    try {
      const row = this.shipDb().query<{ channel: string | null }>(
        'SELECT channel FROM accounts WHERE zalo_id = ?', [accountId],
      )[0];
      return row?.channel || null;
    } catch {
      return null;
    }
  }

  private ensureApi(): NhanhShipApi {
    const cfg = this.shipConfig();
    const key = String(cfg?.credentials?.shipKey || '');
    this.configId = cfg?.id || this.anyShipConfigId();
    this.shipKey = key;
    if (!this.apiClient) this.apiClient = new NhanhShipApi({ shipKey: key });
    else this.apiClient.setShipKey(key);
    return this.apiClient;
  }

  // ─── State ─────────────────────────────────────────────────────────────────

  getState(): NhanhShipState {
    return {
      ...this.state,
      pages: [...this.state.pages],
      isBossMachine: this.isBossMachine(),
      daysLeft: this.daysLeft(),
    };
  }

  getPages(): NhanhShipPage[] {
    return [...this.state.pages];
  }

  getPageForAccount(accountId: string): NhanhShipPage | null {
    const id = String(accountId ?? '').trim();
    return this.state.pages.find((page) => String(page.accountId) === id) || null;
  }

  findPageByPageId(pageId: string): NhanhShipPage | null {
    const id = String(pageId ?? '').trim();
    return this.state.pages.find((page) => String(page.pageId) === id) || null;
  }

  private daysLeft(): number | null {
    if (!this.state.tokenExpiredAt) return null;
    const expiry = Date.parse(this.state.tokenExpiredAt);
    if (!Number.isFinite(expiry)) return null;
    return Math.max(0, Math.floor((expiry - Date.now()) / 86_400_000));
  }

  private updateState(patch: Partial<NhanhShipState>, emit = true): void {
    this.state = { ...this.state, ...patch, updatedAt: Date.now() };
    if (emit) this.emitState();
  }

  private emitState(): void {
    if (this.isEmployeeMachine()) return;
    EventBroadcaster.emit('nhanhship:state', {
      status: this.state.status,
      realtime: this.state.realtime,
      updatedAt: this.state.updatedAt,
    });
  }

  private setRealtimeMode(mode: RealtimeMode): void {
    if (this.state.realtime === mode) return;
    this.updateState({ realtime: mode });
  }

  // ─── Startup ───────────────────────────────────────────────────────────────

  /** Called by IntegrationRegistry.initialize(); waits for the app to settle before any network call. */
  startWhenSettled(): void {
    if (this.isEmployeeMachine()) return;
    whenStartupSettled(() => { void this.start(); });
  }

  async start(): Promise<void> {
    if (this.started || this.isEmployeeMachine()) return;
    this.started = true;
    const cfg = this.shipConfig();
    if (!cfg?.credentials?.shipKey) {
      this.updateState({ status: 'not_connected', pages: [], realtime: 'offline' });
      return;
    }
    this.ensureApi();
    this.watchPower();
    try {
      await this.refreshConnection();
    } catch (err: any) {
      Logger.warn(`[NhanhShip] Không đọc được kết nối: ${err?.code || err?.message || err}`);
    }
    if (this.state.status === 'connected' || this.state.status === 'needs_reconnect') this.startRealtime();
  }

  private watchPower(): void {
    if (this.powerWatched) return;
    this.powerWatched = true;
    try {
      powerMonitor.on('resume', () => this.realtime?.resumeNow());
      powerMonitor.on('unlock-screen', () => this.realtime?.resumeNow());
    } catch { /* powerMonitor unavailable in tests */ }
  }

  // ─── Connection status ─────────────────────────────────────────────────────

  async refreshConnection(): Promise<NhanhShipState> {
    if (this.isEmployeeMachine()) return this.getState();
    const api = this.ensureApi();
    try {
      const info = await api.getConnection();
      this.applyConnectionInfo(info);
    } catch (err) {
      this.handleConnectionError(err);
    }
    return this.getState();
  }

  private applyConnectionInfo(info: ShipConnectionInfo): void {
    const status = info.status === 'active'
      ? 'connected'
      : info.status === 'locked'
        ? 'locked'
        : 'needs_reconnect';
    const pages = (info.pages || []).map((page) => this.toPage(page));
    this.updateState({
      status,
      businessId: info.businessId,
      tokenExpiredAt: info.tokenExpiredAt || undefined,
      permissions: info.permissions || [],
      devices: info.devices,
      pages,
      lastError: null,
    });
    if (status === 'connected' || status === 'needs_reconnect') this.startRealtime();
    else this.stopRealtime();
  }

  private toPage(page: NonNullable<ShipConnectionInfo['pages']>[number]): NhanhShipPage {
    const pageId = String(page.pageId || '');
    const accountId = accountIdOfPage(pageId);
    // The account's own channel when it is on this machine: older versions attached WhatsApp / Instagram pages as 'zalo',
    // and saving the page again sends this value back
    const accountChannel = this.accountChannelOf(accountId);
    return {
      pageId,
      accountId,
      channel: accountChannel ? shipChannelOf(accountChannel) : String(page.channel || 'zalo'),
      defaultSenderAddressId: page.defaultSenderAddressId ?? null,
      notifyCustomer: page.notifyCustomer || null,
    };
  }

  private handleConnectionError(err: unknown): void {
    const code = err instanceof NhanhShipError ? String(err.code || '') : '';
    const message = err instanceof Error ? err.message : String(err ?? '');
    if (code === 'INVALID_SHIP_KEY' || code === 'SHIP_KEY_REQUIRED') {
      this.setStateStatus('revoked', { code, message });
      this.stopRealtime();
    } else if (code === 'CONNECTION_LOCKED') {
      this.setStateStatus('locked', { code, message });
      this.stopRealtime();
    } else if (code === 'NEEDS_RECONNECT' || code === 'CONNECTION_DISCONNECTED') {
      this.setStateStatus('needs_reconnect', { code, message });
      this.startRealtime();
    } else {
      this.updateState({ lastError: { code: code || 'NHANH_UNAVAILABLE', message } });
    }
  }

  private setStateStatus(status: NhanhShipState['status'], error?: { code: string; message: string }): void {
    this.updateState({
      status,
      lastError: error || null,
      realtime: status === 'revoked' || status === 'locked' ? 'offline' : this.state.realtime,
    });
  }

  /** Adapter error handling: a connection error also moves the shared state (renderer shows "Kết nối lại"). */
  noteApiError(err: unknown): void {
    if (!(err instanceof NhanhShipError) || this.isEmployeeMachine()) return;
    const code = String(err.code || '');
    if (code === 'INVALID_SHIP_KEY' || code === 'SHIP_KEY_REQUIRED') {
      this.setStateStatus('revoked', { code, message: err.message });
      this.stopRealtime();
    } else if (code === 'CONNECTION_LOCKED') {
      this.setStateStatus('locked', { code, message: err.message });
      this.stopRealtime();
    } else if (code === 'NEEDS_RECONNECT' || code === 'CONNECTION_DISCONNECTED') {
      this.setStateStatus('needs_reconnect', { code, message: err.message });
    }
  }

  // ─── Connect flow ──────────────────────────────────────────────────────────

  async connectStart(): Promise<NhanhShipState> {
    if (this.isEmployeeMachine()) return this.getState();
    const settings = cloudSettings.peek();
    const api = this.ensureApi();
    try {
      const result = await api.connectStart(settings.machineId, settings.machineName);
      this.pending = {
        verifyCode: result.verifyCode,
        pollToken: result.pollToken,
        oauthUrl: result.oauthUrl,
        expiresAt: result.expiresAt,
      };
      this.updateState({ status: 'connecting', connecting: { expiresAt: result.expiresAt }, lastError: null });
      try { await shell.openExternal(result.oauthUrl); } catch { /* no browser */ }
      this.schedulePoll();
    } catch (err) {
      this.handleConnectionError(err);
    }
    return this.getState();
  }

  async connectReopen(): Promise<NhanhShipState> {
    if (this.isEmployeeMachine()) return this.getState();
    const pending = this.pending;
    if (!pending) return this.connectStart();
    if (Date.parse(pending.expiresAt) <= Date.now()) return this.connectStart();
    try { await shell.openExternal(pending.oauthUrl); } catch { /* no browser */ }
    this.updateState({ status: 'connecting', connecting: { expiresAt: pending.expiresAt } });
    this.schedulePoll();
    return this.getState();
  }

  async connectCancel(): Promise<NhanhShipState> {
    if (this.isEmployeeMachine()) return this.getState();
    this.clearPending();
    const status = this.configId && this.shipKey ? 'connected' : 'not_connected';
    this.updateState({ status, connecting: null });
    return this.getState();
  }

  private clearPending(): void {
    if (this.poll.timer) {
      clearTimeout(this.poll.timer);
      this.poll.timer = null;
    }
    this.poll.polling = false;
    this.pending = null;
  }

  private schedulePoll(): void {
    if (this.poll.timer || this.poll.polling) return;
    this.poll.timer = setTimeout(() => {
      this.poll.timer = null;
      void this.pollOnce();
    }, 2_000);
    (this.poll.timer as any).unref?.();
  }

  private async pollOnce(): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    if (Date.parse(pending.expiresAt) <= Date.now()) {
      this.finishConnectFailure('Mã xác nhận đã hết hạn, bấm Kết nối lại');
      return;
    }
    this.poll.polling = true;
    const api = this.ensureApi();
    try {
      const result = await api.connectStatus(pending.verifyCode, pending.pollToken);
      if (result.status === 'pending') {
        this.poll.polling = false;
        this.schedulePoll();
        return;
      }
      if (result.status === 'connected') {
        if (!result.key) {
          this.finishConnectFailure('Mã xác nhận đã dùng, bấm Kết nối lại');
          return;
        }
        await this.finishConnect(result.key, result.businessId, result.connectionId, result.deviceId);
        return;
      }
      this.finishConnectFailure(result.error || 'Kết nối không thành công, bấm Kết nối lại');
    } catch (err) {
      this.poll.polling = false;
      // Network error while polling: retry until expiresAt.
      this.schedulePoll();
      Logger.warn(`[NhanhShip] Hỏi trạng thái kết nối lỗi: ${(err as any)?.code || (err as any)?.message || err}`);
    }
  }

  private finishConnectFailure(message: string): void {
    this.clearPending();
    this.updateState({
      status: 'needs_reconnect',
      connecting: null,
      lastError: { code: 'CONNECT_FAILED', message },
    });
  }

  private async finishConnect(key: string, businessId?: string, connectionId?: string, deviceId?: string): Promise<void> {
    this.clearPending();
    const id = this.anyShipConfigId() || undefined;
    const settings: Record<string, string> = {};
    // A reconnect (token renewed) keeps the hoả tốc location choice; the Google key is kept by the credential merge.
    const previous = id ? IntegrationRegistry.getConfigWithCredentials(id)?.settings : null;
    if (previous?.locationMethod === 'google') settings.locationMethod = 'google';
    if (businessId) settings.businessId = businessId;
    if (connectionId) settings.connectionId = connectionId;
    if (deviceId) settings.deviceId = deviceId;
    IntegrationRegistry.saveConfig({
      id,
      type: NHANH_SHIP_TYPE,
      name: 'Ship Nhanh',
      enabled: true,
      credentials: { shipKey: key },
      settings,
      connectedAt: Date.now(),
    });
    this.shipKey = key;
    this.apiClient?.setShipKey(key);
    this.configId = this.anyShipConfigId();
    this.updateState({ status: 'connected', connecting: null, lastError: null });
    await this.refreshConnection();
    this.startRealtime();
  }

  async disconnect(): Promise<NhanhShipState> {
    if (this.isEmployeeMachine()) return this.getState();
    const api = this.ensureApi();
    try {
      await api.disconnect();
    } catch (err) {
      const code = err instanceof NhanhShipError ? String(err.code || '') : '';
      if (code !== 'INVALID_SHIP_KEY' && code !== 'SHIP_KEY_REQUIRED') {
        Logger.warn(`[NhanhShip] Ngắt kết nối: ${code || (err as any)?.message || err}`);
      }
    }
    this.clearPending();
    this.stopRealtime();
    const id = this.configId || this.anyShipConfigId();
    if (id) {
      try { IntegrationRegistry.deleteConfig(id); } catch { /* already gone */ }
    }
    resetLocalState();
    this.shipKey = '';
    this.apiClient = null;
    this.configId = null;
    this.seq = null;
    this.state = {
      status: 'not_connected',
      isBossMachine: this.isBossMachine(),
      pages: [],
      realtime: 'offline',
      connecting: null,
      lastError: null,
      updatedAt: Date.now(),
    };
    this.emitState();
    return this.getState();
  }

  // ─── Realtime ──────────────────────────────────────────────────────────────

  private startRealtime(): void {
    if (this.isEmployeeMachine()) return;
    if (this.realtime) {
      this.realtime.resumeNow();
      return;
    }
    this.autoNotifier?.resume();
    const api = this.ensureApi();
    this.seq = new RealtimeSeq<ShipWireMessage>(getLastSeq());
    const realtime = new NhanhShipRealtime({
      api,
      getShipKey: () => this.shipKey,
      getLastSeq: () => (this.seq ? this.seq.lastSeq : getLastSeq()),
      onWireMessage: (message) => this.onWireMessage(message),
      onChanges: (result, reason) => this.onChanges(result, reason),
      onMode: (mode) => this.setRealtimeMode(mode),
      onRevoked: () => this.onRevoked(),
      onLocked: () => this.onLocked(),
    });
    this.realtime = realtime;
    void realtime.start();
  }

  private stopRealtime(): void {
    this.autoNotifier?.stop();
    if (this.realtime) {
      this.realtime.stop();
      this.realtime = null;
    }
    this.setRealtimeMode('offline');
  }

  private onRevoked(): void {
    this.setStateStatus('revoked', {
      code: 'INVALID_SHIP_KEY',
      message: 'Kết nối trên máy này đã bị thu hồi. Kết nối lại',
    });
  }

  private onLocked(): void {
    this.setStateStatus('locked', {
      code: 'CONNECTION_LOCKED',
      message: 'Kết nối Ship Nhanh đang bị khoá, liên hệ Deplao',
    });
  }

  private applyReady(message: ShipWireMessage): void {
    const seq = this.seq;
    if (!seq) return;
    if (this.awaitingResyncReady) {
      this.awaitingResyncReady = false;
      if (typeof message.lastSeq === 'number') {
        seq.setLastSeq(message.lastSeq);
        setLastSeq(seq.lastSeq);
      }
    }
    seq.markReady();
    const drained = seq.drain();
    for (const item of drained.ready) this.applyWire(item, false);
  }

  private onWireMessage(message: ShipWireMessage): void {
    if (!this.seq) return;
    if (message.type === 'ready') {
      this.applyReady(message);
      return;
    }
    if (message.type === 'resync') {
      void this.resyncFromLive();
      return;
    }
    if (typeof message.seq !== 'number') return;
    const result = this.seq.push(message);
    const catchUp = this.seq.isCatchingUp;
    for (const item of result.ready) this.applyWire(item, catchUp);
    if (result.ready.length) setLastSeq(this.seq.lastSeq);
    if (result.gap) void this.fillGap();
  }

  private onChanges(result: ShipChangesResult, reason: 'start' | 'poll'): void {
    const seq = this.seq;
    if (!seq) return;
    if (result.resync) {
      void this.resyncFromChanges(result.lastSeq);
      return;
    }
    if (reason === 'start') {
      seq.setLastSeq(result.lastSeq);
      setLastSeq(seq.lastSeq);
      return;
    }
    for (const item of result.items || []) {
      const pushed = seq.push(item);
      const catchUp = seq.isCatchingUp;
      for (const ready of pushed.ready) this.applyWire(ready, catchUp);
    }
    seq.setLastSeq(result.lastSeq);
    const drained = seq.drain();
    for (const item of drained.ready) this.applyWire(item, false);
    setLastSeq(seq.lastSeq);
    if (seq.pendingCount) {
      const skipped = seq.skipGap();
      Logger.warn(`[NhanhShip] /changes còn lỗ seq, nhảy tới ${skipped.jumpedTo}`);
      for (const item of skipped.ready) this.applyWire(item, false);
      setLastSeq(seq.lastSeq);
    }
  }

  private async fillGap(): Promise<void> {
    const seq = this.seq;
    if (!seq || this.fillingGap) return;
    this.fillingGap = true;
    try {
      const result = await this.api().getChanges(seq.lastSeq, 500);
      if (result.resync) {
        await this.resyncFromChanges(result.lastSeq);
        return;
      }
      for (const item of result.items || []) {
        const pushed = seq.push(item);
        for (const ready of pushed.ready) this.applyWire(ready, seq.isCatchingUp);
      }
      seq.setLastSeq(result.lastSeq);
      const drained = seq.drain();
      for (const item of drained.ready) this.applyWire(item, false);
      setLastSeq(seq.lastSeq);
      if (seq.pendingCount) {
        const skipped = seq.skipGap();
        Logger.warn(`[NhanhShip] Lỗ seq không lấp được, nhảy tới ${skipped.jumpedTo}`);
        for (const item of skipped.ready) this.applyWire(item, false);
        setLastSeq(seq.lastSeq);
      }
    } catch (err: any) {
      Logger.warn(`[NhanhShip] Lấy bù /changes lỗi: ${err?.code || err?.message || err}`);
    } finally {
      this.fillingGap = false;
    }
  }

  private async resyncFromLive(): Promise<void> {
    if (this.resyncRunning) return;
    this.resyncRunning = true;
    try {
      await this.reloadUnfinishedOrders();
      this.awaitingResyncReady = true;
      EventBroadcaster.emit('nhanhship:resync', {});
    } finally {
      this.resyncRunning = false;
    }
  }

  private async resyncFromChanges(lastSeqValue: number): Promise<void> {
    if (this.resyncRunning) return;
    this.resyncRunning = true;
    try {
      await this.reloadUnfinishedOrders();
      if (this.seq) {
        this.seq.setLastSeq(lastSeqValue);
        setLastSeq(this.seq.lastSeq);
        this.seq.markReady();
      }
      EventBroadcaster.emit('nhanhship:resync', {});
    } finally {
      this.resyncRunning = false;
    }
  }

  /** Reload every unfinished order (all pages) into the local table (rows of other machines stay untouched). */
  private async reloadUnfinishedOrders(): Promise<void> {
    const api = this.api();
    let cursor: number | string | null | undefined = undefined;
    for (let page = 0; page < 50; page++) {
      let result: { items: any[]; nextCursor?: number | null; hasMore?: boolean };
      try {
        result = await api.listOrders({
          groups: REALTIME_UNFINISHED_GROUPS,
          limit: 200,
          cursor,
        });
      } catch (err: any) {
        Logger.warn(`[NhanhShip] Tải lại đơn lỗi: ${err?.code || err?.message || err}`);
        return;
      }
      const db = this.shipDb();
      for (const item of result.items || []) {
        const before = item.appOrderId
          ? getByAppOrderId(db, item.appOrderId)
          : item.orderCode ? getByOrderCode(db, item.orderCode) : null;
        const updated = applyServerOrder(db, {
          appOrderId: item.appOrderId,
          orderCode: item.orderCode,
          status: item.status,
          statusGroup: item.statusGroup,
          statusName: item.statusName,
          carrierId: item.carrierId,
          serviceId: item.serviceId,
          carrierCode: item.carrierCode,
          codAmount: item.codAmount,
          fees: item.fees,
          updatedAt: item.updatedAt,
        });
        if (updated) {
          // A status that moved while the stream was gone: the notice rules still apply (events > 24 h are dropped).
          this.notifyOrderChanged({
            appOrderId: updated.app_order_id,
            row: updated,
            prevStatusGroup: before?.status_group ?? null,
            updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : undefined,
          });
        }
      }
      if (!result.hasMore) return;
      cursor = result.nextCursor;
      if (cursor === null || cursor === undefined) return;
    }
  }

  // ─── Change application ────────────────────────────────────────────────────

  private applyWire(message: ShipWireMessage, catchUp: boolean): void {
    try {
      if (message.kind === 'order') this.applyOrderWire(message, catchUp);
      else if (message.kind === 'ticket') this.applyTicketWire(message, catchUp);
      else if (message.kind === 'connection') this.applyConnectionWire(message);
    } catch (err: any) {
      Logger.warn(`[NhanhShip] Áp tin đổi lỗi: ${err?.message || err}`);
    }
  }

  private applyOrderWire(message: ShipWireMessage, catchUp: boolean): void {
    if (this.isEmployeeMachine()) return;
    const db = this.shipDb();
    const row = message.appOrderId
      ? getByAppOrderId(db, message.appOrderId)
      : message.orderCode ? getByOrderCode(db, message.orderCode) : null;
    const prevStatusGroup = row?.status_group ?? null;
    const prevTotalFee = row ? feesTotal(parseFees(row.fees_json)) : null;

    const updated = row
      ? applyServerOrder(db, {
        appOrderId: row.app_order_id,
        orderCode: message.orderCode,
        status: message.status,
        statusGroup: message.statusGroup,
        statusName: message.statusName,
        carrierId: message.carrierId,
        serviceId: message.serviceId,
        carrierCode: message.carrierCode,
        codAmount: message.codAmount,
        fees: message.fees,
        updatedAt: message.updatedAt,
      })
      : null;

    const pageId = String(message.pageId || row?.page_id || '');
    const accountId = row?.account_id || (pageId ? accountIdOfPage(pageId) : '');
    if (!accountId) return;
    const page = this.findPageByPageId(pageId) || this.getPageForAccount(accountId);
    let order: ShipOrderView;
    if (updated) order = toShipOrderView(updated);
    else {
      order = serverOnlyView({
        appOrderId: String(message.appOrderId || ''),
        orderCode: message.orderCode ?? null,
        pageId: pageId || page?.pageId || '',
        accountId,
        channel: page?.channel || row?.channel || 'zalo',
        carrierId: message.carrierId ?? null,
        serviceId: message.serviceId ?? null,
        carrierCode: message.carrierCode ?? null,
        status: message.status ?? null,
        statusGroup: message.statusGroup || 'unknown',
        statusName: message.statusName ?? null,
        codAmount: Number(message.codAmount || 0),
        fees: message.fees || {},
        updatedAt: message.updatedAt,
      });
    }

    EventBroadcaster.emit('nhanhship:changed', {
      kind: 'order',
      seq: message.seq,
      accountId,
      pageId: pageId || order.pageId,
      appOrderId: order.appOrderId,
      orderCode: order.orderCode || undefined,
      order,
      prevStatusGroup,
      prevTotalFee,
      catchUp: catchUp || undefined,
    });

    this.notifyOrderChanged({
      appOrderId: order.appOrderId,
      row: updated,
      prevStatusGroup,
      updatedAt: message.updatedAt,
    });
  }

  private applyTicketWire(message: ShipWireMessage, catchUp: boolean): void {
    if (this.isEmployeeMachine()) return;
    const db = this.shipDb();
    const row = message.orderCode ? getByOrderCode(db, message.orderCode) : null;
    const pageId = String(message.pageId || row?.page_id || '');
    // A ticket for an order created outside Deplao (no page id, no row) has no account id: only the
    // shop machine receives it. accountId: '' keeps the relay from sending it to employee machines.
    const accountId = row?.account_id || (pageId ? accountIdOfPage(pageId) : '') || '';
    EventBroadcaster.emit('nhanhship:changed', {
      kind: 'ticket',
      seq: message.seq,
      accountId,
      pageId,
      orderCode: message.orderCode,
      ticket: {
        ticketId: Number(message.ticketId || 0),
        orderCode: String(message.orderCode || ''),
        status: Number(message.status || 0),
        statusName: String(message.statusName || ''),
        answered: !!message.hasAnswer,
      },
      catchUp: catchUp || undefined,
    });
  }

  private applyConnectionWire(message: ShipWireMessage): void {
    if (this.isEmployeeMachine()) return;
    if (message.event === 'device_revoked' || message.event === 'token_expiring') {
      void this.refreshConnection();
    } else if (message.event === 'app_uninstalled') {
      this.setStateStatus('needs_reconnect', {
        code: 'NEEDS_RECONNECT',
        message: 'Kết nối đã hết hạn. Kết nối lại',
      });
    }
  }

  /** Result of an action on this machine (no notification): the renderer still updates the card / list. */
  emitLocalChange(event: ShipChangeEvent): void {
    if (this.isEmployeeMachine()) return;
    EventBroadcaster.emit('nhanhship:changed', { ...event, accountId: event.accountId });
  }

  /** Test / lifecycle: drop the singleton. */
  static __resetForTests(): void {
    NhanhShipService.instance = null;
  }
}

export default NhanhShipService;
