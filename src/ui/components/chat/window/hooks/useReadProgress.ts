/**
 * Progressive read of the open conversation, like Telegram (rules: lib/chat/read/readProgress):
 *  - the newest message on screen (the slice reaches it, the list at its bottom) → everything is read, as opening used to do: DB + list, the
 *    @ flag, the platform (liveReadSync: right away for a conversation just opened, otherwise when the user acts). A conversation that fits
 *    one screen is therefore read as soon as it opens, Zalo / Facebook "Đã xem" included;
 *  - otherwise only as far as the user scrolled: the unread count becomes the number of rows after the last message shown (DB markReadUpTo,
 *    the list follows), Telegram is told how far (ReadHistory max_id); Zalo / Facebook wait for the newest message.
 * Checked once the opening position is set, while scrolling (5 times a second at most) and when the slice changes. A conversation the account
 * switch only brought back (restoredThread) is not read, forum topics keep the old rules. Leaving the conversation writes the last mark at once.
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { isMovedThread } from '@/lib/chat/conversations/movedThreadIds';
import ipc from '@/lib/ipc';
import DataAccessor from '@/lib/data/DataAccessor';
import { useChatStore, type ContactItem } from '@/store/chat/chatStore';
import { getFilteredUnreadCount } from '@/lib/notifications/badgeUtils';
import { isChatPaneVisible, liveReadSync } from '@/lib/chat/read/liveReadSync';
import { isRestoredThread } from '@/lib/chat/read/restoredThread';
import {
  READ_PROGRESS_FLUSH_MS, isFurtherMark, lastRowShown, latestOnScreen, setReadCheckListener, setReadView,
} from '@/lib/chat/read/readProgress';
import type { MessageListState } from './useMessageListState';

/** Scroll checks are spaced by this much (each one reads the layout of a few rows). */
const CHECK_INTERVAL_MS = 200;

interface ReadMark {
  timestamp: number;
  msg_id: string;
  thread_id?: string;
}

interface Progress {
  accountId: string;
  threadId: string;
  /** 1 = group (read when the conversation opened: the store holds the next conversation's type once it is left) */
  threadType: 0 | 1;
  /** Opened on purpose and not read to the newest message yet: the first full read reports to the platform at once. */
  opened: boolean;
  /** Last mark written (DB / Telegram) and the one waiting to be written. */
  written: ReadMark | null;
  pending: ReadMark | null;
  timer: number;
}

const hasUnreadState = (contact: ContactItem | undefined) =>
  !!contact && ((contact.unread_count || 0) > 0 || Number(contact.marked_unread) === 1 || Number(contact.has_mention) === 1);

