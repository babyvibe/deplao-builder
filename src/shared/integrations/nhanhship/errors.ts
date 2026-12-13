/**
 * Error codes of the Ship Nhanh flow → Vietnamese sentences (wrapped in tr()).
 * `message` from Deplao server is the last resort; it must never contain receiver personal data.
 */
import { tr } from '../../i18n';
import { formatNumber } from '../../i18n/format';
import { feesTotal } from './rate';
import type { ShipFees } from './types';

export interface ShipErrorLike {
  code?: string | number;
  message?: string;
  retryAfter?: number;
  fees?: ShipFees;
  messages?: unknown;
}

function formatFee(fees?: ShipFees): string {
  return `${formatNumber(feesTotal(fees))} đ`;
}

/** Flattens the server / Nhanh per-field errors into at most 3 short points. */
export function shipErrorDetail(messages: unknown, limit = 3): string {
  const parts: string[] = [];
  const push = (value: unknown): void => {
    if (value === undefined || value === null) return;
    if (typeof value === 'string' || typeof value === 'number') {
      const text = String(value).trim();
      if (text) parts.push(text);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) push(item);
      return;
    }
    if (typeof value === 'object') {
      for (const item of Object.values(value as Record<string, unknown>)) push(item);
    }
  };
  push(messages);
  return parts.slice(0, limit).join('; ');
}

export function shipErrorMessage(err: ShipErrorLike | null | undefined): string {
  const code = String(err?.code ?? '');
  switch (code) {
    case 'ERR_CARRIER_RATE':
      return tr('Phí đã đổi thành {{fee}}. Tạo với phí mới?', { fee: formatFee(err?.fees) });
    case '2':
      return tr('Đã lưu nháp nhưng hãng chưa nhận. Gửi lại');
    case 'ERR_429':
    case 'RATE_LIMITED':
      return tr('Nhanh đang bận, thử lại sau {{n}} giây (nút tự bật lại khi hết giờ)', {
        n: Math.max(1, Math.round(Number(err?.retryAfter) || 30)),
      });
    case 'ERR_NO_PERMISSION':
    case 'ERR_403':
      return tr('Tài khoản cấp quyền thiếu quyền, kết nối lại bằng tài khoản Giám đốc');
    case 'ERR_INVALID_ACCESS_TOKEN':
    case 'NEEDS_RECONNECT':
      return tr('Kết nối đã hết hạn. Kết nối lại');
    case 'INVALID_SHIP_KEY':
    case 'SHIP_KEY_REQUIRED':
      return tr('Kết nối trên máy này đã bị thu hồi. Kết nối lại');
    case 'CONNECTION_LOCKED':
      return tr('Kết nối Ship Nhanh đang bị khoá, liên hệ Deplao');
    case 'CONNECTION_DISCONNECTED':
      return tr('Shop đã ngắt Ship Nhanh. Kết nối lại');
    case 'ERR_ORDER_ALREADY_SENT_CARRIER':
      return tr('Đơn đã gửi hãng, dùng Huỷ');
    case 'ORDER_NOT_EDITABLE':
    case 'ORDER_NOT_SENDABLE':
      return tr('Đơn đã gửi hãng, không sửa hay gửi lại được');
    case 'ORDER_NOT_SENT':
      return tr('Chỉ khiếu nại được đơn đã gửi hãng');
    case 'PAGE_FORBIDDEN':
    case 'PAGE_IN_USE':
      return tr('Page này đang dùng Ship Nhanh của doanh nghiệp khác');
    case 'PAGE_NOT_ATTACHED':
      return tr('Page này chưa dùng Ship Nhanh');
    case 'ERR_SENDER_ADDRESS_EXCEED_LIMIT':
      return tr('Đã đủ 1.000 kho đang hoạt động trên Ship Nhanh');
    case 'ERR_INVALID_FORM_FIELDS':
    case 'INVALID_FORM_FIELDS': {
      const detail = shipErrorDetail(err?.messages);
      return detail
        ? tr('Thông tin chưa đúng: {{detail}}', { detail })
        : tr('Thông tin chưa đúng');
    }
    case 'IMAGE_TOO_LARGE':
      return tr('Ảnh quá 20 MB');
    case 'TOO_MANY_IMAGES':
      return tr('Tối đa 5 ảnh');
    case 'NHANH_UNAVAILABLE':
      return tr('Không gọi được Ship Nhanh, thử lại sau');
    case 'BOSS_ONLY':
      return tr('Chỉ chủ shop làm được thao tác này');
    default: {
      const message = String(err?.message ?? '').trim();
      return message || tr('Thao tác Ship Nhanh thất bại');
    }
  }
}
