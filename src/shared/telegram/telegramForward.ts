/**
 * Forwarding inside one Telegram account (personal account or bot) through Telegram itself: the new message carries the
 * "Chuyển tiếp từ …" header, an album stays an album and nothing is uploaded again. Shared by both Telegram services, the
 * channel adapters and the forward job of the chat window.
 */

/** Telegram takes at most 100 messages in one forward. */
export const TELEGRAM_FORWARD_MAX = 100;

const MAX_MESSAGE_NUMBER = 2_147_483_647;

/** "Chuyển tiếp từ …" of a message, stored in messages.attachments next to its media. */
export interface TelegramForwardCard {
  type: 'telegram_forward';
  /** 'hidden' = a person who does not let others link to their account: only the name is known. */
  from_type: 'user' | 'channel' | 'chat' | 'hidden';
  from_id: string;
  from_name: string;
  from_username: string;
  /** Signature under the original channel post. */
  post_author: string;
  channel_post_id: string;
  /** When the original was sent, ms; 0 = unknown. */
  date: number;
}

export interface TelegramForwardResult {
  success: boolean;
  /** The first new message, and all of them in the order they went out. */
  messageId?: string;
  messageIds?: string[];
  /** Messages Telegram left out because they are gone there (the others went out). */
  missingIds?: string[];
  error?: string;
  /** Nothing went out, and the source is the reason (deleted, protected chat…): its content can still be sent as a new message. */
  sendAsCopy?: boolean;
  /** Nothing went out because of some of the messages (a sticker where stickers are not allowed…): each can be tried alone. */
  tryOneByOne?: boolean;
  /** Nothing went out, Telegram asks to wait this many seconds. */
  retryAfter?: number;
}

/** Telegram's number of a stored message id; null for an id Telegram does not know (temp_…: a message still being sent). */
export function telegramMessageNumber(msgId: unknown): number | null {
  const digits = /^(?:tg_)?(\d{1,10})$/.exec(String(msgId ?? ''))?.[1];
  const value = digits ? Number(digits) : 0;
  return value > 0 && value <= MAX_MESSAGE_NUMBER ? value : null;
}