export function useReadProgress(list: MessageListState, deps: {
  activeAccountId: string | null;
  activeThreadId: string | null;
  activeTopicId: string | null;
  msgs: any[];
  msgIndexById: Map<unknown, number>;
  hasNewer: boolean;
  messagesLoading: boolean;
}) {
  const { messagesContainerRef, messagesContentRef, initialScrollDoneRef, initialScrollDone, hasNewerRef, threadReady } = list;
  const { activeAccountId, activeThreadId, activeTopicId, msgs, msgIndexById, hasNewer, messagesLoading } = deps;
  const progressRef = useRef<Progress | null>(null);
  /** Progress of the conversation set up last (kept after its cleanup, to recognise the same one under a new id). */
  const lastProgressRef = useRef<Progress | null>(null);
  // A conversation with no message on this machine (only a "chưa đọc" mark, a count from the platform) is read once it shows
  const shownEmpty = threadReady && msgs.length === 0 && !messagesLoading;
  const viewRef = useRef({ msgs, msgIndexById, topicId: activeTopicId, shownEmpty });
  viewRef.current = { msgs, msgIndexById, topicId: activeTopicId, shownEmpty };

  const contactOf = (accountId: string, threadId: string) =>
    (useChatStore.getState().contacts[accountId] || []).find(c => c.contact_id === threadId);

  /** Writes the waiting mark: DB unread count (the list follows the DB's answer), Telegram ReadHistory max_id. */
  const flush = useCallback((progress: Progress, now: boolean) => {
    if (progress.timer) window.clearTimeout(progress.timer);
    progress.timer = 0;
    const mark = progress.pending;
    progress.pending = null;
    if (!mark) return;
    progress.written = mark;
    const { accountId, threadId } = progress;
    if (!((contactOf(accountId, threadId)?.unread_count || 0) > 0)) return;
    DataAccessor.markReadUpTo({ zaloId: accountId, contactId: threadId, timestamp: mark.timestamp, msgId: mark.msg_id })
      .then((res) => {
        if (!res?.success || typeof res.unread !== 'number') return;
        const contact = contactOf(accountId, threadId);
        if (!contact || (contact.unread_count || 0) <= res.unread) return;
        useChatStore.getState().updateContact(accountId, { contact_id: threadId, unread_count: res.unread });
        ipc.app?.setBadge(getFilteredUnreadCount());
      })
      .catch(() => {});
    // An upgraded supergroup also shows the old group's messages: their ids belong to the old group
    if (!mark.thread_id || String(mark.thread_id) === threadId) {
      liveReadSync.noteReadUpTo({ accountId, threadId, threadType: progress.threadType }, mark.msg_id, { now });
    }
  }, []);

  /** Everything read: what opening a conversation used to do. */
  const readAll = (progress: Progress) => {
    const { accountId, threadId } = progress;
    const opened = progress.opened;
    progress.opened = false;
    progress.pending = null;
    if (progress.timer) window.clearTimeout(progress.timer);
    progress.timer = 0;
    const store = useChatStore.getState();
    store.clearUnread(accountId, threadId);
    DataAccessor.markAsRead({ zaloId: accountId, contactId: threadId }).catch(() => {});
    const contact = contactOf(accountId, threadId);
    if (!contact || contact.has_mention !== 0) {
      DataAccessor.setContactFlags?.({ zaloId: accountId, contactId: threadId, flags: { has_mention: 0 } }).catch(() => {});
      if (contact) store.updateContact(accountId, { contact_id: threadId, has_mention: 0 } as any);
    }
    const ref = { accountId, threadId, threadType: progress.threadType };
    if (opened) void liveReadSync.syncOpenedThread(ref);
    else liveReadSync.noteThreadShown(ref);
    ipc.app?.setBadge(getFilteredUnreadCount());
  };

  /** Newest message whose row is fully above the bottom of the list (an album / sticker run: its last message). */
  const lastShownMessage = (el: HTMLElement): ReadMark | null => {
    const content = messagesContentRef.current;
    if (!content) return null;
    const rows = content.querySelectorAll<HTMLElement>(':scope > [data-msg-ids]');
    const bottom = el.getBoundingClientRect().bottom;
    const index = lastRowShown(rows.length, (i) => rows[i].getBoundingClientRect().bottom, bottom);
    if (index < 0) return null;
    const { msgs: rowsNow, msgIndexById: indexById } = viewRef.current;
    let best = -1;
    for (const id of (rows[index].dataset.msgIds || '').split(' ')) {
      const i = indexById.get(id);
      if (i !== undefined && i > best) best = i;
    }
    const msg = best >= 0 ? rowsNow[best] : null;
    if (!msg || String(msg.msg_id).startsWith('temp_')) return null;
    return { timestamp: Number(msg.timestamp) || 0, msg_id: String(msg.msg_id), thread_id: msg.thread_id ? String(msg.thread_id) : undefined };
  };

  const check = useCallback(() => {
    const progress = progressRef.current;
    const el = messagesContainerRef.current;
    if (!progress || !el || !(initialScrollDoneRef.current || viewRef.current.shownEmpty)) return;
    const { accountId, threadId } = progress;
    // Forum topic: the old rules (a new message is read on arrival, opening reads)
    if (viewRef.current.topicId) {
      setReadView(accountId, threadId, true);
      return;
    }
    const latest = latestOnScreen({
      detached: hasNewerRef.current, scrollHeight: el.scrollHeight, scrollTop: el.scrollTop, clientHeight: el.clientHeight,
    });
    setReadView(accountId, threadId, latest);
    if (isRestoredThread(accountId, threadId) || !isChatPaneVisible() || document.visibilityState === 'hidden') return;
    const focused = document.hasFocus();
    const contact = contactOf(accountId, threadId);
    if (latest) {
      if (progress.opened || (focused && hasUnreadState(contact))) readAll(progress);
      return;
    }
    if (!focused || !((contact?.unread_count || 0) > 0)) return;
    const mark = lastShownMessage(el);
    if (!mark || !isFurtherMark(mark, progress.pending || progress.written)) return;
    progress.pending = mark;
    if (!progress.timer) progress.timer = window.setTimeout(() => flush(progress, false), READ_PROGRESS_FLUSH_MS);
  }, [flush]);

  // Conversation switch: a fresh progress (until the list is placed, a new message here is not read on arrival); leaving writes the
  // last mark at once
  useLayoutEffect(() => {
    if (!activeAccountId || !activeThreadId) {
      progressRef.current = null;
      return;
    }
    // The same conversation under a new id (WhatsApp merge) is not opened again: it must not read by itself
    const last = lastProgressRef.current;
    const moved = last?.accountId === activeAccountId && isMovedThread(activeAccountId, last.threadId, activeThreadId) ? last : null;
    const progress: Progress = {
      accountId: activeAccountId,
      threadId: activeThreadId,
      threadType: useChatStore.getState().activeThreadType === 1 ? 1 : 0,
      opened: moved ? moved.opened : !isRestoredThread(activeAccountId, activeThreadId),
      written: null,
      pending: null,
      timer: 0,
    };
    progressRef.current = progress;
    lastProgressRef.current = progress;
    setReadView(activeAccountId, activeThreadId, !!activeTopicId);
    return () => {
      if (progressRef.current === progress) progressRef.current = null;
      flush(progress, true);
    };
  }, [activeAccountId, activeThreadId, activeTopicId, flush]);

  // Scrolling: spaced checks (the last one always runs after the scroll stops)
  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    let timer = 0;
    const onScroll = () => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        check();
      }, CHECK_INTERVAL_MS);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (timer) window.clearTimeout(timer);
    };
  }, [activeThreadId, check]);

  // The opening position is set (or the conversation shows empty), a page / new message changed the slice, the slice reached the
  // newest message
  useEffect(() => {
    if (!initialScrollDone && !shownEmpty) return;
    const raf = requestAnimationFrame(check);
    return () => cancelAnimationFrame(raf);
  }, [initialScrollDone, shownEmpty, msgs, hasNewer, check]);

  // The window loses focus: write the waiting mark now (the user may not come back to this conversation)
  useEffect(() => {
    const onBlur = () => {
      const progress = progressRef.current;
      if (progress?.pending) flush(progress, true);
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [flush]);

  // Focus back / the account-switch mark cleared (useZaloEvents), the open conversation clicked again: read what is on screen now
  useEffect(() => {
    setReadCheckListener((request) => {
      const progress = progressRef.current;
      if (request.opened && progress) progress.opened = true;
      check();
    });
    return () => setReadCheckListener(null);
  }, [check]);
}
