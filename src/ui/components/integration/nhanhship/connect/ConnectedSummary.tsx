import React, { useState } from 'react';
import { useAppStore } from '@/store/app/appStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { formatShipDate } from '@/lib/integrations/nhanhship/format';
import type { NhanhShipState } from '../../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import { showConfirm } from '@/components/common/ConfirmDialog';

export interface ConnectedSummaryProps {
  state: NhanhShipState;
  /** Narrow layout for the chat quick panel. */
  compact?: boolean;
  /** Called after reconnecting / disconnecting, so the parent can reload. */
  onChanged?: () => void;
}

/** Token counts as "about to expire" below this many days: the date turns warning colour and "Kết nối lại" comes forward. */
export const SHIP_TOKEN_WARNING_DAYS = 30;

/**
 * Card "Kết nối Ship Nhanh": business, token expiry, reconnect / disconnect.
 * The shop machine can reconnect and disconnect; an employee machine only reads.
 */
export default function ConnectedSummary({ state, compact = false, onChanged }: ConnectedSummaryProps) {
  const connectStart = useNhanhShipStore(s => s.connectStart);
  const disconnect = useNhanhShipStore(s => s.disconnect);
  const showNotification = useAppStore(s => s.showNotification);
  const [busy, setBusy] = useState<null | 'reconnect' | 'disconnect'>(null);

  const isBoss = state.isBossMachine !== false;
  const statusGone = state.status === 'needs_reconnect' || state.status === 'revoked';
  const daysLeft = typeof state.daysLeft === 'number' ? state.daysLeft : null;
  const expiring = statusGone || (daysLeft !== null && daysLeft < SHIP_TOKEN_WARNING_DAYS);
  const expiredAt = formatShipDate(state.tokenExpiredAt, { dateOnly: true });

  const reconnect = async () => {
    if (busy) return;
    setBusy('reconnect');
    try {
      const result = await connectStart();
      if (!result.ok) showNotification(result.error || tr('Không kết nối lại được Ship Nhanh'), 'error');
      else onChanged?.();
    } finally {
      setBusy(null);
    }
  };

  const disconnectNow = async () => {
    if (busy) return;
    const confirmed = await showConfirm({
      title: tr('Ngắt kết nối Ship Nhanh trên máy này? Bạn có thể kết nối lại sau.'),
      confirmText: tr('Ngắt kết nối'),
      variant: 'danger',
    });
    if (!confirmed) return;
    setBusy('disconnect');
    try {
      const result = await disconnect();
      if (!result.ok) showNotification(result.error || tr('Không ngắt được kết nối Ship Nhanh'), 'error');
      else {
        showNotification(tr('Đã ngắt kết nối Ship Nhanh'), 'success');
        onChanged?.();
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{tr('Kết nối Ship Nhanh')}</CardTitle>
        <CardDescription>{tr('Kết nối lại khi sắp hết hạn hoặc đổi tài khoản Giám đốc')}</CardDescription>
      </CardHeader>
      <CardContent className={compact ? 'space-y-2.5' : 'space-y-3'}>
        <div className="space-y-1">
          {state.businessId && (
            <p className="text-sm text-foreground">
              {trx('Doanh nghiệp: <0>{{businessId}}</0>', { 0: <span className="font-mono" />, businessId: state.businessId })}
            </p>
          )}
          {expiredAt ? (
            <p className={expiring ? 'text-xs font-medium text-amber-700 dark:text-amber-400' : 'text-xs text-muted-foreground'}>
              {tr('Hạn kết nối: {{date}}', { date: expiredAt })}
              {daysLeft !== null && ` · ${daysLeft > 0 ? tr('còn {{count}} ngày', { count: daysLeft }) : tr('đã hết hạn')}`}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">{tr('Ship Nhanh chưa báo hạn kết nối.')}</p>
          )}
        </div>

        {expiring && (
          <Notice tone="warning">
            {statusGone
              ? tr('Ship Nhanh cần kết nối lại để tạo đơn và nhận cập nhật trạng thái.')
              : tr('Kết nối Ship Nhanh sắp hết hạn. Kết nối lại bằng tài khoản Giám đốc để gián đoạn không xảy ra.')}
          </Notice>
        )}

        {isBoss && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={expiring ? 'primary' : 'outline'}
              size="sm"
              onClick={reconnect}
              disabled={!!busy}
              loading={busy === 'reconnect'}
            >
              {busy === 'reconnect' ? tr('Đang mở trình duyệt...') : tr('Kết nối lại')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={disconnectNow}
              disabled={!!busy}
              loading={busy === 'disconnect'}
              className="text-destructive hover:bg-destructive/10"
            >
              {busy === 'disconnect' ? tr('Đang ngắt...') : tr('Ngắt kết nối')}
            </Button>
          </div>
        )}

        {!isBoss && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {tr('Máy nhân viên chỉ xem thông tin kết nối. Chỉ máy chủ shop kết nối lại hoặc ngắt được Ship Nhanh.')}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
