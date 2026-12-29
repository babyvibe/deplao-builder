/**
 * Reply speed of each employee, read from the messages themselves (report "employee-response-time" of the API and MCP).
 *
 * A reply is matched to the customer the same way as the team report (DatabaseService.getResponseTimeStats): in a chat, the
 * first message we sent after the customer's latest message, timed from that customer message. The reply is credited to the
 * employee stored on it (messages.handled_by_employee, written by HttpRelayService when an employee sends from their own
 * Deplao through this computer). A reply without one was sent by the owner, from a phone or another device, or by
 * automation: it stays "not attributed", the report never guesses who wrote it.
 *
 * Conversations are not assigned to employees (an employee gets whole accounts), so the customers still waiting for an
 * answer are counted per account, with the same rule as the "Chưa trả lời" (not replied) filter of the conversation list.
 */
import { REPLY_STATE_IGNORED_MSG_TYPES, personChatSql, settledRowSql } from '../../shared/chat/replyState';

/** Read access to the DB. `query` must reject when the statement fails: a failed read must never look like "no data". */
export interface ReportDb {
    query<T = any>(sql: string, params?: any[]): Promise<T[]>;
}

export interface ReplySpeed {
    replies: number;
    /** Distinct conversations those replies went to. */
    conversations: number;
    avgSeconds: number;
    medianSeconds: number;
    /** Replies sent less than 5 minutes after the customer's message. */
    within5Min: number;
    /** Replies sent an hour or more after the customer's message. */
    over1Hour: number;
}

export interface EmployeeReplySpeed extends ReplySpeed {
    employeeId: string;
    /** Display name; '' when the employee was deleted since. */
    name: string;
    active: boolean;
    deleted: boolean;
    /** One of the report's accounts is assigned to this employee right now. */
    assigned: boolean;
}

export interface WaitingCustomers {
    /** 1-1 conversations whose newest real message came from the customer inside the period and was not answered since. */
    conversations: number;
    over1Hour: number;
    over24Hours: number;
    longestWaitSeconds: number;
}

export interface EmployeeReplyReport {
    totalReplies: number;
    /** Employees who replied in the period, fastest median first, then assigned employees without a reply, by name. */
    employees: EmployeeReplySpeed[];
    notAttributed: ReplySpeed;
    waiting: WaitingCustomers;
}

export interface EmployeeReplyReportOptions {
    accountIds: string[];
    sinceTs: number;
    untilTs: number;
    /** 0 = 1-1 chats (default), 1 = groups. The waiting customers are always 1-1 chats. */
    threadType?: number;
    now: number;
}

const FIVE_MINUTES_MS = 300_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Same cut as the team report: a "reply" a week later is not an answer to that message. */
const MAX_GAP_MS = 604_800_000;

/** contacts.last_message_time in ms (Facebook rows store seconds), same rule as DatabaseService. */
const CONTACT_LAST_MS_SQL = '(CASE WHEN last_message_time > 0 AND last_message_time < 100000000000 THEN last_message_time * 1000 ELSE last_message_time END)';

const num = (value: unknown): number => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
};

const seconds = (ms: unknown): number => Math.round(num(ms) / 1000);

function accountFilter(column: string, ids: string[]): string {
    return ids.length === 1 ? `${column} = ?` : `${column} IN (${ids.map(() => '?').join(', ')})`;
}

function emptySpeed(): ReplySpeed {
    return { replies: 0, conversations: 0, avgSeconds: 0, medianSeconds: 0, within5Min: 0, over1Hour: 0 };
}

function speedOf(row: any): ReplySpeed {
    return {
        replies: num(row?.replies),
        conversations: num(row?.conversations),
        avgSeconds: seconds(row?.avg_ms),
        medianSeconds: seconds(row?.median_ms),
        within5Min: num(row?.within_5_min),
        over1Hour: num(row?.over_1_hour),
    };
}

