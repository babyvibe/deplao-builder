/**
 * Ship Nhanh status groups → display name + themed colour classes (light / dark via the app's Tailwind tokens).
 * Group ids stay identifiers (`draft`, `in_transit`…); only the labels are translated.
 */
import { tr } from '../../../../shared/i18n';
import { ATTENTION_GROUPS, SHIP_GROUP_ORDER } from '../../../../shared/integrations/nhanhship/status';

export const SHIP_GROUP_LABELS: Record<string, string> = {
  draft: tr('Nháp'),
  pending_pickup: tr('Chờ lấy hàng'),
  in_transit: tr('Đang giao'),
  delivered: tr('Giao thành công'),
  failed: tr('Giao thất bại'),
  returning: tr('Đang hoàn'),
  returned: tr('Đã hoàn'),
  cancelled: tr('Đã huỷ'),
  deleted: tr('Đã xoá'),
  creating: tr('Đang tạo'),
  unknown: tr('Không rõ'),
};

/** Theme classes of a chip: soft background + readable text in the light and the dark theme, no hex colours. */
export const SHIP_GROUP_COLORS: Record<string, string> = {
  draft: 'bg-slate-500/15 text-slate-700 dark:text-slate-300',
  creating: 'bg-blue-500/15 text-blue-700 dark:text-blue-300',
  pending_pickup: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  in_transit: 'bg-sky-500/15 text-sky-700 dark:text-sky-400',
  delivered: 'bg-green-500/15 text-green-700 dark:text-green-400',
  failed: 'bg-red-500/15 text-red-700 dark:text-red-400',
  returning: 'bg-orange-500/15 text-orange-700 dark:text-orange-400',
  returned: 'bg-violet-500/15 text-violet-700 dark:text-violet-300',
  cancelled: 'bg-muted text-muted-foreground',
  deleted: 'bg-muted text-muted-foreground',
  unknown: 'bg-muted text-muted-foreground',
};

export function shipGroupLabel(group: string | null | undefined): string {
  return SHIP_GROUP_LABELS[String(group ?? '')] ?? SHIP_GROUP_LABELS.unknown;
}

export function shipGroupColorClass(group: string | null | undefined): string {
  return SHIP_GROUP_COLORS[String(group ?? '')] ?? SHIP_GROUP_COLORS.unknown;
}

/** Groups that need the shop to act (a failed delivery, a parcel coming back). */
export const SHIP_ATTENTION_GROUPS: readonly string[] = ATTENTION_GROUPS;

export function shipGroupNeedsAttention(group: string | null | undefined): boolean {
  return ATTENTION_GROUPS.includes(String(group ?? ''));
}

/** Everything that makes a row "cần xử lý": a failed / returning order, a draft the carrier refused, an answered ticket. */
export function shipNeedsAttention(item: {
  statusGroup?: string | null;
  sendFailed?: boolean | null;
  ticketAnswers?: boolean | null;
} | null | undefined): boolean {
  if (!item) return false;
  return shipGroupNeedsAttention(item.statusGroup) || !!item.sendFailed || !!item.ticketAnswers;
}

/** Filter order used by the Vận đơn filters (`creating` is the app's temporary group and is left out on purpose). */
export const SHIP_FILTER_GROUPS: readonly string[] = SHIP_GROUP_ORDER;
