/**
 * Stores one Instagram message in the shared messages table (channel 'instagram') and keeps the conversation row
 * current, idempotently (dedupe key: account + thread + mid; the messages table is UNIQUE(msg_id, owner_zalo_id)):
 *  - new: inserted -> conversation preview / unread, event:message (exactly the personal Telegram envelope), media;
 *  - repaired: the row existed but was empty / unsupported, or it is the echo of an optimistic send (matched by the
 *    offline threading id in cli_msg_id): updated, event:message with `_repeat` (UI refresh, workflows skip it);
 *  - duplicate: nothing changes (history + live, replays after a restart, a repeated share card).
 * History (`backfill`) is silent: no event, no unread change, no download.
 */
import { tr } from '../../../shared/i18n';
import { IG, igDeps, igLog, safeEmit, type IgDb } from './igIngestDeps';
import { igSelfId, rememberIgSelfId } from './igSchema';
import {
  IG_SHARE_MSG_TYPE, hasIgContent, mapIgMessage, ownIgReactionKey, type IgMappedMessage, type IgWireMessage,
} from './igMessageMap';
import { upsertIgPerson } from '../contacts/igPeople';
import { igThreadIsGroup } from '../contacts/igConversations';
import { queueIgAutoDownloads } from '../media/igMedia';

export type IgSaveStatus = 'new' | 'duplicate' | 'repaired' | 'ignored';
export type IgMessageSource = 'live' | 'catchup' | 'backfill';

export interface IgSaveResult {
  status: IgSaveStatus;
  mapped?: IgMappedMessage;
}

/** A repeated share card (same object, same sender) within this window is the same message. */
const SHARE_REPEAT_WINDOW_MS = 10_000;

const unsupportedSeen = new Map<string, number>();

