/**
 * The Facebook account's own picture (accounts.avatar_url and fb_accounts.avatar_url).
 *
 * The picture is kept as a Facebook CDN link, like the Zalo account picture, so it shows on Boss, on employee machines and
 * in the API alike. CDN links expire (`oe=`, a couple of weeks after Facebook hands them out). Nothing used to renew the
 * account's link: a picture that failed in the UI asked for a contact refresh, which needs a connected account, runs once
 * per session and saves into contacts, and the UI then dropped the picture for the rest of the session. Now:
 *   - connecting (FacebookService) renews a link that is missing, expired or expires within 3 days;
 *   - a picture the UI cannot load asks fb:refreshAccountAvatar (force), which needs the cookie only, not a connection.
 * A new link is saved to both tables and sent to the UI (event:accountProfile, relayed to employee machines).
 */
import Logger from '../../utils/Logger';
import DatabaseService from '../database/DatabaseService';
import EventBroadcaster from '../event/EventBroadcaster';
import { isExpiredFacebookUrl } from './FacebookProfileResolver';
import { fetchBasicProfileFromHome, fetchFBHomepage, getFacebookAvatarById } from './FacebookSession';

/** Renew a CDN link this long before it expires, so the link the UI holds does not die before the next connect. */
export const ACCOUNT_AVATAR_RENEW_BEFORE_MS = 3 * 24 * 60 * 60 * 1000;
/** A forced refresh right after a successful one returns the saved link instead of asking Facebook again. */
export const ACCOUNT_AVATAR_FORCE_GAP_MS = 60_000;
/** After a failed background refresh, the next connect waits this long before asking Facebook again. */
export const ACCOUNT_AVATAR_RETRY_MS = 30 * 60_000;

export interface FacebookAccountAvatarSource {
  /** Facebook UID (accounts.zalo_id) */
  facebookId: string;
  /** fb_accounts.id */
  internalId: string;
  cookie: string;
  /** Proxy agent of the account: Facebook must see the account's usual address */
  httpsAgent?: unknown;
}

/** True when the saved picture should be renewed: none, or a Facebook CDN link that expired or expires within 3 days. */
export function accountAvatarNeedsRefresh(url: unknown, nowMs = Date.now()): boolean {
  const value = String(url ?? '').trim();
  return !value || isExpiredFacebookUrl(value, nowMs + ACCOUNT_AVATAR_RENEW_BEFORE_MS);
}

/** Only an https link on Facebook's image hosts is a picture (a redirect to a login page is not). */
export function isFacebookImageUrl(url: unknown): url is string {
  try {
    const parsed = new URL(String(url ?? ''));
    const host = parsed.hostname.toLowerCase();
    return parsed.protocol === 'https:' && (host.endsWith('.fbcdn.net') || host.endsWith('.fbsbx.com'));
  } catch {
    return false;
  }
}

const inFlight = new Map<string, Promise<string | null>>();
const renewedAt = new Map<string, number>();
const failedAt = new Map<string, number>();

/**
 * Renews the account's own picture when needed and returns the saved link (the old one when it is still good); null when
 * Facebook gave no picture (cookie rejected, network) or a background retry is still waiting.
 * `force`: the UI could not load the saved picture, so renew it even when the link looks valid.
 */
export function refreshFacebookAccountAvatar(
  source: FacebookAccountAvatarSource,
  opts: { force?: boolean; now?: number } = {},
): Promise<string | null> {
  const key = source.facebookId;
  const running = inFlight.get(key);
  if (running) return running;
  const task = renew(source, !!opts.force, opts.now ?? Date.now()).finally(() => inFlight.delete(key));
  inFlight.set(key, task);
  return task;
}

/** For tests: forget the timings of every account. */
export function resetFacebookAccountAvatarState(): void {
  inFlight.clear();
  renewedAt.clear();
  failedAt.clear();
}

async function renew(source: FacebookAccountAvatarSource, force: boolean, now: number): Promise<string | null> {
  const { facebookId } = source;
  if (!/^\d+$/.test(facebookId) || !source.cookie) return null;
  const saved = savedAccountAvatar(facebookId);
  if (force) {
    if (saved && now - (renewedAt.get(facebookId) ?? 0) < ACCOUNT_AVATAR_FORCE_GAP_MS) return saved;
  } else {
    if (!accountAvatarNeedsRefresh(saved, now)) return saved;
    if (now - (failedAt.get(facebookId) ?? 0) < ACCOUNT_AVATAR_RETRY_MS) return null;
  }

  const fresh = await freshAvatarUrl(source);
  if (!fresh) {
    // Only background tries back off: a UI request that failed at app start (network not up yet) must not delay the
    // refresh when the account connects
    if (!force) failedAt.set(facebookId, now);
    Logger.warn(`[FacebookAccountAvatar] ${facebookId}: Facebook returned no picture`);
    return null;
  }
  failedAt.delete(facebookId);
  renewedAt.set(facebookId, now);
  if (fresh !== saved) saveAccountAvatar(source, fresh);
  return fresh;
}

async function freshAvatarUrl({ facebookId, cookie, httpsAgent }: FacebookAccountAvatarSource): Promise<string | null> {
  // The /picture route is addressed to the UID and needs no page download
  try {
    const url = await getFacebookAvatarById(cookie, facebookId, httpsAgent);
    if (isFacebookImageUrl(url)) return url;
  } catch (err: any) {
    Logger.warn(`[FacebookAccountAvatar] ${facebookId}: picture route failed: ${err?.message || err}`);
  }
  // Fallback: the picture in the top bar of facebook.com, the one read when the account was added
  try {
    const { avatarUrl } = await fetchBasicProfileFromHome(await fetchFBHomepage(cookie, httpsAgent));
    if (isFacebookImageUrl(avatarUrl)) return avatarUrl;
  } catch (err: any) {
    Logger.warn(`[FacebookAccountAvatar] ${facebookId}: homepage read failed: ${err?.message || err}`);
  }
  return null;
}

function savedAccountAvatar(facebookId: string): string {
  try {
    const row = DatabaseService.getInstance().queryOne<{ avatar_url?: string | null }>(
      'SELECT avatar_url FROM accounts WHERE zalo_id = ?', [facebookId]);
    return String(row?.avatar_url || '');
  } catch {
    return '';
  }
}

function saveAccountAvatar({ facebookId, internalId }: FacebookAccountAvatarSource, url: string): void {
  const db = DatabaseService.getInstance();
  db.run('UPDATE accounts SET avatar_url = ? WHERE zalo_id = ?', [url, facebookId]);
  db.run('UPDATE fb_accounts SET avatar_url = ?, updated_at = ? WHERE id = ?', [url, Date.now(), internalId]);
  EventBroadcaster.broadcastAccountProfile(facebookId, { avatar_url: url });
  Logger.log(`[FacebookAccountAvatar] ${facebookId}: picture renewed`);
}
