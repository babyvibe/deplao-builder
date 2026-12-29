/**
 * Instagram conversations in the shared contacts table (channel 'instagram', contact_id = thread key: the group id, or
 * the other person's FB id for a DM) + the ig_threads side row.
 *
 * - Message requests ("Tin nhắn chờ", folder pending / hidden): is_in_others = 1 + fb_request = 1, the columns the
 *   Messenger requests use (no new column). is_in_others only changes when the folder changes, so a conversation the
 *   user moved to "Khác" by hand stays there. Accepting is the chat layer's action (acceptRequest).
 * - Mute: is_muted + mute_until (Deplao format: 0 = forever). Pin: local_pinned_conversations (the list's pins).
 * - Delete on Instagram: the Deplao copy is kept (delete-local rule); ig_threads.deleted_at only records it.
 */
import type { IgFolder, IgThread } from '../../../models/instagram';
import { IG, igDeps, safeEmit, safeEmitIg, type IgDb } from '../ingest/igIngestDeps';
import { igThreadRow } from '../ingest/igSchema';
import { mapIgMessage, type IgWireMessage } from '../ingest/igMessageMap';
import { igPersonName, upsertIgPeople } from './igPeople';
import { applyIgGroupRoster } from '../groups/igGroups';
import { recordIgPeerRead } from '../read/igReadState';

export function isIgRequestFolder(folder: unknown): boolean {
  return folder === 'pending' || folder === 'hidden';
}

function normFolder(folder: unknown): IgFolder {
  return folder === 'pending' || folder === 'hidden' || folder === 'general' ? folder : 'inbox';
}

export interface ApplyThreadOptions {
  /** The thread's unread count is Instagram's own (mailbox, resync): it replaces the stored count. */
  authoritativeUnread?: boolean;
  /** A new conversation starts at 0 unread (threadResync: the live message that follows adds its own count). */
  freshUnread?: boolean;
}

export interface ApplyThreadResult {
  created: boolean;
  folderChanged: boolean;
}

