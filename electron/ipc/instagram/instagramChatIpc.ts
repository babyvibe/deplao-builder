/**
 * instagramChatIpc.ts: Instagram chat actions (send, read, react, groups...) handlers ('ig:<name>').
 *
 * Employee mode: handlers MUST be registered through `ipcMain` below, the same employeeRoutedIpcMain wrapper the Facebook /
 * Telegram user IPC files use. Each 'ig:*' handler must be classified in src/services/http/employeeRoutes/instagram.ts
 * (proxy / boss_only / local); proxyActionPolicy.test.ts scans this folder and fails on an unclassified handler.
 *
 * Every handler takes ONE payload object with `accountId` (and `threadId` for chat actions) and answers
 * { success: true, ...result } or { success: false, error, code? }; the logic lives in src/services/instagram/send.
 */
import { ipcMain as electronIpcMain } from 'electron';
import { employeeRoutedIpcMain } from '../network/proxyHelper';
import Logger from '../../../src/utils/Logger';
import * as send from '../../../src/services/instagram/send';

const ipcMain = employeeRoutedIpcMain(electronIpcMain);

type Result<T = {}> = ({ success: true } & T) | { success: false; error: string; code?: string };

async function run<T extends object>(name: string, fn: (payload: any) => Promise<T>, payload: unknown): Promise<Result<T>> {
  try {
    return { success: true, ...(await fn(payload && typeof payload === 'object' ? payload : {})) };
  } catch (err: any) {
    Logger.warn(`[ig:${name}] ${err?.code || ''} ${err?.message || err}`);
    return { success: false, error: err?.message || String(err), ...(err?.code ? { code: String(err.code) } : {}) };
  }
}

export function registerInstagramChatIpc(): void {
  // ── Sending ────────────────────────────────────────────────────────────
  ipcMain.handle('ig:sendText', (_e: unknown, p: any) => run('sendText', send.sendText, p));
  ipcMain.handle('ig:sendMedia', (_e: unknown, p: any) => run('sendMedia', send.sendMedia, p));
  ipcMain.handle('ig:sendAlbum', (_e: unknown, p: any) => run('sendAlbum', send.sendAlbum, p));
  ipcMain.handle('ig:sendVoice', (_e: unknown, p: any) => run('sendVoice', send.sendVoice, p));

  // ── Actions on a message ───────────────────────────────────────────────
  ipcMain.handle('ig:react', (_e: unknown, p: any) => run('react', send.react, p));
  ipcMain.handle('ig:editMessage', (_e: unknown, p: any) => run('editMessage', send.editMessage, p));
  ipcMain.handle('ig:unsendMessage', (_e: unknown, p: any) => run('unsendMessage', send.unsendMessage, p));
  ipcMain.handle('ig:pinMessage', (_e: unknown, p: any) => run('pinMessage', send.pinMessage, p));
  ipcMain.handle('ig:unpinMessage', (_e: unknown, p: any) => run('unpinMessage', send.unpinMessage, p));
  ipcMain.handle('ig:downloadMedia', (_e: unknown, p: any) => run('downloadMedia', send.downloadMedia, p));
  ipcMain.handle('ig:refreshMedia', (_e: unknown, p: any) => run('refreshMedia', send.refreshMedia, p));
  ipcMain.handle('ig:fetchShareMedia', (_e: unknown, p: any) => run('fetchShareMedia', send.fetchShareMedia, p));

  // ── Conversation state ─────────────────────────────────────────────────
  ipcMain.handle('ig:sendTyping', (_e: unknown, p: any) => run('sendTyping', send.sendTyping, p));
  ipcMain.handle('ig:markRead', (_e: unknown, p: any) => run('markRead', send.markRead, p));
  ipcMain.handle('ig:acceptRequest', (_e: unknown, p: any) => run('acceptRequest', send.acceptRequest, p));
  ipcMain.handle('ig:pinChat', (_e: unknown, p: any) => run('pinChat', send.pinChat, p));
  ipcMain.handle('ig:muteChat', (_e: unknown, p: any) => run('muteChat', send.muteChat, p));
  ipcMain.handle('ig:deleteChat', (_e: unknown, p: any) => run('deleteChat', send.deleteChat, p));
  ipcMain.handle('ig:loadMoreHistory', (_e: unknown, p: any) => run('loadMoreHistory', send.loadMoreHistory, p));

  // ── People ─────────────────────────────────────────────────────────────
  ipcMain.handle('ig:searchUsers', (_e: unknown, p: any) => run('searchUsers', send.searchUsers, p));
  ipcMain.handle('ig:startChat', (_e: unknown, p: any) => run('startChat', send.startChat, p));
  ipcMain.handle('ig:getProfile', (_e: unknown, p: any) => run('getProfile', send.getProfile, p));
  ipcMain.handle('ig:blockUser', (_e: unknown, p: any) => run('blockUser', send.blockUser, p));
  ipcMain.handle('ig:unblockUser', (_e: unknown, p: any) => run('unblockUser', send.unblockUser, p));

  // ── Groups ─────────────────────────────────────────────────────────────
  ipcMain.handle('ig:createGroup', (_e: unknown, p: any) => run('createGroup', send.createGroup, p));
  ipcMain.handle('ig:updateGroupTitle', (_e: unknown, p: any) => run('updateGroupTitle', send.updateGroupTitle, p));
  ipcMain.handle('ig:updateGroupAvatar', (_e: unknown, p: any) => run('updateGroupAvatar', send.updateGroupAvatar, p));
  ipcMain.handle('ig:addMembers', (_e: unknown, p: any) => run('addMembers', send.addMembers, p));
  ipcMain.handle('ig:removeMember', (_e: unknown, p: any) => run('removeMember', send.removeMember, p));
  ipcMain.handle('ig:updateAdmins', (_e: unknown, p: any) => run('updateAdmins', send.updateAdmins, p));
  ipcMain.handle('ig:leaveGroup', (_e: unknown, p: any) => run('leaveGroup', send.leaveGroup, p));

  // ── "Tải tin nhắn cũ" over a time range (Boss only, progress via event:historySync) ──
  ipcMain.handle('ig:startHistorySync', (_e: unknown, p: any) => run('startHistorySync', send.startHistorySync, p));
  ipcMain.handle('ig:cancelHistorySync', (_e: unknown, p: any) => run('cancelHistorySync', send.cancelHistorySync, p));
  ipcMain.handle('ig:getHistorySyncStatus', (_e: unknown, p: any) => run('getHistorySyncStatus', send.getHistorySyncStatus, p));
}
