/**
 * Number of conversations with unread messages in one account: the red number on the account in the rail and in the full
 * account list. Conversations in the "Khác" folder do not count (they are kept out of the unread numbers everywhere).
 */
export function countUnreadConversations(
  contacts: ReadonlyArray<{ contact_id: string; unread_count?: number }> | null | undefined,
  others?: ReadonlySet<string> | null,
): number {
  if (!contacts) return 0;
  let count = 0;
  for (const contact of contacts) {
    if (others?.has(contact.contact_id)) continue;
    if ((contact.unread_count ?? 0) > 0) count++;
  }
  return count;
}

/** "99+" above 99, else the number. */
export function unreadLabel(count: number): string {
  return count > 99 ? '99+' : String(count);
}
