/**
 * Trung tâm Ship Nhanh: one frame used by the top-bar popup and by the full page (Công cụ → Tích hợp → Ship Nhanh).
 *
 * Adding a section later is one entry in SHIP_CENTER_SECTIONS: the frame draws the tab, hands the section a
 * ShipCenterContext (page filter, appOrderId / orderCode, group, openSection) and shows nothing for a section it does not have.
 * "Đối soát" is not a section: it opens ship.nhanh.vn in the OS browser (Deplao holds no money).
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { cn } from '@/lib/cn';
import ipc from '@/lib/ipc';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { NHANH_SHIP_WEB } from '../../../../../shared/integrations/nhanhship/constants';
import type { NhanhShipStatus } from '../../../../../shared/integrations/nhanhship/types';
import { tr, trc } from '../../../../../shared/i18n';
import { Button, EmptyState } from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import {
  AlertIcon, DashboardIcon, ExternalLinkIcon, HeartIcon, MessageSquareIcon, PackageIcon, PlusIcon,
  SettingsIcon, StoreIcon, TagIcon,
} from '@/components/common/icons';
import ConnectPanel from '../connect/ConnectPanel';
import { openShipGuide } from '../common/guide';
import OverviewSection from './OverviewSection';
import OrdersSection from './OrdersSection';
import CreateSection from './CreateSection';
import RateLookupSection from './RateLookupSection';
import TicketsSection from './TicketsSection';
import WarehouseSection from './WarehouseSection';
import CareSection from './CareSection';
import SettingsSection from './SettingsSection';
import { CenterLoading, CountPill, ShipCenterHeader, type Tone } from './centerUi';
import { pageDisplayName } from './display';
import type {
  ShipCenterContext, ShipCenterSectionDef, ShipCenterSectionId, ShipCenterSectionParams,
} from './centerTypes';
import { SHIP_CENTER_CLOSE_EVENT } from './centerTypes';

export type { ShipCenterContext, ShipCenterSectionDef, ShipCenterSectionId, ShipCenterSectionParams } from './centerTypes';

/**
 * The sections in this build, in display order (daily work, then setup). A section missing from this table has no tab.
 */
export const SHIP_CENTER_SECTIONS: ShipCenterSectionDef[] = [
  { id: 'overview', label: tr('Tổng quan'), icon: DashboardIcon, group: 'work', Component: OverviewSection },
  { id: 'orders', label: tr('Vận đơn'), icon: PackageIcon, group: 'work', fill: true, Component: OrdersSection },
  { id: 'create', label: tr('Tạo vận đơn'), icon: PlusIcon, group: 'work', Component: CreateSection },
  { id: 'rate', label: tr('Tra cước'), icon: TagIcon, group: 'work', Component: RateLookupSection },
  { id: 'tickets', label: trc('tên mục', 'Khiếu nại'), icon: MessageSquareIcon, group: 'work', Component: TicketsSection },
  { id: 'warehouse', label: tr('Kho lấy hàng'), icon: StoreIcon, group: 'setup', Component: WarehouseSection },
  { id: 'care', label: tr('Chăm sóc tự động'), icon: HeartIcon, group: 'setup', Component: CareSection },
  { id: 'settings', label: tr('Cài đặt'), icon: SettingsIcon, group: 'setup', Component: SettingsSection },
];

const WORK_SECTIONS = SHIP_CENTER_SECTIONS.filter((item) => item.group === 'work');
const SETUP_SECTIONS = SHIP_CENTER_SECTIONS.filter((item) => item.group === 'setup');

export interface ShipCenterProps {
  mode: 'popup' | 'page';
  initialSection?: ShipCenterSectionId;
  initialAppOrderId?: string;
  initialOrderCode?: string;
  initialAccountId?: string;
  initialThreadId?: string;
  /** Full page: back to Công cụ → Tích hợp. */
  onBack?: () => void;
  /** Popup: the ✕ in the header. */
  onClose?: () => void;
}

function sectionExists(id: ShipCenterSectionId | undefined): id is ShipCenterSectionId {
  return !!id && SHIP_CENTER_SECTIONS.some((section) => section.id === id);
}

