/**
 * Campaign detail → Tổng quan charts: sends per day, contact status donut and the most common errors.
 * Everything is derived from the already loaded contact rows (status, sent_at, error); no extra backend call.
 */
import React, { useMemo } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { rem, scalePx, useUiScale } from '@/lib/app/uiScale';
import { cn } from '@/lib/cn';
import { Card } from '@/components/ui';
import { campaignStatusParts, contactStatusOf, type CampaignContactStats } from '@/lib/crm/campaignView';
import { localDayBuckets } from '../../../../shared/analytics/localTimeBuckets';
import { tr, appLocale } from '../../../../shared/i18n';

/** Chart colours follow the theme tokens (light and dark). */
const CHART = {
  sent: 'rgb(var(--success))',
  failed: 'rgb(var(--destructive))',
  sending: 'rgb(var(--info))',
  waiting: 'rgb(var(--muted-foreground))',
  grid: 'rgb(var(--border))',
  tick: 'rgb(var(--muted-foreground))',
  cursor: 'rgb(var(--muted))',
};

const TOOLTIP_STYLE: React.CSSProperties = {
  background: 'rgb(var(--popover))',
  border: '1px solid rgb(var(--border))',
  color: 'rgb(var(--foreground))',
  borderRadius: rem(8),
  fontSize: '0.75rem',
};

const MAX_DAYS = 30;
const MAX_ERRORS = 5;

function ChartCard({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <Card className={cn('min-w-0 p-4', className)}>
      <p className="mb-3 text-11 font-semibold uppercase tracking-wide text-subtle-foreground">{title}</p>
      {children}
    </Card>
  );
}

/** Parses a local "YYYY-MM-DD" key into the timestamp of that local day's start. */
function dayKeyToTs(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1).getTime();
}

export interface SendDayCount { day: string; sent: number; failed: number }

/**
 * Stacked columns: sent + failed per local day, from the first to the last day with a send log
 * (up to today while the campaign runs), at most the 30 days before the last day. Counts come from the send log.
 */
