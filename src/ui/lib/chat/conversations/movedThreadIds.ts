/**
 * Conversations that changed their id while the app runs (WhatsApp: the phone-number chat merged into the LID chat).
 * The screens ask this to see a move as "the same conversation", not as opening another one. No imports on purpose:
 * chatStore reads it too.
 */
const moved = new Map<string, string>();

const keyOf = (accountId: string, threadId: string) => `${accountId}|${threadId}`;

export function noteThreadMoved(accountId: string, from: string, to: string): void {
  if (!accountId || !from || !to || from === to) return;
  moved.delete(keyOf(accountId, to));
  moved.set(keyOf(accountId, from), to);
}

/** The id a conversation has now (the given one when it never moved). */
export function resolveMovedThread(accountId: string, threadId: string): string {
  return moved.get(keyOf(accountId, threadId)) ?? threadId;
}

/** `to` is the new id of `from`: the same conversation. */
export function isMovedThread(accountId: string | null | undefined, from: string | null | undefined, to: string | null | undefined): boolean {
  return !!accountId && !!from && !!to && moved.get(keyOf(accountId, from)) === to;
}

export function clearMovedThreads(): void {
  moved.clear();
}