export function saveIgMessage(db: IgDb, accountId: string, msg: IgWireMessage, source: IgMessageSource): IgSaveResult {
  const msgId = String(msg?.id || '').trim();
  const threadId = String(msg?.threadId || '').trim();
  if (!msgId || !threadId) return { status: 'ignored' };
  const now = igDeps().now();
  const senderId = String(msg.senderId || '');
  const isSelf = !!msg.isSelf;

  if (msg.sender?.id) upsertIgPerson(db, accountId, { ...msg.sender, isSelf });
  else if (senderId && (msg.senderName || msg.senderIgid)) {
    upsertIgPerson(db, accountId, { id: senderId, igid: msg.senderIgid, fullName: msg.senderName, isSelf });
  }
  if (isSelf && senderId) rememberIgSelfId(db, accountId, senderId);

  const quoted = msg.replyTo?.messageId
    ? db.queryOne<{ content: string; msg_type: string; sender_id: string }>(
      `SELECT content, msg_type, sender_id FROM messages WHERE owner_zalo_id = ? AND msg_id = ? AND channel = '${IG}'`,
      [accountId, String(msg.replyTo.messageId)],
    )
    : null;
  const mapped = mapIgMessage(msg, quoted, now);
  if (mapped.skip) return { status: 'ignored', mapped };
  if (mapped.reactions) ownIgReactionKey(mapped.reactions, igSelfId(db, accountId), accountId);
  if (msg.kind === 'unknown') {
    const key = msg.unsupportedType || 'unknown';
    unsupportedSeen.set(key, (unsupportedSeen.get(key) || 0) + 1);
    igLog(`unsupported message ${key} (${unsupportedSeen.get(key)} so far)`);
  }

  const isGroup = igThreadIsGroup(db, accountId, threadId, msg);
  const threadType = isGroup ? 1 : 0;
  const attachmentsJson = JSON.stringify(mapped.attachments);
  const reactionsJson = mapped.reactions ? JSON.stringify(mapped.reactions) : null;
  const timestamp = Number(msg.timestamp) || now;
  const senderForRow = mapped.msgType === 'system' ? 'system' : senderId;

  let status: IgSaveStatus = 'new';
  const existing = db.queryOne<{ id: number; thread_id: string; content: string; msg_type: string; attachments: string; is_recalled: number; reactions: string }>(
    `SELECT id, thread_id, content, msg_type, attachments, is_recalled, reactions FROM messages
     WHERE owner_zalo_id = ? AND msg_id = ? AND channel = '${IG}'`,
    [accountId, msgId],
  );
  if (existing) {
    status = 'duplicate';
    const emptyBefore = !hasIgContent(existing.content, existing.attachments);
    if (!Number(existing.is_recalled) && emptyBefore && hasIgContent(mapped.content, attachmentsJson)) {
      db.run(
        `UPDATE messages SET content = ?, msg_type = ?, attachments = ?, quote_data = COALESCE(quote_data, ?), reply_to_id = COALESCE(reply_to_id, ?)
         WHERE id = ?`,
        [mapped.content, mapped.msgType, attachmentsJson, mapped.quoteData, mapped.replyToId, existing.id],
      );
      status = 'repaired';
    }
    if (reactionsJson && reactionsJson !== existing.reactions) {
      db.run(`UPDATE messages SET reactions = ? WHERE id = ?`, [reactionsJson, existing.id]);
    }
  } else if (isSelf && msg.otid) {
    // Echo of a message sent from Deplao: the optimistic row carries the offline threading id in cli_msg_id.
    const pending = db.queryOne<{ id: number }>(
      `SELECT id FROM messages WHERE owner_zalo_id = ? AND cli_msg_id = ? AND CAST(thread_id AS TEXT) = ? AND channel = '${IG}' LIMIT 1`,
      [accountId, String(msg.otid), threadId],
    );
    if (pending) {
      db.run(
        `UPDATE messages SET msg_id = ?, content = CASE WHEN ? != '' THEN ? ELSE content END, msg_type = ?, attachments = ?,
           timestamp = ?, status = 'sent', is_sent = 1, reply_to_id = COALESCE(reply_to_id, ?), quote_data = COALESCE(quote_data, ?)
         WHERE id = ?`,
        [msgId, mapped.content, mapped.content, mapped.msgType, attachmentsJson, timestamp, mapped.replyToId, mapped.quoteData, pending.id],
      );
      status = 'repaired';
    }
  }

  if (status === 'new' && mapped.msgType === IG_SHARE_MSG_TYPE && mapped.shareKey) {
    const repeat = db.queryOne<{ id: number }>(
      `SELECT id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = '${IG}' AND msg_type = ? AND sender_id = ?
         AND timestamp BETWEEN ? AND ? AND instr(attachments, ?) > 0 LIMIT 1`,
      [accountId, threadId, IG_SHARE_MSG_TYPE, senderForRow, timestamp - SHARE_REPEAT_WINDOW_MS, timestamp + SHARE_REPEAT_WINDOW_MS,
        JSON.stringify(mapped.shareKey)],
    );
    if (repeat) return { status: 'duplicate', mapped };
  }

  if (status === 'new') {
    db.run(
      `INSERT INTO messages
         (msg_id, cli_msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent, attachments,
          reactions, status, channel, reply_to_id, quote_data, ttl, is_edited)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '${IG}', ?, ?, ?, ?)`,
      [msgId, msg.otid ? String(msg.otid) : null, accountId, threadId, threadType, senderForRow, mapped.content, mapped.msgType,
        timestamp, isSelf ? 1 : 0, attachmentsJson, reactionsJson || JSON.stringify({ total: 0, lastReact: '', emoji: {} }),
        isSelf ? 'sent' : 'received', mapped.replyToId, mapped.quoteData, mapped.ttl, mapped.isEdited ? 1 : 0],
    );
    updateConversation(db, accountId, msg, mapped, { isGroup, timestamp, source });
  }

  if (source !== 'backfill' && (status === 'new' || status === 'repaired')) {
    emitMessage(accountId, msg, mapped, { isGroup, timestamp, repeat: status === 'repaired', silent: source === 'catchup' });
    if (status === 'new') queueIgAutoDownloads(accountId, threadId, msgId, mapped.attachments);
  }
  return { status, mapped };
}

