/**
 * facebookPageIpc.ts: every IPC handler of the Facebook Page channel ('fbp:*'), registered once from CHANNEL_IPC_REGISTRARS
 * (electron/app/channelRuntimes.ts).
 *
 * Employee mode: handlers MUST be registered through `ipcMain` below (employeeRoutedIpcMain), and each one is classified in
 * src/services/http/employeeRoutes/facebook_page.ts; proxyActionPolicy.test.ts scans this folder for the literal names.
 *
 * Every handler takes ONE payload object and answers { success: true, ...result } or { success: false, error, code? }; the logic
 * lives in src/services/facebookPage.
 */
import { ipcMain as electronIpcMain } from 'electron';
import { employeeRoutedIpcMain } from '../network/proxyHelper';
import Logger from '../../../src/utils/Logger';
import { tr } from '../../../src/shared/i18n';
import { BridgeError } from '../../../src/services/bridges/BridgeError';
import { getFacebookPageService } from '../../../src/services/facebookPage/FacebookPageService';
import * as chat from '../../../src/services/facebookPage/send';

const ipcMain = employeeRoutedIpcMain(electronIpcMain);

type Result<T = {}> = ({ success: true } & T) | { success: false; error: string; code?: string };

async function run<T extends object>(name: string, fn: (payload: any) => Promise<T> | T, payload: unknown): Promise<Result<T>> {
  try {
    return { success: true, ...(await fn(payload && typeof payload === 'object' ? payload : {})) };
  } catch (err: any) {
    Logger.warn(`[fbp:${name}] ${err?.code || ''} ${err?.message || err}`);
    return { success: false, error: err?.message || String(err), ...(err?.code ? { code: String(err.code) } : {}) };
  }
}

function required(value: unknown, message: string): string {
  const text = String(value ?? '').trim();
  if (!text) throw new BridgeError('BAD_REQUEST', message);
  return text;
}

const accountOf = (p: any): string => required(p?.accountId, tr('Thiếu tài khoản Page'));
const hostOf = (p: any): string => required(p?.hostAccountId, tr('Chưa chọn tài khoản Messenger'));

