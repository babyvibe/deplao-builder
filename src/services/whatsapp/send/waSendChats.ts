/**
 * WhatsApp chat-level actions: read state, archive / pin / mute, star, delete chat, history, media download, number
 * check, user info, blocklist, privacy, profile.
 *
 * Delete chat follows the rule of the other channels: local by default; the WhatsApp copy is deleted only when the user
 * ticks it (and then the Deplao copy stays unless they also ask for it).
 */
import { tr } from '../../../shared/i18n';
import { normalizeWaJid, waConversationId, waPhoneJid, waThreadType } from '../../../shared/whatsapp/jid';
import { openWaDb } from '../contacts/waIdentity';
import { upsertConversation, upsertPerson } from '../contacts/waContacts';
import { normalizeWaDialInput, WA_MIN_DIAL_DIGITS } from '../contacts/waPhoneInput';
import { findWaMessage } from '../ingest/waMessages';
import { waDeps } from '../ingest/waIngestDeps';
import { downloadWaMessageMedia, loadWaMoreHistory, markWaChatRead } from '../ingest';
import { forgetWaMediaRetry, isWaMediaExpired, isWaMediaRetryPending } from '../media/waMedia';
import { handleChatState } from '../read/waRead';
import { historySyncBridgeActions } from '../../chat/history/historyRangeSyncActions';
import { whatsappHistoryDriverFor } from '../history/waRangeSync';
import { QUERY_TIMEOUT_MS, SEND_TIMEOUT_MS, bridge, chatJid, messageRef, requireAccount, type WaChatPayload } from './waSendCore';

const nowOf = (): number => waDeps().now();

/** The newest stored message of a chat as a MessageRef (app state patches use it as the range end). */
function lastMessageRef(accountId: string, threadId: string): Record<string, any> | undefined {
  const db = openWaDb();
  const row = db?.queryOne<{ msg_id: string }>(
    `SELECT msg_id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'whatsapp' AND msg_id NOT LIKE 'wa_sys_%'
     ORDER BY timestamp DESC LIMIT 1`, [accountId, threadId]);
  return row ? messageRef(accountId, threadId, row.msg_id) : undefined;
}

// ─── Read state ───────────────────────────────────────────────────────────

/** Sends the read receipts of the unread incoming messages (the renderer decides when: chat on screen, user present). */
export async function markRead(p: WaChatPayload) {
  const accountId = requireAccount(p.accountId);
  const count = await markWaChatRead(accountId, String(p.threadId));
  return { count };
}

export async function markUnread(p: WaChatPayload & { unread?: boolean }) {
  const accountId = requireAccount(p.accountId);
  const unread = p.unread !== false;
  const lastMessage = lastMessageRef(accountId, p.threadId);
  await bridge(accountId, 'markChatUnread', { chat: chatJid(p.threadId), unread, ...(lastMessage ? { lastMessage } : {}) });
  handleChatState(accountId, { chat: chatJid(p.threadId), action: 'read', read: !unread, timestamp: nowOf() });
  return {};
}

// ─── Chat settings (phone app state, echoed back as chatState) ─────────────

export async function archiveChat(p: WaChatPayload & { archive?: boolean }) {
  const accountId = requireAccount(p.accountId);
  const archive = p.archive !== false;
  const lastMessage = lastMessageRef(accountId, p.threadId);
  await bridge(accountId, 'archiveChat', { chat: chatJid(p.threadId), archive, ...(lastMessage ? { lastMessage } : {}) });
  handleChatState(accountId, { chat: chatJid(p.threadId), action: 'archive', archived: archive, timestamp: nowOf() });
  return {};
}

export async function pinChat(p: WaChatPayload & { pin?: boolean }) {
  const accountId = requireAccount(p.accountId);
  const pin = p.pin !== false;
  await bridge(accountId, 'pinChat', { chat: chatJid(p.threadId), pin });
  handleChatState(accountId, { chat: chatJid(p.threadId), action: 'pin', pinned: pin, timestamp: nowOf() });
  return {};
}

/** durationSec / until absent = forever. Result mutedUntil: unix ms, -1 forever, 0 unmuted. */
export async function muteChat(p: WaChatPayload & { mute?: boolean; durationSec?: number; until?: number }) {
  const accountId = requireAccount(p.accountId);
  const mute = p.mute !== false;
  const res = await bridge<{ mutedUntil?: number }>(accountId, 'muteChat', {
    chat: chatJid(p.threadId), mute,
    ...(mute && p.durationSec ? { durationSec: p.durationSec } : {}), ...(mute && p.until ? { until: p.until } : {}),
  });
  const mutedUntil = Number(res?.mutedUntil ?? (mute ? -1 : 0));
  handleChatState(accountId, { chat: chatJid(p.threadId), action: 'mute', mutedUntil, timestamp: nowOf() });
  return { mutedUntil };
}

