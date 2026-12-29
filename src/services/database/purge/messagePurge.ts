/**
 * Deletes a large number of rows (a conversation with many messages, everything of an account) without freezing the app.
 *
 * Removing ONE message also removes its entries from seven indexes and from the search index (about 0.1 ms and a few written pages), and a single
 * DELETE of 100,000 messages outgrows the page cache and gets slower and slower: the window stopped answering for minutes. Here the rows go in short
 * slices, each its own transaction, with the event loop free in between, and the slice size follows how fast the disk is. Before a slice, another
 * thread reads the pages it needs (readAhead), and the WAL is copied back whenever it has grown (settle): a long run of writes never lets it start over.
 *
 * What is still to delete is written down in app_settings first, so closing the app half way only postpones the rest to the next start.
 *  - a conversation: its row disappears at once (the caller), the messages follow, newest first. `upTo` = the highest message id when the delete was
 *    asked: a message that arrives afterwards belongs to a new conversation and stays.
 *  - an account: every table of ACCOUNT_TABLES, then the caller removes the account row. Signing in to that account again is refused until it is done.
 *
 * The functions take the connection, so the tests run them on node:sqlite.
 */
import type { SqlConn } from '../search/messageSearchIndex';

/** app_settings key: conversations whose messages are still being deleted. */
export const MESSAGE_PURGE_KEY = 'message_purge_jobs';
/** app_settings key: accounts whose data is still being deleted. */
export const ACCOUNT_PURGE_KEY = 'account_purge_jobs';

export interface MessagePurgeJob {
    owner: string;
    thread: string;
    /** Highest messages.id when the delete was asked. */
    upTo: number;
}

/** Tables with rows of an account: [table, account column]. Messages first: they take by far the longest. */
export const ACCOUNT_TABLES: ReadonlyArray<readonly [table: string, column: string]> = [
    ['messages', 'owner_zalo_id'],
    ['links', 'owner_zalo_id'],
    ['page_group_member', 'owner_zalo_id'],
    ['contacts', 'owner_zalo_id'],
    ['friends', 'owner_zalo_id'],
    ['friend_requests', 'owner_zalo_id'],
    ['telegram_peers', 'owner_zalo_id'],
    ['telegram_update_state', 'owner_zalo_id'],
    ['telegram_channel_pts', 'owner_zalo_id'],
    ['telegram_channel_recovery_queue', 'owner_zalo_id'],
    ['pinned_messages', 'owner_zalo_id'],
    ['local_quick_messages', 'owner_zalo_id'],
    ['local_label_threads', 'owner_zalo_id'],
    ['local_pinned_conversations', 'owner_zalo_id'],
    ['message_drafts', 'owner_zalo_id'],
    ['bank_cards', 'owner_zalo_id'],
    ['crm_contact_tags', 'owner_zalo_id'],
    ['crm_tags', 'owner_zalo_id'],
    ['crm_notes', 'owner_zalo_id'],
    ['crm_send_log', 'owner_zalo_id'],
    ['employee_account_access', 'zalo_id'],
    ['employee_message_log', 'zalo_id'],
];

/** Recipients go before their campaigns: deleting a campaign would take all of them at once (ON DELETE CASCADE). */
const CAMPAIGN_CONTACTS_SQL = `DELETE FROM crm_campaign_contacts WHERE rowid IN (
    SELECT cc.rowid FROM crm_campaigns AS c CROSS JOIN crm_campaign_contacts AS cc ON cc.campaign_id = c.id WHERE c.owner_zalo_id = ? LIMIT ?)`;

/** The rows of one parent, for DatabaseService.deleteInSlices: both statements take the parent, then the row limit. */
export interface ChildRows {
    sql: string;
    /** Touches the pages the next slice needs (PurgeRunDeps.readAhead). */
    readAhead?: string;
}

export const CAMPAIGN_RECIPIENTS: ChildRows = {
    sql: 'DELETE FROM crm_campaign_contacts WHERE id IN (SELECT id FROM crm_campaign_contacts WHERE campaign_id = ? LIMIT ?)',
    readAhead: `SELECT sum(length(c.avatar)) AS a, sum((SELECT 1 FROM crm_campaign_contacts u WHERE u.campaign_id = c.campaign_id AND u.contact_id = c.contact_id)) AS b
        FROM (SELECT * FROM crm_campaign_contacts WHERE campaign_id = ? LIMIT ?) AS c`,
};

