/**
 * Opening a conversation at its first unread message (like Telegram): the window of messages around that message and how it
 * is cut. Pure, shared by the main process (DatabaseService.getUnreadWindow, the employee REST route) and the tests.
 *
 * The first unread message is the `unread`-th newest row of the conversation: the unread count only grows with received rows,
 * and reading in Deplao, replying or reading on another device brings it back down. The DB finds that row on the
 * idx_messages_thread_cursor index alone; the rows around it come from two small pages (from the anchor on, before it).
 */
import { compareMessageOrder, type OrderedMessage } from './messageOrder';

/** Read messages shown above the "Tin nhắn chưa đọc" divider. */
export const UNREAD_WINDOW_BEFORE = 10;
/** Messages from the divider on (one screen and a half): the rest loads while scrolling down. */
export const UNREAD_WINDOW_AFTER = 30;
/** Rows sharing the anchor's timestamp taken into account (bulk imports can give hundreds the same second). */
export const UNREAD_WINDOW_SAME_TS_MAX = 500;

export interface UnreadWindowRow extends OrderedMessage {
  msg_id: string;
  is_sent?: number | null;
}

export interface UnreadWindow<M = any> {
  /** Old → new. */
  messages: M[];
  /** First unread message: the divider is drawn above it. null = none left to mark (my own message came after them). */
  anchorMsgId: string | null;
  /** Older messages remain above the window. */
  hasOlder: boolean;
  /** The window does not reach the newest message: the rest loads while scrolling down. */
  hasNewer: boolean;
}

/**
 * Telegram: what the DB lacks after Telegram's read mark (contacts.read_inbox_max_id, shared/telegram/telegramHistoryGaps). Set only
 * when the mark bounded the window (the count asked for reaches above it).
 */
export interface UnreadWindowGap {
  /** Telegram's read mark used */
  readMaxId?: number;
  /** Unread messages Telegram counts that the DB lacks (worth loading: significantMissing) */
  missing?: number;
  /** The first unread messages themselves are missing: load the page around the read mark before showing the window */
  fillReadMark?: boolean;
}

/**
 * Cuts the window from the two pages read around the anchor.
 *  - `olderDesc`: rows with timestamp ≤ the anchor's, newest first (also rows of the same second that come after the anchor);
 *  - `newerAsc`: rows with timestamp ≥ the anchor's, oldest first (also rows of the same second that come before it).
 * A message of mine inside the unread part means everything before it was read (sending reads the conversation on every
 * platform): the divider moves to the first message after my last one, and goes away when nothing follows it.
 */
export function buildUnreadWindow<M extends UnreadWindowRow>(
  anchor: OrderedMessage,
  olderDesc: readonly M[],
  newerAsc: readonly M[],
  before = UNREAD_WINDOW_BEFORE,
  after = UNREAD_WINDOW_AFTER,
): UnreadWindow<M> {
  const seen = new Set<string>();
  const fresh = (row: M) => {
    const id = String(row.msg_id);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  };
  const fromAnchor = [...newerAsc]
    .sort(compareMessageOrder)
    .filter((row) => compareMessageOrder(row, anchor) >= 0 && fresh(row));
  const hasNewer = fromAnchor.length > after;
  const shown = fromAnchor.slice(0, Math.max(0, after));

  const olderAll = olderDesc.filter((row) => compareMessageOrder(row, anchor) < 0 && fresh(row));
  const hasOlder = olderAll.length > before;
  const older = olderAll.slice(0, Math.max(0, before)).reverse();

  let anchorIndex = shown.length > 0 ? 0 : -1;
  for (let i = shown.length - 1; i >= 0; i--) {
    if (Number(shown[i].is_sent) !== 1) continue;
    // My message is the last one loaded: whatever follows is beyond the page, keep the divider where the count put it
    if (i + 1 < shown.length) anchorIndex = i + 1;
    else if (!hasNewer) anchorIndex = -1;
    break;
  }
  return {
    messages: [...older, ...shown],
    anchorMsgId: anchorIndex >= 0 ? String(shown[anchorIndex].msg_id) : null,
    hasOlder,
    hasNewer,
  };
}
