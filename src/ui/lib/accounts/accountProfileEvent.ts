/**
 * event:accountProfile: main read a change to the account's own profile (the Zalo Business flag, a renewed Facebook account
 * picture). Boss and employee machines (relay) apply it to accountStore.
 */
import type { AccountInfo } from '@/store/accounts/accountStore';

export type AccountProfileChanges = Partial<Pick<AccountInfo, 'is_business' | 'avatar_url' | 'full_name' | 'username'>>;

/** The fields of the event that differ from the account in the store; null when nothing changes. */
export function accountProfileChanges(
  account: Pick<AccountInfo, 'is_business' | 'avatar_url' | 'full_name' | 'username'>,
  data: unknown,
): AccountProfileChanges | null {
  const event = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const changes: AccountProfileChanges = {};
  if ((event.is_business === 0 || event.is_business === 1) && (account.is_business || 0) !== event.is_business) {
    changes.is_business = event.is_business;
  }
  if (typeof event.avatar_url === 'string' && event.avatar_url.trim() && event.avatar_url !== account.avatar_url) {
    changes.avatar_url = event.avatar_url;
  }
  if (typeof event.full_name === 'string' && event.full_name.trim() && event.full_name !== account.full_name) {
    changes.full_name = event.full_name;
  }
  if (typeof event.username === 'string' && event.username.trim() && event.username !== account.username) {
    changes.username = event.username;
  }
  return Object.keys(changes).length ? changes : null;
}
