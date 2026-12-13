/**
 * Trung tâm Ship Nhanh → Vận đơn: every page, newest first, loaded as the list scrolls.
 * Filters: status group, carrier, the employee who created it and a date range; search by code / carrier code / name / phone.
 * A row opens its detail right under it (OrderDetail). Drafts can be selected and sent to the carrier in one go, and the
 * filtered list exports to Excel.
 *
 * Only orders created through Deplao are here: Nhanh returns what the app asked for; orders typed on ship.nhanh.vn stay there.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { scalePx } from '@/lib/app/uiScale';
import { useAppStore } from '@/store/app/appStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { shipCall, type ShipCallError } from '@/lib/integrations/nhanhship/api';
import { formatShipDate, formatVnd } from '@/lib/integrations/nhanhship/format';
import { shipGroupLabel } from '@/lib/integrations/nhanhship/statusDisplay';
import { Button, Card, Checkbox, DateInput, EmptyState, Input, Select } from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import { showConfirm } from '@/components/common/ConfirmDialog';
import { feesTotal } from '../../../../../shared/integrations/nhanhship/rate';
import { SHIP_GROUP_ORDER } from '../../../../../shared/integrations/nhanhship/status';
import { NHANH_SHIP_WEB } from '../../../../../shared/integrations/nhanhship/constants';
import type { ShipCenterSectionProps } from './centerTypes';
import type { ShipOrderView } from '../../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../../shared/i18n';
import {
  ChevronDownIcon, DownloadIcon, ExternalLinkIcon, PackageIcon, RefreshIcon, SearchIcon, SendIcon,
} from '@/components/common/icons';
import OrderDetail from './OrderDetail';
import { carrierDisplayName, pageDisplayName } from './display';
import { CenterLoading, PageLabel, SectionToolbar, StatusBadge } from './centerUi';
import ipc from '@/lib/ipc';

const PAGE_SIZE = 50;
const EXPORT_MAX_PAGES = 20;

interface ListResult {
  items: ShipOrderView[];
  nextCursor?: number | null;
  hasMore?: boolean;
  localSearch?: boolean;
}

interface Filters {
  group: string;
  carrierId: string;
  createdBy: string;
  from: string;
  to: string;
}

const EMPTY_FILTERS: Filters = { group: '', carrierId: '', createdBy: '', from: '', to: '' };

/** Counts per status group, same call as Tổng quan. */
interface SummaryResult {
  byGroup: Record<string, number>;
  total: number;
  sendFailed: number;
}

/** Header and rows share one grid so the columns line up. */
const ROW_GRID = 'grid grid-cols-[1.25rem_7.5rem_minmax(0,1.4fr)_minmax(0,1fr)_7.5rem_5.5rem_1rem] items-center gap-3 px-4';

/** Keep the newest view of an order when a page overlaps an earlier one. */
function mergeOrders(current: ShipOrderView[], incoming: ShipOrderView[]): ShipOrderView[] {
  const seen = new Set(current.map((item) => item.appOrderId));
  return [...current, ...incoming.filter((item) => !seen.has(item.appOrderId))];
}

