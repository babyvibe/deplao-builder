/**
 * Instagram chat-level actions: read state, message requests, delete chat, pin / mute, block, search + start a chat,
 * groups (create, title, picture, members, admins, leave), history and media.
 *
 * Delete chat follows the rule of the other channels: local by default; the Instagram copy is deleted only when the user
 * ticks it (and then the Deplao copy stays unless they also ask for it).
 */
import { tr } from '../../../shared/i18n';
import { BridgeError } from '../../bridges/BridgeError';
import type { IgParticipant, IgThread } from '../../../models/instagram';
import { IG, igDeps, safeEmit } from '../ingest/igIngestDeps';
import { applyIgPin, applyIgThread, applyIgThreadDelete, applyIgThreadFolder, applyIgThreadMute } from '../contacts/igConversations';
import { refreshIgPersonProfile, upsertIgPeople } from '../contacts/igPeople';
import { markIgThreadRead } from '../read/igReadState';
import { loadOlderIgMessages } from '../history/igHistory';
import { instagramHistoryDriverFor } from '../history/igRangeSync';
import { historySyncBridgeActions } from '../../chat/history/historyRangeSyncActions';
import { downloadIgAttachment, fetchIgShareMedia, isIgMediaExpired, refreshIgAttachmentUrl } from '../media/igMedia';
import {
  IG_MAX_GROUP_TITLE, QUERY_TIMEOUT_MS, SEND_TIMEOUT_MS, UPLOAD_TIMEOUT_MS, bridge, charLength, igDb, paced, requireAccount, requireThread,
  type IgAccountPayload, type IgChatPayload,
} from './igSendCore';

// ─── Read state, requests ─────────────────────────────────────────────────

/** Unread 0 in Deplao, then Instagram's mark read (the renderer decides when: chat on screen, user present). */
export async function markRead(p: IgChatPayload) {
  const res = await markIgThreadRead(requireAccount(p.accountId), requireThread(p.threadId));
  if (!res.success) throw new BridgeError('NETWORK', res.error || tr('Không đánh dấu đã đọc được'));
  return {};
}

/** Message request -> inbox. */
export async function acceptRequest(p: IgChatPayload) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const res = await paced(accountId, () => bridge<{ folder?: string }>(accountId, 'acceptRequest', { threadId }));
  applyIgThreadFolder(igDb(), accountId, threadId, res?.folder || 'inbox');
  return { folder: res?.folder || 'inbox' };
}

// ─── Chat settings ────────────────────────────────────────────────────────

export async function pinChat(p: IgChatPayload & { pin?: boolean; pinned?: boolean }) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const pinned = (p.pinned ?? p.pin) !== false;
  await bridge(accountId, 'pinChat', { threadId, pinned });
  applyIgPin(igDb(), accountId, threadId, pinned);
  return {};
}

/** `until` (unix ms) or `durationSec`; neither = forever. Result mutedUntil: unix ms, -1 forever, 0 unmuted. */
export async function muteChat(p: IgChatPayload & { mute?: boolean; durationSec?: number; until?: number }) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const mute = p.mute !== false;
  const until = Number(p.until) || 0;
  const durationSec = Number(p.durationSec) || 0;
  const mutedUntil = !mute ? 0 : until > igDeps().now() ? until : durationSec > 0 ? igDeps().now() + durationSec * 1000 : -1;
  await bridge(accountId, 'muteChat', { threadId, mutedUntil });
  applyIgThreadMute(igDb(), accountId, threadId, mutedUntil);
  return { mutedUntil };
}

export interface DeleteChatPayload extends IgChatPayload {
  /** Also delete the chat on Instagram. Off by default. */
  deleteOnInstagram?: boolean;
  /** With the Instagram delete: future requests from this person go to spam. */
  markSpam?: boolean;
  /** Delete the Deplao copy. Default: yes when Instagram is untouched, no when it is deleted there. */
  deleteLocal?: boolean;
}

export async function deleteChat(p: DeleteChatPayload) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const db = igDb();
  if (p.deleteOnInstagram) {
    await paced(accountId, () => bridge(accountId, 'deleteChat', { threadId, ...(p.markSpam ? { markSpam: true } : {}) }));
  }
  const deleteLocal = p.deleteLocal ?? !p.deleteOnInstagram;
  if (deleteLocal) {
    db.run(`DELETE FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = '${IG}'`, [accountId, threadId]);
    db.run(`DELETE FROM pinned_messages WHERE owner_zalo_id = ? AND thread_id = ?`, [accountId, threadId]);
    db.run(`DELETE FROM local_pinned_conversations WHERE owner_zalo_id = ? AND thread_id = ?`, [accountId, threadId]);
    db.run(`DELETE FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}'`, [accountId, threadId]);
  }
  if (p.deleteOnInstagram) applyIgThreadDelete(db, accountId, threadId);
  return { deletedOnInstagram: !!p.deleteOnInstagram, deletedLocal: deleteLocal };
}

