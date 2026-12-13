import React, { useEffect, useMemo, useState } from 'react';
import DataAccessor from '@/lib/data/DataAccessor';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useErpEmployeeStore } from '@/store/erp/erpEmployeeStore';
import { ERP_DATE_FILTER_OPTIONS, getDefaultCustomRange, resolveErpDateRange, startOfDay, endOfDay, type ErpDateFilterPreset } from '../shared/erpDateFilters';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  PieChart, Pie, Cell, AreaChart, Area, Legend,
} from 'recharts';
import type { ErpCalendarEvent, ErpTask } from '../../../../models/erp';
import PageLoading from '@/components/common/PageLoading';
import { tr, appLocale } from '../../../../shared/i18n';
import { rem } from '@/lib/app/uiScale';
import { useFrameRem } from '@/hooks/layout/useFrameRem';
import { Button, Card, DateInput, Select } from '@/components/ui';

const CHART_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4'];

function ChartCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="p-6">
      <h3 className="text-sm font-semibold text-foreground mb-4">{title}</h3>
      {children}
    </Card>
  );
}

/** Flat KPI card: neutral surface, only the icon carries the colour. */
function MetricCard({ label, value, tone, icon }: { label: string; value: number; tone: string; icon: React.ReactNode }) {
  return (
    <Card className="flex flex-col gap-2 p-5">
      <div className="flex items-center gap-2">
        <span className={`shrink-0 ${tone}`}>{icon}</span>
        <span className="min-w-0 text-sm text-muted-foreground">{label}</span>
      </div>
      <span className="text-2xl font-semibold tabular-nums text-foreground">{value.toLocaleString(appLocale())}</span>
    </Card>
  );
}

function MetricIcon({ children }: { children: React.ReactNode }) {
  return (
    <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}
const KPI_ICONS = {
  alert: <MetricIcon><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></MetricIcon>,
  user: <MetricIcon><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></MetricIcon>,
  clock: <MetricIcon><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></MetricIcon>,
  leave: <MetricIcon><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></MetricIcon>,
  file: <MetricIcon><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /></MetricIcon>,
};

const fmtAxisDay = (ts: number) => new Intl.DateTimeFormat(appLocale(), { day: 'numeric', month: 'numeric' }).format(ts);

/** Legend text stays neutral; only the colour swatch carries the series colour. */
const legendText = (value: string) => <span className="text-muted-foreground">{value}</span>;

function ReportTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-card border border-input rounded-xl px-3 py-2 text-xs shadow-xl">
      {label && <div className="text-foreground font-medium mb-1">{label}</div>}
      {payload.map((item: any) => (
        <div key={item.dataKey} className="flex items-center justify-between gap-4">
          <span className="text-foreground/80">{item.name}</span>
          <span style={{ color: item.color || item.fill }}>{item.value}</span>
        </div>
      ))}
    </div>
  );
}

