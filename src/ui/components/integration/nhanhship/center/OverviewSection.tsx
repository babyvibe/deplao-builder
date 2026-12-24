/**
 * Trung tâm Ship Nhanh → Tổng quan: the four numbers with the change against the previous period, a daily chart
 * (orders or collected COD), the delivery success rate and the latest orders.
 * Order counts come from GET stats (the server counts by day); COD is summed on this machine.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { rem, scalePx, useUiScale } from '@/lib/app/uiScale';
import { cn } from '@/lib/cn';
import { Button, Card, CardContent, CardHeader, CardTitle, EmptyState } from '@/components/ui';
import { Notice, SegmentedControl } from '@/components/settings/settingsUi';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import { shipCall, type ShipCallError } from '@/lib/integrations/nhanhship/api';
import { formatShipDate, formatVnd } from '@/lib/integrations/nhanhship/format';
import {
  carrierDisplayName, deltaText, isoDay, numberText, pageDisplayName, shortDay,
} from './display';
import { CenterLoading, PageLabel, SectionToolbar, StatTile, StatusBadge, TONE_TEXT } from './centerUi';
import type { ShipCenterSectionProps } from './centerTypes';
import type { ShipOrderView, ShipStats } from '../../../../../shared/integrations/nhanhship/types';
import { tr, trc } from '../../../../../shared/i18n';
import {
  AlertIcon, BarChartIcon, CheckCircleIcon, PackageIcon, RefreshIcon, TruckIcon,
} from '@/components/common/icons';

const PERIOD_DAYS = 7;

/** Chart colours follow the theme tokens (light and dark). */
const CHART = {
  created: 'rgb(var(--primary))',
  delivered: 'rgb(var(--success))',
  failed: 'rgb(var(--destructive))',
  cod: 'rgb(var(--info))',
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

interface StatsResult extends ShipStats {
  cod?: { total: number; days: Array<{ day: string; amount: number }> };
}

interface SummaryResult {
  byGroup: Record<string, number>;
  total: number;
  sendFailed: number;
}

function periodRange(daysBackFrom: number, daysBackTo: number): { from: string; to: string } {
  const end = new Date();
  end.setDate(end.getDate() - daysBackTo);
  const start = new Date();
  start.setDate(start.getDate() - daysBackFrom);
  return { from: isoDay(start), to: isoDay(end) };
}

/** Change against the previous period, coloured up (success) / down (danger), or "bằng kỳ trước". */
function DeltaHint({ current, previous }: { current: number; previous: number }) {
  const diff = current - previous;
  const text = deltaText(current, previous);
  if (!diff || !text) return <span>{tr('bằng kỳ trước')}</span>;
  return <span className={diff > 0 ? TONE_TEXT.success : TONE_TEXT.danger}>{text}</span>;
}

export default function OverviewSection({ ctx }: ShipCenterSectionProps) {
  // Re-render the chart when the root font size changes: its bar and margin sizes use scalePx().
  useUiScale();
  const accounts = useAccountStore((s) => s.accounts);
  const carriers = useNhanhShipStore((s) => s.carriers);
  const loadCarriers = useNhanhShipStore((s) => s.loadCarriers);
  const upsertOrders = useNhanhShipStore((s) => s.upsertOrders);
  const ticketAnswers = useNhanhShipStore((s) => s.attention.ticketAnswers);
  const shipPages = useNhanhShipStore((s) => s.state?.pages || []);

  const [stats, setStats] = useState<StatsResult | null>(null);
  const [prevStats, setPrevStats] = useState<StatsResult | null>(null);
  const [summary, setSummary] = useState<SummaryResult | null>(null);
  const [latest, setLatest] = useState<ShipOrderView[]>([]);
  const [chartMode, setChartMode] = useState<'orders' | 'cod'>('orders');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => { void loadCarriers(); }, [loadCarriers]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError('');
      const current = periodRange(PERIOD_DAYS - 1, 0);
      const previous = periodRange(PERIOD_DAYS * 2 - 1, PERIOD_DAYS);
      const query = ctx.pageId ? { pageId: ctx.pageId } : {};
      const [cur, prev, sum, list] = await Promise.all([
        shipCall<StatsResult>('getStats', { ...current, ...query }),
        shipCall<StatsResult>('getStats', { ...previous, ...query }),
        shipCall<SummaryResult>('getOrdersSummary', query),
        shipCall<{ items: ShipOrderView[] }>('listOrders', { ...query, limit: 8 }),
      ]) as [
        { ok: true; data: StatsResult } | { ok: false; error: ShipCallError },
        { ok: true; data: StatsResult } | { ok: false; error: ShipCallError },
        { ok: true; data: SummaryResult } | { ok: false; error: ShipCallError },
        { ok: true; data: { items: ShipOrderView[] } } | { ok: false; error: ShipCallError },
      ];
      if (cancelled) return;
      if (cur.ok) setStats(cur.data); else setStats(null);
      if (prev.ok) setPrevStats(prev.data); else setPrevStats(null);
      if (sum.ok) setSummary(sum.data); else setSummary(null);
      if (list.ok && Array.isArray(list.data?.items)) {
        setLatest(list.data.items);
        upsertOrders(list.data.items);
      } else {
        setLatest([]);
      }
      if (cur.ok === false) setError(cur.error.message);
      setLoading(false);
    };
    void load();
    return () => { cancelled = true; };
  }, [ctx.pageId, reloadTick, upsertOrders]);

  const totals = stats?.totals || {};
  const prevTotals = prevStats?.totals || {};
  const created = Number(totals.created || 0);
  const delivered = Number(totals.delivered || 0);
  const failed = Number(totals.failed || 0);
  const returning = Number(totals.returning || 0);
  const returned = Number(totals.returned || 0);
  const inTransit = Number(summary?.byGroup?.in_transit || 0);
  const attention = Number(summary?.byGroup?.failed || 0)
    + Number(summary?.byGroup?.returning || 0)
    + Number(summary?.sendFailed || 0)
    + (ctx.pageId ? 0 : ticketAnswers);

  const successBase = delivered + failed + returning + returned;
  const successRate = successBase > 0 ? Math.round((delivered / successBase) * 100) : 0;

  const chartData = useMemo(() => {
    const codByDay = new Map<string, number>();
    for (const item of stats?.cod?.days || []) codByDay.set(String(item.day), Number(item.amount) || 0);
    return (stats?.days || []).map((day) => ({
      day: shortDay(day.day),
      rawDay: day.day,
      created: Number(day.created || 0),
      delivered: Number(day.delivered || 0),
      failed: Number(day.failed || 0),
      cod: codByDay.get(String(day.day)) || 0,
    }));
  }, [stats]);

  const refresh = useCallback(() => setReloadTick((tick) => tick + 1), []);

  const openOrder = (order: ShipOrderView) => {
    ctx.openSection('orders', { appOrderId: order.appOrderId, orderCode: order.orderCode || undefined });
  };

  const pageName = ctx.pageId
    ? pageDisplayName(accounts, shipPages.find((page) => page.pageId === ctx.pageId)?.accountId)
    : '';

  const legend = chartMode === 'orders'
    ? [
      { color: CHART.created, label: trc('chú thích biểu đồ', 'Tạo mới') },
      { color: CHART.delivered, label: tr('Giao thành công') },
      { color: CHART.failed, label: tr('Giao thất bại') },
    ]
    : [{ color: CHART.cod, label: tr('Thu hộ') }];

  return (
    <div>
      <SectionToolbar
        title={tr('{{days}} ngày gần nhất', { days: PERIOD_DAYS })}
        description={pageName
          ? tr('Page {{name}} · so với {{days}} ngày trước', { name: pageName, days: PERIOD_DAYS })
          : tr('Mọi page · so với {{days}} ngày trước', { days: PERIOD_DAYS })}
        actions={(
          <Button variant="outline" size="sm" leftIcon={<RefreshIcon className="h-4 w-4" />} loading={loading} onClick={refresh}>
            {tr('Làm mới')}
          </Button>
        )}
      />

      {error ? <Notice tone="destructive" className="mb-4">{error}</Notice> : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          icon={PackageIcon}
          tone="primary"
          label={tr('Tổng đơn')}
          value={numberText(created)}
          hint={<DeltaHint current={created} previous={Number(prevTotals.created || 0)} />}
        />
        <StatTile icon={TruckIcon} tone="info" label={tr('Đang giao')} value={numberText(inTransit)} hint={tr('đơn đang trên đường')} />
        <StatTile
          icon={CheckCircleIcon}
          tone="success"
          label={tr('Giao thành công')}
          value={numberText(delivered)}
          hint={<DeltaHint current={delivered} previous={Number(prevTotals.delivered || 0)} />}
        />
        <StatTile
          icon={AlertIcon}
          tone={attention > 0 ? 'warning' : 'neutral'}
          label={tr('Cần xử lý')}
          value={numberText(attention)}
          hint={tr('giao thất bại, đang hoàn, chưa gửi hãng, khiếu nại')}
          title={tr('Mở các đơn cần xử lý')}
          onClick={() => ctx.openSection('orders', { group: 'attention' })}
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            actions={(
              <SegmentedControl
                label={tr('Kiểu biểu đồ')}
                value={chartMode}
                onChange={setChartMode}
                options={[
                  { value: 'orders', label: tr('Số đơn') },
                  { value: 'cod', label: tr('Thu hộ') },
                ]}
              />
            )}
          >
            <CardTitle className="text-sm">{tr('Đơn theo ngày')}</CardTitle>
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              {legend.map((item) => (
                <span key={item.label} className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: item.color }} aria-hidden="true" />
                  {item.label}
                </span>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            <div className="h-56">
              {chartData.length ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 4, right: scalePx(8), bottom: 0, left: -scalePx(18) }} barCategoryGap="28%" barGap={2}>
                    <CartesianGrid strokeDasharray="3 3" stroke={CHART.grid} vertical={false} />
                    <XAxis dataKey="day" tick={{ fontSize: rem(11), fill: CHART.tick }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: rem(11), fill: CHART.tick }} axisLine={false} tickLine={false} allowDecimals={chartMode !== 'orders'} />
                    <Tooltip
                      cursor={{ fill: CHART.cursor }}
                      contentStyle={TOOLTIP_STYLE}
                      labelStyle={{ color: 'rgb(var(--foreground))' }}
                      itemStyle={{ color: 'rgb(var(--foreground))' }}
                      formatter={(value: any) => (chartMode === 'cod' ? [formatVnd(Number(value)), tr('Thu hộ')] : [numberText(Number(value)), tr('Số đơn')])}
                    />
                    {chartMode === 'orders' ? (
                      <>
                        <Bar dataKey="created" name={trc('chú thích biểu đồ', 'Tạo mới')} fill={CHART.created} radius={[3, 3, 0, 0]} maxBarSize={scalePx(22)} />
                        <Bar dataKey="delivered" name={tr('Giao thành công')} fill={CHART.delivered} radius={[3, 3, 0, 0]} maxBarSize={scalePx(22)} />
                        <Bar dataKey="failed" name={tr('Giao thất bại')} fill={CHART.failed} radius={[3, 3, 0, 0]} maxBarSize={scalePx(22)} />
                      </>
                    ) : (
                      <Bar dataKey="cod" name={tr('Thu hộ')} fill={CHART.cod} radius={[3, 3, 0, 0]} maxBarSize={scalePx(22)} />
                    )}
                  </BarChart>
                </ResponsiveContainer>
              ) : loading ? (
                <CenterLoading className="h-full py-0" />
              ) : (
                <EmptyState
                  compact
                  className="h-full"
                  icon={<BarChartIcon className="h-5 w-5" />}
                  title={tr('Chưa có đơn trong kỳ này')}
                />
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{tr('Tỉ lệ giao thành công')}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className={cn('text-3xl font-semibold tabular-nums', TONE_TEXT.success)}>{successRate}%</p>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-green-500" style={{ width: `${successRate}%` }} />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {tr('{{ok}} / {{all}} đơn đã giao xong', { ok: numberText(delivered), all: numberText(successBase) })}
            </p>
            <div className="my-4 h-px bg-border" />
            <p className="text-xs font-medium text-muted-foreground">{tr('Tổng thu hộ')}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-foreground">{formatVnd(stats?.cod?.total || 0)}</p>
            <p className="mt-1 text-xs text-muted-foreground">{tr('Đối soát tiền trên ship.nhanh.vn')}</p>
          </CardContent>
        </Card>
      </div>

      <Card className="mt-4 overflow-hidden">
        <CardHeader
          className="pb-3"
          actions={(
            <Button variant="link" size="sm" onClick={() => ctx.openSection('orders')}>
              {tr('Xem tất cả')}
            </Button>
          )}
        >
          <CardTitle className="text-sm">{tr('Đơn mới nhất')}</CardTitle>
        </CardHeader>
        <CardContent padding="none" className="border-t border-border">
          {latest.length ? (
            <ul className="divide-y divide-border">
              {latest.map((order) => {
                const receiver = order.local?.customerName || order.local?.receiver?.name || '';
                const carrier = carrierDisplayName(carriers, order);
                return (
                  <li key={order.appOrderId}>
                    <button
                      type="button"
                      onClick={() => openOrder(order)}
                      className="grid w-full grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_6rem_auto] items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/50"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[0.8125rem] font-medium text-foreground">{order.orderCode || tr('Đang tạo…')}</span>
                        {receiver ? <span className="block truncate text-xs text-muted-foreground">{receiver}</span> : null}
                      </span>
                      <PageLabel accountId={order.accountId} size={20} />
                      <span className="truncate text-xs text-muted-foreground">{carrier}</span>
                      <span className="text-xs text-muted-foreground">
                        {order.createdAt ? formatShipDate(order.createdAt, { dateOnly: true }) : ''}
                      </span>
                      <StatusBadge group={order.statusGroup} />
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : loading ? (
            <CenterLoading text={tr('Đang tải…')} />
          ) : (
            <EmptyState compact icon={<PackageIcon className="h-5 w-5" />} title={tr('Chưa có đơn nào')} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
