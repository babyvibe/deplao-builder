/**
 * Reminder to sync from the phone after a Zalo account was offline (services/zalo/zaloOfflineGaps): how the top bar names the
 * stretch, and which account its card is about. Tests: src/__tests__/zalo/zaloOfflineReminder.test.ts.
 */
import { appLocale } from '../../../shared/i18n';
import type { ZaloOfflineGap } from '../../../shared/zalo/zaloOfflineGap';

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "14:05" today, "22:10 08/12" another day of this year, "22:10 08/12/2025" before. */
export function offlineMoment(ts: number, now = Date.now()): string {
  const date = new Date(ts);
  const today = new Date(now);
  const time = date.toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  if (sameDay(date, today)) return time;
  const day = date.toLocaleDateString(appLocale(), date.getFullYear() === today.getFullYear()
    ? { day: '2-digit', month: '2-digit' }
    : { day: '2-digit', month: '2-digit', year: 'numeric' });
  return `${time} ${day}`;
}

/** Both ends of the stretch, for "offline từ {{from}} đến {{to}}". */
export function offlineWindow(gap: ZaloOfflineGap, now = Date.now()): { from: string; to: string } {
  return { from: offlineMoment(gap.since, now), to: offlineMoment(gap.until, now) };
}

/**
 * The account the card reminds about: the first in `order` (the button's account first) with a stretch the user has not closed
 * the card for. `hiddenUntil` = the stretch end the card was closed at: a later stretch (offline again) shows it again.
 */
export function reminderAccountId(
  order: ReadonlyArray<string | null | undefined>,
  gaps: Readonly<Record<string, ZaloOfflineGap>>,
  hiddenUntil: Readonly<Record<string, number>>,
): string | null {
  for (const id of order) {
    if (!id) continue;
    const gap = gaps[id];
    if (gap && hiddenUntil[id] !== gap.until) return id;
  }
  return null;
}

/** Applies one `event:zaloOfflineGap` (gap null = nothing left to sync for that account). */
export function withOfflineGap(
  gaps: Readonly<Record<string, ZaloOfflineGap>>,
  zaloId: string,
  gap: ZaloOfflineGap | null | undefined,
): Record<string, ZaloOfflineGap> {
  const next = { ...gaps };
  if (gap && gap.since > 0 && gap.until > gap.since) next[zaloId] = { since: gap.since, until: gap.until };
  else delete next[zaloId];
  return next;
}
