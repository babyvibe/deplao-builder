/**
 * Login inputs of the WhatsApp channel (QR, pairing code, passkey) and their checks.
 */
import { waPhoneDigits } from '../../../shared/whatsapp/jid';
import { tr } from '../../../shared/i18n';

export interface WaLoginStartOptions {
  /** Proxy to log in through (accounts.proxy_id chosen in the login dialog); null / absent = direct. */
  proxyId?: number | null;
  /** Re-login of this account: the paired phone must be the same number. */
  accountId?: string;
  /** History sync of the pairing: days (0 = phone default "recent"), fullHistory = everything. */
  historyDays?: number;
  fullHistory?: boolean;
}

export interface WaLoginPhoneOptions extends WaLoginStartOptions {
  phone: string;
}

export interface WaLoginPasskeyOptions {
  loginId: string;
  response?: Record<string, any>;
  confirm?: boolean;
}

/**
 * International number for loginPhone: '+', spaces, dashes, dots and brackets allowed, 7-15 digits, never a leading 0
 * (a local number is refused, not guessed as Vietnamese). Returns '+<digits>' or throws a user-facing error.
 */
export function normalizeLoginPhone(input: unknown): string {
  const raw = String(input ?? '').trim();
  if (!raw || /[^\d+\s\-.()]/.test(raw)) throw new Error(tr('Số điện thoại không hợp lệ'));
  const digits = waPhoneDigits(raw);
  if (digits.length < 7 || digits.length > 15) throw new Error(tr('Số điện thoại không hợp lệ'));
  if (digits.startsWith('0')) throw new Error(tr('Nhập số theo dạng quốc tế, có mã nước (ví dụ +84 90 123 4567)'));
  return `+${digits}`;
}
