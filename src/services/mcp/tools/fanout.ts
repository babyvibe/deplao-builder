/**
 * fanout.ts: one list over several accounts, newest first, with a cursor that stays correct.
 *
 * Every account answers one page of its own list (already sorted newest first) at its own offset. The pages are merged by
 * the same key the database sorted by, the first `limit` rows are shown, and the cursor keeps ONE offset PER ACCOUNT: the
 * old offset plus how many rows of that account were shown. So no row is shown twice and none is skipped, whatever the mix
 * of accounts on a page. (Rows that change while the agent pages can still shift a row: a list that moves under the reader.)
 */
import { z } from 'zod';

export interface AccountPage<Row> {
    accountId: string;
    /** Newest first, as the account's list is sorted. */
    rows: Row[];
    /** The account may have more rows after this page (the API said so, or the page came back full). */
    mayHaveMore: boolean;
}

export interface MergedRow<Row> {
    accountId: string;
    row: Row;
}

/** Offsets per account, as kept in a cursor. */
export const offsetsSchema = z.record(z.string(), z.number().int().min(0));
export type Offsets = z.infer<typeof offsetsSchema>;

/**
 * The newest `take` rows of all pages. `key` must be the value each account sorted by (descending). On equal keys the
 * account listed first wins, then the order inside the account.
 */
export function mergeNewestFirst<Row>(pages: ReadonlyArray<AccountPage<Row>>, key: (row: Row) => number, take: number): Array<MergedRow<Row>> {
    const cursor = pages.map(() => 0);
    const out: Array<MergedRow<Row>> = [];
    while (out.length < take) {
        let best = -1;
        let bestKey = -Infinity;
        for (let i = 0; i < pages.length; i++) {
            const row = pages[i].rows[cursor[i]];
            if (row === undefined) continue;
            const k = Number(key(row)) || 0;
            if (best === -1 || k > bestKey) {
                best = i;
                bestKey = k;
            }
        }
        if (best === -1) break;
        out.push({ accountId: pages[best].accountId, row: pages[best].rows[cursor[best]++] });
    }
    return out;
}

/** The offsets of the page after this one: the old offset of every covered account plus the rows of it that were shown. */
export function nextOffsets(previous: Offsets, covered: readonly string[], shown: ReadonlyArray<{ accountId: string }>): Offsets {
    const next: Offsets = {};
    for (const id of covered) next[id] = previous[id] ?? 0;
    for (const item of shown) next[item.accountId] = (next[item.accountId] ?? 0) + 1;
    return next;
}

/** Is there anything after the rows shown: rows fetched but not shown, or accounts that may hold more. */
export function moreAfter<Row>(pages: ReadonlyArray<AccountPage<Row>>, shown: ReadonlyArray<{ accountId: string }>): boolean {
    const taken = new Map<string, number>();
    for (const item of shown) taken.set(item.accountId, (taken.get(item.accountId) ?? 0) + 1);
    return pages.some(page => (taken.get(page.accountId) ?? 0) < page.rows.length || page.mayHaveMore);
}
