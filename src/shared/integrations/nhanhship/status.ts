/**
 * Nhanh Ship status codes → status groups (same table as the Deplao server).
 * The app stores the raw Nhanh code and the group; the group is the identifier for filters / display names.
 */

/** Nhanh status code → group. */
export const SHIP_STATUS_GROUPS: Readonly<Record<number, string>> = Object.freeze({
  54: 'draft',
  40: 'pending_pickup',
  42: 'pending_pickup',
  43: 'pending_pickup',
  55: 'pending_pickup',
  56: 'pending_pickup',
  57: 'pending_pickup',
  68: 'pending_pickup',
  73: 'pending_pickup',
  59: 'in_transit',
  60: 'delivered',
  61: 'failed',
  74: 'returning',
  71: 'returning',
  72: 'returned',
  58: 'cancelled',
  63: 'cancelled',
  64: 'cancelled',
});

/** `deleted` is a Deplao mark (after shipment/delete or a delete webhook), it has no Nhanh code. */
export const DELETED_GROUP = 'deleted';

/** Group of a raw Nhanh status code; `unknown` when the code is missing or not in the table. */
export function statusGroupOf(code: number | string | null | undefined): string {
  if (code === null || code === undefined || code === '') return 'unknown';
  const numeric = Number(code);
  if (!Number.isFinite(numeric)) return 'unknown';
  return SHIP_STATUS_GROUPS[numeric] ?? 'unknown';
}

/** Groups where the order is finished (no further status change expected). */
export const FINAL_GROUPS: readonly string[] = ['delivered', 'returned', 'cancelled', 'deleted'];

export function isFinalGroup(group: string | null | undefined): boolean {
  return FINAL_GROUPS.includes(String(group ?? ''));
}

/** Groups that need the shop to act. */
export const ATTENTION_GROUPS: readonly string[] = ['failed', 'returning'];

/** Display / filter order. `creating` is the app's temporary group and is not in the default filter. */
export const SHIP_GROUP_ORDER: readonly string[] = [
  'draft',
  'pending_pickup',
  'in_transit',
  'delivered',
  'failed',
  'returning',
  'returned',
  'cancelled',
  'deleted',
];
