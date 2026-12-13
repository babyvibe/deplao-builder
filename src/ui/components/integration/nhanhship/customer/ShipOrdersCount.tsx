/**
 * Order count in the corner of the "Đơn của khách" icon: on its card in the quick panel and on its toolbar pin.
 * The pin is seeded once right after "Tạo vận đơn" (seedNhanhShipOrdersPin in appStore); the shop can unpin it.
 */
import React from 'react';
import { cn } from '@/lib/cn';
import { useShipThreadOrders } from '@/hooks/integrations/useShipThreadOrders';
import { BADGE_RING_COLOR } from '@/components/common/avatars/ChannelBadge';
import { NHANH_SHIP_TYPE, SHIP_CUSTOMER_ORDERS_ACTION } from '../../../../../shared/integrations/nhanhship/constants';

/** Quick panel action id of "Đơn của khách". */
export { SHIP_CUSTOMER_ORDERS_ACTION };

/** A toolbar pin of "Đơn của khách" (carries the count). */
export function isShipCustomerOrdersPin(shortcut: { integrationType?: string; action?: string } | null | undefined): boolean {
  return !!shortcut && shortcut.integrationType === NHANH_SHIP_TYPE && shortcut.action === SHIP_CUSTOMER_ORDERS_ACTION;
}

/** The number itself; nothing for 0. Place it inside a `relative` box. */
export function ShipOrdersCountBadge({ count, className }: { count: number; className?: string }) {
  if (!count) return null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1',
        'text-10 font-semibold leading-none tabular-nums text-primary-foreground',
        className,
      )}
      style={{ boxShadow: `0 0 0 1.5px ${BADGE_RING_COLOR}` }}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

/**
 * Toolbar pin / its ⋯ menu entry: reads the count of the open conversation (no rows). The default offset suits the
 * 2rem toolbar button; a bare 1rem icon passes a wider one.
 */
export function ShipOrdersPinCount({ accountId, threadId, className }: {
  accountId: string | null | undefined;
  threadId: string | null | undefined;
  className?: string;
}) {
  const { total } = useShipThreadOrders(accountId, threadId, 0);
  return <ShipOrdersCountBadge count={total} className={cn('-right-0.5 -top-0.5', className)} />;
}