/** Saves a thread from the mailbox / getThread / threadResync. */
export function applyIgThread(db: IgDb, accountId: string, thread: IgThread & { igChatId?: string }, opts: ApplyThreadOptions = {}): ApplyThreadResult {
  const threadId = String(thread?.threadId || '').trim();
  if (!threadId) return { created: false, folderChanged: false };
  const now = igDeps().now();
  const folder = normFolder(thread.folder);
  const prev = igThreadRow(db, accountId, threadId);
  const isGroup = !!thread.isGroup;
  const prevPinned = Number(db.queryOne<{ pinned: number }>(
    `SELECT pinned FROM ig_threads WHERE owner_zalo_id = ? AND thread_id = ?`, [accountId, threadId],
  )?.pinned) === 1;

  upsertIgPeople(db, accountId, thread.participants);
  const other = !isGroup ? (thread.participants || []).find((p) => !p.isSelf && String(p.id) === threadId) : undefined;
  const name = String(thread.name || '').trim() || igPersonName(other ? { full_name: other.fullName, username: other.username } : null);
  const avatar = String(thread.avatarUrl || other?.avatarUrl || '');

  db.run(
    `INSERT INTO ig_threads (owner_zalo_id, thread_id, ig_thread_id, ig_chat_id, is_group, folder, can_reply, disappearing_sec,
       admin_ids, pinned, muted_until, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_zalo_id, thread_id) DO UPDATE SET
       ig_thread_id = CASE WHEN excluded.ig_thread_id != '' THEN excluded.ig_thread_id ELSE ig_threads.ig_thread_id END,
       ig_chat_id = CASE WHEN excluded.ig_chat_id != '' THEN excluded.ig_chat_id ELSE ig_threads.ig_chat_id END,
       is_group = excluded.is_group, folder = excluded.folder, can_reply = excluded.can_reply,
       disappearing_sec = excluded.disappearing_sec, admin_ids = excluded.admin_ids, pinned = excluded.pinned,
       muted_until = excluded.muted_until, deleted_at = 0, updated_at = excluded.updated_at`,
    [accountId, threadId, String(thread.igThreadId || ''), String(thread.igChatId || ''), isGroup ? 1 : 0, folder,
      thread.canReply === false ? 0 : 1, Number(thread.disappearingSec) || 0, JSON.stringify(thread.adminIds || []),
      thread.pinned ? 1 : 0, Number(thread.mutedUntil) || 0, now],
  );

  const last = thread.lastMessage as IgWireMessage | undefined;
  const lastTime = Math.max(Number(thread.lastActivity) || 0, Number(last?.timestamp) || 0);
  let lastText = '';
  if (last) {
    const mapped = mapIgMessage(last, null, now);
    const senderName = String(last.senderName || '').trim();
    lastText = isGroup && !last.isSelf && senderName && mapped.msgType !== 'system' ? `${senderName}: ${mapped.preview}` : mapped.preview;
  }
  const request = isIgRequestFolder(folder);
  const existing = db.queryOne<{ id: number }>(
    `SELECT id FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId],
  );
  // Marked unread by hand there: the list shows the count, so it is 1 at least
  const unread = opts.freshUnread ? 0 : Math.max(thread.markedUnread ? 1 : 0, Number(thread.unreadCount) || 0);
  if (!existing) {
    db.run(
      `INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, is_friend, contact_type, unread_count,
         last_message, last_message_time, channel, is_in_others, fb_request, marked_unread)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, '${IG}', ?, ?, ?)`,
      [accountId, threadId, name || threadId, avatar, isGroup ? 'group' : 'user', unread, lastText.slice(0, 200), lastTime,
        request ? 1 : 0, request ? 1 : 0, thread.markedUnread ? 1 : 0],
    );
  } else {
    db.run(
      `UPDATE contacts SET
         display_name = CASE WHEN ? != '' THEN ? ELSE display_name END,
         avatar_url = CASE WHEN ? != '' THEN ? ELSE avatar_url END,
         contact_type = ?, channel = '${IG}',
         last_message = CASE WHEN ? > COALESCE(last_message_time, 0) AND ? != '' THEN ? ELSE last_message END,
         last_message_time = CASE WHEN ? > COALESCE(last_message_time, 0) THEN ? ELSE last_message_time END,
         unread_count = CASE WHEN ? = 1 THEN ? ELSE unread_count END,
         marked_unread = CASE WHEN ? >= 0 THEN ? ELSE marked_unread END
       WHERE owner_zalo_id = ? AND contact_id = ?`,
      [name, name, avatar, avatar, isGroup ? 'group' : 'user',
        lastTime, lastText, lastText.slice(0, 200), lastTime, lastTime,
        opts.authoritativeUnread ? 1 : 0, unread,
        thread.markedUnread === undefined && !opts.authoritativeUnread ? -1 : 1, thread.markedUnread ? 1 : 0,
        accountId, threadId],
    );
  }
  const folderChanged = !!prev && isIgRequestFolder(prev.folder) !== request;
  if (folderChanged) setRequestFlags(db, accountId, threadId, request);

  applyIgMute(db, accountId, threadId, Number(thread.mutedUntil) || 0);
  // Only pins Instagram set are undone here: a conversation the user pinned in Deplao stays pinned.
  if (!!thread.pinned !== prevPinned) applyIgPin(db, accountId, threadId, !!thread.pinned, { emit: false });
  if (isGroup) applyIgGroupRoster(db, accountId, threadId, thread.participants || [], thread.adminIds);
  // Read marks of the other participants: "đã xem" ticks on my messages.
  const peerRead = Math.max(0, ...(thread.participants || []).filter((p) => !p.isSelf).map((p) => Number(p.readAt) || 0));
  if (peerRead > 0) recordIgPeerRead(db, accountId, threadId, peerRead);
  return { created: !existing, folderChanged };
}

function setRequestFlags(db: IgDb, accountId: string, threadId: string, request: boolean): void {
  db.run(
    `UPDATE contacts SET fb_request = ?, is_in_others = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}'`,
    [request ? 1 : 0, request ? 1 : 0, accountId, threadId],
  );
}

/** threadFolder event: the conversation moves into / out of the requests. */
export function applyIgThreadFolder(db: IgDb, accountId: string, threadId: string, folderRaw: unknown): boolean {
  const folder = normFolder(folderRaw);
  const prev = igThreadRow(db, accountId, threadId);
  db.run(
    `INSERT INTO ig_threads (owner_zalo_id, thread_id, folder, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(owner_zalo_id, thread_id) DO UPDATE SET folder = excluded.folder, updated_at = excluded.updated_at`,
    [accountId, threadId, folder, igDeps().now()],
  );
  const request = isIgRequestFolder(folder);
  const row = db.queryOne<{ fb_request: number }>(
    `SELECT fb_request FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}'`, [accountId, threadId],
  );
  if (!row) return false;
  const wasRequest = prev ? isIgRequestFolder(prev.folder) : Number(row.fb_request) === 1;
  if (wasRequest === request && Number(row.fb_request) === (request ? 1 : 0)) return false;
  setRequestFlags(db, accountId, threadId, request);
  safeEmit('db:contactFlagsChanged', {
    ownerZaloId: accountId, contactId: threadId, flags: { fb_request: request ? 1 : 0, is_in_others: request ? 1 : 0 },
  });
  safeEmit('db:unreadChanged', { zaloId: accountId, source: 'instagram_folder' });
  safeEmitIg('threadFolder', accountId, { threadId, folder, request });
  return true;
}

