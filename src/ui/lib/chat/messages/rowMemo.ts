/**
 * Memoized chat rows (components/chat/window/rows/MessageRowItem): a row redraws only when one of ITS inputs changes.
 * Pure helpers, tested without React: comparing input lists, the message a row quotes, and a version number for the
 * contact fields rows display.
 */

/** Same length and every item Object.is-equal. */
export function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

const quoteIds = new WeakMap<object, string>();

/**
 * Id of the message a row quotes (what QuotePreview looks up in the loaded list): `msgId` of quote_data, else reply_to_id.
 * Parsed once per message object (store updates always create a new object).
 */
export function quotedMessageId(msg: { quote_data?: unknown; reply_to_id?: unknown } | null | undefined): string {
  if (!msg || typeof msg !== 'object') return '';
  const cached = quoteIds.get(msg);
  if (cached !== undefined) return cached;
  let id = '';
  if (msg.quote_data) {
    try {
      const q = typeof msg.quote_data === 'string' ? JSON.parse(msg.quote_data) : msg.quote_data;
      if (q && (q as any).msgId != null) id = String((q as any).msgId);
    } catch { /* broken quote_data: QuotePreview shows it without a lookup */ }
  } else if (msg.reply_to_id != null && msg.reply_to_id !== '') {
    id = String(msg.reply_to_id);
  }
  quoteIds.set(msg, id);
  return id;
}

interface DisplayContact {
  contact_id: string;
  alias?: string | null;
  display_name?: string | null;
  avatar_url?: string | null;
}

/**
 * Version of what rows show from the account's contacts (name, alias, avatar). The contact list changes with every message of
 * every conversation of the account (last message, unread count); rows only need to redraw when a name or an avatar changes.
 * Contacts are compared by object first (a store update only replaces the contact it changes).
 */
export class ContactDisplayTracker {
  private list: readonly DisplayContact[] | null = null;
  private objects = new WeakSet<object>();
  private fields = new Map<string, string>();
  version = 0;

  update(list: readonly DisplayContact[]): number {
    if (list === this.list) return this.version;
    // A removed contact: its sender rows fall back to the group member name / id
    let changed = this.list !== null && list.length < this.list.length;
    const objects = new WeakSet<object>();
    for (const contact of list) {
      if (!contact || typeof contact !== 'object') continue;
      objects.add(contact);
      if (this.objects.has(contact)) continue;
      const shown = `${contact.alias ?? ''}\u0001${contact.display_name ?? ''}\u0001${contact.avatar_url ?? ''}`;
      if (this.fields.get(contact.contact_id) !== shown) {
        this.fields.set(contact.contact_id, shown);
        changed = true;
      }
    }
    if (changed) this.version++;
    this.list = list;
    this.objects = objects;
    return this.version;
  }
}
