/**
 * shipping_orders: the per-machine copy of orders created on THIS machine (conversation, receiver, history).
 * Orders created on another machine never get a row here; a change message only updates an existing row.
 */
import type {
  ShipFees, ShipHistoryEntry, ShipOrderLocal, ShipOrderView, ShipReceiver,
} from '../../../shared/integrations/nhanhship/types';
import { DELETED_GROUP, statusGroupOf } from '../../../shared/integrations/nhanhship/status';

/** Minimal DB surface: DatabaseService.run / query (tests use node:sqlite behind it). */
export interface ShipDb {
  run(sql: string, params?: any[]): void;
  query<T = any>(sql: string, params?: any[]): T[];
  /** The same read in a worker, for a large conversation. */
  queryAsync?<T = any>(sql: string, params?: any[], lane?: 'open' | 'heavy'): Promise<T[]>;
}

export interface ShipOrderRow {
  app_order_id: string;
  provider: string;
  order_code: string | null;
  account_id: string;
  page_id: string;
  channel: string | null;
  thread_id: string | null;
  thread_type: number | null;
  customer_name: string | null;
  receiver_json: string;
  product_details: string | null;
  status: number | null;
  status_group: string;
  status_name: string | null;
  carrier_id: number | null;
  service_id: number | null;
  carrier_code: string | null;
  cod_amount: number;
  fees_json: string;
  ship_fee_by: string | null;
  sender_address_id: number | null;
  weight: number | null;
  send_failed: number;
  last_reason: string | null;
  history_json: string;
  notified_json: string;
  created_by: string | null;
  source: string;
  delivered_at: number | null;
  created_at: number;
  updated_at: number;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const value = JSON.parse(raw);
    return value === null || value === undefined ? fallback : (value as T);
  } catch {
    return fallback;
  }
}

