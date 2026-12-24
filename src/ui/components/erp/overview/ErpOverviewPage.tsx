import React, { useEffect, useMemo, useState } from 'react';
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, PieChart, Pie, Cell,
} from 'recharts';
import { Button, Card, EmptyState, Select, SegmentedControl, Badge } from '@/components/ui';
import PageLoading from '@/components/common/PageLoading';
import { useErpContext, useErpPermissions } from '@/hooks/erp/useErpContext';
import { useErpUpcomingStore } from '@/store/erp/erpUpcomingStore';
import { myUpcomingEvents, upcomingTimeText } from '@/lib/erp/upcomingEvents';
import { erpEventTitle } from '@/lib/erp/erpReminder';
import {
  computeKpis, dailySeries, filterRecentTasks, monthOf, monthRange, percentChange, previousMonth, recentMonths,
  statusDistribution, OVERVIEW_STATUSES, type OverviewKpis, type OverviewStatus, type RecentMode,
} from '@/lib/erp/erpOverviewStats';
import { rem } from '@/lib/app/uiScale';
import { EmployeeAvatar, StatusBadge } from '../shared/ErpBadges';
import { useOverviewTasks } from './useOverviewTasks';
import { useFrameRem } from '@/hooks/layout/useFrameRem';
import { tr, trc, appLocale } from '../../../../shared/i18n';

type ErpTarget = 'tasks' | 'calendar' | 'notes' | 'hrm' | 'reports' | 'settings';

/** Ask ErpPage to switch tab; `create` also opens that tab's create dialog. */
function goErp(subView: ErpTarget, action?: 'create') {
  window.dispatchEvent(new CustomEvent('nav:erp', { detail: { subView, ...(action ? { action } : {}) } }));
}

const STATUS_COLOR: Record<OverviewStatus, string> = {
  todo: '#9ca3af', doing: '#3b82f6', review: '#8b5cf6', done: '#10b981', cancelled: '#ef4444',
};
const STATUS_LABEL: Record<OverviewStatus, string> = {
  todo: tr('Cần làm'), doing: tr('Đang làm'), review: tr('Xem xét'), done: tr('Hoàn thành'), cancelled: tr('Đã huỷ'),
};