/** Mute from Instagram: 0 = no, -1 = forever, else ms. Returns true when the row changed. */
export function applyIgMute(db: IgDb, accountId: string, threadId: string, mutedUntil: number): boolean {
  const now = igDeps().now();
  const muted = mutedUntil === -1 || mutedUntil > now;
  const until = mutedUntil > now ? mutedUntil : 0;
  db.run(`UPDATE ig_threads SET muted_until = ? WHERE owner_zalo_id = ? AND thread_id = ?`, [mutedUntil, accountId, threadId]);
  return db.runChanges(
    `UPDATE contacts SET is_muted = ?, mute_until = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}'
       AND (COALESCE(is_muted, 0) != ? OR COALESCE(mute_until, 0) != ?)`,
    [muted ? 1 : 0, until, accountId, threadId, muted ? 1 : 0, until],
  ) > 0;
}

export function applyIgThreadMute(db: IgDb, accountId: string, threadId: string, mutedUntil: number): void {
  if (!applyIgMute(db, accountId, threadId, mutedUntil)) return;
  const now = igDeps().now();
  const muted = mutedUntil === -1 || mutedUntil > now;
  safeEmit('db:contactFlagsChanged', {
    ownerZaloId: accountId, contactId: threadId, flags: { is_muted: muted ? 1 : 0, mute_until: mutedUntil > now ? mutedUntil : 0 },
  });
}

/** Pinned conversation on Instagram -> pinned in the Deplao list. Returns true when it changed. */
export function applyIgPin(db: IgDb, accountId: string, threadId: string, pinned: boolean, opts: { emit?: boolean } = {}): boolean {
  db.run(`UPDATE ig_threads SET pinned = ? WHERE owner_zalo_id = ? AND thread_id = ?`, [pinned ? 1 : 0, accountId, threadId]);
  const changed = pinned
    ? db.runChanges(
      `INSERT OR IGNORE INTO local_pinned_conversations (owner_zalo_id, thread_id, pinned_at) VALUES (?, ?, ?)`,
      [accountId, threadId, igDeps().now()],
    )
    : db.runChanges(`DELETE FROM local_pinned_conversations WHERE owner_zalo_id = ? AND thread_id = ?`, [accountId, threadId]);
  if (changed > 0 && opts.emit !== false) {
    safeEmit('db:pinnedConversationChanged', { ownerZaloId: accountId, threadId, isPinned: pinned });
    safeEmitIg('threadPin', accountId, { threadId, pinned });
  }
  return changed > 0;
}

/** Conversation deleted on Instagram (other device): Deplao keeps its copy, the thread is only flagged. */
export function applyIgThreadDelete(db: IgDb, accountId: string, threadId: string): void {
  db.run(
    `INSERT INTO ig_threads (owner_zalo_id, thread_id, deleted_at, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(owner_zalo_id, thread_id) DO UPDATE SET deleted_at = excluded.deleted_at, updated_at = excluded.updated_at`,
    [accountId, threadId, igDeps().now(), igDeps().now()],
  );
  safeEmitIg('threadDeleted', accountId, { threadId });
}

/** Thread kind for a message: the stored thread wins; else a message from someone whose id is not the thread is a group. */
export function igThreadIsGroup(db: IgDb, accountId: string, threadId: string, msg?: { senderId?: string; isSelf?: boolean }): boolean {
  const row = igThreadRow(db, accountId, threadId);
  if (row) return Number(row.is_group) === 1;
  const contact = db.queryOne<{ contact_type: string }>(
    `SELECT contact_type FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId],
  );
  if (contact?.contact_type) return contact.contact_type === 'group';
  return !!msg && !msg.isSelf && !!msg.senderId && String(msg.senderId) !== threadId;
}
