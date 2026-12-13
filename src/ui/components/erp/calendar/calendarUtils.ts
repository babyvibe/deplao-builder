import type { ErpCalendarEvent, ErpEventType } from '../../../../models/erp';
import { tr, appLocale } from '../../../../shared/i18n';

export type ViewMode = 'week' | 'month' | 'list';

export const DAY_MS = 86400_000;

/** Fixed colour per event type (used for dots, left borders and filters). */
export const EVENT_TYPE_COLORS: Record<ErpEventType, string> = {
  task: '#3b82f6',
  meeting: '#22c55e',
  appointment: '#a855f7',
  reminder: '#f97316',
  leave: '#9ca3af',
};

export const EVENT_TYPES: ErpEventType[] = ['task', 'meeting', 'appointment', 'reminder', 'leave'];

export function eventTypeLabel(type: ErpEventType): string {
  switch (type) {
    case 'task': return tr('Công việc');
    case 'meeting': return tr('Cuộc họp');
    case 'appointment': return tr('Lịch hẹn');
    case 'reminder': return tr('Nhắc nhở');
    case 'leave': return tr('Nghỉ phép');
    default: return type;
  }
}

export function eventColor(ev: ErpCalendarEvent): string {
  return ev.color || EVENT_TYPE_COLORS[ev.type] || EVENT_TYPE_COLORS.meeting;
}

export function startOfDay(ts: number) {
  const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime();
}
export function startOfWeek(ts: number) {
  const d = new Date(ts); d.setHours(0, 0, 0, 0);
  // Monday-first week (VN convention). Sunday = 0 -> shift to 6.
  const dow = d.getDay(); const diff = dow === 0 ? -6 : 1 - dow;
  d.setDate(d.getDate() + diff);
  return d.getTime();
}
export function startOfMonth(ts: number) {
  const d = new Date(ts); d.setDate(1); d.setHours(0, 0, 0, 0); return d.getTime();
}

/** Calendar days (local midnight timestamps) starting at gridStart, DST-safe. */
export function buildDays(gridStart: number, count: number): number[] {
  const out: number[] = [];
  const d = new Date(gridStart);
  for (let i = 0; i < count; i++) {
    out.push(d.getTime());
    d.setDate(d.getDate() + 1);
  }
  return out;
}

export function eventOverlapsDay(event: ErpCalendarEvent, dayTs: number): boolean {
  const dayStart = startOfDay(dayTs);
  const dayEnd = dayStart + DAY_MS - 1;
  const endAt = event.end_at ?? event.start_at;
  return event.start_at <= dayEnd && endAt >= dayStart;
}

export function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit' });
}

/** "10:00 - 11:00 (1 giờ)" */
export function fmtRange(ev: ErpCalendarEvent): string {
  if (ev.all_day) return tr('Cả ngày');
  if (!ev.end_at || ev.end_at <= ev.start_at) return fmtTime(ev.start_at);
  const mins = Math.round((ev.end_at - ev.start_at) / 60000);
  const h = Math.floor(mins / 60); const m = mins % 60;
  let dur = '';
  if (mins >= 24 * 60) dur = tr('{{n}} ngày', { n: Math.round(mins / 1440) });
  else if (h > 0 && m > 0) dur = tr('{{h}} giờ {{m}} phút', { h, m });
  else if (h > 0) dur = tr('{{h}} giờ', { h });
  else dur = tr('{{m}} phút', { m });
  return `${fmtTime(ev.start_at)} - ${fmtTime(ev.end_at)} (${dur})`;
}

export function toLocalInput(ts?: number): string {
  if (!ts) return '';
  return new Date(ts - new Date(ts).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/** Weekday names Monday first (short). */
export function weekdayLabels(): string[] {
  const monday = new Date(2024, 0, 1); // a Monday
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday); d.setDate(d.getDate() + i);
    return d.toLocaleDateString(appLocale(), { weekday: 'short' });
  });
}
