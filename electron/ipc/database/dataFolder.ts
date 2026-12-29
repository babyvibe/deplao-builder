/**
 * The data folder of this machine (Settings → data folder): connects the copy and the switch (services/database/move/changeDataFolder.ts) with the DB, the
 * media folder, the relay for employee machines and deplao-config.json.
 */
import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import DatabaseService from '../../../src/services/database/DatabaseService';
import { runInRuntimeScope } from '../../../src/services/database/dbScope';
import { changeDataFolder, finishDataFolder, type DataFolderResult } from '../../../src/services/database/move/changeDataFolder';
import { movedPath } from '../../../src/services/database/move/storageMove';
import FileStorageService from '../../../src/services/file/FileStorageService';
import { tr } from '../../../src/shared/i18n';
import { readJsonFile, writeJsonFile } from '../../../src/utils/app/jsonFile';
import WorkspaceManager from '../../../src/utils/app/WorkspaceManager';
import Logger from '../../../src/utils/Logger';

/** Between two progress messages to the window: one per copied file would be 100,000 messages. */
const PROGRESS_EVERY_MS = 150;

const configFile = () => path.join(app.getPath('userData'), 'deplao-config.json');

function readConfig(): Record<string, unknown> {
    try {
        return readJsonFile<Record<string, unknown>>(configFile()) || {};
    } catch {
        return {}; // no config yet
    }
}

function rememberFolder(folder: string): () => void {
    const config = readConfig();
    writeJsonFile(configFile(), { ...config, dbFolder: folder });
    return () => {
        const { dbFolder: _new, ...rest } = readConfig();
        writeJsonFile(configFile(), config.dbFolder === undefined ? rest : { ...rest, dbFolder: config.dbFolder });
    };
}

let changing = false;

async function change(newFolder: string, useExisting: boolean, sendProgress: (progress: { copied: number; total: number; done?: boolean }) => void): Promise<DataFolderResult> {
    const dbs = DatabaseService.getInstance();
    const workspaces = WorkspaceManager.getInstance();
    await fs.promises.mkdir(newFolder, { recursive: true });
    const oldRoot = path.dirname(workspaces.resolveDbPath('deplao-tool.db'));
    const oldMedia = workspaces.resolveMediaPath(workspaces.getRuntimeWorkspace());
    let sentAt = 0;

    const result = await changeDataFolder(newFolder, useExisting, {
        oldRoot,
        dbPaths: () => workspaces.listWorkspaces().map((ws) => ws.dbPath || (ws.type === 'remote' ? `workspace-${ws.id}/deplao-tool.db` : 'deplao-tool.db')),
        copyDb: (from, to) => dbs.copyDbFile(from, to),
        remember: rememberFolder,
        reopen: async () => {
            // Loaded only here: it brings the whole employee side with it
            const { default: HttpRelayService } = await import('../../../src/services/http/HttpRelayService');
            await dbs.reinitialize({ ask: false });
            FileStorageService.resetBaseDir();
            // The relay remembers the DB it serves the employees from: without this they would go on writing into the old folder
            HttpRelayService.getInstance().movePinnedDb((dbPath) => movedPath(dbPath, oldRoot, newFolder));
        },
        reopenOld: async () => {
            await dbs.reinitialize();
            FileStorageService.resetBaseDir();
        },
        onProgress: (progress) => {
            const now = Date.now();
            if (!progress.done && progress.copied > 0 && now - sentAt < PROGRESS_EVERY_MS) return;
            sentAt = now;
            sendProgress(progress);
        },
    });
    if (!result.success) return result;

    const { copied, ...answer } = result;
    void (async () => {
        if (copied) {
            const late = await finishDataFolder(copied);
            if (late > 0) Logger.log(`[dataFolder] ${late} media files came in during the copy, copied afterwards`);
            await dbs.rewriteLocalPaths(oldMedia, workspaces.resolveMediaPath(workspaces.getRuntimeWorkspace()));
        }
        await dbs.migrateAllAbsolutePathsToRelative();
    })().catch((err: any) => Logger.warn(`[dataFolder] Work after the switch stopped: ${err?.message || err}`));
    return { ...answer, newPath: dbs.getDbPath() };
}

/** Never throws. `sendProgress` gets the number of files copied so far. */
export async function setDataFolder(
    newFolder: string, useExisting: boolean, sendProgress: (progress: { copied: number; total: number; done?: boolean }) => void,
): Promise<DataFolderResult> {
    if (changing) return { success: false, error: tr('Đang chuyển thư mục dữ liệu, đợi xong rồi thử lại.') };
    changing = true;
    try {
        // The data belongs to the workspace running on this machine, whichever one the window shows
        return await runInRuntimeScope(() => change(newFolder, useExisting, sendProgress));
    } catch (err: any) {
        Logger.error(`[dataFolder] Changing the data folder failed: ${err?.message || err}`);
        return { success: false, error: err?.message || String(err) };
    } finally {
        changing = false;
    }
}
