/**
 * NhanhShipApi: every call to the Deplao Ship Nhanh server (nhanh-ship-api.md).
 * The app holds no Nhanh token; each request carries `x-api-key` and, once connected, `x-ship-key`.
 * Logs are written by the caller; this class never logs a body (it may contain receiver data).
 */
import {
  DEPLAO_PUBLIC_API_KEY, NHANH_SHIP_API_BASE, NHANH_SHIP_HTTP_TIMEOUT_MS,
} from '../../../shared/integrations/nhanhship/constants';
import type {
  ConnectStartResult, ConnectStatusResult, LocationItem, CarrierItem, SenderAddress, ShipChangesResult,
  ShipConnectionInfo, ShipFees, ShipOrdersSummary, ShipStats, ShipTicket,
} from '../../../shared/integrations/nhanhship/types';
import { tr } from '../../../shared/i18n';

export class NhanhShipError extends Error {
  httpStatus?: number;
  code?: string;
  messages?: unknown;
  retryAfter?: number;
  data?: unknown;
  fees?: ShipFees;

  constructor(message: string, init: {
    httpStatus?: number; code?: string; messages?: unknown; retryAfter?: number; data?: unknown; fees?: ShipFees;
  } = {}) {
    super(message);
    this.name = 'NhanhShipError';
    this.httpStatus = init.httpStatus;
    this.code = init.code;
    this.messages = init.messages;
    this.retryAfter = init.retryAfter;
    this.data = init.data;
    this.fees = init.fees;
  }
}

export interface ShipApiPage {
  pageId: string;
  channel: string;
  defaultSenderAddressId?: number | null;
  notifyCustomer?: Record<string, string> | null;
  updatedAt?: string;
}

export interface ShipTicketCreateResult {
  ticketId: number;
  orderCode: string;
  reason: number;
  reasonName?: string;
  status: number;
  statusName?: string;
  imageUrls?: string[];
  errors?: unknown[];
}

