/**
 * The first page of a conversation being opened (the list, Tab, a notification, a reminder: all through
 * ConversationList.handleSelect). With unread messages, like Telegram: the window around the first unread one, the
 * "Tin nhắn chưa đọc" divider above it and the slice detached while newer messages remain below (useNewerMessages loads them as
 * the user scrolls down, useReadProgress reads as far as they get). Otherwise the newest page, as before.
 */
import { MESSAGE_LOAD_LIMIT } from '@/lib/chat/constants';
import DataAccessor from '@/lib/data/DataAccessor';
import { getMessageCacheKey, useChatStore } from '@/store/chat/chatStore';
import { UNREAD_WINDOW_AFTER, UNREAD_WINDOW_BEFORE } from '../../../../shared/chat/unreadWindow';
import { isTempRow, type MessageWindowState } from './messageWindow';
import { newestMessages } from './messagePage';
import { clearServerGap, noteServerGap } from './serverGaps';

/** Window state of the newest page: reaches the newest message, no divider. */
export const NEWEST_WINDOW: MessageWindowState = { hasNewer: false, unreadAnchorId: null };

export interface OpenThreadPage {
  /** Newest → oldest, as DataAccessor.getMessages returns them (the open path reverses them) */
  rows: any[];
  /** Stored with the rows (setMessages opts.window) */
  window: MessageWindowState;
  /** The window at the first unread message (false = the newest page) */
  atUnread: boolean;
}

/**
 * Sends the first read right away: main handles IPC in order (SQLite is synchronous), so the write commands that follow must not
 * cut ahead of it. `unread` = openingUnreadCount of the conversation, 0 = the newest page. A window that fails or comes back
 * empty falls back to the newest page. Telegram messages the DB still lacks after the read mark are noted (serverGaps): scrolling
 * down asks Telegram for them.
 */
export function startOpenThreadRead(zaloId: string, threadId: string, unread: number, limit = MESSAGE_LOAD_LIMIT): Promise<OpenThreadPage> {
  const newestPage = (): Promise<OpenThreadPage> =>
    Promise.resolve(DataAccessor.getMessages({ zaloId, threadId, limit, offset: 0 })).then((res: any) => ({
      rows: res?.messages || res?.items || [],
      window: NEWEST_WINDOW,
      atUnread: false,
    }));
  clearServerGap(zaloId, threadId);
  if (!(unread > 0)) return newestPage();
  return DataAccessor.getUnreadWindow({ zaloId, threadId, unread, before: UNREAD_WINDOW_BEFORE, after: UNREAD_WINDOW_AFTER })
    .then((res) => {
      if (!res.success || res.messages.length === 0) return newestPage();
      if (res.hasNewer) noteServerGap(zaloId, threadId, res.missing);
      return {
        rows: [...res.messages].reverse(),
        window: { hasNewer: res.hasNewer, unreadAnchorId: res.anchorMsgId },
        atUnread: true,
      };
    })
    .catch(() => newestPage());
}

/**
 * Messages already in memory for the conversation about to open. Opening at the first unread message, or a slice still detached
 * from an earlier jump / scroll: dropped until the page arrives (messages being sent stay), so the list is placed once, at the
 * divider or at the newest message. Otherwise cut back to the newest page (the first draw does not build hundreds of rows) and
 * the divider of the last visit goes.
 */
export function prepareCachedForOpen(zaloId: string, threadId: string, unread: number, limit = MESSAGE_LOAD_LIMIT): void {
  const state = useChatStore.getState();
  const key = getMessageCacheKey(zaloId, threadId);
  const cached = state.messages[key];
  if (!cached) return;
  const window = state.messageWindows[key];
  if (unread > 0 || window?.hasNewer) {
    const sending = cached.filter(isTempRow);
    if (sending.length !== cached.length || window) state.setMessages(zaloId, threadId, sending, null, { window: NEWEST_WINDOW });
    return;
  }
  const newest = newestMessages(cached, limit);
  if (newest !== cached || window) {
    state.setMessages(zaloId, threadId, newest === cached ? cached : [...newest], null, { window: NEWEST_WINDOW });
  }
}
