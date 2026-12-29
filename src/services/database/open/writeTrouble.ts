/**
 * writeTrouble: writes that fail while the app runs.
 *
 * The lock. Another program holds the write lock of the DB file (a DB tool with an open transaction, a second Deplao): SQLite waits for it on the main thread,
 * LOCK_WAIT_MS per statement, and with messages coming in the window would stand still for as long as that program goes on. After the first write that waited
 * in vain the next ones wait less and less; the first one that works puts the full wait back. Reading is not affected (WAL).
 *
 * The person. A full disk, a disk that answers with errors, a damaged file or a lock that stays: new messages are not saved, and nothing in the window shows
 * it. onTrouble reports each kind once (again after TELL_AGAIN_MS while it goes on), onOver when writes have worked for a while.
 */
import { dbTroubleOf } from './dbOpenGuard';

export type SaveTrouble = 'full' | 'io' | 'locked' | 'damaged';

/** better-sqlite3's own default. */
export const LOCK_WAIT_MS = 5_000;
/** Waits after the 1st, 2nd… write that did not get the lock: a program that needs some seconds costs few writes, one that keeps the lock costs no time. */
export const SHORT_LOCK_WAITS_MS: readonly number[] = [1_000, 1_000, 500, 500, 150];
export const TELL_AGAIN_MS = 10 * 60_000;
/** Writes work again: a full disk still takes some of them, so only this long without a failure means that it is over. */
export const CALM_MS = 30_000;

export interface WriteConn {
    pragma(source: string): unknown;
}

export interface WriteWatchDeps {
    onTrouble(kind: SaveTrouble): void;
    onOver(): void;
    now?: () => number;
}

const isLock = (err: any): boolean => /^SQLITE_BUSY/.test(String(err?.code || '')) || /database is locked/i.test(String(err?.message || ''));

export class WriteWatch {
    /** Writes in a row that did not get the lock, per connection. */
    private readonly waitedInVain = new WeakMap<WriteConn, number>();
    private readonly toldAt = new Map<SaveTrouble, number>();
    /** Errors already looked at: a statement inside a transaction fails twice, once by itself and once with the transaction. */
    private readonly seen = new WeakSet<object>();
    /** 0 = nothing is wrong: all that is looked at after a write that worked. */
    private lastFailureAt = 0;

    constructor(private readonly deps: WriteWatchDeps) {}

    failed(conn: WriteConn | null, err: unknown): void {
        if (err && typeof err === 'object') {
            if (this.seen.has(err)) return;
            this.seen.add(err);
        }
        if (isLock(err)) {
            const times = (conn ? this.waitedInVain.get(conn) ?? 0 : 0) + 1;
            this.lastFailureAt = this.now();
            if (conn) {
                this.waitedInVain.set(conn, times);
                this.setWait(conn, SHORT_LOCK_WAITS_MS[Math.min(times, SHORT_LOCK_WAITS_MS.length) - 1]);
            }
            // One write that waited in vain can be anything; the second in a row means that someone keeps the file
            if (times >= 2) this.tell('locked');
            return;
        }
        const kind = dbTroubleOf(err);
        if (kind === 'full' || kind === 'io' || kind === 'damaged') this.tell(kind);
    }

    worked(conn: WriteConn): void {
        if (!this.lastFailureAt) return;
        if (this.waitedInVain.delete(conn)) this.setWait(conn, LOCK_WAIT_MS);
        const calm = this.now() - this.lastFailureAt;
        if (calm >= 0 && calm < CALM_MS) return;
        this.lastFailureAt = 0;
        if (!this.toldAt.size) return;
        // A damaged page stays damaged: that other writes work says nothing about it
        const damagedAt = this.toldAt.get('damaged');
        this.toldAt.clear();
        if (damagedAt !== undefined) this.toldAt.set('damaged', damagedAt);
        this.deps.onOver();
    }

    /** Also for a read that found the file damaged or the disk failing. */
    tell(kind: SaveTrouble): void {
        const now = this.now();
        this.lastFailureAt = now;
        const last = this.toldAt.get(kind);
        if (last !== undefined && now >= last && now - last < TELL_AGAIN_MS) return;
        this.toldAt.set(kind, now);
        this.deps.onTrouble(kind);
    }

    private now(): number {
        return (this.deps.now ?? Date.now)();
    }

    private setWait(conn: WriteConn, ms: number): void {
        try { conn.pragma(`busy_timeout = ${ms}`); } catch { /* closing */ }
    }
}
