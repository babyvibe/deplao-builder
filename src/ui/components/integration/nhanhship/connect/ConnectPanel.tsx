import React, { useEffect, useMemo, useState } from 'react';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/app/appStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { openExternalLink } from '@/lib/chat/links/externalLink';
import { NHANH_SHIP_WEB } from '../../../../../shared/integrations/nhanhship/constants';
import { tr } from '../../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { AlertIcon, CheckIcon, ExternalLinkIcon } from '@/components/common/icons';
import { openShipGuide } from '../common/guide';
import MoneyNote from '../common/MoneyNote';

export interface ConnectPanelProps {
  /** Narrow layout for the chat quick panel (right column). */
  compact?: boolean;
  /** Called after connecting / cancelling, so the parent can reload the connection state. */
  onChanged?: () => void;
}

/** Remaining time of the OAuth window as m:ss. */
function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

const primaryButton = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60';
const secondaryButton = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-input bg-muted px-3.5 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60';
const linkButton = 'text-11 font-medium text-blue-400 hover:underline';

/**
 * Connection flow for Nhanh Ship (shop machine only).
 * Not connected: the three preparation steps + "Kết nối Ship Nhanh".
 * Waiting: reopen / cancel with the remaining time of the browser window.
 * Revoked / needs reconnect: reconnect. Locked: contact Deplao.
 */
