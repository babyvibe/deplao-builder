/**
 * whatsappChatIpc.ts: WhatsApp chat actions (send, read, react, groups...) handlers ('wa:<name>').
 *
 * Employee mode: handlers MUST be registered through `ipcMain` below, the same employeeRoutedIpcMain wrapper the Facebook /
 * Telegram user IPC files use. Each 'wa:*' handler must be classified in src/services/http/employeeRoutes/whatsapp.ts
 * (proxy / boss_only / local); proxyActionPolicy.test.ts scans this folder and fails on an unclassified handler.
 *
 * Every handler takes ONE payload object with `accountId` (and `threadId` for chat actions) and answers
 * { success: true, ...result } or { success: false, error, code? }; the logic lives in src/services/whatsapp/send.
 */
import { ipcMain as electronIpcMain } from 'electron';
import { employeeRoutedIpcMain } from '../network/proxyHelper';
import Logger from '../../../src/utils/Logger';
import * as send from '../../../src/services/whatsapp/send';

const ipcMain = employeeRoutedIpcMain(electronIpcMain);

type Result<T = {}> = ({ success: true } & T) | { success: false; error: string; code?: string };

async function run<T extends object>(name: string, fn: (payload: any) => Promise<T>, payload: unknown): Promise<Result<T>> {
  try {
    return { success: true, ...(await fn(payload && typeof payload === 'object' ? payload : {})) };
  } catch (err: any) {
    Logger.warn(`[wa:${name}] ${err?.code || ''} ${err?.message || err}`);
    return { success: false, error: err?.message || String(err), ...(err?.code ? { code: String(err.code) } : {}) };
  }
}

