/**
 * Merges the segments of the message search index (messages_fts) in the background, in small steps.
 *
 * Every saved message leaves a small segment in an FTS5 index, and a search looks at every segment, so they have to be merged from time to time. FTS5 does
 * that inside the INSERT that happens to come next: one message in 64 rewrote hundreds of pages (350 read, 800 written; measured with 2 million messages),
 * and the window stood still for that long, seconds on a busy disk. Here:
 *  - FTS5's own merging is off while this app has the DB open (setOwnMerging). What is left of it: 16 segments on one level are merged at once, which
 *    stays small as long as the steps below run;
 *  - runMessageSearchMerge merges between other work, FTS_MERGE_PAGES at a time;
 *  - a merge of large segments waits until nobody is using the machine (mayMergeLarge): their pages are old and have to come from the disk.
 * When the DB is closed FTS5 merges by itself again: an older Deplao on the same DB does not run these steps.
 *
 * The functions take the connection, so the tests run them on node:sqlite.
 */
import type { SqlConn } from './messageSearchIndex';

/** FTS5's default for `automerge`. */
const FTS_DEFAULT_AUTOMERGE = 4;
/** Segments on one level before a background step merges them (FTS5's `usermerge`, never changed). */
export const FTS_MERGE_SEGMENTS = 4;
/** Index pages one step writes, more when a very common word is in the way (FTS5 stops only between two words). */
export const FTS_MERGE_PAGES = 16;
/** Pages of the segments to merge together (about 65 messages each) from which the merge waits for an idle machine. */
export const LARGE_MERGE_PAGES = 300;

export interface FtsLevel {
    /** > 0: the first `merging` segments of this level are being merged right now. */
    merging: number;
    /** Pages of each segment. */
    segments: number[];
}

/** SQLite varint at `at`: [value, next offset]. */
function varint(buf: Uint8Array, at: number): [number, number] {
    let value = 0;
    for (let i = 0; i < 8; i++) {
        const byte = buf[at + i];
        if (byte === undefined) throw new Error('short record');
        value = value * 128 + (byte & 0x7f);
        if (!(byte & 0x80)) return [value, at + i + 1];
    }
    return [value * 256 + buf[at + 8], at + 9];
}

/** Levels of the index, smallest segments first; null = no index, or a record this code does not know. */
export function readIndexLevels(conn: SqlConn): FtsLevel[] | null {
    try {
        // Record 10 of an FTS5 index = its structure: cookie, [marker of the second layout], levels, segments, write counter, then each level
        const row = conn.prepare('SELECT block FROM messages_fts_data WHERE id = 10').get();
        const buf = row?.block as Uint8Array | undefined;
        if (!buf || buf.length < 7) return null;
        const second = buf[4] === 0xff && buf[5] === 0 && buf[6] === 0 && buf[7] === 1;
        let at = second ? 8 : 4;
        const next = () => { const [value, to] = varint(buf, at); at = to; return value; };
        const levelCount = next();
        next();
        next();
        const levels: FtsLevel[] = [];
        for (let l = 0; l < levelCount; l++) {
            const merging = next();
            const count = next();
            const segments: number[] = [];
            for (let s = 0; s < count; s++) {
                next();
                const first = next();
                const last = next();
                if (second) for (let k = 0; k < 5; k++) next();
                segments.push(last - first + 1);
            }
            levels.push({ merging, segments });
        }
        return levels;
    } catch {
        return null;
    }
}

export interface NextMerge {
    level: number;
    /** Pages of the segments it reads and removes on the way. */
    pages: number;
}

/** What the next ('merge', n) works on, chosen the way FTS5 chooses (fts5IndexMerge): a merge under way, else the level with the most segments. */
export function nextMerge(levels: FtsLevel[], minSegments = FTS_MERGE_SEGMENTS): NextMerge | null {
    let best = -1;
    let most = 0;
    for (let l = 0; l < levels.length; l++) {
        const { merging, segments } = levels[l];
        if (merging) {
            if (merging > most) { best = l; most = minSegments; }
            break;
        }
        if (segments.length > most) { best = l; most = segments.length; }
    }
    if (best < 0 || most < minSegments) return null;
    const { merging, segments } = levels[best];
    const inputs = merging ? segments.slice(0, merging) : segments;
    return { level: best, pages: inputs.reduce((sum, n) => sum + n, 0) };
}

/** A DB opens (on) / is about to close (off): who merges, the steps of this file or FTS5 while saving. The setting is stored in the index. */
export function setOwnMerging(conn: SqlConn, on: boolean): void {
    const table = conn.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts_config'").get();
    if (!table) return;
    const stored = conn.prepare("SELECT v FROM messages_fts_config WHERE k = 'automerge'").get()?.v;
    const now = stored === undefined || stored === null ? FTS_DEFAULT_AUTOMERGE : Number(stored);
    const wanted = on ? 0 : FTS_DEFAULT_AUTOMERGE;
    // The number is written into the statement: bound numbers arrive as REAL, which FTS5 refuses here
    if (now !== wanted) conn.exec(`INSERT INTO messages_fts(messages_fts, rank) VALUES('automerge', ${wanted})`);
}

/** One small step if a level is full. false = nothing to merge (or only large segments, `large` = also those). */
export function mergeIfNeeded(conn: SqlConn, large = false): boolean {
    const levels = readIndexLevels(conn);
    const next = levels && nextMerge(levels);
    if (!next || (next.pages >= LARGE_MERGE_PAGES && !large)) return false;
    mergeStep(conn);
    return true;
}

export function mergeStep(conn: SqlConn, pages = FTS_MERGE_PAGES): void {
    conn.exec(`INSERT INTO messages_fts(messages_fts, rank) VALUES('merge', ${Math.max(1, Math.floor(pages))})`);
}

export interface MergeRunDeps {
    /** The DB; null or another connection = it was closed / switched: stop. */
    conn: () => SqlConn | null;
    sleep: (ms: number) => Promise<void>;
    now: () => number;
    /** > 0 = not now (asleep, the disk is struggling…): the caller tries again later. */
    holdMs: () => number;
    /** Nobody is using the machine: a merge of large segments may run. */
    mayMergeLarge: () => boolean;
}

/** Pause after a step = the time it took × this, at least MIN_PAUSE_MS. */
const REST_RATIO = 4;
const MIN_PAUSE_MS = 30;
const MAX_PAUSE_MS = 1_000;

/** Merges until no level is full. 'later' = a busy machine, call again. */
export async function runMessageSearchMerge(deps: MergeRunDeps): Promise<'done' | 'later' | 'stopped'> {
    const target = deps.conn();
    if (!target) return 'stopped';
    for (;;) {
        if (deps.holdMs() > 0) return 'later';
        const t0 = deps.now();
        if (!mergeIfNeeded(target, deps.mayMergeLarge())) return 'done';
        const took = deps.now() - t0;
        await deps.sleep(Math.max(MIN_PAUSE_MS, Math.min(MAX_PAUSE_MS, took * REST_RATIO)));
        if (deps.conn() !== target) return 'stopped';
    }
}
