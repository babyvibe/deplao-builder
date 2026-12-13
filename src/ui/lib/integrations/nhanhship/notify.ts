/**
 * Ship Nhanh notifications: pure decisions (no React, no IPC) on top of a ShipChangeEvent.
 *
 * - An action done on this machine (`kind: 'local'`) never notifies: the screen that ran it already reports the result.
 * - An order notifies only when it changes group: delivered / failed / returning / cancelled, plus a changed fee.
 * - Catch-up events (applied at start-up) are batched by the caller into one "while you were away" card.
 * - The token expiry is reminded once per milestone (30 and 7 days), per machine; reconnecting resets the milestones.
 *
 * The hook (hooks/integrations/useNhanhShipNotify) turns these decisions into an in-app toast, an OS notification or
 * nothing, following the per-machine switches in localStorage.
 */
import { tr } from '../../../../shared/i18n';
import { appLocale } from '../../../../shared/i18n/runtime';
import { feesTotal } from '../../../../shared/integrations/nhanhship/rate';
import type { ShipChangeEvent, ShipOrderView } from '../../../../shared/integrations/nhanhship/types';

/** Per-machine switches (default on). */
export const SHIP_NOTIFY_TOAST_KEY = 'nhanhship_notify_toast';
export const SHIP_NOTIFY_OS_KEY = 'nhanhship_notify_os';
/** Milestones already announced for the current token (`{ tokenExpiredAt, announced: number[] }`). */
export const SHIP_TOKEN_REMINDER_KEY = 'nhanhship_token_reminder';

export const SHIP_TOKEN_REMINDER_DAYS = [30, 7] as const;
export type ShipTokenReminderDays = (typeof SHIP_TOKEN_REMINDER_DAYS)[number];

export type ShipNotifyKind =
  | 'delivered'
  | 'failed'
  | 'returning'
  | 'cancelled'
  | 'feeChanged'
  | 'ticketAnswered'
  | 'catchUp'
  | 'tokenExpiry';

export type ShipNotifyTone = 'success' | 'warning' | 'error' | 'info';

export interface ShipNotifyMessage {
  kind: ShipNotifyKind;
  tone: ShipNotifyTone;
  /** One sentence, already translated. */
  body: string;
  /** Account the event belongs to (the conversation to open when the card is clicked). */
  accountId: string;
  pageId: string;
  threadId?: string | null;
  threadType?: 0 | 1 | null;
  appOrderId?: string;
  orderCode?: string;
}

export interface ShipNotifyPrefs {
  toast: boolean;
  os: boolean;
}

function readBool(key: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    return localStorage.getItem(key) !== '0';
  } catch {
    return true;
  }
}

/** Switches of this machine: absent means on. */
export function readShipNotifyPrefs(): ShipNotifyPrefs {
  return { toast: readBool(SHIP_NOTIFY_TOAST_KEY), os: readBool(SHIP_NOTIFY_OS_KEY) };
}

export function writeShipNotifyPref(kind: 'toast' | 'os', on: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(kind === 'toast' ? SHIP_NOTIFY_TOAST_KEY : SHIP_NOTIFY_OS_KEY, on ? '1' : '0');
  } catch {}
}

/** Group of an event's order, from the merged view (the wire message always carries `statusGroup`). */
function groupOf(order: ShipOrderView | undefined | null): string {
  return String(order?.statusGroup || '');
}

/**
 * What to tell the shop about one change, or null for "nothing to say".
 * Order events notify on a group change (delivered / failed / returning / cancelled) or a changed total fee;
 * ticket events notify only when the carrier answered (or answered again).
 */
export function shipNotifyForEvent(evt: ShipChangeEvent | null | undefined): ShipNotifyMessage | null {
  if (!evt || evt.kind === 'local') return null;

  if (evt.kind === 'ticket') {
    if (!evt.ticket?.answered) return null;
    const code = String(evt.ticket.orderCode || evt.orderCode || '');
    return {
      kind: 'ticketAnswered',
      tone: 'info',
      body: code
        ? tr('Khiếu nại đơn {{code}} đã có trả lời', { code })
        : tr('Khiếu nại Ship Nhanh đã có trả lời'),
      accountId: String(evt.accountId || ''),
      pageId: String(evt.pageId || ''),
      orderCode: code || undefined,
    };
  }

  const order = evt.order;
  if (!order || !evt.appOrderId) return null;
  const code = String(order.orderCode || evt.orderCode || '');
  const group = groupOf(order);
  const prevGroup = String(evt.prevStatusGroup ?? '');
  const changedGroup = group && group !== prevGroup;
  const newTotal = feesTotal(order.fees);
  const changedFee = evt.prevTotalFee !== undefined && evt.prevTotalFee !== null
    && Number.isFinite(Number(evt.prevTotalFee)) && Number(evt.prevTotalFee) !== newTotal;

  const base = {
    accountId: String(evt.accountId || ''),
    pageId: String(evt.pageId || order.pageId || ''),
    threadId: order.local?.threadId ?? null,
    threadType: order.local?.threadType ?? null,
    appOrderId: evt.appOrderId,
    orderCode: code || undefined,
  };

  if (changedGroup) {
    if (group === 'delivered') {
      return { ...base, kind: 'delivered', tone: 'success', body: code ? tr('Đơn {{code}} đã giao thành công', { code }) : tr('Đơn hàng đã giao thành công') };
    }
    if (group === 'failed') {
      const reason = String(order.statusName || order.local?.lastReason || '').trim();
      return {
        ...base, kind: 'failed', tone: 'error',
        body: reason
          ? tr('Đơn {{code}} giao thất bại: {{reason}}', { code: code || tr('vận đơn'), reason })
          : tr('Đơn {{code}} giao thất bại', { code: code || tr('vận đơn') }),
      };
    }
    if (group === 'returning') {
      return { ...base, kind: 'returning', tone: 'warning', body: code ? tr('Đơn {{code}} đang được hoàn về shop', { code }) : tr('Đơn hàng đang được hoàn về shop') };
    }
    if (group === 'cancelled') {
      return { ...base, kind: 'cancelled', tone: 'warning', body: code ? tr('Đơn {{code}} đã huỷ', { code }) : tr('Đơn hàng đã huỷ') };
    }
  }

  if (changedFee) {
    return {
      ...base, kind: 'feeChanged', tone: 'info',
      body: code
        ? tr('Phí đơn {{code}} đổi thành {{fee}}', { code, fee: formatShipMoney(newTotal) })
        : tr('Phí đơn đổi thành {{fee}}', { fee: formatShipMoney(newTotal) }),
    };
  }

  return null;
}

