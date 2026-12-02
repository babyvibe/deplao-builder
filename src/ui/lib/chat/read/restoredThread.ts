/**
 * The conversation shown again when switching account (ConversationList brings back the last one viewed in that account)
 * was not opened by the user: they clicked an account, not the conversation. Until they open it (any explicit way:
 * setActiveThread, a click in the list) or use the chat area (click, key, wheel in it), it is on screen but not read: new
 * messages in it stay unread and are notified, and window focus does not read it (useZaloEvents). Before, the next message
 * in it (or window focus) marked the whole conversation read, here and on the platform, although nobody had looked at it.
 */

let restored: string | null = null;

const keyOf = (accountId: string, threadId: string) => `${accountId}|${threadId}`;

/** The account switch brought this conversation back on screen without the user opening it. */
export function markThreadRestored(accountId: string, threadId: string): void {
  restored = accountId && threadId ? keyOf(accountId, threadId) : null;
}

/** The user opened a conversation or used the chat area: the one on screen is really being read. */
export function clearRestoredThread(): void {
  restored = null;
}

/** This conversation is on screen only because the account switch brought it back. */
export function isRestoredThread(accountId: string | null | undefined, threadId: string | null | undefined): boolean {
  return !!restored && !!accountId && !!threadId && restored === keyOf(accountId, threadId);
}
