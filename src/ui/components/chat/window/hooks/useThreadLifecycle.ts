/**
 * Conversation lifecycle in the chat window: switching conversation → reset every state (before painting), the "sẵn sàng" (ready) gate (messages +
 * pins loaded), a fallback when loading is slow, the first position once the height is stable (the "Tin nhắn chưa đọc" divider under the top when the
 * conversation opened at its first unread message, otherwise the bottom), turn off the "Đang tải..." (Loading...) layer.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useChatStore } from '@/store/chat/chatStore';
import { isMovedThread } from '@/lib/chat/conversations/movedThreadIds';
import type { MessageListState } from './useMessageListState';

/** The opening position at the unread divider is kept at most this long while the content below grows (photos loading). */
const UNREAD_ANCHOR_LOCK_MS = 4_000;

export function useThreadLifecycle(list: MessageListState, deps: {
  activeAccountId: string | null;
  activeThreadId: string | null;
  threadKey: string;
  msgs: any[];
  messagesLoading: boolean;
  pinsReady: boolean;
  /** Row that draws the "Tin nhắn chưa đọc" divider (opened at the first unread message), null = open at the bottom */
  unreadAnchorId: string | null;
  /** Switching conversation: the parts outside the list need resetting (multi-select, the reaction bar) */
  onThreadSwitch: () => void;
}) {
  const {
    messagesContainerRef, prevPinnedBarHeightRef, prevLastMsgIdRef, shouldRestoreScrollRef, isInitialThreadLoadRef,
    initialScrollDoneRef, setInitialScrollDone, nearBottomRef, scrollToBottom, setLoadingMore, setHasMore,
    setOlderKnown, setLoadError, loadSeqRef, loadingMoreRef, setAtBottom, setIsViewingHistory, threadReady,
    setThreadReady, messagesReady, setMessagesReady, initialLoading, setInitialLoading, loadingSpinner,
    setLoadingSpinner, lastScrolledThreadRef, hasNewerRef, loadingNewerRef, setLoadingNewer, newerSeqRef,
    appendedNewerLastIdRef, unreadAnchorLockRef, unreadAnchorLockTimerRef, positionUnreadDivider, releaseUnreadAnchorLock,
  } = list;
  const { activeAccountId, activeThreadId, threadKey, msgs, messagesLoading, pinsReady, unreadAnchorId, onThreadSwitch } = deps;

  // Reset when switching threads. USES useLayoutEffect (runs before paint) to avoid
  // "double flash": with useEffect, the first render would still keep threadReady=true
  // → the messages container shows up with the empty state (spinner) before the reset.
  // useLayoutEffect makes sure the state is reset before the browser paints the first frame.
  // Set while the open conversation just got a new id (WhatsApp merge): the list on screen stays as it is
  const shownRef = useRef<{ accountId: string | null; threadId: string | null }>({ accountId: null, threadId: null });
  const movedToRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const before = shownRef.current;
    shownRef.current = { accountId: activeAccountId, threadId: activeThreadId };
    movedToRef.current = null;
    // Still loading → the reset below (that load was for the old id)
    if (before.accountId === activeAccountId && initialScrollDoneRef.current
      && isMovedThread(activeAccountId, before.threadId, activeThreadId)) {
      movedToRef.current = activeThreadId;
      // No new first scroll; a page still loading for the old id is dropped
      lastScrolledThreadRef.current = deps.threadKey;
      loadSeqRef.current++;
      loadingMoreRef.current = false;
      setLoadingMore(false);
      newerSeqRef.current++;
      loadingNewerRef.current = false;
      setLoadingNewer(false);
      return;
    }
    setHasMore(true);
    setOlderKnown(false);
    setLoadError(false);
    // An older-message load of the previous conversation (if still running) must not block or overwrite this conversation
    loadSeqRef.current++;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    initialScrollDoneRef.current = false;
    setInitialScrollDone(false);
    setAtBottom(true);
    setIsViewingHistory(false);
    prevLastMsgIdRef.current = '';      // reset so the scroll always triggers when the messages load
    shouldRestoreScrollRef.current = false;
    isInitialThreadLoadRef.current = true;
    // Reset the thread ready gate: hide the UI until the data has loaded
    setThreadReady(false);
    setMessagesReady(false);
    setInitialLoading(true);
    initialScrollDoneRef.current = false;
    setInitialScrollDone(false);
    lastScrolledThreadRef.current = null;
    prevPinnedBarHeightRef.current = 0;
    nearBottomRef.current = true; // a newly opened conversation starts at the bottom (the old value may belong to the previous conversation)
    // Newer pages / the divider position of the previous conversation
    newerSeqRef.current++;
    loadingNewerRef.current = false;
    setLoadingNewer(false);
    appendedNewerLastIdRef.current = '';
    releaseUnreadAnchorLock();
    // Outside the list (multi-select mode, the reaction bar of the previous conversation)
    onThreadSwitch();
    setLoadingSpinner(true);
  }, [activeAccountId, activeThreadId]);

  // ─── Thread ready gate: set to true when messages already have data in the store ────────
  useEffect(() => {
    if (!activeThreadId) {
      setMessagesReady(false);
      return;
    }
    // Require msgs.length > 0 OR loading finished (empty conversation)
    if (msgs.length > 0) {
      setMessagesReady(true);
    } else if (!messagesLoading) {
      // Empty conversation or loading finished with no messages
      setMessagesReady(true);
    }
  }, [activeThreadId, threadKey, msgs.length, messagesLoading]);

  useEffect(() => {
    if (!activeThreadId) return;
    // Pins of the new id are still being read: the list stays visible
    if (movedToRef.current === activeThreadId && !pinsReady) return;
    setThreadReady(pinsReady && messagesReady);
    // setInitialLoading(false); // wait for the messages to load
  }, [pinsReady, messagesReady, activeThreadId]);

  // ─── Safety fallback: if loading takes more than 3s and it is still not ready → force display ───
  useEffect(() => {
    if (!activeThreadId) return;
    const fallback = setTimeout(() => {
      const { messagesLoading: loading, readingMovedThread } = useChatStore.getState();
      if (!loading && !readingMovedThread) {
        setMessagesReady(true);
        setThreadReady(true);
        setInitialLoading(false);
      }
    }, 5000);
    return () => clearTimeout(fallback);
  }, [activeThreadId]);

  // ─── Clear initial loading when the messages really have data ────────────────
  useEffect(() => {
    if (threadReady && messagesReady && initialLoading) {
      setInitialLoading(false);
    }
  }, [threadReady, messagesReady, initialLoading]);

  // ─── Single scroll-to-bottom effect for initial thread load ────────────────
  // Consolidates: useLayoutEffect cached + useEffect settling + double-RAF
  // into one reliable mechanism using stable-height detection.
  useEffect(() => {
    if (!threadReady || !messagesReady || !activeThreadId || !threadKey) return;
    if (!msgs.length) return;
    if (lastScrolledThreadRef.current === threadKey) return;

    // Wait for at least 1 real message to avoid premature lock from realtime
    const realCount = msgs.filter(m => !String(m.msg_id).startsWith('temp_')).length;
    if (realCount < 1 && messagesLoading) return;

    let cancelled = false;

    // Opened at the first unread message: the divider 8 px under the top (a short conversation simply ends at the bottom), kept
    // there while photos load (unreadAnchorLockRef, useScrollFollow) until the user scrolls / clicks / types or a few seconds pass.
    // Otherwise (or the divider row is not drawn) the bottom, as before.
    const placeInitial = (reason: string) => {
      const el = messagesContainerRef.current;
      if (el && unreadAnchorId && positionUnreadDivider()) {
        const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        nearBottomRef.current = !hasNewerRef.current && fromBottom < 150;
        releaseUnreadAnchorLock();
        unreadAnchorLockRef.current = true;
        unreadAnchorLockTimerRef.current = window.setTimeout(releaseUnreadAnchorLock, UNREAD_ANCHOR_LOCK_MS);
        lockScroll(fromBottom < 60);
        return;
      }
      scrollToBottom(reason);
      lockScroll(true);
    };

    // Stable-height detection: wait until scrollHeight stops changing
    // (meaning all messages have been rendered by React)
    const waitForStable = () => {
      const el = messagesContainerRef.current;
      if (!el || cancelled) return;
      const h1 = el.scrollHeight;
      requestAnimationFrame(() => {
        if (cancelled) return;
        const h2 = messagesContainerRef.current?.scrollHeight || 0;
        if (h2 !== h1) {
          // Height still changing → wait another frame
          requestAnimationFrame(() => {
            if (cancelled) return;
            placeInitial('initial-stable');
          });
        } else {
          // Height stable → scroll now
          placeInitial('initial');
        }
      });
    };

    const lockScroll = (atBottom: boolean) => {
      if (cancelled) return;
      initialScrollDoneRef.current = true;
      setInitialScrollDone(true);
      lastScrolledThreadRef.current = threadKey;
      setAtBottom(atBottom);
      // Hide spinner after scroll has been painted
      requestAnimationFrame(() => {
        if (!cancelled) setLoadingSpinner(false);
      });
    };

    // Small delay to let React render the initial batch
    const timer = setTimeout(waitForStable, 16);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [threadReady, messagesReady, activeThreadId, threadKey, msgs.length, messagesLoading, unreadAnchorId, scrollToBottom]);

  // ─── Loading spinner fallback cho empty/cached thread ──
  // Khi initialScrollDoneRef da duoc set (cached) hoac msgs.length === 0 (empty),
  // initial scroll effect khong fire → khong goi setLoadingSpinner(false).
  // Fallback: khi threadReady && loadingSpinner, kiem tra neu khong can scroll → tat spinner.
  useEffect(() => {
    if (!loadingSpinner || !threadReady) return;
    const isCached = lastScrolledThreadRef.current === threadKey;
    // Read from the store: the channel's own hook may have started loading in this very commit (Facebook Page: the first messages of a
    // chat come from the server), then the layer stays until they are here
    if (msgs.length === 0 && useChatStore.getState().messagesLoading) return;
    if (msgs.length === 0 || isCached) {
      setLoadingSpinner(false);
    }
  }, [loadingSpinner, threadReady, msgs.length, threadKey, messagesLoading]);
}