/** Money inside a notification sentence; the screens use lib/integrations/nhanhship/format for tables. */
function formatShipMoney(value: number): string {
  try {
    return `${new Intl.NumberFormat(appLocale()).format(Number(value) || 0)} đ`;
  } catch {
    return `${Number(value) || 0} đ`;
  }
}

/**
 * Counts the orders whose status changed while the machine was away.
 * The caller passes the catch-up events it received; one order counted once however many events it brought.
 */
export function countCatchUpChanges(events: ReadonlyArray<Pick<ShipChangeEvent, 'kind' | 'appOrderId' | 'order' | 'prevStatusGroup'>>): number {
  const ids = new Set<string>();
  for (const evt of events || []) {
    if (!evt || evt.kind !== 'order' || !evt.appOrderId) continue;
    const group = groupOf(evt.order);
    if (group && group !== String(evt.prevStatusGroup ?? '')) ids.add(String(evt.appOrderId));
  }
  return ids.size;
}

/** One card for everything that changed while the shop was away; null when nothing changed. */
export function shipCatchUpMessage(count: number): string | null {
  const total = Math.max(0, Math.floor(Number(count) || 0));
  if (!total) return null;
  return tr('{{count}} đơn đổi trạng thái khi bạn vắng', { count: total });
}

export interface ShipTokenReminderState {
  tokenExpiredAt?: string | null;
  announced: number[];
}

export interface ShipTokenReminder {
  days: ShipTokenReminderDays;
  body: string;
  /** State to save after showing this reminder. */
  next: ShipTokenReminderState;
}

function normalizeAnnounced(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.map(Number).filter((item) => item === 30 || item === 7);
}

/** Saves the milestones of one token; a new token (reconnect) starts from an empty list. */
export function normalizeTokenReminderState(raw: unknown): ShipTokenReminderState | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as { tokenExpiredAt?: unknown; announced?: unknown };
  return {
    tokenExpiredAt: value.tokenExpiredAt ? String(value.tokenExpiredAt) : null,
    announced: normalizeAnnounced(value.announced),
  };
}

/**
 * The token reminder for this reading of the connection state, once per milestone and per token.
 * 30 days → "reconnect soon"; 7 days → "reconnect now". Nothing to remind when the token is far away or has already expired.
 */
export function shipTokenReminder(
  daysLeft: number | null | undefined,
  tokenExpiredAt: string | null | undefined,
  saved: ShipTokenReminderState | null,
): ShipTokenReminder | null {
  if (daysLeft === null || daysLeft === undefined) return null;
  const days = Number(daysLeft);
  if (!Number.isFinite(days) || days < 0 || days > 30) return null;
  const milestone: ShipTokenReminderDays = days <= 7 ? 7 : 30;
  const sameToken = !!saved && String(saved.tokenExpiredAt || '') === String(tokenExpiredAt || '');
  const announced = sameToken ? saved!.announced : [];
  if (announced.includes(milestone)) return null;

  return {
    days: milestone,
    body: milestone === 7
      ? tr('Khoá kết nối Ship Nhanh còn {{days}} ngày. Kết nối lại ngay để không gián đoạn.', { days })
      : tr('Khoá kết nối Ship Nhanh còn {{days}} ngày. Kết nối lại để không gián đoạn.', { days }),
    next: { tokenExpiredAt: tokenExpiredAt || null, announced: [...announced, milestone] },
  };
}

export function readTokenReminderState(): ShipTokenReminderState | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return normalizeTokenReminderState(JSON.parse(localStorage.getItem(SHIP_TOKEN_REMINDER_KEY) || 'null'));
  } catch {
    return null;
  }
}

export function writeTokenReminderState(state: ShipTokenReminderState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SHIP_TOKEN_REMINDER_KEY, JSON.stringify(state));
  } catch {}
}
