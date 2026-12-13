/**
 * One ship-order card row in the chat window: live data from the Ship Nhanh store by `appOrderIdOfCard(msg_id)`,
 * read from this machine when the store does not have it yet. Outside the message bubbles: no quote, no context menu.
 */
import React, { useEffect } from 'react';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { appOrderIdOfCard } from '../../../../../shared/integrations/nhanhship/ids';
import { tr } from '../../../../../shared/i18n';
import ShipOrderCard from '@/components/integration/nhanhship/card/ShipOrderCard';

export interface ShipOrderCardRowProps {
  msg: any;
  /** Customer of the conversation, shown when the order has no name. */
  customerName?: string | null;
}

export default function ShipOrderCardRow({ msg, customerName }: ShipOrderCardRowProps) {
  const appOrderId = appOrderIdOfCard(msg?.msg_id);
  const order = useNhanhShipStore((s) => (appOrderId ? s.orders[appOrderId] : undefined));
  const loadLocalOrder = useNhanhShipStore((s) => s.loadLocalOrder);
  const page = useNhanhShipStore((s) => (
    s.state?.pages.find((item) => item.pageId === (s.orders[appOrderId || '']?.pageId || '')) || null
  ));

  useEffect(() => {
    if (appOrderId && !order) void loadLocalOrder(appOrderId);
  }, [appOrderId, order, loadLocalOrder]);

  if (!appOrderId) return null;

  if (!order) {
    return (
      <div className="flex justify-center py-1">
        <span className="rounded-lg bg-muted px-3 py-1 text-11 text-muted-foreground">{tr('Đang tải vận đơn…')}</span>
      </div>
    );
  }

  return (
    <div className="flex justify-center py-1 select-none" data-ship-order-card={appOrderId}>
      <ShipOrderCard order={order} page={page} customerName={customerName} />
    </div>
  );
}
