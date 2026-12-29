/**
 * dbFileCopy: copies a DB file of several GB while Deplao keeps using it (Settings → data folder). Copying on the main thread froze the window for as long
 * as the disk needed, and a plain copy in the background would catch the file in the middle of a checkpoint.
 *
 *  1. The WAL is emptied into the DB file, then a read transaction is kept open on it. Its reader takes everything from the DB file, and as long as it does,
 *     SQLite lets no checkpoint write there, whoever asks for it: the file stands still. New rows collect in the WAL.
 *  2. The system copies the file, off the main thread, under a temporary name: a copy that was cut off never passes for a DB.
 *  3. finish(): the WAL written meanwhile (small) is copied and the copy gets its real name. All at once on the main thread, right before the switch: a row
 *     written after it stays behind in the old file.
 */
import * as fs from 'fs';

/** The part of a better-sqlite3 connection this needs. */
export interface CopyConn {
    pragma(source: string, options?: { simple?: boolean }): unknown;
    exec(sql: string): unknown;
    prepare(sql: string): { get(...params: any[]): any };
    close(): unknown;
}

export interface DbFileCopyDeps {
    /** Opens a connection of its own to the file. */
    open: (dbPath: string, options: { readonly: boolean }) => CopyConn;
    /** The connection Deplao has open on this file; without one the copy opens its own for the checkpoint. */
    conn?: CopyConn | null;
    sleep?: (ms: number) => Promise<void>;
    copyFile?: (from: string, to: string) => Promise<void>;
}

export interface DbFileCopy {
    /** Puts the copy in place, over what was there. Call it right before the switch, with nothing in between. */
    finish(): void;
    /** Gives up: the temporary file goes away, the old DB is used as before. */
    cancel(): void;
}

/** Written into the WAL while someone reads: tried again this often… */
const EMPTY_WAL_TRIES = 60;
const EMPTY_WAL_WAIT_MS = 500;
const BUSY_TIMEOUT_MS = 5_000;
export const COPYING_SUFFIX = '.copying';

const sizeOf = (file: string): number => {
    try { return fs.statSync(file).size; } catch { return 0; }
};

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** Empties the WAL without waiting on the main thread. false = somebody is reading or writing right now. */
function emptyWal(conn: CopyConn): boolean {
    try {
        conn.pragma('busy_timeout = 0');
        const row = (conn.pragma('wal_checkpoint(TRUNCATE)') as Array<{ busy?: number }> | undefined)?.[0];
        return !row?.busy;
    } finally {
        conn.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    }
}

/** From here on the DB file does not change until the returned reader is closed. null = not possible right now. */
function holdStill(from: string, conn: CopyConn, open: DbFileCopyDeps['open']): CopyConn | null {
    if (!emptyWal(conn)) return null;
    const reader = open(from, { readonly: true });
    let held = false;
    try {
        reader.exec('BEGIN');
        reader.prepare('SELECT COUNT(*) AS n FROM sqlite_master').get();
        // Another program wrote in between: the reader would read from the WAL, and the file could change
        held = sizeOf(`${from}-wal`) === 0;
    } finally {
        if (!held) reader.close();
    }
    return held ? reader : null;
}

export async function copyDbFile(from: string, to: string, deps: DbFileCopyDeps): Promise<DbFileCopy> {
    const sleep = deps.sleep ?? pause;
    const temporary = `${to}${COPYING_SUFFIX}`;
    const own = deps.conn ? null : deps.open(from, { readonly: false });
    const conn = deps.conn ?? own!;
    let reader: CopyConn | null = null;
    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        try { reader?.exec('COMMIT'); } catch { /* closing ends it anyway */ }
        try { reader?.close(); } catch { /* closed */ }
        try { own?.close(); } catch { /* closed */ }
    };
    const cancel = () => {
        release();
        try { fs.rmSync(temporary, { force: true }); } catch { /* still open: overwritten the next time */ }
    };
    try {
        for (let tries = 1; !reader; tries++) {
            reader = holdStill(from, conn, deps.open);
            if (reader) break;
            if (tries >= EMPTY_WAL_TRIES) throw new Error(`The database is busy: ${from}`);
            await sleep(EMPTY_WAL_WAIT_MS);
        }
        await (deps.copyFile ?? fs.promises.copyFile)(from, temporary);
        if (sizeOf(temporary) !== sizeOf(from)) throw new Error(`The copy is not complete: ${temporary}`);
    } catch (err) {
        cancel();
        throw err;
    }
    return {
        cancel,
        finish: () => {
            try {
                // A WAL left there by the DB being replaced would write its old pages into the copy
                for (const old of [to, `${to}-wal`, `${to}-shm`]) fs.rmSync(old, { force: true });
                if (sizeOf(`${from}-wal`) > 0) fs.copyFileSync(`${from}-wal`, `${to}-wal`);
                fs.renameSync(temporary, to);
            } catch (err) {
                cancel();
                throw err;
            }
            release();
        },
    };
}
