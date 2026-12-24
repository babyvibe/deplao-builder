/** Employee-mode routes of the group handlers of Telegram bot accounts (electron/ipc/telegram/telegramBotGroupIpc.ts). The bot runs on Boss. */

import { CHAT, PROXY_MEDIUM_TIMEOUT_MS, proxy, type EmployeeChannelSpec } from './shared';

export const TELEGRAM_BOT_GROUP_ROUTES: Readonly<Record<string, EmployeeChannelSpec>> = Object.freeze({
  'telegram:getGroupInfo': proxy(),
  'telegram:getGroupMembers': proxy(),
  'telegram:getChatSettings': proxy(),
  'telegram:getGroupAdminDetails': proxy(),
  'telegram:getGroupMemberStatus': proxy(),
  'telegram:editChatTitle': proxy(),
  'telegram:editChatAbout': proxy(),
  'telegram:editChatPhoto': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }), // photoPath is uploaded to Boss first
  'telegram:exportChatInvite': proxy(),
  'telegram:revokeInviteLink': proxy(),
  'telegram:saveInviteLink': proxy(),
  'telegram:stopInviteLink': proxy(),
  'telegram:updateChatSetting': proxy(),
  'telegram:setAdminRights': proxy(),
  'telegram:setMemberRank': proxy(),
  'telegram:restrictMember': proxy(),
  'telegram:deleteChatUser': proxy(),
  'telegram:unblockGroupMember': proxy(),
  'telegram:reviewJoinRequests': proxy(CHAT, { timeoutMs: PROXY_MEDIUM_TIMEOUT_MS }), // one request to Telegram per person
  'telegram:leaveChat': proxy(),
});
