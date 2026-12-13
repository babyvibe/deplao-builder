/**
 * Vietnamese texts for the `reason` ids of Instagram login steps and login errors (docs/bridges/instagram-rpc.md).
 * The bridge sends English text plus a stable reason; Deplao shows its own text per reason.
 * Bridge errors come as "<reason>: <English text>" with a protocol errorCode.
 */
import { tr } from '../i18n';

/** Instructions of a login step by reason ('' = unknown reason: keep the bridge text). */
export function igLoginStepText(reason: string | undefined): string {
  switch (reason) {
    case 'credentials_missing': return tr('Nhập tên người dùng và mật khẩu Instagram.');
    case 'credentials_rejected': return tr('Tên người dùng hoặc mật khẩu chưa đúng. Kiểm tra lại rồi thử lần nữa.');
    case 'registration_offered': return tr('Instagram không tìm thấy tài khoản này. Kiểm tra lại tên người dùng.');
    case 'session_expired': return tr('Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.');
    case 'request_failed': return tr('Không gửi được yêu cầu tới Instagram. Kiểm tra mạng rồi thử lại.');
    case 'security_state_missing': return tr('Instagram cần xác minh lại. Hãy thử đăng nhập lần nữa.');
    case 'login_rejected': return tr('Instagram từ chối đăng nhập. Hãy thử lại sau ít phút.');
    case 'profile_two_factor': return tr('Hồ sơ này bật xác thực 2 lớp, nhập mã để tiếp tục.');
    case 'profile_switch_failed': return tr('Không chuyển được sang hồ sơ đã chọn. Hãy thử lại.');
    case 'code_required': return tr('Nhập mã xác minh Instagram đã gửi cho bạn.');
    case 'code_request_failed': return tr('Không gửi được mã xác minh. Hãy thử lại.');
    case 'code_resent': return tr('Instagram vừa gửi mã mới. Nhập mã mới nhất.');
    case 'code_rejected': return tr('Mã xác minh chưa đúng. Kiểm tra lại rồi nhập lần nữa.');
    case 'code_totp': return tr('Nhập mã 6 số trong ứng dụng xác thực.');
    case 'code_email': return tr('Nhập mã Instagram đã gửi tới email của bạn.');
    case 'code_sms_or_whatsapp': return tr('Nhập mã Instagram đã gửi qua SMS hoặc WhatsApp.');
    case 'code_sms': return tr('Nhập mã Instagram đã gửi qua SMS.');
    case 'code_whatsapp': return tr('Nhập mã Instagram đã gửi qua WhatsApp.');
    case 'code_generic': return tr('Nhập mã xác minh Instagram.');
    case 'inbox_retry': return tr('Chưa tải được hộp thư Instagram. Bấm Thử lại.');
    case 'web_login': return tr('Instagram cần bạn đăng nhập trong cửa sổ xác minh.');
    case 'web_challenge': return tr('Instagram cần xác minh trong cửa sổ riêng. Làm theo hướng dẫn trên trang.');
    default: return '';
  }
}

/** Login error text by reason ('' = unknown). */
export function igLoginErrorText(reason: string | undefined): string {
  switch (reason) {
    case 'credentials_missing': return tr('Nhập tên người dùng và mật khẩu Instagram.');
    case 'credentials_too_long': return tr('Tên người dùng hoặc mật khẩu quá dài.');
    case 'input_invalid': return tr('Dữ liệu nhập chưa hợp lệ.');
    case 'no_login':
    case 'stale_step': return tr('Phiên đăng nhập đã kết thúc. Hãy bắt đầu lại.');
    case 'login_cancelled': return tr('Đã huỷ đăng nhập.');
    case 'missing_cookies': return tr('Cửa sổ xác minh đóng trước khi Instagram xác nhận. Hãy thử lại.');
    case 'rate_limited': return tr('Instagram tạm giới hạn đăng nhập. Hãy thử lại sau ít phút.');
    case 'account_suspended': return tr('Tài khoản Instagram đang bị đình chỉ. Mở ứng dụng Instagram để xem chi tiết.');
    case 'challenge_required':
    case 'checkpoint_required':
    case 'consent_required':
    case 'checkpoint_unsupported':
    case 'unexpected_checkpoint':
    case 'unsupported_step': return tr('Instagram cần xác minh tài khoản. Mở ứng dụng Instagram để xác minh rồi đăng nhập lại.');
    case 'passkey_required': return tr('Tài khoản cần khoá đăng nhập (passkey). Tắt passkey trong ứng dụng Instagram rồi thử lại.');
    case 'captcha_unsupported': return tr('Instagram yêu cầu captcha chưa hỗ trợ. Hãy đăng nhập trên ứng dụng Instagram trước rồi thử lại.');
    case 'risky_contact_point': return tr('Instagram cần bạn thêm email vào tài khoản. Thêm trong ứng dụng Instagram rồi thử lại.');
    case 'no_challenge': return tr('Hãy xác nhận đăng nhập trên thiết bị quen thuộc. Có thể mất vài giờ trước khi thử lại được.');
    case 'account_pending_deletion': return tr('Tài khoản đang chờ xoá. Mở ứng dụng Instagram để giữ lại tài khoản.');
    case 'token_invalidated':
    case 'approval_expired':
    case 'session_expired': return tr('Phiên xác minh đã hết hạn. Hãy đăng nhập lại.');
    case 'request_failed':
    case 'verification_failed':
    case 'inbox_load_failed': return tr('Không kết nối được Instagram. Kiểm tra mạng hoặc proxy rồi thử lại.');
    case 'step_timeout': return tr('Hết thời gian chờ Instagram. Hãy thử lại.');
    case 'login_failed':
    case 'missing_auth':
    case 'own_id_missing': return tr('Đăng nhập Instagram thất bại. Hãy thử lại.');
    default: return '';
  }
}

/** Fallback text per protocol error code. */
export function igErrorCodeText(code: string | undefined): string {
  switch (code) {
    case 'RATE_LIMITED': return tr('Instagram tạm giới hạn thao tác. Hãy thử lại sau ít phút.');
    case 'TEMP_BANNED': return tr('Tài khoản Instagram đang bị đình chỉ. Mở ứng dụng Instagram để xem chi tiết.');
    case 'CHECKPOINT': return tr('Instagram cần xác minh tài khoản. Mở ứng dụng Instagram để xác minh.');
    case 'AUTH_EXPIRED': return tr('Phiên Instagram đã hết hạn, cần đăng nhập lại.');
    case 'NETWORK': return tr('Không kết nối được Instagram. Kiểm tra mạng hoặc proxy rồi thử lại.');
    case 'TIMEOUT': return tr('Hết thời gian chờ Instagram. Hãy thử lại.');
    case 'NOT_LOGGED_IN': return tr('Tài khoản Instagram chưa đăng nhập.');
    case 'NOT_CONNECTED': return tr('Tài khoản Instagram chưa kết nối.');
    default: return '';
  }
}

/** Reason id of a bridge error message "<reason>: <text>" ('' when the message has no reason prefix). */
export function igErrorReason(message: string | undefined): string {
  const m = /^([a-z][a-z0-9_]*):\s/.exec(String(message || ''));
  return m ? m[1] : '';
}

/** Vietnamese text of a bridge error (by reason, then by code, else the fallback). */
export function describeIgError(err: { message?: string; code?: string } | null | undefined, fallback: string): string {
  const reason = igErrorReason(err?.message);
  return igLoginErrorText(reason) || igErrorCodeText(err?.code) || fallback;
}
