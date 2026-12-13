/** Employee-mode routes of the Facebook IPC handlers (electron/ipc/facebook/facebookIpc.ts). */

import { BOSS_ONLY, CHAT, FRIENDS_OR_CHAT, LOCAL, PROXY_MEDIUM_TIMEOUT_MS, PROXY_SLOW_TIMEOUT_MS, proxy, type EmployeeChannelSpec } from './shared';

export const FACEBOOK_CHANNEL_ROUTES: Readonly<Record<string, EmployeeChannelSpec>> = Object.freeze({
  // ── Accounts / login / session: Boss only ─────────────────────────────
  'fb:startMessengerLiteLogin': BOSS_ONLY,
  'fb:submitMessengerLiteLogin': BOSS_ONLY,
  'fb:waitMessengerLiteLogin': BOSS_ONLY,
  'fb:backMessengerLiteLogin': BOSS_ONLY,
  'fb:runMessengerLiteWebStep': BOSS_ONLY,
  'fb:removeAccount': BOSS_ONLY,
  'fb:refreshProfile': BOSS_ONLY, // account name / avatar (the account card on Boss)
  'fb:getAccounts': BOSS_ONLY, // fb_accounts record with cookies: employees get the account list through the snapshot
  'fb:connect': BOSS_ONLY,
  'fb:disconnect': BOSS_ONLY,
  'fb:checkHealth': BOSS_ONLY, // status: snapshot (listener_active) + fb:onConnectionStatus relay
  'fb:getE2EEStatus': BOSS_ONLY,
  'fb:toggleE2EE': BOSS_ONLY,
  'fb:createNote': BOSS_ONLY, // A Messenger Note = posted to the account profile, not a conversation action
  // ── Local ──────────────────────────────────────────────────────────────
  'fb:cancelMessengerLiteLogin': LOCAL, // cancel this machine's login window (an employee cannot open one, so there is nothing to cancel)
  // ── Sending messages ─────────────────────────────────────────────────────
  'fb:sendMessage': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fb:sendE2EEMessage': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fb:sendAttachment': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'fb:sendAttachments': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  // ── Messages / conversations ────────────────────────────────────────────
  'fb:unsendMessage': proxy(),
  'fb:addReaction': proxy(),
  'fb:editMessage': proxy(),
  'fb:forwardMessage': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fb:pinMessage': proxy(),
  'fb:unpinMessage': proxy(),
  'fb:createPoll': proxy(),
  'fb:votePoll': proxy(),
  'fb:markAsRead': proxy(),
  'fb:sendSeen': proxy(),
  'fb:sendTyping': proxy(),
  'fb:setViewingChat': proxy(), // the account's encrypted-chat presence on Boss follows the chat the employee shows
  'fb:changeThreadName': proxy(),
  'fb:changeThreadEmoji': proxy(),
  'fb:changeThreadTheme': proxy(),
  'fb:changeNickname': proxy(),
  // ── Groups ────────────────────────────────────────────────────────────
  'fb:createGroup': proxy(),
  'fb:addGroupAdmin': proxy(),
  'fb:removeGroupAdmin': proxy(),
  'fb:changeApprovalMode': proxy(),
  'fb:approvePendingMember': proxy(),
  'fb:getGroupLink': proxy(),
  'fb:setGroupLink': proxy(),
  'fb:addGroupMembers': proxy(),
  'fb:refreshGroupInfo': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fb:removeGroupMember': proxy(),
  'fb:leaveGroup': proxy(),
  'fb:setGroupPhoto': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  // ── People, conversations, polls, media ────────────────────────────────
  'fb:searchPeople': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fb:startChat': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fb:setThreadMute': proxy(),
  'fb:deleteThread': proxy(),
  'fb:acceptMessageRequest': proxy(),
  'fb:deleteMessageForMe': proxy(),
  'fb:votePollInThread': proxy(),
  'fb:sendSticker': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fb:getRecentStickers': proxy(),
  // The Messenger PIN unlocks the account's secure history on the Boss machine only (a PIN never travels to Boss)
  'fb:unlockEncryptedHistory': BOSS_ONLY,
  'fb:getEncryptedHistoryStatus': proxy(),
  'fb:repairMessageMedia': proxy(CHAT, { timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'fb:resolveSharedVideo': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  // ── Blocking users ─────────────────────────────────────────────────────
  'fb:blockUser': proxy(FRIENDS_OR_CHAT),
  'fb:unblockUser': proxy(FRIENDS_OR_CHAT),
  // ── Reads that need a session / Boss DB ─────────────────────────────────
  'fb:getThreads': proxy(CHAT, { timeoutMs: PROXY_SLOW_TIMEOUT_MS }), // forceRefresh = re-sync (TopBar)
  'fb:getMessages': proxy(),
  'fb:fetchThreadMessages': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'fb:fetchOlderMessages': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }), // scroll up: one page of history through Boss's bridge
  'fb:startHistorySync': BOSS_ONLY, // sync the whole account in the background on the Boss machine (like syncing from the Zalo phone)
  'fb:cancelHistorySync': BOSS_ONLY,
  'fb:getHistorySyncStatus': BOSS_ONLY,
  'fb:getUserInfoFacebook': proxy(),
  'fb:getUserInfoFacebookHtml': proxy(), // old name of fb:getUserInfoFacebook (old renderer version)
  'fb:refreshContactAvatar': proxy(),
  'fb:refreshAccountAvatar': proxy(), // the account picture failed to load on the employee machine: Boss renews the link
});
