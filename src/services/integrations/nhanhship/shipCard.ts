/**
 * Chat card of a Ship Nhanh order: one row in `messages` with msg_type 'deplao.ship_order'.
 * Deliberately does NOT call saveMessage: no unread bump, no conversation preview change, no workflow trigger.
 */
import { SHIP_ORDER_MSG_TYPE } from '../../../shared/integrations/nhanhship/constants';
import { shipCardMsgId } from '../../../shared/integrations/nhanhship/ids';
import { formatNumber } from '../../../shared/i18n/format';
import EventBroadcaster from '../../event/EventBroadcaster';
import type { Message } from '../../../models/chat/message';
import type { ShipDb } from './shippingOrdersRepo';

export interface InsertShipOrderCardOptions {
  appOrderId: string;
  accountId: string;
  threadId: string;
  threadType?: 0 | 1 | null;
  orderCode?: string | null;
  carrierName?: string | null;
  codAmount?: number | null;
  timestamp?: number;
}

function fallbackContent(orderCode: string | null, carrierName: string | null, codAmount: number): string {
  const parts = ['🚚 Vận đơn ' + (orderCode || 'Đang tạo…')];
  if (carrierName) parts.push(carrierName);
  parts.push('COD ' + formatNumber(Math.max(0, Number(codAmount) || 0)));
  return parts.join(' · ');
}

/** Conversation channel (Telegram / Facebook / Zalo) — the value the other rows of this conversation carry. */
function conversationChannel(db: ShipDb, accountId: string, threadId: string): string {
  const row = db.query<{ channel: string | null }>(
    `SELECT channel FROM messages WHERE owner_zalo_id = ? AND thread_id = ?
     ORDER BY timestamp DESC, id DESC LIMIT 1`,
    [accountId, threadId],
  )[0];
  if (row?.channel) return row.channel;
  const account = db.query<{ channel: string | null }>('SELECT channel FROM accounts WHERE zalo_id = ?', [accountId])[0];
  return account?.channel || 'zalo';
}

export function insertShipOrderCard(db: ShipDb, opts: InsertShipOrderCardOptions): { inserted: boolean; message: Message } {
  const msgId = shipCardMsgId(opts.appOrderId);
  const existing = db.query<Message>('SELECT * FROM messages WHERE msg_id = ? AND owner_zalo_id = ?', [msgId, opts.accountId])[0];
  if (existing) return { inserted: false, message: existing };

  const timestamp = opts.timestamp ?? Date.now();
  const channel = conversationChannel(db, opts.accountId, opts.threadId);
  db.run(
    `INSERT OR IGNORE INTO messages
       (msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent, attachments, status, channel)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, '[]', 'sent', ?)`,
    [
      msgId,
      opts.accountId,
      opts.threadId,
      opts.threadType === 1 ? 1 : 0,
      opts.accountId,
      fallbackContent(opts.orderCode ?? null, opts.carrierName ?? null, Number(opts.codAmount || 0)),
      SHIP_ORDER_MSG_TYPE,
      timestamp,
      channel,
    ],
  );

  const message = db.query<Message>('SELECT * FROM messages WHERE msg_id = ? AND owner_zalo_id = ?', [msgId, opts.accountId])[0];
  EventBroadcaster.emit('nhanhship:cardAdded', {
    accountId: opts.accountId,
    threadId: opts.threadId,
    threadType: opts.threadType === 1 ? 1 : 0,
    message,
  });
  return { inserted: true, message };
}

/** A status change older than this leaves the card where it is (catch-up after a long time off keeps the history). */
export const SHIP_CARD_BUMP_MAX_AGE_MS = 24 * 3_600_000;
/** A change time further ahead than this is a bad clock: the card goes to "now" instead. */
const SHIP_CARD_BUMP_MAX_AHEAD_MS = 10 * 60_000;

export interface ShipCardBumpEvent {
  appOrderId: string;
  /** Order row after the change; null when this machine has no row. */
  row: { account_id: string; status_group: string } | null;
  prevStatusGroup: string | null;
  /** Server time of the change (ISO); missing or unreadable = now. */
  updatedAt?: string | null;
}

/**
 * Moves the order card down to the moment its status group changed, so the card follows the conversation (the new
 * status and the notice sent after it stay together) instead of staying where the order was created and drifting up
 * as other messages arrive. Server time, like the messages around it. Only forward, only for a real group change of an
 * existing card (not the creation step). Emits nhanhship:cardAdded with the moved row; the renderer moves its copy.
 */
export function bumpShipOrderCard(db: ShipDb, event: ShipCardBumpEvent, now: number = Date.now()): Message | null {
  const row = event.row;
  if (!row || !event.appOrderId) return null;
  const group = row.status_group;
  const prev = event.prevStatusGroup;
  if (!group || !prev || prev === group || prev === 'creating') return null;

  const parsed = event.updatedAt ? Date.parse(event.updatedAt) : NaN;
  let at = Number.isFinite(parsed) ? parsed : now;
  if (now - at > SHIP_CARD_BUMP_MAX_AGE_MS) return null;
  if (at - now > SHIP_CARD_BUMP_MAX_AHEAD_MS) at = now;

  const msgId = shipCardMsgId(event.appOrderId);
  const card = db.query<Message>('SELECT * FROM messages WHERE msg_id = ? AND owner_zalo_id = ?', [msgId, row.account_id])[0];
  if (!card || Number(card.timestamp) >= at) return null;
  db.run('UPDATE messages SET timestamp = ? WHERE msg_id = ? AND owner_zalo_id = ?', [at, msgId, row.account_id]);

  const message = { ...card, timestamp: at } as Message;
  EventBroadcaster.emit('nhanhship:cardAdded', {
    accountId: row.account_id,
    threadId: card.thread_id,
    threadType: Number(card.thread_type) === 1 ? 1 : 0,
    message,
  });
  return message;
}
