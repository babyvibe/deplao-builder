/**
 * The slice of a conversation's history kept in memory for the chat window (chatStore.messages + chatStore.messageWindows).
 *
 * Opened at the first unread message, scrolled far up, or jumped to an old message, the slice does not reach the newest
 * message ("detached", `hasNewer`): scrolling down loads the next pages (useNewerMessages) and new messages are not added to it
 * (they would leave a gap; the ↓ button counts them instead). Both ends are capped at MESSAGE_WINDOW_MAX rows, so scrolling
 * through thousands of messages never grows the list without end. Pure functions (tests: __tests__/chat/messages/messageWindow).
 */
import { compareMessageOrder, type OrderedMessage } from '../../../../shared/chat/messageOrder';

/** Rows kept for one conversation: loading past it drops the far end. */
export const MESSAGE_WINDOW_MAX = 300;

export interface MessageWindowState {
  /** The slice does not reach the newest message. */
  hasNewer: boolean;
  /** First unread message when the conversation was opened: the "Tin nhắn chưa đọc" divider is drawn above it. */
  unreadAnchorId: string | null;
}

interface WindowRow {
  msg_id?: unknown;
  timestamp?: unknown;
}

/** A message being sent from this machine (optimistic copy). */
export function isTempRow(row: WindowRow | null | undefined): boolean {
  return String(row?.msg_id ?? '').startsWith('temp_');
}

const ordered = (row: WindowRow): OrderedMessage => ({
  timestamp: Number(row.timestamp) || 0,
  msg_id: row.msg_id == null ? null : String(row.msg_id),
});

function newestRealRow<T extends WindowRow>(rows: readonly T[]): T | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!isTempRow(rows[i])) return rows[i];
  }
  return null;
}

/** No state to keep: an attached window without a divider is the default (no entry in the store). */
export function normalizeWindow(state: MessageWindowState | null | undefined): MessageWindowState | undefined {
  if (!state) return undefined;
  return state.hasNewer || state.unreadAnchorId ? state : undefined;
}

/**
 * Window state after the whole list is replaced (setMessages):
 *  - an explicit state wins (opening, jumping, returning to the newest messages); without an anchor of its own it keeps the
 *    current divider when that message is still in the list;
 *  - the same slice patched again (same newest message: quotes filled in, repairs) keeps the state;
 *  - any other list is the newest page: attached, the divider kept only when its message is in it.
 */
export function windowAfterReplace(
  prev: MessageWindowState | undefined,
  prevRows: readonly WindowRow[],
  nextRows: readonly WindowRow[],
  explicit?: Partial<MessageWindowState> | null,
): MessageWindowState | undefined {
  const keepAnchor = (anchor: string | null | undefined): string | null =>
    anchor && nextRows.some((row) => String(row.msg_id) === anchor) ? anchor : null;
  if (explicit) {
    return normalizeWindow({
      hasNewer: !!explicit.hasNewer,
      unreadAnchorId: explicit.unreadAnchorId !== undefined ? explicit.unreadAnchorId : keepAnchor(prev?.unreadAnchorId),
    });
  }
  if (!prev) return undefined;
  const prevNewest = newestRealRow(prevRows);
  const nextNewest = newestRealRow(nextRows);
  if (prevNewest && nextNewest && String(prevNewest.msg_id) === String(nextNewest.msg_id)) return prev;
  return normalizeWindow({ hasNewer: false, unreadAnchorId: keepAnchor(prev.unreadAnchorId) });
}

/**
 * Whether addMessage puts a NEW message into a detached window: only when it does not land after the slice's newest message
 * (that would skip everything in between), or when it is one being sent from here / the echo replacing one (the chat window
 * then returns to the newest messages).
 */
export function acceptsIntoDetachedWindow(rows: readonly WindowRow[], message: WindowRow, replacesTemp: boolean): boolean {
  if (isTempRow(message) || replacesTemp) return true;
  const newest = newestRealRow(rows);
  if (!newest) return true;
  return compareMessageOrder(ordered(message), ordered(newest)) <= 0;
}

/** Newer rows (any order) added below: duplicates dropped, display order kept. Returns the same array when nothing is new. */
export function appendNewerRows<T extends WindowRow>(rows: readonly T[], page: readonly T[], compare: (a: T, b: T) => number): T[] {
  const ids = new Set(rows.map((row) => String(row.msg_id)));
  const fresh = page.filter((row) => !ids.has(String(row.msg_id)));
  if (fresh.length === 0) return rows as T[];
  return [...rows, ...fresh].sort(compare);
}

/**
 * Cuts the slice to `max` rows: 'oldest' drops rows at the top (after a newer page), 'newest' at the bottom (after an older page;
 * the slice then no longer reaches the newest message). A message being sent is never cut: with one in the part to cut, nothing is.
 */
export function trimWindow<T extends WindowRow>(rows: readonly T[], side: 'oldest' | 'newest', max = MESSAGE_WINDOW_MAX): { rows: T[]; removed: number } {
  const extra = rows.length - Math.max(1, max);
  if (extra <= 0) return { rows: rows as T[], removed: 0 };
  const cut = side === 'oldest' ? rows.slice(0, extra) : rows.slice(rows.length - extra);
  if (cut.some(isTempRow)) return { rows: rows as T[], removed: 0 };
  return { rows: side === 'oldest' ? rows.slice(extra) : rows.slice(0, rows.length - extra), removed: extra };
}

/**
 * Row that draws the divider for the anchor message: a photo album / sticker run is drawn by its first message, a hidden row
 * (duplicate poll) passes it to the next row that is drawn. null when the anchor is not in the list.
 */
export function displayedAnchorId(
  anchorId: string | null | undefined,
  msgs: readonly WindowRow[],
  isHidden: (id: string) => boolean,
  groups: ReadonlyArray<Record<string, readonly WindowRow[]> | undefined>,
): string | null {
  if (!anchorId) return null;
  const index = msgs.findIndex((row) => String(row.msg_id) === anchorId);
  if (index < 0) return null;
  if (!isHidden(anchorId)) return anchorId;
  for (const group of groups) {
    if (!group) continue;
    for (const [firstId, members] of Object.entries(group)) {
      if (members.some((member) => String(member.msg_id) === anchorId)) return firstId;
    }
  }
  for (let i = index + 1; i < msgs.length; i++) {
    const id = String(msgs[i].msg_id);
    if (!isHidden(id)) return id;
  }
  return null;
}