export interface NhanhShipApiOptions {
  apiKey?: string;
  shipKey?: string | null;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

type QueryParams = Record<string, unknown>;

function queryString(params?: QueryParams): string {
  if (!params) return '';
  const search = new URLSearchParams();
  for (const [key, raw] of Object.entries(params)) {
    if (raw === undefined || raw === null || raw === '') continue;
    search.set(key, Array.isArray(raw) ? raw.map(String).join(',') : String(raw));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export class NhanhShipApi {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private shipKey: string;
  readonly liveUrl: string;

  constructor(opts: NhanhShipApiOptions = {}, liveUrl?: string) {
    this.apiKey = opts.apiKey || DEPLAO_PUBLIC_API_KEY;
    this.baseUrl = (opts.baseUrl || NHANH_SHIP_API_BASE).replace(/\/+$/, '');
    this.timeoutMs = opts.timeoutMs ?? NHANH_SHIP_HTTP_TIMEOUT_MS;
    this.fetchImpl = opts.fetchImpl || (globalThis.fetch as typeof fetch);
    this.shipKey = String(opts.shipKey || '');
    this.liveUrl = liveUrl || 'wss://deplaoapp.com/api/nhanh-ship/live';
  }

  setShipKey(key: string | null | undefined): void {
    this.shipKey = String(key || '');
  }

  hasShipKey(): boolean {
    return !!this.shipKey;
  }

  getApiKey(): string {
    return this.apiKey;
  }

  private async request<T>(
    method: string,
    path: string,
    opts: { body?: unknown; raw?: Uint8Array; mime?: string; query?: QueryParams; withShipKey?: boolean } = {},
  ): Promise<T> {
    const url = this.baseUrl + path + queryString(opts.query);
    const headers: Record<string, string> = { 'x-api-key': this.apiKey };
    if (opts.withShipKey !== false && this.shipKey) headers['x-ship-key'] = this.shipKey;
    let body: any;
    if (opts.raw) {
      headers['content-type'] = opts.mime || 'application/octet-stream';
      body = opts.raw;
    } else if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(url, { method, headers, body, signal: controller.signal });
    } catch {
      throw new NhanhShipError(tr('Không gọi được Ship Nhanh, thử lại sau'), { code: 'NHANH_UNAVAILABLE' });
    } finally {
      clearTimeout(timer);
    }

    let payload: any = null;
    try {
      const text = await response.text();
      payload = text ? JSON.parse(text) : null;
    } catch {
      throw new NhanhShipError(tr('Không gọi được Ship Nhanh, thử lại sau'), {
        code: 'NHANH_UNAVAILABLE',
        httpStatus: response.status,
      });
    }

    if (!response.ok || !payload || payload.success === false) {
      const code = String(payload?.code || (response.ok ? '' : `HTTP_${response.status}`));
      const data = payload?.data;
      const fees = code === 'ERR_CARRIER_RATE'
        ? (data?.fees || payload?.fees)
        : undefined;
      throw new NhanhShipError(
        String(payload?.message || tr('Thao tác Ship Nhanh thất bại')),
        {
          httpStatus: response.status,
          code: code || undefined,
          messages: payload?.messages,
          retryAfter: typeof payload?.retryAfter === 'number' ? payload.retryAfter : undefined,
          data,
          fees,
        },
      );
    }

    return (payload.data ?? {}) as T;
  }

  // ─── Connection ────────────────────────────────────────────────────────────

  connectStart(machineId: string, deviceName: string): Promise<ConnectStartResult> {
    return this.request('POST', '/connect/start', {
      body: { machineId, deviceName },
      withShipKey: false,
    });
  }

  connectStatus(verifyCode: string, pollToken: string): Promise<ConnectStatusResult> {
    return this.request('POST', '/connect/status', {
      body: { verifyCode, pollToken },
      withShipKey: false,
    });
  }

  getConnection(): Promise<ShipConnectionInfo> {
    return this.request('GET', '/connection');
  }

  disconnect(): Promise<{ disconnected: boolean; devicesRemaining?: number; tokenRemoved?: boolean }> {
    return this.request('POST', '/disconnect', { body: {} });
  }

  // ─── Pages ─────────────────────────────────────────────────────────────────

  getPages(): Promise<{ items: ShipApiPage[] }> {
    return this.request('GET', '/pages');
  }

  putPage(pageId: string, body: { channel: string; defaultSenderAddressId?: number | null; notifyCustomer?: Record<string, string> | null }): Promise<ShipApiPage> {
    return this.request('PUT', `/pages/${encodeURIComponent(pageId)}`, { body });
  }

  deletePage(pageId: string): Promise<{ deleted: boolean; pageId?: string }> {
    return this.request('DELETE', `/pages/${encodeURIComponent(pageId)}`);
  }

  // ─── Catalog ───────────────────────────────────────────────────────────────

  getLocations(params: { version?: string; type?: string; parentId?: number | string }): Promise<{
    version?: string; type?: string; parentId?: number; items: LocationItem[];
  }> {
    return this.request('GET', '/locations', { query: params });
  }

  getCarriers(): Promise<{ items: CarrierItem[] }> {
    return this.request('GET', '/carriers');
  }

  getSenderAddresses(): Promise<{ items: SenderAddress[]; next?: unknown }> {
    return this.request('GET', '/sender-addresses');
  }

  addSenderAddress(body: Record<string, unknown>): Promise<{ address: SenderAddress; duplicate?: boolean }> {
    return this.request('POST', '/sender-addresses', { body });
  }

  // ─── Rate ──────────────────────────────────────────────────────────────────

  rate(pageId: string, request: Record<string, unknown>): Promise<{ items: any[]; count?: number }> {
    return this.request('POST', '/rate', { body: { pageId, request } });
  }

  // ─── Orders ────────────────────────────────────────────────────────────────

  createOrder(body: Record<string, unknown>): Promise<{ order: any; warning?: string | null; reused?: boolean }> {
    return this.request('POST', '/orders', { body });
  }

  listOrders(query: QueryParams): Promise<{ items: any[]; nextCursor?: number | null; hasMore?: boolean }> {
    return this.request('GET', '/orders', { query });
  }

  getOrdersSummary(query: QueryParams): Promise<ShipOrdersSummary> {
    return this.request('GET', '/orders/summary', { query });
  }

  getOrder(orderCode: string): Promise<{ order: any; refreshed?: boolean; createdAtWindow?: unknown }> {
    return this.request('GET', `/orders/${encodeURIComponent(orderCode)}`);
  }

  updateOrder(orderCode: string, request: Record<string, unknown>): Promise<{ order: any }> {
    return this.request('PATCH', `/orders/${encodeURIComponent(orderCode)}`, { body: { request } });
  }

  sendOrder(orderCode: string): Promise<{ order: any }> {
    return this.request('POST', `/orders/${encodeURIComponent(orderCode)}/send`, { body: {} });
  }

  cancelOrder(orderCode: string, cancelReason?: string): Promise<{ order: any; cancelResult?: string }> {
    const body: Record<string, unknown> = {};
    if (cancelReason) body.cancelReason = cancelReason;
    return this.request('POST', `/orders/${encodeURIComponent(orderCode)}/cancel`, { body });
  }

  deleteOrder(orderCode: string): Promise<{ order: any; deleted?: boolean }> {
    return this.request('DELETE', `/orders/${encodeURIComponent(orderCode)}`);
  }

  // ─── Stats / tickets / changes ─────────────────────────────────────────────

  getStats(query: QueryParams): Promise<ShipStats> {
    return this.request('GET', '/stats', { query });
  }

  listTickets(query: QueryParams): Promise<{ items: ShipTicket[] }> {
    return this.request('GET', '/tickets', { query });
  }

  createTicket(body: Record<string, unknown>): Promise<ShipTicketCreateResult> {
    return this.request('POST', '/tickets', { body });
  }

  uploadTicketImage(bytes: Uint8Array, mime: string): Promise<{ name: string; url: string }> {
    return this.request('POST', '/tickets/images', { raw: bytes, mime });
  }

  getChanges(since: number, limit?: number): Promise<ShipChangesResult> {
    return this.request('GET', '/changes', { query: { since, limit } });
  }
}

export default NhanhShipApi;
