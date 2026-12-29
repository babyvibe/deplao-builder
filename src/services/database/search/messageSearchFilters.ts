/**
 * Filters of the message search (DatabaseService.searchMessagesPage), as SQL conditions. They are split by who can answer them:
 *  - the indexes of `messages` hold the account, the conversation or the kind of chat, and the time (messageSearchIndexFilter,
 *    messageSearchPlaceFilter): checked without reading a message;
 *  - who wrote it and hidden chats need the message row (messageSearchRowOnlyFilter).
 */

export interface MessageSearchFilters {
    /** Only this conversation (the search box of the chat window). */
    threadId?: string;
    /** Only 1-1 chats ('user') or only groups ('group'). */
    threadType?: 'user' | 'group';
    /** Only messages of the other side ('them') or of the account itself ('me'). */
    sender?: 'them' | 'me';
    /** Only messages of this time range (epoch ms, both ends included). */
    fromTs?: number;
    toTs?: number;
    /** Leaves out the conversations hidden with a PIN on Zalo (contacts.zalo_hidden). */
    excludeHidden?: boolean;
}

/** `sql` starts with " AND " or is empty. */
export interface SqlConditions {
    sql: string;
    params: Array<string | number>;
}

type Condition = [sql: string, value: string | number];

const joined = (parts: Condition[]): SqlConditions => ({
    sql: parts.map(([sql]) => ` AND ${sql}`).join(''),
    params: parts.map(([, value]) => value),
});

/** A usable time (epoch ms), null = no limit. */
export function searchTimeOf(value: unknown): number | null {
    const ms = Math.floor(Number(value));
    return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function threadTypeOf(value: unknown): 0 | 1 | null {
    return value === 'user' ? 0 : value === 'group' ? 1 : null;
}

function placeConditions(prefix: string, filters: MessageSearchFilters): Condition[] {
    if (filters.threadId) return [[`${prefix}thread_id = ?`, String(filters.threadId)]];
    const type = threadTypeOf(filters.threadType);
    return type === null ? [] : [[`${prefix}thread_type = ?`, type]];
}

function timeConditions(prefix: string, filters: MessageSearchFilters): Condition[] {
    const out: Condition[] = [];
    const from = searchTimeOf(filters.fromTs);
    if (from !== null) out.push([`${prefix}timestamp >= ?`, from]);
    const to = searchTimeOf(filters.toTs);
    if (to !== null) out.push([`${prefix}timestamp <= ?`, to]);
    return out;
}

/** The conversation or the kind of chat, on the message row `m`: with the account, the start of one index that ends with the time. */
export function messageSearchPlaceFilter(filters: MessageSearchFilters): SqlConditions {
    return joined(placeConditions('m.', filters));
}

/** Conditions on `messages` that its indexes answer alone. A conversation is of one kind: its type is left to the row filter. */
export function messageSearchIndexFilter(filters: MessageSearchFilters): SqlConditions {
    return joined([...placeConditions('', filters), ...timeConditions('', filters)]);
}

/**
 * What only the message row `m` answers. `hiddenColumn`: this database has contacts.zalo_hidden. `+`: the kind of a conversation that is already
 * named must not make SQLite pick the index of all chats of that kind.
 */
export function messageSearchRowOnlyFilter(filters: MessageSearchFilters, hiddenColumn: boolean): SqlConditions {
    const type = filters.threadId ? threadTypeOf(filters.threadType) : null;
    const base = joined(type === null ? [] : [['+m.thread_type = ?', type]]);
    let sql = base.sql;
    if (filters.sender === 'me') sql += ' AND m.is_sent = 1';
    if (filters.sender === 'them') sql += ' AND COALESCE(m.is_sent, 0) = 0';
    if (filters.excludeHidden && hiddenColumn) {
        sql += ` AND NOT EXISTS (SELECT 1 FROM contacts AS hidden WHERE hidden.owner_zalo_id = m.owner_zalo_id
                 AND hidden.contact_id = m.thread_id AND hidden.zalo_hidden = 1)`;
    }
    return { sql, params: base.params };
}

/** Every condition, on the message row `m`. */
export function messageSearchRowFilter(filters: MessageSearchFilters, hiddenColumn: boolean): SqlConditions {
    const base = joined([...placeConditions('m.', filters), ...timeConditions('m.', filters)]);
    const rest = messageSearchRowOnlyFilter(filters, hiddenColumn);
    return { sql: base.sql + rest.sql, params: [...base.params, ...rest.params] };
}