export async function starMessage(p: WaChatPayload & { msgId: string; starred?: boolean; senderId?: string; fromMe?: boolean }) {
  const accountId = requireAccount(p.accountId);
  const starred = p.starred !== false;
  const target = messageRef(accountId, p.threadId, p);
  await bridge(accountId, 'starMessage', { target, starred });
  handleChatState(accountId, { chat: target.chat, action: 'star', starred, messageId: String(p.msgId), timestamp: nowOf() });
  return {};
}

export interface DeleteChatPayload extends WaChatPayload {
  /** Also delete the chat on WhatsApp (the phone). Off by default. */
  deleteOnWhatsApp?: boolean;
  deleteMedia?: boolean;
  /** Delete the Deplao copy. Default: yes when WhatsApp is untouched, no when it is deleted there. */
  deleteLocal?: boolean;
}

export async function deleteChat(p: DeleteChatPayload) {
  const accountId = requireAccount(p.accountId);
  const threadId = String(p.threadId || '');
  if (!threadId) throw new Error(tr('Thiếu cuộc trò chuyện'));
  if (p.deleteOnWhatsApp) {
    const lastMessage = lastMessageRef(accountId, threadId);
    await bridge(accountId, 'deleteChat', { chat: chatJid(threadId), ...(lastMessage ? { lastMessage } : {}), ...(p.deleteMedia ? { deleteMedia: true } : {}) });
  }
  const deleteLocal = p.deleteLocal ?? !p.deleteOnWhatsApp;
  if (deleteLocal) {
    const db = openWaDb();
    db?.run(`DELETE FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'whatsapp'`, [accountId, threadId]);
    db?.run(`DELETE FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'whatsapp'`, [accountId, threadId]);
  }
  return { deletedOnWhatsApp: !!p.deleteOnWhatsApp, deletedLocal: deleteLocal };
}

// ─── History and media ────────────────────────────────────────────────────

/** Asks the phone for older messages; they arrive later as a history batch (the phone must be online). */
export async function loadMoreHistory(p: WaChatPayload & { count?: number }) {
  const accountId = requireAccount(p.accountId);
  const res = await loadWaMoreHistory(accountId, String(p.threadId), p.count);
  return { requested: res.requested, ...(res.requestId ? { requestId: res.requestId } : {}), ...(res.end ? { end: true } : {}) };
}

/** "Tải tin nhắn cũ" over a time range: chat by chat from the phone (Boss only; progress via event:historySync). */
export const { startHistorySync, cancelHistorySync, getHistorySyncStatus } = historySyncBridgeActions(whatsappHistoryDriverFor);

/** Downloads one media item of a stored message; returns its local path. */
export async function downloadMedia(p: WaChatPayload & { msgId: string; index?: number; retry?: boolean }) {
  const accountId = requireAccount(p.accountId);
  const threadId = String(p.threadId);
  const msgId = String(p.msgId);
  // "Thử tải lại" on media marked expired: ask the phone once more
  if (p.retry) forgetWaMediaRetry(accountId, threadId, msgId);
  const file = await downloadWaMessageMedia(accountId, threadId, msgId, p.index);
  if (!file && isWaMediaRetryPending(accountId, threadId, msgId)) {
    // The server no longer has it and the phone was asked to upload it again: the file comes later (event:localPath)
    const err: any = new Error(tr('Đang lấy lại tệp từ điện thoại, hãy giữ điện thoại có mạng'));
    err.code = 'MEDIA_RETRY_PENDING';
    throw err;
  }
  if (!file) {
    const err: any = new Error(tr('Không tải được tệp. Có thể tệp đã hết hạn trên WhatsApp.'));
    if (isWaMediaExpired(accountId, threadId, msgId)) err.code = 'NOT_FOUND';
    throw err;
  }
  return { localPath: file, path: file };
}

// ─── Numbers, people ──────────────────────────────────────────────────────

/** Checks numbers before a campaign or a new chat. */
export async function isOnWhatsApp(p: { accountId: string; phones: string[] }) {
  const accountId = requireAccount(p.accountId);
  const phones = [...new Set((p.phones || []).map((x) => String(x).trim()).filter(Boolean))].slice(0, 100);
  if (!phones.length) return { results: [] };
  const res = await bridge<{ results: any[] }>(accountId, 'isOnWhatsApp', { phones }, QUERY_TIMEOUT_MS);
  return { results: res?.results || [] };
}

