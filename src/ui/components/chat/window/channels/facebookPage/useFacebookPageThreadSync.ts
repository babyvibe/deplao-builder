/**
 * Facebook Page: the first sync only brings the list of chats, so a chat gets its newest messages when it is opened (or earlier, from
 * the slow background fill). Asked again when the Page connects while the chat is open. The service asks Facebook nothing when the
 * messages are here already, so this runs on every opening. Other channels: nothing to do.
 */
import { useEffect } from 'react';
import { fbpIpc } from '@/lib/facebookPage/fbpIpc';
import { reloadNewestPage } from '@/lib/chat/realtime/messagesSyncedReload';
import { useAccountStore } from '@/store/accounts/accountStore';
import { getMessageCacheKey, useChatStore } from '@/store/chat/chatStore';
import { isFbpAccountId } from '../../../../../../shared/facebookPage/ids';
import type { ThreadSyncDeps } from '../types';

export function useFacebookPageThreadSync({ activeAccountId, activeThreadId, threadReady }: ThreadSyncDeps): void {
  const isPage = isFbpAccountId(activeAccountId);
  const online = useAccountStore((s) => isPage && !!s.accounts.find((a) => a.zalo_id === activeAccountId)?.isOnline);

  useEffect(() => {
    if (!isPage || !threadReady || !activeAccountId || !activeThreadId) return undefined;
    let left = false;
    const chat = useChatStore.getState();
    // Nothing to show yet: the "Đang tải..." layer stays until the messages are here, not "Chưa có tin nhắn nào"
    const empty = online && !chat.messages[getMessageCacheKey(activeAccountId, activeThreadId)]?.length;
    if (empty) chat.setMessagesLoading(true);
    void (async () => {
      try {
        const page = await fbpIpc.openThread({ accountId: activeAccountId, threadId: activeThreadId });
        if (!left && 'inserted' in page && page.inserted > 0) await reloadNewestPage(activeAccountId, activeThreadId);
      } catch {
        // Not connected right now: what this machine has is shown, and `online` asks again
      }
      if (empty && !left) useChatStore.getState().setMessagesLoading(false);
    })();
    return () => { left = true; };
  }, [isPage, threadReady, online, activeAccountId, activeThreadId]);
}
