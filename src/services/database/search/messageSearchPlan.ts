/**
 * One page of the message search: the newest messages matching a word, without reading every match.
 *
 * The word index (messages_fts) lists the matching messages in the order they were stored, not by time, and a common word matches tens of
 * thousands of them: reading them all to sort them by time took 17,500 to 23,000 page reads on a real DB, minutes on a busy disk.
 * The indexes of `messages` hold the account, the conversation or the kind of chat, the time and the rowid. So a common word is looked for from the
 * newest message back, one stretch of time after the other: the messages of a stretch are listed from the index alone and compared with
 * the matches, only the messages of the page are read. The commoner the word, the sooner the page is full.
 * A rare word is the other way round (few messages to read, a long way back to find them): every match is read and sorted.
 *
 * Both ways give the exact newest matches. Only a word with too many matches to read them all, and hardly any among the newest messages of
 * the accounts searched, ends with the matches stored last.
 *
 * The index finds nothing (a piece inside a word, "freeship" for "ship", an emoji): LIKE on the newest messages of each account.
 */
import {
    buildMessageFtsQuery, messageSearchBodySql, MESSAGE_SEARCH_FTS_CANDIDATES, MESSAGE_SEARCH_FULL_SORT_MAX, MESSAGE_SEARCH_READ_EVERY,
    MESSAGE_SEARCH_RECENT_SCAN,
} from '../../../shared/chat/messageSearch';
import { escapeLikePattern } from '../../../shared/chat/searchFold';
import { readAll, readOne, type ReadPlan } from '../read/readPlan';
import {
    messageSearchIndexFilter, messageSearchPlaceFilter, messageSearchRowFilter, messageSearchRowOnlyFilter, searchTimeOf,
    type MessageSearchFilters,
} from './messageSearchFilters';

export interface MessageSearchRequest {
    /** Accounts searched. */
    owners: string[];
    text: string;
    filters: MessageSearchFilters;
    limit: number;
    offset: number;
    /** contacts.zalo_hidden exists in this database. */
    hiddenColumn: boolean;
    /** messages_fts can be used (it exists and is not damaged). */
    useIndex: boolean;
}

/** What the ways of finding the newest matches may cost. A test lowers them. */
export interface SearchLimits {
    /** Up to this many matches, all of them are read: cheaper than looking anywhere else. */
    readEvery: number;
    /** More matches than this are never all read. */
    readEveryMax: number;
    /** Reading one match costs as much as going back over this many messages (2 pages of the file against 100 index entries in one). */
    entriesPerMatch: number;
    /** A stretch of time has at least about this many messages… */
    minStretch: number;
    /** …and all stretches together at most this many, for a word with too many matches to read them all. */
    maxLooked: number;
    /** Text inside a word: messages looked at in one statement, per account, and how long to go on. */
    textStep: number;
    textPerAccount: number;
    textMs: number;
}

export const SEARCH_LIMITS: SearchLimits = {
    readEvery: MESSAGE_SEARCH_READ_EVERY,
    readEveryMax: MESSAGE_SEARCH_FULL_SORT_MAX,
    entriesPerMatch: 200,
    minStretch: 2_000,
    maxLooked: 600_000,
    textStep: 1_000,
    textPerAccount: MESSAGE_SEARCH_RECENT_SCAN,
    textMs: 3_000,
};

const DAY_MS = 24 * 60 * 60_000;
/** Matches come in clumps: a stretch is taken this much longer than the average says. */
const STRETCH_MARGIN = 1.3;
/** Tries to find a stretch of the size wanted. */
const STRETCH_TRIES = 24;

interface Match {
    id: number;
    ts: number;
}

/** The messages of `from` (included) to the end of the stretch before it. `from` null: no older ones are left. */
interface Stretch {
    from: number | null;
    count: number;
    lowId: number;
    highId: number;
}

const accounts = (owners: string[]): string => `m.owner_zalo_id IN (${owners.map(() => '?').join(', ')})`;
const between = (low: number, value: number, high: number): number => Math.min(high, Math.max(low, value));

