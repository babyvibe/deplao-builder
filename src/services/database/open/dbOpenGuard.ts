/**
 * dbOpenGuard: what to do when a DB file does not open. The file holds everything the shop has, and its WAL the newest messages, so nothing here deletes
 * either of them:
 *  - another program holds the file (antivirus, OneDrive, the old Deplao still closing) or the disk answered with an error: tried again for a few seconds;
 *  - SQLite says the file is damaged: once without the -shm (only an index of the WAL, made again by the next open), then with the WAL put aside, because
 *    a WAL left over from another copy of the file makes a good DB look damaged;
 *  - still damaged: the caller asks the person. setDbAside renames the file together with its WAL: no free space needed, done in an instant.
 */
import * as fs from 'fs';
import * as path from 'path';

/**
 * damaged = SQLite cannot read the file; full = no space left; locked = another program holds it, or no permission; io = the disk answered with an error;
 * other = anything else (a statement of ours that fails).
 */
export type DbTrouble = 'damaged' | 'full' | 'locked' | 'io' | 'other';

export function dbTroubleOf(err: any): DbTrouble {
    const code = String(err?.code || '');
    const text = String(err?.message ?? err ?? '');
    if (/^SQLITE_(CORRUPT|NOTADB)/.test(code) || /malformed|file is not a database/i.test(text)) return 'damaged';
    if (/^SQLITE_FULL/.test(code) || code === 'ENOSPC' || /database or disk is full/i.test(text)) return 'full';
    if (/^SQLITE_(BUSY|LOCKED|CANTOPEN|READONLY|PERM|PROTOCOL)/.test(code) || /^(EBUSY|EPERM|EACCES)$/.test(code)
        || /database (table )?is locked|unable to open database file|readonly database/i.test(text)) return 'locked';
    if (/^SQLITE_IOERR/.test(code) || code === 'EIO' || /disk I\/O error/i.test(text)) return 'io';
    return 'other';
}

/** Less free space than this and a file that does not open: the full disk is the reason (SQLite reports it as an I/O error in some cases). */
const NO_SPACE_BYTES = 20 * 1024 * 1024;

/** dbTroubleOf, with a look at the free space of the drive. */
export function openTroubleOf(err: any, dbPath: string): DbTrouble {
    const trouble = dbTroubleOf(err);
    if (trouble !== 'io' && trouble !== 'locked' && trouble !== 'other') return trouble;
    try {
        const disk = fs.statfsSync(path.dirname(dbPath));
        if (Number(disk.bavail) * Number(disk.bsize) < NO_SPACE_BYTES) return 'full';
    } catch { /* not known */ }
    return trouble;
}

export const OPEN_RETRY_WAITS_MS: readonly number[] = [200, 500, 1_000, 2_000, 3_000];

export interface OpenGuardDeps {
    log?: (msg: string) => void;
    sleep?: (ms: number) => Promise<void>;
    waitsMs?: readonly number[];
    now?: () => number;
}

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * Closes a connection whose opening failed and leaves the files as they are. The last connection to close writes the WAL into the DB file, and when that WAL
 * belongs to another copy of the file (a backup copied in by hand, next to the old WAL), a good file would be damaged for good. A read-only connection that
 * closes last writes nothing.
 */
export function closeUntouched(conn: { close(): unknown }, openReadonly: () => { prepare(sql: string): { get(): unknown }; close(): unknown }): void {
    let last: ReturnType<typeof openReadonly> | null = null;
    try {
        last = openReadonly();
        last.prepare('PRAGMA user_version').get(); // takes its place at the WAL
    } catch { /* not readable at all */ }
    try { conn.close(); } catch { /* closed */ }
    try { last?.close(); } catch { /* closed */ }
}

/**
 * Runs `open` until it works. `open` must leave nothing open when it throws (Windows refuses to rename an open file) and close what it opened with
 * closeUntouched(). The first try happens at once, before this function gives the turn back: restoring a copy replaces the file and opens it again with
 * nothing in between.
 */
export async function openPatiently<T>(dbPath: string, open: () => T, deps: OpenGuardDeps = {}): Promise<T> {
    const waits = deps.waitsMs ?? OPEN_RETRY_WAITS_MS;
    for (let attempt = 0; ; attempt++) {
        try {
            return open();
        } catch (err: any) {
            const trouble = dbTroubleOf(err);
            if (trouble === 'damaged') return openWithoutSideFiles(dbPath, open, err, deps);
            if ((trouble !== 'locked' && trouble !== 'io') || attempt >= waits.length) throw err;
            deps.log?.(`${path.basename(dbPath)} did not open (${err?.code || err?.message || err}), trying again in ${waits[attempt]} ms`);
        }
        await (deps.sleep ?? pause)(waits[attempt]);
    }
}

const sizeOf = (file: string): number => {
    try { return fs.statSync(file).size; } catch { return 0; }
};

const removeQuietly = (file: string): boolean => {
    try { fs.unlinkSync(file); return true; } catch { return false; }
};

function openWithoutSideFiles<T>(dbPath: string, open: () => T, firstError: any, deps: OpenGuardDeps): T {
    const wal = `${dbPath}-wal`;
    const shm = `${dbPath}-shm`;
    const tryOpen = (): { opened: T } | null => {
        try {
            return { opened: open() };
        } catch (err) {
            if (dbTroubleOf(err) !== 'damaged') throw err;
            return null;
        }
    };
    if (removeQuietly(shm)) {
        const again = tryOpen();
        if (again) return again.opened;
    }
    if (sizeOf(wal) > 0) {
        const aside = `${wal}.aside-${(deps.now ?? Date.now)()}`;
        try {
            fs.renameSync(wal, aside);
        } catch {
            throw firstError;
        }
        let again: { opened: T } | null = null;
        try {
            removeQuietly(shm);
            again = tryOpen();
        } finally {
            if (!again) {
                // The WAL was not the reason: back in its place, nothing is lost
                removeQuietly(wal);
                fs.renameSync(aside, wal);
            }
        }
        if (again) {
            deps.log?.(`${path.basename(dbPath)} opened without its WAL, kept as ${aside}`);
            return again.opened;
        }
    }
    throw firstError;
}

/**
 * Moves a damaged DB out of the way: `<db>.corrupt-<time>.bak`, its WAL next to it under the same name so that a repair tool finds both. Returns the new
 * path ('' = there was no file). Throws when the file cannot be moved: nothing has changed then.
 */
export function setDbAside(dbPath: string, now: number = Date.now()): string {
    const aside = `${dbPath}.corrupt-${now}.bak`;
    const wal = `${dbPath}-wal`;
    const hasFile = fs.existsSync(dbPath);
    if (hasFile) fs.renameSync(dbPath, aside);
    if (fs.existsSync(wal)) {
        try {
            fs.renameSync(wal, `${aside}-wal`);
        } catch (err) {
            // A new DB next to the old WAL would take pages out of it
            if (hasFile) fs.renameSync(aside, dbPath);
            throw err;
        }
    }
    removeQuietly(`${dbPath}-shm`);
    return hasFile ? aside : '';
}
