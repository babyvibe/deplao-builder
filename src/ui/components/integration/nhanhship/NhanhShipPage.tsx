import React, { useEffect } from 'react';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import type { NhanhShipStatus } from '../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../shared/i18n';
import { Button } from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import { openShipGuide } from './common/guide';
import MoneyNote from './common/MoneyNote';
import ConnectPanel from './connect/ConnectPanel';
import ShipCenter from './center/ShipCenter';
import { CenterLoading, ShipCenterHeader } from './center/centerUi';

export interface NhanhShipPageProps {
  /** Back to the integrations list. */
  onBack: () => void;
}

/**
 * Công cụ → Tích hợp → Ship Nhanh.
 * Connected (or a link that needs reconnecting / was revoked): the full-page Ship Center, which owns every section
 * and its own banners. Not connected, waiting or locked: the same header, then the connect panel or the locked notice.
 */
export default function NhanhShipPage({ onBack }: NhanhShipPageProps) {
  const state = useNhanhShipStore(s => s.state);
  const refresh = useNhanhShipStore(s => s.refresh);

  useEffect(() => { void refresh(); }, [refresh]);

  const status: NhanhShipStatus = state?.status ?? 'not_connected';
  const withConnectPanel = !state || status === 'not_connected' || status === 'connecting';
  const showCenter = !!state && status !== 'not_connected' && status !== 'connecting' && status !== 'locked';

  if (showCenter) {
    return <ShipCenter mode="page" onBack={onBack} />;
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      <ShipCenterHeader
        mode="page"
        title="Ship Nhanh"
        subtitle={tr('Giao hàng nhiều hãng, tạo vận đơn ngay trong hội thoại')}
        status={status}
        onGuide={openShipGuide}
        onBack={onBack}
      />

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-4 p-6">
          {!state ? (
            <CenterLoading text={tr('Đang tải thông tin kết nối...')} />
          ) : withConnectPanel ? (
            <ConnectPanel onChanged={() => { void refresh(); }} />
          ) : (
            <Notice
              tone="destructive"
              title={tr('Kết nối Ship Nhanh đang bị khoá')}
              action={<Button variant="outline" size="sm" onClick={openShipGuide}>{tr('Hướng dẫn')}</Button>}
            >
              {tr('Liên hệ Deplao để mở lại kết nối. Dữ liệu đơn đã tạo vẫn được giữ.')}
            </Notice>
          )}

          {/* ConnectPanel brings its own money note. */}
          {!withConnectPanel && <MoneyNote className="px-1" />}
        </div>
      </div>
    </div>
  );
}
