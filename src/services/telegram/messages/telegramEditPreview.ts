import Logger from '../../../utils/Logger';
import EventBroadcaster from '../../event/EventBroadcaster';
import { getTelegramMessagePreview } from './TelegramMessagePreview';

/** The two DatabaseService calls this needs (a fake in tests). */
export interface EditPreviewDb {
  queryOne<T = any>(sql: string, params?: any[]): T | null | undefined;
  run(sql: string, params?: any[]): unknown;
}

export interface EditPreviewTarget {
  accountId: string;
  chatId: string;
  msgId: string;
  /** The message text before the edit, as it was stored. */
  oldContent: string;
  channel: 'telegram_user' | 'telegram_bot';
}

/**
 * After an edit of a stored Telegram message, the conversation row shows the new text when it showed that message: the
 * newest one, its old text still there (a group row keeps its "Sender: " prefix). A bot's "đang xử lý" message edited
 * into its answer, or a last message corrected, would otherwise stay in the conversation list (and in the DB) until the
 * next message. Edits of older messages leave the row alone. Updates the row, tells the list (event:contactPreview) and
 * returns the new preview; null when nothing changed.
 */
export function refreshTelegramPreviewAfterEdit(db: EditPreviewDb, target: EditPreviewTarget): string | null {
  const { accountId, chatId, msgId, oldContent, channel } = target;
  try {
    const message = db.queryOne<{ content: string | null; msg_type: string | null; timestamp: number | null }>(
      `SELECT content, msg_type, timestamp FROM messages WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = ?`,
      [msgId, accountId, chatId, channel],
    );
    const row = db.queryOne<{ last_message: string | null; last_message_time: number | null }>(
      `SELECT last_message, last_message_time FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = ?`,
      [accountId, chatId, channel],
    );
    if (!message || !row) return null;
    if (Number(message.timestamp || 0) < Number(row.last_message_time || 0)) return null;
    const msgType = String(message.msg_type || 'text');
    const before = getTelegramMessagePreview(msgType, oldContent);
    const shown = String(row.last_message || '');
    if (!before || !shown.endsWith(before)) return null;
    const preview = `${shown.slice(0, shown.length - before.length)}${getTelegramMessagePreview(msgType, String(message.content || ''))}`;
    if (!preview.trim() || preview === shown) return null;
    db.run(
      `UPDATE contacts SET last_message = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = ?`,
      [preview, accountId, chatId, channel],
    );
    EventBroadcaster.emit('event:contactPreview', { zaloId: accountId, contactId: chatId, lastMessage: preview });
    return preview;
  } catch (err: any) {
    Logger.warn(`[TelegramEditPreview] ${channel} ${chatId}/${msgId}: ${err?.message || err}`);
    return null;
  }
}