/**
 * Opens a chat with a number (or a known JID): checks that the number is on WhatsApp, then creates / refreshes the shared
 * conversation row so the chat can be opened and written to. The first sendText creates the chat on WhatsApp.
 */
export async function startChat(p: { accountId: string; phone?: string; jid?: string }) {
  const accountId = requireAccount(p.accountId);
  const jid = normalizeWaJid(p.jid);
  let phoneJid = jid && waThreadType(jid) === 0 ? jid : '';
  let lid = '';
  let verifiedName = '';
  if (!phoneJid) {
    const digits = normalizeWaDialInput(p.phone);
    if (digits.length < WA_MIN_DIAL_DIGITS) throw new Error(tr('Số điện thoại không hợp lệ'));
    const res = await bridge<{ results: any[] }>(accountId, 'isOnWhatsApp', { phones: [digits] }, QUERY_TIMEOUT_MS);
    const hit = (res?.results || []).find((r) => r?.isIn) || null;
    if (!hit) throw new Error(tr('Số này chưa dùng WhatsApp'));
    phoneJid = normalizeWaJid(hit.jid) || waPhoneJid(hit.phone || digits);
    lid = hit.lid ? String(hit.lid) : '';
    verifiedName = String(hit.verifiedName || '');
    upsertPerson(accountId, waConversationId(phoneJid, lid), { phone: digits, ...(verifiedName ? { businessName: verifiedName } : {}) });
  }
  const threadId = waConversationId(phoneJid, lid);
  if (!threadId) throw new Error(tr('Số điện thoại không hợp lệ'));
  upsertConversation(accountId, threadId, verifiedName ? { name: verifiedName } : {});
  const row = openWaDb()?.queryOne<{ display_name: string; avatar_url: string }>(
    `SELECT display_name, avatar_url FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId]);
  return { threadId, jid: phoneJid, displayName: row?.display_name || '', avatarUrl: row?.avatar_url || '' };
}

export async function getUserInfo(p: { accountId: string; jids: string[] }) {
  const accountId = requireAccount(p.accountId);
  const jids = [...new Set((p.jids || []).map((j) => normalizeWaJid(j) || waPhoneJid(j)).filter(Boolean))].slice(0, 100);
  const res = await bridge<{ users: any[] }>(accountId, 'getUserInfo', { jids });
  return { users: res?.users || [] };
}

export async function blockUser(p: { accountId: string; userId?: string; jid?: string; block?: boolean }) {
  const accountId = requireAccount(p.accountId);
  const res = await bridge<{ jids?: string[] }>(accountId, 'blockUser', { jid: chatJid(p.userId ?? p.jid), block: p.block !== false });
  return { jids: res?.jids || [] };
}

export async function unblockUser(p: { accountId: string; userId?: string; jid?: string }) {
  return blockUser({ ...p, block: false });
}

export async function getBlocklist(p: { accountId: string }) {
  const res = await bridge<{ jids?: string[] }>(requireAccount(p.accountId), 'getBlocklist', {});
  return { jids: res?.jids || [] };
}

export async function getPrivacy(p: { accountId: string; refresh?: boolean }) {
  const res = await bridge<{ settings?: any }>(requireAccount(p.accountId), 'getPrivacy', { ...(p.refresh ? { refresh: true } : {}) });
  return { settings: res?.settings || {} };
}

export async function setPrivacy(p: { accountId: string; setting: string; value: string }) {
  if (!p.setting) throw new Error(tr('Thiếu thiết lập quyền riêng tư'));
  const res = await bridge<{ settings?: any }>(requireAccount(p.accountId), 'setPrivacy', { setting: p.setting, value: p.value }, SEND_TIMEOUT_MS);
  return { settings: res?.settings || {} };
}

/** Profile name shown to others (1-25 characters). */
export async function setPushName(p: { accountId: string; name: string }) {
  const name = String(p.name || '').trim();
  if (!name || name.length > 25) throw new Error(tr('Tên hiển thị dài từ 1 đến 25 ký tự'));
  const res = await bridge<{ pushName?: string }>(requireAccount(p.accountId), 'setPushName', { name });
  return { pushName: res?.pushName || name };
}

export async function rejectCall(p: { accountId: string; from: string; callId: string }) {
  await bridge(requireAccount(p.accountId), 'rejectCall', { from: chatJid(p.from), callId: String(p.callId || '') });
  return {};
}

/** The stored message exists (used by the adapter before a quote / react). */
export function hasStoredMessage(accountId: string, threadId: string, msgId: string): boolean {
  const db = openWaDb();
  return !!(db && findWaMessage(db, accountId, threadId, msgId));
}