export function registerFacebookPageIpc(): void {
  // ── Adding Pages with a Messenger account of this Deplao ───────────────
  ipcMain.handle('fbp:listPages', (_e: unknown, p: any) => run('listPages', (q) => getFacebookPageService().listPages(hostOf(q)), p));
  ipcMain.handle('fbp:checkPage', (_e: unknown, p: any) => run('checkPage', async (q) =>
    ({ page: await getFacebookPageService().checkPage(hostOf(q), String(q.input ?? '')) }), p));
  ipcMain.handle('fbp:addPages', (_e: unknown, p: any) => run('addPages', (q) =>
    ({ accounts: getFacebookPageService().addPages(hostOf(q), Array.isArray(q.pages) ? q.pages : [], q.proxyId) }), p));

  // ── Connection ─────────────────────────────────────────────────────────
  /** One Page ({accountId}) or all of them. */
  ipcMain.handle('fbp:getStatus', (_e: unknown, p: any) => run('getStatus', (q) => {
    const service = getFacebookPageService();
    if (q.accountId) {
      const id = String(q.accountId);
      return { status: service.describe(id) };
    }
    return { statuses: service.listStatuses().map((s) => service.describe(s.accountId)) };
  }, p));
  /** `needsRelogin`: only signing in to the Messenger account again helps. */
  ipcMain.handle('fbp:connect', async (_e: unknown, p: any) => {
    const answer = await run('connect', async (q) => {
      const service = getFacebookPageService();
      const id = accountOf(q);
      return { connected: await service.connect(id), status: service.getStatus(id) };
    }, p);
    if (!answer.success || answer.connected) return answer;
    return {
      success: false, error: answer.status.message || tr('Không kết nối lại được.'),
      ...(answer.status.status === 'auth_error' ? { needsRelogin: true } : {}),
    };
  });
  ipcMain.handle('fbp:disconnect', (_e: unknown, p: any) => run('disconnect', (q) => { getFacebookPageService().disconnect(accountOf(q)); return {}; }, p));

  // ── Sending ────────────────────────────────────────────────────────────
  ipcMain.handle('fbp:sendText', (_e: unknown, p: any) => run('sendText', chat.sendText, p));
  ipcMain.handle('fbp:sendMedia', (_e: unknown, p: any) => run('sendMedia', chat.sendMedia, p));
  ipcMain.handle('fbp:sendAlbum', (_e: unknown, p: any) => run('sendAlbum', chat.sendAlbum, p));
  ipcMain.handle('fbp:sendVoice', (_e: unknown, p: any) => run('sendVoice', chat.sendVoice, p));

  // ── A message, a chat, a customer ──────────────────────────────────────
  ipcMain.handle('fbp:react', (_e: unknown, p: any) => run('react', chat.react, p));
  ipcMain.handle('fbp:markRead', (_e: unknown, p: any) => run('markRead', chat.markRead, p));
  ipcMain.handle('fbp:openThread', (_e: unknown, p: any) => run('openThread', chat.openThread, p));
  ipcMain.handle('fbp:loadMoreHistory', (_e: unknown, p: any) => run('loadMoreHistory', chat.loadMoreHistory, p));
  ipcMain.handle('fbp:downloadMedia', (_e: unknown, p: any) => run('downloadMedia', chat.downloadMedia, p));
  ipcMain.handle('fbp:refreshMedia', (_e: unknown, p: any) => run('refreshMedia', chat.refreshMedia, p));
  ipcMain.handle('fbp:getProfile', (_e: unknown, p: any) => run('getProfile', chat.getProfile, p));
  ipcMain.handle('fbp:customerCard', (_e: unknown, p: any) => run('customerCard', chat.customerCard, p));
  ipcMain.handle('fbp:messageSource', (_e: unknown, p: any) => run('messageSource', chat.messageSource, p));
  ipcMain.handle('fbp:chatSource', (_e: unknown, p: any) => run('chatSource', chat.chatSource, p));

  // ── Posts and their comments ───────────────────────────────────────────
  ipcMain.handle('fbp:listPosts', (_e: unknown, p: any) => run('listPosts', chat.listPosts, p));
  ipcMain.handle('fbp:openPost', (_e: unknown, p: any) => run('openPost', chat.openPost, p));
  ipcMain.handle('fbp:postDetails', (_e: unknown, p: any) => run('postDetails', chat.postDetails, p));
  ipcMain.handle('fbp:moreComments', (_e: unknown, p: any) => run('moreComments', chat.moreComments, p));
  ipcMain.handle('fbp:loadAnswers', (_e: unknown, p: any) => run('loadAnswers', chat.loadAnswers, p));
  ipcMain.handle('fbp:threadPost', (_e: unknown, p: any) => run('threadPost', chat.threadPost, p));
  ipcMain.handle('fbp:customerThreads', (_e: unknown, p: any) => run('customerThreads', chat.customerThreads, p));
  ipcMain.handle('fbp:markPostRead', (_e: unknown, p: any) => run('markPostRead', chat.markPostRead, p));
  ipcMain.handle('fbp:commentOnPost', (_e: unknown, p: any) => run('commentOnPost', chat.commentOnPost, p));
  ipcMain.handle('fbp:answerComment', (_e: unknown, p: any) => run('answerComment', chat.answerComment, p));
  ipcMain.handle('fbp:editComment', (_e: unknown, p: any) => run('editComment', chat.editComment, p));
  ipcMain.handle('fbp:deleteComment', (_e: unknown, p: any) => run('deleteComment', chat.deleteComment, p));
  ipcMain.handle('fbp:hideComment', (_e: unknown, p: any) => run('hideComment', chat.hideComment, p));
  ipcMain.handle('fbp:reactToComment', (_e: unknown, p: any) => run('reactToComment', chat.reactToComment, p));
  ipcMain.handle('fbp:replyPrivately', (_e: unknown, p: any) => run('replyPrivately', chat.replyPrivately, p));
  ipcMain.handle('fbp:getCommentSettings', (_e: unknown, p: any) => run('getCommentSettings', chat.getCommentSettings, p));
  ipcMain.handle('fbp:setCommentSettings', (_e: unknown, p: any) => run('setCommentSettings', chat.setCommentSettings, p));

  // ── "Tải tin nhắn cũ" over a time range (Boss only, progress via event:historySync) ──
  ipcMain.handle('fbp:startHistorySync', (_e: unknown, p: any) => run('startHistorySync', chat.startHistorySync, p));
  ipcMain.handle('fbp:cancelHistorySync', (_e: unknown, p: any) => run('cancelHistorySync', chat.cancelHistorySync, p));
  ipcMain.handle('fbp:getHistorySyncStatus', (_e: unknown, p: any) => run('getHistorySyncStatus', chat.getHistorySyncStatus, p));
}
