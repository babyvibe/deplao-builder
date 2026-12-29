/**
 * Changes to stored Instagram messages: edit (content + "đã chỉnh sửa" + history), unsend (recalled, original kept),
 * reactions (one per person, full set re-emitted like Telegram's event:telegramReaction), pinned messages
 * (pinned_messages + event:pinsUpdated). A change for a message Deplao does not have is dropped (history brings it whole).
 */
import { tr } from '../../../shared/i18n';
import { IG, igDeps, type IgDb, safeEmit } from './igIngestDeps';
import { ownIgReactionKey, parseIgReactions, setIgReaction } from './igMessageMap';
import { igSelfId } from './igSchema';

interface Row {
  id: number;
  msg_id: string;
  thread_id: string;
  content: string;
  msg_type: string;
  sender_id: string;
  timestamp: number;
  attachments: string;
  reactions: string;
  edit_history: string | null;
  recalled_content: string | null;
  recalled_msg_type: string | null;
}

function findRow(db: IgDb, accountId: string, threadId: string, msgId: string): Row | null {
  if (!msgId) return null;
  return db.queryOne<Row>(
    `SELECT id, msg_id, thread_id, content, msg_type, sender_id, timestamp, attachments, reactions, edit_history,
            recalled_content, recalled_msg_type
     FROM messages WHERE owner_zalo_id = ? AND msg_id = ? AND channel = '${IG}' AND CAST(thread_id AS TEXT) = ?`,
    [accountId, msgId, threadId],
  ) ?? null;
}

export function applyIgEdit(db: IgDb, accountId: string, d: { threadId?: string; messageId?: string; text?: string; editCount?: number; timestamp?: number }): boolean {
  const threadId = String(d?.threadId || '');
  const msgId = String(d?.messageId || '');
  const row = findRow(db, accountId, threadId, msgId);
  if (!row) return false;
  const newText = String(d.text ?? '');
  if (newText === row.content) return false;
  let history: any[] = [];
  try { history = JSON.parse(row.edit_history || '[]'); } catch { history = []; }
  if (row.content) history.push({ oldBody: row.content, editedAt: Number(d.timestamp) || igDeps().now(), editCount: history.length + 1 });
  db.run(`UPDATE messages SET content = ?, is_edited = 1, edit_history = ? WHERE id = ?`, [newText, JSON.stringify(history), row.id]);
  // The conversation preview was this message: follow the edit.
  db.run(
    `UPDATE contacts SET last_message = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}' AND last_message_time = ? AND last_message LIKE ?`,
    [newText.slice(0, 200), accountId, threadId, Number(row.timestamp), `%${row.content.slice(0, 50)}`],
  );
  safeEmit('event:messageEdited', { zaloId: accountId, msgId, newText, threadId });
  return true;
}

export function applyIgUnsend(db: IgDb, accountId: string, d: { threadId?: string; messageId?: string }): boolean {
  const threadId = String(d?.threadId || '');
  const msgId = String(d?.messageId || '');
  const row = findRow(db, accountId, threadId, msgId);
  if (!row) return false;
  const changed = db.runChanges(
    `UPDATE messages SET msg_type = 'recalled', status = 'recalled', is_recalled = 1,
       recalled_content = CASE WHEN recalled_content IS NULL OR recalled_content = '' THEN ? ELSE recalled_content END,
       recalled_msg_type = CASE WHEN recalled_msg_type IS NULL OR recalled_msg_type = '' THEN ? ELSE recalled_msg_type END
     WHERE id = ? AND COALESCE(is_recalled, 0) = 0`,
    [row.content || null, row.msg_type !== 'recalled' ? row.msg_type : null, row.id],
  );
  if (changed > 0) {
    safeEmit('event:messagesDeleted', { zaloId: accountId, messageIds: [msgId], threadId });
    recalledPreviewIfLatest(db, accountId, threadId, msgId);
  }
  return changed > 0;
}