function Svg({ children }: { children: React.ReactNode }) {
  return (
    <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}
const ICONS = {
  total: <Svg><path d="M9 11l3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></Svg>,
  doing: <Svg><circle cx="12" cy="12" r="10" /><polygon points="10 8 16 12 10 16 10 8" /></Svg>,
  done: <Svg><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" /></Svg>,
  overdue: <Svg><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></Svg>,
  review: <Svg><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></Svg>,
  task: <Svg><path d="M9 11l3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></Svg>,
  event: <Svg><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></Svg>,
  note: <Svg><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="16" y1="13" x2="8" y2="13" /><line x1="16" y1="17" x2="8" y2="17" /></Svg>,
  people: <Svg><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></Svg>,
  report: <Svg><path d="M3 3v18h18" /><path d="M7 15l4-4 3 3 5-7" /></Svg>,
  settings: <Svg><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></Svg>,
  grid: <Svg><rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="14" y="14" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /></Svg>,
};

const monthValue = (m: { year: number; month: number }) => `${m.year}-${m.month}`;
const capitalize = (text: string) => text.charAt(0).toLocaleUpperCase(appLocale()) + text.slice(1);
const monthLabel = (m: { year: number; month: number }) => capitalize(new Intl.DateTimeFormat(appLocale(), { month: 'long', year: 'numeric' }).format(new Date(m.year, m.month, 1)));

// 5 cards never leave an orphan: 5 across when the frame is wide, 3 + 2 when medium, 2 + 2 + 1 when narrow
function kpiLayout(frameRem: number): { cols: string; span: (index: number) => string } {
  if (frameRem >= 58) return { cols: 'grid-cols-5', span: () => '' };
  if (frameRem >= 33) return { cols: 'grid-cols-6', span: index => (index < 3 ? 'col-span-2' : 'col-span-3') };
  return { cols: 'grid-cols-2', span: index => (index === 4 ? 'col-span-2' : '') };
}

function KpiCard({ icon, iconClass, label, value, change, invertTone, className = '' }: {
  className?: string; icon: React.ReactNode; iconClass: string; label: string; value: number; change: number | null; invertTone?: boolean;
}) {
  // For "Quá hạn" an increase is bad news, so the tone flips.
  const good = change == null || change === 0 ? null : (change > 0) !== !!invertTone;
  const chipClass = good == null ? 'bg-muted text-muted-foreground' : good ? 'bg-success/15 text-success' : 'bg-destructive/15 text-destructive';
  const chipText = change == null ? tr('Mới') : change === 0 ? '0%' : `${change > 0 ? '+' : ''}${change}%`;
  return (
    <Card className={`flex flex-col gap-2 p-5 ${className}`}>
      <div className="flex items-center gap-2">
        <span className={`shrink-0 ${iconClass}`}>{icon}</span>
        <span className="min-w-0 truncate text-sm text-muted-foreground">{label}</span>
      </div>
      <div className="flex items-end justify-between gap-2">
        <span className="text-2xl font-semibold tabular-nums text-foreground">{value.toLocaleString(appLocale())}</span>
        <span className={`rounded-md px-1.5 py-0.5 text-11 font-semibold ${chipClass}`}>{chipText}</span>
      </div>
    </Card>
  );
}

type KpiCardDef = { key: keyof OverviewKpis; label: string; icon: React.ReactNode; iconClass: string; invert?: boolean };

/** Own component so the frame is measured once it is mounted (the page returns early while loading). */
function KpiRow({ cards, kpis, prevKpis }: { cards: KpiCardDef[]; kpis: OverviewKpis; prevKpis: OverviewKpis }) {
  const [ref, frameRem] = useFrameRem<HTMLDivElement>();
  const layout = kpiLayout(frameRem);
  return (
    <div ref={ref} className={`grid gap-4 ${layout.cols}`}>
      {cards.map((card, index) => (
        <KpiCard
          key={card.key}
          className={layout.span(index)}
          icon={card.icon}
          iconClass={card.iconClass}
          label={card.label}
          value={kpis[card.key]}
          change={percentChange(kpis[card.key], prevKpis[card.key])}
          invertTone={card.invert}
        />
      ))}
    </div>
  );
}

function SectionCard({ title, actions, children, className = '' }: {
  title: string; actions?: React.ReactNode; children: React.ReactNode; className?: string;
}) {
  return (
    <Card className={`flex min-w-0 flex-col gap-4 p-6 ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {actions}
      </div>
      {children}
    </Card>
  );
}

function ChartTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border border-input bg-card px-3 py-2 text-xs shadow-xl">
      {label && <div className="mb-1 font-medium text-foreground">{label}</div>}
      {payload.map((item: any) => (
        <div key={item.dataKey ?? item.name} className="flex items-center justify-between gap-4">
          <span className="text-foreground/80">{item.name}</span>
          <span style={{ color: item.color || item.payload?.fill }}>{item.value}</span>
        </div>
      ))}
    </div>
  );
}

const fmtDate = (ts: number) => new Intl.DateTimeFormat(appLocale(), { day: 'numeric', month: 'numeric', year: 'numeric' }).format(ts);
const fmtTileMonth = (ts: number) => new Intl.DateTimeFormat(appLocale(), { month: 'short' }).format(ts);

export default function ErpOverviewPage() {
  const { tasks, loading } = useOverviewTasks();
  const { employeeId } = useErpContext();
  const perms = useErpPermissions();
  const upcomingEvents = useErpUpcomingStore(s => s.events);
  const loadUpcoming = useErpUpcomingStore(s => s.load);

  const now = Date.now();
  const thisMonth = useMemo(() => monthOf(Date.now()), []);
  const [period, setPeriod] = useState(monthValue(thisMonth));
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
  const [recentMode, setRecentMode] = useState<RecentMode>('all');

  useEffect(() => { void loadUpcoming(); }, [loadUpcoming]);

  const months = useMemo(() => recentMonths(thisMonth, 6), [thisMonth]);
  const current = months.find(m => monthValue(m) === period) ?? thisMonth;
  const previous = previousMonth(current);

  const kpis = useMemo(() => computeKpis(tasks, monthRange(current), Date.now()), [tasks, current]);
  const prevKpis = useMemo(() => computeKpis(tasks, monthRange(previous), Date.now()), [tasks, previous]);
  const slices = useMemo(() => statusDistribution(tasks, Math.min(monthRange(current).to, Date.now())), [tasks, current]);
  const series = useMemo(() => dailySeries(tasks, Number(days), Date.now()), [tasks, days]);
  const recent = useMemo(() => filterRecentTasks(tasks, recentMode, employeeId, 6), [tasks, recentMode, employeeId]);
  const upcoming = useMemo(() => myUpcomingEvents(upcomingEvents, employeeId, Date.now()).slice(0, 5), [upcomingEvents, employeeId]);
  const total = slices.reduce((sum, s) => sum + s.count, 0);

  const kpiCards: { key: keyof OverviewKpis; label: string; icon: React.ReactNode; iconClass: string; invert?: boolean }[] = [
    { key: 'total', label: tr('Tổng công việc'), icon: ICONS.total, iconClass: 'text-primary' },
    { key: 'doing', label: tr('Đang thực hiện'), icon: ICONS.doing, iconClass: 'text-info' },
    { key: 'done', label: tr('Hoàn thành'), icon: ICONS.done, iconClass: 'text-success' },
    { key: 'overdue', label: tr('Quá hạn'), icon: ICONS.overdue, iconClass: 'text-destructive', invert: true },
    { key: 'review', label: tr('Chờ xem xét'), icon: ICONS.review, iconClass: 'text-violet-600 dark:text-violet-400' },
  ];

  const quickActions: { label: string; icon: React.ReactNode; iconClass: string; show: boolean; run: () => void }[] = [
    { label: tr('Tạo công việc'), icon: ICONS.task, iconClass: 'text-primary', show: true, run: () => goErp('tasks', 'create') },
    { label: tr('Tạo sự kiện'), icon: ICONS.event, iconClass: 'text-success', show: true, run: () => goErp('calendar', 'create') },
    { label: tr('Tạo note'), icon: ICONS.note, iconClass: 'text-warning', show: true, run: () => goErp('notes', 'create') },
    { label: tr('Thêm nhân sự'), icon: ICONS.people, iconClass: 'text-info', show: perms.can('erp.access'), run: () => goErp('hrm', 'create') },
    { label: tr('Xem báo cáo'), icon: ICONS.report, iconClass: 'text-violet-600 dark:text-violet-400', show: perms.role === 'owner' || perms.role === 'admin', run: () => goErp('reports') },
    { label: tr('Cài đặt'), icon: ICONS.settings, iconClass: 'text-muted-foreground', show: perms.can('settings.erp'), run: () => goErp('settings') },
  ];

  if (loading && tasks.length === 0) return <PageLoading variant="inline" text={tr('Đang tải tổng quan...')} />;

  return (
    <div className="h-full space-y-5 overflow-auto bg-background p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-primary">{ICONS.grid}</span>
          <div className="min-w-0">
            <h2 className="text-15 font-semibold text-foreground">{tr('Tổng quan')}</h2>
            <p className="text-13 text-muted-foreground">{tr('Tình hình công việc và lịch làm việc trong một màn hình')}</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Select controlSize="sm" wrapperClassName="w-44" aria-label={tr('Kỳ báo cáo')} value={period} onChange={e => setPeriod(e.target.value)}>
            {months.map(m => <option key={monthValue(m)} value={monthValue(m)}>{monthLabel(m)}</option>)}
          </Select>
          <span className="text-13 text-muted-foreground">{tr('So với: {{label}}', { label: monthLabel(previous) })}</span>
        </div>
      </div>

      <KpiRow cards={kpiCards} kpis={kpis} prevKpis={prevKpis} />

      {tasks.length === 0 ? (
        <Card className="p-6">
          <EmptyState
            icon={ICONS.task}
            title={tr('Chưa có công việc nào')}
            description={tr('Tạo công việc đầu tiên để thấy tiến độ và biểu đồ ở đây.')}
            action={<Button onClick={() => goErp('tasks', 'create')}>{tr('Tạo công việc')}</Button>}
          />
        </Card>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-5">
          <SectionCard
            title={tr('Tiến độ công việc')}
            className="min-w-0"
            actions={(
              <SegmentedControl<'7' | '30' | '90'>
                size="sm"
                aria-label={tr('Khoảng thời gian')}
                value={days}
                onValueChange={setDays}
                items={[
                  { value: '7', label: tr('7 ngày') },
                  { value: '30', label: tr('30 ngày') },
                  { value: '90', label: tr('90 ngày') },
                ]}
              />
            )}
          >
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={series} margin={{ top: 4, right: 8, bottom: 0, left: -18 }}>
                  <defs>
                    <linearGradient id="ovCreated" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="ovDone" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="rgb(var(--border))" strokeWidth={1} vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: rem(10), fill: '#9ca3af' }} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
                  <YAxis tick={{ fontSize: rem(9), fill: '#6b7280' }} axisLine={false} tickLine={false} allowDecimals={false} />
                  <Tooltip content={<ChartTooltip />} />
                  <Area type="monotone" dataKey="created" name={trc('chú thích biểu đồ', 'Tạo mới')} stroke="#3b82f6" fill="url(#ovCreated)" strokeWidth={2} isAnimationActive={false} />
                  <Area type="monotone" dataKey="completed" name={tr('Hoàn thành')} stroke="#10b981" fill="url(#ovDone)" strokeWidth={2} isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="flex items-center gap-4 text-13 text-muted-foreground">
              <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-[#3b82f6]" />{trc('chú thích biểu đồ', 'Tạo mới')}</span>
              <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-[#10b981]" />{tr('Hoàn thành')}</span>
            </div>
          </SectionCard>

          <SectionCard title={tr('Phân bổ theo trạng thái')}>
            <div className="relative mx-auto h-44 w-44">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={slices.filter(s => s.count > 0)} dataKey="count" nameKey="status" innerRadius="68%" outerRadius="100%" paddingAngle={2} stroke="none" isAnimationActive={false}>
                    {slices.filter(s => s.count > 0).map(s => <Cell key={s.status} fill={STATUS_COLOR[s.status]} />)}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-2xl font-semibold tabular-nums text-foreground">{total}</span>
                <span className="text-13 text-muted-foreground">{tr('Công việc')}</span>
              </div>
            </div>
            <ul className="space-y-2">
              {OVERVIEW_STATUSES.map(status => {
                const slice = slices.find(s => s.status === status)!;
                return (
                  <li key={status} className="flex items-center gap-2 text-sm">
                    <span className="size-2 shrink-0 rounded-full" style={{ background: STATUS_COLOR[status] }} />
                    <span className="min-w-0 flex-1 truncate text-foreground">{STATUS_LABEL[status]}</span>
                    <span className="w-10 text-right tabular-nums text-muted-foreground">{slice.percent}%</span>
                    <span className="w-8 text-right tabular-nums font-medium text-foreground">{slice.count}</span>
                  </li>
                );
              })}
            </ul>
          </SectionCard>
        </div>
      )}

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-5">
        <SectionCard
          title={tr('Công việc gần đây')}
          className="min-w-0"
          actions={(
            <div className="flex flex-wrap items-center gap-3">
              <SegmentedControl<RecentMode>
                size="sm"
                aria-label={tr('Lọc công việc')}
                value={recentMode}
                onValueChange={setRecentMode}
                items={[
                  { value: 'all', label: tr('Tất cả') },
                  { value: 'mine', label: tr('Của tôi') },
                  { value: 'assigned', label: tr('Tôi giao') },
                  { value: 'watching', label: tr('Theo dõi') },
                ]}
              />
              <Button variant="ghost" size="sm" onClick={() => goErp('tasks')}>{tr('Xem tất cả')} →</Button>
            </div>
          )}
        >
          {recent.length === 0 ? (
            <EmptyState compact title={tr('Không có công việc phù hợp')} />
          ) : (
            <ul className="divide-y divide-border">
              {recent.map(task => (
                <li key={task.id}>
                  <button
                    type="button"
                    onClick={() => goErp('tasks')}
                    className="flex w-full min-w-0 items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-muted/60"
                  >
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{task.title}</span>
                    <span className="shrink-0 whitespace-nowrap text-13 tabular-nums text-muted-foreground">{fmtDate(task.due_date ?? task.updated_at)}</span>
                    {task.assignees?.[0] ? <EmployeeAvatar employeeId={task.assignees[0]} size={24} /> : <span className="size-6 shrink-0" />}
                    <span className="flex w-9 shrink-0 items-center gap-1 text-13 tabular-nums text-muted-foreground">
                      <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
                      {task.comment_count ?? 0}
                    </span>
                    <span className="w-20 shrink-0 text-right"><StatusBadge value={task.status} /></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <div className="flex min-w-0 flex-col gap-5">
          <SectionCard title={tr('Lịch sắp tới')} actions={<Button variant="ghost" size="sm" onClick={() => goErp('calendar')}>{tr('Xem lịch')} →</Button>}>
            {upcoming.length === 0 ? (
              <EmptyState compact title={tr('Chưa có lịch sắp tới')} />
            ) : (
              <ul className="space-y-3">
                {upcoming.map(event => {
                  const start = new Date(event.start_at);
                  return (
                    <li key={event.id} className="flex min-w-0 items-center gap-3">
                      <span className="flex size-11 shrink-0 flex-col items-center justify-center rounded-lg bg-muted leading-tight">
                        <span className="text-base font-semibold tabular-nums text-foreground">{start.getDate()}</span>
                        <span className="text-10 text-muted-foreground">{fmtTileMonth(event.start_at)}</span>
                      </span>
                      <span className="size-2 shrink-0 rounded-full" style={{ background: event.color || '#3b82f6' }} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-foreground">{erpEventTitle(event.title)}</div>
                        <div className="text-13 text-muted-foreground">{upcomingTimeText(event)}</div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </SectionCard>

          <SectionCard title={tr('Thao tác nhanh')}>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-3">
              {quickActions.filter(a => a.show).map(action => (
                <button
                  key={action.label}
                  type="button"
                  onClick={action.run}
                  className="press flex h-10 min-w-0 items-center gap-2 rounded-lg border border-border bg-card px-3 text-left text-sm text-foreground hover:bg-muted/60"
                >
                  <span className={`shrink-0 ${action.iconClass}`}>{action.icon}</span>
                  <span className="min-w-0 truncate">{action.label}</span>
                </button>
              ))}
            </div>
          </SectionCard>
        </div>
      </div>
    </div>
  );
}
