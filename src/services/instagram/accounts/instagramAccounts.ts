/**
 * Instagram rows of the shared `accounts` table: zalo_id = `ig_<igid>`, channel 'instagram', empty phone (Instagram gives
 * none), username = Instagram handle, avatar = the fresh CDN link from the bridge (a link, not a file, like the
 * Messenger account picture). Re-login upserts by the same id and keeps every message / contact.
 */
import type { IgLoginAccount } from '../../../models/instagram';
import { igAccountId } from '../../../shared/instagram/ids';

export const IG_CHANNEL = 'instagram';

/** The DatabaseService methods this channel uses (a fake in tests). */
export interface InstagramAccountsDb {
  getAccounts(): any[];
  saveAccount(account: any): void;
  setAccountProxy(zaloId: string, proxyId: number | null): void;
  setListenerActive(zaloId: string, active: boolean): void;
  getAccountProxy(zaloId: string): any | null;
  getProxyById(id: number): any | null;
}

export interface SavedInstagramAccount {
  accountId: string;
  name: string;
  username: string;
  avatarUrl: string;
  isNew: boolean;
}

export function listInstagramAccounts(db: InstagramAccountsDb): any[] {
  return db.getAccounts().filter((a: any) => a?.channel === IG_CHANNEL);
}

export function findInstagramAccount(db: InstagramAccountsDb, accountId: string): any | null {
  return listInstagramAccounts(db).find((a: any) => a.zalo_id === accountId) ?? null;
}

/** Insert or update the account after a login. Keeps the old name / picture when the bridge did not send one. */
export function saveInstagramAccount(
  db: InstagramAccountsDb,
  account: IgLoginAccount,
  opts: { proxyId?: number | null; now?: number } = {},
): SavedInstagramAccount {
  const accountId = igAccountId(account.igid);
  if (!accountId) throw new Error('Instagram login returned no account id');
  const existing = db.getAccounts().find((a: any) => a?.zalo_id === accountId) ?? null;
  const username = String(account.username || existing?.username || '').trim();
  const name = String(account.fullName || '').trim() || existing?.full_name || username || accountId;
  const avatarUrl = String(account.avatarUrl || '').trim() || existing?.avatar_url || '';
  db.saveAccount({
    zalo_id: accountId,
    full_name: name,
    avatar_url: avatarUrl,
    phone: '',
    username,
    imei: '',
    user_agent: '',
    // The session lives in the encrypted bridge state, never in accounts.cookies.
    cookies: '',
    is_active: 1,
    created_at: existing?.created_at || new Date(opts.now ?? Date.now()).toISOString(),
    channel: IG_CHANNEL,
  });
  if (opts.proxyId !== undefined) db.setAccountProxy(accountId, opts.proxyId ?? null);
  return { accountId, name, username, avatarUrl, isNew: !existing };
}
