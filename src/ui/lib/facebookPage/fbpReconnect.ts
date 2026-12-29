/**
 * "Kết nối lại" of a Facebook Page. The person waits for the answer, so the caller shows it; the status events of that try say
 * nothing on their own (hooks/facebookPage/useFacebookPageEvents).
 */
import { fbpIpc } from './fbpIpc';

const asking = new Set<string>();

export const isFbpReconnectAsked = (accountId: string): boolean => asking.has(accountId);

export async function reconnectFbpPage(accountId: string): ReturnType<typeof fbpIpc.connect> {
  asking.add(accountId);
  try {
    return await fbpIpc.connect({ accountId });
  } finally {
    // The last status event may come a moment after the answer
    setTimeout(() => asking.delete(accountId), 1_000);
  }
}