export default function ConnectPanel({ compact = false, onChanged }: ConnectPanelProps) {
  const state = useNhanhShipStore(s => s.state);
  const connectStart = useNhanhShipStore(s => s.connectStart);
  const connectReopen = useNhanhShipStore(s => s.connectReopen);
  const connectCancel = useNhanhShipStore(s => s.connectCancel);
  const showNotification = useAppStore(s => s.showNotification);

  const [busy, setBusy] = useState<null | 'start' | 'reopen' | 'cancel'>(null);
  const [now, setNow] = useState(() => Date.now());

  const status = state?.status ?? 'not_connected';
  const isBoss = state?.isBossMachine !== false;
  const connecting = status === 'connecting';

  useEffect(() => {
    if (!connecting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [connecting]);

  const expiresAt = state?.connecting?.expiresAt ? new Date(state.connecting.expiresAt).getTime() : 0;
  const remaining = expiresAt ? expiresAt - now : 0;
  const countdown = useMemo(() => (expiresAt ? formatCountdown(remaining) : ''), [expiresAt, remaining]);

  const run = async (kind: 'start' | 'reopen' | 'cancel', fn: () => Promise<{ ok: boolean; error?: string }>) => {
    if (busy) return;
    setBusy(kind);
    try {
      const result = await fn();
      if (!result.ok && result.error) showNotification(result.error, 'error');
      if (result.ok) onChanged?.();
    } finally {
      setBusy(null);
    }
  };

  const connect = () => run('start', connectStart);
  const reopen = () => run('reopen', connectReopen);
  const cancel = () => run('cancel', connectCancel);

  const guideLink = (
    <button type="button" onClick={openShipGuide} className={linkButton}>
      {tr('Xem hướng dẫn')}
    </button>
  );

  const shell = (children: React.ReactNode) => (
    <div className={cn('space-y-3 rounded-2xl border border-border bg-card', compact ? 'p-3.5' : 'p-5')}>
      {children}
      <div className="border-t border-border/60 pt-3">
        <MoneyNote />
      </div>
    </div>
  );

  if (status === 'locked') {
    return shell(
      <div role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-3">
        <AlertIcon className="mt-0.5 h-4 w-4 flex-shrink-0 text-destructive" />
        <div className="min-w-0">
          <p className="text-xs font-semibold text-foreground">{tr('Kết nối Ship Nhanh đang bị khoá')}</p>
          <p className="mt-0.5 text-11 leading-relaxed text-muted-foreground">
            {tr('Liên hệ Deplao để mở lại kết nối. Đơn đang có vẫn xem được.')}
          </p>
          {guideLink}
        </div>
      </div>,
    );
  }

  if (connecting) {
    return shell(
      <>
        <p className="text-sm font-semibold text-foreground">{tr('Đang chờ bạn xác nhận trên trình duyệt')}</p>
        <p className="text-11 leading-relaxed text-muted-foreground">
          {trx('Đăng nhập Ship Nhanh bằng tài khoản Giám đốc và bấm đồng ý. Xong là Deplao tự kết nối, bạn không cần quay lại trang này.')}
          {countdown && <span className="text-foreground"> {tr('Còn {{countdown}}.', { countdown })}</span>}
        </p>
        {isBoss ? (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={reopen} disabled={!!busy || (expiresAt > 0 && remaining <= 0)} className={`${secondaryButton} gap-1`}>
              <ExternalLinkIcon className="h-3.5 w-3.5" />
              {busy === 'reopen' ? tr('Đang mở...') : tr('Mở lại trang')}
            </button>
            <button type="button" onClick={cancel} disabled={!!busy} className={secondaryButton}>
              {busy === 'cancel' ? tr('Đang huỷ...') : tr('Huỷ')}
            </button>
            {guideLink}
          </div>
        ) : (
          <p className="text-11 text-muted-foreground">{tr('Chỉ máy chủ shop kết nối được Ship Nhanh.')}</p>
        )}
      </>,
    );
  }

  if (!isBoss) {
    return shell(
      <>
        <p className="text-sm font-semibold text-foreground">{tr('Ship Nhanh chưa được kết nối')}</p>
        <p className="text-11 leading-relaxed text-muted-foreground">
          {tr('Chỉ máy chủ shop kết nối được Ship Nhanh. Nhờ chủ shop kết nối trên máy của họ.')}
        </p>
        {guideLink}
      </>,
    );
  }

  const reconnect = status === 'needs_reconnect' || status === 'revoked';
  const reconnectMessage = status === 'revoked'
    ? tr('Kết nối trên máy này đã bị thu hồi. Kết nối lại')
    : tr('Kết nối đã hết hạn. Kết nối lại');

  return shell(
    <>
      {reconnect && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-3">
          <AlertIcon className="mt-0.5 h-4 w-4 flex-shrink-0 text-warning" />
          <p className="text-xs text-foreground">{reconnectMessage}</p>
        </div>
      )}

      <div>
        <h3 className="text-sm font-semibold text-foreground">{tr('Kết nối Ship Nhanh')}</h3>
        <p className="mt-0.5 text-11 leading-relaxed text-muted-foreground">
          {tr('Miễn phí, giao qua nhiều hãng. Deplao kết nối bằng tài khoản Ship Nhanh của bạn, không cần dán khoá.')}
        </p>
      </div>

      <ol className="space-y-2">
        {[
          trx('Có tài khoản Ship Nhanh: đăng ký tại <0>ship.nhanh.vn</0>.', {
            0: (
              <button
                type="button"
                key="web"
                onClick={() => openExternalLink(NHANH_SHIP_WEB)}
                className="font-medium text-blue-400 hover:underline"
              />
            ),
          }),
          tr('Vào Cài đặt > Thông tin người gửi, xác minh thông tin người gửi.'),
          tr('Tài khoản Giám đốc bật "Cho phép kết nối Open API" ở Cài đặt chung > Cài đặt Open API.'),
        ].map((text, index) => (
          <li key={index} className="flex items-start gap-2 text-xs leading-relaxed text-foreground">
            <span className="mt-0.5 flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full bg-blue-600/15 text-10 font-semibold text-blue-500">
              {index + 1}
            </span>
            <span>{text}</span>
          </li>
        ))}
      </ol>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={connect} disabled={!!busy} className={primaryButton}>
          {busy === 'start' ? tr('Đang mở trình duyệt...') : reconnect ? tr('Kết nối lại') : tr('Kết nối Ship Nhanh')}
        </button>
        {guideLink}
      </div>

      {compact && (
        <p className="flex items-center gap-1 text-11 text-muted-foreground">
          <CheckIcon className="h-3.5 w-3.5 text-success" />
          {tr('Đơn cập nhật realtime, tạo đơn ngay trong hội thoại.')}
        </p>
      )}
    </>,
  );
}
