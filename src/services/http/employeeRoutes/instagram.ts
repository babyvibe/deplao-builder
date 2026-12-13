/** Employee-mode routes of the Instagram IPC handlers (electron/ipc/instagram/*): every 'ig:*' handler is listed here. */

import { BOSS_ONLY, CHAT, FRIENDS_OR_CHAT, PROXY_MEDIUM_TIMEOUT_MS, PROXY_SLOW_TIMEOUT_MS, proxy, type EmployeeChannelSpec } from './shared';

export const IG_CHANNEL_ROUTES: Readonly<Record<string, EmployeeChannelSpec>> = Object.freeze({
  // Login, session and account status (electron/ipc/instagram/instagramLoginIpc.ts): Boss manages Instagram accounts.
  'ig:loginStart': BOSS_ONLY,
  'ig:loginSubmit': BOSS_ONLY,
  'ig:loginWait': BOSS_ONLY,
  'ig:loginBack': BOSS_ONLY,
  'ig:loginRunWebStep': BOSS_ONLY,
  'ig:loginCancel': BOSS_ONLY,
  'ig:getStatus': BOSS_ONLY,
  'ig:connect': BOSS_ONLY,
  'ig:disconnect': BOSS_ONLY,

  // ── Sending (instagramChatIpc.ts): Boss runs the bridge, the employee is recorded as the sender ──────────
  'ig:sendText': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'ig:sendMedia': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }), // filePath is uploaded to Boss first
  'ig:sendAlbum': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }), // filePaths (list) are uploaded to Boss first
  'ig:sendVoice': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),

  // ── Actions on a message ────────────────────────────────────────────────
  'ig:react': proxy(),
  'ig:editMessage': proxy(),
  'ig:unsendMessage': proxy(),
  'ig:pinMessage': proxy(),
  'ig:unpinMessage': proxy(),
  'ig:downloadMedia': proxy(CHAT, { timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'ig:refreshMedia': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'ig:fetchShareMedia': proxy(CHAT, { timeoutMs: PROXY_SLOW_TIMEOUT_MS }),

  // ── Conversation state ──────────────────────────────────────────────────
  'ig:sendTyping': proxy(),
  'ig:markRead': proxy(),
  'ig:acceptRequest': proxy(),
  'ig:pinChat': proxy(),
  'ig:muteChat': proxy(),
  'ig:deleteChat': proxy(),
  'ig:loadMoreHistory': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'ig:startHistorySync': BOSS_ONLY, // "Tải tin nhắn cũ": the run belongs to the Boss machine (progress via event:historySync)
  'ig:cancelHistorySync': BOSS_ONLY,
  'ig:getHistorySyncStatus': BOSS_ONLY,

  // ── People ──────────────────────────────────────────────────────────────
  'ig:searchUsers': proxy(FRIENDS_OR_CHAT),
  'ig:startChat': proxy(FRIENDS_OR_CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'ig:getProfile': proxy(FRIENDS_OR_CHAT),
  'ig:blockUser': proxy(FRIENDS_OR_CHAT),
  'ig:unblockUser': proxy(FRIENDS_OR_CHAT),

  // ── Groups ──────────────────────────────────────────────────────────────
  'ig:createGroup': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'ig:updateGroupTitle': proxy(),
  'ig:updateGroupAvatar': proxy(CHAT, { timeoutMs: PROXY_SLOW_TIMEOUT_MS }), // filePath is uploaded to Boss first
  'ig:addMembers': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'ig:removeMember': proxy(),
  'ig:updateAdmins': proxy(),
  'ig:leaveGroup': proxy(),
});
