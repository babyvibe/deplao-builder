/**
 * Ship Nhanh data for the renderer: connection state, catalog cache, order cache and "cần xử lý" counts.
 * Realtime events arrive through useNhanhShipEvents (nhanhship:changed → applyChange).
 */
import { create } from 'zustand';
import {
  isShipConnectionErrorCode,
  setShipConnectionErrorListener,
  shipCall,
  shipConnectCancel,
  shipConnectReopen,
  shipConnectStart,
  shipDisconnect,
  shipState,
  type ShipCallError,
  type ShipStateResult,
} from '@/lib/integrations/nhanhship/api';
import type {
  CarrierItem,
  LocationItem,
  NhanhShipState,
  SenderAddress,
  ShipChangeEvent,
  ShipLocationMethod,
  ShipLocationSettingsView,
  ShipOrderView,
} from '../../../shared/integrations/nhanhship/types';
import { normalizeCarrier, normalizeSenderAddress } from '../../../shared/integrations/nhanhship/instant';

export interface NhanhShipAttention {
  failed: number;
  returning: number;
  /** Local drafts the carrier refused (send_failed = 1). */
  sendFailed: number;
  /** Answered tickets not looked at on this machine. */
  ticketAnswers: number;
}

export interface ShipActionResult {
  ok: boolean;
  state?: NhanhShipState;
  error?: string;
}

interface OrdersSummaryResult {
  byGroup: Record<string, number>;
  total: number;
  sendFailed: number;
}

/** `saveLocationSettings` body: `googleApiKey: null` removes the key (and turns Google off). */
export interface ShipLocationSettingsPatch {
  method?: ShipLocationMethod;
  googleApiKey?: string | null;
  /** Re-check the saved key with one Google request. */
  test?: boolean;
}

export type ShipLocationSettingsSaveResult =
  | { ok: true; settings: ShipLocationSettingsView; tested: boolean }
  | { ok: false; code: string; message: string };

/** `addSenderAddress` fields (both address id sets, optional location / default). */
export interface SenderAddressFields {
  name: string;
  mobile: string;
  address: string;
  cityIdV1: number;
  districtIdV1: number;
  wardIdV1: number;
  provinceId: number;
  wardId: number;
  latitude?: number;
  longitude?: number;
  isDefault?: boolean;
}

/** A warehouse edit: the new warehouse and how many pages moved onto it (or did not), or why it failed. */
export interface ReplaceSenderAddressResult {
  ok: boolean;
  address: SenderAddress | null;
  moved: number;
  failed: number;
  message: string;
}

interface NhanhShipStore {
  state: NhanhShipState | null;
  lastError: string | null;

  // Catalog cache (loaded on demand by the form / address picker).
  carriers: CarrierItem[];
  provinces: LocationItem[];
  districtsByProvince: Record<number, LocationItem[]>;
  wardsByProvince: Record<number, LocationItem[]>;
  senderAddresses: SenderAddress[];
  /** How coordinates for same-day (hoả tốc) delivery are found; null until loaded. */
  locationSettings: ShipLocationSettingsView | null;

  /** Orders by appOrderId; events merge into the cached copy (a wire message has fewer fields). */
  orders: Record<string, ShipOrderView>;
  orderCodeIndex: Record<string, string>;

  attention: NhanhShipAttention;
  /** localStorage per machine: a key per answered ticket the user has not looked at yet. */
  unseenTicketAnswers: string[];

  refresh: () => Promise<NhanhShipState | null>;
  /** Coalesce bursty `nhanhship:state` signals into one getState (default 1 s). */
  scheduleRefresh: (delayMs?: number) => void;
  connectStart: () => Promise<ShipActionResult>;
  connectReopen: () => Promise<ShipActionResult>;
  connectCancel: () => Promise<ShipActionResult>;
  disconnect: () => Promise<ShipActionResult>;

