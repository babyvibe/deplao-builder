/**
 * Progressive read in the open conversation, like Telegram: a conversation opened at its first unread message is read as far as
 * the user scrolls, and a new message counts as read on arrival only while the newest message is on screen.
 *
 *  - The chat window (useReadProgress) writes where the reader is (`setReadView`); the realtime handlers (useZaloEvents,
 *    useChatEvents) ask `isLatestOnScreen` before reading a new message of the open conversation.
 *  - Pure rules, tested in __tests__/chat/conversations/readProgress.test.ts: the newest message on screen, the last row shown,
 *    the unread count used to open a conversation, whether the read mark moved on.
 */
import { compareMessageOrder, type OrderedMessage } from '../../../../shared/chat/messageOrder';
import { scalePx } from '@/lib/app/uiScale';

/** The newest message counts as on screen within this distance of the bottom of the list. */
export const LATEST_ON_SCREEN_PX = 80;
/** Scrolling through unread messages: the read mark is written after this pause (and at once when leaving the conversation). */
export const READ_PROGRESS_FLUSH_MS = 700;

let view: { key: string; latestOnScreen: boolean } | null = null;
const viewKey = (accountId: string, threadId: string) => `${accountId}|${threadId}`;

/** Chat window: whether the newest message of the open conversation is on screen. */
export function setReadView(accountId: string, threadId: string, latestOnScreen: boolean): void {
  if (!accountId || !threadId) return;
  view = { key: viewKey(accountId, threadId), latestOnScreen };
}

/**
 * A new message of this conversation can be read on arrival: its newest message is on screen. A conversation the chat window
 * has not reported keeps the old rule (yes).
 */
export function isLatestOnScreen(accountId: string, threadId: string): boolean {
  if (!view || view.key !== viewKey(accountId, threadId)) return true;
  return view.latestOnScreen;
}

export interface ReadCheckRequest {
  /** The open conversation was opened on purpose again (clicked in the list): a full read reports to the platform at once. */
  opened?: boolean;
}

let checkListener: ((request: ReadCheckRequest) => void) | null = null;

/** Chat window: the check run by `requestReadCheck` (null when the window goes away). */
export function setReadCheckListener(fn: ((request: ReadCheckRequest) => void) | null): void {
  checkListener = fn;
}

/**
 * Something other than scrolling may let the user read now (the window got the focus back, the account-switch mark was cleared
 * by a click in the chat area, the open conversation clicked again): the chat window checks what is on screen and reads as far
 * as it shows.
 */
export function requestReadCheck(request: ReadCheckRequest = {}): void {
  checkListener?.(request);
}

/** The newest message is on screen: the slice reaches it (not detached) and the list is scrolled to (near) its bottom. */
export function latestOnScreen(
  p: { detached: boolean; scrollHeight: number; scrollTop: number; clientHeight: number },
  px = scalePx(LATEST_ON_SCREEN_PX),
): boolean {
  return !p.detached && p.scrollHeight - p.scrollTop - p.clientHeight < px;
}

/**
 * Index of the last row whose bottom edge is inside the viewport (rows in display order, so their bottoms only grow): a binary
 * search, one layout read per probe. -1 when none is (the first row still goes past the bottom).
 */
export function lastRowShown(count: number, bottomOf: (index: number) => number, viewportBottom: number, tolerance = 2): number {
  let lo = 0;
  let hi = count - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bottomOf(mid) <= viewportBottom + tolerance) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

export interface OpeningContact {
  unread_count?: number | null;
  marked_unread?: number | null;
  is_forum?: number | null;
}

/**
 * Unread count used to open the conversation at its first unread message. 0 = open at the newest messages: nothing unread, only
 * the "chưa đọc" mark (its count of 1 is not a real message), or a Telegram forum (its topics panel opens).
 */
export function openingUnreadCount(contact: OpeningContact | null | undefined): number {
  const unread = Math.max(0, Math.floor(Number(contact?.unread_count) || 0));
  if (!unread) return 0;
  if (Number(contact?.marked_unread) === 1 && unread <= 1) return 0;
  if (Number(contact?.is_forum) === 1) return 0;
  return unread;
}

/** The read mark moved on: a message further down than the last mark written. */
export function isFurtherMark(mark: OrderedMessage | null | undefined, last: OrderedMessage | null | undefined): boolean {
  if (!mark) return false;
  if (!last) return true;
  return compareMessageOrder(mark, last) > 0;
}
