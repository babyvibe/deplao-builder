/**
 * The conversation list of one account, read again when main says it changed without a message: a WhatsApp import from the phone, a page
 * of the Instagram inbox, many names at once, a chat that appeared or moved (their `db:unreadChanged` that names no conversation).
 * What touches a single conversation (pin, archive, unread mark, name, picture) has its own event and is applied to its row.
 */
import ipc from '@/lib/ipc';
import { reloadAccountContacts } from '@/lib/chat/conversations/accountContacts';
import { LOCAL_PIN_CHANGED_EVENT } from '@/lib/chat/realtime/relayUiEvents';
import { getFilteredUnreadCount } from '@/lib/notifications/badgeUtils';
import { useAppStore } from '@/store/app/appStore';

/** An import reports every piece: the first one shows after this long… */
export const LIST_REFRESH_SOON_MS = 300;
/** …and what follows at most once in this time, so the list fills while the import runs without being read hundreds of times. */
export const LIST_REFRESH_EVERY_MS = 5_000;

/** Pages of messages. Employees hear of them once, at the end (event:messagesSynced), and only then ask the Boss's machine. */
const MESSAGE_PAGES = ['whatsapp_history', 'instagram_history'];

/** Whether this `db:unreadChanged` means that the list of a WhatsApp / Instagram account has to be read again. */
export function saysListChanged(event: { contactId?: unknown; source?: unknown } | null | undefined, isEmployee: boolean): boolean {
  const source = String(event?.source || '');
  return !event?.contactId && /^(whatsapp|instagram)_/.test(source) && !(isEmployee && MESSAGE_PAGES.includes(source));
}

/** Conversations, "Khác" and muted flags, pins, and the number on the taskbar. */
export async function refreshAccountList(accountId: string): Promise<void> {
  await Promise.allSettled([reloadAccountContacts(accountId), useAppStore.getState().loadFlags(accountId)]);
  window.dispatchEvent(new CustomEvent(LOCAL_PIN_CHANGED_EVENT, { detail: { zaloId: accountId } }));
  ipc.app?.setBadge(getFilteredUnreadCount());
}

export interface ListRefresher {
  request(accountId: string): void;
  cancel(): void;
}

/** Never two reads of one account at once. */
export function createListRefresher(refresh: (accountId: string) => Promise<unknown> = refreshAccountList): ListRefresher {
  /** The accounts being looked after; true = something changed since their last read. */
  const changed = new Map<string, boolean>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let cancelled = false;

  const wait = (accountId: string, ms: number) => { timers.set(accountId, setTimeout(() => { void step(accountId); }, ms)); };

  async function step(accountId: string): Promise<void> {
    timers.delete(accountId);
    if (!changed.get(accountId)) {
      changed.delete(accountId);
      return;
    }
    changed.set(accountId, false);
    await refresh(accountId).catch((err) => { console.warn('[listRefresh] failed:', err); });
    if (!cancelled) wait(accountId, LIST_REFRESH_EVERY_MS);
  }

  return {
    request(accountId) {
      if (cancelled || !accountId) return;
      const idle = !changed.has(accountId);
      changed.set(accountId, true);
      if (idle) wait(accountId, LIST_REFRESH_SOON_MS);
    },
    cancel() {
      cancelled = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