  loadCarriers: (force?: boolean) => Promise<CarrierItem[]>;
  loadProvinces: (force?: boolean) => Promise<LocationItem[]>;
  loadDistricts: (provinceId: number, force?: boolean) => Promise<LocationItem[]>;
  loadWards: (provinceId: number, force?: boolean) => Promise<LocationItem[]>;
  loadSenderAddresses: (force?: boolean) => Promise<SenderAddress[]>;
  /**
   * Boss machine only. Nhanh cannot edit a warehouse: this adds `fields` as a new one, hides warehouse `replaceId`
   * and moves its pages, then reloads the list and the pages.
   */
  replaceSenderAddress: (replaceId: number, fields: SenderAddressFields) => Promise<ReplaceSenderAddressResult>;
  loadLocationSettings: (force?: boolean) => Promise<ShipLocationSettingsView | null>;
  /** Boss machine only (the adapter refuses it for employees). */
  saveLocationSettings: (patch: ShipLocationSettingsPatch) => Promise<ShipLocationSettingsSaveResult>;

  upsertOrders: (list: ShipOrderView[]) => void;
  applyChange: (evt: ShipChangeEvent) => void;
  /** Load one order from this machine (chat card); concurrent calls share one request. */
  loadLocalOrder: (appOrderId: string) => Promise<ShipOrderView | null>;

  refreshAttention: (force?: boolean) => Promise<void>;
  clearTicketAnswers: () => void;
  /** Server asked for a reload: drop the order cache, then read state / counts again. */
  resync: () => Promise<void>;
}

const UNSEEN_TICKETS_KEY = 'nhanhship_unseen_ticket_answers';
const ATTENTION_MIN_INTERVAL_MS = 10_000;

