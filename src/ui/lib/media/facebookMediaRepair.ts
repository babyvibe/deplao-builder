/**
 * Files of a Facebook message that are not on this machine (history pages are saved without them) or whose Messenger link died: the
 * main process downloads them (fb:repairMessageMedia; a dead link is fetched again from Messenger) and the result goes into the chat
 * store: the saved copy (local_paths), or the "expired" flag when Messenger no longer serves the file. Calls for the same message
 * share one request.
 */
import ipc from '@/lib/ipc';
import { useChatStore } from '@/store/chat/chatStore';

export interface FacebookMediaRepairResult {
  success: boolean;
  localPaths?: Record<string, string>;
  /** The links were fetched again from Messenger. */
  refreshed?: boolean;
  /** Messenger no longer serves the file. */
  expired?: boolean;
  error?: string;
}

const inFlight = new Map<string, Promise<FacebookMediaRepairResult | null>>();

/** Download (or refresh) the files of one Facebook message; null when there is no Facebook IPC (other build). */
export function repairFacebookMessageMedia(
  accountId: string,
  threadId: string,
  messageId: string,
): Promise<FacebookMediaRepairResult | null> {
  const key = `${accountId}:${threadId}:${messageId}`;
  const running = inFlight.get(key);
  if (running) return running;
  const request: Promise<FacebookMediaRepairResult | null> = Promise.resolve()
    .then(() => ipc.fb?.repairMessageMedia({ accountId, messageId }) ?? null)
    .then((result) => {
      const store = useChatStore.getState();
      if (result?.success && result.localPaths) {
        store.updateMessageLocalPath(accountId, threadId, messageId, result.localPaths);
        store.setMessageMediaExpired(accountId, threadId, messageId, false);
      } else if (result?.expired) {
        store.setMessageMediaExpired(accountId, threadId, messageId, true);
      }
      return result ?? null;
    })
    .catch((error: any): FacebookMediaRepairResult => ({ success: false, error: error?.message || String(error) }))
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, request);
  return request;
}

/** Tests only. */
export function __resetFacebookMediaRepair(): void {
  inFlight.clear();
}
