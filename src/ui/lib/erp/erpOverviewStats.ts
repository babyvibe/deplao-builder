/**
 * Pure maths for the ERP "Tổng quan" (Overview) page: KPI per month, change vs the previous month, per-day series on
 * local calendar days, status split and the "recent tasks" filter. No React, no stores: everything takes plain data.
 *
 * Task status history is not stored, so the status "as of" a past moment is rebuilt from created_at / completed_at / updated_at:
 * a task that is done (or cancelled) now but was closed after that moment counts as still open then.
 */
import type { ErpTask } from '../../../models/erp';
import { appLocale } from '../../../shared/i18n';

export type OverviewStatus = 'todo' | 'doing' | 'review' | 'done' | 'cancelled';
export const OVERVIEW_STATUSES: OverviewStatus[] = ['todo', 'doing', 'review', 'done', 'cancelled'];

export interface MonthRef { year: number; month: number } // month: 0-11
export interface PeriodRange { from: number; to: number }

export interface OverviewKpis {
  total: number;
  doing: number;
  done: number;
  overdue: number;
  review: number;
}

export type RecentMode = 'all' | 'mine' | 'assigned' | 'watching';

export function monthRange({ year, month }: MonthRef): PeriodRange {
  return {
    from: new Date(year, month, 1, 0, 0, 0, 0).getTime(),
    to: new Date(year, month + 1, 0, 23, 59, 59, 999).getTime(),
  };
}

export function previousMonth({ year, month }: MonthRef): MonthRef {
  return month === 0 ? { year: year - 1, month: 11 } : { year, month: month - 1 };
}

/** `count` months ending at `ref` (newest first). */
export function recentMonths(ref: MonthRef, count: number): MonthRef[] {
  const out: MonthRef[] = [];
  let cursor = ref;
  for (let i = 0; i < count; i++) {
    out.push(cursor);
    cursor = previousMonth(cursor);
  }
  return out;
}

export function monthOf(ts: number): MonthRef {
  const d = new Date(ts);
  return { year: d.getFullYear(), month: d.getMonth() };
}

const isClosed = (status: string) => status === 'done' || status === 'cancelled';
const closedAt = (task: ErpTask) => task.completed_at ?? task.updated_at;

/** Status of a task at moment `at`, or null when the task did not exist yet. */
export function statusAt(task: ErpTask, at: number): OverviewStatus | null {
  if (task.created_at > at) return null;
  if (isClosed(task.status) && closedAt(task) > at) return 'todo';
  return (OVERVIEW_STATUSES.includes(task.status as OverviewStatus) ? task.status : 'todo') as OverviewStatus;
}

/** KPI snapshot at the end of the period (capped at `now` for the running month). */
export function computeKpis(tasks: ErpTask[], range: PeriodRange, now: number): OverviewKpis {
  const at = Math.min(range.to, now);
  const kpi: OverviewKpis = { total: 0, doing: 0, done: 0, overdue: 0, review: 0 };
  for (const task of tasks) {
    const status = statusAt(task, at);
    if (!status) continue;
    kpi.total++;
    if (status === 'doing') kpi.doing++;
    if (status === 'review') kpi.review++;
    if (status === 'done') kpi.done++;
    if (!isClosed(status) && task.due_date != null && task.due_date < at) kpi.overdue++;
  }
  return kpi;
}

/** Percent change vs the previous value. `null` = no base to compare (previous 0, current > 0). */
export function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return Math.round(((current - previous) / previous) * 100);
}

export interface DailyPoint { key: string; label: string; created: number; completed: number }

const pad2 = (n: number) => String(n).padStart(2, '0');
const dayKey = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

const axisFormat = () => new Intl.DateTimeFormat(appLocale(), { day: 'numeric', month: 'numeric' });

/** Last `days` local calendar days ending on the day of `now` (oldest first): tasks created and completed per day. */
export function dailySeries(tasks: ErpTask[], days: number, now: number): DailyPoint[] {
  const today = new Date(now);
  const points: DailyPoint[] = [];
  const index = new Map<string, DailyPoint>();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const point = { key: dayKey(d), label: axisFormat().format(d), created: 0, completed: 0 };
    points.push(point);
    index.set(point.key, point);
  }
  for (const task of tasks) {
    const created = index.get(dayKey(new Date(task.created_at)));
    if (created) created.created++;
    if (task.status === 'done' && task.completed_at != null) {
      const done = index.get(dayKey(new Date(task.completed_at)));
      if (done) done.completed++;
    }
  }
  return points;
}

export interface StatusSlice { status: OverviewStatus; count: number; percent: number }

/** Split of the tasks by status as of `at`. Percents are rounded and always sum to 100 when there is at least one task. */
export function statusDistribution(tasks: ErpTask[], at: number): StatusSlice[] {
  const counts: Record<OverviewStatus, number> = { todo: 0, doing: 0, review: 0, done: 0, cancelled: 0 };
  for (const task of tasks) {
    const status = statusAt(task, at);
    if (status) counts[status]++;
  }
  const total = OVERVIEW_STATUSES.reduce((sum, s) => sum + counts[s], 0);
  const slices = OVERVIEW_STATUSES.map(status => ({
    status,
    count: counts[status],
    percent: total ? Math.round((counts[status] / total) * 100) : 0,
  }));
  if (total) {
    // Largest-remainder fix so the legend never shows 99 % or 101 %.
    const drift = 100 - slices.reduce((sum, s) => sum + s.percent, 0);
    if (drift !== 0) {
      const biggest = slices.reduce((best, s) => (s.count > best.count ? s : best), slices[0]);
      biggest.percent += drift;
    }
  }
  return slices;
}

/** Recent tasks (newest update first) for one of the filter tabs. */
export function filterRecentTasks(tasks: ErpTask[], mode: RecentMode, myId: string, limit = 6): ErpTask[] {
  const matches = (task: ErpTask) => {
    if (mode === 'mine') return !!task.assignees?.includes(myId);
    // "Tôi giao": I reported it and somebody else carries it.
    if (mode === 'assigned') return task.reporter_id === myId && !!task.assignees?.some(id => id !== myId);
    if (mode === 'watching') return !!task.watchers?.includes(myId);
    return true;
  };
  return tasks
    .filter(task => !task.archived && matches(task))
    .sort((a, b) => b.updated_at - a.updated_at)
    .slice(0, limit);
}
