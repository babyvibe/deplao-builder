/**
 * telegramReadHistory.ts: Telegram (MTProto) "read" updates, in the correct direction:
 *  - Inbox (updateReadHistoryInbox / updateReadChannelInbox): I have read the incoming messages of the conversation up to max_id (on the phone /
 *    another app), with still_unread_count = the number of messages still unread according to Telegram → the conversation's unread count,
 *    and max_id → its read mark (contacts.read_inbox_max_id).
 *  - Outbox (updateReadHistoryOutbox / updateReadChannelOutbox): THE OTHER SIDE has read my sent messages up to max_id → the sent messages become
 *    'read' ("✓ Đã xem" (seen)).
 * The old code did it the other way round: when a customer read my messages, MY unread count was cleared (in normal groups, anyone reading cleared it), and when I
 * read on the phone it cleared nothing but marked my sent messages "đã xem" (seen); supergroups / channels (Channel) were not handled.
 * Does not import GramJS: it takes the update objects (className) so it can be tested.
 */

export type TelegramReadDirection = 'inbox' | 'outbox';

export interface TelegramReadUpdate {
  direction: TelegramReadDirection;
  /** Conversation id marked the GramJS way: user = 123, normal group = -123, supergroup / channel = -100123. */
  chatId: string;
  maxId: number;
  /** Inbox: the number of messages still unread according to Telegram. */
  stillUnreadCount?: number;
  /** Read inside one forum topic (top_msg_id): the conversation's own read mark does not move. */
  topicId?: number;
}

/** The newest message of the conversation considered when changing state (like DatabaseService.markAsRead): the whole conversation is not scanned. */
export const TELEGRAM_READ_SCOPE = 200;

function channelChatId(channelId: unknown): string {
  if (channelId === null || channelId === undefined) return '';
  const id = String(channelId); // BigInteger / number / string
  return /^\d+$/.test(id) && id !== '0' ? `-100${id}` : '';
}

/** Read update → direction + conversation; null if it is not a read update or data is missing. */
export function parseTelegramReadUpdate(update: any, peerToChatId: (peer: any) => string): TelegramReadUpdate | null {
  let direction: TelegramReadDirection;
  let chatId: string;
  switch (update?.className) {
    case 'UpdateReadHistoryInbox':
      direction = 'inbox';
      chatId = update.peer ? peerToChatId(update.peer) : '';
      break;
    case 'UpdateReadHistoryOutbox':
      direction = 'outbox';
      chatId = update.peer ? peerToChatId(update.peer) : '';
      break;
    case 'UpdateReadChannelInbox':
      direction = 'inbox';
      chatId = channelChatId(update.channelId);
      break;
    case 'UpdateReadChannelOutbox':
      direction = 'outbox';
      chatId = channelChatId(update.channelId);
      break;
    default:
      return null;
  }
  const maxId = Number(update.maxId);
  if (!chatId || !Number.isFinite(maxId) || maxId <= 0) return null;
  const read: TelegramReadUpdate = { direction, chatId, maxId };
  if (direction === 'inbox') {
    const still = Number(update.stillUnreadCount);
    if (Number.isFinite(still) && still >= 0) read.stillUnreadCount = Math.floor(still);
    const topicId = Number(update.topMsgId);
    if (Number.isFinite(topicId) && topicId > 0) read.topicId = topicId;
  }
  return read;
}

export interface TelegramReadDb {
  queryOne<T>(sql: string, params?: any[]): T | undefined;
  run(sql: string, params?: any[]): void;
}

/** The DB for the message rows: they are looked up in the read worker. */
export interface TelegramReadMessagesDb {
  queryAsync<T>(sql: string, params?: any[]): Promise<T[]>;
  run(sql: string, params?: any[]): void;
}

export interface TelegramReadResult {
  /** Inbox: the new unread count, only when it differs from the stored value. */
  unread?: number;
  /** Inbox: everything read, so turn off the conversation's @ flag. */
  mentionCleared: boolean;
}

/**
 * The messages this update marks as read. Inbox: messages RECEIVED up to max_id; Outbox: messages SENT up to max_id (a Telegram message id is unique
 * only within one conversation). It comes whenever anybody reads anything and looks at up to TELEGRAM_READ_SCOPE message rows, so the read worker
 * finds the ones that change and only they are written here. Returns how many changed.
 */
export async function markTelegramMessagesRead(db: TelegramReadMessagesDb, accountId: string, read: TelegramReadUpdate): Promise<number> {
  const rows = await db.queryAsync<{ id: number }>(
    `SELECT m.id FROM (SELECT id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC LIMIT ?) AS newest
     CROSS JOIN messages AS m ON m.id = newest.id
     WHERE m.channel = 'telegram_user' AND m.is_sent = ? AND CAST(m.msg_id AS INTEGER) <= ? AND m.status != 'read'`,
    [accountId, read.chatId, TELEGRAM_READ_SCOPE, read.direction === 'outbox' ? 1 : 0, read.maxId],
  );
  if (!rows.length) return 0;
  // The conversation again: another workspace may have been opened meanwhile, with other messages under these row numbers
  db.run(
    `UPDATE messages SET status = 'read' WHERE id IN (${rows.map((row) => Number(row.id)).join(', ')}) AND owner_zalo_id = ? AND thread_id = ?`,
    [accountId, read.chatId],
  );
  return rows.length;
}

/** Write the read update to the conversation row (messages: markTelegramMessagesRead). One that changes nothing is not written (the caller does not emit an event). */
export function applyTelegramReadUpdate(db: TelegramReadDb, accountId: string, read: TelegramReadUpdate): TelegramReadResult {
  const result: TelegramReadResult = { mentionCleared: false };
  if (read.direction === 'outbox') return result;

  const contact = db.queryOne<{ unread_count: number | null; has_mention: number | null; read_inbox_max_id: number | null }>(
    `SELECT unread_count, has_mention, read_inbox_max_id FROM contacts
     WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_user'`,
    [accountId, read.chatId],
  );
  if (!contact) return result;
  const unread = read.stillUnreadCount ?? 0;
  const unreadChanged = Number(contact.unread_count || 0) !== unread;
  const clearMention = unread === 0 && Number(contact.has_mention || 0) !== 0;
  // Telegram's read mark goes with the count it belongs to (the window opened at the first unread message starts after it)
  const markChanged = !read.topicId && Number(contact.read_inbox_max_id || 0) !== read.maxId;
  if (!unreadChanged && !clearMention && !markChanged) return result;
  db.run(
    `UPDATE contacts SET unread_count = ?${clearMention ? ', has_mention = 0' : ''}${markChanged ? ', read_inbox_max_id = ?' : ''}
     WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_user'`,
    [unread, ...(markChanged ? [read.maxId] : []), accountId, read.chatId],
  );
  if (unreadChanged) result.unread = unread;
  result.mentionCleared = clearMention;
  return result;
}
