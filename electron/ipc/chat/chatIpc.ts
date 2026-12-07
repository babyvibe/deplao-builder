/**
 * chat:* IPC: chat settings kept in the main process (src/services/chat). The renderer-only display settings (anti-peeking,
 * message size…) live in store/chat/chatDisplayStore instead.
 *  - chat:getPrefs / chat:setPrefs: "AI trả lời xong thì để chưa đọc" (services/chat/unread/markedUnread), read by workflows
 *    and the public API on this machine.
 *  - chat:pickWallpaper / chat:clearWallpaper: the wallpaper picture, copied into the app data folder
 *    (services/chat/wallpaper/chatWallpaper). Always this machine, also for an employee.
 *  - chat:translate: message translation through Google Translate (services/chat/translate/messageTranslate), from this
 *    machine with Electron's network stack (system proxy).
 */
import { app, BrowserWindow, dialog, ipcMain, net } from 'electron';
import * as path from 'path';
import { aiReplyMarksUnread, setAiReplyMarksUnread } from '../../../src/services/chat/unread/markedUnread';
import { clearChatWallpapers, saveChatWallpaper, WALLPAPER_EXTS } from '../../../src/services/chat/wallpaper/chatWallpaper';
import { translateMessageText } from '../../../src/services/chat/translate/messageTranslate';
import { tr } from '../../../src/shared/i18n';

const wallpaperDir = () => path.join(app.getPath('userData'), 'chat-wallpapers');

export interface ChatMainPrefs {
    aiReplyMarksUnread: boolean;
}

function readPrefs(): ChatMainPrefs {
    return { aiReplyMarksUnread: aiReplyMarksUnread() };
}

export function registerChatIpc(): void {
    ipcMain.handle('chat:getPrefs', async () => {
        try {
            return { success: true, prefs: readPrefs() };
        } catch (error: any) {
            return { success: false, error: error.message };
        }
    });

    ipcMain.handle('chat:setPrefs', async (_event, patch: Partial<ChatMainPrefs>) => {
        try {
            if (typeof patch?.aiReplyMarksUnread === 'boolean') setAiReplyMarksUnread(patch.aiReplyMarksUnread);
            return { success: true, prefs: readPrefs() };
        } catch (error: any) {
            return { success: false, error: error.message };
        }
    });

    ipcMain.handle('chat:pickWallpaper', async (event) => {
        try {
            const win = BrowserWindow.fromWebContents(event.sender);
            const options: Electron.OpenDialogOptions = {
                title: tr('Chọn ảnh nền hội thoại'),
                properties: ['openFile'],
                filters: [{ name: tr('Ảnh'), extensions: WALLPAPER_EXTS }],
            };
            const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
            if (picked.canceled || !picked.filePaths[0]) return { success: true, canceled: true };
            const res = await saveChatWallpaper(picked.filePaths[0], wallpaperDir());
            if (res.ok) return { success: true, url: res.url };
            const error = res.reason === 'too_large' ? tr('Ảnh lớn hơn 20 MB')
                : res.reason === 'unsupported' ? tr('Chỉ nhận ảnh JPG, PNG, WebP, GIF, BMP, AVIF') : tr('Không đọc được ảnh');
            return { success: false, error };
        } catch (error: any) {
            return { success: false, error: error.message };
        }
    });

    // One fetcher for every call: texts asked together only share a request when they share the fetcher.
    const translateFetcher = (url: string, init?: any) => net.fetch(url, init);
    ipcMain.handle('chat:translate', async (_event, params: { text?: string; to?: string; manual?: boolean }) => {
        try {
            const res = await translateMessageText(String(params?.text || ''), String(params?.to || 'vi'), {
                fetcher: translateFetcher,
                urgent: params?.manual === true,
            });
            return { success: true, ...res };
        } catch (error: any) {
            return { success: false, error: error?.code || error?.message || 'error', retryAt: error?.retryAt };
        }
    });

    ipcMain.handle('chat:clearWallpaper', async () => {
        try {
            await clearChatWallpapers(wallpaperDir());
            return { success: true };
        } catch (error: any) {
            return { success: false, error: error.message };
        }
    });
}
