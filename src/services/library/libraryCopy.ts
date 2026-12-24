/**
 * libraryCopy.ts: temporary named copies for library documents.
 *
 * The library stores files as "<uuid>.<ext>". Every channel shows the name of the
 * file path it is handed, so documents get a reusable copy under the item's
 * display name (with its extension restored when renamed). Pictures and videos
 * are handed out as their stored file.
 *
 * Copies live under `<mediaBaseDir>/_api_uploads/lib_<safeId>/<safeName>`,
 * are written via a `.part` file and renamed atomically, refresh their folder
 * mtime on each use, and are cleaned up 24 hours after the last use (even when
 * the public API is turned off).
 */
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { mediaBaseDir } from '../api/runtime';

export const LIBRARY_COPY_TTL_MS = 24 * 3600_000;
const CLEANUP_INTERVAL_MS = 3600_000;

let lastCleanup = 0;

/** Maps the resolved path of a temporary named copy back to its permanent library file path. */
const sourceByCopy = new Map<string, string>();

export function sanitizeFileName(name: string): string {
    const base = path.basename(String(name || '').replace(/\\/g, '/'));
    const cleaned = base.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_').replace(/^\.+/, '').trim();
    const limited = cleaned.length > 150 ? cleaned.slice(cleaned.length - 150) : cleaned;
    return limited || 'file';
}

/** Where a stored file is now: the data folder may have moved to another drive since its path was saved. */
export function storedFilePath(filePath: string): string {
    try {
        return require('../file/FileStorageService').default.resolveAbsolutePath(filePath);
    } catch {
        return filePath; // tests
    }
}

/**
 * Name of a library file as the other person should get it. An item renamed to "Bảng giá tháng 12" gets the extension of its
 * file back: without ".pdf" the customer's phone does not know how to open it. ".bin" only means the upload had no extension.
 */
export function libraryFileName(name: string, storedPath: string): string {
    const ext = path.extname(storedPath);
    const base = name.trim() || 'file';
    return ext && ext.toLowerCase() !== '.bin' && path.extname(base).toLowerCase() !== ext.toLowerCase() ? `${base}${ext}` : base;
}

export function defaultLibraryCopyDir(): string {
    return path.join(mediaBaseDir(), '_api_uploads');
}

/** Removes expired `lib_*` folders (older than 24h since last use). Throttled to once per hour unless `force` is true. */
export async function cleanupExpiredLibraryCopies(baseDir?: string, force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - lastCleanup < CLEANUP_INTERVAL_MS) return;
    lastCleanup = now;
    try {
        const dir = baseDir || defaultLibraryCopyDir();
        const entries = await fs.promises.readdir(dir).catch(() => null);
        if (!entries) return;
        for (const entry of entries) {
            if (!entry.startsWith('lib_')) continue;
            const full = path.join(dir, entry);
            try {
                const st = await fs.promises.stat(full);
                if (now - st.mtimeMs > LIBRARY_COPY_TTL_MS) {
                    await fs.promises.rm(full, { recursive: true, force: true });
                    // Prune in-memory source mappings pointing into the removed folder
                    const prefix = path.resolve(full) + path.sep;
                    for (const key of sourceByCopy.keys()) {
                        if (key.startsWith(prefix)) sourceByCopy.delete(key);
                    }
                }
            } catch { /* ignore */ }
        }
    } catch { /* ignore */ }
}

/**
 * Creates or reuses a copy of `source` under `name` inside `<baseDir>/lib_<safeId>/`.
 * Written as `.part` and renamed so concurrent sends never pick up a partial file.
 */