/** The conversation list showed the recalled message: it now says it was recalled (like Zalo and Messenger). */
function recalledPreviewIfLatest(db: IgDb, accountId: string, threadId: string, msgId: string): void {
  // The account id is Instagram's own, so owner + thread needs no channel (keeps the thread index seek)
  const latest = db.queryOne<{ msg_id: string; timestamp: number }>(
    `SELECT msg_id, timestamp FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC LIMIT 1`,
    [accountId, threadId],
  );
  if (!latest || latest.msg_id !== msgId) return;
  const lastMessage = tr('↩ Tin nhắn đã thu hồi');
  db.run(
    `UPDATE contacts SET last_message = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}' AND last_message_time <= ?`,
    [lastMessage, accountId, threadId, Number(latest.timestamp) || 0],
  );
  safeEmit('event:contactPreview', { zaloId: accountId, contactId: threadId, lastMessage });
}

/** A removal that names no message is looked for among this many newest messages (the event comes right after the click). */
const REACTION_LOOK_BACK = 1_000;

/** reaction / reactionDelete. A removal may carry only the reaction log id: matched against the stored ids. */
export function applyIgReaction(
  db: IgDb, accountId: string, remove: boolean,
  d: { threadId?: string; messageId?: string; senderId?: string; emoji?: string; reactionId?: string },
): boolean {
  const threadId = String(d?.threadId || '');
  let msgId = String(d?.messageId || '');
  let userId = String(d?.senderId || '');
  const reactionId = String(d?.reactionId || '');
  let row = findRow(db, accountId, threadId, msgId);
  if (!row && remove && reactionId) {
    row = db.queryOne<Row>(
      `SELECT id, msg_id, thread_id, content, msg_type, sender_id, timestamp, attachments, reactions, edit_history,
              recalled_content, recalled_msg_type
       FROM (SELECT * FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC LIMIT ?)
       WHERE instr(reactions, ?) > 0 ORDER BY timestamp DESC LIMIT 1`,
      [accountId, threadId, REACTION_LOOK_BACK, JSON.stringify(reactionId)],
    ) ?? null;
    if (row) msgId = row.msg_id;
  }
  if (!row) return false;
  const json = parseIgReactions(row.reactions);
  if (!userId && reactionId) userId = json.reactionIds?.[reactionId] || '';
  if (!userId) return false;
  const before = JSON.stringify(json);
  // Mine lives under the account id (Instagram's echo names me by my Instagram id); rows saved before that move over too.
  const selfId = igSelfId(db, accountId);
  if (selfId && userId === selfId) userId = accountId;
  if (userId === accountId) ownIgReactionKey(json, selfId, accountId);
  setIgReaction(json, userId, remove ? '' : String(d.emoji || ''), reactionId || undefined);
  const after = JSON.stringify(json);
  if (after === before) return false;
  db.run(`UPDATE messages SET reactions = ? WHERE id = ?`, [after, row.id]);
  safeEmit('event:telegramReaction', { zaloId: accountId, threadId, msgId, reactions: json, channel: IG });
  return true;
}

export function applyIgPinMessage(db: IgDb, accountId: string, d: { threadId?: string; messageId?: string; pinned?: boolean }): boolean {
  const threadId = String(d?.threadId || '');
  const msgId = String(d?.messageId || '');
  if (!threadId || !msgId) return false;
  let changed = 0;
  if (d.pinned) {
    const row = findRow(db, accountId, threadId, msgId);
    if (!row) return false;
    let previewImage = '';
    try {
      const atts = JSON.parse(row.attachments || '[]');
      previewImage = String(atts.find((a: any) => a?.url && (a.type === 'image' || a.type === 'ig.share'))?.url || '');
    } catch { /* empty */ }
    changed = db.runChanges(
      `INSERT OR IGNORE INTO pinned_messages (owner_zalo_id, thread_id, msg_id, msg_type, content, preview_text, preview_image,
         sender_id, sender_name, timestamp, pinned_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
      [accountId, threadId, msgId, row.msg_type, row.content, row.content.slice(0, 200), previewImage, row.sender_id,
        Number(row.timestamp) || 0, igDeps().now()],
    );
  } else {
    changed = db.runChanges(`DELETE FROM pinned_messages WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ?`, [accountId, threadId, msgId]);
  }
  if (changed > 0) safeEmit('event:pinsUpdated', { zaloId: accountId, threadId });
  return changed > 0;
}