/** Replies of the period grouped by who sent them ('' = not attributed). */
function replyRows(db: ReportDb, accountIds: string[], opts: EmployeeReplyReportOptions): Promise<any[]> {
    const multi = accountIds.length > 1;
    const owner = multi ? 'owner_zalo_id, ' : '';
    // Several accounts: the same customer chatting with two accounts stays two conversations.
    const threadKey = multi ? "owner_zalo_id || char(31) || thread_id" : 'thread_id';
    const threadType = opts.threadType === 1 ? 1 : 0;
    return db.query<any>(`
        WITH ordered AS (
            SELECT ${owner}thread_id, is_sent, timestamp, id, handled_by_employee,
                COALESCE(SUM(CASE WHEN is_sent = 1 THEN 1 ELSE 0 END) OVER (
                    PARTITION BY ${owner}thread_id ORDER BY timestamp ASC, id ASC
                    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                ), 0) AS sent_before
            FROM messages
            WHERE ${accountFilter('owner_zalo_id', accountIds)} AND thread_type = ?
              AND timestamp >= ? AND timestamp <= ?
              AND COALESCE(msg_type, '') <> 'deplao.ship_order'
        ), matched AS (
            SELECT ${owner}thread_id, is_sent, timestamp AS reply_ts, handled_by_employee,
                MAX(CASE WHEN is_sent = 0 THEN timestamp END) OVER (PARTITION BY ${owner}thread_id, sent_before) AS incoming_ts
            FROM ordered
        ), replies AS (
            SELECT ${threadKey} AS thread_key, COALESCE(handled_by_employee, '') AS employee_id, reply_ts - incoming_ts AS gap_ms
            FROM matched
            WHERE is_sent = 1 AND incoming_ts IS NOT NULL AND reply_ts >= incoming_ts AND reply_ts - incoming_ts < ${MAX_GAP_MS}
        ), ranked AS (
            SELECT employee_id, thread_key, gap_ms,
                ROW_NUMBER() OVER (PARTITION BY employee_id ORDER BY gap_ms ASC) AS position,
                COUNT(*) OVER (PARTITION BY employee_id) AS total
            FROM replies
        )
        SELECT employee_id,
            COUNT(*) AS replies,
            COUNT(DISTINCT thread_key) AS conversations,
            AVG(gap_ms) AS avg_ms,
            MAX(CASE WHEN position = total / 2 + 1 THEN gap_ms END) AS median_ms,
            SUM(CASE WHEN gap_ms < ${FIVE_MINUTES_MS} THEN 1 ELSE 0 END) AS within_5_min,
            SUM(CASE WHEN gap_ms >= ${HOUR_MS} THEN 1 ELSE 0 END) AS over_1_hour
        FROM ranked
        GROUP BY employee_id`,
    [...accountIds, threadType, opts.sinceTs, opts.untilTs]);
}

/** Customers of these accounts who wrote last inside the period and are still waiting (rule of shared/chat/replyState). */
async function waitingCustomers(db: ReportDb, accountIds: string[], opts: EmployeeReplyReportOptions): Promise<WaitingCustomers> {
    const columns = new Set((await db.query<{ name: string }>('PRAGMA table_info(contacts)')).map(row => String(row.name)));
    // A manual "đã trả lời" (replied) mark covers the messages up to it, like the conversation list.
    const marked = columns.has('reply_marked_at') ? 'COALESCE(reply_marked_at, 0)' : '0';
    const ignored = REPLY_STATE_IGNORED_MSG_TYPES.map(type => `'${type}'`).join(', ');
    const newest = (field: string): string => `(SELECT ${field} FROM messages m
            WHERE m.owner_zalo_id = c.owner_zalo_id AND m.thread_id = c.contact_id AND COALESCE(m.msg_type, '') NOT IN (${ignored})
            ORDER BY m.timestamp DESC, m.id DESC LIMIT 1)`;
    const [row] = await db.query<any>(`
        SELECT COUNT(*) AS waiting,
            COALESCE(SUM(CASE WHEN ? - last_ts >= ${HOUR_MS} THEN 1 ELSE 0 END), 0) AS over_1_hour,
            COALESCE(SUM(CASE WHEN ? - last_ts >= ${DAY_MS} THEN 1 ELSE 0 END), 0) AS over_24_hours,
            MIN(last_ts) AS oldest_ts
        FROM (
            SELECT c.marked AS marked, ${newest('m.timestamp')} AS last_ts,
                ${newest(`CASE WHEN ${settledRowSql('m')} THEN 1 ELSE 0 END`)} AS last_sent
            FROM (
                SELECT owner_zalo_id, contact_id, ${marked} AS marked FROM contacts
                WHERE ${accountFilter('owner_zalo_id', accountIds)}
                  AND ${personChatSql(columns.has('is_cov_bot'))}
                  AND ${CONTACT_LAST_MS_SQL} >= ?
            ) c
        )
        WHERE last_sent = 0 AND last_ts > marked AND last_ts >= ? AND last_ts <= ?`,
    [opts.now, opts.now, ...accountIds, opts.sinceTs, opts.sinceTs, opts.untilTs]);
    const oldest = num(row?.oldest_ts);
    return {
        conversations: num(row?.waiting),
        over1Hour: num(row?.over_1_hour),
        over24Hours: num(row?.over_24_hours),
        longestWaitSeconds: oldest > 0 ? Math.max(0, seconds(opts.now - oldest)) : 0,
    };
}