export function* messageSearchPage(req: MessageSearchRequest, limits: SearchLimits = SEARCH_LIMITS): ReadPlan<{ rows: any[]; hasMore: boolean }> {
    const wanted = req.offset + req.limit + 1;
    const match = req.useIndex ? buildMessageFtsQuery(req.text) : null;
    let found: Match[] = [];
    if (match) {
        const counted: any = yield readOne('SELECT count(*) AS n FROM messages_fts WHERE messages_fts MATCH ?', [match]);
        // No answer: the index cannot be asked
        if (!counted) return yield* messageSearchPage({ ...req, useIndex: false }, limits);
        const matches = Number(counted.n) || 0;
        if (matches > 0) found = yield* newestMatches(req, match, matches, wanted, limits);
    }
    if (found.length === 0) found = yield* newestWithText(req, wanted, limits);
    const page = found.slice(req.offset, req.offset + req.limit);
    return { rows: yield* messageRows(page.map((m) => m.id)), hasMore: found.length > req.offset + req.limit };
}

function* newestMatches(req: MessageSearchRequest, match: string, matches: number, wanted: number, limits: SearchLimits): ReadPlan<Match[]> {
    if (matches <= limits.readEvery) return yield* everyMatch(req, match, wanted);
    const canReadEvery = matches <= limits.readEveryMax;
    const place = messageSearchPlaceFilter(req.filters);
    const edge: any = yield readOne(
        `SELECT (SELECT max(rowid) FROM messages) AS last_id, max(ts) AS newest FROM (
             SELECT (SELECT max(m.timestamp) FROM messages AS m WHERE m.owner_zalo_id = account.value${place.sql}) AS ts FROM json_each(?) AS account)`,
        [...place.params, JSON.stringify(req.owners)]);
    // null: these accounts have no message there
    if (edge && edge.newest === null) return [];

    const budget = canReadEvery ? matches * limits.entriesPerMatch : limits.maxLooked;
    const upTo = searchTimeOf(req.filters.toTs);
    let top = Math.min(Number(edge?.newest) || 0, upTo ?? Infinity) + 1;
    /** Matches per message: the average of the whole DB first, then what the last stretch had. */
    let share = matches / Math.max(matches, Number(edge?.last_id) || 0);
    let looked = 0;
    const found: Match[] = [];
    for (;;) {
        const size = Math.max(limits.minStretch, Math.ceil(((wanted - found.length) / share) * STRETCH_MARGIN));
        // Too far back for this word, unless little is left to look through (a small account, one conversation)
        const stretch: Stretch | null = looked + size > budget
            ? yield* allThatIsLeft(req, top, Math.floor((budget - looked) / 5))
            : yield* stretchBefore(req, top, looked > 0 ? Math.min(size, looked * 8) : size);
        if (!stretch) break;
        const rows: Match[] = stretch.count === 0 ? [] : yield* matchesInStretch(req, match, top, stretch, wanted - found.length);
        found.push(...rows);
        if (stretch.from === null || found.length >= wanted) return found;
        looked += stretch.count;
        share = Math.max(rows.length, 0.5) / Math.max(1, stretch.count);
        top = stretch.from;
    }
    if (canReadEvery) return yield* everyMatch(req, match, wanted);
    const seen = new Set(found.map((m) => m.id));
    const others: Match[] = yield* matchesStoredLast(req, match, wanted);
    return [...found, ...others.filter((m) => !seen.has(m.id))].slice(0, wanted);
}

/** Every match read and sorted by time. */
function everyMatch(req: MessageSearchRequest, match: string, wanted: number): ReadPlan<Match[]> {
    return sortedMatches(req, 'messages_fts MATCH ?', match, wanted);
}

/** The matches stored last, sorted by time. */
function matchesStoredLast(req: MessageSearchRequest, match: string, wanted: number): ReadPlan<Match[]> {
    return sortedMatches(
        req, `f.rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ? ORDER BY rowid DESC LIMIT ${MESSAGE_SEARCH_FTS_CANDIDATES})`,
        match, wanted);
}

