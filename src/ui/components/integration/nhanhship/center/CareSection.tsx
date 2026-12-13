/**
 * Trung tâm Ship Nhanh → Chăm sóc tự động: the customer notice templates plus the auto-send switches of the selected
 * page. Sits next to Cài đặt; the "Báo khách" button of a page row opens this tab with that page selected.
 */
import React from 'react';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import NotifyCustomerSettings from './NotifyCustomerSettings';
import type { ShipCenterSectionProps } from './centerTypes';

export default function CareSection({ ctx }: ShipCenterSectionProps) {
  const state = useNhanhShipStore((s) => s.state);

  if (!state) return null;

  return (
    <NotifyCustomerSettings
      state={state}
      focusPageId={ctx.focusPageId}
      onOpenSettings={() => ctx.openSection('settings')}
    />
  );
}