function compareEmployees(a: EmployeeReplySpeed, b: EmployeeReplySpeed): number {
    if ((a.replies > 0) !== (b.replies > 0)) return a.replies > 0 ? -1 : 1;
    if (a.replies > 0 && a.medianSeconds !== b.medianSeconds) return a.medianSeconds - b.medianSeconds;
    if (a.replies !== b.replies) return b.replies - a.replies;
    return a.name.localeCompare(b.name) || a.employeeId.localeCompare(b.employeeId);
}

export async function employeeReplyReport(db: ReportDb, opts: EmployeeReplyReportOptions): Promise<EmployeeReplyReport> {
    const accountIds = Array.from(new Set((opts.accountIds || []).map(id => String(id ?? '').trim()).filter(Boolean)));
    if (accountIds.length === 0) {
        return { totalReplies: 0, employees: [], notAttributed: emptySpeed(), waiting: { conversations: 0, over1Hour: 0, over24Hours: 0, longestWaitSeconds: 0 } };
    }

    const bySender = new Map<string, ReplySpeed>();
    for (const row of await replyRows(db, accountIds, opts)) bySender.set(String(row?.employee_id ?? ''), speedOf(row));

    const people = new Map<string, { name: string; active: boolean }>();
    for (const row of await db.query<any>('SELECT employee_id, display_name, username, is_active FROM employees')) {
        people.set(String(row.employee_id), { name: String(row.display_name || row.username || ''), active: num(row.is_active) === 1 });
    }
    const assigned = new Set((await db.query<any>(
        `SELECT DISTINCT employee_id FROM employee_account_access WHERE ${accountFilter('zalo_id', accountIds)}`,
        accountIds,
    )).map(row => String(row.employee_id)));

    const employees: EmployeeReplySpeed[] = [];
    const listed = new Set<string>();
    for (const [employeeId, speed] of bySender) {
        if (!employeeId) continue;
        const person = people.get(employeeId);
        employees.push({ employeeId, name: person?.name ?? '', active: !!person?.active, deleted: !person, assigned: assigned.has(employeeId), ...speed });
        listed.add(employeeId);
    }
    // Assigned and active, but no reply in the period: worth seeing too.
    for (const employeeId of assigned) {
        const person = people.get(employeeId);
        if (listed.has(employeeId) || !person?.active) continue;
        employees.push({ employeeId, name: person.name, active: true, deleted: false, assigned: true, ...emptySpeed() });
    }
    employees.sort(compareEmployees);

    let totalReplies = 0;
    for (const speed of bySender.values()) totalReplies += speed.replies;
    return {
        totalReplies,
        employees,
        notAttributed: bySender.get('') ?? emptySpeed(),
        waiting: await waitingCustomers(db, accountIds, opts),
    };
}
