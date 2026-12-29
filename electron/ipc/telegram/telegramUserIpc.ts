/**
 * telegramUserIpc.ts - IPC handlers for personal Telegram (MTProto)
 *
 * Channels:
 * - telegramUser:sendCode      - Send the OTP code to the phone number
 * - telegramUser:signIn         - Confirm the OTP code
 * - telegramUser:signIn2FA      - Confirm the 2FA password
 * - telegramUser:startListener  - Start MTProto listener
 * - telegramUser:stopListener   - Stop listener
 * - telegramUser:sendMessage    - Send a message
 * - telegramUser:isConnected    - Check connection status
 * - telegramUser:getActive      - Get the list of active listeners
 */

import { ipcMain as electronIpcMain } from 'electron';
import * as TelegramUser from '../../../src/services/telegram/TelegramUserListener';
import Logger from '../../../src/utils/Logger';
import type { TelegramChatContext, TelegramForumTopicContext } from '../../../src/models/telegram/telegram';
import { employeeRoutedIpcMain } from '../network/proxyHelper';
import { tr } from '../../../src/shared/i18n';
import { cancelHistoryRangeSync, getHistoryRangeSyncStatus, startHistoryRangeSync } from '../../../src/services/chat/history/historyRangeSyncActions';
import { telegramHistoryDriverFor } from '../../../src/services/telegram/messages/telegramRangeSync';
import type { TelegramAdminRights, TelegramInviteDraft, TelegramMemberPermissions, TelegramSettingChange } from '../../../src/shared/telegram/groupManage';
import type { TelegramAdminLogFilter } from '../../../src/shared/telegram/adminLog';

/**
 * Employee mode: `ipcMain.handle` in this file registers handlers wrapped by the employeeChannelRoutes table
 * (src/services/http/employeeChannelRoutes.ts): an employee machine runs chat actions (send messages / files / stickers, reactions, delete,
 * edit, read status, groups, forums…) on Boss via /api/proxy/action and returns the real result; signing in / connecting / session status
 * report the error "chỉ Boss" (Boss only). Boss / standalone machines: the handler runs exactly as before. A new handler must be classified in the table.
 */
const ipcMain = employeeRoutedIpcMain(electronIpcMain);

/** Numeric Telegram id (user, group `-…`, channel `-100…`); anything else is dropped. */
function optionalId(value: unknown): string | undefined {
  const id = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  return /^-?\d{1,20}$/.test(id) ? id : undefined;
}

/** Login button: conversation + message id + button_id (positive 32-bit integer). */
function urlAuthIds(params: { peerId?: unknown; msgId?: unknown; buttonId?: unknown }): { peerId: string; msgId: number; buttonId: number } | null {
  const peerId = optionalId(params?.peerId);
  const msgId = Number(params?.msgId);
  const buttonId = Number(params?.buttonId);
  const int32 = (n: number) => Number.isInteger(n) && n >= 0 && n <= 0x7fffffff;
  return peerId && int32(msgId) && msgId > 0 && int32(buttonId) ? { peerId, msgId, buttonId } : null;
}

type LegacyTelegramForumTopicContext = TelegramChatContext & {
  /** Backward-compatible alias; callers must migrate to topicRootMessageId. */
  topicId?: string;
  topicRootMessageId?: string;
};

function getTopicRootMessageId(params: LegacyTelegramForumTopicContext): string {
  const topicRootMessageId = params.topicRootMessageId || params.topicId;
  if (!topicRootMessageId) throw new Error(tr('Thiếu topicRootMessageId cho Telegram forum'));
  return topicRootMessageId;
}

