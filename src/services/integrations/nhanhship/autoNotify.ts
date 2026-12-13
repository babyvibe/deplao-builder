/**
 * Automatic customer notice of Ship Nhanh orders.
 *
 * When an order changes status group and the page switched "Tự gửi" on for that group, the same text the manual
 * "Gửi cho khách" button builds is sent into the order's conversation. Rules: one notice per order and group (manual
 * or auto), 1-1 conversations only, events older than 24 h ignored, events of one order are batched (3 s after the
 * last one, only the current group is sent), nothing runs before the app has settled, an offline account is retried
 * every 30 s for up to 10 minutes, sends go through the per-account send queue.
 * All collaborators are passed in so the sender can be tested without network or database.
 */
import { tr } from '../../../shared/i18n';
import { buildShipNotice, shipNoticeCustomerName } from '../../../shared/integrations/nhanhship/notice';
import { SHIP_TEMPLATE_GROUPS, shipNotifySwitches } from '../../../shared/integrations/nhanhship/templates';
import type { NhanhShipPage, ShipChangeEvent, ShipOrderView } from '../../../shared/integrations/nhanhship/types';
import { toShipOrderView, type ShipOrderRow } from './shippingOrdersRepo';

export const AUTO_NOTIFY_MAX_AGE_MS = 24 * 3_600_000;
export const AUTO_NOTIFY_DEBOUNCE_MS = 3_000;
export const AUTO_NOTIFY_RETRY_MS = 30_000;
export const AUTO_NOTIFY_RETRY_LIMIT_MS = 10 * 60_000;
export const AUTO_NOTIFY_QUEUE_MIN_MS = 5_000;
export const AUTO_NOTIFY_QUEUE_MAX_MS = 10_000;

export interface AutoNotifyDeps {
  getRow(appOrderId: string): ShipOrderRow | null;
  getPage(pageId: string, accountId: string): NhanhShipPage | null;
  /** Carrier display name; '' when unknown (the notice then falls back to the carrier code). */
  carrierName(carrierId: number | null): Promise<string>;
  /** Display name of the conversation, used when the order has no customer name. */
  conversationName(accountId: string, threadId: string): string;
  /** Name of the chat account (the page); '' when unknown. */
  pageName(accountId: string): Promise<string>;
  isOnline(accountId: string): Promise<boolean>;
  /** Sends one text into a 1-1 conversation; throws on failure. */
  sendText(accountId: string, threadId: string, text: string): Promise<void>;
  markNotified(appOrderId: string, group: string, by: 'auto', at: number, error?: string): ShipOrderRow | null;
  emit(event: ShipChangeEvent): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** Runs the task once the app has settled. */
  whenSettled(task: () => void): void;
  /** Per-account send queue. */
  enqueue<T>(accountId: string, task: () => Promise<T>, minMs: number, maxMs: number): Promise<T>;
  log(message: string): void;
}

export interface AutoNotifyEvent {
  appOrderId: string;
  /** Row after the change was applied; null when this machine has no row for the order. */
  row: ShipOrderRow | null;
  prevStatusGroup: string | null;
  /** `updatedAt` of the wire message (ISO string); an unreadable value is treated as fresh. */
  updatedAt?: string | null;
}

interface Pending {
  timer: unknown;
  /** Retry deadline of the offline wait; set when the first attempt runs. */
  deadline: number | null;
}

export class AutoNotifier {
  private pending = new Map<string, Pending>();
  private inflight = new Set<string>();
  private stopped = false;

  constructor(private readonly deps: AutoNotifyDeps) {}

  /** Called after an order change was applied. Cheap checks first so a page with the switches off costs nothing. */
  onOrderChanged(event: AutoNotifyEvent): void {
    if (this.stopped) return;
    const row = event.row;
    if (!row || !event.appOrderId) return;
    const group = row.status_group;
    if (!group || group === event.prevStatusGroup) return;
    if (!SHIP_TEMPLATE_GROUPS.includes(group)) return;
    if (!row.thread_id || row.thread_type === 1) return;
    const at = event.updatedAt ? Date.parse(event.updatedAt) : NaN;
    if (Number.isFinite(at) && this.deps.now() - at > AUTO_NOTIFY_MAX_AGE_MS) return;
    if (!this.eligible(row, group)) return;
    this.schedule(event.appOrderId, AUTO_NOTIFY_DEBOUNCE_MS, null);
  }

  /** Drops every waiting timer (service stop / disconnect). */
  stop(): void {
    this.stopped = true;
    for (const entry of this.pending.values()) this.deps.clearTimer(entry.timer);
    this.pending.clear();
  }

