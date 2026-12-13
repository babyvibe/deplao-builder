/**
 * Shared by the "Tải tin nhắn cũ" watcher (top bar, always mounted), button and dialog: which accounts can download
 * history, the conversation open on screen, and the reload after a run.
 */
import ipc from '@/lib/ipc';
import { reloadAccountContacts } from '@/lib/chat/conversations/accountContacts';
import { reloadNewestPage } from '@/lib/chat/realtime/messagesSyncedReload';
import { getFilteredUnreadCount } from '@/lib/notifications/badgeUtils';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useChatStore } from '@/store/chat/chatStore';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { isZalo } from '@/lib/channels/channelHelper';
import { historySyncChannelOf, type HistorySyncChannel } from '../../../../shared/chat/historySync';

/** Messages saved into the open conversation during a run show within this long (history pages do not come as live messages). */
export const HISTORY_LIVE_RELOAD_MS = 1_500;

/** Channel of the account when it has the range download (Zalo has the phone sync, Telegram bots no history). */
export function historyChannelOfAccount(account?: Pick<AccountInfo, 'channel'> | null): HistorySyncChannel | null {
  return account ? historySyncChannelOf(account.channel) : null;
}

/** Account the top bar button can load old messages for: Zalo (phone sync) or a range-download channel. */
export function isSyncableAccount(account?: Pick<AccountInfo, 'channel'> | null): boolean {
  return !!account && (isZalo(account.channel) || !!historyChannelOfAccount(account));
}

/** The conversation open on screen for this account, if any. */
export function openThreadOf(accountId: string): string | null {
  const chat = useChatStore.getState();
  if (!chat.activeThreadId || chat.activeTopicId) return null;
  return useAccountStore.getState().activeAccountId === accountId ? chat.activeThreadId : null;
}

/**
 * After a run: reload the conversation list (unread counts may have changed: taskbar badge too) and the newest page of the
 * open conversation of that account, merged into what is shown (reloadNewestPage leaves a slice opened at the first unread
 * one alone).
 */
export async function reloadAfterHistorySync(accountId: string): Promise<void> {
  try {
    await reloadAccountContacts(accountId);
    ipc.app?.setBadge(getFilteredUnreadCount());
  } catch { /* keep the current list */ }
  const threadId = openThreadOf(accountId);
  if (threadId) await reloadNewestPage(accountId, threadId).catch(() => {});
}
