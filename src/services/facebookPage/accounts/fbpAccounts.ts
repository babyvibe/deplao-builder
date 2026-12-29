/**
 * Page rows of the shared `accounts` table: zalo_id = `fbp_<Page id>`, channel 'facebook_page', no phone and no session of
 * its own (fbp_accounts names the Messenger account that opens it). Adding a Page again keeps its messages and contacts.
 */
import type { FbpManagedPage } from '../../../models/facebookPage';
import { FBP_CHANNEL, fbpAccountId, isFbpAccountId } from '../../../shared/facebookPage/ids';
import type { FbpDb } from '../fbpDeps';
import type { HostDb } from '../session/hostSession';
import { ensureFbpTables, saveFbpBinding } from './fbpTables';

/** The DatabaseService methods the accounts of this channel need. */
export interface FbpAccountsDb extends FbpDb, HostDb {
  getAccounts(): any[];
  saveAccount(account: any): void;
  setAccountProxy(accountId: string, proxyId: number | null): void;
  setListenerActive(accountId: string, active: boolean): void;
}

export interface SavedFbpAccount { accountId: string; name: string; avatarUrl: string; isNew: boolean }

/** The Pages in use (a removed account is not one of them). */
export const listFbpAccounts = (db: FbpAccountsDb): any[] => db.getAccounts().filter((a: any) => a?.channel === FBP_CHANNEL && isFbpAccountId(a.zalo_id));

export function saveFbpAccount(
  db: FbpAccountsDb, page: Pick<FbpManagedPage, 'pageId'> & Partial<FbpManagedPage>, hostAccountId: string, options: { proxyId?: number | null; now: number },
): SavedFbpAccount {
  const accountId = fbpAccountId(page.pageId);
  if (!accountId) throw new Error('Facebook Page: not a Page id');
  ensureFbpTables(db);
  const old = db.queryOne<any>(`SELECT full_name, avatar_url, created_at, is_active FROM accounts WHERE zalo_id = ?`, [accountId]);
  const name = String(page.name || '').trim() || old?.full_name || page.pageId;
  const avatarUrl = String(page.avatarUrl || '').trim() || old?.avatar_url || '';
  db.saveAccount({
    zalo_id: accountId, full_name: name, avatar_url: avatarUrl, phone: '', username: '', imei: '', user_agent: '',
    // The session stays with the Messenger account: nothing of it is copied here.
    cookies: '', is_active: 1, created_at: old?.created_at || new Date(options.now).toISOString(), channel: FBP_CHANNEL,
  });
  if (options.proxyId !== undefined) db.setAccountProxy(accountId, options.proxyId ?? null);
  saveFbpBinding(db, { accountId, pageId: page.pageId, profileId: page.profileId || '', hostAccountId }, options.now);
  return { accountId, name, avatarUrl, isNew: !old || Number(old.is_active) === 0 };
}

/** The Page's name and picture as Facebook has them now. Returns true when they changed for the reader. */
export function saveFbpAccountCard(db: FbpAccountsDb, accountId: string, card: { name: string; picture: string }): boolean {
  const old = db.queryOne<any>(`SELECT full_name, avatar_url FROM accounts WHERE zalo_id = ? AND channel = '${FBP_CHANNEL}'`, [accountId]);
  if (!old) return false;
  const name = card.name || old.full_name;
  const picture = card.picture || old.avatar_url || '';
  if (name === old.full_name && picture === old.avatar_url) return false;
  db.run(`UPDATE accounts SET full_name = ?, avatar_url = ? WHERE zalo_id = ?`, [name, picture, accountId]);
  return true;
}
