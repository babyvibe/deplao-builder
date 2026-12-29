/**
 * Shared avatar retry logic for Zalo, Facebook, Facebook Page, Telegram and Instagram contacts.
 * Handles an avatar that fails to load (403, expired CDN, broken URL, file missing) by
 * calling the refresh API and updating the contact store again.
 *
 * Used in: ConversationList, ChatWindow, AccountCard, GroupInfoPanel...
 */

import ipc from '../ipc';
import { CHANNEL, isFacebook, isFacebookPage, isInstagram, isTelegram, isZalo } from '@/lib/channels/channelHelper';
import { igIpc } from '@/lib/instagram/igIpc';
import { fbpIpc } from '@/lib/facebookPage/fbpIpc';
import { useAccountStore } from '@/store/accounts/accountStore';

// ─── Module-level debounce: avoids duplicate refresh calls ─────────────────────
const _pending = new Map<string, Promise<string | null>>();

// TTL cache: if the refresh just finished and it still fails → no more retries for 60 minutes
const _recentlyFailed = new Map<string, number>();
const FAIL_COOLDOWN_MS = 60 * 60 * 1000;

/**
 * Handles an avatar that fails to load (img onError).
 * Detects the channel itself (Zalo/Facebook) and calls the matching refresh API.
 *
 * @returns the new avatar URL if the refresh succeeds, null if it fails.
 */
export async function handleAvatarError(opts: {
  ownerId: string;        // zaloId of the logged-in account
  contactId: string;      // userId / contact_id of the person whose avatar failed
  channel?: string;       // 'zalo' | 'facebook' | ...
  signal?: AbortSignal;   // optional abort
}): Promise<string | null> {
  const { ownerId, contactId, channel = CHANNEL.ZALO } = opts;
  if (!ownerId || !contactId) return null;

  const cacheKey = `${ownerId}_${contactId}`;

  // Cooldown: failed recently → skip
  const lastFail = _recentlyFailed.get(cacheKey);
  if (lastFail && Date.now() - lastFail < FAIL_COOLDOWN_MS) return null;

  // A request is already pending for the same contact → reuse the promise
  const existing = _pending.get(cacheKey);
  if (existing) return existing;

  const promise = _doRefresh(ownerId, contactId, channel).then(({ url, retryLater }) => {
    // The account was only not connected yet (app start): the next error tries again instead of waiting an hour
    if (!url && !retryLater) _recentlyFailed.set(cacheKey, Date.now());
    return url;
  }).finally(() => {
    _pending.delete(cacheKey);
  });
  _pending.set(cacheKey, promise);
  return promise;
}

async function _doRefresh(ownerId: string, contactId: string, channel: string): Promise<{ url: string | null; retryLater?: boolean }> {
  try {
    let newUrl: string | undefined;

    if (isFacebook(channel)) {
      if (contactId === ownerId) {
        // The account's own picture: main renews the account link (accounts + fb_accounts) with the cookie alone
        const res = await ipc.fb?.refreshAccountAvatar?.({ accountId: ownerId, force: true });
        if (res?.success && res.avatarUrl) newUrl = res.avatarUrl;
      } else {
        // Facebook contact: use refreshContactAvatar (GraphQL re-fetch)
        const res = await ipc.fb?.refreshContactAvatar({ accountId: ownerId, userId: contactId });
        if (res?.success && res.avatarUrl) {
          newUrl = res.avatarUrl;
        } else if (res?.reason === 'not_connected') {
          return { url: null, retryLater: true };
        }
      }
    } else if (isTelegram(channel)) {
      // Telegram: re-fetch the avatar when its file was deleted (404)
      if (contactId === ownerId) {
        // Self avatar
        try {
          const res = await (ipc as any).telegramUser?.fetchSelfAvatar?.(ownerId);
          if (res?.success && res.avatarUrl) {
            newUrl = res.avatarUrl;
          }
        } catch {}
      } else {
        // Other contacts (users, groups, channels)
        try {
          const res = await (ipc as any).telegramUser?.refreshContactAvatar?.({ accountId: ownerId, chatId: contactId });
          if (res?.success && res.avatarUrl) {
            newUrl = res.avatarUrl;
          }
        } catch {}
      }
      // Telegram has never waited out the cooldown: the next error asks again
      if (!newUrl) return { url: null, retryLater: true };
    } else if (isInstagram(channel)) {
      // Instagram: picture links expire; the profile brings a fresh one (main saves it). The account itself: its own id.
      const res: any = await igIpc.getProfile({ accountId: ownerId, userId: contactId });
      if (res?.success && res.person?.avatar) newUrl = String(res.person.avatar);
      else if (res?.code === 'NOT_CONNECTED' || res?.code === 'NOT_LOGGED_IN') return { url: null, retryLater: true };
    } else if (isFacebookPage(channel)) {
      // A customer of the Page: their card on Facebook brings a fresh link (main saves it). The Page's own picture is renewed when it connects.
      if (contactId === ownerId) return { url: null };
      const res: any = await fbpIpc.getProfile({ accountId: ownerId, userId: contactId });
      if (res?.success && res.person?.avatar) newUrl = String(res.person.avatar);
      else if (res?.code === 'NOT_CONNECTED' || res?.code === 'NOT_LOGGED_IN') return { url: null, retryLater: true };
    } else if (!isZalo(channel)) {
      // WhatsApp: pictures are files saved by the main process (no link to renew); never fall back to the Zalo calls
      return { url: null };
    } else {
      // Zalo: if it is my own account → checkAndRefreshAvatar
      // If it is another contact → getUserInfo to get the new avatar
      if (contactId === ownerId) {
        const res = await ipc.login?.checkAndRefreshAvatar(ownerId);
        if (res?.success && res.refreshed && res.avatar_url) {
          newUrl = res.avatar_url;
        } else if (res?.reason === 'not_connected') {
          return { url: null, retryLater: true };
        }
      } else {
        const auth = _buildAuth(ownerId);
        if (auth) {
          const res = await ipc.zalo?.getUserInfo({ auth, userId: contactId });
          const profile = res?.response?.changed_profiles?.[contactId];
          if (profile?.avatar) {
            newUrl = profile.avatar;
          }
        }
      }
    }

    return { url: newUrl || null };
  } catch {
    return { url: null };
  }
}

/**
 * Builds a minimal auth object for IPC calls.
 * Uses buildZaloAuth if it exists, otherwise a fallback.
 */
function _buildAuth(ownerId: string) {
  try {
    const acc = useAccountStore.getState().accounts.find((a: any) => a.zalo_id === ownerId);
    if (!acc) return null;
    return { cookies: acc.cookies || '', imei: acc.imei || '', userAgent: acc.user_agent || '', accountId: ownerId };
  } catch {
    return null;
  }
}

/**
 * Clears the cooldown for 1 contact on every account (used when the user refreshes on purpose).
 */
export function clearAvatarCooldown(contactId: string) {
  for (const key of Array.from(_recentlyFailed.keys())) {
    if (key.endsWith(`_${contactId}`)) _recentlyFailed.delete(key);
  }
}
