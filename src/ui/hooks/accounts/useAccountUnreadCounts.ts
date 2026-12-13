import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore } from '@/store/chat/chatStore';
import { countUnreadConversations } from '@/lib/accounts/accountUnread';

/**
 * zaloId → number of conversations with unread messages (the red number on each account, in the rail and in the full list).
 * The component re-renders only when one of the numbers changes, not on every message preview update.
 */
export function useAccountUnreadCounts(): Record<string, number> {
  const others = useAppStore((s) => s.othersConversations);
  return useChatStore(useShallow((s) => {
    const counts: Record<string, number> = {};
    for (const zaloId of Object.keys(s.contacts)) {
      counts[zaloId] = countUnreadConversations(s.contacts[zaloId], others[zaloId]);
    }
    return counts;
  }));
}
