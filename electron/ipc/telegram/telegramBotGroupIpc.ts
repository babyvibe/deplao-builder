/**
 * telegramBotGroupIpc.ts - groups and channels of a Telegram bot account (services/telegram/bot/telegramBotGroups).
 * Names and params match the personal account (`telegramUser:*`), so the group screens only switch the prefix.
 *
 * Employee mode: `ipcMain` below sends every call to Boss (src/services/http/employeeRoutes/telegramBotGroups.ts); a new handler must
 * be listed there.
 */
import { ipcMain as electronIpcMain } from 'electron';
import * as BotGroups from '../../../src/services/telegram/bot/telegramBotGroups';
import type {
  TelegramAdminRights, TelegramInviteDraft, TelegramMemberPermissions, TelegramSettingChange,
} from '../../../src/shared/telegram/groupManage';
import { employeeRoutedIpcMain } from '../network/proxyHelper';

const ipcMain = employeeRoutedIpcMain(electronIpcMain);

interface ChatParams { accountId: string; chatId: string }
interface PersonParams extends ChatParams { userId: string }

export function registerTelegramBotGroupIpc(): void {
  // ── Reading ──
  ipcMain.handle('telegram:getGroupInfo', (_event, p: ChatParams) => BotGroups.getGroupInfo(p.accountId, p.chatId));
  ipcMain.handle('telegram:getGroupMembers', (_event, p: ChatParams) => BotGroups.getGroupMembers(p.accountId, p.chatId));
  ipcMain.handle('telegram:getChatSettings', (_event, p: ChatParams) => BotGroups.getChatSettings(p.accountId, p.chatId));
  ipcMain.handle('telegram:getGroupAdminDetails', (_event, p: ChatParams) => BotGroups.getGroupAdminDetails(p.accountId, p.chatId));
  ipcMain.handle('telegram:getGroupMemberStatus', (_event, p: PersonParams) => BotGroups.getGroupMemberStatus(p.accountId, p.chatId, p.userId));

  // ── Name, description, picture, link ──
  ipcMain.handle('telegram:editChatTitle', (_event, p: ChatParams & { title: string }) => BotGroups.editChatTitle(p.accountId, p.chatId, p.title));
  ipcMain.handle('telegram:editChatAbout', (_event, p: ChatParams & { about: string }) => BotGroups.editChatAbout(p.accountId, p.chatId, p.about));
  ipcMain.handle('telegram:editChatPhoto', (_event, p: ChatParams & { photoPath: string }) => BotGroups.editChatPhoto(p.accountId, p.chatId, p.photoPath));
  ipcMain.handle('telegram:exportChatInvite', (_event, p: ChatParams) => BotGroups.exportChatInvite(p.accountId, p.chatId));
  ipcMain.handle('telegram:revokeInviteLink', (_event, p: ChatParams) => BotGroups.revokeInviteLink(p.accountId, p.chatId));
  // Only new links: Telegram resets every field a bot leaves out when it edits a link, and a bot cannot read them first
  ipcMain.handle('telegram:saveInviteLink', (_event, p: ChatParams & { draft: Partial<TelegramInviteDraft> }) => (
    BotGroups.createInviteLink(p.accountId, p.chatId, p.draft)
  ));
  ipcMain.handle('telegram:stopInviteLink', (_event, p: ChatParams & { link: string }) => BotGroups.stopInviteLink(p.accountId, p.chatId, p.link));

  // ── Permissions, admins, members ──
  ipcMain.handle('telegram:updateChatSetting', (_event, p: ChatParams & { change: TelegramSettingChange }) => (
    BotGroups.updateChatSetting(p.accountId, p.chatId, p.change)
  ));
  ipcMain.handle('telegram:setAdminRights', (_event, p: PersonParams & { rights: Partial<TelegramAdminRights> | 'default' | null; rank?: string }) => (
    BotGroups.setAdminRights(p.accountId, p.chatId, p.userId, p.rights, p.rank)
  ));
  ipcMain.handle('telegram:setMemberRank', (_event, p: PersonParams & { rank: string }) => BotGroups.setMemberRank(p.accountId, p.chatId, p.userId, p.rank));
  ipcMain.handle('telegram:restrictMember', (_event, p: PersonParams & { permissions: Partial<TelegramMemberPermissions> | null; untilDate?: number }) => (
    BotGroups.restrictMember(p.accountId, p.chatId, p.userId, { permissions: p.permissions, untilDate: p.untilDate })
  ));
  ipcMain.handle('telegram:deleteChatUser', (_event, p: PersonParams & { allowReturn?: boolean }) => (
    BotGroups.deleteChatUser(p.accountId, p.chatId, p.userId, { allowReturn: !!p.allowReturn })
  ));
  ipcMain.handle('telegram:unblockGroupMember', (_event, p: PersonParams & { addBack?: boolean }) => (
    BotGroups.unblockGroupMember(p.accountId, p.chatId, p.userId, !!p.addBack)
  ));
  ipcMain.handle('telegram:reviewJoinRequests', (_event, p: ChatParams & { userIds?: string[]; approve: boolean }) => (
    BotGroups.reviewJoinRequests(p.accountId, p.chatId, { userIds: p.userIds || [], approve: p.approve === true })
  ));
  ipcMain.handle('telegram:leaveChat', (_event, p: ChatParams) => BotGroups.leaveChat(p.accountId, p.chatId));
}