// ─── People ───────────────────────────────────────────────────────────────

/** `userId` = FB id (the thread key of a DM); `igid` skips the bridge's id lookup. */
export async function blockUser(p: IgAccountPayload & { userId?: string; igid?: string; blocked?: boolean; block?: boolean }) {
  const accountId = requireAccount(p.accountId);
  const userId = String(p.userId ?? '').trim();
  const igid = String(p.igid ?? '').trim();
  if (!userId && !igid) throw new BridgeError('BAD_REQUEST', tr('Thiếu người dùng'));
  await paced(accountId, () => bridge(accountId, 'blockUser', {
    ...(userId ? { userId } : {}), ...(igid ? { igid } : {}), blocked: (p.blocked ?? p.block) !== false,
  }));
  return {};
}

export function unblockUser(p: IgAccountPayload & { userId?: string; igid?: string }) {
  return blockUser({ ...p, blocked: false });
}

/** Profile of a person (name, username, picture), refreshed from Instagram and stored. */
export async function getProfile(p: IgAccountPayload & { userId?: string; personId?: string }) {
  const accountId = requireAccount(p.accountId);
  const id = String(p.userId ?? p.personId ?? '').trim();
  if (!id) throw new BridgeError('BAD_REQUEST', tr('Thiếu người dùng'));
  igDb();
  return { person: await refreshIgPersonProfile(accountId, id) };
}

/** Only people who can be messaged. The result fills the profile cache (names, pictures) used by groups and mentions. */
export async function searchUsers(p: IgAccountPayload & { query: string }) {
  const accountId = requireAccount(p.accountId);
  const query = String(p.query ?? '').trim().replace(/^@/, '');
  if (!query) return { users: [] as IgParticipant[] };
  if (charLength(query) > 100) throw new BridgeError('BAD_REQUEST', tr('Từ khoá tìm kiếm tối đa 100 ký tự'));
  const res = await bridge<{ users?: IgParticipant[] }>(accountId, 'searchUsers', { query }, QUERY_TIMEOUT_MS);
  const users = res?.users || [];
  try { upsertIgPeople(igDb(), accountId, users); } catch { /* the list itself is what the caller needs */ }
  return { users };
}

/**
 * Opens a chat with a person (FB id or exact username). A new DM has no conversation on Instagram yet: `threadId` is the
 * person's FB id and the first sendText creates the chat.
 */
export async function startChat(p: IgAccountPayload & { userId?: string; username?: string }) {
  const accountId = requireAccount(p.accountId);
  const userId = String(p.userId ?? '').trim();
  const username = String(p.username ?? '').trim().replace(/^@/, '');
  if (!userId && !username) throw new BridgeError('BAD_REQUEST', tr('Thiếu người dùng'));
  const res = await bridge<{ thread?: IgThread }>(accountId, 'startChat', { ...(userId ? { userId } : {}), ...(username ? { username } : {}) }, QUERY_TIMEOUT_MS);
  const thread = res?.thread;
  if (!thread?.threadId) throw new BridgeError('NOT_FOUND', tr('Không tìm thấy người dùng Instagram này'));
  applyIgThread(igDb(), accountId, thread, { freshUnread: true });
  return { threadId: String(thread.threadId), thread };
}

// ─── Groups ───────────────────────────────────────────────────────────────

function userIdsOf(list: unknown, min = 1): string[] {
  const ids = [...new Set((Array.isArray(list) ? list : []).map((x) => String(x ?? '').trim()).filter(Boolean))];
  if (ids.length < min) throw new BridgeError('BAD_REQUEST', tr('Thiếu thành viên'));
  return ids;
}

/** `igids` aligned with `userIds`; kept only when every id has its pair. */
function alignedIgids(igids: unknown, count: number): string[] | undefined {
  return Array.isArray(igids) && igids.length === count ? igids.map((x) => String(x ?? '')) : undefined;
}

export async function createGroup(p: IgAccountPayload & { userIds: string[]; name?: string }) {
  const accountId = requireAccount(p.accountId);
  const userIds = userIdsOf(p.userIds, 2);
  if (userIds.length > 250) throw new BridgeError('BAD_REQUEST', tr('Nhóm Instagram tối đa {{max}} thành viên', { max: 250 }));
  const name = String(p.name ?? '').trim();
  if (charLength(name) > IG_MAX_GROUP_TITLE) throw new BridgeError('BAD_REQUEST', tr('Tên nhóm tối đa {{max}} ký tự', { max: IG_MAX_GROUP_TITLE }));
  const res = await paced(accountId, () => bridge<{ thread?: IgThread }>(accountId, 'createGroup', { userIds, ...(name ? { name } : {}) }, SEND_TIMEOUT_MS));
  const thread = res?.thread;
  if (thread?.threadId) applyIgThread(igDb(), accountId, { ...thread, isGroup: true }, { freshUnread: true });
  return { threadId: thread?.threadId ? String(thread.threadId) : '', thread };
}