export async function createNamedLibraryCopy(
    baseDir: string,
    itemId: string,
    source: string,
    name: string,
): Promise<string> {
    const folder = path.join(baseDir, `lib_${itemId.replace(/[^\w-]+/g, '_')}`);
    // Replace slashes in display names before sanitizeFileName (which strips path prefixes for uploads)
    const normalized = String(name || '').replace(/[\\/]+/g, '-');
    const target = path.join(folder, sanitizeFileName(normalized));
    const size = (await fs.promises.stat(source)).size;
    const ready = async (): Promise<boolean> => (await fs.promises.stat(target).catch(() => null))?.size === size;
    if (!(await ready())) {
        await fs.promises.mkdir(folder, { recursive: true });
        // Written beside the target first: another send of the same file must never pick up half a copy
        const part = `${target}.${randomUUID().slice(0, 8)}.part`;
        try {
            await fs.promises.copyFile(source, part, fs.constants.COPYFILE_FICLONE);
            await fs.promises.rename(part, target);
        } catch (err) {
            await fs.promises.rm(part, { force: true }).catch(() => {});
            // Windows refuses to replace a file that is being read: the other send already put the same content there
            if (!(await ready())) throw err;
        }
    }
    const now = new Date();
    await fs.promises.utimes(folder, now, now).catch(() => {});
    sourceByCopy.set(path.resolve(target), source);
    void cleanupExpiredLibraryCopies(baseDir);
    return target;
}

/** If `filePath` is a temporary named copy created in this process, returns the original permanent library path. */
export function resolveOriginalLibraryPath(filePath: string): string {
    if (!filePath) return filePath;
    return sourceByCopy.get(path.resolve(filePath)) || filePath;
}

export interface LibraryCopyItem {
    uuid: string;
    type?: string | null;
    name?: string | null;
    file_path?: string | null;
    _localPath?: string | null;
}

/**
 * Returns the file path to hand to a channel for a library item.
 * Pictures and videos use the stored file directly; documents use a reusable named copy.
 */
export async function getLibrarySendPath(
    item: LibraryCopyItem,
    opts?: { baseDir?: string; kind?: string },
): Promise<string> {
    const rawPath = String(item.file_path ?? item._localPath ?? '');
    const source = rawPath ? storedFilePath(rawPath) : '';
    if (!source) return '';
    const kind = opts?.kind || item.type || '';
    if (kind === 'image' || kind === 'video') return source;
    const displayName = libraryFileName(String(item.name || ''), source);
    return createNamedLibraryCopy(opts?.baseDir || defaultLibraryCopyDir(), String(item.uuid), source, displayName);
}

/** Maps a relay IPC channel to the parameter field that carries its file path. */
const RELAY_PATH_FIELD: Record<string, string> = {
    'telegram:sendPhoto': 'photoPath',
    'telegram:sendVideo': 'videoPath',
    'telegram:sendVideoNote': 'videoPath',
    'telegram:sendAudio': 'audioPath',
    'telegram:sendSticker': 'stickerPath',
    'telegram:sendVoice': 'voicePath',
    'telegram:sendAnimation': 'animPath',
};

/**
 * Applies a resolved library item to relay proxy params: documents get a reusable
 * named copy (falling back to the stored path with a warning), images/videos keep
 * their stored path, and the path is written into the field the channel expects.
 */
export async function applyLibraryItemToParams(
    channel: string,
    params: Record<string, any>,
    libItem: LibraryCopyItem | null | undefined,
    opts?: { baseDir?: string; warn?: (msg: string) => void },
): Promise<Record<string, any>> {
    if (!libItem || !libItem.file_path || typeof libItem.file_path !== 'string') return params;
    let resolvedPath = libItem.file_path;
    if (libItem.type === 'file') {
        try {
            const copyPath = await getLibrarySendPath(libItem, { baseDir: opts?.baseDir });
            if (copyPath) resolvedPath = copyPath;
        } catch (copyErr: any) {
            const msg = `[libraryCopy] Library named copy fallback for uuid=${libItem.uuid || params._libraryUuid}: ${copyErr?.message || copyErr}`;
            opts?.warn?.(msg);
        }
    }
    if (channel === 'zalo:sendImages') {
        params.filePaths = [resolvedPath];
    } else if (channel === 'telegram:sendPhotoAlbum') {
        params.photoPaths = [resolvedPath];
    } else {
        const field = RELAY_PATH_FIELD[channel] || 'filePath';
        params[field] = resolvedPath;
    }
    delete params.fileUrl;
    delete params._libraryUuid;
    return params;
}

/** Tests only: resets the cleanup throttle timer and source map. */
export function resetLibraryCopyStateForTests(): void {
    lastCleanup = 0;
    sourceByCopy.clear();
}
