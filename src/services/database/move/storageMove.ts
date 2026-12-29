/**
 * storageMove: the file side of changing Deplao's data folder (Settings → data folder). The folder holds the DB and the media of EVERY workspace:
 *   <folder>/deplao-tool.db, <folder>/media/…                               the default workspace
 *   <folder>/workspace-<id>/deplao-tool.db, <folder>/workspace-<id>/media/… the others
 * Copying only the open workspace left the others behind, and they came up empty afterwards.
 */
import * as fs from 'fs';
import * as path from 'path';

export interface StoragePart {
    dbFrom: string;
    dbTo: string;
    mediaFrom: string;
    mediaTo: string;
}

const isWindows = process.platform === 'win32';

const keyOf = (p: string): string => {
    const resolved = path.resolve(p);
    return isWindows ? resolved.toLowerCase() : resolved;
};

export const sameFolder = (a: string, b: string): boolean => keyOf(a) === keyOf(b);

/** `inner` is `outer` itself or lies below it. */
export function isInside(inner: string, outer: string): boolean {
    const a = keyOf(inner);
    const b = keyOf(outer);
    return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
}

/** Where a file of the old folder is after the move. A path outside the old folder stays as it is. */
export function movedPath(file: string, oldRoot: string, newRoot: string): string {
    return isInside(file, oldRoot) ? path.join(newRoot, path.relative(path.resolve(oldRoot), path.resolve(file))) : file;
}

/** What has to be copied. `dbPaths`: the DB of each workspace, relative to the data folder. A workspace that was never opened has no DB yet: left out. */
export function storageParts(oldRoot: string, newRoot: string, dbPaths: readonly string[]): StoragePart[] {
    const parts: StoragePart[] = [];
    const seen = new Set<string>();
    for (const rel of dbPaths) {
        const dbFrom = path.join(oldRoot, rel);
        if (seen.has(keyOf(dbFrom)) || !fs.existsSync(dbFrom)) continue;
        seen.add(keyOf(dbFrom));
        const dbTo = path.join(newRoot, rel);
        parts.push({ dbFrom, dbTo, mediaFrom: path.join(path.dirname(dbFrom), 'media'), mediaTo: path.join(path.dirname(dbTo), 'media') });
    }
    return parts;
}

/** The new folder lies inside something that is about to be copied: the copy would copy itself. */
export function overlapsParts(newRoot: string, parts: readonly StoragePart[], oldRoot: string): boolean {
    return parts.some((part) => {
        const folder = path.dirname(part.dbFrom);
        return isInside(newRoot, part.mediaFrom) || (!sameFolder(folder, oldRoot) && isInside(newRoot, folder));
    });
}

const bytesOf = (file: string): Promise<number> => fs.promises.stat(file).then((st) => st.size, () => 0);

/** Bytes of a DB with its WAL. */
export async function dbBytes(part: StoragePart): Promise<number> {
    return await bytesOf(part.dbFrom) + await bytesOf(`${part.dbFrom}-wal`);
}

/** Free bytes on the drive of `folder`; null = not known. */
export async function freeBytes(folder: string): Promise<number | null> {
    try {
        const disk = await fs.promises.statfs(folder);
        return Number(disk.bavail) * Number(disk.bsize);
    } catch {
        return null;
    }
}

export interface CopySize {
    files: number;
    /** Room the copy takes on the target drive: a file that is already there is written over, its room is used again. */
    bytes: number;
}

/** Sizes asked for at the same time: one after the other takes minutes for 100,000 pictures. */
const SIZE_BATCH = 32;

/** Files below a folder, for the progress and for the check that they fit. A folder that cannot be read counts as empty. */
export async function measureCopy(from: string, to: string, size: CopySize = { files: 0, bytes: 0 }): Promise<CopySize> {
    const entries = await fs.promises.readdir(from, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
    const inTarget = await fs.promises.access(to).then(() => true, () => false);
    const files = entries.filter((entry) => !entry.isDirectory());
    for (let i = 0; i < files.length; i += SIZE_BATCH) {
        const sizes = await Promise.all(files.slice(i, i + SIZE_BATCH).map(async (entry) => {
            const bytes = await bytesOf(path.join(from, entry.name));
            return inTarget ? Math.max(0, bytes - await bytesOf(path.join(to, entry.name))) : bytes;
        }));
        size.files += sizes.length;
        for (const bytes of sizes) size.bytes += bytes;
    }
    for (const entry of entries) {
        if (entry.isDirectory()) await measureCopy(path.join(from, entry.name), path.join(to, entry.name), size);
    }
    return size;
}

export interface CopyFolderResult {
    copied: number;
    /** Files that could not be copied (held by another program…): the rest goes on. */
    failed: number;
    firstError: string;
}

export interface CopyFolderOptions {
    onFile?: () => void;
    /** Only what an earlier copy, started at this time, does not have: files that came afterwards, and those that failed. */
    newerThan?: number;
}

/** The target lacks this file, or has only the part of it that was written when the first copy came by. */
async function changedSince(source: string, target: string, since: number): Promise<boolean> {
    const copy = await fs.promises.stat(target).catch(() => null);
    if (!copy) return true;
    const original = await fs.promises.stat(source).catch(() => null);
    return !!original && original.mtimeMs >= since && original.size !== copy.size;
}

/** Copies a folder file by file. One file that cannot be read does not stop the others; a full disk does (the error is thrown). */
export async function copyFolder(
    from: string, to: string, opts: CopyFolderOptions = {},
    result: CopyFolderResult = { copied: 0, failed: 0, firstError: '' },
): Promise<CopyFolderResult> {
    const fail = (err: any) => {
        if (err?.code === 'ENOSPC') throw err;
        result.failed++;
        result.firstError ||= String(err?.message || err);
    };
    let entries: fs.Dirent[];
    try {
        entries = await fs.promises.readdir(from, { withFileTypes: true });
        await fs.promises.mkdir(to, { recursive: true });
    } catch (err: any) {
        // No media yet: nothing to copy
        if (err?.code !== 'ENOENT') fail(err);
        return result;
    }
    for (const entry of entries) {
        const source = path.join(from, entry.name);
        const target = path.join(to, entry.name);
        if (entry.isDirectory()) {
            await copyFolder(source, target, opts, result);
            continue;
        }
        if (opts.newerThan !== undefined && !(await changedSince(source, target, opts.newerThan))) continue;
        try {
            await fs.promises.copyFile(source, target);
            result.copied++;
        } catch (err: any) {
            // Deleted since the folder was read: there is nothing to copy any more
            if (err?.code !== 'ENOENT') fail(err);
        }
        opts.onFile?.();
    }
    return result;
}
