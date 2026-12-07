/**
 * Newer messages for a slice that does not reach the newest message (opened at the first unread message, a jump, or older pages
 * that pushed the newest rows out): the next page loads from the DB when scrolled near the bottom, like useOlderMessages upwards.
 * Past MESSAGE_WINDOW_MAX rows the oldest go, with the rows on screen kept where they are. The last page attaches the slice to the
 * newest message again, then one more read picks up messages that arrived meanwhile (a detached slice does not take them in).
 * A conversation noted as lacking messages the server has (lib/chat/messages/serverGaps: Telegram unread messages a catch-up did
 * not bring) asks the channel's server for each page first (ChatWindowChannel.fetchNewerFromServer).
 */
import { useCallback, useEffect } from 'react';
import { flushSync } from 'react-dom';
import { LOAD_NEWER_PREFETCH_PX, MESSAGE_LOAD_NEWER_LIMIT } from '@/lib/chat/constants';
import { isTempRow } from '@/lib/chat/messages/messageWindow';
import { clearServerGap, keepDetachedForServer, serverGapOf, settleServerGap } from '@/lib/chat/messages/serverGaps';
import { compareMessagesChronologically, getMessageCacheKey, useChatStore } from '@/store/chat/chatStore';
import DataAccessor from '@/lib/data/DataAccessor';
import { chatWindowChannel } from '../channels';
import type { NewerFromServerResult } from '../channels/types';
import type { MessageListState } from './useMessageListState';
import type { OlderMessages } from './useOlderMessages';

/** Messages read once more right after the slice reaches the newest message (those that arrived during the last page). */
const CATCH_UP_LIMIT = 200;
/** A server page slower than this (FLOOD_WAIT, bad connection) is not waited for: the DB page shows, the server's lands later. */
const SERVER_PAGE_TIMEOUT_MS = 8_000;

