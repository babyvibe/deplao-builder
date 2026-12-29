/** Employee-mode routes of the personal Telegram IPC handlers (electron/ipc/telegram/telegramUserIpc.ts). */

import { BOSS_ONLY, CHAT, FRIENDS_OR_CHAT, LOCAL, PROXY_MEDIUM_TIMEOUT_MS, PROXY_SLOW_TIMEOUT_MS, proxy, type EmployeeChannelSpec } from './shared';

export const TELEGRAM_USER_CHANNEL_ROUTES: Readonly<Record<string, EmployeeChannelSpec>> = Object.freeze({
  // ── Login / session: Boss only ─────────────────────────────────────────
  'telegramUser:sendCode': BOSS_ONLY,
  'telegramUser:signIn': BOSS_ONLY,
  'telegramUser:signIn2FA': BOSS_ONLY,
  'telegramUser:startListener': BOSS_ONLY,
  'telegramUser:stopListener': BOSS_ONLY,
  'telegramUser:isConnected': BOSS_ONLY, // status: snapshot + relayed event:connected / event:disconnected
  'telegramUser:getActive': BOSS_ONLY,
  'telegramUser:fetchSelfAvatar': BOSS_ONLY, // account image (the account card on Boss)
  'telegramUser:checkForumForNewGroups': BOSS_ONLY, // background scan of all accounts
  // ── Local ──────────────────────────────────────────────────────────────
  'telegramUser:networkOnline': LOCAL, // this machine's network is back: rebuild only THIS machine's MTProto session (employees have none)
  // The conversation open on this machine → the file-download queue of this machine. An employee machine has no session (it downloads nothing); Boss does not accept
  // so an employee's open conversation does not take priority over Boss; the file an employee asks for is still a "request from the UI" (repairMessageMedia).
  'telegramUser:setDownloadFocus': LOCAL,
  // ── Sending messages ─────────────────────────────────────────────────────
  'telegramUser:sendMessage': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:sendTopicMessage': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:sendFile': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'telegramUser:sendTopicFile': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  // Several photos as one album: `filePaths` are uploaded to Boss first (PROXY_FILE_PATH_LIST_FIELDS); the album's
  // first message (`messageId`) is recorded as sent by the employee, like fb:sendAttachments
  'telegramUser:sendAlbum': proxy(CHAT, { send: true, timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  'telegramUser:sendSticker': proxy(CHAT, { send: true }),
  'telegramUser:sendGif': proxy(CHAT, { send: true }),
  // ── Messages ────────────────────────────────────────────────────────────
  'telegramUser:editMessage': proxy(),
  'telegramUser:deleteMessages': proxy(),
  'telegramUser:forwardMessages': proxy(CHAT, { send: true, timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:pinMessage': proxy(),
  'telegramUser:syncPinnedMessages': proxy(),
  'telegramUser:sendReaction': proxy(),
  'telegramUser:getAvailableReactions': proxy(),
  'telegramUser:getQuickReaction': proxy(),
  'telegramUser:sendTyping': proxy(),
  'telegramUser:readChatHistory': proxy(),
  'telegramUser:readForumTopic': proxy(),
  // ── Conversations ───────────────────────────────────────────────────────
  'telegramUser:setDialogMute': proxy(),
  'telegramUser:setDialogArchived': proxy(),
  'telegramUser:setDialogPin': proxy(),
  'telegramUser:getPinnedDialogs': proxy(), // pinned chats of the main list (read)
  'telegramUser:refreshMessages': proxy(), // Boss runs the background catch-up of the whole account, then replies right away
  'telegramUser:startHistorySync': BOSS_ONLY, // "Tải tin nhắn cũ": the run belongs to the Boss machine (progress via event:historySync)
  'telegramUser:cancelHistorySync': BOSS_ONLY,
  'telegramUser:getHistorySyncStatus': BOSS_ONLY,
  // ── Groups / forum ────────────────────────────────────────────────────
  'telegramUser:getGroupInfo': proxy(),
  'telegramUser:getGroupMembers': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:getGroupAdmins': proxy(CHAT), // the role shown next to the sender's name (read)
  'telegramUser:searchGroupMembers': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }), // the @mention box: search on Telegram + save to Boss's DB
  'telegramUser:getFullChat': proxy(),
  'telegramUser:addChatUser': proxy(),
  'telegramUser:deleteChatUser': proxy(),
  'telegramUser:editChatTitle': proxy(),
  'telegramUser:editChatPhoto': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:editChatAdmin': proxy(),
  'telegramUser:leaveChat': proxy(),
  'telegramUser:exportChatInvite': proxy(),
  'telegramUser:joinGroup': proxy(),
  'telegramUser:createGroup': proxy(),
  'telegramUser:previewJoinLink': proxy(),
  'telegramUser:joinByLink': proxy(),
  'telegramUser:createChannel': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:checkChatUsername': proxy(),
  'telegramUser:setChatUsername': proxy(),
  'telegramUser:getChatSettings': proxy(),
  'telegramUser:editChatAbout': proxy(),
  'telegramUser:revokeInviteLink': proxy(),
  'telegramUser:toggleSignatures': proxy(),
  'telegramUser:getDiscussionGroups': proxy(),
  'telegramUser:setDiscussionGroup': proxy(),
  'telegramUser:setHistoryTtl': proxy(),
  'telegramUser:deleteChat': proxy(),
  'telegramUser:inviteUsers': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  // Group management (settings, links, requests, admins, restricted members, recent actions): same right as the old group settings
  'telegramUser:updateChatSetting': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:getReactionCatalog': proxy(),
  'telegramUser:upgradeGroup': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:getInviteLinks': proxy(),
  'telegramUser:getInviteLinkAdmins': proxy(),
  'telegramUser:saveInviteLink': proxy(),
  'telegramUser:stopInviteLink': proxy(),
  'telegramUser:deleteInviteLink': proxy(),
  'telegramUser:getInviteLinkMembers': proxy(),
  'telegramUser:getJoinRequests': proxy(),
  'telegramUser:reviewJoinRequests': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:getGroupAdminDetails': proxy(),
  'telegramUser:getGroupMemberStatus': proxy(),
  'telegramUser:setAdminRights': proxy(),
  'telegramUser:setMemberRank': proxy(),
  'telegramUser:getRestrictedMembers': proxy(),
  'telegramUser:restrictMember': proxy(),
  'telegramUser:unblockGroupMember': proxy(),
  'telegramUser:deleteMemberMessages': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:getAdminLog': proxy(),
  'telegramUser:transferOwnership': BOSS_ONLY, // needs the account's two-step password
  'telegramUser:getCallHistory': proxy(),
  'telegramUser:declineCall': proxy(),
  'telegramUser:isForum': proxy(),
  'telegramUser:getForumTopics': proxy(),
  'telegramUser:getForumTopicMessages': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:createForumTopic': proxy(),
  'telegramUser:editForumTopic': proxy(),
  // ── Contacts / blocking ──────────────────────────────────────────────────
  'telegramUser:addContact': proxy(FRIENDS_OR_CHAT),
  'telegramUser:getContacts': proxy(FRIENDS_OR_CHAT),
  'telegramUser:deleteContacts': proxy(FRIENDS_OR_CHAT),
  'telegramUser:blockUser': proxy(FRIENDS_OR_CHAT),
  'telegramUser:unblockUser': proxy(FRIENDS_OR_CHAT),
  // ── Reads that need a session / Boss DB ─────────────────────────────────
  'telegramUser:getMessages': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:ensureMessageAvailable': proxy(),
  'telegramUser:hydrateMessageSenders': proxy(),
  'telegramUser:refreshReactions': proxy(),
  'telegramUser:refreshInlineButtons': proxy(),
  'telegramUser:getMessageReactions': proxy(),
  'telegramUser:getMessageReadParticipants': proxy(),
  'telegramUser:repairMessageMedia': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:downloadRichMedia': proxy(CHAT, { timeoutMs: PROXY_SLOW_TIMEOUT_MS }),
  // Comments on channel posts (discussion group) + post statistics
  'telegramUser:getPostDiscussion': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:readPostDiscussion': proxy(),
  'telegramUser:refreshPostStats': proxy(),
  'telegramUser:refreshPollResults': proxy(),
  'telegramUser:votePoll': proxy(),
  'telegramUser:getPollVoters': proxy(),
  'telegramUser:linkUpgradedGroup': proxy(),
  'telegramUser:repairEmptyMessages': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:refreshMessageAttachments': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:repairMessageQuotes': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }),
  'telegramUser:getUserProfile': proxy(),
  'telegramUser:resolveUsername': proxy(),
  'telegramUser:searchContacts': proxy(),
  'telegramUser:getPeers': proxy(),
  'telegramUser:refreshContactAvatar': proxy(),
  'telegramUser:hydrateAvatars': proxy(CHAT, { timeoutMs: PROXY_SLOW_TIMEOUT_MS }), // several small downloads in a row
  'telegramUser:getContactCardPeer': proxy(CHAT),
  'telegramUser:getBotCommands': proxy(),
  // ── Bot Mini App ────────────────────────────────────────────────────────
  'telegramUser:requestWebView': proxy(),
  'telegramUser:requestMainWebView': proxy(),
  'telegramUser:prolongWebView': proxy(),
  'telegramUser:miniAppCustomMethod': proxy(),
  'telegramUser:miniAppWriteAccess': proxy(),
  'telegramUser:miniAppSharePhone': proxy(),
  // The bot's login button (keyboardButtonUrlAuth)
  'telegramUser:requestUrlAuth': proxy(),
  'telegramUser:acceptUrlAuth': proxy(),
  // Telegram links opened inside the app: phone number, Mini App by name, bot ?start link
  'telegramUser:resolvePhone': proxy(),
  'telegramUser:getBotApp': proxy(),
  'telegramUser:requestAppWebView': proxy(),
  'telegramUser:startBot': proxy(),
  // Callback / copy / profile buttons of a bot message
  'telegramUser:pressInlineButton': proxy(),
  // ── Sticker / GIF ───────────────────────────────────────────────────────
  'telegramUser:getStickerSets': proxy(),
  'telegramUser:getStickerSetStickers': proxy(),
  'telegramUser:getRecentStickers': proxy(),
  'telegramUser:getGifs': proxy(),
  'telegramUser:searchGifs': proxy(),
  'telegramUser:downloadSticker': proxy(),
  'telegramUser:getStickerPanel': proxy(),
  'telegramUser:getStickerSet': proxy(),
  'telegramUser:getStickerSetOfMessage': proxy(),
  'telegramUser:getStickerFile': proxy(), // files under Boss's media/ folder: employees view them via /api/media
  'telegramUser:searchStickerSets': proxy(),
  // Add / remove a sticker set, save GIFs: the Telegram account's data (like pinning / archiving a conversation), used from the chat window
  'telegramUser:setStickerSetInstalled': proxy(),
  'telegramUser:saveGif': proxy(),
});
