/**
 * Trung tâm Ship Nhanh → Cài đặt: four status tiles, the pages using Ship Nhanh (one row each), how hoả tốc locates the
 * receiver (free tools or the shop's Google key), and a right column with
 * the connection card, the notification switches of this machine and the reconciliation link. Customer notice templates
 * live in the "Chăm sóc tự động" tab; the "Báo khách" button of a page row opens that tab with the page selected.
 */
import React from 'react';
import ipc from '@/lib/ipc';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { formatShipDate } from '@/lib/integrations/nhanhship/format';
import { NHANH_SHIP_WEB } from '../../../../../shared/integrations/nhanhship/constants';
import { tr, trc } from '../../../../../shared/i18n';
import {
  ActivityIcon, CalendarIcon, CheckCircleIcon, ExternalLinkIcon, UsersIcon,
} from '@/components/common/icons';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui';
import ShipNhanhNotifySettings from '@/components/settings/notifications/ShipNhanhNotifySettings';
import ConnectedSummary, { SHIP_TOKEN_WARNING_DAYS } from '../connect/ConnectedSummary';
import PageSettingsList from '../connect/PageSettingsList';
import InstantLocationSettings from './InstantLocationSettings';
import { StatTile, type Tone } from './centerUi';
import type { ShipCenterSectionProps } from './centerTypes';

export default function SettingsSection({ ctx }: ShipCenterSectionProps) {
  const state = useNhanhShipStore((s) => s.state);
  const refresh = useNhanhShipStore((s) => s.refresh);

  if (!state) return null;

  const connectionTone: Tone = state.status === 'connected' ? 'success' : state.status === 'revoked' || state.status === 'locked' ? 'danger' : 'warning';
  const connectionLabel = state.status === 'connected'
    ? tr('Đã kết nối')
    : state.status === 'revoked' ? tr('Bị thu hồi') : state.status === 'locked' ? tr('Bị khoá') : tr('Cần kết nối lại');

  const daysLeft = typeof state.daysLeft === 'number' ? state.daysLeft : null;
  const expiredAt = formatShipDate(state.tokenExpiredAt, { dateOnly: true });
  const expiryTone: Tone = daysLeft === null ? 'neutral' : daysLeft <= 0 ? 'danger' : daysLeft < SHIP_TOKEN_WARNING_DAYS ? 'warning' : 'neutral';
  const expiryValue = daysLeft === null ? tr('Chưa rõ') : daysLeft > 0 ? tr('còn {{count}} ngày', { count: daysLeft }) : tr('đã hết hạn');

  const unassigned = state.pages.filter((page) => page.defaultSenderAddressId == null).length;

  const realtimeTone: Tone = state.realtime === 'live' ? 'success' : state.realtime === 'polling' ? 'info' : 'warning';
  const realtimeLabel = state.realtime === 'live' ? tr('Trực tiếp') : state.realtime === 'polling' ? tr('Định kỳ') : tr('Tạm ngắt');

  return (
    <div className="w-full">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          icon={CheckCircleIcon}
          label={trc('tên mục', 'Kết nối')}
          value={connectionLabel}
          tone={connectionTone}
          hint={state.businessId ? tr('Doanh nghiệp {{businessId}}', { businessId: state.businessId }) : undefined}
        />
        <StatTile
          icon={CalendarIcon}
          label={tr('Hạn kết nối')}
          value={expiryValue}
          tone={expiryTone}
          hint={daysLeft === null ? tr('Ship Nhanh chưa báo hạn') : expiredAt || undefined}
        />
        <StatTile
          icon={UsersIcon}
          label={tr('Page dùng Ship Nhanh')}
          value={state.pages.length}
          tone="primary"
          hint={state.pages.length === 0
            ? tr('Chưa gắn page nào')
            : unassigned > 0
              ? <span className="text-amber-700 dark:text-amber-400">{tr('{{count}} page chưa gán kho', { count: unassigned })}</span>
              : tr('Đã gán kho đủ')}
        />
        <StatTile
          icon={ActivityIcon}
          label={tr('Cập nhật trạng thái')}
          value={realtimeLabel}
          tone={realtimeTone}
          hint={state.realtime === 'live'
            ? tr('Đơn đổi trạng thái ngay khi hãng báo')
            : state.realtime === 'polling'
              ? tr('Deplao kiểm tra trạng thái mỗi phút')
              : tr('Không nhận cập nhật cho tới khi kết nối lại')}
        />
      </div>

      <div className="mt-4 grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-8">
          <PageSettingsList
            state={state}
            onChanged={() => { void refresh(); }}
            onOpenNotifyCustomer={(pageId) => ctx.openSection('care', { focusPageId: pageId })}
            onOpenWarehouses={() => ctx.openSection('warehouse')}
          />
          <InstantLocationSettings />
        </div>

        <div className="space-y-4 lg:col-span-4">
          <ConnectedSummary state={state} onChanged={() => { void refresh(); }} />

          <Card>
            <CardHeader>
              <CardTitle>{tr('Thông báo trên máy này')}</CardTitle>
              <CardDescription>{tr('Chỉ áp dụng cho máy đang dùng, mỗi máy tự chọn.')}</CardDescription>
            </CardHeader>
            <CardContent>
              <ShipNhanhNotifySettings compact />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{tr('Đối soát')}</CardTitle>
              <CardDescription>
                {tr('Tiền COD, cước và đối soát làm trực tiếp với Ship Nhanh trên ship.nhanh.vn. Deplao không giữ tiền.')}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button
                variant="outline"
                size="sm"
                onClick={() => ipc.shell?.openExternal(NHANH_SHIP_WEB)}
                rightIcon={<ExternalLinkIcon className="h-3.5 w-3.5" />}
              >
                {tr('Mở ship.nhanh.vn')}
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
