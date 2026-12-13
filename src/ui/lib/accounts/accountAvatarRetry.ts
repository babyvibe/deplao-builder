/**
 * The account's own picture failed to load (expired Facebook link, missing file): ask for a fresh one and put it in the
 * store. Facebook renews the account link with the cookie alone (fb:refreshAccountAvatar), Zalo and Telegram use their own
 * refresh (handleAvatarError).
 *
 * One request per failed link, shared by every place that shows the account (rail, account panel, cards, pickers…), and a
 * link that fails again is not asked twice. On failure the store keeps the link instead of clearing it for the rest of the
 * session: the picture comes back with the next renewed link (event:accountProfile when the account connects, "Cập nhật
 * thông tin").
 */
import { CHANNEL } from '@/lib/channels/channelHelper';
import { handleAvatarError } from '@/lib/contacts/avatarRetry';
import { useAccountStore, type AccountInfo } from '@/store/accounts/accountStore';

/** zaloId → the failed link already asked about */
const asked = new Map<string, string>();

export function retryAccountAvatar(account: Pick<AccountInfo, 'zalo_id' | 'avatar_url' | 'channel'>): void {
  const zaloId = account.zalo_id;
  const failed = account.avatar_url || '';
  if (!zaloId || !failed || asked.get(zaloId) === failed) return;
  asked.set(zaloId, failed);
  void handleAvatarError({ ownerId: zaloId, contactId: zaloId, channel: account.channel || CHANNEL.ZALO })
    .then((fresh) => {
      if (!fresh || fresh === failed) return;
      const store = useAccountStore.getState();
      // Another refresh (event:accountProfile, the account card) already replaced the failed link
      if (store.accounts.find((a) => a.zalo_id === zaloId)?.avatar_url !== failed) return;
      store.updateAccount(zaloId, { avatar_url: fresh });
    })
    .catch(() => {});
}

/** For tests. */
export function resetAccountAvatarRetries(): void {
  asked.clear();
}
