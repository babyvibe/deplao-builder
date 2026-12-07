/**
 * Shared state of the message list: the scroll container + the scroll-measuring ref, the conversation's ready flag, paging of older and
 * newer messages, "đang xem tin cũ" (viewing old messages), the opening position at the "Tin nhắn chưa đọc" divider. The behavior hooks
 * (useThreadLifecycle / useScrollFollow / useOlderMessages / useNewerMessages / useJumpToMessage / useReadProgress) read / write this same
 * state; the declarations are kept separate so each hook only holds its own part.
 */
import { useCallback, useRef, useState } from 'react';

export function useMessageListState() {
  const bottomRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  // The content inside the scroll container: a ResizeObserver watches this part to stick to the bottom when photos / videos finish loading
  const messagesContentRef = useRef<HTMLDivElement>(null);
  const pinnedBarWrapperRef = useRef<HTMLDivElement>(null);
  const prevPinnedBarHeightRef = useRef(0);
  const prevLastMsgIdRef = useRef<string>('');
  const savedScrollHeightRef = useRef(0);
  const savedScrollTopRef = useRef(0);
  const shouldRestoreScrollRef = useRef(false);
  const isInitialThreadLoadRef = useRef(true);
  const initialScrollDoneRef = useRef(false);
  const [initialScrollDone, setInitialScrollDone] = useState(false);
  // nearBottomRef: updated in real time from the scroll event (does not cause a re-render)
  // used by ResizeObserver + realtime scroll, avoids a stale closure
  const nearBottomRef = useRef(true);
  // Mirror of the store's hasNewer (the slice does not reach the newest message) for scroll / resize handlers: set by ChatWindow
  // on every render. Such a slice never sticks to its bottom (its bottom is not the newest message).
  const hasNewerRef = useRef(false);
  // Debounced scroll-to-bottom: batches many requests into one scroll
  const scrollRafRef = useRef(0);
  const scrollToBottom = useCallback((reason?: string) => {
    if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      const el = messagesContainerRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
      nearBottomRef.current = !hasNewerRef.current;
    });
  }, []);

  // Only to show the spinner (turned on late when the page loads slowly); blocks duplicate loads using loadingMoreRef
  const [loadingMore, setLoadingMore] = useState(false);
  // "Có thể còn tin cũ hơn" (May have older messages): false once a load has confirmed there are none left
  const [hasMore, setHasMore] = useState(true);
  // Known for SURE that older messages remain (the page just loaded returned 1 extra row) → only then show the "Tải tin nhắn cũ hơn" (Load older messages) button
  const [olderKnown, setOlderKnown] = useState(false);
  const [loadError, setLoadError] = useState(false);
  // Incremented on each older-message load / conversation switch: a late result from an old load is ignored
  const loadSeqRef = useRef(0);
  // Smoothly scrolling to a message (pinned / quote / search): inserting an older page above now would throw off the target
  const suppressLoadOlderUntilRef = useRef(0);
  const [atBottom, setAtBottom] = useState(true);

  // Jumped to an old message (a pin / quote / search): the "Về tin nhắn mới nhất" pill, while the slice is detached (hasNewer)
  const [isViewingHistory, setIsViewingHistory] = useState(false);
  const [loadingLatest, setLoadingLatest] = useState(false);

  // ─── Thread ready gate: only show the UI when both messages + pins have loaded ──
  const [threadReady, setThreadReady] = useState(false);
  const [messagesReady, setMessagesReady] = useState(false);
  // Track initial loading for PageLoading display
  const [initialLoading, setInitialLoading] = useState(true);
  // loadingSpinner: the center spinner when switching threads, only done after the scroll finishes
  const [loadingSpinner, setLoadingSpinner] = useState(false);
  // Track the threadId already scrolled to: avoids a race condition between useLayoutEffect and useEffect
  const lastScrolledThreadRef = useRef<string | null>(null);

  // Load older messages when scrolled near the top (useOlderMessages): latest function + a flag that blocks duplicate loads
  const loadMoreFnRef = useRef<() => void>(() => {});
  const hasMoreRef = useRef(true);
  const loadingMoreRef = useRef(false);

  // ─── A slice that does not reach the newest message (store messageWindows, lib/chat/messages/messageWindow) ──
  // Newer pages when scrolled near the bottom (useNewerMessages): latest function, duplicate-load flag, own load sequence
  const loadNewerFnRef = useRef<() => void>(() => {});
  const loadingNewerRef = useRef(false);
  const [loadingNewer, setLoadingNewer] = useState(false);
  const newerSeqRef = useRef(0);
  const suppressLoadNewerUntilRef = useRef(0);
  // Last message of a newer page just added below: the realtime auto-scroll must not follow it (it is not a new message)
  const appendedNewerLastIdRef = useRef('');
  // Opened at the "Tin nhắn chưa đọc" divider: keep it under the top while photos above / around it load, until the user
  // scrolls, clicks or types (or a few seconds pass)
  const unreadAnchorLockRef = useRef(false);
  const unreadAnchorLockTimerRef = useRef(0);
  // Where the divider was last placed (distance from the top of the list): moved away from it (the user, a jump) → the lock is released.
  // Compared on screen, not by scrollTop: a page of older messages inserted above keeps it in place while scrollTop changes.
  const unreadAnchorOffsetRef = useRef(0);
  /** Distance of the "Tin nhắn chưa đọc" divider from the top of the list, null when it is not drawn. */
  const unreadDividerOffset = useCallback((): number | null => {
    const el = messagesContainerRef.current;
    const divider = el?.querySelector<HTMLElement>('[data-unread-divider]');
    if (!el || !divider) return null;
    return divider.getBoundingClientRect().top - el.getBoundingClientRect().top;
  }, []);
  // Places the divider 8 px under the top of the list (as close as the list can scroll); false when it is not drawn
  const positionUnreadDivider = useCallback((): boolean => {
    const el = messagesContainerRef.current;
    const offset = unreadDividerOffset();
    if (!el || offset === null) return false;
    if (Math.abs(offset - 8) > 1) el.scrollTop += offset - 8;
    unreadAnchorOffsetRef.current = unreadDividerOffset() ?? 8;
    return true;
  }, [unreadDividerOffset]);
  const releaseUnreadAnchorLock = useCallback(() => {
    unreadAnchorLockRef.current = false;
    if (unreadAnchorLockTimerRef.current) window.clearTimeout(unreadAnchorLockTimerRef.current);
    unreadAnchorLockTimerRef.current = 0;
  }, []);

  return {
    bottomRef, messagesContainerRef, messagesContentRef, pinnedBarWrapperRef, prevPinnedBarHeightRef, prevLastMsgIdRef,
    savedScrollHeightRef, savedScrollTopRef, shouldRestoreScrollRef, isInitialThreadLoadRef, initialScrollDoneRef,
    initialScrollDone, setInitialScrollDone, nearBottomRef, scrollRafRef, scrollToBottom,
    loadingMore, setLoadingMore, hasMore, setHasMore, olderKnown, setOlderKnown, loadError, setLoadError,
    loadSeqRef, suppressLoadOlderUntilRef, loadMoreFnRef, hasMoreRef, loadingMoreRef,
    atBottom, setAtBottom, isViewingHistory, setIsViewingHistory, loadingLatest, setLoadingLatest,
    threadReady, setThreadReady, messagesReady, setMessagesReady, initialLoading, setInitialLoading,
    loadingSpinner, setLoadingSpinner, lastScrolledThreadRef,
    hasNewerRef, loadNewerFnRef, loadingNewerRef, loadingNewer, setLoadingNewer, newerSeqRef, suppressLoadNewerUntilRef,
    appendedNewerLastIdRef, unreadAnchorLockRef, unreadAnchorLockTimerRef, unreadAnchorOffsetRef, unreadDividerOffset,
    positionUnreadDivider, releaseUnreadAnchorLock,
  };
}

export type MessageListState = ReturnType<typeof useMessageListState>;
