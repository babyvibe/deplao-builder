/**
 * Instagram plug of the shared credential wizard (NativeLoginWizard): IPC calls to the 'ig:login*' handlers and the Vietnamese
 * texts of fields, steps and errors. The main process already turns bridge errors into Vietnamese (describeIgError); the
 * checkpoint family gets the one-line hint below.
 */
import type { NativeLoginIpcField, NativeLoginIpcStep } from '@/lib/ipc';
import igIpc from '@/lib/instagram/igIpc';
import { tr } from '../../../../../shared/i18n';
import { igLoginStepText } from '../../../../../shared/instagram/loginReasons';
import type { NativeLoginAdapter, NativeWizardResult } from '../NativeLoginWizard';

/** Reasons / codes where only the Instagram app can unblock the account. */
const CHECKPOINT_REASONS = new Set([
  'challenge_required', 'checkpoint_required', 'consent_required', 'checkpoint_unsupported', 'unexpected_checkpoint', 'unsupported_step',
]);

/** Label of a login field: by id first, then by the bridge's English label; unknown labels stay as sent. */
export function translateInstagramField(label: string, id: string): string {
  const byId: Record<string, string> = {
    username: tr('Tên người dùng'), password: tr('Mật khẩu'), verification_code: tr('Mã xác minh'), code: tr('Mã xác minh'),
    otp_code: tr('Mã xác minh'), email_code: tr('Mã xác minh từ email'), sms_code: tr('Mã xác minh qua SMS'),
    totp_code: tr('Mã xác thực 6 chữ số'), backup_code: tr('Mã dự phòng'), account: tr('Hồ sơ Instagram'),
    profile: tr('Hồ sơ Instagram'), choice: tr('Lựa chọn'), method: tr('Phương thức xác thực'), retry: tr('Thử lại'),
  };
  if (byId[id]) return byId[id];
  const byLabel: Record<string, string> = {
    Username: tr('Tên người dùng'), 'Username, email or phone number': tr('Tên người dùng'), Password: tr('Mật khẩu'),
    'Verification code': tr('Mã xác minh'), 'Security code': tr('Mã xác minh'), Code: tr('Mã xác minh'),
    'Six-digit code': tr('Mã xác thực 6 chữ số'), 'Backup code': tr('Mã dự phòng'), Profile: tr('Hồ sơ Instagram'),
    Account: tr('Hồ sơ Instagram'), 'Login method': tr('Phương thức xác thực'),
  };
  return byLabel[label] || label;
}

export function translateInstagramOption(value: string): string {
  return ({
    Email: 'Email', SMS: 'SMS', WhatsApp: 'WhatsApp', 'Text message': tr('Tin nhắn SMS'), 'Authentication app': tr('Ứng dụng xác thực'),
    'Backup code': tr('Mã dự phòng'), Retry: tr('Thử lại'), retry: tr('Thử lại'), Continue: tr('Tiếp tục'), Cancel: tr('Huỷ'), Other: tr('Khác'),
  } as Record<string, string>)[value] || value;
}

/** Text of a step: our Vietnamese text per reason, else the bridge text (Android steps carry Instagram's own words). */
export function instagramStepInstruction(step: NativeLoginIpcStep & { reason?: string }): string {
  return igLoginStepText(step.reason) || step.instructions || tr('Hoàn tất bước xác thực trên Instagram.');
}

/** Message for a failed answer. */
export function instagramErrorText(result: NativeWizardResult): string {
  if (result.reason && CHECKPOINT_REASONS.has(result.reason)) return tr('Mở app Instagram để xác minh rồi thử lại');
  if (result.code === 'CHECKPOINT') return tr('Mở app Instagram để xác minh rồi thử lại');
  return result.error || tr('Đăng nhập Instagram thất bại. Hãy thử lại.');
}

/** True when the step asks for a code (the "other way" link there also asks Instagram to send a new one). */
function isCodeStep(step: NativeLoginIpcStep): boolean {
  return (step.user_input?.fields || []).some((field: NativeLoginIpcField) => field.type === '2fa_code');
}

export const INSTAGRAM_LOGIN_ADAPTER: NativeLoginAdapter = {
  fieldIdPrefix: 'ig-native-login-',
  intro: {
    title: tr('Đăng nhập Instagram bằng tài khoản'),
    body: tr('Nhập tên người dùng và mật khẩu Instagram. Ứng dụng tự quản lý phiên đăng nhập; nếu Instagram yêu cầu xác minh lại, bạn chỉ cần đăng nhập lại tại đây.'),
  },
  start: (proxyId) => igIpc.call('loginStart', { proxyId: proxyId ?? undefined }),
  submit: (sessionId, input) => igIpc.call('loginSubmit', { sessionId, input }),
  wait: (sessionId) => igIpc.call('loginWait', { sessionId }),
  back: (sessionId) => igIpc.call('loginBack', { sessionId }),
  runWebStep: (sessionId) => igIpc.call('loginRunWebStep', { sessionId }),
  cancel: (sessionId) => igIpc.call('loginCancel', { sessionId }),
  isDone: (result) => !!result.complete,
  doneNotices: { progress: tr('Đăng nhập Instagram thành công! Đang hoàn tất thiết lập tài khoản...'), added: tr('Tài khoản Instagram đã được thêm vào ứng dụng!') },
  stepInstruction: instagramStepInstruction,
  fieldDescription: (value) => value,
  fieldLabel: (field) => translateInstagramField(field.name, field.id),
  option: translateInstagramOption,
  errorText: instagramErrorText,
  text: { startFailed: tr('Không thể khởi tạo đăng nhập Instagram.'), noNextStep: tr('Instagram chưa trả về bước xác thực tiếp theo. Vui lòng thử lại.') },
  backLabel: (step) => (isCodeStep(step) ? tr('Gửi lại mã hoặc thử cách khác') : tr('Thử cách xác minh khác')),
  autoOpenWebStep: true,
  webWaitingText: tr('Đang chờ xác minh trong cửa sổ...'),
};