function* sortedMatches(req: MessageSearchRequest, matching: string, match: string, wanted: number): ReadPlan<Match[]> {
    const filter = messageSearchRowFilter(req.filters, req.hiddenColumn);
    return yield readAll(
        `SELECT m.rowid AS id, m.timestamp AS ts FROM messages_fts AS f CROSS JOIN messages AS m ON m.rowid = f.rowid
         WHERE ${matching} AND ${accounts(req.owners)}${filter.sql}
         ORDER BY m.timestamp DESC, m.rowid DESC LIMIT ?`,
        [match, ...req.owners, ...filter.params, wanted]);
}

/**
 * The matches of one stretch. `+m.rowid`: without the plus SQLite asks the word index once per message instead of checking each message against the
 * list of matches. CAST: a JS number arrives as REAL, which FTS5 does not take as a limit of its own.
 */
function* matchesInStretch(req: MessageSearchRequest, match: string, top: number, stretch: Stretch, wanted: number): ReadPlan<Match[]> {
    const place = messageSearchPlaceFilter(req.filters);
    const rest = messageSearchRowOnlyFilter(req.filters, req.hiddenColumn);
    return yield readAll(
        `SELECT m.rowid AS id, m.timestamp AS ts FROM messages AS m
         WHERE ${accounts(req.owners)}${place.sql} AND m.timestamp < ?${stretch.from === null ? '' : ' AND m.timestamp >= ?'}
           AND +m.rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?
                            AND rowid >= CAST(? AS INTEGER) AND rowid <= CAST(? AS INTEGER))${rest.sql}
         ORDER BY m.timestamp DESC, m.rowid DESC LIMIT ?`,
        [...req.owners, ...place.params, top, ...(stretch.from === null ? [] : [stretch.from]), match, stretch.lowId, stretch.highId, ...rest.params, wanted]);
}

/** The messages before `top`, back to `from`: how many (at most `max` are counted) and their rowids. Read from the index alone. */
function* countBefore(req: MessageSearchRequest, top: number, from: number | null, max: number): ReadPlan<Stretch> {
    const place = messageSearchPlaceFilter(req.filters);
    const row: any = yield readOne(
        `SELECT count(*) AS n, min(id) AS low_id, max(id) AS high_id FROM (
             SELECT m.rowid AS id FROM messages AS m WHERE ${accounts(req.owners)}${place.sql} AND m.timestamp < ?${from === null ? '' : ' AND m.timestamp >= ?'} LIMIT ?)`,
        [...req.owners, ...place.params, top, ...(from === null ? [] : [from]), max]);
    return { from, count: Number(row?.n) || 0, lowId: Number(row?.low_id) || 0, highId: Number(row?.high_id) || 0 };
}

/** Everything older than `top`, null when that is more than `max` messages. */
function* allThatIsLeft(req: MessageSearchRequest, top: number, max: number): ReadPlan<Stretch | null> {
    if (max < 1) return null;
    const oldest = searchTimeOf(req.filters.fromTs);
    const left = yield* countBefore(req, top, oldest, max + 1);
    return left.count > max ? null : { ...left, from: null };
}

/**
 * A stretch of about `size` messages before `top`. How many messages a day has is not known (a chat history loaded last month can put a
 * year of messages into one stretch): the length is tried on the index and corrected. null: no length fits.
 */
function* stretchBefore(req: MessageSearchRequest, top: number, size: number): ReadPlan<Stretch | null> {
    const oldest = searchTimeOf(req.filters.fromTs);
    const most = size * 3;
    let length = DAY_MS;
    let tooShort = 0;
    let tooLong = 0;
    const middle = (): number => Math.sqrt(Math.max(1, tooShort) * tooLong);
    for (let i = 0; i < STRETCH_TRIES; i += 1) {
        const start = Math.floor(top - length);
        const toTheEnd = start <= (oldest ?? 0);
        const stretch: Stretch = yield* countBefore(req, top, toTheEnd ? oldest : start, most + 1);
        if (stretch.count > most) {
            tooLong = toTheEnd ? top - (oldest ?? 0) : length;
            // One millisecond holds them all
            if (tooLong <= 1) return null;
            length = middle();
        } else if (toTheEnd || stretch.count >= size / 2) {
            return toTheEnd ? { ...stretch, from: null } : stretch;
        } else {
            tooShort = length;
            length = tooLong ? middle() : length * between(2, size / Math.max(1, stretch.count), 16);
        }
    }
    return null;
}

