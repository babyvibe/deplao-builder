/**
 * Filters of the message search (DatabaseService.searchMessagesPage), as SQL conditions.
 *
 * There are two sets because of common words (tens of thousands of matches):
 *  - messageSearchIndexFilter: what the indexes of `messages` answer without reading a row (conversation, kind of chat, time).
 *    It lists the messages to look in before the newest matches are taken.
 *  - messageSearchRowFilter: every condition, checked on the message rows that were found.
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

function timeOf(value: unknown): number | null {
    const ms = Math.floor(Number(value));
    return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function threadTypeOf(value: unknown): 0 | 1 | null {
    return value === 'user' ? 0 : value === 'group' ? 1 : null;
}

function conditions(prefix: string, filters: MessageSearchFilters, withType: boolean): SqlConditions {
    const parts: string[] = [];
    const params: Array<string | number> = [];
    const add = (sql: string, value: string | number): void => {
        parts.push(`${prefix}${sql}`);
        params.push(value);
    };
    if (filters.threadId) add('thread_id = ?', String(filters.threadId));
    const type = withType ? threadTypeOf(filters.threadType) : null;
    if (type !== null) add('thread_type = ?', type);
    const from = timeOf(filters.fromTs);
    if (from !== null) add('timestamp >= ?', from);
    const to = timeOf(filters.toTs);
    if (to !== null) add('timestamp <= ?', to);
    return { sql: parts.map(part => ` AND ${part}`).join(''), params };
}

/** Conditions on `messages` that its indexes answer alone. A conversation is of one kind: its type is left to the row filter. */
export function messageSearchIndexFilter(filters: MessageSearchFilters): SqlConditions {
    return conditions('', filters, !filters.threadId);
}

/** Every condition, on the message row `m`. `hiddenColumn`: this database has contacts.zalo_hidden. */
export function messageSearchRowFilter(filters: MessageSearchFilters, hiddenColumn: boolean): SqlConditions {
    const base = conditions('m.', filters, true);
    let sql = base.sql;
    if (filters.sender === 'me') sql += ' AND m.is_sent = 1';
    if (filters.sender === 'them') sql += ' AND COALESCE(m.is_sent, 0) = 0';
    if (filters.excludeHidden && hiddenColumn) {
        sql += ` AND NOT EXISTS (SELECT 1 FROM contacts AS hidden WHERE hidden.owner_zalo_id = m.owner_zalo_id
                 AND hidden.contact_id = m.thread_id AND hidden.zalo_hidden = 1)`;
    }
    return { sql, params: base.params };
}

/**
 * True when listing the messages of the filter first is worth it: a conversation, 1-1 chats or a start time name a small part of
 * the messages. "Only groups" does not (1.7 million messages on a real DB: > 6 s), it is checked on the rows found.
 */
export function messageSearchListsFew(filters: MessageSearchFilters): boolean {
    return !!filters.threadId || filters.threadType === 'user' || timeOf(filters.fromTs) !== null;
}
