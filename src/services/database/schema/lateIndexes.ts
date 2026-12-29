/**
 * lateIndexes: indexes added after shops already had a lot of data. CREATE INDEX reads and sorts the whole table in one statement on the main
 * thread, so only a table that is still small gets its index while the app starts. A larger one waits for an idle machine
 * (DatabaseService.scheduleLateIndexes), one index at a time. No statement names these indexes (INDEXED BY): without them everything still works,
 * only slower.
 */
import type BetterSqlite3 from 'better-sqlite3';

export interface LateIndex {
    name: string;
    table: string;
    /** What follows the table name: columns, and the WHERE of a partial index. */
    on: string;
}

export const LATE_INDEXES: readonly LateIndex[] = [
    // A person in any group of the account (group events, Telegram profiles, WhatsApp names): the other two indexes start with the group,
    // so a look-up by person alone read every member of every group
    { name: 'idx_group_member_person', table: 'page_group_member', on: '(owner_zalo_id, member_id)' },
    // Sent today / waiting per campaign without reading the recipients (the send queue asks before every message)
    { name: 'idx_crm_cc_sent', table: 'crm_campaign_contacts', on: '(campaign_id, status, sent_at)' },
    // The counters above the send log: each row also holds the request and the answer of the platform, too large to read just to count
    { name: 'idx_crm_log_counts', table: 'crm_send_log', on: '(owner_zalo_id, campaign_id, sent_at, status, send_type)' },
    // The My Documents conversation of an account (findMyDocumentsContactId): one row per account instead of every contact.
    // The condition must stay the same text as in that statement
    { name: 'idx_contacts_my_documents', table: 'contacts', on: `(owner_zalo_id, last_message_time) WHERE avatar_url LIKE '%zds_cic_my_documents%'` },
    // Conversations hidden with a PIN / with auto-delete on (Zalo): a handful per account, asked at every connection and every search
    { name: 'idx_contacts_zalo_hidden', table: 'contacts', on: '(owner_zalo_id) WHERE zalo_hidden = 1' },
    { name: 'idx_contacts_zalo_ttl', table: 'contacts', on: '(owner_zalo_id) WHERE zalo_auto_delete_ttl > 0' },
    { name: 'idx_stickers_pack', table: 'stickers', on: '(cat_id, unsupported, updated_at)' },
    { name: 'idx_emp_sessions_employee', table: 'employee_sessions', on: '(employee_id, connected_at)' },
    // Deleting a label removes its assignments, and SQLite looks for them by the label alone (foreign key)
    { name: 'idx_llt_label', table: 'local_label_threads', on: '(label_id)' },
    // ERP: the newest notifications of a person (the bell), reminders still waiting (asked every minute), the calendar event of a task
    { name: 'idx_erp_notify_list', table: 'erp_notifications', on: '(recipient_id, created_at)' },
    { name: 'idx_erp_reminders_waiting', table: 'erp_event_reminders', on: '(event_id, minutes_before) WHERE triggered = 0' },
    { name: 'idx_erp_events_task', table: 'erp_calendar_events', on: '(linked_task_id) WHERE linked_task_id IS NOT NULL' },
];

/** A table with at most this many rows gets its index right away (a few dozen ms). */
export const LATE_INDEX_SMALL_ROWS = 20_000;

/** The indexes this DB does not have yet (a table that does not exist here is left out). */
export function missingLateIndexes(conn: BetterSqlite3.Database, indexes: readonly LateIndex[] = LATE_INDEXES): LateIndex[] {
    const names = new Set((conn.prepare(`SELECT name FROM sqlite_master WHERE type IN ('table', 'index')`).all() as Array<{ name: string }>).map((r) => r.name));
    return indexes.filter((index) => names.has(index.table) && !names.has(index.name));
}

export function createLateIndex(conn: BetterSqlite3.Database, index: LateIndex): void {
    conn.exec(`CREATE INDEX IF NOT EXISTS ${index.name} ON ${index.table}${index.on}`);
}

/** Creates the missing indexes of small tables. Returns the ones left for an idle machine. `onError`: one index failed, the others go on. */
export function createSmallLateIndexes(
    conn: BetterSqlite3.Database,
    onError: (index: LateIndex, error: any) => void,
    indexes: readonly LateIndex[] = LATE_INDEXES,
): LateIndex[] {
    return missingLateIndexes(conn, indexes).filter((index) => {
        try {
            const row = conn.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${index.table} LIMIT ?)`).get(LATE_INDEX_SMALL_ROWS + 1) as { n: number };
            if (row.n > LATE_INDEX_SMALL_ROWS) return true;
            createLateIndex(conn, index);
        } catch (error: any) {
            onError(index, error);
        }
        return false;
    });
}
