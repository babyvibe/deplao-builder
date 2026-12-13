/**
 * Session events of the WhatsApp bridge -> account status (pure; WhatsAppService applies the result).
 * Contract: docs/bridges/whatsapp-rpc.md 7.1. Notices are shown inside the app only, never as OS notifications.
 */
import type { BridgeEvent } from '../../bridges';
import type { WaAccountState, WaAccountStatus } from '../../../models/whatsapp';
import { tr } from '../../../shared/i18n';

export type WaNoticeKind =
  | 'loggedOut' | 'streamReplaced' | 'temporaryBan' | 'clientOutdated' | 'connectFailure' | 'reachoutTimelock';

export interface WaNotice {
  kind: WaNoticeKind;
  level: 'info' | 'warning' | 'error';
  message: string;
  /** Unix ms, for bans / time locks. */
  until?: number;
}

export interface WaSessionOutcome {
  patch: Partial<WaAccountStatus>;
  notice?: WaNotice;
  /** Stop the account's bridge and do not reconnect by itself (needs a user action). */
  stop?: boolean;
  /** Start the connection again later (connect failures the library does not retry). */
  retry?: boolean;
}

/** States that need a user action before Deplao connects again. */
export const WA_BLOCKING_STATES: ReadonlySet<WaAccountState> = new Set<WaAccountState>(['loggedOut', 'streamReplaced', 'clientOutdated']);

export function emptyWaStatus(accountId: string, state: WaAccountState = 'stopped'): WaAccountStatus {
  return { accountId, state, online: false, caughtUp: false, updatedAt: Date.now() };
}

/** Whole minutes left until `at` (at least 1). */
function minutesUntil(at: number, now = Date.now()): number {
  return Math.max(1, Math.ceil((at - now) / 60_000));
}

function loggedOutNotice(): WaNotice {
  return {
    kind: 'loggedOut',
    level: 'error',
    message: tr('WhatsApp đã đăng xuất thiết bị này. Đăng nhập lại để tiếp tục, tin nhắn cũ vẫn được giữ.'),
  };
}

function tempBanNotice(expiresAt: number | undefined): WaNotice {
  return {
    kind: 'temporaryBan',
    level: 'error',
    message: expiresAt
      ? tr('WhatsApp tạm khoá gửi tin của tài khoản này khoảng {{minutes}} phút. Chiến dịch của tài khoản đã dừng.', { minutes: minutesUntil(expiresAt) })
      : tr('WhatsApp tạm khoá gửi tin của tài khoản này. Chiến dịch của tài khoản đã dừng.'),
    ...(expiresAt ? { until: expiresAt } : {}),
  };
}

function outdatedNotice(): WaNotice {
  return {
    kind: 'clientOutdated',
    level: 'error',
    message: tr('WhatsApp không nhận phiên bản này nữa. Cập nhật Deplao để kết nối lại.'),
  };
}

