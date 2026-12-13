/**
 * Nhanh Ship (TH-01) shared types: renderer state, order views, realtime events and Deplao server payloads.
 * Pure types only (no electron, no renderer imports).
 */

export type NhanhShipStatus = 'not_connected' | 'connecting' | 'connected' | 'needs_reconnect' | 'revoked' | 'locked';

export interface NhanhShipPage {
  pageId: string;
  accountId: string;
  channel: string;
  defaultSenderAddressId: number | null;
  notifyCustomer: Record<string, string> | null;
}

/** What the renderer sees. Never contains the ship key, poll token, verify code or OAuth URL. */
export interface NhanhShipState {
  status: NhanhShipStatus;
  isBossMachine: boolean;
  businessId?: string;
  tokenExpiredAt?: string;
  daysLeft?: number | null;
  permissions?: string[];
  pages: NhanhShipPage[];
  devices?: number;
  connecting?: { expiresAt: string } | null;
  realtime: 'live' | 'polling' | 'offline';
  lastError?: { code: string; message: string } | null;
  updatedAt: number;
}

export interface ShipFees {
  totalFee?: number;
  shipFee?: number;
  codFee?: number;
  declaredFee?: number;
  shipFeeBy?: 'sender' | 'receiver';
  [k: string]: unknown;
}

export interface ShipReceiver {
  name: string;
  mobile: string;
  address: string;
  locationVer: 'v1' | 'v2';
  provinceId: number;
  districtId?: number | null;
  wardId: number;
  provinceName?: string;
  districtName?: string;
  wardName?: string;
  /** Note sent to the carrier (`receiver.note`); null clears it on an order update. */
  note?: string | null;
  /** Receiver coordinates, needed for same-day (hoả tốc) delivery; kept with the local order for the next one. */
  latitude?: number;
  longitude?: number;
}

export interface ShipHistoryEntry {
  at: number;
  status: number | null;
  statusGroup: string;
  statusName: string | null;
}

export interface ShipOrderLocal {
  threadId: string | null;
  threadType: 0 | 1 | null;
  customerName: string | null;
  receiver: ShipReceiver | null;
  productDetails: string | null;
  sendFailed: boolean;
  lastReason: string | null;
  history: ShipHistoryEntry[];
  notified: Record<string, { by: 'manual' | 'auto'; at: number; error?: string }>;
}

/** Server snapshot (nhanh-ship-api.md order object) + the local part when this machine has it. */
export interface ShipOrderView {
  appOrderId: string;
  orderCode: string | null;
  pageId: string;
  accountId: string;
  channel: string;
  carrierId: number | null;
  serviceId: number | null;
  carrierCode: string | null;
  status: number | null;
  statusGroup: string;
  statusName: string | null;
  codAmount: number;
  fees: ShipFees;
  weight: number | null;
  source: string;
  createdBy: string;
  sentAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
  local: ShipOrderLocal | null;
}

export interface ShipChangeEvent {
  kind: 'order' | 'ticket' | 'local';
  seq?: number;
  /** Required: relayAudience routes the event by it. */
  accountId: string;
  pageId: string;
  appOrderId?: string;
  orderCode?: string;
  order?: ShipOrderView;
  prevStatusGroup?: string | null;
  prevTotalFee?: number | null;
  ticket?: { ticketId: number; orderCode: string; status: number; statusName: string; answered: boolean };
  /** Applied while catching up after app start (batched into "while you were away"). */
  catchUp?: boolean;
}

export interface RateQuote {
  carrierId: number;
  carrierName: string;
  serviceId: number;
  serviceName?: string;
  serviceType?: number;
  logo?: string;
  shipFee: number;
  codFee: number;
  declaredFee: number;
  /** Nhanh `totalFee` (before declaredFee is added). */
  nhanhTotalFee: number;
  /** `quoteTotal` (shipFee + codFee + declaredFee). */
  total: number;
  estimate?: string;
}

// ─── Deplao server payloads (nhanh-ship-api.md) ──────────────────────────────

export interface ShipConnectionInfo {
  businessId: string;
  status: 'active' | 'needs_reconnect' | 'disconnected' | 'locked';
  tokenExpiredAt?: string | null;
  permissions?: string[];
  depotIds?: number[];
  pages?: Array<{
    pageId: string;
    channel: string;
    defaultSenderAddressId?: number | null;
    notifyCustomer?: Record<string, string> | null;
    updatedAt?: string;
  }>;
  devices?: number;
}

export interface ConnectStartResult {
  verifyCode: string;
  pollToken: string;
  oauthUrl: string;
  expiresAt: string;
}

export interface ConnectStatusResult {
  status: 'pending' | 'connected' | 'expired' | 'failed';
  key?: string;
  businessId?: string;
  connectionId?: string;
  deviceId?: string;
  expiresAt?: string;
  error?: string;
}

export interface LocationItem {
  id: number;
  name: string;
  otherName?: string;
}