export default function OrdersSection({ ctx }: ShipCenterSectionProps) {
  const showNotification = useAppStore((s) => s.showNotification);
  const accounts = useAccountStore((s) => s.accounts);
  const canManage = useEmployeeStore((s) => s.hasPermission('integration'));
  const carriers = useNhanhShipStore((s) => s.carriers);
  const loadCarriers = useNhanhShipStore((s) => s.loadCarriers);
  const upsertOrders = useNhanhShipStore((s) => s.upsertOrders);
  const shipPages = useNhanhShipStore((s) => s.state?.pages || []);

  const [filters, setFilters] = useState<Filters>(() => ({ ...EMPTY_FILTERS, group: ctx.group || '' }));
  const [summary, setSummary] = useState<SummaryResult | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<ShipOrderView[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Record<string, true>>({});
  const [bulkBusy, setBulkBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const seqRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  /** Order opened from outside (chat card, overview): kept in the list until the user changes a filter. */
  const pinnedRef = useRef<ShipOrderView | null>(null);
  const scrollTargetRef = useRef<{ id: string; align: 'start' | 'nearest' } | null>(null);

  useEffect(() => { void loadCarriers(); }, [loadCarriers]);

  // Opened with a status filter (Tổng quan tile, header chip): apply it whenever it changes.
  useEffect(() => {
    if (ctx.group === undefined) return;
    setFilters((prev) => (prev.group === ctx.group ? prev : { ...prev, group: ctx.group || '' }));
  }, [ctx.group]);

  // Status chip counts reload with the list (page filter, Làm mới, after a bulk send).
  useEffect(() => {
    let cancelled = false;
    void shipCall<SummaryResult>('getOrdersSummary', ctx.pageId ? { pageId: ctx.pageId } : {}).then((res) => {
      if (cancelled) return;
      setSummary(res.ok ? res.data : null);
    });
    return () => { cancelled = true; };
  }, [ctx.pageId, reloadTick]);

  // Search waits for a pause in typing (each keystroke would be a server call).
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 400);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const params = useMemo(() => ({
    pageId: ctx.pageId || undefined,
    group: filters.group && filters.group !== 'attention' ? filters.group : undefined,
    groups: filters.group === 'attention' ? 'failed,returning' : undefined,
    carrierId: filters.carrierId ? Number(filters.carrierId) : undefined,
    createdBy: filters.createdBy.trim() || undefined,
    q: search || undefined,
    from: filters.from || undefined,
    to: filters.to || undefined,
  }), [ctx.pageId, filters, search]);

  useEffect(() => {
    let cancelled = false;
    const seq = ++seqRef.current;
    setLoading(true);
    setError('');
    setSelected({});
    void (async () => {
      const res = await shipCall<ListResult>('listOrders', { ...params, limit: PAGE_SIZE });
      if (cancelled || seq !== seqRef.current) return;
      if (!res.ok) {
        setError((res as { ok: false; error: ShipCallError }).error.message);
        setItems([]);
        setCursor(null);
        setHasMore(false);
        setLoading(false);
        return;
      }
      const list = Array.isArray(res.data?.items) ? res.data.items : [];
      const pinned = pinnedRef.current;
      // Keep the order opened from outside on top (newest copy from the store) when this page of the list lacks it.
      const keep = pinned && !list.some((item) => item.appOrderId === pinned.appOrderId)
        ? (useNhanhShipStore.getState().orders[pinned.appOrderId] || pinned)
        : null;
      setItems(keep ? [keep, ...list] : list);
      upsertOrders(list);
      setCursor(res.data?.nextCursor ?? null);
      setHasMore(!!res.data?.hasMore);
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [params, reloadTick, upsertOrders]);

  // The page filter of the frame changed: the order opened from outside no longer stays pinned.
  const prevPageIdRef = useRef(ctx.pageId);
  useEffect(() => {
    if (prevPageIdRef.current === ctx.pageId) return;
    prevPageIdRef.current = ctx.pageId;
    pinnedRef.current = null;
  }, [ctx.pageId]);

  const loadMore = useCallback(async () => {
    if (loading || loadingMore || !hasMore || cursor === null) return;
    const seq = seqRef.current;
    setLoadingMore(true);
    try {
      const res = await shipCall<ListResult>('listOrders', { ...params, cursor, limit: PAGE_SIZE });
      if (seq !== seqRef.current) return;
      if (!res.ok) return;
      const list = Array.isArray(res.data?.items) ? res.data.items : [];
      setItems((prev) => mergeOrders(prev, list));
      upsertOrders(list);
      setCursor(res.data?.nextCursor ?? null);
      setHasMore(!!res.data?.hasMore);
    } finally {
      setLoadingMore(false);
    }
  }, [loading, loadingMore, hasMore, cursor, params, upsertOrders]);

  // Opened from a chat card / overview: show that order even when the current filter would hide it.
  useEffect(() => {
    const id = ctx.appOrderId;
    if (!id) return;
    setExpandedId(id);
    scrollTargetRef.current = { id, align: 'start' };
    pinnedRef.current = null;
    const cached = useNhanhShipStore.getState().orders[id];
    if (cached) {
      pinnedRef.current = cached;
      setItems((prev) => (prev.some((item) => item.appOrderId === id) ? prev : [cached, ...prev]));
      return;
    }
    let cancelled = false;
    void (async () => {
      const local = await shipCall<{ order: ShipOrderView | null }>('getLocalOrder', { appOrderId: id });
      let order = local.ok ? local.data?.order : null;
      if (!order && ctx.orderCode) {
        const remote = await shipCall<{ order: ShipOrderView }>('getOrder', { orderCode: ctx.orderCode });
        if (remote.ok) order = remote.data?.order || null;
      }
      if (!order || cancelled) return;
      pinnedRef.current = order;
      upsertOrders([order]);
      setItems((prev) => (prev.some((item) => item.appOrderId === id) ? prev : [order!, ...prev]));
    })();
    return () => { cancelled = true; };
  }, [ctx.appOrderId, ctx.orderCode, upsertOrders]);

  // Bring the opened row into view inside the list box only (never scrolls the window).
  // 'start' = opened from outside (row at the top edge); 'nearest' = clicked here (only when the detail is hidden).
  useEffect(() => {
    const target = scrollTargetRef.current;
    if (!target || loading || expandedId !== target.id) return;
    const box = listRef.current;
    const row = box?.querySelector<HTMLElement>(`[data-order-id="${CSS.escape(target.id)}"]`);
    if (!box || !row) return;
    const frame = window.requestAnimationFrame(() => {
      if (scrollTargetRef.current === target) scrollTargetRef.current = null;
      const boxRect = box.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const top = rowRect.top - boxRect.top;
      let delta = 0;
      if (target.align === 'start') delta = top;
      else if (rowRect.bottom > boxRect.bottom) delta = Math.min(rowRect.bottom - boxRect.bottom, top);
      if (Math.abs(delta) >= 1) box.scrollTo({ top: box.scrollTop + delta, behavior: 'smooth' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [items, loading, expandedId]);

  const drafts = items.filter((item) => (item.statusGroup === 'draft' || item.statusGroup === 'creating') && !!item.orderCode);
  const selectedOrders = drafts.filter((item) => selected[item.appOrderId]);

  const sendSelected = async () => {
    if (!canManage || bulkBusy || !selectedOrders.length) return;
    const confirmed = await showConfirm({
      title: tr('Gửi {{count}} đơn nháp cho hãng vận chuyển?', { count: selectedOrders.length }),
      confirmText: tr('Gửi hãng'),
      variant: 'info',
    });
    if (!confirmed) return;
    setBulkBusy(true);
    let ok = 0;
    const failures: string[] = [];
    try {
      for (const order of selectedOrders) {
        const res = await shipCall<{ order: ShipOrderView }>('sendOrder', { orderCode: order.orderCode! });
        if (res.ok) {
          ok += 1;
          upsertOrders([res.data.order]);
        } else {
          failures.push(`${order.orderCode}: ${(res as { ok: false; error: ShipCallError }).error.message}`);
        }
      }
      if (ok) showNotification(tr('Đã gửi {{count}} đơn cho hãng', { count: ok }), 'success');
      if (failures.length) showNotification(failures[0], 'error');
      setSelected({});
      setReloadTick((tick) => tick + 1);
    } finally {
      setBulkBusy(false);
    }
  };

  /** Excel of the whole filtered list (not only the pages already scrolled through). */
  const exportExcel = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const all: ShipOrderView[] = [];
      let nextCursor: number | null | undefined = undefined;
      for (let page = 0; page < EXPORT_MAX_PAGES; page++) {
        const res = await shipCall<ListResult>('listOrders', { ...params, cursor: nextCursor, limit: 200 });
        if (!res.ok) throw new Error((res as { ok: false; error: ShipCallError }).error.message);
        const list = Array.isArray(res.data?.items) ? res.data.items : [];
        all.push(...list);
        if (!res.data?.hasMore) break;
        nextCursor = res.data?.nextCursor ?? null;
        if (nextCursor === null || nextCursor === undefined) break;
      }
      const XLSX = await import('xlsx');
      const data = all.map((order) => ({
        [tr('Mã vận đơn')]: order.orderCode || '',
        [tr('Mã hãng')]: order.carrierCode || '',
        [tr('Hãng vận chuyển')]: carrierDisplayName(carriers, order),
        [tr('Trạng thái')]: shipGroupLabel(order.statusGroup),
        [tr('Người nhận')]: order.local?.customerName || order.local?.receiver?.name || '',
        [tr('SĐT')]: order.local?.receiver?.mobile || '',
        [tr('Địa chỉ')]: order.local?.receiver?.address || '',
        [tr('Page')]: pageDisplayName(accounts, order.accountId),
        [tr('Nhân viên tạo')]: order.createdBy || '',
        [tr('COD')]: Number(order.codAmount || 0),
        [tr('Phí')]: feesTotal(order.fees),
        [tr('Ngày tạo')]: order.createdAt ? formatShipDate(order.createdAt) : '',
      }));
      const sheet = XLSX.utils.json_to_sheet(data);
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, sheet, tr('Vận đơn'));
      const buffer = XLSX.write(book, { bookType: 'xlsx', type: 'array' });
      const blob = new Blob([buffer], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `ShipNhanh_${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      showNotification(tr('Đã xuất Excel'), 'success');
    } catch (e: any) {
      showNotification(e?.message || tr('Xuất Excel thất bại'), 'error');
    } finally {
      setExporting(false);
    }
  };

  // A filter change by the user ends the pin of the order opened from outside.
  const patchFilter = (patch: Partial<Filters>) => {
    pinnedRef.current = null;
    setFilters((prev) => ({ ...prev, ...patch }));
  };
  const changeSearch = (value: string) => {
    pinnedRef.current = null;
    setSearchInput(value);
  };
  const toggleRow = (id: string) => {
    if (expandedId !== id) scrollTargetRef.current = { id, align: 'nearest' };
    setExpandedId((prev) => (prev === id ? null : id));
  };
  const toggleSelected = (id: string) => setSelected((prev) => {
    const next = { ...prev };
    if (next[id]) delete next[id]; else next[id] = true;
    return next;
  });

  const onListScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < scalePx(240)) void loadMore();
  };

  const attentionCount = Number(summary?.byGroup?.failed || 0)
    + Number(summary?.byGroup?.returning || 0)
    + Number(summary?.sendFailed || 0);
  const chips: Array<{ value: string; label: string; count: number | null }> = [
    { value: '', label: tr('Tất cả'), count: summary ? Number(summary.total || 0) : null },
    { value: 'attention', label: tr('Cần xử lý'), count: summary ? attentionCount : null },
    ...SHIP_GROUP_ORDER
      .map((group) => ({ value: group as string, label: shipGroupLabel(group), count: summary ? Number(summary.byGroup?.[group] || 0) : null }))
      .filter((chip) => chip.count === null || chip.count > 0 || chip.value === filters.group),
  ];
  const filterOn = !!(filters.group || filters.carrierId || filters.createdBy.trim() || filters.from || filters.to || searchInput.trim());
  const clearFilters = () => {
    pinnedRef.current = null;
    setFilters(EMPTY_FILTERS);
    setSearchInput('');
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SectionToolbar
        title={tr('Vận đơn')}
        description={ctx.pageId
          ? tr('Page {{name}} · mới nhất trước', { name: pageDisplayName(accounts, shipPages.find((page) => page.pageId === ctx.pageId)?.accountId) })
          : tr('Mọi page · mới nhất trước')}
      />

      {/* Status chips */}
      <div className="mb-3 flex flex-wrap gap-1.5" role="tablist" aria-label={tr('Lọc theo trạng thái')}>
        {chips.map((chip) => {
          const active = filters.group === chip.value;
          return (
            <button
              key={chip.value || 'all'}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => patchFilter({ group: chip.value })}
              className={cn('press', 
                'inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                active ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:text-foreground',
              )}
            >
              {chip.label}
              {chip.count !== null ? <span className="tabular-nums opacity-80">{chip.count}</span> : null}
            </button>
          );
        })}
      </div>

      {/* Filters */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input
          value={searchInput}
          onChange={(event) => changeSearch(event.target.value)}
          placeholder={tr('Mã NVN, mã hãng, tên, SĐT')}
          controlSize="sm"
          leftIcon={<SearchIcon className="size-4" />}
          wrapperClassName="w-64"
        />
        <Select
          value={filters.carrierId}
          onChange={(event) => patchFilter({ carrierId: event.target.value })}
          controlSize="sm"
          wrapperClassName="w-40"
          title={tr('Hãng vận chuyển')}
        >
          <option value="">{tr('Tất cả hãng')}</option>
          {carriers.map((carrier) => (
            <option key={carrier.carrierId} value={carrier.carrierId}>{carrier.name}</option>
          ))}
        </Select>
        <Input
          value={filters.createdBy}
          onChange={(event) => patchFilter({ createdBy: event.target.value })}
          placeholder={tr('Nhân viên tạo')}
          controlSize="sm"
          className="w-36"
        />
        <DateInput value={filters.from} onChange={(event) => patchFilter({ from: event.target.value })} controlSize="sm" className="w-36" title={tr('Từ ngày')} />
        <DateInput value={filters.to} onChange={(event) => patchFilter({ to: event.target.value })} controlSize="sm" className="w-36" title={tr('Đến ngày')} />
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="outline"
            size="icon-sm"
            onClick={() => setReloadTick((tick) => tick + 1)}
            disabled={loading}
            title={tr('Làm mới')}
            aria-label={tr('Làm mới')}
          >
            <RefreshIcon className="h-4 w-4" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<DownloadIcon className="h-4 w-4" />}
            loading={exporting}
            disabled={!items.length}
            onClick={() => void exportExcel()}
          >
            {tr('Xuất Excel')}
          </Button>
        </div>
      </div>

      {selectedOrders.length ? (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs text-foreground">
          <span>{tr('Đã chọn {{count}} đơn nháp', { count: selectedOrders.length })}</span>
          <Button size="sm" leftIcon={<SendIcon className="h-4 w-4" />} loading={bulkBusy} onClick={() => void sendSelected()}>
            {tr('Gửi hãng')}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSelected({})}>{tr('Bỏ chọn')}</Button>
        </div>
      ) : null}

      {error ? <Notice tone="destructive" className="mb-3">{error}</Notice> : null}

      <Card className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className={cn(ROW_GRID, 'h-9 flex-shrink-0 border-b border-border bg-muted/40 text-[0.6875rem] font-medium text-muted-foreground')}>
          <span />
          <span>{tr('Trạng thái')}</span>
          <span>{tr('Vận đơn / Người nhận')}</span>
          <span>{tr('Page / Hãng')}</span>
          <span className="text-right">{tr('Tiền')}</span>
          <span>{tr('Ngày tạo')}</span>
          <span />
        </div>

        <div ref={listRef} onScroll={onListScroll} className="min-h-0 flex-1 overflow-y-auto">
          {loading ? (
            <CenterLoading text={tr('Đang tải vận đơn…')} />
          ) : !items.length ? (
            <EmptyState
              compact
              icon={<PackageIcon className="h-5 w-5" />}
              title={tr('Chưa có đơn nào khớp bộ lọc')}
              action={filterOn ? <Button variant="outline" size="sm" onClick={clearFilters}>{tr('Xoá bộ lọc')}</Button> : undefined}
            />
          ) : (
            <ul className="divide-y divide-border">
              {items.map((order) => {
                const isDraft = order.statusGroup === 'draft' || order.statusGroup === 'creating';
                const expanded = expandedId === order.appOrderId;
                const receiver = order.local?.customerName || order.local?.receiver?.name || '';
                const phone = order.local?.receiver?.mobile || '';
                const page = shipPages.find((item) => item.pageId === order.pageId) || null;
                const carrierLine = [carrierDisplayName(carriers, order), order.createdBy].filter(Boolean).join(' · ');
                return (
                  <li key={order.appOrderId} data-order-id={order.appOrderId}>
                    <div
                      role="button"
                      tabIndex={0}
                      aria-expanded={expanded}
                      onClick={() => toggleRow(order.appOrderId)}
                      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') toggleRow(order.appOrderId); }}
                      className={cn(ROW_GRID, 'cursor-pointer py-2.5 text-left transition-colors hover:bg-muted/40', expanded && 'bg-muted/30')}
                    >
                      <span
                        className="flex items-center justify-center"
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => event.stopPropagation()}
                      >
                        {canManage && isDraft && order.orderCode ? (
                          <Checkbox
                            checked={!!selected[order.appOrderId]}
                            onCheckedChange={() => toggleSelected(order.appOrderId)}
                            title={tr('Chọn để gửi hãng')}
                            aria-label={tr('Chọn để gửi hãng')}
                          />
                        ) : null}
                      </span>
                      <span className="min-w-0"><StatusBadge group={order.statusGroup} /></span>
                      <span className="min-w-0">
                        <span className="block truncate text-[0.8125rem] font-semibold text-foreground">{order.orderCode || tr('Đang tạo…')}</span>
                        <span className="block truncate text-xs text-muted-foreground">{[receiver, phone].filter(Boolean).join(' · ')}</span>
                      </span>
                      <span className="min-w-0">
                        <PageLabel accountId={order.accountId} size={20} />
                        {carrierLine ? <span className="mt-0.5 block truncate text-xs text-muted-foreground">{carrierLine}</span> : null}
                      </span>
                      <span className="min-w-0 text-right">
                        <span className="block text-[0.8125rem] font-medium tabular-nums text-foreground">{formatVnd(feesTotal(order.fees))}</span>
                        {order.codAmount ? <span className="block truncate text-xs text-muted-foreground">COD {formatVnd(order.codAmount)}</span> : null}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {order.createdAt ? formatShipDate(order.createdAt, { dateOnly: true }) : ''}
                      </span>
                      <ChevronDownIcon className={cn('h-4 w-4 text-muted-foreground transition-transform', expanded && 'rotate-180')} />
                    </div>
                    {expanded ? (
                      <OrderDetail
                        order={order}
                        page={page}
                        canManage={canManage}
                        onOpenTickets={ctx.availableSections.includes('tickets') ? (code) => ctx.openSection('tickets', { orderCode: code }) : undefined}
                        onChanged={(next) => setItems((prev) => prev.map((item) => (item.appOrderId === next.appOrderId ? next : item)))}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}

          {!loading && items.length ? (
            <div className="border-t border-border px-4 py-3 text-center text-xs text-muted-foreground">
              {loadingMore ? <CenterLoading text={tr('Đang tải thêm…')} className="py-2" /> : null}
              <span>{tr('Chỉ có đơn tạo qua Deplao. Đơn tạo trên ship.nhanh.vn xem ở đó.')}</span>
              <Button
                variant="link"
                size="sm"
                className="ml-1 h-auto px-0"
                rightIcon={<ExternalLinkIcon className="h-3.5 w-3.5" />}
                onClick={() => ipc.shell?.openExternal(NHANH_SHIP_WEB)}
              >
                ship.nhanh.vn
              </Button>
            </div>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
