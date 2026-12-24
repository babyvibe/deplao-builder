/**
 * libraryIpc - IPC handlers for the Media library (boss side).
 * Boss uses IPC directly, employees use the REST API.
 */

import * as fs from 'fs';
import { ipcMain } from 'electron';
import LibraryService from '../../../src/services/library/LibraryService';
import { cleanupExpiredLibraryCopies, getLibrarySendPath, storedFilePath } from '../../../src/services/library/libraryCopy';
import { whenStartupSettled } from '../../../src/utils/startup/startupSettle';
import DatabaseService from '../../../src/services/database/DatabaseService';
import WorkspaceManager from '../../../src/utils/app/WorkspaceManager';
import Logger from '../../../src/utils/Logger';
import { encodedLocalMediaUrl } from '../../../src/shared/media/localMediaUrl';

const lib = () => LibraryService.getInstance();

/**
 * local-media:// URL for files on the Boss machine itself (the handler in electron/main.ts takes an absolute path).
 * The Boss UI no longer goes through HTTP /api/library/*: that route needs an employee session token, and the relay port is not fixed at 9900.
 */
function localMediaUrl(filePath: string | null | undefined): string | null {
  return filePath ? encodedLocalMediaUrl(String(filePath)) : null;
}

/** Library item for the Boss UI: hides file_path/thumb_path, displays local-media:// URLs, keeps _localPath to send the file. */
function toBossUiItem(item: any): any {
  return {
    ...item,
    file_path: undefined,
    thumb_path: undefined,
    fileUrl: localMediaUrl(item.file_path) || '',
    thumbUrl: localMediaUrl(item.thumb_path),
    _localPath: item.file_path,
    _thumbLocalPath: item.thumb_path,
  };
}


function isEmployeeMode(): boolean {
    try {
        const activeWs = WorkspaceManager.getInstance().getActiveWorkspace();
        if (activeWs?.type === 'remote') return true;
    } catch {}
    return false;
}

export function registerLibraryIpc(): void {
  // ── Get items ──────────────────────────────────────────────
  ipcMain.handle('library:getItems', async (_event, params: {
    zaloId: string; ownerZaloIds?: string[]; type?: string; search?: string; folderId?: number; page?: number; limit?: number;
  }) => {
    try {

            if (isEmployeeMode()) return { success: true };
                  const result = lib().getItems({
        zaloId: params.zaloId,
        ownerZaloIds: params.ownerZaloIds,
        type: params.type,
        search: params.search,
        folderId: params.folderId !== undefined ? params.folderId : undefined,
        page: params.page || 1,
        limit: Math.min(params.limit || 50, 200),
      });
      return {
        success: true,
        items: result.items.map(toBossUiItem),
        total: result.total,
      };
    } catch (err: any) {
      return { success: false, error: err.message, items: [], total: 0 };
    }
  });

  // ── Get one item ───────────────────────────────────────────
  ipcMain.handle('library:getItem', async (_event, params: { uuid: string }) => {
    try {
      if (isEmployeeMode()) return { success: true, item: null };
      const item: any = lib().getItem(String(params?.uuid || ''));
      if (!item) return { success: true, item: null };
      return { success: true, item: toBossUiItem(item) };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // ── Get send path (named copy for documents) ────────────────
  ipcMain.handle('library:getSendPath', async (_event, params: { uuid: string }) => {
    try {
      if (isEmployeeMode()) return { success: false, error: 'Employee mode' };
      const item: any = lib().getItem(String(params?.uuid || ''));
      if (!item || !item.file_path) {
        return { success: false, error: 'Library item not found' };
      }
      const source = storedFilePath(String(item.file_path));
      try {
        const filePath = await getLibrarySendPath(item);
        return { success: true, filePath };
      } catch (copyErr: any) {
        Logger.warn(`[libraryIpc] getSendPath fallback to stored file for uuid=${params?.uuid}: ${copyErr?.message || copyErr}`);
        if (source && fs.existsSync(source)) {
          return { success: true, filePath: source, fallback: true };
        }
        return { success: false, error: copyErr?.message || String(copyErr) };
      }
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // ── Upload ─────────────────────────────────────────────────
  ipcMain.handle('library:upload', async (_event, params: {
    zaloId: string; fileName: string; mimeType: string; base64: string;
    employeeId?: string; tags?: string; folderId?: number | null;
  }) => {
    try {

            if (isEmployeeMode()) return { success: true };
                  const buffer = Buffer.from(params.base64, 'base64');
      const item = await lib().upload({
        zaloId: params.zaloId,
        buffer,
        fileName: params.fileName,
        mimeType: params.mimeType,
        employeeId: params.employeeId || '',
        tags: params.tags || '',
        folderId: params.folderId ?? null,
      });
      return { success: true, data: toBossUiItem(item) };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // ── Delete ─────────────────────────────────────────────────
  ipcMain.handle('library:deleteItem', async (_event, uuid: string) => {
    try {

            if (isEmployeeMode()) return { success: true };
                  lib().deleteItem(uuid);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // ── Get folders ────────────────────────────────────────────
  ipcMain.handle('library:getFolders', async (_event, params: { zaloId: string; ownerZaloIds?: string[]; type?: string }) => {
    try {

            if (isEmployeeMode()) return { success: true };
                  const folders = lib().getFolders(params.zaloId, params.type, params.ownerZaloIds);
      return { success: true, items: folders };
    } catch (err: any) {
      return { success: false, error: err.message, items: [] };
    }
  });

  // ── Create folder ──────────────────────────────────────────
  ipcMain.handle('library:createFolder', async (_event, params: {
    name: string; zaloId: string; color?: string;
  }) => {
    try {

            if (isEmployeeMode()) return { success: true };
                  const id = lib().createFolder(params);
      return { success: true, id };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // ── Rename folder ──────────────────────────────────────────
  ipcMain.handle('library:renameFolder', async (_event, params: {
    id: number; name: string;
  }) => {
    try {

            if (isEmployeeMode()) return { success: true };
                  const db = DatabaseService.getInstance();
      db.run('UPDATE media_library_folders SET name=? WHERE id=?', [params.name, params.id]);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // ── Delete folder ──────────────────────────────────────────
  ipcMain.handle('library:deleteFolder', async (_event, id: number) => {
    try {

            if (isEmployeeMode()) return { success: true };
                  lib().deleteFolder(id);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  });

  // ── Update item (favorite, rename, tags, etc.) ─────────────
  ipcMain.handle('library:updateItem', async (_event, params: any) => {
    try {

            if (isEmployeeMode()) return { success: true };
                  Logger.log(`[libraryIpc] updateItem: uuid=${params.uuid}, keys=${Object.keys(params).join(',')}, name=${params.name}, isFavorite=${params.isFavorite}`);
      const result = lib().updateItem(params.uuid, params);
      Logger.log(`[libraryIpc] updateItem result: ${result}`);
      return { success: result };
    } catch (err: any) {
      Logger.error(`[libraryIpc] updateItem error: ${err.message}`);
      return { success: false, error: err.message };
    }
  });

  if (!isEmployeeMode()) {
    whenStartupSettled(() => {
      void cleanupExpiredLibraryCopies(undefined, true);
    });
  }

  Logger.log('[libraryIpc] Registered');
}