export default function ShipCenter({
  mode, initialSection, initialAppOrderId, initialOrderCode, initialAccountId, initialThreadId, onBack, onClose,
}: ShipCenterProps) {
  const state = useNhanhShipStore((s) => s.state);
  const refresh = useNhanhShipStore((s) => s.refresh);
  const refreshAttention = useNhanhShipStore((s) => s.refreshAttention);
  const attention = useNhanhShipStore((s) => s.attention);
  const accounts = useAccountStore((s) => s.accounts);
  const canUseIntegration = useEmployeeStore((s) => s.hasPermission('integration'));

  const [section, setSection] = useState<ShipCenterSectionId>(
    sectionExists(initialSection) ? initialSection : SHIP_CENTER_SECTIONS[0]?.id || 'overview',
  );
  const [params, setParams] = useState<ShipCenterSectionParams>({
    appOrderId: initialAppOrderId,
    orderCode: initialOrderCode,
  });
  const [pageId, setPageId] = useState('');

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { void refreshAttention(true); }, [refreshAttention]);

  // A page that is no longer attached (unplugged on another machine) falls back to every page.
  const pages = state?.pages || [];
  useEffect(() => {
    if (pageId && pages.length && !pages.some((page) => page.pageId === pageId)) setPageId('');
  }, [pages, pageId]);

  const openSection = useCallback((id: ShipCenterSectionId, next?: ShipCenterSectionParams) => {
    if (!SHIP_CENTER_SECTIONS.some((item) => item.id === id)) return;
    setSection(id);
    setParams({
      appOrderId: next?.appOrderId,
      orderCode: next?.orderCode,
      focusPageId: next?.focusPageId,
      group: next?.group,
    });
  }, []);

  const ctx = useMemo<ShipCenterContext>(() => ({
    mode,
    pageId,
    appOrderId: params.appOrderId,
    orderCode: params.orderCode,
    focusPageId: params.focusPageId,
    group: params.group,
    accountId: initialAccountId,
    threadId: initialThreadId,
    availableSections: SHIP_CENTER_SECTIONS.map((item) => item.id),
    openSection,
  }), [
    mode, pageId, params.appOrderId, params.orderCode, params.focusPageId, params.group,
    initialAccountId, initialThreadId, openSection,
  ]);

  const status: NhanhShipStatus = state?.status ?? 'not_connected';
  const needsConnection = !state || status === 'not_connected' || status === 'connecting';
  const blocked = status === 'locked';
  const ordersAttention = attention.failed + attention.returning + attention.sendFailed;
  const attentionCount = ordersAttention + attention.ticketAnswers;
  const active = SHIP_CENTER_SECTIONS.find((item) => item.id === section) || SHIP_CENTER_SECTIONS[0];

  // Popup: close first, otherwise the in-app guide opens behind the popup.
  const handleGuide = useCallback(() => {
    if (mode === 'popup') window.dispatchEvent(new Event(SHIP_CENTER_CLOSE_EVENT));
    openShipGuide();
  }, [mode]);

  const openAttention = useCallback(() => {
    if (ordersAttention > 0) openSection('orders', { group: 'attention' });
    else openSection('tickets');
  }, [ordersAttention, openSection]);

  if (!canUseIntegration) {
    return (
      <div className="flex h-full items-center justify-center bg-background p-6">
        <EmptyState
          icon={<AlertIcon className="h-6 w-6" />}
          title={tr('Tài khoản của bạn chưa được dùng tích hợp')}
          description={tr('Nhờ chủ shop cấp quyền Tích hợp cho tài khoản này.')}
          action={onClose ? <Button variant="outline" size="sm" onClick={onClose}>{tr('Đóng')}</Button> : undefined}
        />
      </div>
    );
  }

  const selectedPage = pageId ? pages.find((page) => page.pageId === pageId) : undefined;
  const subtitle = needsConnection
    ? tr('Giao hàng nhiều hãng, tạo vận đơn ngay trong hội thoại')
    : pageId
    ? tr('Đang xem page {{name}}', { name: pageDisplayName(accounts, selectedPage?.accountId) || pageId })
    : tr('Vận đơn của mọi page đã gắn Ship Nhanh');

  const sectionCount = (id: ShipCenterSectionId): { value: number; tone: Tone } | null => {
    if (id === 'orders') return ordersAttention > 0 ? { value: ordersAttention, tone: 'warning' } : null;
    if (id === 'tickets') return attention.ticketAnswers > 0 ? { value: attention.ticketAnswers, tone: 'primary' } : null;
    return null;
  };

  const renderTab = (item: ShipCenterSectionDef) => {
    const Icon = item.icon;
    const isActive = section === item.id;
    const count = sectionCount(item.id);
    return (
      <button
        key={item.id}
        type="button"
        role="tab"
        aria-selected={isActive}
        onClick={() => openSection(item.id)}
        className={cn('press', 
          'inline-flex h-8 flex-shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[0.8125rem] font-medium transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          isActive ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
        )}
      >
        <Icon className="h-4 w-4" />
        {item.label}
        {count ? <CountPill value={count.value} tone={count.tone} active={isActive} /> : null}
      </button>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <ShipCenterHeader
        mode={mode}
        title={tr('Trung tâm Ship Nhanh')}
        subtitle={subtitle}
        status={state ? status : undefined}
        attention={!needsConnection && !blocked ? { count: attentionCount, onClick: openAttention } : undefined}
        pageFilter={pages.length > 0 ? { pages, value: pageId, onChange: setPageId } : null}
        onGuide={handleGuide}
        onBack={onBack}
        onClose={onClose}
      />

      {/* Not connected: the same connect panel as the integrations page, so the popup never sends the shop elsewhere. */}
      {needsConnection ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mx-auto w-full max-w-xl">
            <ConnectPanel onChanged={() => { void refresh(); }} />
          </div>
        </div>
      ) : blocked ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <Notice
            tone="destructive"
            title={tr('Kết nối Ship Nhanh đang bị khoá')}
            action={<Button variant="outline" size="sm" onClick={handleGuide}>{tr('Hướng dẫn')}</Button>}
            className="max-w-md"
          >
            {tr('Liên hệ Deplao để mở lại kết nối. Dữ liệu đơn đã tạo vẫn được giữ.')}
          </Notice>
        </div>
      ) : (
        <>
          {status === 'needs_reconnect' || status === 'revoked' ? (
            <div className="flex-shrink-0 px-5 pt-3">
              <Notice tone={status === 'revoked' ? 'destructive' : 'warning'}>
                {status === 'revoked'
                  ? tr('Kết nối trên máy này đã bị thu hồi. Kết nối lại bằng tài khoản Giám đốc.')
                  : tr('Kết nối đã hết hạn. Kết nối lại để tạo đơn và nhận cập nhật trạng thái.')}
              </Notice>
            </div>
          ) : null}

          {/* Section tabs; "Đối soát" opens the Nhanh Ship website, Deplao keeps no money. */}
          <div className="flex flex-shrink-0 flex-wrap items-center gap-x-1 gap-y-1 border-b border-border px-4 py-2" role="tablist">
            {WORK_SECTIONS.map(renderTab)}
            <div className="mx-1 h-5 w-px flex-shrink-0 bg-border" aria-hidden="true" />
            {SETUP_SECTIONS.map(renderTab)}
            <button
              type="button"
              onClick={() => ipc.shell?.openExternal(NHANH_SHIP_WEB)}
              title={tr('Đối soát và mọi việc về tiền làm trên ship.nhanh.vn')}
              className="ml-auto inline-flex h-8 flex-shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[0.8125rem] font-medium text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring press"
            >
              {tr('Đối soát')} <ExternalLinkIcon className="h-3.5 w-3.5" />
            </button>
          </div>

          {active ? (
            <div className={active.fill ? 'min-h-0 flex-1 overflow-hidden' : 'min-h-0 flex-1 overflow-y-auto'}>
              <div className={active.fill
                ? 'mx-auto flex h-full w-full max-w-6xl flex-col px-5 py-4'
                : 'mx-auto w-full max-w-6xl px-5 py-5'}
              >
                <active.Component ctx={ctx} />
              </div>
            </div>
          ) : (
            <CenterLoading />
          )}
        </>
      )}
    </div>
  );
}