export function registerWhatsAppChatIpc(): void {
  // ── Sending ────────────────────────────────────────────────────────────
  ipcMain.handle('wa:sendText', (_e: unknown, p: any) => run('sendText', send.sendText, p));
  ipcMain.handle('wa:sendMedia', (_e: unknown, p: any) => run('sendMedia', send.sendMedia, p));
  ipcMain.handle('wa:sendAlbum', (_e: unknown, p: any) => run('sendAlbum', send.sendAlbum, p));
  ipcMain.handle('wa:sendVoice', (_e: unknown, p: any) => run('sendVoice', send.sendVoice, p));
  ipcMain.handle('wa:sendSticker', (_e: unknown, p: any) => run('sendSticker', send.sendSticker, p));
  ipcMain.handle('wa:sendLocation', (_e: unknown, p: any) => run('sendLocation', send.sendLocation, p));
  ipcMain.handle('wa:sendContact', (_e: unknown, p: any) => run('sendContact', send.sendContact, p));
  ipcMain.handle('wa:sendPoll', (_e: unknown, p: any) => run('sendPoll', send.sendPoll, p));
  ipcMain.handle('wa:votePoll', (_e: unknown, p: any) => run('votePoll', send.votePoll, p));
  ipcMain.handle('wa:forwardMessage', (_e: unknown, p: any) => run('forwardMessage', send.forwardMessage, p));

  // ── Actions on a message ───────────────────────────────────────────────
  ipcMain.handle('wa:react', (_e: unknown, p: any) => run('react', send.react, p));
  ipcMain.handle('wa:editMessage', (_e: unknown, p: any) => run('editMessage', send.editMessage, p));
  ipcMain.handle('wa:revokeMessage', (_e: unknown, p: any) => run('revokeMessage', send.revokeMessage, p));
  ipcMain.handle('wa:pinMessage', (_e: unknown, p: any) => run('pinMessage', send.pinMessage, p));
  ipcMain.handle('wa:starMessage', (_e: unknown, p: any) => run('starMessage', send.starMessage, p));
  ipcMain.handle('wa:downloadMedia', (_e: unknown, p: any) => run('downloadMedia', send.downloadMedia, p));

  // ── Conversation state ─────────────────────────────────────────────────
  ipcMain.handle('wa:sendTyping', (_e: unknown, p: any) => run('sendTyping', send.sendTyping, p));
  ipcMain.handle('wa:subscribePresence', (_e: unknown, p: any) => run('subscribePresence', send.subscribePresence, p));
  ipcMain.handle('wa:markRead', (_e: unknown, p: any) => run('markRead', send.markRead, p));
  ipcMain.handle('wa:markUnread', (_e: unknown, p: any) => run('markUnread', send.markUnread, p));
  ipcMain.handle('wa:archiveChat', (_e: unknown, p: any) => run('archiveChat', send.archiveChat, p));
  ipcMain.handle('wa:pinChat', (_e: unknown, p: any) => run('pinChat', send.pinChat, p));
  ipcMain.handle('wa:muteChat', (_e: unknown, p: any) => run('muteChat', send.muteChat, p));
  ipcMain.handle('wa:setDisappearing', (_e: unknown, p: any) => run('setDisappearing', send.setDisappearing, p));
  ipcMain.handle('wa:deleteChat', (_e: unknown, p: any) => run('deleteChat', send.deleteChat, p));
  ipcMain.handle('wa:loadMoreHistory', (_e: unknown, p: any) => run('loadMoreHistory', send.loadMoreHistory, p));

  // ── People, numbers, privacy ───────────────────────────────────────────
  ipcMain.handle('wa:startChat', (_e: unknown, p: any) => run('startChat', send.startChat, p));
  ipcMain.handle('wa:isOnWhatsApp', (_e: unknown, p: any) => run('isOnWhatsApp', send.isOnWhatsApp, p));
  ipcMain.handle('wa:getUserInfo', (_e: unknown, p: any) => run('getUserInfo', send.getUserInfo, p));
  ipcMain.handle('wa:blockUser', (_e: unknown, p: any) => run('blockUser', send.blockUser, p));
  ipcMain.handle('wa:unblockUser', (_e: unknown, p: any) => run('unblockUser', send.unblockUser, p));
  ipcMain.handle('wa:getBlocklist', (_e: unknown, p: any) => run('getBlocklist', send.getBlocklist, p));
  ipcMain.handle('wa:getPrivacy', (_e: unknown, p: any) => run('getPrivacy', send.getPrivacy, p));
  ipcMain.handle('wa:setPrivacy', (_e: unknown, p: any) => run('setPrivacy', send.setPrivacy, p));
  ipcMain.handle('wa:setPushName', (_e: unknown, p: any) => run('setPushName', send.setPushName, p));
  ipcMain.handle('wa:rejectCall', (_e: unknown, p: any) => run('rejectCall', send.rejectCall, p));

  // ── Groups and communities ─────────────────────────────────────────────
  ipcMain.handle('wa:createGroup', (_e: unknown, p: any) => run('createGroup', send.createGroup, p));
  ipcMain.handle('wa:getGroupInfo', (_e: unknown, p: any) => run('getGroupInfo', send.getGroupInfo, p));
  ipcMain.handle('wa:getJoinedGroups', (_e: unknown, p: any) => run('getJoinedGroups', send.getJoinedGroups, p));
  ipcMain.handle('wa:updateGroup', (_e: unknown, p: any) => run('updateGroup', send.updateGroup, p));
  ipcMain.handle('wa:updateGroupMembers', (_e: unknown, p: any) => run('updateGroupMembers', send.updateGroupMembers, p));
  ipcMain.handle('wa:groupInviteLink', (_e: unknown, p: any) => run('groupInviteLink', send.groupInviteLink, p));
  ipcMain.handle('wa:joinGroup', (_e: unknown, p: any) => run('joinGroup', send.joinGroup, p));
  ipcMain.handle('wa:leaveGroup', (_e: unknown, p: any) => run('leaveGroup', send.leaveGroup, p));
  ipcMain.handle('wa:groupRequests', (_e: unknown, p: any) => run('groupRequests', send.groupRequests, p));
  ipcMain.handle('wa:getCommunityGroups', (_e: unknown, p: any) => run('getCommunityGroups', send.getCommunityGroups, p));

  // ── Channels (newsletters) ─────────────────────────────────────────────
  ipcMain.handle('wa:newsletterList', (_e: unknown, p: any) => run('newsletterList', send.newsletterList, p));
  ipcMain.handle('wa:newsletterInfo', (_e: unknown, p: any) => run('newsletterInfo', send.newsletterInfo, p));
  ipcMain.handle('wa:newsletterFollow', (_e: unknown, p: any) => run('newsletterFollow', send.newsletterFollow, p));
  ipcMain.handle('wa:newsletterMessages', (_e: unknown, p: any) => run('newsletterMessages', send.newsletterMessages, p));
  ipcMain.handle('wa:newsletterMarkViewed', (_e: unknown, p: any) => run('newsletterMarkViewed', send.newsletterMarkViewed, p));

  // ── "Tải tin nhắn cũ" over a time range (Boss only, progress via event:historySync) ──
  ipcMain.handle('wa:startHistorySync', (_e: unknown, p: any) => run('startHistorySync', send.startHistorySync, p));
  ipcMain.handle('wa:cancelHistorySync', (_e: unknown, p: any) => run('cancelHistorySync', send.cancelHistorySync, p));
  ipcMain.handle('wa:getHistorySyncStatus', (_e: unknown, p: any) => run('getHistorySyncStatus', send.getHistorySyncStatus, p));
}
