/**
 * Call settings IPC (Settings → Cuộc gọi): read/save all Zalo call settings, pick a custom ringtone file (copied into the
 * app data folder under call-ringtones/). An employee machine reads the Boss's settings through the proxy; writing and
 * picking a file are Boss-only (the call policy and files live on the machine that holds the Zalo session).
 */
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import Logger from '../../../src/utils/Logger';
import WorkspaceManager from '../../../src/utils/app/WorkspaceManager';
import { customRingtoneExists, getZaloCallSettings, setZaloCallSettings } from '../../../src/services/zalo/calls/callSettings';
import { encodedLocalMediaUrl } from '../../../src/shared/media/localMediaUrl';
import { toSafeFileName } from '../../../src/services/file/safeFileName';
import { proxyToBossWithResult } from '../network/proxyHelper';
import { tr } from '../../../src/shared/i18n';
import type { ZaloCallSettings, ZaloCallSettingsPatch } from '../../../src/shared/zalo/zaloCallSettings';

const RINGTONE_EXTS = ['mp3', 'wav', 'ogg', 'opus', 'm4a', 'aac', 'flac', 'webm'];
const MAX_RINGTONE_BYTES = 20 * 1024 * 1024;

function isEmployeeMode(): boolean {
    try {
        return WorkspaceManager.getInstance().getActiveWorkspace()?.type === 'remote';
    } catch {
        return false;
    }
}

function ringtoneDir(): string {
    return path.join(app.getPath('userData'), 'call-ringtones');
}

function result(settings: ZaloCallSettings): { success: true; settings: ZaloCallSettings; customRingtoneUrl?: string } {
    return {
        success: true,
        settings,
        ...(settings.ringtone === 'custom' && customRingtoneExists(settings)
            ? { customRingtoneUrl: encodedLocalMediaUrl(settings.customRingtonePath) }
            : {}),
    };
}

export function registerCallSettingsIpc(): void {
    ipcMain.handle('zaloCall:getSettings', async (event) => {
        try {
            if (event && isEmployeeMode()) return await proxyToBossWithResult('zaloCall:getSettings', {});
            return result(getZaloCallSettings());
        } catch (err: any) {
            return { success: false, error: String(err?.message || err) };
        }
    });

    ipcMain.handle('zaloCall:setSettings', async (event, patch: ZaloCallSettingsPatch = {}) => {
        try {
            if (event && isEmployeeMode()) return { success: false, error: 'employee_mode' };
            const patchValue: ZaloCallSettingsPatch = patch && typeof patch === 'object' ? { ...patch } : {};
            if (typeof patchValue.customRingtonePath === 'string' && patchValue.customRingtonePath) {
                const candidate = path.resolve(patchValue.customRingtonePath);
                if (path.dirname(candidate) !== path.resolve(ringtoneDir())) {
                    return { success: false, error: 'bad_ringtone_path' };
                }
            }
            const before = getZaloCallSettings();
            const settings = setZaloCallSettings(patchValue);
            // Remove the previous custom ringtone file once the new settings are saved and no longer reference it.
            const previous = before.customRingtonePath;
            if (previous && settings.customRingtonePath !== previous) {
                try {
                    if (path.resolve(path.dirname(previous)) === path.resolve(ringtoneDir()) && fs.existsSync(previous)) fs.unlinkSync(previous);
                } catch { /* ignore */ }
            }
            return result(settings);
        } catch (err: any) {
            return { success: false, error: String(err?.message || err) };
        }
    });

    ipcMain.handle('zaloCall:pickRingtone', async (event) => {
        try {
            if (event && isEmployeeMode()) return { success: false, error: 'employee_mode' };
            const win = BrowserWindow.fromWebContents(event.sender);
            const options: Electron.OpenDialogOptions = {
                title: tr('Chọn nhạc chuông cuộc gọi'),
                properties: ['openFile'],
                filters: [{ name: tr('Âm thanh'), extensions: RINGTONE_EXTS }],
            };
            const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
            if (picked.canceled || !picked.filePaths[0]) return { success: true, canceled: true };
            const src = picked.filePaths[0];
            let size = 0;
            try { size = fs.statSync(src).size; } catch { /* missing */ }
            if (!size) return { success: false, error: tr('Không đọc được tệp nhạc chuông') };
            if (size > MAX_RINGTONE_BYTES) return { success: false, error: tr('Tệp nhạc chuông quá lớn (tối đa 20 MB)') };
            const dir = ringtoneDir();
            fs.mkdirSync(dir, { recursive: true });
            const ext = path.extname(src).toLowerCase().replace(/^\./, '') || 'mp3';
            if (!RINGTONE_EXTS.includes(ext)) return { success: false, error: tr('Định dạng nhạc chuông không hỗ trợ') };
            const dest = path.join(dir, `ring-${Date.now()}-${toSafeFileName(path.basename(src, path.extname(src)), 'ringtone')}.${ext}`);
            await fs.promises.copyFile(src, dest);
            return { success: true, path: dest, url: encodedLocalMediaUrl(dest) };
        } catch (err: any) {
            Logger.warn(`[callSettingsIpc] pickRingtone: ${err?.message || err}`);
            return { success: false, error: String(err?.message || err) };
        }
    });
}
