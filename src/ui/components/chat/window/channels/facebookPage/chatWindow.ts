/**
 * Facebook Page part of the chat window: older messages come from Facebook, one page at a time (the service stores them quietly, no
 * automation). A Page has no groups, everything else is read from the DB. Opening a chat: useFacebookPageThreadSync.
 */
import { fbpIpc } from '@/lib/facebookPage/fbpIpc';
import type { ChatWindowChannel } from '../types';

export const facebookPageChatWindow: ChatWindowChannel = {
  fetchOlderFromServer: async ({ accountId, threadId }) => {
    const page = await fbpIpc.loadMoreHistory({ accountId, threadId });
    if (!('inserted' in page)) throw new Error(page?.error || 'loadMoreHistory failed');
    return { stored: page.inserted, hasMore: page.hasMore };
  },
};
