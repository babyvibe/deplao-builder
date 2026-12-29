/**
 * Latest outgoing real message of a conversation for list receipt ticks (shared by main DB queries,
 * renderer realtime handlers, and ConversationLastStatus).
 */
import { REPLY_STATE_IGNORED_MSG_TYPES } from './replyState';

export const LIST_RECEIPT_CHANNELS = ['telegram_user', 'facebook', 'whatsapp', 'instagram', 'facebook_page'] as const;

const RECEIPT_CHANNEL_SET = new Set<string>(LIST_RECEIPT_CHANNELS);

export function showsListReceipt(channel: unknown): boolean {
  return RECEIPT_CHANNEL_SET.has(String(channel ?? ''));
}

/**
 * SQL expression returning '<timestamp ms>:<msg_id>' when the conversation's latest real message is mine
 * on a channel that supports read receipts in the conversation list, otherwise NULL.
 * Uses the same WHERE / ORDER BY as contactReplyStateSql to hit messages(owner_zalo_id, thread_id, timestamp).
 */
export function contactLastOutgoingSql(alias = 'contacts'): string {
  const channels = LIST_RECEIPT_CHANNELS.map((ch) => `'${ch}'`).join(', ');
  const types = REPLY_STATE_IGNORED_MSG_TYPES.map((type) => `'${type}'`).join(', ');
  return `CASE WHEN COALESCE(${alias}.channel, 'zalo') IN (${channels}) THEN (SELECT CASE WHEN m.is_sent = 1 THEN m.timestamp || ':' || m.msg_id END FROM messages m
    WHERE m.owner_zalo_id = ${alias}.owner_zalo_id AND m.thread_id = ${alias}.contact_id
      AND COALESCE(m.msg_type, '') NOT IN (${types})
    ORDER BY m.timestamp DESC LIMIT 1) END`;
}

export function formatLastOutgoing(ts: number, msgId: string): string {
  return `${ts}:${msgId}`;
}

export function parseLastOutgoing(value: unknown): { ts: number; msgId: string } | null {
  try {
    if (typeof value !== 'string') return null;
    const sep = value.indexOf(':');
    if (sep <= 0) return null;
    const ts = Number(value.slice(0, sep));
    const msgId = value.slice(sep + 1);
    if (!Number.isFinite(ts) || ts <= 0 || !msgId) return null;
    return { ts, msgId };
  } catch {
    return null;
  }
}