function isoTimestamp(ms: number | null | undefined): string | null {
  if (!ms) return null;
  const date = new Date(Number(ms));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export interface UpsertCreatingInput {
  appOrderId: string;
  accountId: string;
  pageId: string;
  channel?: string | null;
  threadId?: string | null;
  threadType?: 0 | 1 | null;
  customerName?: string | null;
  receiver?: ShipReceiver | null;
  productDetails?: string | null;
  codAmount?: number;
  fees?: ShipFees | null;
  shipFeeBy?: 'sender' | 'receiver' | null;
  senderAddressId?: number | null;
  weight?: number | null;
  createdBy?: string | null;
  source?: string | null;
  now?: number;
}

/** Writes the local row BEFORE any network call so the conversation link survives an app restart mid-create. */
export function upsertCreating(db: ShipDb, input: UpsertCreatingInput): ShipOrderRow {
  const now = input.now ?? Date.now();
  db.run(
    `INSERT INTO shipping_orders
       (app_order_id, provider, order_code, account_id, page_id, channel, thread_id, thread_type, customer_name,
        receiver_json, product_details, status, status_group, status_name, carrier_id, service_id, carrier_code,
        cod_amount, fees_json, ship_fee_by, sender_address_id, weight, send_failed, last_reason,
        history_json, notified_json, created_by, source, delivered_at, created_at, updated_at)
     VALUES (?, 'nhanhship', NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'creating', NULL, NULL, NULL, NULL,
             ?, ?, ?, ?, ?, 0, NULL, '[]', '{}', ?, ?, NULL, ?, ?)
     ON CONFLICT(app_order_id) DO UPDATE SET
       page_id = excluded.page_id,
       channel = excluded.channel,
       thread_id = COALESCE(excluded.thread_id, shipping_orders.thread_id),
       thread_type = COALESCE(excluded.thread_type, shipping_orders.thread_type),
       customer_name = COALESCE(excluded.customer_name, shipping_orders.customer_name),
       receiver_json = CASE WHEN excluded.receiver_json <> '{}' THEN excluded.receiver_json ELSE shipping_orders.receiver_json END,
       product_details = COALESCE(excluded.product_details, shipping_orders.product_details),
       cod_amount = excluded.cod_amount,
       fees_json = excluded.fees_json,
       ship_fee_by = COALESCE(excluded.ship_fee_by, shipping_orders.ship_fee_by),
       sender_address_id = COALESCE(excluded.sender_address_id, shipping_orders.sender_address_id),
       weight = COALESCE(excluded.weight, shipping_orders.weight),
       updated_at = excluded.updated_at`,
    [
      input.appOrderId,
      input.accountId,
      input.pageId,
      input.channel ?? null,
      input.threadId ?? null,
      input.threadType ?? null,
      input.customerName ?? null,
      input.receiver ? JSON.stringify(input.receiver) : '{}',
      input.productDetails ?? null,
      Number(input.codAmount || 0),
      input.fees ? JSON.stringify(input.fees) : '{}',
      input.shipFeeBy ?? null,
      input.senderAddressId ?? null,
      input.weight ?? null,
      input.createdBy ?? null,
      input.source || 'app',
      now,
      now,
    ],
  );
  return getByAppOrderId(db, input.appOrderId) as ShipOrderRow;
}

export interface ApplyServerOrderInput {
  appOrderId?: string | null;
  orderCode?: string | null;
  status?: number | null;
  statusGroup?: string | null;
  statusName?: string | null;
  carrierId?: number | null;
  serviceId?: number | null;
  carrierCode?: string | null;
  codAmount?: number | null;
  fees?: ShipFees | null;
  weight?: number | null;
  updatedAt?: string | number | null;
}

function updatedMs(value: ShipOrderRow | ShipChangeLikeInput | undefined): number {
  if (!value) return Date.now();
  if (typeof (value as any).updatedAt === 'number') return (value as any).updatedAt;
  const text = (value as any).updatedAt;
  if (typeof text === 'string' && text) {
    const parsed = Date.parse(text);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

type ShipChangeLikeInput = ApplyServerOrderInput;

/**
 * Applies a server order snapshot to the local row. Missing → null (order created elsewhere).
 * A status change appends one history entry; entering `delivered` stamps delivered_at.
 */
export function applyServerOrder(db: ShipDb, input: ApplyServerOrderInput): ShipOrderRow | null {
  const row = input.appOrderId
    ? getByAppOrderId(db, input.appOrderId)
    : input.orderCode ? getByOrderCode(db, input.orderCode) : null;
  if (!row) return null;

  const nextGroup = String(input.statusGroup || statusGroupOf(input.status));
  const at = updatedMs(input);
  const statusChanged = nextGroup !== row.status_group || (input.status !== undefined && input.status !== row.status);
  let history = parseJson<ShipHistoryEntry[]>(row.history_json, []);
  if (statusChanged) {
    history = [...history, {
      at,
      status: input.status ?? null,
      statusGroup: nextGroup,
      statusName: input.statusName ?? null,
    }];
  }
  const deliveredAt = nextGroup === 'delivered' ? (row.delivered_at || at) : row.delivered_at;

  db.run(
    `UPDATE shipping_orders SET
       order_code = COALESCE(?, order_code),
       status = COALESCE(?, status),
       status_group = ?,
       status_name = COALESCE(?, status_name),
       carrier_id = COALESCE(?, carrier_id),
       service_id = COALESCE(?, service_id),
       carrier_code = COALESCE(?, carrier_code),
       cod_amount = COALESCE(?, cod_amount),
       fees_json = COALESCE(?, fees_json),
       weight = COALESCE(?, weight),
       history_json = ?,
       delivered_at = ?,
       updated_at = ?
     WHERE app_order_id = ?`,
    [
      input.orderCode ?? null,
      input.status ?? null,
      nextGroup,
      input.statusName ?? null,
      input.carrierId ?? null,
      input.serviceId ?? null,
      input.carrierCode ?? null,
      input.codAmount ?? null,
      input.fees ? JSON.stringify(input.fees) : null,
      input.weight ?? null,
      JSON.stringify(history),
      deliveredAt,
      at,
      row.app_order_id,
    ],
  );
  return getByAppOrderId(db, row.app_order_id);
}

export function getByAppOrderId(db: ShipDb, appOrderId: string): ShipOrderRow | null {
  if (!appOrderId) return null;
  return db.query<ShipOrderRow>('SELECT * FROM shipping_orders WHERE app_order_id = ?', [appOrderId])[0] || null;
}

export function getByOrderCode(db: ShipDb, orderCode: string): ShipOrderRow | null {
  if (!orderCode) return null;
  return db.query<ShipOrderRow>(
    'SELECT * FROM shipping_orders WHERE order_code = ? ORDER BY updated_at DESC LIMIT 1',
    [orderCode],
  )[0] || null;
}

export function listByThread(db: ShipDb, accountId: string, threadId: string, limit = 20): ShipOrderRow[] {
  return db.query<ShipOrderRow>(
    `SELECT * FROM shipping_orders WHERE account_id = ? AND thread_id = ?
     ORDER BY created_at DESC LIMIT ?`,
    [accountId, threadId, Math.max(1, limit)],
  );
}

/** Groups a conversation's order list leaves out: the app's temporary `creating` row and deleted drafts. */
const CONVERSATION_HIDDEN_GROUPS: readonly string[] = ['creating', DELETED_GROUP];

/**
 * Orders of one conversation on this machine, newest first, with their total ("Đơn của khách" in the quick panel and
 * the count on its toolbar pin). `limit` 0 returns only the total.
 */
export function listConversationOrders(
  db: ShipDb,
  accountId: string,
  threadId: string,
  limit = 50,
): { rows: ShipOrderRow[]; total: number } {
  const hidden = CONVERSATION_HIDDEN_GROUPS.map(() => '?').join(',');
  const where = `account_id = ? AND thread_id = ? AND status_group NOT IN (${hidden})`;
  const params = [String(accountId), String(threadId), ...CONVERSATION_HIDDEN_GROUPS];
  const total = Number(db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM shipping_orders WHERE ${where}`, params)[0]?.n || 0);
  const take = Math.max(0, Math.min(200, Math.floor(Number(limit) || 0)));
  const rows = take && total
    ? db.query<ShipOrderRow>(`SELECT * FROM shipping_orders WHERE ${where} ORDER BY created_at DESC LIMIT ?`, [...params, take])
    : [];
  return { rows, total };
}

/** Receiver of the newest order in the conversation (prefills the create-order form). */
export function lastReceiverForThread(db: ShipDb, accountId: string, threadId: string): ShipReceiver | null {
  const rows = db.query<ShipOrderRow>(
    `SELECT * FROM shipping_orders WHERE account_id = ? AND thread_id = ? AND receiver_json <> '{}'
     ORDER BY created_at DESC LIMIT 5`,
    [accountId, threadId],
  );
  for (const row of rows) {
    const receiver = parseJson<ShipReceiver | null>(row.receiver_json, null);
    if (receiver && receiver.mobile) return receiver;
  }
  return null;
}

export interface SearchLocalOptions {
  accountIds?: readonly string[] | null;
  pageIds?: readonly string[] | null;
  limit?: number;
}

/** Free-text search on this machine: customer name, phone (inside receiver_json) or order code. */
export async function searchLocal(db: ShipDb, q: string, opts: SearchLocalOptions = {}): Promise<ShipOrderRow[]> {
  const needle = String(q || '').trim();
  if (!needle) return [];
  const like = `%${needle}%`;
  const where: string[] = ['(customer_name LIKE ? OR receiver_json LIKE ? OR order_code LIKE ?)'];
  const params: any[] = [like, like, like];
  const accounts = (opts.accountIds || []).filter(Boolean);
  if (accounts.length) {
    where.push(`account_id IN (${accounts.map(() => '?').join(',')})`);
    params.push(...accounts);
  } else if (opts.accountIds) {
    return [];
  }
  const pages = (opts.pageIds || []).filter(Boolean);
  if (pages.length) {
    where.push(`page_id IN (${pages.map(() => '?').join(',')})`);
    params.push(...pages);
  } else if (opts.pageIds) {
    return [];
  }
  params.push(Math.max(1, Math.min(200, opts.limit || 50)));
  const read = (db.queryAsync ?? db.query).bind(db) as typeof db.query;
  return await read<ShipOrderRow>(
    `SELECT * FROM shipping_orders WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT ?`,
    params,
  );
}

export function markNotified(
  db: ShipDb,
  appOrderId: string,
  group: string,
  by: 'manual' | 'auto',
  at: number = Date.now(),
  error?: string,
): ShipOrderRow | null {
  const row = getByAppOrderId(db, appOrderId);
  if (!row) return null;
  const notified = parseJson<Record<string, { by: 'manual' | 'auto'; at: number; error?: string }>>(row.notified_json, {});
  notified[group] = error ? { by, at, error } : { by, at };
  db.run('UPDATE shipping_orders SET notified_json = ? WHERE app_order_id = ?', [JSON.stringify(notified), appOrderId]);
  return getByAppOrderId(db, appOrderId);
}

/** Result of the carrier send: `warning` = draft saved but the carrier did not accept it. */
export function markSendResult(db: ShipDb, appOrderId: string, warning: string | null): ShipOrderRow | null {
  db.run(
    'UPDATE shipping_orders SET send_failed = ?, last_reason = ?, updated_at = ? WHERE app_order_id = ?',
    [warning ? 1 : 0, warning || null, Date.now(), appOrderId],
  );
  return getByAppOrderId(db, appOrderId);
}

export function markSendFailed(db: ShipDb, appOrderId: string, reason: string | null): ShipOrderRow | null {
  return markSendResult(db, appOrderId, reason);
}

/** A failed create call: keep the draft in `creating` and remember why (send_failed stays 0). */
export function markCreateError(db: ShipDb, appOrderId: string, reason: string | null): ShipOrderRow | null {
  db.run(
    'UPDATE shipping_orders SET last_reason = ?, updated_at = ? WHERE app_order_id = ?',
    [reason || null, Date.now(), appOrderId],
  );
  return getByAppOrderId(db, appOrderId);
}

/** Drafts stuck in `creating` (app closed mid-create) older than `olderThanMs`. */
export function deleteStaleCreating(db: ShipDb, olderThanMs: number, now: number = Date.now()): void {
  db.run(
    `DELETE FROM shipping_orders WHERE status_group = 'creating' AND created_at < ?`,
    [now - Math.max(0, olderThanMs)],
  );
}

/** Orders whose carrier send failed and that are still drafts (summary badge). */
export function countSendFailed(db: ShipDb, pageIds?: readonly string[] | null): number {
  const pages = (pageIds || []).filter(Boolean);
  if (pageIds && !pages.length) return 0;
  const where = [`send_failed = 1`, `status_group = 'creating'`];
  const params: any[] = [];
  if (pages.length) {
    where.push(`page_id IN (${pages.map(() => '?').join(',')})`);
    params.push(...pages);
  }
  const row = db.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM shipping_orders WHERE ${where.join(' AND ')}`,
    params,
  )[0];
  return Number(row?.n || 0);
}

export function localPartOf(row: ShipOrderRow): ShipOrderLocal {
  return {
    threadId: row.thread_id,
    threadType: row.thread_type === 1 ? 1 : row.thread_type === 0 ? 0 : null,
    customerName: row.customer_name,
    receiver: parseJson<ShipReceiver | null>(row.receiver_json, null),
    productDetails: row.product_details,
    sendFailed: row.send_failed === 1,
    lastReason: row.last_reason,
    history: parseJson<ShipHistoryEntry[]>(row.history_json, []),
    notified: parseJson<Record<string, { by: 'manual' | 'auto'; at: number; error?: string }>>(row.notified_json, {}),
  };
}

/** Row → renderer view (server fields + the local part). */
export function toShipOrderView(row: ShipOrderRow): ShipOrderView {
  return {
    appOrderId: row.app_order_id,
    orderCode: row.order_code,
    pageId: row.page_id,
    accountId: row.account_id,
    channel: row.channel || 'zalo',
    carrierId: row.carrier_id,
    serviceId: row.service_id,
    carrierCode: row.carrier_code,
    status: row.status,
    statusGroup: row.status_group || 'creating',
    statusName: row.status_name,
    codAmount: Number(row.cod_amount || 0),
    fees: parseJson<ShipFees>(row.fees_json, {}),
    weight: row.weight,
    source: row.source || 'app',
    createdBy: row.created_by || '',
    sentAt: null,
    deliveredAt: isoTimestamp(row.delivered_at),
    createdAt: isoTimestamp(row.created_at) || new Date(row.created_at).toISOString(),
    updatedAt: isoTimestamp(row.updated_at) || new Date(row.updated_at).toISOString(),
    local: localPartOf(row),
  };
}

/** View for an order this machine has no row for (created elsewhere): no conversation, no receiver. */
export function serverOnlyView(input: Partial<ShipOrderView> & { appOrderId: string; accountId: string; pageId: string }): ShipOrderView {
  const now = new Date().toISOString();
  return {
    appOrderId: input.appOrderId,
    orderCode: input.orderCode ?? null,
    pageId: input.pageId,
    accountId: input.accountId,
    channel: input.channel || 'zalo',
    carrierId: input.carrierId ?? null,
    serviceId: input.serviceId ?? null,
    carrierCode: input.carrierCode ?? null,
    status: input.status ?? null,
    statusGroup: input.statusGroup || 'unknown',
    statusName: input.statusName ?? null,
    codAmount: Number(input.codAmount || 0),
    fees: input.fees || {},
    weight: input.weight ?? null,
    source: input.source || 'app',
    createdBy: input.createdBy || '',
    sentAt: input.sentAt ?? null,
    deliveredAt: input.deliveredAt ?? null,
    createdAt: input.createdAt || now,
    updatedAt: input.updatedAt || now,
    local: null,
  };
}
