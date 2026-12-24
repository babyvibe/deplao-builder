/**
 * telegramLogin.ts - Helpers for personal Telegram login (asking for a code, MTProto 2FA check & friendly errors).
 *
 * GramJS client.signInWithPassword loops forever when onError does not return true,
 * locking the phone number with PHONE_PASSWORD_FLOOD after a single wrong password.
 * checkTelegramPassword performs a single SRP check and retries at most once on SRP_ID_INVALID.
 */

import { tr } from '../../../shared/i18n';

const FLOOD_WAIT_CODE_RE = /\bFLOOD_WAIT_(\d+)\b/;
const FLOOD_WAIT_TEXT_RE = /\bA wait of (\d+) seconds? is required\b/i;
const RPC_CODE_RE = /^(?:\d+:\s*)?([A-Z][A-Z0-9_]+)(?:\s*\(|$)/;

/** Answers to a sign-in after which the code Telegram sent is worthless: the user has to ask for a new one. */
const LOGIN_OVER_CODES = new Set([
  'PHONE_CODE_EXPIRED',
  'PHONE_NUMBER_INVALID',
  'PHONE_NUMBER_BANNED',
  'PHONE_NUMBER_UNOCCUPIED',
  'PHONE_NUMBER_FLOOD',
  'PHONE_PASSWORD_FLOOD',
  'AUTH_RESTART',
]);

/**
 * Extract the exact Telegram RPC error code (e.g. PHONE_PASSWORD_FLOOD, SRP_ID_INVALID)
 * without matching loose substrings or leaking user input.
 */
export function telegramLoginErrorCode(err: unknown): string {
  const anyErr = err as { errorMessage?: unknown; message?: unknown } | null | undefined;
  const raw = typeof anyErr?.errorMessage === 'string' && anyErr.errorMessage.trim()
    ? anyErr.errorMessage.trim()
    : typeof anyErr?.message === 'string' && anyErr.message.trim()
      ? anyErr.message.trim()
      : String(err ?? '');
  const match = raw.match(RPC_CODE_RE);
  return match ? match[1] : '';
}

function rawTelegramLoginError(err: unknown): string {
  const anyErr = err as { errorMessage?: unknown; message?: unknown } | null | undefined;
  if (typeof anyErr?.errorMessage === 'string' && anyErr.errorMessage) return anyErr.errorMessage;
  if (typeof anyErr?.message === 'string' && anyErr.message) return anyErr.message;
  return String(err ?? '');
}

function floodWaitSeconds(err: unknown, raw: string): number | null {
  const codeMatch = raw.match(FLOOD_WAIT_CODE_RE);
  if (codeMatch) return Number(codeMatch[1]);
  const textMatch = raw.match(FLOOD_WAIT_TEXT_RE);
  if (textMatch) return Number(textMatch[1]);
  const anyErr = err as { errorMessage?: unknown; seconds?: unknown } | null | undefined;
  if (anyErr?.errorMessage === 'FLOOD_WAIT' && typeof anyErr.seconds === 'number' && Number.isFinite(anyErr.seconds)) {
    return anyErr.seconds;
  }
  return null;
}

/**
 * Map known Telegram login RPC error codes to user-friendly translated text.
 * Unknown errors are returned unchanged.
 */
export function friendlyTelegramLoginError(err: unknown): string {
  const raw = rawTelegramLoginError(err);

  const waitSeconds = floodWaitSeconds(err, raw);
  if (waitSeconds !== null) {
    if (waitSeconds < 60) {
      return tr('Telegram yêu cầu chờ {{v1}} giây rồi thử lại', { v1: Math.ceil(waitSeconds) });
    }
    if (waitSeconds < 3600) {
      return tr('Telegram yêu cầu chờ {{v1}} phút rồi thử lại', { v1: Math.ceil(waitSeconds / 60) });
    }
    return tr('Telegram yêu cầu chờ {{v1}} giờ rồi thử lại', { v1: Math.ceil(waitSeconds / 3600) });
  }

  const code = telegramLoginErrorCode(err);
  switch (code) {
    case 'PHONE_PASSWORD_FLOOD':
      return tr('Telegram tạm khoá đăng nhập số này vì thử sai quá nhiều lần. Chờ khoảng 24 giờ rồi thử lại, trong lúc chờ đừng thử đăng nhập thêm.');
    case 'PHONE_NUMBER_FLOOD':
      return tr('Số này đã xin mã quá nhiều lần nên Telegram tạm khoá gửi mã. Chờ khoảng 24 giờ rồi thử lại.');
    case 'PASSWORD_HASH_INVALID':
      return tr('Mật khẩu không đúng');
    case 'PHONE_CODE_INVALID':
    case 'PHONE_CODE_EMPTY':
      return tr('Mã OTP không đúng');
    case 'PHONE_CODE_EXPIRED':
      return tr('Mã OTP đã hết hạn. Bấm Sửa SĐT để nhận mã mới.');
    case 'PHONE_NUMBER_INVALID':
      return tr('Số điện thoại không đúng. Kiểm tra lại đầu số và số.');
    case 'PHONE_NUMBER_BANNED':
      return tr('Số điện thoại này đã bị Telegram cấm.');
    case 'PHONE_NUMBER_UNOCCUPIED':
      return tr('Số này chưa đăng ký Telegram.');
    case 'AUTH_RESTART':
      return tr('Telegram yêu cầu đăng nhập lại từ đầu. Bấm Sửa SĐT rồi gửi mã mới.');
    case 'SRP_ID_INVALID':
      return tr('Phiên kiểm tra mật khẩu đã hết hạn. Nhập lại mật khẩu.');
    default:
      return raw;
  }
}

/**
 * Whether a refused sign-in ends this login. After any other error (a mistyped code, a short wait,
 * a lost connection) Telegram still takes the code it sent, so the user may try again with it.
 */
export function isTelegramLoginOver(err: unknown): boolean {
  return LOGIN_OVER_CODES.has(telegramLoginErrorCode(err));
}

/**
 * Ask Telegram for a login code: the same request as GramJS client.sendCode(), which throws away the
 * length of the code (5 digits for some accounts, 6 for others) and never stops asking while Telegram
 * answers AUTH_RESTART. codeLength is 0 when Telegram does not tell it.
 */
export async function requestTelegramLoginCode(
  client: { invoke: (req: any) => Promise<any> },
  credentials: { apiId: number; apiHash: string },
  phoneNumber: string,
): Promise<{ phoneCodeHash: string; codeLength: number }> {
  const { Api } = require('telegram');
  const request = () => client.invoke(new Api.auth.SendCode({
    phoneNumber,
    apiId: credentials.apiId,
    apiHash: credentials.apiHash,
    settings: new Api.CodeSettings({}),
  }));

  const sent = await request().catch((err: unknown) => {
    if (telegramLoginErrorCode(err) === 'AUTH_RESTART') return request();
    throw err;
  });
  if (!sent?.phoneCodeHash) throw new Error(tr('Không thể gửi mã OTP'));
  return { phoneCodeHash: sent.phoneCodeHash, codeLength: Number(sent.type?.length) || 0 };
}

/**
 * Verify a Telegram 2FA cloud password with a single SRP attempt.
 * Retries exactly once if Telegram responds with SRP_ID_INVALID.
 */
export async function checkTelegramPassword(client: { invoke: (req: any) => Promise<any> }, password: string): Promise<any> {
  const { Api } = require('telegram');
  const { computeCheck } = require('telegram/Password');

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const srp = await client.invoke(new Api.account.GetPassword());
    const check = await computeCheck(srp, password);
    try {
      return await client.invoke(new Api.auth.CheckPassword({ password: check }));
    } catch (err) {
      if (attempt === 0 && telegramLoginErrorCode(err) === 'SRP_ID_INVALID') {
        continue;
      }
      throw err;
    }
  }
}
