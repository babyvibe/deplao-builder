const unreadRowsByList = new WeakMap<object, ReadonlyArray<unknown>>();

/**
 * The conversations of a list that have unread messages, remembered per list: a store replaces the list whenever one of its rows
 * changes. The numbers below are asked for on every change of the chat store, for every account.
 */
export function unreadRows<T extends { unread_count?: number }>(contacts: ReadonlyArray<T>): ReadonlyArray<T> {
  let rows = unreadRowsByList.get(contacts) as ReadonlyArray<T> | undefined;
  if (!rows) {
    rows = contacts.filter((contact) => (contact.unread_count ?? 0) > 0);
    unreadRowsByList.set(contacts, rows);
  }
  return rows;
}

/**
 * Number of conversations with unread messages in one account: the red number on the account in the rail and in the full
 * account list. Conversations in the "Khác" folder do not count (they are kept out of the unread numbers everywhere).
 */
export function countUnreadConversations(
  contacts: ReadonlyArray<{ contact_id: string; unread_count?: number }> | null | undefined,
  others?: ReadonlySet<string> | null,
): number {
  if (!contacts) return 0;
  const rows = unreadRows(contacts);
  if (!others?.size) return rows.length;
  let count = 0;
  for (const row of rows) if (!others.has(row.contact_id)) count++;
  return count;
}

/** "99+" above 99, else the number. */
export function unreadLabel(count: number): string {
  return count > 99 ? '99+' : String(count);
}
