/**
 * Instagram part of the chat window: older messages come from Instagram (the service stores them as a quiet import, no automation),
 * group members are read from the DB (the ingest keeps them). Everything else is read from the DB.
 */
import type { ChatWindowChannel } from '../types';
import { igIpc } from '@/lib/instagram/igIpc';
import { igFailure } from '../../../instagram/igFailure';

export const instagramChatWindow: ChatWindowChannel = {
  fetchOlderFromServer: async ({ accountId, threadId }) => {
    const res: any = await igIpc.loadMoreHistory({ accountId, threadId, limit: 50 });
    const error = igFailure(res);
    if (error) throw new Error(error);
    const stored = Number(res?.inserted) || 0;
    return { stored, hasMore: res?.hasMore !== false && (stored > 0 || res?.hasMore === true) };
  },
};
