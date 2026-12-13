/** Error text of an ig:* answer ({ success: false, error }), '' when it succeeded. */
import { tr } from '../../../../shared/i18n';

export function igFailure(res: any): string {
  if (res && res.success === false) return String(res.error || tr('Thao tác thất bại'));
  return '';
}
