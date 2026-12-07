/**
 * Conversations whose DB lacks messages below the window opened at the first unread message: Telegram counted more unread messages
 * after its read mark than are stored (a catch-up that stopped short, history never loaded; DatabaseService.getUnreadWindow
 * `missing`). While one is noted, scrolling down asks the channel's server for the page after the newest loaded message before
 * reading the DB (useNewerMessages, ChatWindowChannel.fetchNewerFromServer). Per account + conversation, for the session.
 */
const gaps = new Map<string, number>();

const keyOf = (accountId: string, threadId: string) => `${accountId}\u0000${threadId}`;

/** Notes how many messages the conversation lacks after its read mark (0 clears it). */
export function noteServerGap(accountId: string, threadId: string, missing: number): void {
  const n = Math.max(0, Math.floor(Number(missing) || 0));
  if (n > 0) gaps.set(keyOf(accountId, threadId), n);
  else gaps.delete(keyOf(accountId, threadId));
}

/** Messages the conversation still lacks; 0 = none noted. */
export function serverGapOf(accountId: string, threadId: string): number {
  return gaps.get(keyOf(accountId, threadId)) || 0;
}

/** After one server page: what it added comes off; nothing further on the server, or nothing left missing, closes the gap. */
export function settleServerGap(accountId: string, threadId: string, page: { inserted: number; hasMore: boolean }): void {
  const left = serverGapOf(accountId, threadId) - Math.max(0, Math.floor(Number(page.inserted) || 0));
  noteServerGap(accountId, threadId, page.hasMore ? left : 0);
}

export function clearServerGap(accountId: string, threadId: string): void {
  gaps.delete(keyOf(accountId, threadId));
}

/**
 * The newer page once the server was asked: while the server has more than the DB, the slice stays detached (the next scroll asks
 * again), but only for a page that moved forward: an empty one would ask again and again.
 */
export function keepDetachedForServer<P extends { page: readonly unknown[]; more: boolean }>(page: P, serverHasMore: boolean): P {
  return serverHasMore && !page.more && page.page.length > 0 ? { ...page, more: true } : page;
}
