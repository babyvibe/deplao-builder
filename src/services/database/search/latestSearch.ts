/**
 * A search box asks again after every few letters. On a busy disk the answers for the first letters would come one after the other before the one the
 * person waits for: a newer search of the same box makes the older ones stop before their next statement.
 */
export class LatestSearches {
    private readonly latest = new Map<string, number>();
    private started = 0;

    /** A new search of the box `key`. The result tells later whether it is still the newest one there. */
    start(key: string): () => boolean {
        this.started += 1;
        const mine = this.started;
        this.latest.set(key, mine);
        return () => this.latest.get(key) === mine;
    }
}

/** Nobody waits for this answer any more. */
export class SearchDropped extends Error {
    constructor() {
        super('search replaced by a newer one');
        this.name = 'SearchDropped';
    }
}
