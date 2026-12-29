/**
 * changeDataFolder: Settings → data folder. The new folder either gets a copy of everything (the DB and the media of every workspace), or already holds
 * Deplao data and is only opened (`useExisting`).
 *
 * Deplao keeps running on the old folder for as long as the copy takes: the media first (it can take an hour), the DBs last, so that messages arriving
 * meanwhile are in the copy. The switch itself is one short step, and a new folder that does not open puts everything back. The old folder is left as it is.
 */
import * as fs from 'fs';
import * as path from 'path';
import { appLocale, tr } from '../../../shared/i18n';
import { dbTroubleOf } from '../open/dbOpenGuard';
import type { DbFileCopy } from './dbFileCopy';
import { copyFolder, dbBytes, freeBytes, measureCopy, overlapsParts, sameFolder, storageParts, type StoragePart } from './storageMove';

export interface DataFolderDeps {
    /** The folder in use now. */
    oldRoot: string;
    /** The DB of each workspace, relative to the data folder. Asked again before the DBs are copied: a workspace may have come up meanwhile. */
    dbPaths: () => string[];
    copyDb: (from: string, to: string) => Promise<DbFileCopy>;
    /** Remembers the folder for this and every later start. Returns how to take that back. */
    remember: (folder: string) => () => void;
    /** Opens the DB of the remembered folder. It closes the one in use before it gives the turn back, and throws when the new one does not open. */
    reopen: () => Promise<void>;
    /** Back on the old folder. */
    reopenOld: () => Promise<void>;
    onProgress?: (progress: { copied: number; total: number; done?: boolean }) => void;
    free?: (folder: string) => Promise<number | null>;
}

export interface DataFolderResult {
    success: boolean;
    newPath?: string;
    message?: string;
    mediaCopied?: number;
    /** Some pictures or files are not in the new folder. */
    mediaError?: string;
    error?: string;
    /** Copied while Deplao was running: finishDataFolder() brings the files that came meanwhile. */
    copied?: { parts: StoragePart[]; startedAt: number };
}

/** Left free on the drive: small files take more room than their size, and the DB goes on growing. */
const SPARE_BYTES = 300 * 1024 * 1024;

export function sizeText(bytes: number): string {
    const gb = bytes / 1024 ** 3;
    const [value, unit] = gb >= 1 ? [gb, 'GB'] : [bytes / 1024 ** 2, 'MB'];
    return `${value.toLocaleString(appLocale(), { maximumFractionDigits: gb >= 1 ? 1 : 0 })} ${unit}`;
}

const failed = (error: string): DataFolderResult => ({ success: false, error });

async function switchTo(newRoot: string, deps: DataFolderDeps): Promise<string> {
    const takeBack = deps.remember(newRoot);
    try {
        await deps.reopen();
        return '';
    } catch (err: any) {
        takeBack();
        await deps.reopenOld();
        return tr('Không mở được dữ liệu ở thư mục mới, Deplao vẫn dùng thư mục cũ. {{error}}', { error: err?.message || String(err) });
    }
}

export async function changeDataFolder(newRoot: string, useExisting: boolean, deps: DataFolderDeps): Promise<DataFolderResult> {
    const newPath = path.join(newRoot, 'deplao-tool.db');
    if (sameFolder(newRoot, deps.oldRoot)) return { success: true, newPath, message: tr('Thư mục không thay đổi.') };
    try {
        if (useExisting) {
            const error = await switchTo(newRoot, deps);
            return error ? failed(error) : { success: true, newPath, message: tr('Đã chuyển sang dữ liệu cũ thành công.') };
        }
        const startedAt = Date.now();
        const parts = storageParts(deps.oldRoot, newRoot, deps.dbPaths());
        if (overlapsParts(newRoot, parts, deps.oldRoot)) {
            return failed(tr('Chọn thư mục khác: thư mục này nằm trong dữ liệu hiện tại của Deplao.'));
        }
        return await copyAndSwitch(newRoot, newPath, parts, startedAt, deps);
    } catch (err: any) {
        return failed(dbTroubleOf(err) === 'full'
            ? tr('Ổ đĩa của thư mục mới đã đầy, Deplao vẫn dùng thư mục cũ.')
            : err?.message || String(err));
    }
}

async function copyAndSwitch(newRoot: string, newPath: string, parts: StoragePart[], startedAt: number, deps: DataFolderDeps): Promise<DataFolderResult> {
    const size = { files: 0, bytes: 0 };
    for (const part of parts) {
        size.bytes += await dbBytes(part);
        await measureCopy(part.mediaFrom, part.mediaTo, size);
    }
    const free = await (deps.free ?? freeBytes)(newRoot);
    if (free !== null && size.bytes + SPARE_BYTES > free) {
        return failed(tr('Ổ đĩa của thư mục mới không đủ chỗ: cần {{need}}, còn trống {{free}}.', { need: sizeText(size.bytes + SPARE_BYTES), free: sizeText(free) }));
    }

    // The DBs count as files too, so that the bar is not full while the largest file is still being copied
    const total = size.files + parts.length;
    let done = 0;
    const step = () => { deps.onProgress?.({ copied: Math.min(++done, total), total }); };
    deps.onProgress?.({ copied: 0, total });

    const media = { copied: 0, failed: 0, firstError: '' };
    for (const part of parts) await copyFolder(part.mediaFrom, part.mediaTo, { onFile: step }, media);

    // The largest one last: each file stands still (and its new rows collect in the WAL) from its copy to the switch
    const dbParts = await Promise.all(storageParts(deps.oldRoot, newRoot, deps.dbPaths()).map(async (part) => ({ part, bytes: await dbBytes(part) })));
    dbParts.sort((a, b) => a.bytes - b.bytes);
    const copies: DbFileCopy[] = [];
    let error: string;
    try {
        for (const { part } of dbParts) {
            await fs.promises.mkdir(path.dirname(part.dbTo), { recursive: true });
            copies.push(await deps.copyDb(part.dbFrom, part.dbTo));
            step();
        }
        // From here to the moment the old DB is closed nothing else gets a turn: a message written in between would be missing in the copy
        for (const copy of copies) copy.finish();
        error = await switchTo(newRoot, deps);
    } finally {
        for (const copy of copies) copy.cancel();
    }
    if (error) return failed(error);
    deps.onProgress?.({ copied: total, total, done: true });

    return {
        success: true,
        newPath,
        message: media.copied > 0
            ? tr('Đã sao chép DB + {{v1}} file media thành công.', { v1: media.copied.toLocaleString(appLocale()) })
            : tr('Đã thay đổi thư mục lưu trữ thành công.'),
        mediaCopied: media.copied,
        mediaError: media.failed > 0 ? tr('{{count}} file chưa chép được', { count: media.failed }) : undefined,
        copied: { parts: dbParts.map(({ part }) => part), startedAt },
    };
}

/** After the switch, with nobody waiting: the files that came while the copy was running, and those it could not read the first time. */
export async function finishDataFolder(copied: NonNullable<DataFolderResult['copied']>): Promise<number> {
    const result = { copied: 0, failed: 0, firstError: '' };
    for (const part of copied.parts) await copyFolder(part.mediaFrom, part.mediaTo, { newerThan: copied.startedAt }, result);
    return result.copied;
}