export interface CarrierService {
  serviceId: number;
  name: string;
  status?: number;
  /** SERVICE_TYPES: 5 instant (hoả tốc), 10 fast, 15 normal. */
  serviceType?: number;
}

export interface CarrierItem {
  carrierId: number;
  name: string;
  status?: number;
  services?: CarrierService[];
}

export interface SenderAddress {
  id: number;
  name: string;
  mobile: string;
  address: string;
  cityIdV1?: number;
  districtIdV1?: number;
  wardIdV1?: number;
  provinceId?: number;
  wardId?: number;
  isDefault?: number;
  longitude?: number;
  latitude?: number;
  /** Set by the app: the warehouse that replaced this one (see `warehouses.ts`); Nhanh still has it active. */
  replacedBy?: number;
  [k: string]: unknown;
}

export interface ShipTicket {
  id: number;
  orderCode: string;
  reason: number;
  reasonName?: string;
  status: number;
  statusName?: string;
  description?: string | null;
  answer?: string | null;
  createdAt?: string;
  updatedAt?: string;
  files?: { createdFiles?: string[]; checkedFiles?: string[] };
  extraContent?: unknown;
}

export interface ShipOrdersSummary {
  byGroup: Record<string, number>;
  total: number;
}

export interface ShipStatsDay {
  day: string;
  created?: number;
  sent?: number;
  delivered?: number;
  failed?: number;
  returning?: number;
  returned?: number;
  cancelled?: number;
  deleted?: number;
  [k: string]: unknown;
}

export interface ShipStats {
  from: string;
  to: string;
  totals: Record<string, number>;
  days: ShipStatsDay[];
  pages?: Array<{ pageId: string; [k: string]: unknown }>;
  carriers?: Array<{ carrierId: number; [k: string]: unknown }>;
}

/** Wire message from `/live` and `items` of `/changes` (payload has no receiver information). */
export interface ShipWireMessage {
  type?: 'change' | 'ready' | 'resync' | 'pong';
  seq?: number;
  kind?: 'order' | 'ticket' | 'connection';
  event?: string;
  createdAt?: string;
  appOrderId?: string;
  orderCode?: string;
  pageId?: string | null;
  status?: number | null;
  statusGroup?: string;
  statusName?: string | null;
  carrierId?: number | null;
  serviceId?: number | null;
  carrierCode?: string | null;
  codAmount?: number;
  fees?: ShipFees;
  updatedAt?: string;
  // ticket
  ticketId?: number;
  reason?: number;
  hasAnswer?: boolean;
  // connection
  devicesRemaining?: number;
  daysLeft?: number;
  // ready
  lastSeq?: number;
}

export interface ShipChangesResult {
  items: ShipWireMessage[];
  lastSeq: number;
  hasMore?: boolean;
  resync?: boolean;
}

/** Params of the adapter `createOrder` action. */
export interface CreateShipOrderParams {
  appOrderId?: string;
  accountId: string;
  threadId?: string | null;
  threadType?: 0 | 1 | null;
  customerName?: string | null;
  senderAddressId: number;
  receiver: ShipReceiver;
  productDetails: string;
  weight: number;
  packageDimensions?: { length: number; width: number; height: number };
  codAmount: number;
  declaredAmount?: number;
  allowTest?: boolean;
  description?: string;
  receiverNote?: string;
  carrierId: number;
  serviceId: number;
  promoCode?: string;
  shipFeeBy: 'sender' | 'receiver';
  expectedTotalFee?: number;
  sendCarrier: boolean;
  /** Same-day (hoả tốc) service: the receiver coordinates go to the carrier (Nhanh requires them for Instant). */
  instant?: boolean;
  /** Where the receiver coordinates came from; 'google' (Geocoding API) ones are not kept on this machine. */
  locationSource?: 'chat' | 'order' | 'link' | 'map' | 'google';
  source?: 'app' | 'workflow' | 'api' | 'plugin' | 'excel';
}

/**
 * How the app finds coordinates for same-day (hoả tốc) delivery: the free tools (in-app map, map links, the location
 * the customer sent) or, on top of them, Google Geocoding with the shop's own API key.
 */
export type ShipLocationMethod = 'free' | 'google';

/** Location settings as the renderer sees them (never the key itself). */
export interface ShipLocationSettingsView {
  method: ShipLocationMethod;
  googleConfigured: boolean;
  /** Last 4 characters of the saved key (boss machine only). */
  googleKeyHint: string | null;
}

/** `findChatLocation` result: a location the customer sent in the conversation. */
export interface ShipChatLocation {
  latitude: number;
  longitude: number;
  /** Place name or address of the pin / link, when it has one. */
  label: string | null;
  via: 'pin' | 'link' | 'coordinates';
  /** Only the map center of a link (no pin). */
  approximate: boolean;
  msgId: string;
  /** Message time (ms). */
  at: number | null;
}

/** Result shape of every adapter action that can fail in a predictable way. */
export interface ShipActionError {
  success: false;
  error: string;
  code?: string;
  httpStatus?: number;
  retryAfter?: number;
  fees?: ShipFees;
  messages?: unknown;
}
