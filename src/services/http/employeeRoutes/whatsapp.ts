/** Employee-mode routes of the WhatsApp IPC handlers (electron/ipc/whatsapp/*): every 'wa:*' handler is listed here. */

import { BOSS_ONLY, CHAT, FRIENDS_OR_CHAT, PROXY_MEDIUM_TIMEOUT_MS, PROXY_SLOW_TIMEOUT_MS, proxy, type EmployeeChannelSpec } from './shared';

export const WA_CHANNEL_ROUTES: Readonly<Record<string, EmployeeChannelSpec>> = Object.freeze({
  // ── Login / session (whatsappLoginIpc.ts): Boss only ────────────────────
  'wa:loginQR': BOSS_ONLY,
  'wa:loginPhone': BOSS_ONLY,
  'wa:loginPasskey': BOSS_ONLY,
  'wa:loginCancel': BOSS_ONLY,
  'wa:getStatus': BOSS_ONLY, // status: snapshot + relayed event:connected / event:disconnected
  'wa:connect': BOSS_ONLY,

  // ── Sending (whatsappChatIpc.ts): Boss runs the bridge, the employee is recorded as the sender ──────────
  'wa:sendText': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'wa:sendMedia': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }), // filePath is uploaded to Boss first
  'wa:sendAlbum': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }), // filePaths (list) are uploaded to Boss first
  'wa:sendVoice': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'wa:sendSticker': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'wa:sendLocation': proxy(CHAT, { send: true }),
  'wa:sendContact': proxy(CHAT, { send: true }),
  'wa:sendPoll': proxy(CHAT, { send: true }),
  'wa:votePoll': proxy(),
  'wa:forwardMessage': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),

  // ── Actions on a message ────────────────────────────────────────────────
  'wa:react': proxy(),
  'wa:editMessage': proxy(),
  'wa:revokeMessage': proxy(),
  'wa:pinMessage': proxy(),
  'wa:starMessage': proxy(),
  'wa:downloadMedia': proxy(CHAT, { timeoutMs: PROXY_SLOW_TIMEOUT_MS }),

  // ── Conversation state ──────────────────────────────────────────────────
  'wa:sendTyping': proxy(),
  'wa:subscribePresence': proxy(),
  'wa:markRead': proxy(),
  'wa:markUnread': proxy(),
  'wa:archiveChat': proxy(),
  'wa:pinChat': proxy(),
  'wa:muteChat': proxy(),
  'wa:setDisappearing': proxy(),
  'wa:deleteChat': proxy(),
  'wa:loadMoreHistory': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'wa:startHistorySync': BOSS_ONLY, // "Tải tin nhắn cũ": the run belongs to the Boss machine (progress via event:historySync)
  'wa:cancelHistorySync': BOSS_ONLY,
  'wa:getHistorySyncStatus': BOSS_ONLY,

  // ── People, numbers, privacy ────────────────────────────────────────────
  'wa:startChat': proxy(FRIENDS_OR_CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'wa:isOnWhatsApp': proxy(FRIENDS_OR_CHAT),
  'wa:getUserInfo': proxy(FRIENDS_OR_CHAT),
  'wa:blockUser': proxy(FRIENDS_OR_CHAT),
  'wa:unblockUser': proxy(FRIENDS_OR_CHAT),
  'wa:getBlocklist': proxy(FRIENDS_OR_CHAT),
  'wa:getPrivacy': BOSS_ONLY, // account settings
  'wa:setPrivacy': BOSS_ONLY,
  'wa:setPushName': BOSS_ONLY,
  'wa:rejectCall': proxy(),

  // ── Groups and communities ──────────────────────────────────────────────
  'wa:createGroup': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'wa:getGroupInfo': proxy(),
  'wa:getJoinedGroups': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'wa:updateGroup': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }), // photoPath is uploaded to Boss first
  'wa:updateGroupMembers': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'wa:groupInviteLink': proxy(),
  'wa:joinGroup': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'wa:leaveGroup': proxy(),
  'wa:groupRequests': proxy(),
  'wa:getCommunityGroups': proxy(),

  // ── Channels (newsletters) ──────────────────────────────────────────────
  'wa:newsletterList': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'wa:newsletterInfo': proxy(),
  'wa:newsletterFollow': proxy(),
  'wa:newsletterMessages': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'wa:newsletterMarkViewed': proxy(),
});