  /** Allows events again after `stop()` (reconnect). */
  resume(): void {
    this.stopped = false;
  }

  private eligible(row: ShipOrderRow, group: string): boolean {
    if (!row.thread_id || row.thread_type === 1) return false;
    if (!SHIP_TEMPLATE_GROUPS.includes(group)) return false;
    const page = this.deps.getPage(row.page_id, row.account_id);
    if (!page) return false;
    const switches = shipNotifySwitches(page.notifyCustomer);
    if (!switches.master || !switches.groups[group]) return false;
    return !notifiedOf(row)[group];
  }

  private schedule(appOrderId: string, ms: number, deadline: number | null): void {
    const old = this.pending.get(appOrderId);
    if (old) this.deps.clearTimer(old.timer);
    const entry: Pending = { timer: null, deadline };
    entry.timer = this.deps.setTimer(() => {
      if (this.pending.get(appOrderId) === entry) this.pending.delete(appOrderId);
      this.deps.whenSettled(() => { void this.attempt(appOrderId, entry.deadline); });
    }, ms);
    this.pending.set(appOrderId, entry);
  }

  private async attempt(appOrderId: string, deadline: number | null): Promise<void> {
    if (this.stopped || this.pending.has(appOrderId)) return; // a newer event rescheduled this order
    const row = this.deps.getRow(appOrderId);
    if (!row) return;
    const group = row.status_group;
    if (!this.eligible(row, group)) return;
    const key = `${appOrderId}:${group}`;
    if (this.inflight.has(key)) return;

    const now = this.deps.now();
    const limit = deadline ?? now + AUTO_NOTIFY_RETRY_LIMIT_MS;
    let online = false;
    try { online = await this.deps.isOnline(row.account_id); } catch { online = false; }
    if (this.stopped) return;
    if (!online) {
      if (this.deps.now() >= limit) {
        await this.finish(appOrderId, group, tr('Tài khoản chưa kết nối'));
      } else {
        this.schedule(appOrderId, AUTO_NOTIFY_RETRY_MS, limit);
      }
      return;
    }

    this.inflight.add(key);
    try {
      await this.deps.enqueue(row.account_id, () => this.sendNow(appOrderId, group), AUTO_NOTIFY_QUEUE_MIN_MS, AUTO_NOTIFY_QUEUE_MAX_MS);
    } catch {
      // sendNow records its own failure; a queue error here has nothing left to record
    } finally {
      this.inflight.delete(key);
    }
  }

  /** Runs inside the send queue: re-reads the order, re-checks the rules, sends and records the result. */
  private async sendNow(appOrderId: string, group: string): Promise<void> {
    const row = this.deps.getRow(appOrderId);
    if (!row || row.status_group !== group || !this.eligible(row, group)) return;
    const page = this.deps.getPage(row.page_id, row.account_id);
    if (!page || !row.thread_id) return;
    let error = '';
    try {
      const order: ShipOrderView = toShipOrderView(row);
      const carrierName = await this.deps.carrierName(row.carrier_id).catch(() => '');
      const customerName = shipNoticeCustomerName(order, this.deps.conversationName(row.account_id, row.thread_id));
      const pageName = await this.deps.pageName(row.account_id).catch(() => '');
      const text = buildShipNotice({ order, notifyCustomer: page.notifyCustomer, customerName, carrierName, pageName });
      if (!text) error = tr('Mẫu tin trống');
      else await this.deps.sendText(row.account_id, row.thread_id, text);
    } catch (err: any) {
      error = String(err?.message || err || '').trim().slice(0, 120) || tr('Không rõ lỗi');
    }
    await this.finish(appOrderId, group, error || undefined);
  }

  private async finish(appOrderId: string, group: string, error?: string): Promise<void> {
    const updated = this.deps.markNotified(appOrderId, group, 'auto', this.deps.now(), error);
    this.deps.log(error ? `[NhanhShip] Tự gửi báo khách lỗi (${group})` : `[NhanhShip] Đã tự gửi báo khách (${group})`);
    if (!updated) return;
    this.deps.emit({
      kind: 'order',
      accountId: updated.account_id,
      pageId: updated.page_id,
      appOrderId: updated.app_order_id,
      orderCode: updated.order_code || undefined,
      order: toShipOrderView(updated),
    });
  }
}

function notifiedOf(row: ShipOrderRow): Record<string, unknown> {
  try {
    const value = JSON.parse(row.notified_json || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}