/** Map one bridge event; null = not a session event (it only goes to ingest). */
export function mapWaSessionEvent(evt: BridgeEvent, now = Date.now()): WaSessionOutcome | null {
  const d: any = evt?.data ?? {};
  switch (evt?.type) {
    case 'connected':
      // Connected clears a temporary ban (contract 7.1); offline catch-up follows.
      return {
        patch: {
          state: 'connected', online: true, caughtUp: false, unstable: false,
          tempBan: undefined, errorCode: undefined, message: undefined,
        },
      };
    case 'disconnected':
      return { patch: { state: 'disconnected', online: false, unstable: false } };
    case 'keepAlive':
      return { patch: { unstable: !d.ok } };
    case 'loggedOut':
      return {
        patch: { state: 'loggedOut', online: false, errorCode: 'AUTH_EXPIRED', message: loggedOutNotice().message },
        notice: loggedOutNotice(),
        stop: true,
      };
    case 'streamReplaced': {
      const notice: WaNotice = {
        kind: 'streamReplaced',
        level: 'warning',
        message: tr('Phiên WhatsApp này đang được mở ở nơi khác nên Deplao đã ngắt kết nối. Bấm Kết nối lại khi muốn dùng tiếp trên Deplao.'),
      };
      return { patch: { state: 'streamReplaced', online: false, message: notice.message }, notice, stop: true };
    }
    case 'temporaryBan': {
      const expiresAt = Number(d.expiresAt) || (Number(d.expireMs) ? now + Number(d.expireMs) : 0);
      const notice = tempBanNotice(expiresAt || undefined);
      return {
        patch: {
          state: 'tempBanned', errorCode: 'TEMP_BANNED', message: notice.message,
          tempBan: { code: Number(d.code) || 0, reason: String(d.reason || ''), expiresAt },
        },
        notice,
      };
    }
    case 'clientOutdated':
      return {
        patch: { state: 'clientOutdated', online: false, errorCode: 'UNSUPPORTED', message: outdatedNotice().message },
        notice: outdatedNotice(),
        stop: true,
      };
    case 'connectFailure': {
      const code = String(d.errorCode || 'INTERNAL');
      if (code === 'AUTH_EXPIRED') {
        return {
          patch: { state: 'loggedOut', online: false, errorCode: code, message: loggedOutNotice().message },
          notice: loggedOutNotice(),
          stop: true,
        };
      }
      if (code === 'UNSUPPORTED') {
        return {
          patch: { state: 'clientOutdated', online: false, errorCode: code, message: outdatedNotice().message },
          notice: outdatedNotice(),
          stop: true,
        };
      }
      if (code === 'TEMP_BANNED') {
        const notice = tempBanNotice(undefined);
        return {
          patch: { state: 'tempBanned', online: false, errorCode: code, message: notice.message, tempBan: { code: Number(d.code) || 0, reason: String(d.reason || ''), expiresAt: 0 } },
          notice,
          retry: true,
        };
      }
      const message = code === 'NETWORK'
        ? tr('Không kết nối được tới WhatsApp. Deplao sẽ thử lại.')
        : tr('WhatsApp từ chối kết nối ({{code}}). Deplao sẽ thử lại.', { code: d.code ?? code });
      return { patch: { state: 'disconnected', online: false, errorCode: code, message }, retry: true };
    }
    case 'offlineSyncPreview':
      return { patch: { caughtUp: false } };
    case 'offlineSyncCompleted':
      return { patch: { caughtUp: true } };
    case 'reachoutTimelock': {
      const active = !!d.active;
      const endsAt = Number(d.endsAt) || undefined;
      return {
        patch: { reachoutTimelock: { active, ...(endsAt ? { endsAt } : {}) } },
        ...(active ? {
          notice: {
            kind: 'reachoutTimelock' as const,
            level: 'warning' as const,
            message: tr('WhatsApp đang tạm giới hạn nhắn tin cho người lạ từ tài khoản này. Chiến dịch của tài khoản đã dừng.'),
            ...(endsAt ? { until: endsAt } : {}),
          },
        } : {}),
      };
    }
    case 'streamError':
      return { patch: {} };
    default:
      return null;
  }
}

/** User-facing reason for event:disconnected payloads. */
export function waDisconnectReason(state: WaAccountState): string {
  switch (state) {
    case 'loggedOut': return 'session_invalid';
    case 'streamReplaced': return 'stream_replaced';
    case 'clientOutdated': return 'client_outdated';
    case 'tempBanned': return 'temp_banned';
    case 'failed': return 'bridge_failed';
    default: return 'disconnected';
  }
}

/** Friendly text of a pairError event. */
export function waPairErrorMessage(reason: string): string {
  switch (reason) {
    case 'timeout': return tr('Mã đã hết hạn. Tạo mã mới để thử lại.');
    case 'client-outdated': return outdatedNotice().message;
    case 'scanned-without-multidevice': return tr('Điện thoại chưa bật thiết bị liên kết. Cập nhật WhatsApp trên điện thoại rồi quét lại.');
    case 'passkey': return tr('Xác minh passkey không thành công. Thử lại.');
    default: return tr('Không ghép nối được với WhatsApp. Thử lại.');
  }
}