/**
 * The newest messages with this text anywhere in them, for what the word index cannot find: the newest messages of each account first, then the ones
 * before them, until the page is full, `textPerAccount` of each were looked at or it has taken `textMs`. The text of a message is taken from the index
 * (short rows, about a tenth of the pages of `messages`), from the message itself when it is not there yet.
 */
function* newestWithText(req: MessageSearchRequest, wanted: number, limits: SearchLimits): ReadPlan<Match[]> {
    const like = `%${escapeLikePattern(req.text)}%`;
    const inIndex = messageSearchIndexFilter(req.filters);
    const rest = messageSearchRowOnlyFilter(req.filters, req.hiddenColumn);
    const body = messageSearchBodySql('m');
    const recent = `WITH recent AS MATERIALIZED (SELECT rowid AS id, timestamp AS ts FROM messages WHERE owner_zalo_id = ?${inIndex.sql}
                    ORDER BY timestamp DESC LIMIT ? OFFSET ?)`;
    // A value, not EXISTS: SQLite turns EXISTS into a join and would read every one of these messages
    const message = '(SELECT 1 FROM messages AS m WHERE m.rowid = recent.id';
    // The last row: how many messages were looked at, and the oldest of them
    const looked = 'UNION ALL SELECT NULL, min(ts), count(*) FROM recent';
    const sql = req.useIndex
        ? `${recent} SELECT recent.id AS id, recent.ts AS ts, 0 AS n FROM recent LEFT JOIN messages_fts AS f ON f.rowid = recent.id
           WHERE CASE WHEN f.rowid IS NULL THEN ${message} AND ${body} LIKE ? ESCAPE '\\') = 1 ELSE f.body LIKE ? ESCAPE '\\' END
             ${rest.sql ? `AND ${message}${rest.sql}) = 1` : ''} ${looked}`
        : `${recent} SELECT recent.id AS id, recent.ts AS ts, 0 AS n FROM recent WHERE ${message} AND ${body} LIKE ? ESCAPE '\\'${rest.sql}) = 1 ${looked}`;
    const startedAt = Date.now();
    let found: Match[] = [];
    /** Accounts with older messages, and the time of the oldest one looked at. */
    let left = req.owners.map((owner) => ({ owner, oldest: Infinity }));
    for (let skip = 0; left.length > 0 && skip < limits.textPerAccount; skip += limits.textStep) {
        const more: typeof left = [];
        for (const { owner, oldest } of left) {
            // The page is full with newer messages than this account still has
            if (found.length >= wanted && found[wanted - 1].ts > oldest) continue;
            if (Date.now() - startedAt >= limits.textMs) return found;
            const rows: Array<{ id: number | null; ts: number | null; n: number }> = yield readAll(
                sql, [owner, ...inIndex.params, limits.textStep, skip, like, ...(req.useIndex ? [like] : []), ...rest.params]);
            const seen = rows.find((row) => row.id === null);
            const matches = rows.filter((row) => row.id !== null).map((row) => ({ id: Number(row.id), ts: Number(row.ts) }));
            found = newestFirst([...found, ...matches], wanted);
            if (seen && seen.n >= limits.textStep) more.push({ owner, oldest: Number(seen.ts) });
        }
        left = more;
    }
    return found;
}

const newestFirst = (matches: Match[], wanted: number): Match[] => matches.sort((a, b) => b.ts - a.ts || b.id - a.id).slice(0, wanted);

/** The message rows of a page, in the order of `ids`, each with the text it was found by. */
function* messageRows(ids: number[]): ReadPlan<any[]> {
    if (ids.length === 0) return [];
    const rows: any[] = yield readAll(
        `SELECT m.rowid AS search_id, m.*, ${messageSearchBodySql('m')} AS search_text FROM messages AS m WHERE m.rowid IN (${ids.map(() => '?').join(', ')})`, ids);
    const byId = new Map(rows.map(({ search_id: id, ...row }) => [Number(id), row]));
    return ids.map((id) => byId.get(Number(id))).filter(Boolean);
}