function loadUnseenTicketAnswers(): string[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const parsed = JSON.parse(localStorage.getItem(UNSEEN_TICKETS_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function persistUnseenTicketAnswers(keys: string[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(UNSEEN_TICKETS_KEY, JSON.stringify(keys));
  } catch {}
}

/**
 * Incoming order (wire message / list row) over the cached copy.
 * Fields the wire never carries (createdAt, source, weight, local…) must not wipe the cached value.
 */
export function mergeShipOrderView(base: ShipOrderView | undefined, next: ShipOrderView): ShipOrderView {
  if (!base) return next;
  const merged: ShipOrderView = { ...base, ...next };
  merged.createdAt = next.createdAt || base.createdAt;
  merged.source = next.source || base.source;
  merged.createdBy = next.createdBy || base.createdBy;
  merged.updatedAt = next.updatedAt || base.updatedAt;
  merged.sentAt = next.sentAt ?? base.sentAt;
  merged.deliveredAt = next.deliveredAt ?? base.deliveredAt;
  merged.weight = next.weight ?? base.weight;
  merged.orderCode = next.orderCode ?? base.orderCode;
  merged.status = next.status ?? base.status;
  merged.statusName = next.statusName ?? base.statusName;
  merged.statusGroup = next.statusGroup && (next.statusGroup !== 'unknown' || !base.statusGroup)
    ? next.statusGroup
    : base.statusGroup;
  merged.accountId = next.accountId || base.accountId;
  merged.pageId = next.pageId || base.pageId;
  merged.channel = next.channel || base.channel;
  merged.fees = { ...(base.fees || {}), ...(next.fees || {}) };
  merged.local = next.local ?? base.local;
  return merged;
}

function mergeIntoCache(
  orders: Record<string, ShipOrderView>,
  orderCodeIndex: Record<string, string>,
  incoming: ShipOrderView,
): { orders: Record<string, ShipOrderView>; orderCodeIndex: Record<string, string> } | null {
  const appOrderId = String(incoming?.appOrderId || '');
  if (!appOrderId) return null;
  const existing = orders[appOrderId];
  const merged = mergeShipOrderView(existing, { ...incoming, appOrderId });

  const nextOrders = { ...orders, [appOrderId]: merged };
  const nextIndex = { ...orderCodeIndex };
  if (existing?.orderCode && existing.orderCode !== merged.orderCode && nextIndex[existing.orderCode] === appOrderId) {
    delete nextIndex[existing.orderCode];
  }
  if (merged.orderCode) nextIndex[merged.orderCode] = appOrderId;
  return { orders: nextOrders, orderCodeIndex: nextIndex };
}

let refreshPromise: Promise<NhanhShipState | null> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let lastFocusRefreshAt = 0;
let attentionPromise: Promise<void> | null = null;
let lastAttentionAt = 0;
let autoRefreshInstalled = false;
const localOrderLoads = new Map<string, Promise<ShipOrderView | null>>();
const localOrderChecked = new Set<string>();
let locationSettingsPromise: Promise<ShipLocationSettingsView | null> | null = null;

export const useNhanhShipStore = create<NhanhShipStore>((set, get) => {
  const runStateAction = async (run: () => Promise<ShipStateResult>): Promise<ShipActionResult> => {
    const res = await run();
    if (res?.success && res.state) {
      set({ state: res.state, lastError: null });
      void get().refreshAttention(true);
      return { ok: true, state: res.state };
    }
    if (res?.error) set({ lastError: res.error });
    return { ok: false, state: get().state ?? undefined, error: res?.error };
  };

  const unseen = loadUnseenTicketAnswers();

  return {
    state: null,
    lastError: null,

    carriers: [],
    provinces: [],
    districtsByProvince: {},
    wardsByProvince: {},
    senderAddresses: [],
    locationSettings: null,

    orders: {},
    orderCodeIndex: {},

    attention: { failed: 0, returning: 0, sendFailed: 0, ticketAnswers: unseen.length },
    unseenTicketAnswers: unseen,

    refresh: async () => {
      if (refreshPromise) return refreshPromise;
      refreshPromise = (async () => {
        const res = await shipState();
        if (res?.success && res.state) {
          set({ state: res.state, lastError: null });
          return res.state;
        }
        // A read failure keeps the state currently shown (a temporary network drop is not "disconnected").
        if (res?.error) set({ lastError: res.error });
        return get().state;
      })().finally(() => {
        refreshPromise = null;
      });
      return refreshPromise;
    },

    scheduleRefresh: (delayMs = 1000) => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void get().refresh();
      }, Math.max(0, delayMs));
    },

    connectStart: () => runStateAction(shipConnectStart),
    connectReopen: () => runStateAction(shipConnectReopen),
    connectCancel: () => runStateAction(shipConnectCancel),

    disconnect: async () => {
      const result = await runStateAction(shipDisconnect);
      if (result.ok) {
        localOrderChecked.clear();
        localOrderLoads.clear();
        set({
          orders: {},
          orderCodeIndex: {},
          attention: {
            failed: 0,
            returning: 0,
            sendFailed: 0,
            ticketAnswers: get().unseenTicketAnswers.length,
          },
        });
      }
      return result;
    },

    loadCarriers: async (force = false) => {
      if (!force && get().carriers.length) return get().carriers;
      const res = await shipCall<{ items: unknown[] }>('getCarriers', {});
      // carrier/list uses `id` / `type`; the app reads carrierId / serviceId / serviceType.
      if (res.ok && Array.isArray(res.data?.items)) set({ carriers: res.data.items.map(normalizeCarrier) });
      return get().carriers;
    },

    loadProvinces: async (force = false) => {
      if (!force && get().provinces.length) return get().provinces;
      const res = await shipCall<{ items: LocationItem[] }>('getProvinces', { version: 'v2' });
      if (res.ok && Array.isArray(res.data?.items)) set({ provinces: res.data.items });
      return get().provinces;
    },

    loadDistricts: async (provinceId, force = false) => {
      const key = Number(provinceId || 0);
      if (!key) return [];
      if (!force && get().districtsByProvince[key]) return get().districtsByProvince[key];
      const res = await shipCall<{ items: LocationItem[] }>('getDistricts', { provinceId: key });
      if (res.ok && Array.isArray(res.data?.items)) {
        set(state => ({ districtsByProvince: { ...state.districtsByProvince, [key]: res.data.items } }));
      }
      return get().districtsByProvince[key] || [];
    },

    loadWards: async (provinceId, force = false) => {
      const key = Number(provinceId || 0);
      if (!key) return [];
      if (!force && get().wardsByProvince[key]) return get().wardsByProvince[key];
      const res = await shipCall<{ items: LocationItem[] }>('getWards', { provinceId: key });
      if (res.ok && Array.isArray(res.data?.items)) {
        set(state => ({ wardsByProvince: { ...state.wardsByProvince, [key]: res.data.items } }));
      }
      return get().wardsByProvince[key] || [];
    },

    loadSenderAddresses: async (force = false) => {
      if (!force && get().senderAddresses.length) return get().senderAddresses;
      const res = await shipCall<{ items: unknown[] }>('getSenderAddresses', {});
      if (res.ok && Array.isArray(res.data?.items)) {
        set({ senderAddresses: res.data.items.map(normalizeSenderAddress) });
      }
      return get().senderAddresses;
    },

    replaceSenderAddress: async (replaceId, fields) => {
      const res = await shipCall<{ address: unknown; moved?: number; failed?: number }>('replaceSenderAddress', {
        ...fields,
        replaceId,
      });
      if (!res.ok) {
        const message = (res as { ok: false; error: ShipCallError }).error.message;
        return { ok: false, address: null, moved: 0, failed: 0, message };
      }
      await get().loadSenderAddresses(true);
      if (res.data?.moved || res.data?.failed) await get().refresh();
      return {
        ok: true,
        address: normalizeSenderAddress(res.data?.address),
        moved: Number(res.data?.moved) || 0,
        failed: Number(res.data?.failed) || 0,
        message: '',
      };
    },

    loadLocationSettings: (force = false) => {
      if (!force && get().locationSettings) return Promise.resolve(get().locationSettings);
      if (locationSettingsPromise) return locationSettingsPromise;
      locationSettingsPromise = (async () => {
        const res = await shipCall<{ settings: ShipLocationSettingsView }>('getLocationSettings', {});
        // A read failure keeps what is shown (free tools still work without it).
        if (res.ok && res.data?.settings) set({ locationSettings: res.data.settings });
        return get().locationSettings;
      })().finally(() => {
        locationSettingsPromise = null;
      });
      return locationSettingsPromise;
    },

    saveLocationSettings: async (patch) => {
      const res = await shipCall<{ settings: ShipLocationSettingsView; tested?: boolean }>('saveLocationSettings', {
        ...patch,
      });
      if (!res.ok) {
        const failure = (res as { ok: false; error: { code: string; message: string } }).error;
        return { ok: false, code: failure.code, message: failure.message };
      }
      if (res.data?.settings) set({ locationSettings: res.data.settings });
      return { ok: true, settings: res.data.settings, tested: !!res.data.tested };
    },

    upsertOrders: (list) => set(state => {
      if (!Array.isArray(list) || !list.length) return state;
      let orders = state.orders;
      let orderCodeIndex = state.orderCodeIndex;
      let changed = false;
      for (const order of list) {
        const next = mergeIntoCache(orders, orderCodeIndex, order);
        if (!next) continue;
        orders = next.orders;
        orderCodeIndex = next.orderCodeIndex;
        changed = true;
      }
      return changed ? { orders, orderCodeIndex } : state;
    }),

    applyChange: (evt) => {
      if (!evt) return;
      if (evt.kind === 'ticket') {
        const key = String(evt.ticket?.ticketId ?? evt.ticket?.orderCode ?? '');
        if (evt.ticket?.answered && key && !get().unseenTicketAnswers.includes(key)) {
          const next = [...get().unseenTicketAnswers, key];
          persistUnseenTicketAnswers(next);
          set(state => ({
            unseenTicketAnswers: next,
            attention: { ...state.attention, ticketAnswers: next.length },
          }));
        }
        return;
      }
      if (!evt.order?.appOrderId) return;
      set(state => mergeIntoCache(state.orders, state.orderCodeIndex, evt.order!) ?? state);
      // An order that just failed / started returning changes the "cần xử lý" counts (coalesced to 1 / 10 s).
      void get().refreshAttention();
    },

    loadLocalOrder: (appOrderId) => {
      const id = String(appOrderId || '');
      if (!id) return Promise.resolve(null);
      const cached = get().orders[id];
      if (cached?.local || localOrderChecked.has(id)) return Promise.resolve(cached ?? null);
      const inflight = localOrderLoads.get(id);
      if (inflight) return inflight;

      const request = (async () => {
        const res = await shipCall<{ order: ShipOrderView | null }>('getLocalOrder', { appOrderId: id });
        localOrderChecked.add(id);
        if (!res.ok || !res.data?.order) return get().orders[id] ?? null;
        set(state => mergeIntoCache(state.orders, state.orderCodeIndex, res.data.order!) ?? state);
        return get().orders[id] ?? res.data.order;
      })().finally(() => {
        localOrderLoads.delete(id);
      });
      localOrderLoads.set(id, request);
      return request;
    },

    refreshAttention: async (force = false) => {
      if (attentionPromise) return attentionPromise;
      const now = Date.now();
      if (!force && now - lastAttentionAt < ATTENTION_MIN_INTERVAL_MS) return;
      lastAttentionAt = now;
      attentionPromise = (async () => {
        const res = await shipCall<OrdersSummaryResult>('getOrdersSummary', {});
        if (!res.ok) return; // read failure: keep the counts currently shown
        const byGroup = res.data?.byGroup || {};
        const ticketAnswers = get().unseenTicketAnswers.length;
        set({
          attention: {
            failed: Number(byGroup.failed || 0),
            returning: Number(byGroup.returning || 0),
            sendFailed: Number(res.data?.sendFailed || 0),
            ticketAnswers,
          },
        });
      })().finally(() => {
        attentionPromise = null;
      });
      return attentionPromise;
    },

    clearTicketAnswers: () => {
      persistUnseenTicketAnswers([]);
      set(state => ({ unseenTicketAnswers: [], attention: { ...state.attention, ticketAnswers: 0 } }));
    },

    resync: async () => {
      localOrderChecked.clear();
      localOrderLoads.clear();
      set({ orders: {}, orderCodeIndex: {} });
      await get().refresh();
      await get().refreshAttention(true);
    },
  };
});