export async function updateGroupTitle(p: IgChatPayload & { name: string }) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const name = String(p.name ?? '').trim();
  if (!name) throw new BridgeError('BAD_REQUEST', tr('Tên nhóm trống'));
  if (charLength(name) > IG_MAX_GROUP_TITLE) throw new BridgeError('BAD_REQUEST', tr('Tên nhóm tối đa {{max}} ký tự', { max: IG_MAX_GROUP_TITLE }));
  await paced(accountId, () => bridge(accountId, 'updateGroupTitle', { threadId, name }));
  igDb().run(`UPDATE contacts SET display_name = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}'`, [name, accountId, threadId]);
  safeEmit('event:groupInfoUpdate', { zaloId: accountId, groupId: threadId, name });
  return {};
}

/** JPEG or PNG only; no file removes the picture. */
export async function updateGroupAvatar(p: IgChatPayload & { filePath?: string; photoPath?: string }) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const file = String(p.filePath ?? p.photoPath ?? '').trim();
  await paced(accountId, () => bridge(accountId, 'updateGroupAvatar', { threadId, ...(file ? { path: file } : {}) }, UPLOAD_TIMEOUT_MS));
  return {};
}

export async function addMembers(p: IgChatPayload & { userIds: string[]; igids?: string[] }) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const userIds = userIdsOf(p.userIds);
  const igids = alignedIgids(p.igids, userIds.length);
  await paced(accountId, () => bridge(accountId, 'addMembers', { threadId, userIds, ...(igids ? { igids } : {}) }, SEND_TIMEOUT_MS));
  return {};
}

/** Remove someone else; to leave, use leaveGroup. */
export async function removeMember(p: IgChatPayload & { userId: string; igid?: string }) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const userId = userIdsOf([p.userId])[0];
  const igid = String(p.igid ?? '').trim();
  await paced(accountId, () => bridge(accountId, 'removeMember', { threadId, userId, ...(igid ? { igid } : {}) }));
  return {};
}

export async function updateAdmins(p: IgChatPayload & { userIds: string[]; admin?: boolean; isAdmin?: boolean; igids?: string[] }) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const userIds = userIdsOf(p.userIds);
  const igids = alignedIgids(p.igids, userIds.length);
  await paced(accountId, () => bridge(accountId, 'updateAdmins', {
    threadId, userIds, admin: (p.admin ?? p.isAdmin) !== false, ...(igids ? { igids } : {}),
  }));
  return {};
}

export async function leaveGroup(p: IgChatPayload) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  await paced(accountId, () => bridge(accountId, 'leaveGroup', { threadId }));
  return {};
}

// ─── History and media ────────────────────────────────────────────────────

/** Older messages of a conversation ("Tải thêm tin cũ"). */
export async function loadMoreHistory(p: IgChatPayload & { limit?: number }) {
  const res = await loadOlderIgMessages(requireAccount(p.accountId), requireThread(p.threadId), p.limit);
  return { inserted: res.inserted, hasMore: res.hasMore };
}

/** "Tải tin nhắn cũ" over a time range: inbox, then each conversation page by page (Boss only; progress via event:historySync). */
export const { startHistorySync, cancelHistorySync, getHistorySyncStatus } = historySyncBridgeActions(instagramHistoryDriverFor);

export interface MediaPayload extends IgChatPayload { msgId: string; index?: number }

/** Downloads one media item of a stored message; returns its local (relative) path. NOT_FOUND = gone for good, NETWORK = worth another try. */
export async function downloadMedia(p: MediaPayload) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const msgId = String(p.msgId);
  const file = await downloadIgAttachment(accountId, threadId, msgId, p.index ?? 0);
  if (!file) {
    throw new BridgeError(isIgMediaExpired(accountId, threadId, msgId) ? 'NOT_FOUND' : 'NETWORK',
      tr('Không tải được tệp. Có thể tệp đã hết hạn trên Instagram.'));
  }
  return { localPath: file, path: file };
}

/** New signed link for an expired media URL. */
export async function refreshMedia(p: MediaPayload) {
  const url = await refreshIgAttachmentUrl(requireAccount(p.accountId), requireThread(p.threadId), String(p.msgId), p.index ?? 0);
  if (!url) throw new BridgeError('NOT_FOUND', tr('Tệp đã hết hạn trên Instagram'));
  return { url };
}

/** The video / photos of a shared post, reel or story (played from the downloaded local file). */
export async function fetchShareMedia(p: MediaPayload) {
  const file = await fetchIgShareMedia(requireAccount(p.accountId), requireThread(p.threadId), String(p.msgId), p.index ?? 0);
  if (!file) throw new BridgeError('NOT_FOUND', tr('Không tải được nội dung chia sẻ. Có thể bài đã bị xoá hoặc ở chế độ riêng tư.'));
  return { localPath: file, path: file };
}