/** Conversation row after a new message (Telegram rules: preview / time only move forward, unread +1 for others' messages). */
function updateConversation(
  db: IgDb, accountId: string, msg: IgWireMessage, mapped: IgMappedMessage,
  ctx: { isGroup: boolean; timestamp: number; source: IgMessageSource },
): void {
  const threadId = String(msg.threadId);
  const isSelf = !!msg.isSelf;
  const senderName = String(msg.senderName || msg.sender?.fullName || '').trim();
  const preview = ctx.isGroup && !isSelf && senderName && mapped.msgType !== 'system' ? `${senderName}: ${mapped.preview}` : mapped.preview;
  const countUnread = !isSelf && ctx.source !== 'backfill' && mapped.msgType !== 'system';
  const dmName = !ctx.isGroup && !isSelf ? senderName : '';
  db.run(
    `INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, is_friend, contact_type, unread_count, last_message,
       last_message_time, channel)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, '${IG}')
     ON CONFLICT(owner_zalo_id, contact_id) DO UPDATE SET
       display_name = CASE WHEN excluded.display_name != '' AND (contacts.display_name = '' OR contacts.display_name = contacts.contact_id)
         THEN excluded.display_name ELSE contacts.display_name END,
       last_message = CASE WHEN excluded.last_message_time >= COALESCE(contacts.last_message_time, 0) THEN excluded.last_message ELSE contacts.last_message END,
       last_message_time = CASE WHEN excluded.last_message_time >= COALESCE(contacts.last_message_time, 0) THEN excluded.last_message_time ELSE contacts.last_message_time END,
       unread_count = CASE WHEN ? = 1 THEN COALESCE(contacts.unread_count, 0) + 1 ELSE contacts.unread_count END,
       channel = '${IG}'`,
    [accountId, threadId, dmName || (ctx.isGroup ? '' : threadId), !ctx.isGroup && !isSelf ? String(msg.sender?.avatarUrl || '') : '',
      ctx.isGroup ? 'group' : 'user', countUnread ? 1 : 0, preview.slice(0, 200), ctx.timestamp, countUnread ? 1 : 0],
  );
  const selfId = igSelfId(db, accountId);
  if (countUnread && selfId && (msg.mentions || []).some((m) => String(m.userId) === selfId)) {
    db.run(`UPDATE contacts SET has_mention = 1 WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId]);
  }
}

function emitMessage(
  accountId: string, msg: IgWireMessage, mapped: IgMappedMessage,
  ctx: { isGroup: boolean; timestamp: number; repeat: boolean; silent: boolean },
): void {
  const threadId = String(msg.threadId);
  safeEmit('event:message', {
    zaloId: accountId,
    channel: IG,
    message: {
      channel: IG,
      type: ctx.isGroup ? 1 : 0,
      threadId,
      isSelf: !!msg.isSelf,
      _silentNotification: ctx.silent || !!msg.isSelf,
      ...(ctx.repeat ? { _repeat: true } : {}),
      data: {
        uidFrom: mapped.msgType === 'system' ? 'system' : String(msg.senderId || ''),
        idTo: threadId,
        msgId: String(msg.id),
        ...(msg.otid ? { cliMsgId: String(msg.otid) } : {}),
        content: mapped.content,
        preview: mapped.preview || tr('[Tin nhắn]'),
        msgType: mapped.msgType,
        channel: IG,
        ts: String(ctx.timestamp),
        dName: String(msg.senderName || msg.sender?.fullName || ''),
        ...(mapped.replyToId ? { replyToId: mapped.replyToId, quoteData: mapped.quoteData } : {}),
        attachments: mapped.attachments,
        ...(mapped.ttl ? { ttl: mapped.ttl } : {}),
      },
    },
  });
}