export const LABEL_THREADS: ChildRows = {
    sql: 'DELETE FROM local_label_threads WHERE id IN (SELECT id FROM local_label_threads WHERE label_id = ? LIMIT ?)',
    readAhead: `SELECT sum((SELECT 1 FROM local_label_threads INDEXED BY idx_llt_thread WHERE owner_zalo_id = l.owner_zalo_id AND thread_id = l.thread_id LIMIT 1)) AS a
        FROM (SELECT * FROM local_label_threads WHERE label_id = ? LIMIT ?) AS l`,
};

function hasTable(conn: SqlConn, name: string): boolean {
    return !!conn.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

// ─── What is still to delete (app_settings) ──────────────────────────────────

function readList(conn: SqlConn, key: string): any[] {
    if (!hasTable(conn, 'app_settings')) return [];
    try {
        const list = JSON.parse(String(conn.prepare('SELECT value FROM app_settings WHERE key = ?').get(key)?.value || '[]'));
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

function writeList(conn: SqlConn, key: string, list: unknown[]): void {
    if (!hasTable(conn, 'app_settings')) return;
    if (!list.length) {
        conn.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
        return;
    }
    conn.prepare(
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(key, JSON.stringify(list));
}

export function readMessagePurgeJobs(conn: SqlConn): MessagePurgeJob[] {
    return readList(conn, MESSAGE_PURGE_KEY)
        .map((j) => ({ owner: String(j?.owner ?? ''), thread: String(j?.thread ?? ''), upTo: Math.floor(Number(j?.upTo)) || 0 }))
        .filter((j) => j.owner && j.thread && j.upTo > 0);
}

/** Adds the conversation (deleted again before the first delete was through → the newer mark covers both). */
export function addMessagePurgeJob(conn: SqlConn, job: MessagePurgeJob): void {
    const rest = readMessagePurgeJobs(conn).filter((j) => !(j.owner === job.owner && j.thread === job.thread));
    writeList(conn, MESSAGE_PURGE_KEY, [...rest, job]);
}

export function removeMessagePurgeJob(conn: SqlConn, job: MessagePurgeJob): void {
    writeList(conn, MESSAGE_PURGE_KEY, readMessagePurgeJobs(conn).filter((j) => !(j.owner === job.owner && j.thread === job.thread && j.upTo === job.upTo)));
}

export function readAccountPurgeJobs(conn: SqlConn): string[] {
    return readList(conn, ACCOUNT_PURGE_KEY).map((id) => String(id ?? '')).filter(Boolean);
}

export function addAccountPurgeJob(conn: SqlConn, owner: string): void {
    writeList(conn, ACCOUNT_PURGE_KEY, [...new Set([...readAccountPurgeJobs(conn), owner])]);
}

export function removeAccountPurgeJob(conn: SqlConn, owner: string): void {
    writeList(conn, ACCOUNT_PURGE_KEY, readAccountPurgeJobs(conn).filter((id) => id !== owner));
}

// ─── One slice ───────────────────────────────────────────────────────────────

const changes = (res: any) => Number(res?.changes) || 0;

/** Newest first: they are the ones a conversation that comes back would show. Returns how many were deleted (fewer than `limit` = none left). */
export function deleteConversationSlice(conn: SqlConn, job: MessagePurgeJob, limit: number): number {
    return changes(conn.prepare(
        `DELETE FROM messages WHERE id IN (
            SELECT id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND id <= ? ORDER BY timestamp DESC LIMIT ?)`,
    ).run(job.owner, job.thread, job.upTo, limit));
}

type SliceDelete = (limit: number) => number;

export interface AccountSlice {
    table: string;
    run: SliceDelete;
    /** SELECT + parameters (the row limit is added last) for PurgeRunDeps.readAhead. */
    readAhead?: [sql: string, ...params: unknown[]];
}

/** The deletes of one account, one table after the other. */
export function accountSlices(conn: SqlConn, owner: string): AccountSlice[] {
    const slices: AccountSlice[] = [];
    if (hasTable(conn, 'fb_accounts')) {
        const fb = conn.prepare('SELECT id FROM fb_accounts WHERE facebook_id = ?').get(owner);
        if (fb?.id) {
            for (const [table, column] of [['fb_messages', 'account_id'], ['fb_threads', 'account_id'], ['fb_crm_contacts', 'fb_account_id']] as const) {
                if (hasTable(conn, table)) slices.push({ table, run: ownerSlice(conn, table, column, String(fb.id)) });
            }
        }
    }
    if (hasTable(conn, 'crm_campaign_contacts') && hasTable(conn, 'crm_campaigns')) {
        slices.push({ table: 'crm_campaign_contacts', run: (limit) => changes(conn.prepare(CAMPAIGN_CONTACTS_SQL).run(owner, limit)) });
        slices.push({ table: 'crm_campaigns', run: ownerSlice(conn, 'crm_campaigns', 'owner_zalo_id', owner) });
    }
    for (const [table, column] of ACCOUNT_TABLES) {
        if (!hasTable(conn, table)) continue;
        slices.push({ table, run: ownerSlice(conn, table, column, owner), ...(table === 'messages' ? { readAhead: [READ_AHEAD_ACCOUNT_SQL, owner] } : {}) });
    }
    return slices;
}

function ownerSlice(conn: SqlConn, table: string, column: string, owner: string): SliceDelete {
    return (limit) => changes(conn.prepare(
        `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${column} = ? LIMIT ?)`,
    ).run(owner, limit));
}

// ─── Running the slices ──────────────────────────────────────────────────────

export interface PurgeRunDeps {
    /** The DB being cleaned; null or another connection = it was closed / switched: stop (the job stays in that DB for its next open). */
    conn: () => SqlConn | null;
    sleep: (ms: number) => Promise<void>;
    now: () => number;
    /** > 0 = wait this long before the next slice (asleep, the disk is struggling…). */
    holdMs: () => number;
    /**
     * Runs a SELECT on another thread and throws the answer away: the pages the next slice needs are then in memory, so the main thread does not
     * wait for the disk. May do nothing; must not take forever.
     */
    readAhead?: (sql: string, params: unknown[]) => Promise<unknown>;
    /** After a slice: waits until what was written has reached the DB file (deleting 100,000 messages writes gigabytes into the WAL). */
    settle?: () => Promise<void>;
}

export interface PurgePace {
    /** Rows in the first slice (adapted afterwards). */
    span?: number;
    /** A slice longer than this is halved the next time, one shorter than half of it grows. */
    targetMs?: number;
    /** Pause = the time the last slice took × this… */
    restRatio?: number;
    /** …and at least this long. */
    minPauseMs?: number;
}

/** In the background, nobody is waiting: a quarter of the time at most. */
export const BACKGROUND_PACE: Required<PurgePace> = { span: 100, targetMs: 16, restRatio: 3, minPauseMs: 30 };
/** The person is looking at the progress: half of the time, clicks still get their turn. */
export const WAITING_PACE: Required<PurgePace> = { span: 100, targetMs: 20, restRatio: 1, minPauseMs: 8 };

const MIN_SPAN = 5;
const MAX_SPAN = 5_000;
/** readAhead took longer than this: the disk is slow, the next slices take fewer rows (the read thread also serves searches and reports). */
const READ_AHEAD_SLOW_MS = 400;
/** A pause that came back this much later than asked = the main thread is busy (typing, a chat opening…): wait longer. */
const BUSY_LAG_MS = 60;
const BUSY_BACKOFF_MS = 400;

/** Size of the next slice from how long the last one took. */
export function nextSpan(span: number, tookMs: number, targetMs: number): number {
    if (tookMs > targetMs) return Math.max(MIN_SPAN, Math.floor(span * Math.max(0.1, targetMs / (tookMs * 1.5))));
    if (tookMs < targetMs / 2) return Math.min(MAX_SPAN, Math.ceil(span * 1.5));
    return span;
}

/**
 * Touches every page the delete of these messages needs: their rows, their entries in the indexes and in the search index. One index that is missing
 * makes the statement fail: nothing is read ahead then, the delete itself does not need this.
 */
const readAheadSql = (rows: string) => `
    SELECT sum(length(m.content) + length(m.attachments)) AS a,
      sum((SELECT 1 FROM messages INDEXED BY sqlite_autoindex_messages_1 WHERE msg_id = m.msg_id AND owner_zalo_id = m.owner_zalo_id LIMIT 1)) AS b,
      sum((SELECT 1 FROM messages INDEXED BY idx_messages_thread WHERE owner_zalo_id = m.owner_zalo_id AND thread_id = m.thread_id AND timestamp = m.timestamp LIMIT 1)) AS c,
      sum((SELECT 1 FROM messages INDEXED BY idx_messages_thread_cursor
           WHERE owner_zalo_id = m.owner_zalo_id AND thread_id = m.thread_id AND timestamp = m.timestamp AND msg_id = m.msg_id LIMIT 1)) AS d,
      sum((SELECT 1 FROM messages INDEXED BY idx_messages_owner_timestamp WHERE owner_zalo_id = m.owner_zalo_id AND timestamp = m.timestamp LIMIT 1)) AS e,
      sum((SELECT 1 FROM messages INDEXED BY idx_messages_channel WHERE channel = m.channel AND owner_zalo_id = m.owner_zalo_id AND thread_id = m.thread_id AND id = m.id)) AS f,
      sum((SELECT length(c0) FROM messages_fts_content WHERE id = m.id)) AS g,
      sum((SELECT 1 FROM messages_fts_docsize WHERE id = m.id)) AS h
    FROM (${rows}) AS n CROSS JOIN messages AS m ON m.id = n.id`;
const READ_AHEAD_CONVERSATION_SQL = readAheadSql(
    'SELECT id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND id <= ? ORDER BY timestamp DESC LIMIT ?');
const READ_AHEAD_ACCOUNT_SQL = readAheadSql('SELECT id FROM messages WHERE owner_zalo_id = ? LIMIT ?');

/** Repeats `slice` until it deletes fewer rows than asked. 'stopped' = the connection is gone. */
export async function runSlices(
    deps: PurgeRunDeps, slice: SliceDelete, pace: PurgePace = BACKGROUND_PACE, onDeleted?: (rows: number) => void, readAhead?: [sql: string, ...params: unknown[]],
): Promise<'done' | 'stopped'> {
    const { span: firstSpan, targetMs, restRatio, minPauseMs } = { ...BACKGROUND_PACE, ...pace };
    const target = deps.conn();
    if (!target) return 'stopped';
    let span = firstSpan;
    for (;;) {
        const hold = deps.holdMs();
        if (hold > 0) {
            await deps.sleep(hold);
            if (deps.conn() !== target) return 'stopped';
            continue;
        }
        let growth = 1;
        await deps.settle?.();
        if (readAhead && deps.readAhead) {
            const [sql, ...params] = readAhead;
            const asked = deps.now();
            await deps.readAhead(sql, [...params, span]).catch(() => undefined);
            if (deps.now() - asked > READ_AHEAD_SLOW_MS) growth = 0.5;
        }
        if (deps.conn() !== target) return 'stopped';
        const t0 = deps.now();
        const deleted = slice(span);
        const took = deps.now() - t0;
        if (deleted) onDeleted?.(deleted);
        if (deleted < span) {
            if (took > targetMs / 4) await deps.sleep(minPauseMs);
            return 'done';
        }
        span = growth < 1 ? Math.max(MIN_SPAN, Math.floor(Math.min(span, nextSpan(span, took, targetMs)) * growth)) : nextSpan(span, took, targetMs);
        const pause = Math.max(minPauseMs, Math.min(2_000, took * restRatio));
        const before = deps.now();
        await deps.sleep(pause);
        const late = deps.now() - before - pause;
        if (deps.conn() !== target) return 'stopped';
        if (late > BUSY_LAG_MS) {
            await deps.sleep(BUSY_BACKOFF_MS);
            if (deps.conn() !== target) return 'stopped';
        }
    }
}

/** Deletes as much of the conversation as fits in `budgetMs`, right now. true = nothing left. */
export function deleteConversationNow(conn: SqlConn, job: MessagePurgeJob, budgetMs: number, now: () => number = () => Date.now()): boolean {
    const end = now() + budgetMs;
    // Few rows first: their pages may have to come from a busy disk, on the main thread
    let span = 8;
    for (;;) {
        const t0 = now();
        const deleted = deleteConversationSlice(conn, job, span);
        if (deleted < span) return true;
        const t1 = now();
        if (t1 >= end) return false;
        // As many rows as the rest of the budget allows at the speed just measured
        const perRow = Math.max(0.02, (t1 - t0) / deleted);
        span = Math.max(MIN_SPAN, Math.min(MAX_SPAN, Math.floor((end - t1) / perRow)));
    }
}

/** Every conversation still waiting to be cleaned (also those added while this runs). */
export async function runMessagePurge(deps: PurgeRunDeps, pace: PurgePace = BACKGROUND_PACE): Promise<{ result: 'idle' | 'done' | 'stopped'; deleted: number }> {
    const target = deps.conn();
    let deleted = 0;
    let jobs = target ? readMessagePurgeJobs(target) : [];
    if (!target) return { result: 'stopped', deleted };
    if (!jobs.length) return { result: 'idle', deleted };
    while (jobs.length) {
        const job = jobs[0];
        const res = await runSlices(deps, (limit) => deleteConversationSlice(target, job, limit), pace, (n) => { deleted += n; },
            [READ_AHEAD_CONVERSATION_SQL, job.owner, job.thread, job.upTo]);
        if (res === 'stopped') return { result: 'stopped', deleted };
        removeMessagePurgeJob(target, job);
        jobs = readMessagePurgeJobs(target);
    }
    return { result: 'done', deleted };
}