/**
 * App open + window focus (at most once per minute): re-read the connection state.
 * Installed once by useNhanhShipEvents.
 */
export function installNhanhShipAutoRefresh(): void {
  if (typeof window !== 'undefined' && !autoRefreshInstalled) {
    autoRefreshInstalled = true;
    window.addEventListener('focus', () => {
      const now = Date.now();
      if (now - lastFocusRefreshAt < 60_000) return;
      lastFocusRefreshAt = now;
      void useNhanhShipStore.getState().refresh();
      void useNhanhShipStore.getState().refreshAttention();
    });
  }
  void useNhanhShipStore.getState().refresh();
}

// A read / action that reports the connection is gone (revoked, locked, expired, shop disconnected) refreshes the state.
setShipConnectionErrorListener(code => {
  if (!isShipConnectionErrorCode(code)) return;
  void useNhanhShipStore.getState().refresh();
});

/** Test helper: drop module-level timers / in-flight promises (the store instance stays). */
export function __resetNhanhShipForTests(): void {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  refreshPromise = null;
  attentionPromise = null;
  lastFocusRefreshAt = 0;
  lastAttentionAt = 0;
  autoRefreshInstalled = false;
  localOrderLoads.clear();
  localOrderChecked.clear();
  locationSettingsPromise = null;
}
