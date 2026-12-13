/**
 * Small display helpers shared by the Ship Nhanh center sections (page / carrier names, day strings, deltas).
 * Pure functions; the labels come from the app's tables, never hard-coded numbers.
 */
import type { AccountInfo } from '@/store/accounts/accountStore';
import type { CarrierItem, ShipOrderView } from '../../../../../shared/integrations/nhanhship/types';
import { appLocale, tr } from '../../../../../shared/i18n';
import { getChannelLabel, type Channel } from '@/../configs/channels/channelConfig';

/** Account behind a page / order id (Zalo ids and Facebook ids live in the same list). */
export function accountOf(accounts: readonly AccountInfo[], accountId: string | null | undefined): AccountInfo | undefined {
  if (!accountId) return undefined;
  return accounts.find((item) => item.zalo_id === accountId || item.facebook_id === accountId);
}

/** Display name of a page channel (Zalo / Facebook / Telegram). */
export function shipChannelLabel(channel: string | null | undefined): string {
  const value = String(channel ?? '');
  if (value === 'telegram') return tr('Telegram');
  return getChannelLabel((value || 'zalo') as Channel);
}

/** Chat page name of an order (the account that carries the conversation). */
export function pageDisplayName(accounts: readonly AccountInfo[], accountId: string | null | undefined): string {
  const account = accountOf(accounts, accountId);
  return account?.full_name || account?.display_name || String(accountId || '');
}

/** Page name for the customer notice: like pageDisplayName but empty (never the id) when the account is unknown. */
export function pageNoticeName(accounts: readonly AccountInfo[], accountId: string | null | undefined): string {
  const account = accountOf(accounts, accountId);
  return account?.full_name || account?.display_name || '';
}

export function carrierDisplayName(carriers: readonly CarrierItem[], order: Pick<ShipOrderView, 'carrierId' | 'carrierCode'> | null | undefined): string {
  if (!order) return '';
  const carrier = carriers.find((item) => item.carrierId === order.carrierId);
  return carrier?.name || order.carrierCode || '';
}

/** Local calendar day as `YYYY-MM-DD` (the server counts orders by Vietnam calendar day). */
export function isoDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 'YYYY-MM-DD' → `dd/mm` for chart axes. */
export function shortDay(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day || ''));
  return match ? `${match[3]}/${match[2]}` : String(day || '');
}

export function numberText(value: number | null | undefined): string {
  return new Intl.NumberFormat(appLocale()).format(Number(value) || 0);
}

/** "+12%" / "-3" / '' — compared with the previous period; 0 previous shows the plain difference. */
export function deltaText(current: number, previous: number): string {
  const cur = Number(current) || 0;
  const prev = Number(previous) || 0;
  const diff = cur - prev;
  if (!diff) return '';
  if (prev > 0) return `${diff > 0 ? '+' : ''}${Math.round((diff / prev) * 100)}%`;
  return `${diff > 0 ? '+' : ''}${new Intl.NumberFormat(appLocale()).format(diff)}`;
}

export function deltaTone(current: number, previous: number): string {
  const diff = (Number(current) || 0) - (Number(previous) || 0);
  if (!diff) return 'text-muted-foreground';
  return diff > 0 ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400';
}