export function registerTelegramUserIpc(): void {
  // ── Send OTP code ───────────────────────────────────────────────────────
  ipcMain.handle('telegramUser:sendCode', async (_event, phoneNumber: string) => {
    try {
      return await TelegramUser.sendCode(phoneNumber);
    } catch (err: any) {
      Logger.error(`[telegramUser:sendCode] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // ── Sign in with OTP ────────────────────────────────────────────────────
  ipcMain.handle('telegramUser:signIn', async (_event, params: {
    phoneNumber: string;
    code: string;
    phoneCodeHash: string;
  }) => {
    try {
      return await TelegramUser.signIn(params.phoneNumber, params.code, params.phoneCodeHash);
    } catch (err: any) {
      Logger.error(`[telegramUser:signIn] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // ── Sign in with 2FA ────────────────────────────────────────────────────
  ipcMain.handle('telegramUser:signIn2FA', async (_event, password: string) => {
    try {
      return await TelegramUser.signIn2FA(password);
    } catch (err: any) {
      Logger.error(`[telegramUser:signIn2FA] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // ── Start listener ──────────────────────────────────────────────────────
  ipcMain.handle('telegramUser:startListener', async (_event, account: TelegramUser.TelegramUserAccount) => {
    try {
      return await TelegramUser.startListener(account);
    } catch (err: any) {
      Logger.error(`[telegramUser:startListener] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // ── Stop listener ───────────────────────────────────────────────────────
  ipcMain.handle('telegramUser:stopListener', async (_event, accountId: string) => {
    try {
      TelegramUser.stopListener(accountId);
      return { success: true };
    } catch (err: any) {
      Logger.error(`[telegramUser:stopListener] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // ── Send message ────────────────────────────────────────────────────────
  ipcMain.handle('telegramUser:sendMessage', async (_event, params: {
    accountId: string;
    chatId: string;
    text: string;
    mentions?: Array<{ uid: string; pos: number; len: number }>;
    replyToMsgId?: string;
  }) => {
    try {
      return await TelegramUser.sendMessage(params.accountId, params.chatId, params.text, params.mentions, params.replyToMsgId);
    } catch (err: any) {
      Logger.error(`[telegramUser:sendMessage] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // ── Check connection ────────────────────────────────────────────────────
  ipcMain.handle('telegramUser:isConnected', async (_event, accountId: string) => {
    try {
      return { success: true, connected: TelegramUser.isConnected(accountId) };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // ── Get active listeners ────────────────────────────────────────────────
  ipcMain.handle('telegramUser:getActive', async () => {
    try {
      return { success: true, listeners: TelegramUser.getActiveListeners() };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // ── Renderer saw the OS come back online ───────────────────────────────
  // Rebuild dead MTProto connections now instead of waiting for the backoff.
  ipcMain.handle('telegramUser:networkOnline', async () => {
    try {
      TelegramUser.handleNetworkOnline();
      return { success: true };
    } catch (err: any) {
      Logger.error(`[telegramUser:networkOnline] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // ── Explicit message catch-up from the TopBar refresh action ───────────
  // A full Telegram history pass can take minutes. Acknowledge immediately
  // and let the service notify the renderer when background work completes.
  ipcMain.handle('telegramUser:refreshMessages', async (_event, params: { accountId: string }) => {
    try {
      return TelegramUser.startAccountMessageRefresh(params.accountId);
    } catch (err: any) {
      Logger.error(`[telegramUser:refreshMessages] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // ── "Tải tin nhắn cũ" over a time range (Boss only, progress via event:historySync) ──
  ipcMain.handle('telegramUser:startHistorySync', (_event, p: any) => startHistoryRangeSync(p, telegramHistoryDriverFor));
  ipcMain.handle('telegramUser:cancelHistorySync', (_event, p: any) => cancelHistoryRangeSync(p));
  ipcMain.handle('telegramUser:getHistorySyncStatus', (_event, p: any) => getHistoryRangeSyncStatus(p));

  // ── Fetch self avatar ──────────────────────────────────────────────────
  ipcMain.handle('telegramUser:fetchSelfAvatar', async (_event, accountId: string) => {
    try {
      return await TelegramUser.fetchSelfAvatar(accountId);
    } catch (err: any) {
      Logger.error(`[telegramUser:fetchSelfAvatar] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // ── Refresh contact avatar (re-download when file missing) ─────────────
  ipcMain.handle('telegramUser:refreshContactAvatar', async (_event, params: { accountId: string; chatId: string }) => {
    try {
      return await TelegramUser.refreshContactAvatar(params.accountId, params.chatId);
    } catch (err: any) {
      Logger.error(`[telegramUser:refreshContactAvatar] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // ── Avatars of 1:1 chats shown in the conversation list without one (a newly added account) ──
  ipcMain.handle('telegramUser:hydrateAvatars', async (_event, params: { accountId: string; chatIds: string[] }) => {
    try {
      return await TelegramUser.hydrateUserAvatars(params.accountId, Array.isArray(params.chatIds) ? params.chatIds : []);
    } catch (err: any) {
      Logger.error(`[telegramUser:hydrateAvatars] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // ── Contact card (Telegram shared contact): saved avatar + whether it is already a contact ──
  ipcMain.handle('telegramUser:getContactCardPeer', async (_event, params: { accountId: string; userId: string }) => {
    try {
      return await TelegramUser.getContactCardPeer(params.accountId, String(params.userId || ''));
    } catch (err: any) {
      Logger.error(`[telegramUser:getContactCardPeer] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // ── Get bot commands (via users.getFullUser → botInfo.commands) ─────────
  ipcMain.handle('telegramUser:getBotCommands', async (_event, params: { accountId: string; botId: string }) => {
    try {
      return await TelegramUser.getBotCommands(params.accountId, params.botId);
    } catch (err: any) {
      Logger.error(`[telegramUser:getBotCommands] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // ── Telegram WebView (Mini App) + bot login button ─────────────────
  // peerId = the conversation where the button is clicked (a bot message in a group → the group); themeParams = colors from the Deplao theme (main filters them again).
  ipcMain.handle('telegramUser:requestWebView', async (_event, params: { accountId: string; botId: string; url: string; fromBotMenu?: boolean; peerId?: string; themeParams?: unknown }) => {
    try {
      return await TelegramUser.requestWebView(params.accountId, params.botId, params.url, params.fromBotMenu,
        { peerId: optionalId(params.peerId), themeParams: params.themeParams });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('telegramUser:requestMainWebView', async (_event, params: { accountId: string; botId: string; startParam?: string; peerId?: string; themeParams?: unknown }) => {
    try {
      return await TelegramUser.requestMainWebView(params.accountId, params.botId, params.startParam,
        { peerId: optionalId(params.peerId), themeParams: params.themeParams });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('telegramUser:prolongWebView', async (_event, params: { accountId: string; botId: string; queryId: string; peerId?: string }) => {
    try { return await TelegramUser.prolongWebView(params.accountId, params.botId, params.queryId, optionalId(params.peerId)); }
    catch (err: any) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('telegramUser:miniAppCustomMethod', async (_event, params: { accountId: string; botId: string; method: string; params?: unknown }) => {
    try { return await TelegramUser.invokeMiniAppCustomMethod(params.accountId, params.botId, String(params.method || ''), params.params); }
    catch (err: any) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('telegramUser:miniAppWriteAccess', async (_event, params: { accountId: string; botId: string; action: 'check' | 'allow' }) => {
    try { return await TelegramUser.miniAppWriteAccess(params.accountId, params.botId, params.action === 'allow' ? 'allow' : 'check'); }
    catch (err: any) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('telegramUser:miniAppSharePhone', async (_event, params: { accountId: string; botId: string }) => {
    try { return await TelegramUser.shareMiniAppPhone(params.accountId, params.botId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('telegramUser:requestUrlAuth', async (_event, params: { accountId: string; peerId: string; msgId: number; buttonId: number }) => {
    const ids = urlAuthIds(params);
    if (!ids) return { success: false, error: tr('Thiếu thông tin nút đăng nhập') };
    try { return await TelegramUser.requestUrlAuth(params.accountId, ids.peerId, ids.msgId, ids.buttonId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('telegramUser:acceptUrlAuth', async (_event, params: { accountId: string; peerId: string; msgId: number; buttonId: number; writeAllowed?: boolean; sharePhone?: boolean }) => {
    const ids = urlAuthIds(params);
    if (!ids) return { success: false, error: tr('Thiếu thông tin nút đăng nhập') };
    try {
      return await TelegramUser.acceptUrlAuth(params.accountId, ids.peerId, ids.msgId, ids.buttonId,
        { writeAllowed: params.writeAllowed === true, sharePhone: params.sharePhone === true });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });
  // ── Telegram links opened in the app (lib/chat/links/chatLinks): phone numbers, Mini App by name, bot ?start links ──
  ipcMain.handle('telegramUser:resolvePhone', async (_event, params: { accountId: string; phone: string }) => {
    try { return await TelegramUser.resolvePhone(params.accountId, String(params.phone || '')); }
    catch (err: any) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('telegramUser:getBotApp', async (_event, params: { accountId: string; botId: string; shortName: string }) => {
    try { return await TelegramUser.getBotApp(params.accountId, params.botId, String(params.shortName || '')); }
    catch (err: any) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('telegramUser:requestAppWebView', async (_event, params: {
    accountId: string; botId: string; appId: string; accessHash: string; startParam?: string; writeAllowed?: boolean;
    peerId?: string; themeParams?: unknown;
  }) => {
    const startParam = typeof params.startParam === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(params.startParam) ? params.startParam : undefined;
    try {
      return await TelegramUser.requestAppWebView(params.accountId, params.botId,
        { id: String(params.appId || ''), accessHash: String(params.accessHash || '') },
        { startParam, writeAllowed: params.writeAllowed === true, peerId: optionalId(params.peerId), themeParams: params.themeParams });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('telegramUser:pressInlineButton', async (_event, params: { accountId: string; chatId: string; msgId: number; row: number; col: number; text?: string; key?: string }) => {
    const chatId = optionalId(params.chatId);
    const msgId = Number(params.msgId);
    const row = Number(params.row);
    const col = Number(params.col);
    const index = (n: number) => Number.isInteger(n) && n >= 0 && n < 100;
    if (!chatId || !Number.isInteger(msgId) || msgId <= 0 || msgId > 0x7fffffff || !index(row) || !index(col)) {
      return { success: false, error: tr('Thiếu thông tin nút') };
    }
    // The button as drawn: main refuses to press when the bot has changed it since
    const shown = typeof params.text === 'string'
      ? { text: params.text.slice(0, 512), ...(typeof params.key === 'string' ? { key: params.key.slice(0, 64) } : {}) }
      : undefined;
    try {
      return shown
        ? await TelegramUser.pressInlineButton(params.accountId, chatId, msgId, row, col, shown)
        : await TelegramUser.pressInlineButton(params.accountId, chatId, msgId, row, col);
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('telegramUser:startBot', async (_event, params: { accountId: string; botId: string; startParam: string }) => {
    const botId = optionalId(params.botId);
    if (!botId) return { success: false, error: tr('Thiếu bot') };
    try { return await TelegramUser.startBot(params.accountId, botId, String(params.startParam ?? '')); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // ─── New: Message operations ────────────────────────────────────────────

  ipcMain.handle('telegramUser:editMessage', async (_event, params: { accountId: string; chatId: string; messageId: string; text: string }) => {
    try { return await TelegramUser.editMessage(params.accountId, params.chatId, params.messageId, params.text); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:deleteMessages', async (_event, params: { accountId: string; chatId: string; messageIds: string[] }) => {
    try { return await TelegramUser.deleteMessages(params.accountId, params.chatId, params.messageIds); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:forwardMessages', async (_event, params: { accountId: string; fromChatId: string; toChatId: string; messageIds: string[] }) => {
    try { return await TelegramUser.forwardMessages(params.accountId, params.fromChatId, params.toChatId, params.messageIds); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:pinMessage', async (_event, params: { accountId: string; chatId: string; messageId: string; silent?: boolean; unpin?: boolean }) => {
    try { return await TelegramUser.pinMessage(params.accountId, params.chatId, params.messageId, params.silent, params.unpin); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:syncPinnedMessages', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.syncPinnedMessages(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:ensureMessageAvailable', async (_event, params: { accountId: string; chatId: string; messageId: string }) => {
    try { return await TelegramUser.ensureMessageAvailable(params.accountId, params.chatId, params.messageId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:sendFile', async (_event, params: { accountId: string; chatId: string; filePath: string; caption?: string; fileType?: string; replyToMsgId?: string }) => {
    try { return await TelegramUser.sendFile(params.accountId, params.chatId, params.filePath, params.caption, params.fileType, params.replyToMsgId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Enter a forum topic / channel post comment thread; replyToMsgId = reply to a specific message in it
  ipcMain.handle('telegramUser:sendTopicFile', async (_event, params: TelegramForumTopicContext & { filePath: string; caption?: string; fileType?: string; replyToMsgId?: string }) => {
    try { return await TelegramUser.sendTopicFile(params.accountId, params.chatId, params.topicRootMessageId, params.filePath, params.caption, params.fileType, params.replyToMsgId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Several photos as ONE album (messages.SendMultiMedia), chunked to 10 per album inside the service.
  // The composer must use this instead of a sendFile loop: sending 5 photos one by one looked like spam and
  // flooded the chat instead of one album.
  ipcMain.handle('telegramUser:sendAlbum', async (_event, params: { accountId: string; chatId: string; filePaths: string[]; caption?: string; topicRootMessageId?: string; replyToMsgId?: string }) => {
    try {
      return await TelegramUser.sendAlbum(params.accountId, params.chatId, params.filePaths, params.caption, {
        topicRootMessageId: params.topicRootMessageId,
        replyToMsgId: params.replyToMsgId,
      });
    } catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:sendTyping', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.sendTyping(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:sendReaction', async (_event, params: { accountId: string; chatId: string; messageId: string; emoji?: string }) => {
    try { return await TelegramUser.sendReaction(params.accountId, params.chatId, params.messageId, params.emoji); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Reactions available in the conversation (the standard list / the group's restricted list; channels / frequently used first)
  ipcMain.handle('telegramUser:getAvailableReactions', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.getAvailableReactions(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // The account's quick reaction (double-click / reaction button), from Telegram's settings
  ipcMain.handle('telegramUser:getQuickReaction', async (_event, params: { accountId: string }) => {
    try { return await TelegramUser.getQuickReaction(params.accountId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Re-fetch the official reactions of the messages (fixes counts that were wrongly added up before)
  ipcMain.handle('telegramUser:refreshReactions', async (_event, params: { accountId: string; chatId: string; messageIds: string[] }) => {
    try { return await TelegramUser.refreshMessageReactions(params.accountId, params.chatId, params.messageIds || []); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Buttons of bot messages saved before they were stored (or without button keys)
  ipcMain.handle('telegramUser:refreshInlineButtons', async (_event, params: { accountId: string; chatId: string; messageIds: string[] }) => {
    try { return await TelegramUser.refreshInlineButtons(params.accountId, params.chatId, params.messageIds || []); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // ─── Group Management ─────────────────────────────────────────────────

  ipcMain.handle('telegramUser:getGroupInfo', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.getGroupInfo(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getGroupMembers', async (_event, params: { accountId: string; chatId: string; limit?: number }) => {
    try { return await TelegramUser.getGroupMembers(params.accountId, params.chatId, params.limit); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Admins + the group's custom titles (label at the top right of the sender's name); a cache under 6 hours does not call the network
  ipcMain.handle('telegramUser:getGroupAdmins', async (_event, params: { accountId: string; chatId: string; refresh?: boolean }) => {
    try { return await TelegramUser.getGroupAdminsCached(params.accountId, params.chatId, !!params.refresh); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // @mention box: search large group members on Telegram by name / @username, save to the DB (next time search the DB)
  ipcMain.handle('telegramUser:searchGroupMembers', async (_event, params: { accountId: string; chatId: string; query: string; limit?: number }) => {
    try { return await TelegramUser.searchGroupMembers(params.accountId, params.chatId, params.query, params.limit); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:addChatUser', async (_event, params: { accountId: string; chatId: string; userId: string }) => {
    try { return await TelegramUser.addChatUser(params.accountId, params.chatId, params.userId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // `allowReturn`: remove without keeping the person out (a supergroup / channel blocks a removed person by default)
  ipcMain.handle('telegramUser:deleteChatUser', async (_event, params: { accountId: string; chatId: string; userId: string; revokeHistory?: boolean; allowReturn?: boolean }) => {
    try { return await TelegramUser.deleteChatUser(params.accountId, params.chatId, params.userId, params.revokeHistory, { allowReturn: params.allowReturn === true }); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:editChatTitle', async (_event, params: { accountId: string; chatId: string; title: string }) => {
    try { return await TelegramUser.editChatTitle(params.accountId, params.chatId, params.title); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:editChatPhoto', async (_event, params: { accountId: string; chatId: string; photoPath: string }) => {
    try { return await TelegramUser.editChatPhoto(params.accountId, params.chatId, params.photoPath); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:editChatAdmin', async (_event, params: { accountId: string; chatId: string; userId: string; isAdmin: boolean }) => {
    try { return await TelegramUser.editChatAdmin(params.accountId, params.chatId, params.userId, params.isAdmin); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:leaveChat', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.leaveChat(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:blockUser', async (_event, params: { accountId: string; userId: string }) => {
    try { return await TelegramUser.blockUser(params.accountId, params.userId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:unblockUser', async (_event, params: { accountId: string; userId: string }) => {
    try { return await TelegramUser.unblockUser(params.accountId, params.userId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:exportChatInvite', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.exportChatInvite(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:readChatHistory', async (_event, params: { accountId: string; chatId: string; historyOnly?: boolean; maxId?: number }) => {
    try {
      return await TelegramUser.readChatHistory(params.accountId, params.chatId, {
        historyOnly: params.historyOnly === true,
        ...(Number(params.maxId) > 0 ? { maxId: Number(params.maxId) } : {}),
      });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:readForumTopic', async (_event, params: { accountId: string; chatId: string; topMsgId: string; readMaxId?: string }) => {
    try { return await TelegramUser.readForumTopic(params.accountId, params.chatId, params.topMsgId, params.readMaxId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // addOffset < 0: one page around offsetId (the page after a gap in the DB, lib/chat/messages/serverGaps)
  ipcMain.handle('telegramUser:getMessages', async (_event, params: { accountId: string; chatId: string; limit?: number; offsetId?: number; addOffset?: number; topicRootMessageId?: string; returnMessages?: boolean }) => {
    try { return await TelegramUser.getMessages(params.accountId, params.chatId, { limit: params.limit, offsetId: params.offsetId, addOffset: params.addOffset, topicRootMessageId: params.topicRootMessageId, returnMessages: params.returnMessages }); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:joinGroup', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.joinGroup(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Quick actions (buttons next to the search box): create a group, join by link, add a contact
  ipcMain.handle('telegramUser:createGroup', async (_event, params: { accountId: string; title: string; userIds?: string[]; photoPath?: string; ttlPeriod?: number }) => {
    try { return await TelegramUser.createGroup(params.accountId, params.title, params.userIds || [], { photoPath: params.photoPath, ttlPeriod: params.ttlPeriod }); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:previewJoinLink', async (_event, params: { accountId: string; link: string }) => {
    try { return await TelegramUser.previewJoinLink(params.accountId, params.link); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:joinByLink', async (_event, params: { accountId: string; link: string }) => {
    try { return await TelegramUser.joinByLink(params.accountId, params.link); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:addContact', async (_event, params: { accountId: string; phone?: string; username?: string; firstName?: string; lastName?: string; userId?: string }) => {
    try {
      return await TelegramUser.addContact(params.accountId, {
        phone: params.phone, username: params.username, firstName: params.firstName, lastName: params.lastName, userId: params.userId,
      });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // ── New group / new channel / group & channel management / contacts / calls (quick actions) ──
  ipcMain.handle('telegramUser:createChannel', async (_event, params: { accountId: string; title: string; about?: string; photoPath?: string; username?: string; userIds?: string[] }) => {
    try {
      return await TelegramUser.createChannel(params.accountId, {
        title: params.title, about: params.about, photoPath: params.photoPath, username: params.username, userIds: params.userIds || [],
      });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:checkChatUsername', async (_event, params: { accountId: string; chatId?: string; username: string }) => {
    try { return await TelegramUser.checkChatUsername(params.accountId, params.chatId || null, params.username); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:setChatUsername', async (_event, params: { accountId: string; chatId: string; username: string }) => {
    try { return await TelegramUser.setChatUsername(params.accountId, params.chatId, params.username || ''); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getChatSettings', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.getChatSettings(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:editChatAbout', async (_event, params: { accountId: string; chatId: string; about: string }) => {
    try { return await TelegramUser.editChatAbout(params.accountId, params.chatId, params.about || ''); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:revokeInviteLink', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.revokeInviteLink(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:toggleSignatures', async (_event, params: { accountId: string; chatId: string; enabled: boolean }) => {
    try { return await TelegramUser.toggleChannelSignatures(params.accountId, params.chatId, !!params.enabled); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getDiscussionGroups', async (_event, params: { accountId: string }) => {
    try { return await TelegramUser.getDiscussionGroups(params.accountId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:setDiscussionGroup', async (_event, params: { accountId: string; chatId: string; groupId?: string | null; showHistory?: boolean }) => {
    try { return await TelegramUser.setDiscussionGroup(params.accountId, params.chatId, params.groupId || null, !!params.showHistory); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:setHistoryTtl', async (_event, params: { accountId: string; chatId: string; period: number }) => {
    try { return await TelegramUser.setChatHistoryTtl(params.accountId, params.chatId, Number(params.period) || 0); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:deleteChat', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.deleteChat(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:inviteUsers', async (_event, params: { accountId: string; chatId: string; userIds: string[] }) => {
    try { return await TelegramUser.inviteUsers(params.accountId, params.chatId, params.userIds || []); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // ── Group / channel management: settings, invite links, requests, admins, restricted members, recent actions ──
  // (src/services/telegram/channels/manage; every function returns { success, error } itself)
  ipcMain.handle('telegramUser:updateChatSetting', async (_event, params: { accountId: string; chatId: string; change: TelegramSettingChange }) => {
    try { return await TelegramUser.groupManage.updateChatSetting(params.accountId, params.chatId, params.change); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getReactionCatalog', async (_event, params: { accountId: string }) => {
    try { return await TelegramUser.groupManage.getReactionCatalog(params.accountId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:upgradeGroup', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.groupManage.upgradeGroup(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getInviteLinks', async (_event, params: { accountId: string; chatId: string; adminId?: string; revoked?: boolean; offset?: { date: number; link: string } | null; limit?: number }) => {
    try {
      return await TelegramUser.groupManage.getInviteLinks(params.accountId, params.chatId, {
        adminId: params.adminId, revoked: params.revoked, offset: params.offset, limit: params.limit,
      });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getInviteLinkAdmins', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.groupManage.getInviteLinkAdmins(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // `link` empty = a new link
  ipcMain.handle('telegramUser:saveInviteLink', async (_event, params: { accountId: string; chatId: string; link?: string; draft: TelegramInviteDraft; permanent?: boolean }) => {
    try {
      return params.link
        ? await TelegramUser.groupManage.editInviteLink(params.accountId, params.chatId, params.link, { ...params.draft, permanent: !!params.permanent })
        : await TelegramUser.groupManage.createInviteLink(params.accountId, params.chatId, params.draft);
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:stopInviteLink', async (_event, params: { accountId: string; chatId: string; link: string }) => {
    try { return await TelegramUser.groupManage.revokeInviteLink(params.accountId, params.chatId, params.link); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // `link` empty = every revoked link of the admin
  ipcMain.handle('telegramUser:deleteInviteLink', async (_event, params: { accountId: string; chatId: string; link?: string; adminId?: string }) => {
    try { return await TelegramUser.groupManage.deleteInviteLink(params.accountId, params.chatId, { link: params.link, adminId: params.adminId }); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getInviteLinkMembers', async (_event, params: { accountId: string; chatId: string; link: string; offset?: { date: number; userId: string } | null; limit?: number }) => {
    try { return await TelegramUser.groupManage.getInviteLinkMembers(params.accountId, params.chatId, params.link, { offset: params.offset, limit: params.limit }); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getJoinRequests', async (_event, params: { accountId: string; chatId: string; query?: string; link?: string; offset?: { date: number; userId: string } | null; limit?: number }) => {
    try {
      return await TelegramUser.groupManage.getJoinRequests(params.accountId, params.chatId, {
        query: params.query, link: params.link, offset: params.offset, limit: params.limit,
      });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // `userIds` missing = everyone waiting
  ipcMain.handle('telegramUser:reviewJoinRequests', async (_event, params: { accountId: string; chatId: string; userIds?: string[]; approve: boolean; link?: string }) => {
    try {
      return await TelegramUser.groupManage.reviewJoinRequests(params.accountId, params.chatId, {
        userIds: Array.isArray(params.userIds) ? params.userIds.map(String) : undefined, approve: params.approve === true, link: params.link,
      });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getGroupAdminDetails', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.groupManage.getGroupAdminDetails(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getGroupMemberStatus', async (_event, params: { accountId: string; chatId: string; userId: string }) => {
    try { return await TelegramUser.groupManage.getGroupMemberStatus(params.accountId, params.chatId, params.userId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // `rights` null = no longer an admin, 'default' = what Telegram gives a new admin; `rank` missing = keep the title
  ipcMain.handle('telegramUser:setAdminRights', async (_event, params: { accountId: string; chatId: string; userId: string; rights: Partial<TelegramAdminRights> | 'default' | null; rank?: string }) => {
    try { return await TelegramUser.groupManage.setAdminRights(params.accountId, params.chatId, params.userId, params.rights, params.rank); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:setMemberRank', async (_event, params: { accountId: string; chatId: string; userId: string; rank: string }) => {
    try { return await TelegramUser.groupManage.setMemberRank(params.accountId, params.chatId, params.userId, params.rank || ''); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getRestrictedMembers', async (_event, params: { accountId: string; chatId: string; kind: 'restricted' | 'removed'; query?: string; offset?: number; limit?: number }) => {
    try {
      return await TelegramUser.groupManage.getRestrictedMembers(params.accountId, params.chatId, {
        kind: params.kind === 'removed' ? 'removed' : 'restricted', query: params.query, offset: params.offset, limit: params.limit,
      });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // `permissions` null = lift the restriction
  ipcMain.handle('telegramUser:restrictMember', async (_event, params: { accountId: string; chatId: string; userId: string; permissions: Partial<TelegramMemberPermissions> | null; untilDate?: number }) => {
    try { return await TelegramUser.groupManage.restrictMember(params.accountId, params.chatId, params.userId, { permissions: params.permissions, untilDate: params.untilDate }); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:unblockGroupMember', async (_event, params: { accountId: string; chatId: string; userId: string; addBack?: boolean }) => {
    try { return await TelegramUser.groupManage.unblockMember(params.accountId, params.chatId, params.userId, !!params.addBack); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:deleteMemberMessages', async (_event, params: { accountId: string; chatId: string; userId: string }) => {
    try { return await TelegramUser.groupManage.deleteMemberMessages(params.accountId, params.chatId, params.userId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // The two-step password is used once for the proof Telegram asks for: never log these params
  ipcMain.handle('telegramUser:transferOwnership', async (_event, params: { accountId: string; chatId: string; userId: string; password?: string }) => {
    try { return await TelegramUser.groupManage.transferOwnership(params.accountId, params.chatId, params.userId, params.password || ''); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getAdminLog', async (_event, params: { accountId: string; chatId: string; filters?: TelegramAdminLogFilter[]; adminIds?: string[]; query?: string; beforeId?: string; limit?: number }) => {
    try {
      return await TelegramUser.groupManage.getAdminLog(params.accountId, params.chatId, {
        filters: params.filters, adminIds: params.adminIds, query: params.query, beforeId: params.beforeId, limit: params.limit,
      });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getContacts', async (_event, params: { accountId: string }) => {
    try { return await TelegramUser.getContacts(params.accountId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:deleteContacts', async (_event, params: { accountId: string; userIds: string[] }) => {
    try { return await TelegramUser.deleteContacts(params.accountId, params.userIds || []); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getCallHistory', async (_event, params: { accountId: string; missed?: boolean; offsetId?: number; limit?: number }) => {
    try { return await TelegramUser.getCallHistory(params.accountId, { missed: !!params.missed, offsetId: params.offsetId, limit: params.limit }); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:declineCall', async (_event, params: { accountId: string; callId: string; accessHash: string; video?: boolean }) => {
    try { return await TelegramUser.declineCall(params.accountId, { callId: params.callId, accessHash: params.accessHash, video: !!params.video }); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:hydrateMessageSenders', async (_event, params: { accountId: string; chatId: string; messageIds: string[]; senderIds?: string[] }) => {
    try { return await TelegramUser.hydrateMessageSenders(params.accountId, params.chatId, params.messageIds || [], params.senderIds || []); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:setDialogMute', async (_event, params: { accountId: string; chatId: string; muteUntil: number }) => {
    try { return await TelegramUser.setDialogMute(params.accountId, params.chatId, params.muteUntil); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:setDialogArchived', async (_event, params: { accountId: string; chatId: string; archived: boolean }) => {
    try { return await TelegramUser.setDialogArchived(params.accountId, params.chatId, params.archived); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:setDialogPin', async (_event, params: { accountId: string; chatId: string; pinned: boolean }) => {
    try { return await TelegramUser.setDialogPin(params.accountId, params.chatId, params.pinned); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Pinned chats of the Telegram main list, in Telegram's order (the conversation list shows them pinned)
  ipcMain.handle('telegramUser:getPinnedDialogs', async (_event, params: { accountId: string }) => {
    try { return await TelegramUser.getPinnedDialogs(params.accountId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getMessageReactions', async (_event, params: { accountId: string; chatId: string; messageId: string; reaction?: string; offset?: string; limit?: number }) => {
    try { return await TelegramUser.getMessageReactions(params.accountId, params.chatId, params.messageId, params.reaction, params.offset, params.limit); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // "Đã xem" (Seen): who viewed the messages I sent (group) / when the other person viewed (1:1 chat)
  ipcMain.handle('telegramUser:getMessageReadParticipants', async (_event, params: { accountId: string; chatId: string; messageId: string }) => {
    try { return await TelegramUser.getMessageReadParticipants(params.accountId, params.chatId, params.messageId); }
    catch (err: any) { return { success: false, reason: 'error', error: err.message }; }
  });

  // urgent = the user clicked download / retry → the download queue moves it to the front
  ipcMain.handle('telegramUser:repairMessageMedia', async (_event, params: { accountId: string; chatId: string; messageId: string; urgent?: boolean }) => {
    try { return await TelegramUser.repairMessageMedia(params.accountId, params.chatId, params.messageId, { urgent: !!params.urgent }); }
    catch (err: any) {
      Logger.error(`[telegramUser:repairMessageMedia] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  // Channel post comments live in the discussion group (not the channel): root message, comment permission, old → new comments
  ipcMain.handle('telegramUser:getPostDiscussion', async (_event, params: { accountId: string; channelId: string; postId: string; mode?: 'initial' | 'older' | 'newer' | 'latest'; offsetId?: number; limit?: number }) => {
    try { return await TelegramUser.getPostDiscussion(params.accountId, params.channelId, params.postId, { mode: params.mode, offsetId: params.offsetId, limit: params.limit }); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Marks comments as read up to readMaxId (messages.readDiscussion): the next open starts at the next unread comment
  ipcMain.handle('telegramUser:readPostDiscussion', async (_event, params: { accountId: string; chatId: string; rootId: string; readMaxId: number; channelId?: string; postId?: string }) => {
    try { return await TelegramUser.readPostDiscussion(params.accountId, params.chatId, params.rootId, params.readMaxId, { channelId: params.channelId, postId: params.postId }); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Results of the polls currently shown (messages.getPollResults)
  ipcMain.handle('telegramUser:refreshPollResults', async (_event, params: { accountId: string; chatId: string; messageIds: string[] }) => {
    try { return await TelegramUser.refreshPollResults(params.accountId, params.chatId, params.messageIds); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Vote in a poll (messages.sendVote): options = base64 option bytes, empty = take the vote back
  ipcMain.handle('telegramUser:votePoll', async (_event, params: { accountId: string; chatId: string; messageId: string; options: string[] }) => {
    try { return await TelegramUser.votePoll(params.accountId, params.chatId, params.messageId, params.options || []); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Who voted in a public poll (messages.getPollVotes), one page, of one option when given
  ipcMain.handle('telegramUser:getPollVoters', async (_event, params: { accountId: string; chatId: string; messageId: string; option?: string; offset?: string; limit?: number }) => {
    try {
      return await TelegramUser.getPollVoters(params.accountId, params.chatId, params.messageId, {
        option: params.option, offset: params.offset, limit: params.limit,
      });
    } catch (err: any) { return { success: false, error: err.message }; }
  });

  // Supergroup upgraded from a basic group: link the old group's history (channels.getFullChannel, once per session)
  ipcMain.handle('telegramUser:linkUpgradedGroup', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.linkUpgradedGroup(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Views / shares / comments of the posts currently shown (messages.getMessagesViews)
  ipcMain.handle('telegramUser:refreshPostStats', async (_event, params: { accountId: string; chatId: string; messageIds: string[]; increment?: boolean }) => {
    try { return await TelegramUser.refreshPostStats(params.accountId, params.chatId, params.messageIds, !!params.increment); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Images / videos in rich-format messages (empty mediaId = all images)
  ipcMain.handle('telegramUser:downloadRichMedia', async (_event, params: { accountId: string; chatId: string; messageId: string; mediaId?: string }) => {
    try { return await TelegramUser.downloadRichMedia(params.accountId, params.chatId, params.messageId, params.mediaId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // The open Telegram conversation (null = no Telegram conversation is open) → that account's file download queue prioritizes this conversation
  ipcMain.handle('telegramUser:setDownloadFocus', async (_event, params: { accountId?: string | null; threadId?: string | null } | null) => {
    TelegramUser.setTelegramDownloadFocus(params?.accountId, params?.threadId);
    return { success: true };
  });

  // Link cards of old records: fetch the attachments in batches (no media download)
  ipcMain.handle('telegramUser:refreshMessageAttachments', async (_event, params: { accountId: string; chatId: string; messageIds: string[] }) => {
    try { return await TelegramUser.refreshMessageAttachments(params.accountId, params.chatId, params.messageIds || []); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:repairEmptyMessages', async (_event, params: { accountId: string; chatId: string; messageIds: string[] }) => {
    try { return await TelegramUser.repairEmptyMessages(params.accountId, params.chatId, params.messageIds || []); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:repairMessageQuotes', async (_event, params: {
    accountId: string;
    chatId: string;
    items: Array<{ messageId: string; replyToId: string }>;
  }) => {
    try { return await TelegramUser.repairMessageQuotes(params.accountId, params.chatId, params.items); }
    catch (err: any) {
      Logger.error(`[telegramUser:repairMessageQuotes] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('telegramUser:getFullChat', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.getFullChat(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getUserProfile', async (_event, params: { accountId: string; userId: string; chatId?: string }) => {
    try { return await TelegramUser.getUserProfile(params.accountId, params.userId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // ─── Peer Resolution ──────────────────────────────────────────────────

  ipcMain.handle('telegramUser:resolveUsername', async (_event, params: { accountId: string; username: string }) => {
    try { return await TelegramUser.resolveUsername(params.accountId, params.username); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:searchContacts', async (_event, params: { accountId: string; query: string }) => {
    try { return await TelegramUser.searchContacts(params.accountId, params.query); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getPeers', async (_event, params: { accountId: string; peerType?: string }) => {
    try { return await TelegramUser.getPeers(params.accountId, params.peerType); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // ─── Forum / Topics ────────────────────────────────────────────────────

  ipcMain.handle('telegramUser:isForum', async (_event, params: { accountId: string; chatId: string; forceApi?: boolean }) => {
    try {
      const result = await TelegramUser.isForum(params.accountId, params.chatId, params.forceApi);
      return result;
    } catch (err: any) {
      Logger.error(`[telegramUser:isForum] ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('telegramUser:checkForumForNewGroups', async (_event, params: { accountId: string }) => {
    try {
      await TelegramUser.checkForumForNewGroups(params.accountId);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('telegramUser:getForumTopics', async (_event, params: { accountId: string; chatId: string }) => {
    try { return await TelegramUser.getForumTopics(params.accountId, params.chatId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getForumTopicMessages', async (_event, params: LegacyTelegramForumTopicContext & { limit?: number }) => {
    try { return await TelegramUser.getForumTopicMessages(params.accountId, params.chatId, getTopicRootMessageId(params), params.limit); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:createForumTopic', async (_event, params: { accountId: string; chatId: string; title: string; iconColor?: number; iconEmojiId?: string }) => {
    try { return await TelegramUser.createForumTopic(params.accountId, params.chatId, params.title, params.iconColor, params.iconEmojiId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:editForumTopic', async (_event, params: LegacyTelegramForumTopicContext & { title?: string; iconEmojiId?: string; closed?: boolean; pinned?: boolean }) => {
    try { return await TelegramUser.editForumTopic(params.accountId, params.chatId, getTopicRootMessageId(params), params); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:sendTopicMessage', async (_event, params: TelegramForumTopicContext & { text: string; replyToMsgId?: string; mentions?: Array<{ uid: string; pos: number; len: number }> }) => {
    try { return await TelegramUser.sendTopicMessage(params.accountId, params.chatId, params.topicRootMessageId, params.text, params.replyToMsgId, params.mentions); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // ─── Sticker / GIF APIs ──────────────────────────────────────────────────

  ipcMain.handle('telegramUser:getStickerSets', async (_event, params: { accountId: string }) => {
    try { return await TelegramUser.getStickerSets(params.accountId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getStickerSetStickers', async (_event, params: { accountId: string; setId: string; accessHash?: string; shortName?: string }) => {
    try { return await TelegramUser.getStickerSetStickers(params.accountId, params.setId, params.accessHash, params.shortName); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getRecentStickers', async (_event, params: { accountId: string }) => {
    try { return await TelegramUser.getRecentStickers(params.accountId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getGifs', async (_event, params: { accountId: string }) => {
    try { return await TelegramUser.getGifs(params.accountId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:searchGifs', async (_event, params: { accountId: string; query: string; offset?: string }) => {
    try { return await TelegramUser.searchGifs(params.accountId, params.query, params.offset); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:sendSticker', async (_event, params: { accountId: string; chatId: string; stickerId: string; accessHash?: string; replyToMsgId?: string; topicRootMessageId?: string }) => {
    try {
      return await TelegramUser.sendSticker(params.accountId, params.chatId, params.stickerId, params.accessHash, {
        replyToMsgId: params.replyToMsgId, topicRootId: params.topicRootMessageId,
      });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:sendGif', async (_event, params: { accountId: string; chatId: string; documentId: string; replyToMsgId?: string; topicRootMessageId?: string }) => {
    try {
      return await TelegramUser.sendGif(params.accountId, params.chatId, params.documentId, {
        replyToMsgId: params.replyToMsgId, topicRootId: params.topicRootMessageId,
      });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:downloadSticker', async (_event, params: { accountId: string; stickerId: string; accessHash?: string }) => {
    try { return await TelegramUser.downloadSticker(params.accountId, params.stickerId, params.accessHash); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  // Sticker / GIF table synced to the account (installed sets + recent + favorites, saved GIFs), sticker set popup, add / remove sets
  ipcMain.handle('telegramUser:getStickerPanel', async (_event, params: { accountId: string }) => {
    try { return await TelegramUser.getStickerPanel(params.accountId); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getStickerSet', async (_event, params: { accountId: string; setId?: string; accessHash?: string; shortName?: string }) => {
    try {
      return await TelegramUser.getStickerSet(params.accountId, {
        ...(params.setId && params.accessHash ? { id: String(params.setId), accessHash: String(params.accessHash) } : {}),
        ...(params.shortName ? { shortName: String(params.shortName) } : {}),
      });
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getStickerSetOfMessage', async (_event, params: { accountId: string; chatId: string; messageId: string }) => {
    try { return await TelegramUser.getStickerSetOfMessage(params.accountId, params.chatId, String(params.messageId)); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:setStickerSetInstalled', async (_event, params: { accountId: string; setId?: string; accessHash?: string; shortName?: string; installed: boolean }) => {
    try {
      return await TelegramUser.setStickerSetInstalled(params.accountId, {
        ...(params.setId && params.accessHash ? { id: String(params.setId), accessHash: String(params.accessHash) } : {}),
        ...(params.shortName ? { shortName: String(params.shortName) } : {}),
      }, params.installed !== false);
    }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:getStickerFile', async (_event, params: { accountId: string; docId: string; variant?: 'thumb' | 'full' }) => {
    try { return await TelegramUser.getStickerFile(params.accountId, params.docId, params.variant === 'full' ? 'full' : 'thumb'); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:saveGif', async (_event, params: { accountId: string; docId: string; saved?: boolean }) => {
    try { return await TelegramUser.setGifSaved(params.accountId, params.docId, params.saved !== false); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  ipcMain.handle('telegramUser:searchStickerSets', async (_event, params: { accountId: string; query?: string }) => {
    try { return await TelegramUser.searchStickerSets(params.accountId, params.query || ''); }
    catch (err: any) { return { success: false, error: err.message }; }
  });

  Logger.log('[telegramUserIpc] Registered 60 Telegram User IPC channels');
}