export function useNewerMessages(list: MessageListState, deps: {
  activeAccountId: string | null;
  activeThreadId: string | null;
  activeTopicId: string | null;
  hasNewer: boolean;
  getActiveAccount: () => any;
  mapReplyQuotes: OlderMessages['mapReplyQuotes'];
  fixupMissingQuotes: OlderMessages['fixupMissingQuotes'];
}) {
  const {
    messagesContainerRef, messagesContentRef, initialScrollDoneRef, initialScrollDone, hasNewerRef, loadNewerFnRef,
    loadingNewerRef, setLoadingNewer, newerSeqRef, suppressLoadNewerUntilRef, appendedNewerLastIdRef,
    hasMoreRef, setHasMore, setOlderKnown, setIsViewingHistory,
  } = list;
  const { activeAccountId, activeThreadId, activeTopicId, hasNewer, getActiveAccount, mapReplyQuotes, fixupMissingQuotes } = deps;

  useEffect(() => { loadNewerFnRef.current = handleLoadNewer; });
  const maybeLoadNewer = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el || !initialScrollDoneRef.current || !hasNewerRef.current || loadingNewerRef.current) return;
    if (Date.now() < suppressLoadNewerUntilRef.current) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= LOAD_NEWER_PREFETCH_PX) loadNewerFnRef.current();
  }, []);
  // Right after opening / a jump the bottom may already be inside the prefetch zone (a short slice)
  useEffect(() => {
    if (!initialScrollDone || !hasNewer) return;
    const raf = requestAnimationFrame(maybeLoadNewer);
    return () => cancelAnimationFrame(raf);
  }, [initialScrollDone, hasNewer, activeThreadId, maybeLoadNewer]);
  // Scrolled down to the newest message after a jump: "Về tin nhắn mới nhất" is done
  useEffect(() => {
    if (!hasNewer) setIsViewingHistory(false);
  }, [hasNewer]);

  /** The first row (partly) on screen and its distance from the top of the list: kept in place when rows above it go. */
  const captureViewAnchor = (): { id: string; offset: number } | null => {
    const el = messagesContainerRef.current;
    const content = messagesContentRef.current;
    if (!el || !content) return null;
    const top = el.getBoundingClientRect().top;
    const rows = content.querySelectorAll<HTMLElement>(':scope > [data-msg-ids]');
    let lo = 0;
    let hi = rows.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid].getBoundingClientRect().bottom > top) {
        found = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    const row = found >= 0 ? rows[found] : null;
    if (!row?.id) return null;
    return { id: row.id, offset: row.getBoundingClientRect().top - top };
  };
  const restoreViewAnchor = (anchor: { id: string; offset: number } | null) => {
    const el = messagesContainerRef.current;
    if (!el || !anchor) return;
    const row = document.getElementById(anchor.id);
    if (!row) return;
    // The browser's own scroll anchoring may already have kept it: only the remaining difference is corrected
    const delta = row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset;
    if (Math.abs(delta) > 1) el.scrollTop += delta;
  };

  /** Messages after the slice's newest one (DB / employee REST), oldest first; `more` = more remain after this page. */
  const fetchNewerPage = async (accountId: string, threadId: string, loaded: any[], limit: number) => {
    let newest: any = null;
    for (const m of loaded) {
      if (!newest || compareMessagesChronologically(m, newest) > 0) newest = m;
    }
    if (!newest) return null;
    const after = Number(newest.timestamp) || 0;
    // The DB returns `timestamp >= after`: the rows of that second already shown come back, ask for that many more + 1 (the extra
    // row tells whether more remain)
    const loadedIds = new Set(loaded.map(m => String(m.msg_id)));
    const sameTs = loaded.filter(m => (Number(m.timestamp) || 0) === after).length;
    const res = await DataAccessor.getMessagesAfter({ zaloId: accountId, threadId, after, limit: limit + sameTs + 1 });
    if (!res.success) throw new Error(res.error || 'read failed');
    const fresh = res.messages.filter(m => !loadedIds.has(String(m.msg_id)));
    return { page: fresh.slice(0, limit), more: fresh.length > limit, newest };
  };

  /**
   * fetchNewerPage for a conversation noted as lacking messages the server has (serverGaps): the channel's server page after the
   * newest loaded message is saved first, then the DB is read again. While the server has more, the slice stays detached even past
   * the newest stored row.
   */
  const fetchNewerPageFilled = async (accountId: string, threadId: string, topicId: string | null, loaded: any[], limit: number) => {
    const first = await fetchNewerPage(accountId, threadId, loaded, limit);
    const fetchNewerFromServer = chatWindowChannel(getActiveAccount()?.channel).fetchNewerFromServer;
    if (!first || topicId || !fetchNewerFromServer || serverGapOf(accountId, threadId) <= 0) return first;
    let fromServer: NewerFromServerResult | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), SERVER_PAGE_TIMEOUT_MS); });
      fromServer = await Promise.race([
        fetchNewerFromServer({ accountId, threadId, newest: first.newest, dbPage: first.page, limit }),
        late,
      ]);
    } catch {
      return first; // temporary failure: the next page asks again
    } finally {
      clearTimeout(timer);
    }
    if (!fromServer) return first;
    settleServerGap(accountId, threadId, fromServer);
    const page = fromServer.inserted > 0 ? await fetchNewerPage(accountId, threadId, loaded, limit) : first;
    return page ? keepDetachedForServer(page, fromServer.hasMore) : page;
  };

  /** Adds a page below, keeping the rows on screen in place; the oldest rows past the cap go and older pages load again. */
  const appendPage = (accountId: string, threadId: string, topicId: string | null, rows: any[], more: boolean) => {
    const { mapped, missing } = mapReplyQuotes(rows);
    const anchor = captureViewAnchor();
    appendedNewerLastIdRef.current = mapped.length ? String(mapped[mapped.length - 1].msg_id) : '';
    let removed = 0;
    flushSync(() => {
      removed = useChatStore.getState().appendNewerMessages(accountId, threadId, mapped, { hasNewer: more, topicRootMessageId: topicId });
    });
    restoreViewAnchor(anchor);
    if (removed > 0) {
      hasMoreRef.current = true;
      setHasMore(true);
      setOlderKnown(true);
    }
    if (missing.length > 0) void fixupMissingQuotes(accountId, threadId, topicId, missing);
  };

  const handleLoadNewer = async () => {
    if (!activeAccountId || !activeThreadId || loadingNewerRef.current || !hasNewerRef.current) return;
    const accountId = activeAccountId;
    const threadId = activeThreadId;
    const topicId = activeTopicId;
    const key = getMessageCacheKey(accountId, threadId, topicId);
    const loaded = (useChatStore.getState().messages[key] || []).filter(m => !isTempRow(m));
    if (loaded.length === 0) return;

    const seq = ++newerSeqRef.current;
    loadingNewerRef.current = true;
    // The spinner only when the page is slow (a DB page takes a few ms: a state change per page would redraw the list)
    const spinnerTimer = setTimeout(() => {
      if (newerSeqRef.current === seq) setLoadingNewer(true);
    }, 250);
    try {
      const result = await fetchNewerPageFilled(accountId, threadId, topicId, loaded, MESSAGE_LOAD_NEWER_LIMIT);
      if (newerSeqRef.current !== seq || !result) return;
      appendPage(accountId, threadId, topicId, result.page, result.more);
      if (!result.more) {
        // At the newest message: nothing is missing below any more
        clearServerGap(accountId, threadId);
        // Attached again: messages that arrived while this page was read were not taken in (the slice was detached)
        const now = (useChatStore.getState().messages[key] || []).filter(m => !isTempRow(m));
        const catchUp = await fetchNewerPage(accountId, threadId, now, CATCH_UP_LIMIT);
        if (newerSeqRef.current !== seq || !catchUp) return;
        if (catchUp.page.length > 0 || catchUp.more) appendPage(accountId, threadId, topicId, catchUp.page, catchUp.more);
      }
      // The page did not push the bottom out of the prefetch zone (short page) → keep loading
      requestAnimationFrame(maybeLoadNewer);
    } catch {
      // Read error (employee: lost connection to BOSS): try again on a later scroll
      if (newerSeqRef.current === seq) suppressLoadNewerUntilRef.current = Date.now() + 5_000;
    } finally {
      clearTimeout(spinnerTimer);
      if (newerSeqRef.current === seq) {
        loadingNewerRef.current = false;
        setLoadingNewer(false);
      }
    }
  };

  return { maybeLoadNewer, handleLoadNewer };
}

export type NewerMessages = ReturnType<typeof useNewerMessages>;
