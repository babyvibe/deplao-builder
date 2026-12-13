/**
 * Large popup of the Ship Nhanh center, mounted once in App.tsx. Opened by the top-bar button and by anything that needs
 * a specific order (the chat card's "Chi tiết") through the window event `nhanhship:openCenter`.
 * An employee machine without the integration module never opens it.
 */
import React, { useEffect, useState } from 'react';
import { useOverlayMotion } from '@/components/ui/dialog';
import { tr } from '../../../../../shared/i18n';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import ShipCenter, { type ShipCenterSectionId } from './ShipCenter';
import { SHIP_CENTER_CLOSE_EVENT } from './centerTypes';

interface OpenCenterDetail {
  section?: ShipCenterSectionId;
  appOrderId?: string;
  orderCode?: string;
  accountId?: string;
  threadId?: string;
}

export default function ShipCenterPopup() {
  const motionRef = useOverlayMotion('dialog');
  const canUseIntegration = useEmployeeStore((s) => s.hasPermission('integration'));
  const [openState, setOpenState] = useState<{ open: boolean; token: number; detail: OpenCenterDetail }>({
    open: false,
    token: 0,
    detail: {},
  });

  useEffect(() => {
    const onOpen = (event: Event) => {
      if (!canUseIntegration) return;
      const detail = ((event as CustomEvent<OpenCenterDetail>).detail || {}) as OpenCenterDetail;
      setOpenState((prev) => ({ open: true, token: prev.token + 1, detail }));
    };
    const onClose = () => setOpenState((prev) => (prev.open ? { ...prev, open: false } : prev));
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenState((prev) => (prev.open ? { ...prev, open: false } : prev));
    };
    window.addEventListener('nhanhship:openCenter', onOpen);
    window.addEventListener(SHIP_CENTER_CLOSE_EVENT, onClose);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('nhanhship:openCenter', onOpen);
      window.removeEventListener(SHIP_CENTER_CLOSE_EVENT, onClose);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [canUseIntegration]);

  if (!openState.open || !canUseIntegration) return null;
  const close = () => setOpenState((prev) => ({ ...prev, open: false }));

  return (
    <div
      ref={motionRef}
      className="fixed inset-0 z-[9970] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={close}
      role="presentation"
    >
      <div
        data-overlay-panel
        role="dialog"
        aria-modal="true"
        aria-label={tr('Trung tâm Ship Nhanh')}
        onClick={(event) => event.stopPropagation()}
        className="flex h-[86vh] max-h-[56rem] w-full max-w-[72rem] flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
      >
        <ShipCenter
          key={openState.token}
          mode="popup"
          initialSection={openState.detail.section}
          initialAppOrderId={openState.detail.appOrderId}
          initialOrderCode={openState.detail.orderCode}
          initialAccountId={openState.detail.accountId}
          initialThreadId={openState.detail.threadId}
          onClose={close}
        />
      </div>
    </div>
  );
}
