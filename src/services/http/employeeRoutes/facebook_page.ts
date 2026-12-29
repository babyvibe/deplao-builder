/** Employee-mode routes of the Facebook Page IPC handlers (electron/ipc/facebookPage/*): every 'fbp:*' handler is listed here. */

import { BOSS_ONLY, CHAT, PROXY_MEDIUM_TIMEOUT_MS, PROXY_SLOW_TIMEOUT_MS, proxy, type EmployeeChannelSpec } from './shared';

export const FBP_CHANNEL_ROUTES: Readonly<Record<string, EmployeeChannelSpec>> = Object.freeze({
  // Adding and connecting Pages: Boss holds the Messenger session they are opened with.
  'fbp:listPages': BOSS_ONLY,
  'fbp:checkPage': BOSS_ONLY,
  'fbp:addPages': BOSS_ONLY,
  'fbp:getStatus': BOSS_ONLY,
  'fbp:connect': BOSS_ONLY,
  'fbp:disconnect': BOSS_ONLY,

  // ── Sending: Boss holds the line, the employee is recorded as the sender ─────────────────────────────────
  'fbp:sendText': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:sendMedia': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }), // filePath is uploaded to Boss first
  'fbp:sendAlbum': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }), // filePaths (list) are uploaded to Boss first
  'fbp:sendVoice': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),

  // ── A message, a chat, a customer ───────────────────────────────────────
  'fbp:react': proxy(),
  'fbp:markRead': proxy(),
  'fbp:openThread': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:loadMoreHistory': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:downloadMedia': proxy(CHAT, { timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'fbp:refreshMedia': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:getProfile': proxy(),
  'fbp:customerCard': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:messageSource': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:chatSource': proxy(),

  // ── Posts and comments: whatever is written here is public, except the private message ─────────────────────
  'fbp:listPosts': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:openPost': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:postDetails': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:moreComments': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:loadAnswers': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:threadPost': proxy(),
  'fbp:customerThreads': proxy(),
  'fbp:markPostRead': proxy(),
  'fbp:commentOnPost': proxy(CHAT, { timeoutMs: PROXY_SLOW_TIMEOUT_MS }), // in no conversation: nobody is recorded as its sender
  'fbp:answerComment': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }), // filePath is uploaded to Boss first
  'fbp:editComment': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:deleteComment': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:hideComment': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:reactToComment': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:replyPrivately': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fbp:getCommentSettings': BOSS_ONLY, // whether a Page takes comments is an account setting
  'fbp:setCommentSettings': BOSS_ONLY,

  'fbp:startHistorySync': BOSS_ONLY, // "Tải tin nhắn cũ": the run belongs to the Boss machine (progress via event:historySync)
  'fbp:cancelHistorySync': BOSS_ONLY,
  'fbp:getHistorySyncStatus': BOSS_ONLY,
});
