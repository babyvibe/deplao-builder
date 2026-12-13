/**
 * Top-bar Ship Nhanh button: opens the Ship Nhanh center popup. Its mark is the Nhanh logo with a truck, so it is not
 * mistaken for the Nhanh.vn POS integration (plain Nhanh logo).
 * Shown only while the shop is connected (an employee machine also needs the integration module); when something needs
 * the shop's attention the icon changes colour, nothing else is added (no count, no extra badge).
 */
import React, { useEffect } from 'react';
import { cn } from '@/lib/cn';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { BrandLogo } from '@/components/common/brand/BrandLogo';
import { tr } from '../../../../shared/i18n';

export default function ShipNhanhButton() {
  const state = useNhanhShipStore((s) => s.state);
  const attention = useNhanhShipStore((s) => s.attention);
  const refreshAttention = useNhanhShipStore((s) => s.refreshAttention);
  const canUseIntegration = useEmployeeStore((s) => s.hasPermission('integration'));

  // App start: the counts are not saved on disk, so read them once the connection is back (the event-driven
  // refresh stays as it is). Without this the button stays grey until the first realtime change arrives.
  useEffect(() => {
    if (state?.status === 'connected') void refreshAttention(true);
  }, [state?.status, refreshAttention]);

  if (!state || !canUseIntegration) return null;
  // connectable states only: not_connected / connecting have no orders to manage yet.
  if (state.status !== 'connected' && state.status !== 'needs_reconnect') return null;

  const attentionCount = attention.failed + attention.returning + attention.sendFailed + attention.ticketAnswers;
  const openCenter = () => {
    window.dispatchEvent(new CustomEvent('nhanhship:openCenter', { detail: { section: 'overview' } }));
  };

  return (
    <button
      type="button"
      onClick={openCenter}
      className={cn(
        'press-sm flex h-9 w-9 items-center justify-center transition-colors',
        attentionCount > 0
          ? 'text-amber-500 hover:bg-amber-500/10'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
      title={attentionCount > 0
        ? tr('Ship Nhanh: {{count}} việc cần xử lý', { count: attentionCount })
        : tr('Trung tâm Ship Nhanh')}
      aria-label={tr('Trung tâm Ship Nhanh')}
    >
      <BrandLogo brand="ship-nhanh" size={20} mono />
    </button>
  );
}
