/**
 * The `inline_buttons` column of Telegram (user account) messages: NULL = unknown, '[]' = no buttons for sure,
 * '[[…]]' = the button rows.
 */
import type DatabaseService from '../../database/DatabaseService';
import type { TelegramInlineButton } from '../../../shared/telegram/inlineButtons';
import { inlineButtonInfo } from '../api/telegramLayerCompat';

export interface InlineButtonRowRef { accountId: string; chatId: string; msgId: string }

const WHERE_MESSAGE = `WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'telegram_user'`;

/** Button rows of a message from Telegram; [] without an inline keyboard. */
export function inlineButtonRows(message: any): TelegramInlineButton[][] {
  const markup = message?.replyMarkup;
  if (markup?.className !== 'ReplyInlineMarkup') return [];
  return (markup.rows || []).map((row: any) => (row.buttons || []).map((button: any) => inlineButtonInfo(button)));
}

export function inlineButtonsColumn(rows: TelegramInlineButton[][] | undefined): string | null {
  return rows === undefined ? null : JSON.stringify(rows);
}

/**
 * Buttons of a version of the message whose text may differ from the stored one: written only when the stored text is one
 * of `texts`, because old text next to new buttons invites a wrong press.
 */
export function saveInlineButtonsForText(
  db: DatabaseService, ref: InlineButtonRowRef, rows: TelegramInlineButton[][], texts: [string, string],
): void {
  db.run(
    `UPDATE messages SET inline_buttons = ? ${WHERE_MESSAGE} AND COALESCE(content, '') IN (?, ?)`,
    [JSON.stringify(rows), ref.msgId, ref.accountId, ref.chatId, ...texts],
  );
}

/**
 * Writes the buttons of a message just fetched from Telegram. Returns the rows when the UI has to be told: nothing changed,
 * or unknown → no buttons, needs no repaint.
 */
export function saveFetchedInlineButtons(db: DatabaseService, ref: InlineButtonRowRef, message: any): TelegramInlineButton[][] | null {
  const stored = db.queryOne<{ inline_buttons: string | null }>(
    `SELECT inline_buttons FROM messages ${WHERE_MESSAGE}`,
    [ref.msgId, ref.accountId, ref.chatId],
  );
  if (!stored) return null;
  const rows = inlineButtonRows(message);
  const column = JSON.stringify(rows);
  if (stored.inline_buttons === column) return null;
  db.run(`UPDATE messages SET inline_buttons = ? ${WHERE_MESSAGE}`, [column, ref.msgId, ref.accountId, ref.chatId]);
  return !stored.inline_buttons && !rows.length ? null : rows;
}