export function DailySendChart({ byDay, running, className }: { byDay: SendDayCount[] | null; running: boolean; className?: string }) {
  useUiScale();
  const data = useMemo(() => {
    if (!byDay || byDay.length === 0) return [];
    const perDay = new Map(byDay.map(row => [row.day, row]));
    const stamps = byDay.map(row => dayKeyToTs(row.day)).filter(ts => Number.isFinite(ts));
    if (stamps.length === 0) return [];
    const last = running ? Math.max(Math.max(...stamps), Date.now()) : Math.max(...stamps);
    const fmt = new Intl.DateTimeFormat(appLocale(), { day: 'numeric', month: 'numeric' });
    return localDayBuckets(Math.min(...stamps), last, MAX_DAYS).map(bucket => {
      const row = perDay.get(bucket.key);
      return { day: fmt.format(bucket.start), sent: row?.sent || 0, failed: row?.failed || 0 };
    });
  }, [byDay, running]);

  // Counts not loaded: hide the card. Loaded but empty: keep the card and its height with a hint.
  if (!byDay) return null;
  if (data.length === 0) {
    return (
      <ChartCard title={tr('Gửi theo ngày')} className={className}>
        <div className="flex items-center justify-center text-xs text-subtle-foreground" style={{ height: scalePx(176) }}>
          {tr('Chưa gửi tin nào')}
        </div>
      </ChartCard>
    );
  }
  return (
    <ChartCard title={tr('Gửi theo ngày')} className={className}>
      <div style={{ height: scalePx(176) }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={CHART.grid} strokeDasharray="3 3" />
            <XAxis dataKey="day" tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={scalePx(16)}
              tick={{ fill: CHART.tick, fontSize: rem(11) }} />
            <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={scalePx(32)}
              tick={{ fill: CHART.tick, fontSize: rem(11) }} />
            <Tooltip cursor={{ fill: CHART.cursor, opacity: 0.5 }} contentStyle={TOOLTIP_STYLE} />
            <Bar dataKey="sent" name={tr('Đã gửi')} stackId="day" fill={CHART.sent} maxBarSize={scalePx(28)}
              animationDuration={400} />
            <Bar dataKey="failed" name={tr('Lỗi')} stackId="day" fill={CHART.failed} maxBarSize={scalePx(28)}
              radius={[3, 3, 0, 0]} animationDuration={400} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </ChartCard>
  );
}

/** Donut of contact statuses with the total in the middle and a legend with counts and percentages. */
export function StatusDonut({ stats, className }: { stats: CampaignContactStats; className?: string }) {
  useUiScale();
  const slices = useMemo(() => {
    const parts = campaignStatusParts(stats);
    const list = [
      { key: 'sent', label: tr('Đã gửi'), value: parts.sent, color: CHART.sent },
      { key: 'waiting', label: tr('Đang chờ'), value: parts.waiting, color: CHART.waiting },
      { key: 'failed', label: tr('Lỗi'), value: parts.failed, color: CHART.failed },
    ];
    if (parts.sending > 0) list.splice(2, 0, { key: 'sending', label: tr('Đang gửi'), value: parts.sending, color: CHART.sending });
    return list;
  }, [stats.sent, stats.waiting, stats.failed, stats.sending]);
  const total = stats.total;
  if (total <= 0) return null;
  const size = scalePx(128);
  const locale = appLocale();
  return (
    <ChartCard title={tr('Trạng thái liên hệ')} className={className}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <div className="relative shrink-0" style={{ width: size, height: size }}>
          <PieChart width={size} height={size}>
            <Pie data={slices.filter(s => s.value > 0)} dataKey="value" nameKey="label" innerRadius="68%" outerRadius="100%"
              stroke="none" paddingAngle={1} animationDuration={400}>
              {slices.filter(s => s.value > 0).map(s => <Cell key={s.key} fill={s.color} />)}
            </Pie>
            <Tooltip contentStyle={TOOLTIP_STYLE} />
          </PieChart>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-lg font-semibold leading-5 tabular-nums text-foreground">{total.toLocaleString(locale)}</span>
            <span className="text-11 text-muted-foreground">{tr('Liên hệ')}</span>
          </div>
        </div>
        <ul className="min-w-0 flex-1 space-y-1.5 text-xs">
          {slices.map(s => (
            <li key={s.key} className="flex items-center gap-2">
              <span className="size-2 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{s.label}</span>
              <span className="font-medium tabular-nums text-foreground">{s.value.toLocaleString(locale)}</span>
              <span className="w-10 text-right tabular-nums text-subtle-foreground">{Math.round((s.value / total) * 100)}%</span>
            </li>
          ))}
        </ul>
      </div>
    </ChartCard>
  );
}

/** Top failure reasons (identical error texts grouped) as horizontal bars; a row opens the failed contacts. */
export function TopErrors({ contacts, onPick, className }: { contacts: any[]; onPick: () => void; className?: string }) {
  const rows = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of contacts) {
      if (contactStatusOf(c.status) !== 'failed') continue;
      const reason = String(c.error || '').trim().replace(/\s+/g, ' ');
      if (!reason) continue;
      counts.set(reason, (counts.get(reason) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_ERRORS);
  }, [contacts]);

  // Bars show each reason's share of all failed contacts
  const totalFailed = useMemo(() => contacts.filter(c => contactStatusOf(c.status) === 'failed').length, [contacts]);
  if (rows.length === 0) return null;
  return (
    <ChartCard title={tr('Lỗi thường gặp')} className={className}>
      <ul className="space-y-1">
        {rows.map(([reason, count]) => (
          <li key={reason}>
            <button type="button" onClick={onPick} title={reason}
              className="press-sm group block w-full rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50">
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span className="min-w-0 truncate text-foreground">{reason}</span>
                <span className="shrink-0 tabular-nums text-foreground">
                  <span className="font-semibold">{count.toLocaleString(appLocale())}</span>
                  <span className="ml-1.5 text-subtle-foreground">{Math.round((count / Math.max(1, totalFailed)) * 100)}%</span>
                </span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-destructive/60" style={{ width: `${Math.max(2, (count / Math.max(1, totalFailed)) * 100)}%` }} />
              </div>
            </button>
          </li>
        ))}
      </ul>
    </ChartCard>
  );
}
