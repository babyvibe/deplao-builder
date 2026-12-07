/**
 * Telegram messages missing from the DB after the read mark (read_inbox_max_id): a catch-up that stopped short (too many updates
 * while the app was closed) or history never loaded. Pure, shared by the main process (DatabaseService.getUnreadWindow, the page
 * loaded around the read mark) and the chat window (scrolling down through unread messages), and the tests.
 *
 * Message ids grow with time inside one conversation. A channel / supergroup (`-100…`) numbers its own messages one by one, so a
 * jump between two stored ids shows messages missing; private chats and basic groups share one numbering across the account, so
 * there only the unread count tells.
 */

/** A jump between consecutive stored ids of a channel / supergroup bigger than this means missing messages (a deleted message or a
 *  service message Deplao does not store leaves a hole of one or two). */
export const TELEGRAM_ID_GAP = 20;
/** Private chat / basic group: fewer missing messages than this are taken for service messages Deplao does not store. */
export const TELEGRAM_MISSING_MIN = 3;

/** Channel / supergroup: its messages are numbered on their own. */
export function isTelegramChannelThread(threadId: string | null | undefined): boolean {
  return /^-100\d+$/.test(String(threadId || ''));
}

/** Numeric Telegram message id; 0 for anything else (a message still being sent). */
export function telegramMessageId(msgId: unknown): number {
  const text = String(msgId ?? '');
  return /^\d+$/.test(text) ? Number(text) : 0;
}

/** The ids after `fromId` follow it without a jump (order does not matter). Only meaningful in a channel / supergroup. */
export function telegramIdsContiguous(fromId: number, ids: readonly number[]): boolean {
  let previous = fromId;
  for (const id of ids.filter((id) => id > fromId).sort((a, b) => a - b)) {
    if (id - previous > TELEGRAM_ID_GAP) return false;
    previous = id;
  }
  return true;
}

/** Unread messages Telegram counts but the DB lacks, worth asking Telegram for; 0 = none. */
export function significantMissing(threadId: string, missing: number): number {
  const n = Math.max(0, Math.floor(Number(missing) || 0));
  if (n === 0) return 0;
  // A channel / supergroup checks its ids page by page, so any count is worth keeping; elsewhere a few are service messages
  return isTelegramChannelThread(threadId) || n >= TELEGRAM_MISSING_MIN ? n : 0;
}
