/**
 * waLoginErrors.ts: turns login failures (pairError / loginFailed events, IPC errors) into one of a few
 * user-facing kinds with a clear Vietnamese message.
 */
import { tr } from '../../../../../shared/i18n';

export type WaLoginErrorKind = 'temporaryBan' | 'clientOutdated' | 'network' | 'cancelled' | 'expired' | 'other';

export interface WaLoginError {
  kind: WaLoginErrorKind;
  message: string;
}

/** "5 phút", "2 giờ 10 phút" from a duration in milliseconds. */
export function formatBanDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes < 60) return tr('{{n}} phút', { n: minutes });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours >= 48) return tr('{{n}} ngày', { n: Math.round(hours / 24) });
  return rest ? tr('{{h}} giờ {{m}} phút', { h: hours, m: rest }) : tr('{{h}} giờ', { h: hours });
}

/** Input is whatever the event or the IPC result carried: { reason?, code?, message?, error?, expireMs? }. */
export function classifyWaLoginError(input: any): WaLoginError {
  const reason = String(input?.reason || '').toLowerCase();
  const code = String(input?.code || '').toLowerCase();
  const raw = String(input?.message || input?.error || '');
  const text = `${reason} ${code} ${raw}`.toLowerCase();

  if (reason === 'client-outdated' || /outdated|clientoutdated/.test(text)) {
    return { kind: 'clientOutdated', message: tr('Phiên bản WhatsApp trong Deplao đã cũ. Hãy cập nhật Deplao rồi thử lại.') };
  }
  if (/temporary.?ban|temp.?ban/.test(text)) {
    const ms = Number(input?.expireMs || 0);
    return {
      kind: 'temporaryBan',
      message: ms > 0
        ? tr('WhatsApp tạm khoá số này. Thử lại sau {{time}}.', { time: formatBanDuration(ms) })
        : tr('WhatsApp tạm khoá số này. Thử lại sau ít phút.'),
    };
  }
  if (reason === 'timeout') return { kind: 'expired', message: tr('Mã đã hết hạn. Tạo mã mới để thử lại.') };
  if (/cancel|aborted|huỷ/.test(text)) return { kind: 'cancelled', message: tr('Đã huỷ đăng nhập.') };
  if (/network|econn|enotfound|etimedout|offline|proxy|mạng|kết nối/.test(text)) {
    return { kind: 'network', message: tr('Không kết nối được tới WhatsApp. Kiểm tra mạng hoặc proxy rồi thử lại.') };
  }
  return { kind: 'other', message: raw || tr('Không đăng nhập được WhatsApp. Thử lại.') };
}