export default function ErpReportsPage() {
  const { employees, loadEmployees } = useEmployeeStore();
  // 6 KPI cards: one row when the frame is wide, 3 + 3, then 2 + 2 + 2 (measured in rem, no media query)
  const [metricsRef, metricsRem] = useFrameRem<HTMLDivElement>();
  const metricCols = metricsRem >= 75 ? 'grid-cols-6' : metricsRem >= 40 ? 'grid-cols-3' : 'grid-cols-2';
  const { profiles, departments, loadProfiles, loadDepartments, pendingLeaves, loadPendingLeaves } = useErpEmployeeStore();
  const [tasks, setTasks] = useState<ErpTask[]>([]);
  const [events, setEvents] = useState<ErpCalendarEvent[]>([]);
  const [attendance, setAttendance] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [dateFilter, setDateFilter] = useState<ErpDateFilterPreset>('last30');
  const [customDateRange, setCustomDateRange] = useState(() => getDefaultCustomRange());

  const activeRange = useMemo(() => resolveErpDateRange(dateFilter, customDateRange), [customDateRange, dateFilter]);
  const rangeStart = activeRange?.from ?? startOfDay(Date.now() - 29 * 86400_000);
  const todayEnd = activeRange?.to ?? endOfDay(Date.now());
  const periodDays = useMemo(() => Math.max(1, Math.ceil((todayEnd - rangeStart + 1) / 86400_000)), [rangeStart, todayEnd]);
  const forecastEnd = useMemo(() => endOfDay(Date.now() + 14 * 86400_000), []);

  const reload = async () => {
    setLoading(true);
    await Promise.all([loadEmployees(), loadProfiles(), loadDepartments(), loadPendingLeaves()]);

    // DataAccessor: employees (admin) read from the owner via REST. On read error → keep the numbers currently shown
    const [taskRes, eventRes, attendanceRes]: any[] = await Promise.all([
      DataAccessor.erpTasks({ archived: false }),
      DataAccessor.erpCalendarEvents({ from: rangeStart, to: forecastEnd }),
      DataAccessor.erpAttendanceList({ all: true, from: new Date(rangeStart).toISOString().slice(0, 10), to: new Date(todayEnd).toISOString().slice(0, 10) }),
    ]);

    if (taskRes?.success) setTasks(taskRes.tasks || []);
    if (eventRes?.success) setEvents(eventRes.events || []);
    if (attendanceRes?.success) setAttendance(attendanceRes.list || []);
    setLoading(false);
  };

  useEffect(() => {
    if (!activeRange) return;
    reload();
  }, [activeRange, dateFilter]);

  const employeeName = (employeeId: string) => employees.find((employee: any) => employee.employee_id === employeeId)?.display_name || employeeId;

  const summary = useMemo(() => {
    const now = Date.now();
    const windowTasks = tasks.filter(task => {
      const markers = [task.created_at, task.updated_at, task.completed_at, task.due_date].filter((value): value is number => typeof value === 'number');
      return markers.some(value => value >= rangeStart && value <= todayEnd) || (!!task.due_date && task.due_date < now && !['done', 'cancelled'].includes(task.status));
    });
    const overdueTasks = tasks.filter(task => !!task.due_date && task.due_date < now && !['done', 'cancelled'].includes(task.status));
    const unassignedTasks = tasks.filter(task => !task.assignees?.length);
    const tasksDueSoon = tasks.filter(task => !!task.due_date && task.due_date >= now && task.due_date <= forecastEnd && !['done', 'cancelled'].includes(task.status));
    const todayAttendanceEmployeeIds = new Set(attendance.filter(item => item.date === new Date().toISOString().slice(0, 10)).map(item => item.employee_id));
    const activeEmployees = employees.filter((employee: any) => employee.is_active);
    const missingCheckIn = activeEmployees.filter((employee: any) => !todayAttendanceEmployeeIds.has(employee.employee_id));
    const employeesWithoutProfile = activeEmployees.filter((employee: any) => !profiles.some(profile => profile.employee_id === employee.employee_id));
    const departmentsWithoutManager = departments.filter(department => !department.manager_employee_id);
    const upcomingEvents = events.filter(event => event.start_at >= Date.now()).sort((a, b) => a.start_at - b.start_at);

    const taskStatusData = [
      { name: tr('Cần làm'), value: windowTasks.filter(task => task.status === 'todo').length },
      { name: tr('Đang làm'), value: windowTasks.filter(task => task.status === 'doing').length },
      { name: tr('Xem xét'), value: windowTasks.filter(task => task.status === 'review').length },
      { name: tr('Hoàn thành'), value: windowTasks.filter(task => task.status === 'done').length },
      { name: tr('Đã huỷ'), value: windowTasks.filter(task => task.status === 'cancelled').length },
    ];

    const taskPriorityData = [
      { name: tr('Thấp'), value: windowTasks.filter(task => task.priority === 'low').length },
      { name: tr('Bình thường'), value: windowTasks.filter(task => task.priority === 'normal').length },
      { name: tr('Cao'), value: windowTasks.filter(task => task.priority === 'high').length },
      { name: tr('Khẩn cấp'), value: windowTasks.filter(task => task.priority === 'urgent').length },
    ].filter(item => item.value > 0);

    const dailyTrendData = Array.from({ length: periodDays }, (_, index) => {
      const dayTs = startOfDay(rangeStart + index * 86400_000);
      const dayEnd = endOfDay(dayTs);
      return {
        day: fmtAxisDay(dayTs),
        taskMoi: tasks.filter(task => task.created_at >= dayTs && task.created_at <= dayEnd).length,
        taskXong: tasks.filter(task => (task.completed_at ?? 0) >= dayTs && (task.completed_at ?? 0) <= dayEnd).length,
        suKien: events.filter(event => event.start_at >= dayTs && event.start_at <= dayEnd).length,
      };
    });

    const attendanceByDay = Array.from({ length: periodDays }, (_, index) => {
      const dayTs = startOfDay(rangeStart + index * 86400_000);
      const dayKey = new Date(dayTs).toISOString().slice(0, 10);
      return {
        day: fmtAxisDay(dayTs),
        checkIn: attendance.filter(item => item.date === dayKey && item.check_in_at).length,
      };
    });

    return {
      overdueTasks,
      unassignedTasks,
      tasksDueSoon,
      missingCheckIn,
      employeesWithoutProfile,
      departmentsWithoutManager,
      upcomingEvents,
      taskStatusData,
      taskPriorityData,
      dailyTrendData,
      attendanceByDay,
    };
  }, [attendance, departments, employees, events, forecastEnd, profiles, rangeStart, tasks, todayEnd]);

  const sections = [
    {
      title: tr('Task cần theo dõi'),
      empty: tr('Không có task nổi bật cần theo dõi'),
      items: [
        ...summary.overdueTasks.slice(0, 5).map(task => ({ key: `overdue-${task.id}`, title: task.title, meta: tr('Quá hạn'), tone: 'text-destructive' })),
        ...summary.unassignedTasks.slice(0, 5).map(task => ({ key: `unassigned-${task.id}`, title: task.title, meta: tr('Chưa có người thực hiện'), tone: 'text-warning' })),
      ],
    },
    {
      title: tr('Nhân sự cần xử lý'),
      empty: tr('Nhân sự đã đồng bộ ổn'),
      items: [
        ...summary.missingCheckIn.slice(0, 5).map((employee: any) => ({ key: `attendance-${employee.employee_id}`, title: employee.display_name, meta: tr('Chưa check-in hôm nay'), tone: 'text-destructive' })),
        ...summary.employeesWithoutProfile.slice(0, 5).map((employee: any) => ({ key: `profile-${employee.employee_id}`, title: employee.display_name, meta: tr('Thiếu hồ sơ ERP'), tone: 'text-violet-600 dark:text-violet-400' })),
      ],
    },
    {
      title: tr('Nghỉ phép chờ duyệt'),
      empty: tr('Không có đơn nghỉ cần duyệt'),
      items: pendingLeaves.slice(0, 6).map((leave: any) => ({
        key: `leave-${leave.id}`,
        title: employeeName(leave.requester_id),
        meta: `${leave.leave_type} · ${leave.start_date} → ${leave.end_date}`,
        tone: 'text-warning',
      })),
    },
  ];

  return (
    <div className="h-full overflow-auto p-6 space-y-5 bg-background">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-primary">
            <MetricIcon><path d="M3 3v18h18" /><path d="M7 15l4-4 3 3 5-7" /></MetricIcon>
          </span>
          <div className="min-w-0">
            <h2 className="text-15 font-semibold text-foreground">{tr('Báo cáo ERP trực quan')}</h2>
            <p className="text-13 text-muted-foreground">{tr('Tiến độ công việc, lịch và chấm công theo khoảng thời gian')}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select controlSize="sm"
            value={dateFilter}
            onChange={e => setDateFilter(e.target.value as ErpDateFilterPreset)}

          >
            {ERP_DATE_FILTER_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </Select>
          {dateFilter === 'custom' && (
            <>
              <DateInput
                type="date"
                controlSize="sm"
                wrapperClassName="w-auto"
                className="w-auto"
                value={customDateRange.from}
                onChange={e => setCustomDateRange(current => ({ ...current, from: e.target.value }))}
              />
              <DateInput
                type="date"
                controlSize="sm"
                wrapperClassName="w-auto"
                className="w-auto"
                value={customDateRange.to}
                onChange={e => setCustomDateRange(current => ({ ...current, to: e.target.value }))}
              />
            </>
          )}
          <Button variant="outline" size="sm" onClick={reload}>{tr('Làm mới')}</Button>
        </div>
      </div>

      <div ref={metricsRef} className={`grid gap-4 ${metricCols}`}>
        <MetricCard label={tr('Task quá hạn')} value={summary.overdueTasks.length} tone="text-destructive" icon={KPI_ICONS.alert} />
        <MetricCard label={tr('Task chưa phân công')} value={summary.unassignedTasks.length} tone="text-warning" icon={KPI_ICONS.user} />
        <MetricCard label={tr('Task đến hạn sắp tới')} value={summary.tasksDueSoon.length} tone="text-primary" icon={KPI_ICONS.clock} />
        <MetricCard label={tr('Đơn nghỉ chờ duyệt')} value={pendingLeaves.length} tone="text-warning" icon={KPI_ICONS.leave} />
        <MetricCard label={tr('Chưa check-in hôm nay')} value={summary.missingCheckIn.length} tone="text-destructive" icon={KPI_ICONS.clock} />
        <MetricCard label={tr('Thiếu hồ sơ ERP')} value={summary.employeesWithoutProfile.length} tone="text-violet-600 dark:text-violet-400" icon={KPI_ICONS.file} />
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,24rem),1fr))] gap-5">
        <ChartCard title={tr('Phân bổ trạng thái task')}>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summary.taskStatusData}>
                <CartesianGrid stroke="rgb(var(--border))" strokeWidth={1} vertical={false} />
                <XAxis dataKey="name" stroke="#94a3b8" fontSize={rem(11)} />
                <YAxis stroke="#94a3b8" fontSize={rem(11)} allowDecimals={false} />
                <Tooltip content={<ReportTooltip />} />
                <Bar dataKey="value" name={tr('Số task')} fill="#3b82f6" radius={[6, 6, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>

        <ChartCard title={tr('Tỷ trọng độ ưu tiên')}>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={summary.taskPriorityData} dataKey="value" nameKey="name" innerRadius={55} outerRadius={90} paddingAngle={3} isAnimationActive={false}>
                  {summary.taskPriorityData.map((entry, index) => <Cell key={entry.name} fill={CHART_COLORS[index % CHART_COLORS.length]} />)}
                </Pie>
                <Tooltip content={<ReportTooltip />} />
                <Legend wrapperStyle={{ fontSize: rem(12) }} formatter={legendText} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>

        <ChartCard title={tr('Xu hướng task và lịch theo ngày')}>
          <div className="h-80">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={summary.dailyTrendData}>
                <CartesianGrid stroke="rgb(var(--border))" strokeWidth={1} vertical={false} />
                <XAxis dataKey="day" stroke="#94a3b8" fontSize={rem(11)} />
                <YAxis stroke="#94a3b8" fontSize={rem(11)} allowDecimals={false} />
                <Tooltip content={<ReportTooltip />} />
                <Legend wrapperStyle={{ fontSize: rem(12) }} formatter={legendText} />
                <Area type="monotone" dataKey="taskMoi" name={tr('Task mới')} stroke="#3b82f6" fill="#3b82f6" fillOpacity={0.25} isAnimationActive={false} />
                <Area type="monotone" dataKey="taskXong" name={tr('Task hoàn thành')} stroke="#10b981" fill="#10b981" fillOpacity={0.25} isAnimationActive={false} />
                <Area type="monotone" dataKey="suKien" name={tr('Sự kiện')} stroke="#a855f7" fill="#a855f7" fillOpacity={0.2} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>

        <ChartCard title={tr('Chấm công theo ngày')}>
          <div className="h-80">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summary.attendanceByDay}>
                <CartesianGrid stroke="rgb(var(--border))" strokeWidth={1} vertical={false} />
                <XAxis dataKey="day" stroke="#94a3b8" fontSize={rem(11)} />
                <YAxis stroke="#94a3b8" fontSize={rem(11)} allowDecimals={false} />
                <Tooltip content={<ReportTooltip />} />
                <Bar dataKey="checkIn" name={tr('Số người check-in')} fill="#06b6d4" radius={[6, 6, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,24rem),1fr))] gap-5">
        {sections.map(section => (
          <Card key={section.title} className="p-6">
            <h3 className="text-sm font-semibold text-foreground mb-4">{section.title}</h3>
            {loading ? (
              <PageLoading variant="inline" text={tr('Đang tải báo cáo...')} />
            ) : section.items.length === 0 ? (
              <div className="text-sm text-muted-foreground">{section.empty}</div>
            ) : (
              <div className="space-y-2">
                {section.items.map(item => (
                  <div key={item.key} className="rounded-lg border border-border bg-card px-3 py-2">
                    <div className="text-sm text-foreground truncate">{item.title}</div>
                    <div className={`text-xs mt-1 ${item.tone}`}>{item.meta}</div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        ))}
      </div>
    </div>
  );
}
