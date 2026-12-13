/**
 * "Đơn của khách" in the quick panel: the Ship Nhanh orders created in the open conversation, newest first, with
 * status chips like Vận đơn. A row opens the order in the Ship Nhanh center. Reads this machine's copy only
 * (orders created on ship.nhanh.vn or on another machine are not here).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { cn } from '@/lib/cn';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { useShipThreadOrders } from '@/hooks/integrations/useShipThreadOrders';
import { formatShipDate, formatVnd } from '@/lib/integrations/nhanhship/format';
import { shipGroupLabel } from '@/lib/integrations/nhanhship/statusDisplay';
import { Button, EmptyState } from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import { MessageIcon, PackageIcon, TruckPlusIcon } from '@/components/common/icons';
import { SHIP_GROUP_ORDER } from '../../../../../shared/integrations/nhanhship/status';
import type { ShipOrderView } from '../../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../../shared/i18n';
import { CenterLoading, StatusBadge } from '../center/centerUi';
import { carrierDisplayName } from '../center/display';

/** Rows read for the panel; a customer with more sees the newest ones and the total. */
const LIST_LIMIT = 50;

interface Props {
  accountId: string | null;
  threadId: string | null;
  /** Empty list: "Tạo vận đơn" opens the create form of the same panel. */
  onCreateOrder?: () => void;
}

function openInCenter(order: ShipOrderView): void {
  window.dispatchEvent(new CustomEvent('nhanhship:openCenter', {
    detail: { section: 'orders', appOrderId: order.appOrderId, orderCode: order.orderCode || undefined },
  }));
}

export default function CustomerOrdersList({ accountId, threadId, onCreateOrder }: Props) {
  const { items, total, loading, error, reload } = useShipThreadOrders(accountId, threadId, LIST_LIMIT);
  const carriers = useNhanhShipStore((s) => s.carriers);
  const loadCarriers = useNhanhShipStore((s) => s.loadCarriers);
  const [group, setGroup] = useState('');

  useEffect(() => { void loadCarriers(); }, [loadCarriers]);
  // Another conversation starts on "Tất cả".
  useEffect(() => { setGroup(''); }, [accountId, threadId]);

  const counts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const order of items) map[order.statusGroup] = (map[order.statusGroup] || 0) + 1;
    return map;
  }, [items]);
  const chips = [
    { value: '', label: tr('Tất cả'), count: total },
    ...SHIP_GROUP_ORDER
      .filter((value) => counts[value] || value === group)
      .map((value) => ({ value: value as string, label: shipGroupLabel(value), count: counts[value] || 0 })),
  ];
  const shown = group ? items.filter((order) => order.statusGroup === group) : items;
  const retry = <Button variant="outline" size="sm" onClick={reload}>{tr('Thử lại')}</Button>;

  if (!accountId || !threadId) {
    return (
      <EmptyState
        compact
        icon={<MessageIcon className="size-5" />}
        title={tr('Mở một hội thoại để xem đơn của khách')}
      />
    );
  }

  if (loading) return <CenterLoading text={tr('Đang tải đơn…')} />;

  if (!items.length) {
    return (
      <div className="p-4">
        {error ? (
          <Notice tone="destructive" className="mb-3" action={retry}>{error}</Notice>
        ) : null}
        <EmptyState
          compact
          icon={<PackageIcon className="size-5" />}
          title={tr('Khách chưa có đơn nào')}
          description={tr('Đơn tạo trong hội thoại này sẽ hiện ở đây.')}
          action={onCreateOrder ? (
            <Button size="sm" leftIcon={<TruckPlusIcon className="size-4" />} onClick={onCreateOrder}>
              {tr('Tạo vận đơn')}
            </Button>
          ) : undefined}
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Status chips: the same groups as Vận đơn, counted on this customer's orders */}
      <div className="flex flex-shrink-0 flex-wrap gap-1.5 px-3 pt-3" role="tablist" aria-label={tr('Lọc theo trạng thái')}>
        {chips.map((chip) => {
          const active = group === chip.value;
          return (
            <button
              key={chip.value || 'all'}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setGroup(chip.value)}
              className={cn(
                'press inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                active ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:text-foreground',
              )}
            >
              {chip.label}
              <span className="tabular-nums opacity-80">{chip.count}</span>
            </button>
          );
        })}
      </div>

      {error ? (
        <Notice tone="destructive" className="mx-3 mt-3" action={retry}>{error}</Notice>
      ) : null}

      <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
        {shown.map((order) => {
          const receiver = order.local?.receiver || null;
          const who = [order.local?.customerName || receiver?.name, receiver?.mobile].filter(Boolean).join(' · ');
          const what = order.local?.productDetails?.trim() || who;
          const carrier = carrierDisplayName(carriers, order);
          const when = order.createdAt ? formatShipDate(order.createdAt, { dateOnly: true }) : '';
          return (
            <li key={order.appOrderId} className="flex-shrink-0">
              <button
                type="button"
                onClick={() => openInCenter(order)}
                title={tr('Mở trong Trung tâm Ship Nhanh')}
                className={cn(
                  'w-full rounded-lg border border-border bg-card px-3 py-2.5 text-left transition-colors',
                  'hover:border-primary/40 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                )}
              >
                <span className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-semibold text-foreground">
                    {order.orderCode || tr('Đang tạo…')}
                  </span>
                  <StatusBadge group={order.statusGroup} className="flex-shrink-0" />
                </span>
                {what ? <span className="mt-1 block truncate text-xs text-muted-foreground">{what}</span> : null}
                <span className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate">{[carrier, when].filter(Boolean).join(' · ')}</span>
                  {order.codAmount ? (
                    <span className="flex-shrink-0 tabular-nums text-foreground">COD {formatVnd(order.codAmount)}</span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
        {!shown.length ? (
          <li className="py-6 text-center text-xs text-muted-foreground">{tr('Không có đơn ở trạng thái này')}</li>
        ) : null}
        <li className="flex-shrink-0 pt-1 text-center text-xs text-muted-foreground">
          {total > items.length
            ? tr('{{shown}}/{{total}} đơn mới nhất, tạo qua Deplao trong hội thoại này', { shown: items.length, total })
            : tr('Đơn tạo qua Deplao trong hội thoại này')}
        </li>
      </ul>
    </div>
  );
}
