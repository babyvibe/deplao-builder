/**
 * Where the web session of a Messenger account is kept: encrypted in the settings table under the account's internal id.
 * Read when it is needed, never logged.
 */
import { secureGet } from '../secure/SecureSettingsService';

export const fbCookieKey = (internalId: string): string => `fb_cookie_${internalId}`;

/** The stored session of an fb_accounts row; '' when it was signed out (or was stored on another machine). */
export function storedFacebookCookie(account: { id: string; cookie_encrypted?: string | null } | null | undefined): string {
  return account?.id ? secureGet(fbCookieKey(account.id)) || account.cookie_encrypted || '' : '';
}
