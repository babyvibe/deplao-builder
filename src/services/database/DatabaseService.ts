import * as path from 'path';
import * as fs from 'fs';
import { app, safeStorage } from 'electron';
import Logger from '../../utils/Logger';
import { FB_TEMPLATE_MSG_TYPE, FB_UNDECRYPTABLE_ATTACHMENT, fbTemplateFromAttachments, fbTemplateText, isFbUnavailableTemplate, shouldUpgradeFbTemplate } from '../../shared/facebook/facebookTemplate';
import { FB_POLL_MSG_TYPE } from '../../shared/facebook/facebookSpecialMessages';
import BetterSqlite3 from 'better-sqlite3';
import type { Account, Message, Contact, CRMNote, CRMCampaign, CRMCampaignContact, CRMSendLog, CRMCampaignStatus, CRMContactStatus } from '../../models';
import type { TelegramPeer } from '../../models/telegram/telegram';
import { CHANNEL } from '../../ui/lib/channels/channelHelper';
import { getTelegramMessagePreview } from '../telegram/messages/TelegramMessagePreview';
import { normalizeZaloPhotoContent, toZaloJpgUrl } from '../../utils/zalo/zaloImageUrl';
import FileStorageService from '../file/FileStorageService';
import { searchPickerContacts, PickerContactRow, PickerSearchOptions, PickerSearchResult } from '../../shared/workflow/contactPickerSearch';
import { addLocalDays, localDayBuckets, localDayDiff, localDayKey, localHourBuckets, localHourKey, sqlLocalDay, sqlLocalHour } from '../../shared/analytics/localTimeBuckets';
import {
    addEngagement, campaignSendsMessage, emptyEngagement, engagementRates, engagementState, engagementSupport,
    type CampaignEngagementReport, type EngagementCounts, type EngagementSupport, type OutreachStats,
} from '../../shared/analytics/messageEngagement';
import { campaignEngagementPlan, outreachQuery } from './engagementQueries';
import { FILE_MESSAGE_FILTER, MEDIA_MESSAGE_COLUMNS, MEDIA_MESSAGE_FILTER, buildMediaCursorQuery, type MediaCursor } from './mediaMessagesQuery';
import { escapeLikePattern, foldSearchText } from '../../shared/chat/searchFold';
import { compareMessageOrder } from '../../shared/chat/messageOrder';
import {
    UNREAD_WINDOW_AFTER, UNREAD_WINDOW_BEFORE, UNREAD_WINDOW_SAME_TS_MAX, buildUnreadWindow, type UnreadWindow, type UnreadWindowGap,
} from '../../shared/chat/unreadWindow';
import {
    TELEGRAM_MISSING_MIN, isTelegramChannelThread, significantMissing, telegramIdsContiguous, telegramMessageId,
} from '../../shared/telegram/telegramHistoryGaps';
import { PINNED_READ_LIMIT, TELEGRAM_PINNED_LIMIT } from '../../shared/telegram/telegramPins';
import {
    isCurrentMessageFtsSql, MESSAGE_SEARCH_FTS_CANDIDATES, MESSAGE_SEARCH_LIMIT, MESSAGE_SEARCH_MAX_PAGE,
} from '../../shared/chat/messageSearch';
import {
    backfillPercent, dropRetiredIndexTable, ensureMessageSearchIndex, isSearchIndexDamage, listRetiredIndexTables, retiredIndexSlices, MESSAGE_FTS_STATE_KEY,
    parseBackfillState, runMessageSearchBackfill,
} from './search/messageSearchIndex';
import type { MessageSearchFilters } from './search/messageSearchFilters';
import { SearchDropped } from './search/latestSearch';
import { messageSearchPage } from './search/messageSearchPlan';
import { mergeIfNeeded, runMessageSearchMerge, setOwnMerging } from './search/messageSearchMerge';
import {
    accountSlices, addAccountPurgeJob, addMessagePurgeJob, BACKGROUND_PACE, CAMPAIGN_RECIPIENTS, deleteConversationNow, LABEL_THREADS, readAccountPurgeJobs,
    readMessagePurgeJobs, removeAccountPurgeJob, runMessagePurge, runSlices, WAITING_PACE,
    type ChildRows, type MessagePurgeJob, type PurgePace, type PurgeRunDeps,
} from './purge/messagePurge';
import { closeUntouched, dbTroubleOf, openPatiently, openTroubleOf, setDbAside, type DbTrouble } from './open/dbOpenGuard';
import { WriteWatch, type SaveTrouble } from './open/writeTrouble';
import { copyDbFile, type CopyConn, type DbFileCopy } from './move/dbFileCopy';
import { whenStartupSettled } from '../../utils/startup/startupSettle';
import { idleWaitReason, lastWakeOrStartAt, onSystemPower, systemIdleInfo } from '../../utils/startup/systemIdle';
import { createCRMContactFilter, hasCRMContactFilters, type CRMContactFilters } from '../../shared/crm/crmContactFilters';
import { campaignFlag, normalizeStopAfterFailures } from '../../shared/crm/campaignAutoStop';
import { campaignInviteGroupIds, recipientForOtherAccount, withoutInviteGroups, type CopiedRecipient } from '../../shared/crm/campaignCopy';
import { normalizeCampaignPhone } from '../../shared/crm/campaignPhones';
import { manualFields, type ManualDetails } from '../../shared/crm/personDetails';
import { mergeZaloReactionAliases, normalizeZaloReactionEmoji } from '../../shared/zalo/zaloReactions';
import { zinstantPreviewText } from '../../shared/zalo/zaloZinstant';
import { parseZaloReminderCard, withReminderFullTitle } from '../../shared/zalo/zaloReminderCard';
import { contactReplyStateSql, personChatSql } from '../../shared/chat/replyState';
import { COMMENT_CHAT_TYPE, notCommentChatSql } from '../../shared/chat/commentChat';
import { fbpPageId, isFbpCommentThread } from '../../shared/facebookPage/ids';
import { sharePersonDetails } from '../facebookPage/contacts/fbpPerson';
import { contactLastOutgoingSql } from '../../shared/chat/lastOutgoing';
import { isLinkableUrl, trimUrlEnd } from '../../shared/chat/urlText';
import { ZALO_TTL_EXPIRY_GRACE_MS, isZaloTtlExpired } from '../../shared/zalo/zaloAutoDelete';
import { TELEGRAM_TOP_MESSAGE_ID_SQL, telegramTopMessageIdParams } from './telegramTopMessage';
import { currentDbScope, getUiRemoteWorkspace, runWithDbPath, setUiRemoteWorkspace, type UiRemoteWorkspace } from './dbScope';
import { DbReadFailedError, dbReads, type ReadLane, type ReadTrouble } from './read/DbReadClient';
import { readAll, readOne, type ReadPlan, type ReadStep } from './read/readPlan';
import { SQLITE_DEFAULT_AUTOCHECKPOINT, walCheckpoints } from './checkpoint/WalCheckpointClient';
import { createLateIndex, createSmallLateIndexes, type LateIndex } from './schema/lateIndexes';
import { ioPressureRemainingMs } from '../../utils/startup/ioPressure';
import { tr } from '../../shared/i18n';

/** Message search (searchMessagesPage): one page of matches. */
export interface MessageSearchOptions extends MessageSearchFilters {
    /** Accounts searched (the merged inbox searches all of its accounts). */
    ownerIds: string[];
    query: string;
    limit?: number;
    offset?: number;
}

export interface MessageSearchPage {
    /** Message rows + `search_text`: the text the index matched (caption, file name, link title…), for the preview. */
    rows: Array<Message & { search_text?: string }>;
    hasMore: boolean;
    /** The background indexing is still running: % done (older messages may still be missing). null = complete. */
    indexingPercent: number | null;
}

/** The search index fills only a few minutes after the app opens / the machine wakes up, when the app has settled. */
const MESSAGE_SEARCH_INDEX_QUIET_MS = 3 * 60_000;
/** How often the segments that new messages left in the search index are merged. */
const MESSAGE_SEARCH_MERGE_EVERY_MS = 15_000;
/** Large segments of the search index are merged when nobody touched the machine for this long. */
const MESSAGE_SEARCH_LARGE_MERGE_IDLE_MS = 3 * 60_000;
/** A large table still without its new index: how often to look whether the machine is idle (schema/lateIndexes.ts). */
const LATE_INDEX_CHECK_MS = 2 * 60_000;
/** Repairs that look at every message: ids read at once (about 1,000 pages of the table, a moment even on a busy disk). */
const SWEEP_RANGE_IDS = 10_000;
/** The data folder is on a drive that is not ready yet: this long before asking the person. */
const DATA_FOLDER_WAIT_MS = 20_000;
/** A damaged search index is replaced at most this often: replacing it again would not help. */
const MESSAGE_SEARCH_REPLACE_EVERY_MS = 60 * 60_000;
/** An old index is dropped when the machine is idle; past this wait it is dropped anyway. */
const RETIRED_INDEX_MAX_WAIT_MS = 24 * 60 * 60_000;

// better-sqlite3: native SQLite - no WASM heap, memory-mapped I/O
/** Main DB connection = the local workspace that is running (never the remote workspace). */
let db: BetterSqlite3.Database | null = null;
/** Main DB path (DatabaseService.dbPath). */
let mainDbPath = '';
/** Cache DB of the remote workspace open on the UI: only commands from the UI (the 'ui' scope of dbScope) use it. */
let uiDb: BetterSqlite3.Database | null = null;
let uiDbPath = '';
/** Query finding a Zalo message by cliMsgId (findZaloRowByCli): one copy per DB connection. */
const zaloCliLookupStatements = new WeakMap<BetterSqlite3.Database, BetterSqlite3.Statement>();

// ── Cached secondary DB for withDbPath (avoids repeated open/close) ─────────
let _cachedSecondaryDb: BetterSqlite3.Database | null = null;
let _cachedSecondaryPath: string | null = null;
let _cachedSecondaryTimer: ReturnType<typeof setTimeout> | null = null;
const SECONDARY_DB_TTL_MS = 30_000; // auto-close after 30s idle
/** deleteConversation: this long is spent deleting right away (enough for most conversations), the rest goes on in the background. */
const DELETE_NOW_BUDGET_MS = 40;
/** Deletes left over from the last run start this long after the DB opened (the window loads its lists first). */
const DELETE_RESUME_DELAY_MS = 2_000;
/** A background delete that failed (disk full, the file locked by another program) is tried again after this long. */
const DELETE_RETRY_MS = 5 * 60_000;
/** The disk stays busy for minutes: one slice of a background delete still runs this often. */
const DELETE_MAX_HOLD_MS = 60_000;
/** A long delete waits for a checkpoint whenever the WAL is larger than this (each deleted message writes about 40 KB). */
const DELETE_MAX_WAL_BYTES = 64 * 1024 * 1024;
/** A slice of a delete does not wait longer than this for the read thread to fetch its pages. */
const DELETE_READ_AHEAD_MAX_MS = 20_000;
/** Rows of the first slice of a long write (writeInSlices): a list up to this size is saved in one go. */
const WRITE_SLICE_ROWS = 200;
/** forgetTelegramBotChecks: the slice, and the read of its pages before it (both end with the row limit). */
const TELEGRAM_BOT_CHECKS_SQL = `UPDATE contacts SET is_cov_bot = NULLIF(is_cov_bot, 0), has_main_app = NULLIF(has_main_app, 0)
    WHERE rowid IN (SELECT rowid FROM contacts WHERE channel = 'telegram_user' AND (is_cov_bot = 0 OR has_main_app = 0) LIMIT ?)`;
const TELEGRAM_BOT_CHECKS_READ_AHEAD_SQL = `SELECT count(is_cov_bot) AS n
    FROM (SELECT is_cov_bot FROM contacts WHERE channel = 'telegram_user' AND (is_cov_bot = 0 OR has_main_app = 0) LIMIT ?)`;
/** Recipients of a campaign / conversations of a label removed at once, before the rest follows in slices. */
const CHILD_ROWS_NOW = 50;
/** A list of group members up to this size is simply saved (saveGroupMembersAsync). */
const FEW_GROUP_MEMBERS = 50;
/** A vote on a poll: the poll message is looked for among this many newest messages of the group. */
const POLL_SEARCH_MESSAGES = 3_000;
/** markAsRead: at most this many newest messages of the conversation are marked 'read' (keeps opening a conversation to a few ms). */
const MARK_READ_SCOPE = 200;
/** markAsRead: messages looked at besides the unread ones (my own messages in between; the window has just read these rows). */
const MARK_READ_MARGIN = 20;
/** markAsRead, Telegram: the newest rows whose highest id becomes the read mark (rows of one second are not in id order). */
const READ_MARK_NEWEST_SCOPE = 20;
/** getLinks: conversations (per DB) whose links were already backfilled from old messages in this session. */
const linksBackfilledThreads = new Set<string>();
/**
 * The "same conversation" condition when looking up a message by msg_id / cli_msg_id. Writing `thread_id = ?` makes SQLite (DB not ANALYZE'd) pick
 * idx_messages_thread(_cursor) (owner, thread_id) and SCAN THE WHOLE CONVERSATION to find one message: measured 390 ms per call on a conversation of
 * 99k messages; on app open, quotes whose original message is not loaded yet are looked up one message at a time (getMessageById), taking ~13 s of the main thread. CAST keeps the
 * comparison of the TEXT column (numeric parameters still match, unlike `+thread_id`) but cannot use the thread index → SQLite looks up the
 * msg_id index (UNIQUE) / idx_messages_cli and then filters the conversation (0,3 ms). The OR of msg_id / cli_msg_id is split into 2 lookups:
 * OR + CAST makes SQLite scan every message of the account.
 */
const SAME_THREAD_SQL = 'CAST(thread_id AS TEXT) = ?';
/**
 * Channels whose msg_id is unique per account, so a row may be touched by a bare msg_id. Positive list on purpose:
 * Telegram (per-chat numbers), WhatsApp and Instagram (ids not guaranteed unique across chats) are only touched
 * inside their own conversation.
 */
export const ACCOUNT_UNIQUE_MSG_ID_CHANNELS = ['zalo', 'facebook'] as const;
export const ACCOUNT_UNIQUE_MSG_ID_SQL = `COALESCE(channel, 'zalo') IN (${ACCOUNT_UNIQUE_MSG_ID_CHANNELS.map(c => `'${c}'`).join(', ')})`;
/** last_message_time in milliseconds (old records stored seconds). */
const CONTACT_LAST_MS_SQL = `(CASE WHEN last_message_time > 0 AND last_message_time < 100000000000 THEN last_message_time * 1000 ELSE last_message_time END)`;
/**
 * Saves one group member: name / avatar / role take the new value as before; an empty new @username (the caller does not have one: Zalo, message
 * history, member scan) KEEPS the saved @username. Before this, INSERT OR REPLACE deleted the Telegram @username, so the
 * @mention box had to ask each person through the API every time @ was typed.
 */
const GROUP_MEMBER_UPSERT_SQL = `
    INSERT INTO page_group_member
        (owner_zalo_id, group_id, member_id, display_name, avatar, role, username, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner_zalo_id, group_id, member_id) DO UPDATE SET
        display_name = excluded.display_name,
        avatar = excluded.avatar,
        role = excluded.role,
        username = CASE WHEN excluded.username <> '' THEN excluded.username ELSE page_group_member.username END,
        updated_at = excluded.updated_at`;

function getCachedSecondaryDb(targetDbPath: string): BetterSqlite3.Database {
    if (_cachedSecondaryPath === targetDbPath && _cachedSecondaryDb) {
        keepCachedSecondaryDb();
        return _cachedSecondaryDb;
    }
    // Close previous if different path
    closeCachedSecondaryDb();
    _cachedSecondaryDb = new BetterSqlite3(targetDbPath);
    _cachedSecondaryDb.pragma('journal_mode = WAL');
    _cachedSecondaryPath = targetDbPath;
    keepCachedSecondaryDb();
    return _cachedSecondaryDb;
}

/** It is in use: starts its idle time again. */
function keepCachedSecondaryDb(): void {
    if (_cachedSecondaryTimer) clearTimeout(_cachedSecondaryTimer);
    _cachedSecondaryTimer = setTimeout(closeCachedSecondaryDb, SECONDARY_DB_TTL_MS);
}

/** The same database file (Windows is case-insensitive). */
function samePath(a: string, b: string): boolean {
    if (!a || !b) return false;
    if (a === b) return true;
    const ra = path.resolve(a);
    const rb = path.resolve(b);
    return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

/**
 * DB connection for the running code (dbScope.ts): no scope → the main DB (the running local workspace); scope
 * 'ui' (command from the UI of a remote workspace) → the cache DB of that workspace; scope 'path' (withDbPath) → that DB.
 */
function currentDb(): BetterSqlite3.Database | null {
    const scope = currentDbScope();
    if (!scope) return db;
    if (scope.kind === 'ui') return uiDb && getUiRemoteWorkspace() ? uiDb : db;
    if (samePath(scope.dbPath, mainDbPath)) return db;
    if (uiDb && samePath(scope.dbPath, uiDbPath)) return uiDb;
    return getCachedSecondaryDb(scope.dbPath);
}

function conn(): BetterSqlite3.Database {
    return currentDb()!;
}

function closeCachedSecondaryDb(): void {
    if (_cachedSecondaryTimer) { clearTimeout(_cachedSecondaryTimer); _cachedSecondaryTimer = null; }
    if (_cachedSecondaryDb) {
        try { _cachedSecondaryDb.close(); } catch {}
        _cachedSecondaryDb = null;
        _cachedSecondaryPath = null;
    }
}

/** Runs `fn` with SQLite's protection of the tables behind a virtual table (the search index) switched off. */
function withoutProtection<T>(target: BetterSqlite3.Database, fn: () => T): T {
    const switchable = target as unknown as { unsafeMode?: (on: boolean) => unknown };
    switchable.unsafeMode?.(true);
    try {
        return fn();
    } finally {
        switchable.unsafeMode?.(false);
    }
}

/**
 * Accounts of an analytics query: one zaloId (every existing caller) or several (Reports with a
 * multi-account selection). Trimmed, empty ids dropped, de-duplicated, order kept.
 */
function analyticsAccountIds(zaloIds: string | string[] | null | undefined): string[] {
    const list = Array.isArray(zaloIds) ? zaloIds : [zaloIds];
    return Array.from(new Set(list.map(id => String(id ?? '').trim()).filter(Boolean)));
}

/** `column = ?` for one account (the single-account SQL, unchanged), `column IN (?, ...)` for several. */
function sqlAccountFilter(column: string, ids: string[]): string {
    return ids.length === 1 ? `${column} = ?` : `${column} IN (${ids.map(() => '?').join(', ')})`;
}

/**
 * Optional account filter on employee_message_log.zalo_id (Reports → Employees).
 * null/undefined = every account (the report from before the filter existed); [] = no account.
 */
function employeeLogAccountFilter(zaloIds?: string[] | null): { sql: string; params: string[] } {
    if (!Array.isArray(zaloIds)) return { sql: '', params: [] };
    const ids = analyticsAccountIds(zaloIds);
    if (ids.length === 0) return { sql: ' AND 1 = 0', params: [] };
    return { sql: ` AND ${sqlAccountFilter('zalo_id', ids)}`, params: ids };
}

/** Step results of a workflow run; a row that was cut off (JSON not valid) shows no steps instead of hiding the whole list. */
function parseRunLogNodes(json: unknown): any[] {
    try {
        const nodes = JSON.parse(String(json || '[]'));
        return Array.isArray(nodes) ? nodes : [];
    } catch {
        return [];
    }
}

/**
 * Result of saveFBMessage: `new` = new row; `repaired` = the row already exists (an earlier copy from another source) but is still empty / is the
 * "File đính kèm không hiển thị" (Attachment not shown) card, and this time it was fixed; `duplicate` = the row already exists, nothing changed (MQTT and the bridge both receive
 * the same message, or a replay).
 */
export type FbSaveOutcome = 'new' | 'repaired' | 'duplicate';

/** A new recipient of a campaign, waiting (cloneCRMCampaignIntoAccounts, addCampaignContacts). */
const CAMPAIGN_RECIPIENT_INSERT_SQL = `
    INSERT OR IGNORE INTO crm_campaign_contacts
        (campaign_id, owner_zalo_id, contact_id, display_name, avatar, phone, custom_message, status, sent_at, retry_count, error)
    VALUES (?,?,?,?,?,?,?,'pending',0,0,'')`;

/** A recipient given to DatabaseService.addCampaignContacts. */
export interface CampaignRecipientInput {
    contactId: string;
    displayName?: string;
    avatar?: string;
    phone?: string;
    message?: string;
}

/** Options of DatabaseService.getSendLog / getSendLogCounts. */
export interface SendLogOpts {
    contactId?: string;
    campaignId?: number;
    limit?: number;
    /** 'sent' | 'failed' */
    status?: string;
    /** 'message' | 'friend_request' | 'invite_to_group' */
    sendType?: string;
    search?: string;
    /** Handlers only: also return getSendLogCounts. */
    withCounts?: boolean;
    /** Handlers only (with withCounts): return counts and no rows. */
    countsOnly?: boolean;
}

/** Send log chip counts (see DatabaseService.getSendLogCounts). */
export interface SendLogCounts {
    total: number;
    sent: number;
    failed: number;
    byType: Record<string, number>;
    byDay: Array<{ day: string; sent: number; failed: number }>;
}

class DatabaseService {
    private static instance: DatabaseService;
    private initialized = false;

    /** Main DB path (stored in mainDbPath so currentDb() can compare). */
    private get dbPath(): string {
        return mainDbPath;
    }

    private set dbPath(value: string) {
        mainDbPath = value;
    }

    /** Open a better-sqlite3 database at the given path with WAL mode */
    private openDb(dbPath: string): BetterSqlite3.Database {
        const newDb = new BetterSqlite3(dbPath);
        try {
            newDb.pragma('journal_mode = WAL');
            newDb.pragma('synchronous = NORMAL');
            // 32 MB page cache instead of SQLite's 2 MB: the index pages every message write and conversation read touches stay in memory
            // instead of being read again from a disk that may be busy
            newDb.pragma('cache_size = -32768');
            // Nothing is copied from the WAL into the file until the DB has proved to be sound (acceptDb): closeUntouched() can still leave both as they were
            newDb.pragma('wal_autocheckpoint = 0');
        } catch (err) {
            // Left open, the file could neither be tried again nor moved aside (Windows)
            this.closeFailed(newDb, dbPath);
            throw err;
        }
        return newDb;
    }

    /** The DB works. From here on the WAL is copied back into the file, by a worker and not on the main thread (checkpoint/WalCheckpointClient.ts). */
    private acceptDb(dbPath: string, opened: BetterSqlite3.Database): void {
        opened.pragma(`wal_autocheckpoint = ${SQLITE_DEFAULT_AUTOCHECKPOINT}`);
        walCheckpoints.attach(dbPath, opened);
    }

    private closeFailed(failed: BetterSqlite3.Database, dbPath: string): void {
        closeUntouched(failed, () => new BetterSqlite3(dbPath, { readonly: true }));
    }

    /** Tables, columns and indexes of the DB that conn() points to. Safe to run again. */
    private prepareSchema(): void {
        this.createTables();
        this.migrate();
        this.migrateFTS5();
        this.migrateMediaLibrary();
        this.initErpSchema();
    }

    /**
     * Opens a file as the main DB and brings its schema up to date. When that fails, the DB in use before is the main DB again and nothing of the new one
     * stays open, so the caller can try again, move the file aside or go on as before. The caller closes the previous connection.
     */
    private openAsMain(dbPath: string): void {
        const previous = { conn: db, path: this.dbPath, initialized: this.initialized };
        const opened = this.openDb(dbPath);
        db = opened;
        this.dbPath = dbPath;
        try {
            this.prepareSchema();
            this.acceptDb(dbPath, opened);
            this.initialized = true;
        } catch (err) {
            this.closeFailed(opened, dbPath);
            db = previous.conn;
            this.dbPath = previous.path;
            this.initialized = previous.initialized;
            throw err;
        }
    }

    private readonly openGuard = { log: (msg: string) => Logger.warn(`[DatabaseService] ${msg}`) };

    public static getInstance(): DatabaseService {
        if (!DatabaseService.instance) {
            DatabaseService.instance = new DatabaseService();
        }
        return DatabaseService.instance;
    }

    public async initialize(): Promise<void> {
        for (;;) {
            try {
                await this.openConfiguredDb();
                return;
            } catch (error: any) {
                Logger.error(`[DatabaseService] Failed to initialize: ${error.message}`);
                // Never go on with an empty DB on our own: the shop would think everything is lost. The person decides.
                let choice: 'retry' | 'new' | 'quit';
                try {
                    choice = this.askAboutOpenFailure(error);
                } catch (dialogErr: any) {
                    this.openInMemory(dialogErr);
                    return;
                }
                if (choice === 'quit') {
                    app.quit();
                    return;
                }
                if (choice === 'new') {
                    try {
                        Logger.warn(`[DatabaseService] Starting with a new DB, the damaged one is kept as ${setDbAside(this.dbPath)}`);
                    } catch (asideErr: any) {
                        Logger.error(`[DatabaseService] The damaged DB could not be moved aside: ${asideErr.message}`);
                    }
                }
            }
        }
    }

    /** The DB did not open: says what is wrong and what helps. Whatever is chosen, no file is deleted. */
    private askAboutOpenFailure(error: any): 'retry' | 'new' | 'quit' {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { dialog } = require('electron') as typeof import('electron');
        const trouble = openTroubleOf(error, this.dbPath);
        const unknown = [
            tr('Deplao chưa mở được file dữ liệu.'),
            tr('Dữ liệu vẫn còn nguyên. Bấm Thử lại, nếu vẫn lỗi thì khởi động lại máy rồi mở Deplao.'),
        ];
        const texts: Record<DbTrouble, string[]> = {
            full: [
                tr('Ổ đĩa đã đầy nên Deplao chưa mở được dữ liệu.'),
                tr('Dữ liệu vẫn còn nguyên. Dọn bớt ổ đĩa rồi bấm Thử lại.'),
            ],
            locked: [
                tr('Một chương trình khác đang giữ file dữ liệu của Deplao.'),
                tr('Thường là phần mềm diệt virus, phần mềm đồng bộ (OneDrive, Google Drive) hoặc một bản Deplao khác. Tắt chương trình đó rồi bấm Thử lại. Dữ liệu vẫn còn nguyên.'),
            ],
            damaged: [
                tr('File dữ liệu bị hỏng nên Deplao không đọc được.'),
                tr('Nếu có bản sao lưu, bấm Thoát rồi chép bản đó vào chỗ file này. Tạo dữ liệu mới thì Deplao mở như lần đầu, file hỏng được đổi tên và giữ lại cùng thư mục.'),
            ],
            io: unknown,
            other: unknown,
        };
        const buttons = trouble === 'damaged' ? [tr('Thử lại'), tr('Tạo dữ liệu mới'), tr('Thoát')] : [tr('Thử lại'), tr('Thoát')];
        const answer = dialog.showMessageBoxSync({
            type: 'error',
            title: tr('Chưa mở được dữ liệu'),
            message: texts[trouble][0],
            detail: `${texts[trouble][1]}\n\n${this.dbPath}\n${error.message}`,
            buttons,
            defaultId: 0,
            cancelId: buttons.length - 1,
            noLink: true,
        });
        if (answer === 0) return 'retry';
        return trouble === 'damaged' && answer === 1 ? 'new' : 'quit';
    }

    /** No window can be shown yet (very early in the start): the app at least comes up. */
    private openInMemory(reason: any): void {
        Logger.error(`[DatabaseService] Dialog failed, using in-memory fallback: ${reason?.message || reason}`);
        try {
            db = new BetterSqlite3(':memory:');
            this.createTables();
            this.migrate();
            this.initErpSchema();
            this.initialized = true;
            Logger.warn(`[DatabaseService] Using in-memory database as last-resort fallback`);
        } catch (err: any) {
            Logger.error(`[DatabaseService] In-memory fallback also failed: ${err.message}`);
        }
    }

    /** The data folder is missing and the person chose to go on with the default one: until the app is closed. */
    private useDefaultFolder = false;

    /**
     * The data folder chosen in Settings is not there: Deplao opens together with Windows, before a USB or network drive is ready. Going on would open an
     * empty DB in the default folder, so wait a little, then ask. false = the person closes the app.
     */
    private async waitForDataFolder(folder: string): Promise<boolean> {
        Logger.warn(`[DatabaseService] Data folder not found, waiting for it: ${folder}`);
        let until = Date.now() + DATA_FOLDER_WAIT_MS;
        for (;;) {
            while (Date.now() < until) {
                await new Promise((resolve) => setTimeout(resolve, 1_000));
                if (fs.existsSync(folder)) return true;
            }
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { dialog } = require('electron') as typeof import('electron');
            const answer = dialog.showMessageBoxSync({
                type: 'warning',
                title: tr('Chưa mở được dữ liệu'),
                message: tr('Không thấy thư mục dữ liệu của Deplao.'),
                detail: `${tr('Ổ đĩa chứa thư mục này chưa sẵn sàng, hoặc thư mục đã bị đổi tên. Cắm lại ổ đĩa rồi bấm Thử lại. Nếu dùng thư mục mặc định, dữ liệu ở thư mục này chưa hiện cho tới khi mở lại được ổ đĩa.')}\n\n${folder}`,
                buttons: [tr('Thử lại'), tr('Dùng thư mục mặc định'), tr('Thoát')],
                defaultId: 0,
                cancelId: 2,
                noLink: true,
            });
            if (answer === 1) {
                this.useDefaultFolder = true;
                return true;
            }
            if (answer !== 0) return false;
            if (fs.existsSync(folder)) return true;
            until = Date.now() + 5_000;
        }
    }

    /** The custom data folder of the config when it does not exist right now, else ''. */
    private missingDataFolder(userDataPath: string): string {
        if (this.useDefaultFolder) return '';
        try {
            const folder = JSON.parse(fs.readFileSync(path.join(userDataPath, 'deplao-config.json'), 'utf-8'))?.dbFolder;
            return folder && !fs.existsSync(folder) ? String(folder) : '';
        } catch {
            return ''; // no config: the default folder
        }
    }

    /**
     * Finds the DB file of this machine and opens it. The file is opened before this function gives the turn back for the first time (unless something is
     * wrong): restoring a copy closes the DB, replaces the file and opens it again with nothing in between.
     */
    private async openConfiguredDb(): Promise<void> {
        const userDataPath = app.getPath('userData');
        Logger.log(`[DatabaseService] userData path: ${userDataPath}`);
        const missing = this.missingDataFolder(userDataPath);
        if (missing && !(await this.waitForDataFolder(missing))) {
            app.quit();
            return;
        }

        // ─── Workspace-aware DB path resolution ─────────────────────
        // The main DB = the local workspace that is running, even when the app is opened while the UI is on an employee (remote) workspace:
        // Telegram / Facebook / workflow… of the local workspace keep running. The cache DB of the remote workspace is opened separately (end of the function).
        let resolvedViaWorkspace = false;
        let uiRemote: { workspaceId: string; dbPath: string; mediaDir: string } | null = null;
        try {
            const WorkspaceManager = require('../../utils/app/WorkspaceManager').default;
            const wm = WorkspaceManager.getInstance();
            const runtimeWs = wm.getRuntimeWorkspace();
            const runtimeDbPath = runtimeWs ? wm.resolveDbPath(runtimeWs.dbPath || 'deplao-tool.db') : '';
            if (runtimeDbPath) {
                this.dbPath = runtimeDbPath;
                resolvedViaWorkspace = true;
                Logger.log(`[DatabaseService] DB path from WorkspaceManager: ${this.dbPath}`);
            }
            const uiWs = wm.getUiActiveWorkspace();
            if (uiWs?.type === 'remote') {
                uiRemote = {
                    workspaceId: uiWs.id,
                    dbPath: wm.resolveDbPath(uiWs.dbPath || `workspace-${uiWs.id}/deplao-tool.db`),
                    mediaDir: wm.resolveMediaPath(uiWs),
                };
            }
        } catch { /* WorkspaceManager not yet initialized - fall back to legacy */ }

        if (!resolvedViaWorkspace) {
            let dbFolder = userDataPath;
            const configPath = path.join(userDataPath, 'deplao-config.json');
            if (fs.existsSync(configPath)) {
                try {
                    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
                    if (cfg.dbFolder) {
                        if (fs.existsSync(cfg.dbFolder)) {
                            dbFolder = cfg.dbFolder;
                            Logger.log(`[DatabaseService] Using custom dbFolder from config: ${dbFolder}`);
                        } else {
                            Logger.warn(`[DatabaseService] Configured dbFolder not found: ${cfg.dbFolder} - attempting to create it`);
                            try {
                                fs.mkdirSync(cfg.dbFolder, { recursive: true });
                                dbFolder = cfg.dbFolder;
                                Logger.log(`[DatabaseService] Created missing dbFolder: ${dbFolder}`);
                            } catch (mkErr: any) {
                                Logger.error(`[DatabaseService] Cannot create dbFolder ${cfg.dbFolder}: ${mkErr.message} - falling back to userData`);
                            }
                        }
                    }
                } catch {}
            }
            this.dbPath = path.join(dbFolder, 'deplao-tool.db');
        }

        const dir = path.dirname(this.dbPath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const dbPath = this.dbPath;
        await openPatiently(dbPath, () => this.openAsMain(dbPath), this.openGuard);
        this.afterMainOpened();
        Logger.log(`[DatabaseService] Initialized at ${this.dbPath} (better-sqlite3, WAL mode)`);
        if (uiRemote) {
            try {
                this.openUiWorkspaceDb(uiRemote);
            } catch (uiErr: any) {
                Logger.error(`[DatabaseService] Remote workspace DB open failed: ${uiErr?.message || uiErr}`);
            }
        }
    }

    /** One-time repairs (each looks after its own errors) and the work that waits until the app has settled. */
    private afterMainOpened(): void {
        this.encryptStoredCredentials();
        this.repairZaloZinstantPreviewsOnce();
        this.clearDefaultLabelEmojiOnce();
        this.repairNonZaloContactChannelsOnce();
        this.scheduleJxlImageRepair();
        this.scheduleRemotePinTrim();
        this.scheduleMessageSearchIndex();
        this.resumePendingDeletes(db);
    }

    /**
     * A damaged DB: kept under another name, and a new one takes its place. Any other error goes on to the caller: the file may be fine. Returns where the
     * damaged file is now.
     */
    private startOverIfDamaged(dbPath: string, err: any, open: () => void): string {
        if (dbTroubleOf(err) !== 'damaged') throw err;
        const kept = setDbAside(dbPath);
        Logger.error(`[DatabaseService] ${dbPath} is damaged (${err.message}): kept as ${kept}, starting with a new one`);
        open();
        return kept;
    }

    /** No-op: better-sqlite3 with WAL mode writes directly to disk. Kept for API compat. */
    public save(): void {
        // better-sqlite3 writes to disk automatically via WAL - nothing to do
    }

    /** No-op: better-sqlite3 auto-persists. Kept for API compat. */
    private scheduleSave(): void {
        // No-op - WAL mode auto-writes
    }

    /**
     * WAL checkpoint - ensures all writes are flushed to main DB file.
     * Call before copy/move DB file, switch workspace, or app quit.
     */
    public forceFlush(): void {
        // A checkpoint running in the worker would make TRUNCATE give up ("busy"), and the callers copy the DB file right after
        if (!walCheckpoints.pauseSync()) Logger.warn('[DatabaseService] Checkpoint worker did not pause in time before the WAL flush');
        try {
            if (db) {
                const row = (db.pragma('wal_checkpoint(TRUNCATE)') as Array<{ busy?: number; log?: number; checkpointed?: number }> | undefined)?.[0];
                if (row?.busy) Logger.warn(`[DatabaseService] WAL checkpoint busy for ${this.dbPath} (${row.checkpointed}/${row.log} pages)`);
                else Logger.log(`[DatabaseService] WAL checkpoint completed for ${this.dbPath}`);
            }
            if (uiDb) uiDb.pragma('wal_checkpoint(TRUNCATE)');
        } catch (err: any) {
            Logger.warn(`[DatabaseService] WAL checkpoint error: ${err.message}`);
        } finally {
            walCheckpoints.resume();
        }
    }

    /**
     * The UI opens a remote workspace (employee): opens its cache DB for commands from the UI ('ui' scope of dbScope).
     * The main DB (local workspace) stays as is, so everything running in the background for the local workspace does not write here by mistake.
     */
    public openUiWorkspaceDb(ws: UiRemoteWorkspace): void {
        const target = path.resolve(ws.dbPath);
        if (samePath(target, this.dbPath)) throw new Error(tr('Remote workspace DB trùng CSDL chính: {{target}}', { target }));
        if (!(uiDb && samePath(uiDbPath, target))) {
            this.closeUiWorkspaceDb();
            const dir = path.dirname(target);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            // A secondary connection (withDbPath) to the same file → close it, use one connection
            if (_cachedSecondaryPath && samePath(_cachedSecondaryPath, target)) closeCachedSecondaryDb();
            const open = () => {
                const opened = this.openDb(target);
                uiDb = opened;
                uiDbPath = target;
                try {
                    runWithDbPath(target, () => {
                        this.prepareSchema();
                        this.acceptDb(target, opened);
                        this.encryptStoredCredentials();
                        this.repairZaloZinstantPreviewsOnce();
                        this.clearDefaultLabelEmojiOnce();
                        this.repairNonZaloContactChannelsOnce();
                    });
                } catch (err) {
                    walCheckpoints.detachSync(target);
                    this.closeFailed(opened, target);
                    uiDb = null;
                    uiDbPath = '';
                    throw err;
                }
            };
            try {
                open();
            } catch (err) {
                // Only a copy of what the Boss machine has: a new one fills up again by itself
                this.startOverIfDamaged(target, err, open);
            }
            this.resumePendingDeletes(uiDb);
        }
        setUiRemoteWorkspace({ workspaceId: ws.workspaceId, dbPath: target, mediaDir: ws.mediaDir });
        Logger.log(`[DatabaseService] Remote workspace DB ready at ${target} (main DB stays ${this.dbPath})`);
    }

    /** The UI leaves the remote workspace: close its cache DB. */
    public closeUiWorkspaceDb(): void {
        setUiRemoteWorkspace(null);
        if (!uiDb) return;
        dbReads.closeAllSync();
        walCheckpoints.detachSync(uiDbPath);
        this.releaseSearchMerging(uiDb);
        try { uiDb.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
        try { uiDb.close(); } catch { /* ignore */ }
        Logger.log(`[DatabaseService] Remote workspace DB closed: ${uiDbPath}`);
        uiDb = null;
        uiDbPath = '';
    }

    /**
     * Close the database connection and release file locks.
     * MUST be called in before-quit to ensure WAL/SHM files are released
     * before the NSIS installer runs (prevents DB corruption during updates).
     */
    public close(): void {
        this.closeUiWorkspaceDb();
        closeCachedSecondaryDb();
        // The read worker releases the file first (Windows does not allow replacing / deleting an open file, e.g. restoring right after close())
        dbReads.closeAllSync();
        walCheckpoints.detachAllSync();
        try {
            if (db) {
                this.releaseSearchMerging(db);
                // Flush WAL first
                try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch {}
                db.close();
                db = null;
                this.initialized = false;
                Logger.log(`[DatabaseService] DB closed cleanly: ${this.dbPath}`);
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] DB close error: ${err.message}`);
        }
    }

    /** Before a connection closes: FTS5 merges the search index by itself again (an older Deplao may open this DB next). */
    private releaseSearchMerging(target: BetterSqlite3.Database | null): void {
        try { if (target) setOwnMerging(target, false); } catch { /* read-only or full disk: the next open sets it anyway */ }
    }

    /**
     * Reinitialize DatabaseService from the new path (re-reads deplao-config.json).
     * Call after changing dbFolder in the config so it applies at once, without a restart.
     * `ask: false`: a DB that does not open is an error for the caller (it still has the old folder) instead of a question to the person.
     */
    public async reinitialize(opts: { ask?: boolean } = {}): Promise<void> {
        Logger.log('[DatabaseService] Reinitializing from new config...');
        this.closeUiWorkspaceDb();
        closeCachedSecondaryDb();
        dbReads.closeAllSync();
        walCheckpoints.detachSync(this.dbPath);
        this.releaseSearchMerging(db);
        try { db?.close(); } catch {}
        db = null;
        this.initialized = false;
        this.dbPath = '';
        await (opts.ask === false ? this.openConfiguredDb() : this.initialize());
        Logger.log(`[DatabaseService] Reinitialized at ${this.dbPath}`);
    }

    /** Before the file of a workspace that is not open is deleted: Windows refuses while a connection of ours still holds it. */
    public releaseDbFile(dbPath: string): void {
        if (_cachedSecondaryPath && samePath(_cachedSecondaryPath, dbPath)) closeCachedSecondaryDb();
        dbReads.closeAllSync();
    }

    /** Copies a DB file of this machine while it stays in use (move/dbFileCopy.ts). */
    public async copyDbFile(from: string, to: string): Promise<DbFileCopy> {
        const open = samePath(from, this.dbPath) ? db : uiDb && samePath(from, uiDbPath) ? uiDb : null;
        // Most of the WAL goes back in the worker, so that the last bit is short work for the main thread
        await walCheckpoints.checkpointNow(from);
        return copyDbFile(from, to, {
            conn: open as CopyConn | null,
            open: (file, options) => new BetterSqlite3(file, options) as unknown as CopyConn,
        });
    }

    private switching = false;

    /**
     * Makes another workspace's DB the main DB. The new file is opened first, while the old one stays in use: a file that does not open (another program
     * holds it, the disk is full) changes nothing, the app goes on with the workspace it had. Throws in that case.
     */
    public async switchToWorkspaceDb(newDbPath: string): Promise<void> {
        const targetDbPath = path.resolve(newDbPath);
        // A switch still waiting for its file: this one goes after it
        while (this.switching) await new Promise((resolve) => setTimeout(resolve, 100));
        const prevDbPath = this.dbPath;
        if (prevDbPath && path.resolve(prevDbPath) === targetDbPath) {
            Logger.log(`[DatabaseService] Switch skipped - already using ${targetDbPath}`);
            return;
        }
        Logger.log(`[DatabaseService] Switching DB to: ${newDbPath}`);
        const prevDb = db;
        this.switching = true;
        try {
            const dir = path.dirname(targetDbPath);
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
                Logger.log(`[DatabaseService] Created directory: ${dir}`);
            }
            const open = () => this.openAsMain(targetDbPath);
            try {
                await openPatiently(targetDbPath, open, this.openGuard);
            } catch (err) {
                this.tellDamagedWorkspace(this.startOverIfDamaged(targetDbPath, err, open));
            }

            // The new DB is in use from here on: everything lets go of the old file
            closeCachedSecondaryDb();
            dbReads.closeAllSync();
            if (prevDbPath) walCheckpoints.detachSync(prevDbPath);
            this.releaseSearchMerging(prevDb);
            try {
                prevDb?.close();
            } catch (closeErr: any) {
                Logger.warn(`[DatabaseService] Failed to close previous DB after the switch: ${closeErr.message}`);
            }
            this.afterMainOpened();
            Logger.log(`[DatabaseService] Workspace DB ready at ${this.dbPath}`);
        } catch (err: any) {
            const errMsg = err?.message || String(err);
            Logger.error(`[DatabaseService] switchToWorkspaceDb failed: ${errMsg}. Still using ${this.dbPath}.`);
            throw new Error(`switchToWorkspaceDb failed: ${errMsg}`);
        } finally {
            this.switching = false;
        }
    }

    private tellDamagedWorkspace(kept: string): void {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { dialog } = require('electron') as typeof import('electron');
            void dialog.showMessageBox({
                type: 'warning',
                title: tr('File dữ liệu bị hỏng'),
                message: tr('File dữ liệu của workspace này bị hỏng nên Deplao đã tạo dữ liệu mới.'),
                detail: `${tr('File cũ vẫn được giữ lại, bạn có thể gửi cho người hỗ trợ:')}\n\n${kept}`,
                buttons: [tr('Đóng')],
                noLink: true,
            });
        } catch { /* no window */ }
    }

    /**
     * Runs `fn` on the DB `targetDbPath` (e.g. the Boss DB / an employee workspace's DB). Scope follows the running flow (dbScope):
     * it does not change the DB of other code running in parallel, and the async part of `fn` stays on the right DB. Before, the function swapped the shared
     * `db` variable and then restored it, so IPC calls running in between wrote to the wrong DB.
     */
    public withDbPath<T>(targetDbPath: string, fn: () => T): T {
        if (samePath(this.getDbPath(), targetDbPath)) return fn();
        return runWithDbPath(targetDbPath, fn);
    }

    /** Same as withDbPath (kept for old callers that pass an async function). */
    public async withDbPathAsync<T>(targetDbPath: string, fn: () => Promise<T>): Promise<T> {
        if (samePath(this.getDbPath(), targetDbPath)) return fn();
        return runWithDbPath(targetDbPath, fn);
    }

    /**
     * Execute a callback against a SEPARATE DB instance - does NOT swap the global db.
     * Safe for use from relay/socket handlers that may run concurrently with IPC.
     */
    public queryOtherDb<T>(targetDbPath: string, fn: (otherDb: any) => T): T {
        const resolvedPath = path.resolve(targetDbPath);
        if (!fs.existsSync(resolvedPath)) {
            throw new Error(`DB file not found: ${resolvedPath}`);
        }
        const otherDb = new BetterSqlite3(resolvedPath, { readonly: false });
        otherDb.pragma('journal_mode = WAL');
        try {
            return fn(otherDb);
        } finally {
            try { otherDb.close(); } catch {}
        }
    }

    private saveTroubleListener: ((kind: SaveTrouble | null) => void) | null = null;
    private readonly writeWatch = new WriteWatch({
        onTrouble: (kind) => {
            Logger.error(`[DatabaseService] Saving fails: ${kind} (${this.dbPath})`);
            this.saveTroubleListener?.(kind);
        },
        onOver: () => {
            Logger.log('[DatabaseService] Saving works again');
            this.saveTroubleListener?.(null);
        },
    });

    /** The disk is full, a program keeps the file, the file is damaged…: told once per kind, null = saving works again (open/writeTrouble.ts). */
    public onSaveTrouble(listener: ((kind: SaveTrouble | null) => void) | null): void {
        this.saveTroubleListener = listener;
    }

    /**
     * Writes go through here, so that one that fails is noticed. `sql`: the single statement `job` runs, which can then be run again after a repair of the
     * search index; '' = it cannot.
     */
    private write<T>(sql: string, job: (c: BetterSqlite3.Database) => T): T {
        const target = conn();
        try {
            const out = job(target);
            this.writeWatch.worked(target);
            return out;
        } catch (err: any) {
            if (dbTroubleOf(err) === 'damaged') {
                if (sql && /\bmessages\b/.test(sql)) {
                    const saved = this.writeWithNewSearchIndex(target, () => job(target));
                    if (saved) return saved.value;
                } else if (isSearchIndexDamage(err)) {
                    this.replaceSearchIndex(target);
                }
            }
            this.writeWatch.failed(target, err);
            throw err;
        }
    }

    private searchIndexReplacedAt = new WeakMap<BetterSqlite3.Database, number>();

    /** The search index of this DB may be replaced now (not again shortly after the last time). */
    private mayReplaceSearchIndex(target: BetterSqlite3.Database): boolean {
        const last = this.searchIndexReplacedAt.get(target) ?? 0;
        const since = Date.now() - last;
        if (since >= 0 && since < MESSAGE_SEARCH_REPLACE_EVERY_MS) return false;
        this.searchIndexReplacedAt.set(target, Date.now());
        return true;
    }

    /**
     * A message could not be saved because a page of the DB is damaged. Every message also goes into the search index, by far the largest part of the file: does
     * it work with a new index in place of the old one? If not the damage is somewhere else, and everything stays as it was. null = not saved.
     */
    private writeWithNewSearchIndex<T>(target: BetterSqlite3.Database, job: () => T): { value: T } | null {
        if (!this.mayReplaceSearchIndex(target)) return null;
        try {
            target.exec('SAVEPOINT new_search_index');
        } catch {
            return null;
        }
        try {
            ensureMessageSearchIndex(target, Date.now(), { damaged: true });
            const value = job();
            target.exec('RELEASE new_search_index');
            this.searchIndexReplaced(target);
            return { value };
        } catch {
            try {
                target.exec('ROLLBACK TO new_search_index');
                target.exec('RELEASE new_search_index');
            } catch { /* SQLite has rolled back by itself */ }
            return null;
        }
    }

    /** The search index is damaged for certain (FTS5 says so): a new one takes its place. false = not done. */
    private replaceSearchIndex(target: BetterSqlite3.Database): boolean {
        if (!this.mayReplaceSearchIndex(target)) return false;
        try {
            ensureMessageSearchIndex(target, Date.now(), { damaged: true });
        } catch (err: any) {
            Logger.warn(`[Tìm kiếm] Chưa thay được chỉ mục bị hỏng: ${err?.message || err}`);
            return false;
        }
        this.searchIndexReplaced(target);
        return true;
    }

    private searchIndexReplaced(target: BetterSqlite3.Database): void {
        Logger.warn('[Tìm kiếm] Chỉ mục tìm kiếm bị hỏng: đã thay chỉ mục mới, tin cũ được lập chỉ mục lại ở nền');
        this.messagesFtsReady.delete(target);
        try { setOwnMerging(target, true); } catch { /* FTS5 merges by itself */ }
        if (target === db) this.scheduleMessageSearchIndex();
    }

    /** A read found the file damaged or the disk failing: the person has to know. */
    private noteReadTrouble(trouble: ReadTrouble | DbTrouble, err: any): void {
        if (isSearchIndexDamage(err) || /SQLITE_CORRUPT_VTAB|fts5: corruption/i.test(String(err?.cause || ''))) return;
        if (trouble === 'damaged' || trouble === 'io' || trouble === 'full') this.writeWatch.tell(trouble);
    }

    public exec(sql: string): void {
        this.write('', (c) => c.exec(sql));
    }

    public run(sql: string, params: any[] = []): void {
        try {
            this.write(sql, (c) => c.prepare(sql).run(...params));
        } catch (err: any) {
            // Do not log parameter values: they can contain message text,
            // tokens, or contact data. Counts still identify missing binds.
            const placeholderCount = (sql.match(/\?/g) || []).length;
            Logger.error(
                `[DatabaseService] Run error: ${err.message} | ` +
                `placeholders=${placeholderCount} params=${params.length} | SQL: ${sql}`,
            );
            throw err;
        }
    }

    /** Execute SQL without flushing to disk - same as run() now (WAL auto-writes) */
    private runNoSave(sql: string, params: any[] = []): void {
        this.write(sql, (c) => c.prepare(sql).run(...params));
    }

    /** Run an INSERT and return the new rowid. */
    public runInsert(sql: string, params: any[] = []): number {
        return Number(this.write(sql, (c) => c.prepare(sql).run(...params)).lastInsertRowid) || 0;
    }

    /** Run a statement and return how many rows it changed. */
    public runChanges(sql: string, params: any[] = []): number {
        return Number(this.write(sql, (c) => c.prepare(sql).run(...params)).changes) || 0;
    }

    /**
     * Run `fn` inside a SQLite transaction. Returns whatever `fn` returns.
     * Uses better-sqlite3 native transaction → automatic ROLLBACK on throw.
     */
    public transaction<T>(fn: () => T): T {
        return this.write('', (c) => c.transaction(fn)());
    }

    /**
     * Groups the synchronous writes of a bulk loop (history import) into one transaction: one commit, one WAL append and one search
     * index segment for the whole group instead of one per statement. Returns the function that commits; call it BEFORE the next
     * await: nothing else may write on the connection while the transaction is open. Already inside a transaction / no DB → no-op.
     * BEGIN IMMEDIATE takes the write lock at once, so a read-then-write inside the group cannot fail with SQLITE_BUSY_SNAPSHOT.
     */
    public beginWriteBatch(): () => void {
        const c = currentDb();
        if (!this.initialized || !c || c.inTransaction) return () => undefined;
        try {
            c.exec('BEGIN IMMEDIATE');
            this.writeWatch.worked(c);
        } catch (err: any) {
            this.writeWatch.failed(c, err);
            Logger.warn(`[DatabaseService] Write batch not started: ${err?.message || err}`);
            return () => undefined;
        }
        // better-sqlite3 reports it (false = an error already rolled the transaction back)
        const stillOpen = () => c.inTransaction !== false;
        let done = false;
        return () => {
            if (done) return;
            done = true;
            if (!stillOpen()) return;
            try {
                c.exec('COMMIT');
            } catch (err: any) {
                this.writeWatch.failed(c, err);
                Logger.warn(`[DatabaseService] Write batch commit failed: ${err?.message || err}`);
                try { if (stillOpen()) c.exec('ROLLBACK'); } catch { /* gone */ }
            }
        };
    }

    public query<T>(sql: string, params: any[] = []): T[] {
        try {
            return conn().prepare(sql).all(...params) as T[];
        } catch (err: any) {
            this.noteReadTrouble(dbTroubleOf(err), err);
            Logger.error(`[DatabaseService] Query error: ${err.message} | SQL: ${sql}`);
            return [];
        }
    }

    /** Like query(), but a failure reaches the caller: for reports, where a failed read must not look like "no data". */
    public queryStrict<T>(sql: string, params: any[] = []): T[] {
        if (!this.initialized || !currentDb()) throw new Error('Database is not ready');
        return conn().prepare(sql).all(...params) as T[];
    }

    /**
     * The DB that conn() points to, so the read worker opens that same file (read-only). Also a workspace that is not open (withDbPath): the Boss machine
     * serves its employees from it while the owner is in another workspace. null = no file.
     */
    private readDbPath(): string | null {
        if (!db) return null;
        const scope = currentDbScope();
        if (!scope) return mainDbPath;
        if (scope.kind === 'ui') return uiDb && getUiRemoteWorkspace() ? uiDbPath : mainDbPath;
        if (samePath(scope.dbPath, mainDbPath)) return mainDbPath;
        if (uiDb && samePath(scope.dbPath, uiDbPath)) return uiDbPath;
        return scope.dbPath && scope.dbPath !== ':memory:' ? scope.dbPath : null;
    }

    private async readInWorker(op: ReadStep['op'], sql: string, params: any[], lane: ReadLane): Promise<{ value: unknown } | null> {
        const dbPath = this.readDbPath();
        if (!dbPath) return null;
        try {
            return await dbReads.run({ op, dbPath, sql, params }, lane);
        } catch (err: any) {
            // A search that finds a damaged page finds out whether the index can be repaired first (searchMessagesPageAsync)
            const mayBeIndex = err?.trouble === 'damaged' && /\bmessages_fts\b/.test(sql);
            if (err instanceof DbReadFailedError && !mayBeIndex) this.noteReadTrouble(err.trouble, err);
            throw err;
        }
    }

    /**
     * Like query(), but the SELECT runs in the read worker (read/DbReadClient.ts): the main thread does not freeze when the disk is slow.
     * If it cannot run in the worker (not enabled, statement error in the worker) → query() as before.
     * Rejects with a DbReadError (the text is for the person) when the disk does not answer for minutes, the file is damaged, the result does not fit into
     * the memory. `lane`: 'heavy' for reads that can take long (ReadLane).
     */
    public async queryAsync<T>(sql: string, params: any[] = [], lane: ReadLane = 'open'): Promise<T[]> {
        const res = await this.readInWorker('all', sql, params, lane);
        return res ? res.value as T[] : this.query<T>(sql, params);
    }

    /** queryStrict() in the read worker: a failed read rejects, it never looks like "no data". */
    public async queryStrictAsync<T>(sql: string, params: any[] = [], lane: ReadLane = 'heavy'): Promise<T[]> {
        const res = await this.readInWorker('all', sql, params, lane);
        return res ? res.value as T[] : this.queryStrict<T>(sql, params);
    }

    /** Like queryOne() in the read worker (see queryAsync). */
    public async queryOneAsync<T>(sql: string, params: any[] = [], lane: ReadLane = 'open'): Promise<T | undefined> {
        const res = await this.readInWorker('get', sql, params, lane);
        return res ? res.value as T | undefined : this.queryOne<T>(sql, params);
    }

    /** Runs the read plan on the main thread (exactly as before). */
    private runReadPlan<T>(plan: ReadPlan<T>): T {
        let step = plan.next();
        while (!step.done) {
            const s = step.value as ReadStep;
            step = plan.next(s.op === 'get' ? this.queryOne(s.sql, s.params) : this.query(s.sql, s.params));
        }
        return step.value as T;
    }

    /** Runs the read plan with the SELECT statements in the read worker (queryAsync / queryOneAsync). `stillWanted`: searchMessagesPageAsync. */
    private async runReadPlanAsync<T>(plan: ReadPlan<T>, lane: ReadLane = 'open', stillWanted?: () => boolean): Promise<T> {
        let step = plan.next();
        while (!step.done) {
            if (stillWanted && !stillWanted()) throw new SearchDropped();
            const s = step.value as ReadStep;
            step = plan.next(s.op === 'get' ? await this.queryOneAsync(s.sql, s.params, lane) : await this.queryAsync(s.sql, s.params, lane));
        }
        return step.value as T;
    }

    queryOne<T>(sql: string, params: any[] = []): T | undefined {
        try {
            return conn().prepare(sql).get(...params) as T | undefined;
        } catch (err: any) {
            this.noteReadTrouble(dbTroubleOf(err), err);
            Logger.error(`[DatabaseService] QueryOne error: ${err.message} | SQL: ${sql}`);
            return undefined;
        }
    }

    /** Normalise a Vietnamese phone number before saving to the DB: +84/84 -> 0 */
    private normalizeVietnamPhone(phone?: string): string {
        if (!phone) return '';
        const cleaned = String(phone).trim().replace(/[\s().-]/g, '');
        if (!cleaned) return '';
        if (cleaned.startsWith('+84')) {
            const local = cleaned.slice(3).replace(/^0+/, '');
            return `0${local}`;
        }
        if (cleaned.startsWith('84')) {
            const local = cleaned.slice(2).replace(/^0+/, '');
            return `0${local}`;
        }
        return cleaned;
    }

    /**
     * Phone of an account. WhatsApp / Instagram numbers are international: digits with a leading +. The older channels keep
     * the Vietnamese normalisation they always had.
     */
    private normalizeAccountPhone(phone: string | undefined, channel?: string): string {
        if (channel !== 'whatsapp' && channel !== 'instagram') return this.normalizeVietnamPhone(phone);
        const digits = String(phone || '').replace(/\D/g, '');
        return digits ? `+${digits}` : '';
    }

    /** Phone of a contact. WhatsApp keeps the digits with the country code: the Vietnamese local form is a number nobody has there. */
    private normalizeContactPhone(phone: string | undefined, ownerZaloId: string): string {
        if (!phone) return '';
        if (this.getAccountChannel(ownerZaloId) !== CHANNEL.WHATSAPP) return this.normalizeVietnamPhone(phone);
        return normalizeCampaignPhone(phone, CHANNEL.WHATSAPP) || String(phone).trim();
    }

    /** Any known channel is kept; unknown / empty values are legacy Zalo rows. */
    private normalizeWorkflowChannel(channel?: string): import('../../configs/channels/channelConfig').Channel {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { normalizeChannel } = require('../../configs/channels/channelConfig');
        return normalizeChannel(channel);
    }

    private createTables(): void {
        this.exec(`
            CREATE TABLE IF NOT EXISTS accounts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                zalo_id TEXT UNIQUE NOT NULL,
                full_name TEXT NOT NULL DEFAULT '',
                avatar_url TEXT DEFAULT '',
                imei TEXT NOT NULL,
                user_agent TEXT NOT NULL,
                cookies TEXT NOT NULL,
                is_active INTEGER DEFAULT 1,
                is_business INTEGER DEFAULT 0,
                created_at TEXT NOT NULL,
                last_seen TEXT,
                listener_active INTEGER DEFAULT 1
            );
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                msg_id TEXT NOT NULL,
                cli_msg_id TEXT,
                owner_zalo_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                thread_type INTEGER NOT NULL DEFAULT 0,
                sender_id TEXT NOT NULL,
                content TEXT NOT NULL DEFAULT '',
                msg_type TEXT NOT NULL DEFAULT 'text',
                timestamp INTEGER NOT NULL,
                is_sent INTEGER DEFAULT 0,
                attachments TEXT DEFAULT '[]',
                local_paths TEXT DEFAULT '{}',
                status TEXT DEFAULT 'received',
                is_recalled INTEGER DEFAULT 0,
                recalled_content TEXT DEFAULT NULL,
                recalled_msg_type TEXT DEFAULT NULL,
                topic_id TEXT DEFAULT NULL,
                UNIQUE(msg_id, owner_zalo_id)
            );
            CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(owner_zalo_id, thread_id, timestamp);
            CREATE INDEX IF NOT EXISTS idx_messages_owner_timestamp ON messages(owner_zalo_id, timestamp);
            CREATE INDEX IF NOT EXISTS idx_messages_owner_type_timestamp ON messages(owner_zalo_id, thread_type, timestamp);
            CREATE INDEX IF NOT EXISTS idx_messages_thread_cursor ON messages(owner_zalo_id, thread_id, timestamp DESC, msg_id DESC);
            CREATE INDEX IF NOT EXISTS idx_messages_cli ON messages(owner_zalo_id, cli_msg_id) WHERE cli_msg_id IS NOT NULL;
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS contacts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                contact_id TEXT NOT NULL,
                display_name TEXT NOT NULL DEFAULT '',
                avatar_url TEXT DEFAULT '',
                phone TEXT DEFAULT '',
                is_friend INTEGER DEFAULT 0,
                contact_type TEXT DEFAULT 'user',
                unread_count INTEGER DEFAULT 0,
                last_message TEXT DEFAULT '',
                last_message_time INTEGER DEFAULT 0,
                UNIQUE(owner_zalo_id, contact_id)
            );
        `);

        // Telegram MTProto requires an access hash for most peer operations.
        // Keep this separate from contacts: group members and resolved peers
        // must not become conversation rows merely to retain their identity.
        this.exec(`
            CREATE TABLE IF NOT EXISTS telegram_peers (
                owner_zalo_id TEXT NOT NULL,
                peer_id TEXT NOT NULL,
                peer_type TEXT NOT NULL DEFAULT 'user',
                access_hash TEXT DEFAULT '',
                username TEXT DEFAULT '',
                display_name TEXT DEFAULT '',
                phone TEXT DEFAULT '',
                avatar_url TEXT DEFAULT '',
                updated_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (owner_zalo_id, peer_id)
            );
            CREATE INDEX IF NOT EXISTS idx_telegram_peers_type
                ON telegram_peers(owner_zalo_id, peer_type, updated_at);
        `);

        // Admins of the Telegram group + self-set title (rank): the label at the right of the sender's name line. A separate table, written only
        // by getGroupAdmins (replaces the whole group each time): page_group_member is overwritten by INSERT OR REPLACE in several places.
        this.exec(`
            CREATE TABLE IF NOT EXISTS telegram_group_admins (
                owner_zalo_id TEXT NOT NULL,
                group_id TEXT NOT NULL,
                member_id TEXT NOT NULL,
                role INTEGER NOT NULL DEFAULT 2,
                rank TEXT NOT NULL DEFAULT '',
                updated_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (owner_zalo_id, group_id, member_id)
            );
        `);

        // MTProto global update cursor. This is deliberately separate from
        // per-dialog message history: Difference also carries edits, deletes,
        // typing and other updates that have no message timestamp.
        this.exec(`
            CREATE TABLE IF NOT EXISTS telegram_update_state (
                owner_zalo_id TEXT PRIMARY KEY,
                pts INTEGER NOT NULL DEFAULT 0,
                qts INTEGER NOT NULL DEFAULT 0,
                date INTEGER NOT NULL DEFAULT 0,
                seq INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL DEFAULT 0
            );
        `);

        // Per-channel pts for channel/supergroup update sync.
        // Each channel/supergroup has its own pts independent of the global pts.
        // Required for updates.GetChannelDifference after reconnect.
        this.exec(`
            CREATE TABLE IF NOT EXISTS telegram_channel_pts (
                owner_zalo_id TEXT NOT NULL,
                channel_id TEXT NOT NULL,
                pts INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (owner_zalo_id, channel_id)
            );
        `);

        // Persistent channel recovery queue. Survives app restart so channels
        // that were mid-recovery continue draining after relaunch.
        this.exec(`
            CREATE TABLE IF NOT EXISTS telegram_channel_recovery_queue (
                owner_zalo_id TEXT NOT NULL,
                channel_id TEXT NOT NULL,
                access_hash TEXT DEFAULT '',
                pts INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'pending',
                last_msg_id INTEGER DEFAULT 0,
                history_start_msg_id INTEGER DEFAULT NULL,
                retry_at INTEGER DEFAULT 0,
                attempts INTEGER DEFAULT 0,
                last_error TEXT DEFAULT '',
                priority INTEGER DEFAULT 0,
                created_at INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (owner_zalo_id, channel_id)
            );
            CREATE INDEX IF NOT EXISTS idx_recovery_queue_status
                ON telegram_channel_recovery_queue(owner_zalo_id, status, priority DESC, retry_at);
        `);

        // Bot API durable cursor: one row per bot token (hashed).
        const recoveryColumns = this.query<any>('PRAGMA table_info(telegram_channel_recovery_queue)');
        if (!recoveryColumns.some(column => column.name === 'history_start_msg_id')) {
            this.exec('ALTER TABLE telegram_channel_recovery_queue ADD COLUMN history_start_msg_id INTEGER DEFAULT NULL');
        }

        // Prevents replay on restart and ensures exactly one consumer per token.
        this.exec(`
            CREATE TABLE IF NOT EXISTS telegram_bot_cursor (
                bot_token_hash TEXT PRIMARY KEY,
                offset_value INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
        `);

        // Local transcripts of voice messages / call recordings (AI transcription). Keyed by message id inside an
        // account; the renderer reads them through the AI IPC and updates live on event:messageTranscript.
        this.exec(`
            CREATE TABLE IF NOT EXISTS message_transcripts (
                owner_zalo_id TEXT NOT NULL,
                msg_id TEXT NOT NULL,
                thread_id TEXT,
                text TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'done',
                error TEXT,
                language TEXT,
                model TEXT,
                updated_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (owner_zalo_id, msg_id)
            );
            CREATE INDEX IF NOT EXISTS idx_message_transcripts_thread ON message_transcripts(owner_zalo_id, thread_id);
        `);


        this.exec(`
            CREATE TABLE IF NOT EXISTS friends (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                display_name TEXT DEFAULT '',
                avatar TEXT DEFAULT '',
                phone TEXT DEFAULT '',
                updated_at INTEGER DEFAULT 0,
                UNIQUE(owner_zalo_id, user_id)
            );
            CREATE INDEX IF NOT EXISTS idx_friends_owner ON friends(owner_zalo_id);
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS links (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                msg_id TEXT NOT NULL,
                url TEXT NOT NULL,
                title TEXT DEFAULT '',
                domain TEXT DEFAULT '',
                thumb_url TEXT DEFAULT '',
                timestamp INTEGER NOT NULL,
                UNIQUE(owner_zalo_id, msg_id)
            );
            CREATE INDEX IF NOT EXISTS idx_links_thread ON links(owner_zalo_id, thread_id, timestamp);
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS page_group_member (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                group_id TEXT NOT NULL,
                member_id TEXT NOT NULL,
                display_name TEXT DEFAULT '',
                avatar TEXT DEFAULT '',
                role INTEGER DEFAULT 0,
                updated_at INTEGER DEFAULT 0,
                left_at INTEGER DEFAULT NULL,
                membership_at INTEGER DEFAULT 0,
                UNIQUE(owner_zalo_id, group_id, member_id)
            );
            CREATE INDEX IF NOT EXISTS idx_group_member ON page_group_member(owner_zalo_id, group_id);
        `);

        // Sticker cache - device-wide (no owner_zalo_id)
        this.exec(`
            CREATE TABLE IF NOT EXISTS stickers (
                sticker_id INTEGER PRIMARY KEY,
                cat_id INTEGER DEFAULT 0,
                type INTEGER DEFAULT 0,
                text TEXT DEFAULT '',
                sticker_url TEXT DEFAULT '',
                sticker_sprite_url TEXT DEFAULT '',
                checksum TEXT DEFAULT '',
                data_json TEXT DEFAULT '{}',
                unsupported INTEGER DEFAULT 0,
                updated_at INTEGER DEFAULT 0
            );
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS sticker_packs (
                cat_id INTEGER PRIMARY KEY,
                name TEXT DEFAULT '',
                thumb_url TEXT DEFAULT '',
                sticker_count INTEGER DEFAULT 0,
                data_json TEXT DEFAULT '{}',
                updated_at INTEGER DEFAULT 0
            );
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS recent_stickers (
                sticker_id INTEGER PRIMARY KEY,
                used_at INTEGER NOT NULL
            );
        `);

        // Keyword → sticker IDs cache
        this.exec(`
            CREATE TABLE IF NOT EXISTS keyword_stickers (
                keyword TEXT PRIMARY KEY,
                sticker_ids TEXT DEFAULT '[]',
                updated_at INTEGER DEFAULT 0
            );
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS pinned_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                msg_id TEXT NOT NULL,
                msg_type TEXT NOT NULL DEFAULT 'text',
                content TEXT NOT NULL DEFAULT '',
                preview_text TEXT DEFAULT '',
                preview_image TEXT DEFAULT '',
                sender_id TEXT DEFAULT '',
                sender_name TEXT DEFAULT '',
                timestamp INTEGER NOT NULL DEFAULT 0,
                pinned_at INTEGER NOT NULL DEFAULT 0,
                UNIQUE(owner_zalo_id, thread_id, msg_id)
            );
            CREATE INDEX IF NOT EXISTS idx_pinned ON pinned_messages(owner_zalo_id, thread_id, pinned_at DESC);
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS friend_requests (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                display_name TEXT DEFAULT '',
                avatar TEXT DEFAULT '',
                phone TEXT DEFAULT '',
                direction TEXT NOT NULL DEFAULT 'received',
                msg TEXT DEFAULT '',
                created_at INTEGER DEFAULT 0,
                updated_at INTEGER DEFAULT 0,
                UNIQUE(owner_zalo_id, user_id, direction)
            );
            CREATE INDEX IF NOT EXISTS idx_friend_requests_owner ON friend_requests(owner_zalo_id, direction);
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS local_quick_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                keyword TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                media_json TEXT DEFAULT NULL,
                created_at INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL DEFAULT 0,
                UNIQUE(owner_zalo_id, keyword)
            );
            CREATE INDEX IF NOT EXISTS idx_lqm_owner ON local_quick_messages(owner_zalo_id);
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS local_pinned_conversations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                pinned_at INTEGER NOT NULL DEFAULT 0,
                UNIQUE(owner_zalo_id, thread_id)
            );
            CREATE INDEX IF NOT EXISTS idx_lpc_owner ON local_pinned_conversations(owner_zalo_id, pinned_at DESC);
        `);

        // "Tin đánh dấu" (starred messages, local to the app, every channel)
        this.exec(`
            CREATE TABLE IF NOT EXISTS starred_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                msg_id TEXT NOT NULL,
                starred_at INTEGER NOT NULL DEFAULT 0,
                snapshot TEXT DEFAULT NULL,
                UNIQUE(owner_zalo_id, thread_id, msg_id)
            );
            CREATE INDEX IF NOT EXISTS idx_starred_owner ON starred_messages(owner_zalo_id, starred_at DESC);
        `);

        // ─── CRM tables ──────────────────────────────────────────────────────
        this.exec(`
            CREATE TABLE IF NOT EXISTS crm_tags (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                name TEXT NOT NULL,
                color TEXT NOT NULL DEFAULT '#3B82F6',
                emoji TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL DEFAULT 0,
                UNIQUE(owner_zalo_id, name)
            );
            CREATE INDEX IF NOT EXISTS idx_crm_tags_owner ON crm_tags(owner_zalo_id);
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS crm_contact_tags (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                contact_id TEXT NOT NULL,
                tag_id INTEGER NOT NULL,
                UNIQUE(owner_zalo_id, contact_id, tag_id),
                FOREIGN KEY(tag_id) REFERENCES crm_tags(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_crm_ct_owner ON crm_contact_tags(owner_zalo_id, contact_id);
            CREATE INDEX IF NOT EXISTS idx_crm_ct_tag ON crm_contact_tags(tag_id);
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS crm_notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                contact_id TEXT NOT NULL,
                contact_type TEXT NOT NULL DEFAULT 'user',
                content TEXT NOT NULL DEFAULT '',
                topic_id TEXT DEFAULT NULL,
                attachments TEXT DEFAULT NULL,
                created_at INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_crm_notes ON crm_notes(owner_zalo_id, contact_id);
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS crm_campaigns (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                channel TEXT NOT NULL DEFAULT 'zalo',
                name TEXT NOT NULL,
                template_message TEXT NOT NULL DEFAULT '',
                friend_request_message TEXT NOT NULL DEFAULT '',
                campaign_type TEXT NOT NULL DEFAULT 'message',
                mixed_config TEXT NOT NULL DEFAULT '{}',
                status TEXT NOT NULL DEFAULT 'draft',
                delay_seconds INTEGER NOT NULL DEFAULT 60,
                created_at INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_crm_campaigns ON crm_campaigns(owner_zalo_id, status);
        `);
        // Migration: add new columns if they don't exist yet (existing DBs)
        try { this.exec(`ALTER TABLE crm_campaigns ADD COLUMN friend_request_message TEXT NOT NULL DEFAULT ''`); } catch {}
        try { this.exec(`ALTER TABLE crm_campaigns ADD COLUMN campaign_type TEXT NOT NULL DEFAULT 'message'`); } catch {}
        try { this.exec(`ALTER TABLE crm_campaigns ADD COLUMN mixed_config TEXT NOT NULL DEFAULT '{}'`); } catch {}
        try { this.exec(`ALTER TABLE crm_campaigns ADD COLUMN channel TEXT NOT NULL DEFAULT 'zalo'`); } catch {}
        // Auto-stop on consecutive errors (shared/crm/campaignAutoStop): the threshold is set per campaign (0 = never stop), the current error streak,
        // the reason + the auto-stop time (shown on the campaign screen until "Tiếp tục" (Continue) is clicked)
        try { this.exec(`ALTER TABLE crm_campaigns ADD COLUMN stop_after_failures INTEGER NOT NULL DEFAULT 0`); } catch {}
        try { this.exec(`ALTER TABLE crm_campaigns ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0`); } catch {}
        try { this.exec(`ALTER TABLE crm_campaigns ADD COLUMN auto_stop_reason TEXT NOT NULL DEFAULT ''`); } catch {}
        try { this.exec(`ALTER TABLE crm_campaigns ADD COLUMN auto_stopped_at INTEGER NOT NULL DEFAULT 0`); } catch {}
        // Auto-stop options: only count strangers (Zalo) / resume tomorrow (auto_resume_at = when it runs again automatically, 0 = nothing scheduled)
        try { this.exec(`ALTER TABLE crm_campaigns ADD COLUMN stop_strangers_only INTEGER NOT NULL DEFAULT 0`); } catch {}
        try { this.exec(`ALTER TABLE crm_campaigns ADD COLUMN stop_resume_next_day INTEGER NOT NULL DEFAULT 0`); } catch {}
        try { this.exec(`ALTER TABLE crm_campaigns ADD COLUMN auto_resume_at INTEGER NOT NULL DEFAULT 0`); } catch {}
        // "Gắn nhãn khi gửi thành công": JSON arrays of local / Zalo label ids applied to the recipient after a send
        // (services/crm/campaignLabels). Stored per campaign so every screen and a clone keep them.
        try { this.exec(`ALTER TABLE crm_campaigns ADD COLUMN success_local_labels TEXT NOT NULL DEFAULT '[]'`); } catch {}
        try { this.exec(`ALTER TABLE crm_campaigns ADD COLUMN success_zalo_labels TEXT NOT NULL DEFAULT '[]'`); } catch {}

        this.exec(`
            CREATE TABLE IF NOT EXISTS crm_campaign_contacts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                campaign_id INTEGER NOT NULL,
                owner_zalo_id TEXT NOT NULL,
                contact_id TEXT NOT NULL,
                display_name TEXT DEFAULT '',
                avatar TEXT DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pending',
                sent_at INTEGER DEFAULT 0,
                retry_count INTEGER DEFAULT 0,
                error TEXT DEFAULT '',
                UNIQUE(campaign_id, contact_id),
                FOREIGN KEY(campaign_id) REFERENCES crm_campaigns(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_crm_cc_campaign ON crm_campaign_contacts(campaign_id, status);
            CREATE INDEX IF NOT EXISTS idx_crm_cc_owner ON crm_campaign_contacts(owner_zalo_id, status);
        `);
        // The migration must run AFTER the table exists (a new DB would throw if ALTER runs before CREATE)
        try { this.exec(`ALTER TABLE crm_campaign_contacts ADD COLUMN phone TEXT NOT NULL DEFAULT ''`); } catch {}
        // The recipient's own message (API / MCP): replaces the text of the campaign content for that person (shared/crm/campaignRecipientMessage)
        try { this.exec(`ALTER TABLE crm_campaign_contacts ADD COLUMN custom_message TEXT NOT NULL DEFAULT ''`); } catch {}

        this.exec(`
            CREATE TABLE IF NOT EXISTS crm_send_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                channel TEXT NOT NULL DEFAULT 'zalo',
                contact_id TEXT NOT NULL,
                display_name TEXT DEFAULT '',
                phone TEXT DEFAULT '',
                contact_type TEXT DEFAULT 'user',
                campaign_id INTEGER DEFAULT NULL,
                message TEXT NOT NULL DEFAULT '',
                sent_at INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'sent',
                error TEXT DEFAULT '',
                data_request TEXT DEFAULT '',
                data_response TEXT DEFAULT '',
                send_type TEXT DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_crm_log_owner ON crm_send_log(owner_zalo_id, sent_at DESC);
            CREATE INDEX IF NOT EXISTS idx_crm_log_contact ON crm_send_log(owner_zalo_id, contact_id);
            CREATE INDEX IF NOT EXISTS idx_crm_log_campaign ON crm_send_log(owner_zalo_id, campaign_id, sent_at DESC);
        `);
        try { this.exec(`ALTER TABLE crm_send_log ADD COLUMN channel TEXT NOT NULL DEFAULT 'zalo'`); } catch {}

        // ─── Local Labels (custom per-app labels, independent from Zalo) ────────
        this.exec(`
            CREATE TABLE IF NOT EXISTS local_labels (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                color TEXT NOT NULL DEFAULT '#3B82F6',
                text_color TEXT NOT NULL DEFAULT '#FFFFFF',
                emoji TEXT NOT NULL DEFAULT '',
                page_ids TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_local_labels_name ON local_labels(name);
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS local_label_threads (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                label_id INTEGER NOT NULL,
                thread_id TEXT NOT NULL,
                created_at INTEGER NOT NULL DEFAULT 0,
                UNIQUE(owner_zalo_id, label_id, thread_id),
                FOREIGN KEY(label_id) REFERENCES local_labels(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_llt_owner ON local_label_threads(owner_zalo_id, label_id);
            CREATE INDEX IF NOT EXISTS idx_llt_thread ON local_label_threads(owner_zalo_id, thread_id);
        `);

        // ─── Workflow Engine Tables ────────────────────────────────────────────
        this.exec(`
            CREATE TABLE IF NOT EXISTS workflows (
                id           TEXT PRIMARY KEY,
                name         TEXT NOT NULL,
                description  TEXT DEFAULT '',
                enabled      INTEGER DEFAULT 1,
                channel      TEXT NOT NULL DEFAULT 'zalo',
                page_id      TEXT DEFAULT '',
                page_ids     TEXT DEFAULT '',
                nodes_json   TEXT NOT NULL DEFAULT '[]',
                edges_json   TEXT NOT NULL DEFAULT '[]',
                created_at   INTEGER NOT NULL,
                updated_at   INTEGER NOT NULL
            );
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS workflow_run_logs (
                id              TEXT PRIMARY KEY,
                workflow_id     TEXT NOT NULL,
                workflow_name   TEXT NOT NULL,
                triggered_by    TEXT NOT NULL,
                started_at      INTEGER NOT NULL,
                finished_at     INTEGER NOT NULL,
                status          TEXT NOT NULL,
                error_message   TEXT,
                node_results    TEXT NOT NULL DEFAULT '[]'
            );
            CREATE INDEX IF NOT EXISTS idx_wf_logs_workflow ON workflow_run_logs(workflow_id, started_at DESC);
            CREATE INDEX IF NOT EXISTS idx_wf_logs_status ON workflow_run_logs(status, started_at DESC);
        `);

        // Migration: add page_ids column to workflows if missing + backfill from page_id
        try {
            const wfCols = this.query<any>(`PRAGMA table_info(workflows)`);
            if (!wfCols.some((c: any) => c.name === 'page_ids')) {
                conn().exec(`ALTER TABLE workflows ADD COLUMN page_ids TEXT DEFAULT ''`);
                // Backfill: migrate existing page_id → page_ids
                conn().exec(`UPDATE workflows SET page_ids = page_id WHERE page_id != '' AND (page_ids IS NULL OR page_ids = '')`);
                this.save();
                Logger.log('[DatabaseService] Migration: added page_ids column to workflows');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] workflows page_ids migration: ${err.message}`);
        }

        // ─── Integration Hub Table ─────────────────────────────────────────────
        this.exec(`
            CREATE TABLE IF NOT EXISTS integrations (
                id                    TEXT PRIMARY KEY,
                type                  TEXT NOT NULL,
                name                  TEXT NOT NULL DEFAULT '',
                enabled               INTEGER NOT NULL DEFAULT 1,
                credentials_encrypted TEXT NOT NULL DEFAULT '{}',
                settings              TEXT NOT NULL DEFAULT '{}',
                connected_at          INTEGER,
                created_at            INTEGER NOT NULL,
                updated_at            INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_integrations_type ON integrations(type, enabled);
        `);

        // ─── Ship Nhanh local orders (per machine: conversation, receiver, history) ───
        this.exec(`
            CREATE TABLE IF NOT EXISTS shipping_orders (
                app_order_id TEXT PRIMARY KEY,
                provider TEXT NOT NULL DEFAULT 'nhanhship',
                order_code TEXT, account_id TEXT NOT NULL, page_id TEXT NOT NULL, channel TEXT,
                thread_id TEXT, thread_type INTEGER, customer_name TEXT,
                receiver_json TEXT NOT NULL DEFAULT '{}', product_details TEXT,
                status INTEGER, status_group TEXT NOT NULL DEFAULT 'creating', status_name TEXT,
                carrier_id INTEGER, service_id INTEGER, carrier_code TEXT,
                cod_amount INTEGER NOT NULL DEFAULT 0, fees_json TEXT NOT NULL DEFAULT '{}', ship_fee_by TEXT,
                sender_address_id INTEGER, weight INTEGER,
                send_failed INTEGER NOT NULL DEFAULT 0, last_reason TEXT,
                history_json TEXT NOT NULL DEFAULT '[]', notified_json TEXT NOT NULL DEFAULT '{}',
                created_by TEXT, source TEXT NOT NULL DEFAULT 'app',
                delivered_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_shipping_orders_code ON shipping_orders(order_code);
            CREATE INDEX IF NOT EXISTS idx_shipping_orders_thread ON shipping_orders(account_id, thread_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_shipping_orders_group ON shipping_orders(status_group, updated_at);
        `);

        // ─── AI Assistants ────────────────────���───────────────────────────────
        this.exec(`
            CREATE TABLE IF NOT EXISTS ai_assistants (
                id                    TEXT PRIMARY KEY,
                name                  TEXT NOT NULL,
                platform              TEXT NOT NULL DEFAULT 'openai',
                api_key_encrypted     TEXT NOT NULL DEFAULT '',
                model                 TEXT NOT NULL DEFAULT 'gpt-5.6-luna',
                system_prompt         TEXT NOT NULL DEFAULT '',
                pos_integration_id    TEXT DEFAULT NULL,
                pinned_products_json  TEXT NOT NULL DEFAULT '[]',
                max_tokens            INTEGER NOT NULL DEFAULT 1000,
                temperature           REAL NOT NULL DEFAULT 0.7,
                context_message_count INTEGER NOT NULL DEFAULT 30,
                enabled               INTEGER NOT NULL DEFAULT 1,
                is_default            INTEGER NOT NULL DEFAULT 0,
                created_at            INTEGER NOT NULL,
                updated_at            INTEGER NOT NULL
            );
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS ai_assistant_files (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                assistant_id    TEXT NOT NULL,
                file_name       TEXT NOT NULL,
                file_path       TEXT NOT NULL DEFAULT '',
                file_size       INTEGER NOT NULL DEFAULT 0,
                content_text    TEXT NOT NULL DEFAULT '',
                created_at      INTEGER NOT NULL,
                FOREIGN KEY(assistant_id) REFERENCES ai_assistants(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_ai_files_assistant ON ai_assistant_files(assistant_id);
        `);

        // ─── AI Conversations (chat history per thread + assistant) ───────────
        this.exec(`
            CREATE TABLE IF NOT EXISTS ai_conversations (
                id              TEXT PRIMARY KEY,
                zalo_id         TEXT NOT NULL,
                thread_id       TEXT NOT NULL,
                assistant_id    TEXT NOT NULL,
                title           TEXT DEFAULT '',
                last_message_at INTEGER NOT NULL,
                created_at      INTEGER NOT NULL,
                updated_at      INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_ai_conv_thread ON ai_conversations(zalo_id, thread_id);
            CREATE INDEX IF NOT EXISTS idx_ai_conv_assistant ON ai_conversations(assistant_id);
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS ai_conversation_messages (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                conversation_id TEXT NOT NULL,
                role            TEXT NOT NULL,
                content         TEXT NOT NULL,
                segments_json   TEXT DEFAULT NULL,
                created_at      INTEGER NOT NULL,
                FOREIGN KEY(conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_ai_msg_conv ON ai_conversation_messages(conversation_id);
        `);

        // ─── Facebook Integration Tables ──────────────────────────────────────────
        this.exec(`
            CREATE TABLE IF NOT EXISTS fb_accounts (
                id                  TEXT PRIMARY KEY,
                facebook_id         TEXT,
                name                TEXT DEFAULT '',
                avatar_url          TEXT DEFAULT '',
                cookie_encrypted    TEXT NOT NULL DEFAULT '',
                session_data        TEXT DEFAULT '',
                status              TEXT DEFAULT 'disconnected',
                last_cookie_check   INTEGER DEFAULT 0,
                created_at          INTEGER NOT NULL,
                updated_at          INTEGER NOT NULL
            );
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS fb_threads (
                id                      TEXT PRIMARY KEY,
                account_id              TEXT NOT NULL,
                name                    TEXT DEFAULT '',
                type                    TEXT DEFAULT 'group',
                emoji                   TEXT,
                participant_count       INTEGER DEFAULT 0,
                last_message_preview    TEXT,
                last_message_at         INTEGER,
                unread_count            INTEGER DEFAULT 0,
                is_muted                INTEGER DEFAULT 0,
                is_e2ee                 INTEGER DEFAULT 0,
                metadata                TEXT,
                synced_at               INTEGER,
                FOREIGN KEY (account_id) REFERENCES fb_accounts(id)
            );
            CREATE INDEX IF NOT EXISTS idx_fb_threads_account ON fb_threads(account_id, last_message_at DESC);
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS fb_messages (
                id              TEXT PRIMARY KEY,
                account_id      TEXT NOT NULL,
                thread_id       TEXT NOT NULL,
                sender_id       TEXT DEFAULT '',
                sender_name     TEXT DEFAULT '',
                body            TEXT,
                timestamp       INTEGER NOT NULL,
                type            TEXT DEFAULT 'text',
                attachments     TEXT DEFAULT '[]',
                reply_to_id     TEXT,
                is_self         INTEGER DEFAULT 0,
                is_unsent       INTEGER DEFAULT 0,
                reactions       TEXT DEFAULT '{}',
                created_at      INTEGER NOT NULL,
                FOREIGN KEY (account_id) REFERENCES fb_accounts(id)
            );
            CREATE INDEX IF NOT EXISTS idx_fb_messages_thread ON fb_messages(account_id, thread_id, timestamp DESC);
        `);

        this.exec(`
            CREATE TABLE IF NOT EXISTS fb_crm_contacts (
                id                  TEXT PRIMARY KEY,
                fb_account_id       TEXT NOT NULL,
                facebook_user_id    TEXT NOT NULL,
                facebook_thread_id  TEXT,
                display_name        TEXT DEFAULT '',
                avatar_url          TEXT DEFAULT '',
                tag_ids             TEXT DEFAULT '[]',
                notes               TEXT DEFAULT '[]',
                custom_fields       TEXT DEFAULT '{}',
                created_at          INTEGER NOT NULL,
                updated_at          INTEGER NOT NULL,
                UNIQUE(fb_account_id, facebook_user_id),
                FOREIGN KEY (fb_account_id) REFERENCES fb_accounts(id)
            );
            CREATE INDEX IF NOT EXISTS idx_fb_crm_account ON fb_crm_contacts(fb_account_id);
        `);

        // ─── Proxies ─────────────────────────────────────────────────────────────
        this.exec(`
            CREATE TABLE IF NOT EXISTS proxies (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                name        TEXT NOT NULL DEFAULT '',
                type        TEXT NOT NULL DEFAULT 'http',
                host        TEXT NOT NULL DEFAULT '',
                port        INTEGER NOT NULL DEFAULT 0,
                username    TEXT DEFAULT '',
                password    TEXT DEFAULT '',
                created_at  INTEGER NOT NULL DEFAULT 0,
                updated_at  INTEGER NOT NULL DEFAULT 0
            );
        `);

    }

    // ─── ERP Schema ────────────────────────────────────────────────────────────

    /**
     * Creates the schema for the ERP module. Idempotent - safe to call on every startup.
     * All tables use the prefix erp_.
     */
    public initErpSchema(): void {
        try {
            // ── Projects ──────────────────────────────────────────────────────
            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_projects (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT DEFAULT '',
                    color TEXT DEFAULT '#3b82f6',
                    owner_employee_id TEXT DEFAULT '',
                    department_id INTEGER,
                    status TEXT DEFAULT 'active',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_projects_status ON erp_projects(status);
            `);

            // ── Tasks ─────────────────────────────────────────────────────────
            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_tasks (
                    id TEXT PRIMARY KEY,
                    project_id TEXT,
                    parent_task_id TEXT,
                    title TEXT NOT NULL,
                    description TEXT DEFAULT '',
                    status TEXT DEFAULT 'todo',
                    priority TEXT DEFAULT 'normal',
                    reporter_id TEXT DEFAULT '',
                    start_date INTEGER,
                    due_date INTEGER,
                    completed_at INTEGER,
                    estimated_hours REAL,
                    actual_hours REAL DEFAULT 0,
                    recurring_rule TEXT,
                    linked_contact_id TEXT,
                    linked_zalo_msg_id TEXT,
                    sort_order INTEGER DEFAULT 0,
                    archived INTEGER DEFAULT 0,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_tasks_project ON erp_tasks(project_id);
                CREATE INDEX IF NOT EXISTS idx_erp_tasks_status ON erp_tasks(status);
                CREATE INDEX IF NOT EXISTS idx_erp_tasks_due ON erp_tasks(due_date);
                CREATE INDEX IF NOT EXISTS idx_erp_tasks_parent ON erp_tasks(parent_task_id);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_task_assignees (
                    task_id TEXT NOT NULL,
                    employee_id TEXT NOT NULL,
                    assigned_at INTEGER NOT NULL,
                    PRIMARY KEY (task_id, employee_id)
                );
                CREATE INDEX IF NOT EXISTS idx_erp_assignees_emp ON erp_task_assignees(employee_id);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_task_checklist (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    task_id TEXT NOT NULL,
                    content TEXT NOT NULL DEFAULT '',
                    done INTEGER DEFAULT 0,
                    sort_order INTEGER DEFAULT 0,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_checklist_task ON erp_task_checklist(task_id);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_task_comments (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    task_id TEXT NOT NULL,
                    author_id TEXT NOT NULL,
                    content TEXT NOT NULL DEFAULT '',
                    mentions TEXT DEFAULT '[]',
                    parent_comment_id INTEGER,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_comments_task ON erp_task_comments(task_id);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_task_attachments (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    task_id TEXT NOT NULL,
                    file_name TEXT NOT NULL DEFAULT '',
                    file_path TEXT NOT NULL DEFAULT '',
                    mime_type TEXT DEFAULT '',
                    size INTEGER DEFAULT 0,
                    uploaded_by TEXT DEFAULT '',
                    uploaded_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_attach_task ON erp_task_attachments(task_id);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_task_activity_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    task_id TEXT NOT NULL,
                    actor_id TEXT NOT NULL,
                    action TEXT NOT NULL,
                    payload TEXT DEFAULT '{}',
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_activity_task ON erp_task_activity_log(task_id);
            `);

            // ── Calendar ──────────────────────────────────────────────────────
            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_calendar_events (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    description TEXT DEFAULT '',
                    type TEXT DEFAULT 'meeting',
                    start_at INTEGER NOT NULL,
                    end_at INTEGER NOT NULL,
                    all_day INTEGER DEFAULT 0,
                    location TEXT DEFAULT '',
                    color TEXT DEFAULT '',
                    organizer_id TEXT DEFAULT '',
                    linked_task_id TEXT,
                    linked_contact_id TEXT,
                    recurring_rule TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_events_start ON erp_calendar_events(start_at);
                CREATE INDEX IF NOT EXISTS idx_erp_events_organizer ON erp_calendar_events(organizer_id);
            `);
            // Calendar events created from a message: account + source message → the reminder opens the right conversation and jumps to the message
            for (const column of ['linked_account_id', 'linked_msg_id']) {
                try { this.exec(`ALTER TABLE erp_calendar_events ADD COLUMN ${column} TEXT`); } catch { /* already exists */ }
            }

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_event_reminders (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    event_id TEXT NOT NULL,
                    minutes_before INTEGER NOT NULL,
                    channel TEXT DEFAULT 'toast',
                    triggered INTEGER DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_erp_reminders_event ON erp_event_reminders(event_id);
            `);

            // ── Notes ─────────────────────────────────────────────────────────
            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_note_folders (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    parent_id INTEGER,
                    owner_id TEXT NOT NULL,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_note_folders_owner ON erp_note_folders(owner_id);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_notes (
                    id TEXT PRIMARY KEY,
                    folder_id INTEGER,
                    title TEXT NOT NULL DEFAULT 'Untitled',
                    content TEXT DEFAULT '',
                    author_id TEXT NOT NULL,
                    pinned INTEGER DEFAULT 0,
                    share_scope TEXT DEFAULT 'private',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_notes_folder ON erp_notes(folder_id);
                CREATE INDEX IF NOT EXISTS idx_erp_notes_author ON erp_notes(author_id);
                CREATE INDEX IF NOT EXISTS idx_erp_notes_updated ON erp_notes(updated_at);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_note_tags (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT UNIQUE NOT NULL,
                    color TEXT DEFAULT '#6b7280'
                );
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_note_tag_map (
                    note_id TEXT NOT NULL,
                    tag_id INTEGER NOT NULL,
                    PRIMARY KEY (note_id, tag_id)
                );
                CREATE INDEX IF NOT EXISTS idx_erp_note_tag_map_tag ON erp_note_tag_map(tag_id);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_note_versions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    note_id TEXT NOT NULL,
                    content_snapshot TEXT NOT NULL DEFAULT '',
                    editor_id TEXT NOT NULL,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_note_versions_note ON erp_note_versions(note_id);
            `);

            // ── Collab extras (Phase 2) ───────────────────────────────────────
            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_task_watchers (
                    task_id TEXT NOT NULL,
                    employee_id TEXT NOT NULL,
                    added_at INTEGER NOT NULL,
                    PRIMARY KEY (task_id, employee_id)
                );
                CREATE INDEX IF NOT EXISTS idx_erp_watchers_emp ON erp_task_watchers(employee_id);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_task_dependencies (
                    task_id TEXT NOT NULL,
                    depends_on_task_id TEXT NOT NULL,
                    type TEXT DEFAULT 'FS',
                    created_at INTEGER NOT NULL,
                    PRIMARY KEY (task_id, depends_on_task_id)
                );
                CREATE INDEX IF NOT EXISTS idx_erp_deps_dep ON erp_task_dependencies(depends_on_task_id);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_event_attendees (
                    event_id TEXT NOT NULL,
                    employee_id TEXT NOT NULL,
                    status TEXT DEFAULT 'invited',
                    PRIMARY KEY (event_id, employee_id)
                );
                CREATE INDEX IF NOT EXISTS idx_erp_event_attendees_emp ON erp_event_attendees(employee_id);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_note_shares (
                    note_id TEXT NOT NULL,
                    employee_id TEXT NOT NULL,
                    permission TEXT DEFAULT 'read',
                    PRIMARY KEY (note_id, employee_id)
                );
                CREATE INDEX IF NOT EXISTS idx_erp_note_shares_emp ON erp_note_shares(employee_id);
            `);

            // ── HRM (Phase 2) ─────────────────────────────────────────────────
            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_departments (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    parent_id INTEGER,
                    manager_employee_id TEXT DEFAULT '',
                    description TEXT DEFAULT '',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_dept_parent ON erp_departments(parent_id);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_positions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    level INTEGER DEFAULT 0,
                    department_id INTEGER,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_positions_dept ON erp_positions(department_id);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_employee_profiles (
                    employee_id TEXT PRIMARY KEY,
                    department_id INTEGER,
                    position_id INTEGER,
                    manager_employee_id TEXT DEFAULT '',
                    dob INTEGER,
                    gender TEXT DEFAULT '',
                    phone TEXT DEFAULT '',
                    email TEXT DEFAULT '',
                    address TEXT DEFAULT '',
                    joined_at INTEGER,
                    erp_role TEXT DEFAULT 'member',
                    extra_json TEXT DEFAULT '{}',
                    updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_profiles_dept ON erp_employee_profiles(department_id);
                CREATE INDEX IF NOT EXISTS idx_erp_profiles_manager ON erp_employee_profiles(manager_employee_id);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_attendance (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    employee_id TEXT NOT NULL,
                    date TEXT NOT NULL,
                    check_in_at INTEGER,
                    check_out_at INTEGER,
                    note TEXT DEFAULT '',
                    source TEXT DEFAULT 'manual',
                    updated_at INTEGER NOT NULL,
                    UNIQUE(employee_id, date)
                );
                CREATE INDEX IF NOT EXISTS idx_erp_attendance_emp_date ON erp_attendance(employee_id, date);
            `);

            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_leave_requests (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    requester_id TEXT NOT NULL,
                    leave_type TEXT DEFAULT 'annual',
                    start_date TEXT NOT NULL,
                    end_date TEXT NOT NULL,
                    days REAL DEFAULT 1,
                    reason TEXT DEFAULT '',
                    status TEXT DEFAULT 'pending',
                    approver_id TEXT DEFAULT '',
                    decided_at INTEGER,
                    decision_note TEXT DEFAULT '',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_leave_status ON erp_leave_requests(status);
                CREATE INDEX IF NOT EXISTS idx_erp_leave_requester ON erp_leave_requests(requester_id);
                CREATE INDEX IF NOT EXISTS idx_erp_leave_approver ON erp_leave_requests(approver_id);
            `);

            // ── Notifications ─────────────────────────────────────────────────
            this.exec(`
                CREATE TABLE IF NOT EXISTS erp_notifications (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    recipient_id TEXT NOT NULL,
                    type TEXT NOT NULL,
                    title TEXT NOT NULL,
                    body TEXT DEFAULT '',
                    link TEXT DEFAULT '',
                    payload TEXT DEFAULT '{}',
                    read INTEGER DEFAULT 0,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_erp_notify_recipient ON erp_notifications(recipient_id, read);
                CREATE INDEX IF NOT EXISTS idx_erp_notify_created ON erp_notifications(created_at);
            `);

            Logger.log('[DatabaseService] ERP schema initialized');
        } catch (err: any) {
            Logger.error(`[DatabaseService] initErpSchema error: ${err.message}`);
        }

        // The last step of the schema: every table is there
        this.ensureLateIndexes();
    }

    /** Clean up old corrupted data left by earlier versions */
    private migrate(): void {
        try {
            // Add quote_data column if it doesn't exist
            const cols = this.query<any>(`PRAGMA table_info(messages)`);
            const hasQuoteData = cols.some((c) => c.name === 'quote_data');
            if (!hasQuoteData) {
                conn().exec(`ALTER TABLE messages ADD COLUMN quote_data TEXT DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added quote_data column');
            }

            const hasReactions = cols.some((c) => c.name === 'reactions');
            if (!hasReactions) {
                conn().exec(`ALTER TABLE messages ADD COLUMN reactions TEXT DEFAULT '{}'`);
                this.save();
                Logger.log('[DatabaseService] Migration: added reactions column');
            }

            const hasIsRecalled = cols.some((c: any) => c.name === 'is_recalled');
            if (!hasIsRecalled) {
                conn().exec(`ALTER TABLE messages ADD COLUMN is_recalled INTEGER DEFAULT 0`);
                this.save();
                Logger.log('[DatabaseService] Migration: added is_recalled column');
            }

            const hasRecalledContent = cols.some((c: any) => c.name === 'recalled_content');
            if (!hasRecalledContent) {
                conn().exec(`ALTER TABLE messages ADD COLUMN recalled_content TEXT DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added recalled_content column');
            }

            const hasRecalledMsgType = cols.some((c: any) => c.name === 'recalled_msg_type');
            if (!hasRecalledMsgType) {
                conn().exec(`ALTER TABLE messages ADD COLUMN recalled_msg_type TEXT DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added recalled_msg_type column');
            }

            const hasDeletedBy = cols.some((c: any) => c.name === 'deleted_by');
            if (!hasDeletedBy) {
                conn().exec(`ALTER TABLE messages ADD COLUMN deleted_by TEXT DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added deleted_by column');
            }

            const hasReplyToId = cols.some((c: any) => c.name === 'reply_to_id');
            if (!hasReplyToId) {
                conn().exec(`ALTER TABLE messages ADD COLUMN reply_to_id TEXT DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added reply_to_id column');
            }

            const hasEditHistory = cols.some((c: any) => c.name === 'edit_history');
            if (!hasEditHistory) {
                conn().exec(`ALTER TABLE messages ADD COLUMN edit_history TEXT DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added edit_history column');
            }

            const hasIsEdited = cols.some((c: any) => c.name === 'is_edited');
            if (!hasIsEdited) {
                conn().exec(`ALTER TABLE messages ADD COLUMN is_edited INTEGER DEFAULT 0`);
                this.save();
                Logger.log('[DatabaseService] Migration: added is_edited column');
            }

            // Zalo sets an auto-delete time for messages (ms, ZL-05): only for showing the countdown: Deplao does not delete messages by TTL
            const hasTtl = cols.some((c: any) => c.name === 'ttl');
            if (!hasTtl) {
                conn().exec(`ALTER TABLE messages ADD COLUMN ttl INTEGER DEFAULT 0`);
                this.save();
                Logger.log('[DatabaseService] Migration: added ttl column');
            }

            // Add listener_active column to accounts if missing
            const accCols = this.query<any>(`PRAGMA table_info(accounts)`);
            const hasListenerActive = accCols.some((c: any) => c.name === 'listener_active');
            if (!hasListenerActive) {
                conn().exec(`ALTER TABLE accounts ADD COLUMN listener_active INTEGER DEFAULT 1`);
                this.save();
                Logger.log('[DatabaseService] Migration: added listener_active column');
            }

            // This is a legacy clean-up. It used to scan the complete messages
            // table every launch just to confirm there was nothing to delete.
            // At millions of messages that blocks application startup, so run
            // it once and record the completed data migration in app_settings.
            const invalidRowsMigrationKey = 'migration_invalid_contact_thread_cleanup_v1';
            const invalidRowsMigrationDone = this.queryOne<{ value: string }>(
                'SELECT value FROM app_settings WHERE key = ?',
                [invalidRowsMigrationKey],
            )?.value === 'done';
            if (!invalidRowsMigrationDone) {
                // Releases prior to this version already ran the clean-up on
                // each launch. Re-running a table scan now is disproportionate
                // on large databases, so record it as retired. New writes are
                // validated before persistence and cannot recreate these rows.
                this.run(
                    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, 'done', datetime('now'))
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
                    [invalidRowsMigrationKey],
                );
                Logger.log('[DatabaseService] Legacy invalid-row scan retired');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Migration warning: ${err.message}`);
        }

        // ─── Migration: add `channel` column for multi-channel support ────────────
        try {
            const contactCols = this.query<any>(`PRAGMA table_info(contacts)`);
            const hasChannel = contactCols.some((c: any) => c.name === 'channel');
            if (!hasChannel) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN channel TEXT DEFAULT 'zalo'`);
                conn().exec(`ALTER TABLE messages ADD COLUMN channel TEXT DEFAULT 'zalo'`);
                conn().exec(`ALTER TABLE accounts ADD COLUMN channel TEXT DEFAULT 'zalo'`);
                this.save();
                Logger.log('[DatabaseService] ✅ Migration: added channel column to contacts, messages, accounts');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Migration channel column: ${err.message}`);
        }

        // Zalo occasionally sends a recall/undo command through the ordinary
        // message stream. Older versions persisted that control JSON as a chat
        // bubble. Convert only the unambiguous control shape to a recall and
        // remove the synthetic bubble; real JSON messages do not have all four
        // of globalMsgId, cliMsgId, deleteMsg and srcId.
        try {
            // Another historical one-off migration. The four unindexed LIKE
            // predicates force a full content scan on every launch otherwise.
            const undoCleanupMigrationKey = 'migration_zalo_undo_cleanup_v1';
            const undoCleanupMigrationDone = this.queryOne<{ value: string }>(
                'SELECT value FROM app_settings WHERE key = ?',
                [undoCleanupMigrationKey],
            )?.value === 'done';
            if (!undoCleanupMigrationDone) {
                // The old conversion was also run by earlier releases. Mark it
                // retired instead of scanning every message body at startup.
                this.run(
                    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, 'done', datetime('now'))
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
                    [undoCleanupMigrationKey],
                );
                Logger.log('[DatabaseService] Legacy Zalo undo scan retired');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Migration undo control cleanup: ${err.message}`);
        }

        // ─── Migration: copy fb_* data → unified tables (Phase B3) ─────────────
        try {
            const hasFbTable = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='fb_accounts'`);
            if (hasFbTable.length > 0) {
                const fbInAccounts = this.query<any>(`SELECT COUNT(*) as n FROM accounts WHERE channel = 'facebook'`);
                if ((fbInAccounts[0]?.n || 0) === 0) {
                    const fbAccCount = this.query<any>(`SELECT COUNT(*) as n FROM fb_accounts`);
                    if ((fbAccCount[0]?.n || 0) > 0) {
                        Logger.log('[DatabaseService] 🔄 Migration B3: copying fb_* data → unified tables...');
                        conn().exec(`
                            INSERT OR IGNORE INTO accounts (zalo_id, full_name, avatar_url, imei, user_agent, cookies, is_active, created_at, channel)
                            SELECT COALESCE(facebook_id, id), COALESCE(name, ''), COALESCE(avatar_url, ''), '', '', COALESCE(cookie_encrypted, ''), 1, datetime(created_at/1000, 'unixepoch'), 'facebook'
                            FROM fb_accounts
                        `);
                        conn().exec(`
                            INSERT OR IGNORE INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, is_friend, contact_type, unread_count, last_message, last_message_time, channel)
                            SELECT COALESCE(f.facebook_id, ft.account_id), ft.id, COALESCE(ft.name, ''), '', 0,
                                   CASE WHEN ft.type = 'user' THEN 'user' ELSE 'group' END,
                                   COALESCE(ft.unread_count, 0), COALESCE(ft.last_message_preview, ''), COALESCE(ft.last_message_at, 0), 'facebook'
                            FROM fb_threads ft
                            LEFT JOIN fb_accounts f ON f.id = ft.account_id
                        `);
                        conn().exec(`
                            INSERT OR IGNORE INTO messages (msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent, attachments, status, channel)
                            SELECT fm.id, COALESCE(f.facebook_id, fm.account_id), fm.thread_id, 0, COALESCE(fm.sender_id, ''),
                                   COALESCE(fm.body, ''), COALESCE(fm.type, 'text'), fm.timestamp, COALESCE(fm.is_self, 0),
                                   COALESCE(fm.attachments, '[]'), 'received', 'facebook'
                            FROM fb_messages fm
                            LEFT JOIN fb_accounts f ON f.id = fm.account_id
                        `);
                        this.save();
                        Logger.log('[DatabaseService] ✅ Migration B3: fb_* data copied to unified tables');
                    }
                }
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Migration fb→unified: ${err.message}`);
        }

        // ─── Migration: channel indexes ────────────────────────────────────────
        try {
            conn().exec(`CREATE INDEX IF NOT EXISTS idx_contacts_channel ON contacts(channel, owner_zalo_id)`);
            conn().exec(`CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel, owner_zalo_id, thread_id)`);
            // These indexes serve the two high-volume paths: cursor based chat
            // pagination and reports scoped to an account/date range.  Without
            // them SQLite scans/sorts a growing share of the whole messages table.
            conn().exec(`CREATE INDEX IF NOT EXISTS idx_messages_owner_timestamp ON messages(owner_zalo_id, timestamp)`);
            conn().exec(`CREATE INDEX IF NOT EXISTS idx_messages_owner_type_timestamp ON messages(owner_zalo_id, thread_type, timestamp)`);
            conn().exec(`CREATE INDEX IF NOT EXISTS idx_messages_thread_cursor ON messages(owner_zalo_id, thread_id, timestamp DESC, msg_id DESC)`);
            conn().exec(`CREATE INDEX IF NOT EXISTS idx_contacts_others ON contacts(owner_zalo_id, is_in_others)`);
            // Covers ORDER BY last_message_time DESC LIMIT N when switching accounts so SQLite skips temp B-tree sorts on large Pages
            conn().exec(`CREATE INDEX IF NOT EXISTS idx_contacts_owner_last_msg ON contacts(owner_zalo_id, last_message_time DESC)`);
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Migration channel indexes: ${err.message}`);
        }

        // ─── Migration: add channel to workflows + backfill legacy rows ───────
        try {
            const workflowCols = this.query<any>(`PRAGMA table_info(workflows)`);
            if (workflowCols.length > 0 && !workflowCols.some((c: any) => c.name === 'channel')) {
                conn().exec(`ALTER TABLE workflows ADD COLUMN channel TEXT NOT NULL DEFAULT 'zalo'`);
                Logger.log('[DatabaseService] Migration: added channel column to workflows');
            }
            // Rows of old versions only: saveWorkflow always writes a channel, and the scan reads every workflow
            this.oncePerDb('migration_workflow_channel_v1', () => {
                conn().exec(`UPDATE workflows SET channel = 'zalo' WHERE channel IS NULL OR TRIM(channel) = ''`);
            });
            this.save();
        } catch (err: any) {
            Logger.warn(`[DatabaseService] workflow channel migration warning: ${err.message}`);
        }

        // ─── Migration B4: FB accounts.zalo_id UUID → facebook_id ─────────────
        // Previously FB accounts stored internal UUID as zalo_id; now we use the real Facebook UID
        try {
            const fbWithUuid = this.query<any>(
                `SELECT a.zalo_id, f.facebook_id FROM accounts a
                 JOIN fb_accounts f ON a.zalo_id = f.id
                 WHERE a.channel = 'facebook' AND f.facebook_id IS NOT NULL AND f.facebook_id != ''`
            );
            for (const row of fbWithUuid) {
                if (row.zalo_id !== row.facebook_id) {
                    // Check if facebook_id already exists in accounts to avoid unique constraint violation
                    const existing = this.queryOne<any>(`SELECT 1 FROM accounts WHERE zalo_id = ?`, [row.facebook_id]);
                    if (!existing) {
                        conn().exec(`UPDATE accounts SET zalo_id = '${row.facebook_id}' WHERE zalo_id = '${row.zalo_id}' AND channel = 'facebook'`);
                        Logger.log(`[DatabaseService] ✅ Migration B4: FB account ${row.zalo_id} → ${row.facebook_id}`);
                    } else {
                        // Already migrated or duplicate - remove the old UUID row
                        conn().exec(`DELETE FROM accounts WHERE zalo_id = '${row.zalo_id}' AND channel = 'facebook'`);
                        Logger.log(`[DatabaseService] ✅ Migration B4: Removed duplicate FB account row ${row.zalo_id}`);
                    }
                }
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Migration B4 fb zalo_id→facebook_id: ${err.message}`);
        }

        // ─── Migration: add channel to CRM tables ──────────────────────────────
        // ─── Migration B5: fix contacts & messages owner_zalo_id UUID → facebook_id ──
        // Migration B3 incorrectly used account_id (UUID) as owner_zalo_id.
        // This rewrites them to the real facebook_id so UI queries match.
        try {
            const migrateFacebookOwner = (fromOwnerId: string, toOwnerId: string) => {
                // A target owner can already contain the same contact/message.
                // Preserve both rows when that happens: the target is already
                // usable and automatic deduplication could discard user data.
                const contactsFixed = conn().prepare(
                    `UPDATE OR IGNORE contacts
                     SET owner_zalo_id = ?
                     WHERE owner_zalo_id = ? AND channel = 'facebook'`,
                ).run(toOwnerId, fromOwnerId);
                const messagesFixed = conn().prepare(
                    `UPDATE OR IGNORE messages
                     SET owner_zalo_id = ?
                     WHERE owner_zalo_id = ? AND channel = 'facebook'`,
                ).run(toOwnerId, fromOwnerId);
                return {
                    contactsFixed: Number(contactsFixed.changes || 0),
                    messagesFixed: Number(messagesFixed.changes || 0),
                };
            };

            const fbAccs = this.query<any>(
                `SELECT id, facebook_id FROM fb_accounts WHERE facebook_id IS NOT NULL AND facebook_id != ''`
            );
            for (const acc of fbAccs) {
                if (acc.id === acc.facebook_id) continue; // already correct
                const migrated = migrateFacebookOwner(acc.id, acc.facebook_id);
                if (migrated.contactsFixed > 0 || migrated.messagesFixed > 0) {
                    Logger.log(`[DatabaseService] ✅ Migration B5: Rewrote owner_zalo_id ${acc.id} → ${acc.facebook_id} (contacts: ${migrated.contactsFixed}, messages: ${migrated.messagesFixed})`);
                }
            }
            // Also fix any stale UUIDs from previously deleted accounts
            // Find contacts/messages with UUID owner_zalo_id that match no current fb_accounts
            const staleContacts = this.query<any>(
                `SELECT DISTINCT c.owner_zalo_id FROM contacts c
                 WHERE c.channel = 'facebook'
                 AND c.owner_zalo_id NOT GLOB '[0-9]*'
                 AND NOT EXISTS (SELECT 1 FROM fb_accounts f WHERE f.id = c.owner_zalo_id)`
            );
            for (const sc of staleContacts) {
                // Try to find fb_account by matching thread data
                const sample = this.queryOne<any>(
                    `SELECT t.account_id FROM fb_threads t
                     JOIN contacts c ON c.contact_id = t.id
                     WHERE c.owner_zalo_id = ? LIMIT 1`, [sc.owner_zalo_id]
                );
                if (sample?.account_id) {
                    const fbAcc = this.queryOne<any>(`SELECT facebook_id FROM fb_accounts WHERE id = ?`, [sample.account_id]);
                    if (fbAcc?.facebook_id) {
                        migrateFacebookOwner(sc.owner_zalo_id, fbAcc.facebook_id);
                        Logger.log(`[DatabaseService] ✅ Migration B5: Fixed stale UUID ${sc.owner_zalo_id} → ${fbAcc.facebook_id}`);
                    }
                }
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Migration B5 fix owner_zalo_id: ${err.message}`);
        }

        try {
            const crmTagCols = this.query<any>(`PRAGMA table_info(crm_tags)`);
            if (crmTagCols.length > 0 && !crmTagCols.some((c: any) => c.name === 'channel')) {
                conn().exec(`ALTER TABLE crm_tags ADD COLUMN channel TEXT DEFAULT 'zalo'`);
                conn().exec(`ALTER TABLE crm_contact_tags ADD COLUMN channel TEXT DEFAULT 'zalo'`);
                conn().exec(`ALTER TABLE crm_notes ADD COLUMN channel TEXT DEFAULT 'zalo'`);
                this.save();
                Logger.log('[DatabaseService] ��� Migration: added channel to CRM tables');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Migration CRM channel: ${err.message}`);
        }

        // ─── Migration: add proxy_id to accounts ──────────────────────────────────
        try {
            const accCols2 = this.query<any>(`PRAGMA table_info(accounts)`);
            if (!accCols2.some((c: any) => c.name === 'proxy_id')) {
                conn().exec(`ALTER TABLE accounts ADD COLUMN proxy_id INTEGER DEFAULT NULL`);
                Logger.log('[DatabaseService] ✅ Migration: added proxy_id column to accounts');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Migration proxy_id: ${err.message}`);
        }

        // Migration: create friends table if missing
        try {
            const tables = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='friends'`);
            if (tables.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS friends (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        owner_zalo_id TEXT NOT NULL,
                        user_id TEXT NOT NULL,
                        display_name TEXT DEFAULT '',
                        avatar TEXT DEFAULT '',
                        phone TEXT DEFAULT '',
                        updated_at INTEGER DEFAULT 0,
                        UNIQUE(owner_zalo_id, user_id)
                    )
                `);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_friends_owner ON friends(owner_zalo_id)`);
                this.save();
                Logger.log('[DatabaseService] Migration: created friends table');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Friends table migration warning: ${err.message}`);
        }

        // Migration: create page_group_member table if missing
        try {
            const gmt = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='page_group_member'`);
            if (gmt.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS page_group_member (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        owner_zalo_id TEXT NOT NULL,
                        group_id TEXT NOT NULL,
                        member_id TEXT NOT NULL,
                        display_name TEXT DEFAULT '',
                        avatar TEXT DEFAULT '',
                        role INTEGER DEFAULT 0,
                        updated_at INTEGER DEFAULT 0,
                        left_at INTEGER DEFAULT NULL,
                        membership_at INTEGER DEFAULT 0,
                        UNIQUE(owner_zalo_id, group_id, member_id)
                    )
                `);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_group_member ON page_group_member(owner_zalo_id, group_id)`);
                this.save();
                Logger.log('[DatabaseService] Migration: created page_group_member table');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] page_group_member migration warning: ${err.message}`);
        }

        // Migration: add username column to page_group_member if missing
        try {
            const cols = this.query<any>(`PRAGMA table_info(page_group_member)`);
            if (cols.length > 0 && !cols.some((c: any) => c.name === 'username')) {
                conn().exec(`ALTER TABLE page_group_member ADD COLUMN username TEXT DEFAULT ''`);
                this.save();
                Logger.log('[DatabaseService] Migration: added username column to page_group_member');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] page_group_member username migration warning: ${err.message}`);
        }

        // Migration: add membership tracking columns to page_group_member if missing
        try {
            this.migrateGroupMemberMembershipColumns();
        } catch (err: any) {
            Logger.warn(`[DatabaseService] page_group_member membership migration warning: ${err.message}`);
        }

        // Migration: create friend_requests table if missing
        try {
            const frt = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='friend_requests'`);
            if (frt.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS friend_requests (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        owner_zalo_id TEXT NOT NULL,
                        user_id TEXT NOT NULL,
                        display_name TEXT DEFAULT '',
                        avatar TEXT DEFAULT '',
                        phone TEXT DEFAULT '',
                        direction TEXT NOT NULL DEFAULT 'received',
                        msg TEXT DEFAULT '',
                        created_at INTEGER DEFAULT 0,
                        updated_at INTEGER DEFAULT 0,
                        UNIQUE(owner_zalo_id, user_id, direction)
                    )
                `);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_friend_requests_owner ON friend_requests(owner_zalo_id, direction)`);
                this.save();
                Logger.log('[DatabaseService] Migration: created friend_requests table');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] friend_requests migration warning: ${err.message}`);
        }
        try {
            const st = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='stickers'`);
            if (st.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS stickers (
                        sticker_id INTEGER PRIMARY KEY,
                        cat_id INTEGER DEFAULT 0,
                        type INTEGER DEFAULT 0,
                        text TEXT DEFAULT '',
                        sticker_url TEXT DEFAULT '',
                        sticker_sprite_url TEXT DEFAULT '',
                        checksum TEXT DEFAULT '',
                        data_json TEXT DEFAULT '{}',
                        updated_at INTEGER DEFAULT 0
                    )
                `);
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS recent_stickers (
                        sticker_id INTEGER PRIMARY KEY,
                        used_at INTEGER NOT NULL
                    )
                `);
                this.save();
                Logger.log('[DatabaseService] Migration: created stickers/recent_stickers tables');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] stickers migration warning: ${err.message}`);
        }

        // Migration: add unsupported column to stickers + sticker_packs table
        try {
            const cols = this.query<any>(`PRAGMA table_info(stickers)`);
            if (cols.length > 0 && !cols.find((c: any) => c.name === 'unsupported')) {
                conn().exec(`ALTER TABLE stickers ADD COLUMN unsupported INTEGER DEFAULT 0`);
                this.save();
                Logger.log('[DatabaseService] Migration: added unsupported column to stickers');
            }
            const sp = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='sticker_packs'`);
            if (sp.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS sticker_packs (
                        cat_id INTEGER PRIMARY KEY,
                        name TEXT DEFAULT '',
                        thumb_url TEXT DEFAULT '',
                        sticker_count INTEGER DEFAULT 0,
                        data_json TEXT DEFAULT '{}',
                        updated_at INTEGER DEFAULT 0
                    )
                `);
                this.save();
                Logger.log('[DatabaseService] Migration: created sticker_packs table');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] sticker_packs migration warning: ${err.message}`);
        }

        // Migration: create keyword_stickers table if missing
        try {
            const ks = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='keyword_stickers'`);
            if (ks.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS keyword_stickers (
                        keyword TEXT PRIMARY KEY,
                        sticker_ids TEXT DEFAULT '[]',
                        updated_at INTEGER DEFAULT 0
                    )
                `);
                this.save();
                Logger.log('[DatabaseService] Migration: created keyword_stickers table');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] keyword_stickers migration warning: ${err.message}`);
        }

        // Migration: create pinned_messages table if missing
        try {
            const pm = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='pinned_messages'`);
            if (pm.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS pinned_messages (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        owner_zalo_id TEXT NOT NULL,
                        thread_id TEXT NOT NULL,
                        msg_id TEXT NOT NULL,
                        msg_type TEXT NOT NULL DEFAULT 'text',
                        content TEXT NOT NULL DEFAULT '',
                        preview_text TEXT DEFAULT '',
                        preview_image TEXT DEFAULT '',
                        sender_id TEXT DEFAULT '',
                        sender_name TEXT DEFAULT '',
                        timestamp INTEGER NOT NULL DEFAULT 0,
                        pinned_at INTEGER NOT NULL DEFAULT 0,
                        UNIQUE(owner_zalo_id, thread_id, msg_id)
                    )
                `);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_pinned ON pinned_messages(owner_zalo_id, thread_id, pinned_at)`);
                this.save();
                Logger.log('[DatabaseService] Migration: created pinned_messages table');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] pinned_messages migration warning: ${err.message}`);
        }

        // Migration: create local_quick_messages table if missing
        try {
            const lqm = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='local_quick_messages'`);
            if (lqm.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS local_quick_messages (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        owner_zalo_id TEXT NOT NULL,
                        keyword TEXT NOT NULL,
                        title TEXT NOT NULL DEFAULT '',
                        media_json TEXT DEFAULT NULL,
                        created_at INTEGER NOT NULL DEFAULT 0,
                        updated_at INTEGER NOT NULL DEFAULT 0,
                        UNIQUE(owner_zalo_id, keyword)
                    )
                `);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_lqm_owner ON local_quick_messages(owner_zalo_id)`);
                this.save();
                Logger.log('[DatabaseService] Migration: created local_quick_messages table');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] local_quick_messages migration warning: ${err.message}`);
        }
        // Migration: add phone column to accounts if missing
        try {
            const cols = this.query<any>(`PRAGMA table_info(accounts)`);
            if (!cols.some((c: any) => c.name === 'phone')) {
                conn().exec(`ALTER TABLE accounts ADD COLUMN phone TEXT DEFAULT ''`);
                this.save();
                Logger.log('[DatabaseService] Migration: added phone column to accounts');
            }
            if (!cols.some((c: any) => c.name === 'is_business')) {
                conn().exec(`ALTER TABLE accounts ADD COLUMN is_business INTEGER DEFAULT 0`);
                this.save();
                Logger.log('[DatabaseService] Migration: added is_business column to accounts');
            }
            if (!cols.some((c: any) => c.name === 'username')) {
                conn().exec(`ALTER TABLE accounts ADD COLUMN username TEXT DEFAULT ''`);
                this.save();
                Logger.log('[DatabaseService] Migration: added username column to accounts');
            }
            // Zalo "My Documents": the private conversation Zalo already provides (loginInfo.send2me_id), NOT a conversation with yourself
            if (!cols.some((c: any) => c.name === 'send2me_id')) {
                conn().exec(`ALTER TABLE accounts ADD COLUMN send2me_id TEXT DEFAULT ''`);
                this.save();
                Logger.log('[DatabaseService] Migration: added send2me_id column to accounts');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] accounts migration warning: ${err.message}`);
        }

        // Migration: add alias column to contacts if missing
        try {
            const contactCols = this.query<any>(`PRAGMA table_info(contacts)`);
            const names = contactCols.map((c: any) => c.name);
            let needSave = false;
            if (!names.includes('is_muted')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN is_muted INTEGER DEFAULT 0`);
                Logger.log('[DatabaseService] Migration: added is_muted to contacts');
                needSave = true;
            }
            if (!names.includes('mute_until')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN mute_until INTEGER DEFAULT 0`);
                Logger.log('[DatabaseService] Migration: added mute_until to contacts');
                needSave = true;
            }
            if (!names.includes('is_in_others')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN is_in_others INTEGER DEFAULT 0`);
                Logger.log('[DatabaseService] Migration: added is_in_others to contacts');
                needSave = true;
            }
            // Facebook: the conversation is a Messenger message request (folder "pending"); it lives in "Khác" until accepted
            if (!names.includes('fb_request')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN fb_request INTEGER DEFAULT 0`);
                Logger.log('[DatabaseService] Migration: added fb_request to contacts');
                needSave = true;
            }
            // Facebook: why Messenger does not let the account reply ("blocked" = the account blocked the person; '' = can reply)
            if (!names.includes('fb_cannot_reply')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN fb_cannot_reply TEXT DEFAULT ''`);
                Logger.log('[DatabaseService] Migration: added fb_cannot_reply to contacts');
                needSave = true;
            }
            // Facebook: disappearing-message timer of an encrypted chat (ms; Messenger deletes, Deplao keeps the messages)
            if (!names.includes('fb_disappearing_ttl')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN fb_disappearing_ttl INTEGER DEFAULT 0`);
                Logger.log('[DatabaseService] Migration: added fb_disappearing_ttl to contacts');
                needSave = true;
            }
            // Zalo: auto-delete time for messages (ms, ZL-05 - Deplao only displays it, does not delete messages) and conversations hidden by PIN (ZL-03)
            if (!names.includes('zalo_auto_delete_ttl')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN zalo_auto_delete_ttl INTEGER DEFAULT 0`);
                Logger.log('[DatabaseService] Migration: added zalo_auto_delete_ttl to contacts');
                needSave = true;
            }
            if (!names.includes('zalo_hidden')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN zalo_hidden INTEGER DEFAULT 0`);
                Logger.log('[DatabaseService] Migration: added zalo_hidden to contacts');
                needSave = true;
            }
            if (!names.includes('has_mention')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN has_mention INTEGER DEFAULT 0`);
                Logger.log('[DatabaseService] Migration: added has_mention to contacts');
                needSave = true;
            }
            // Telegram basic group upgraded to a supergroup: the old group row points to the supergroup, the supergroup row to the old group
            if (!names.includes('telegram_migrated_to')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN telegram_migrated_to TEXT DEFAULT ''`);
                Logger.log('[DatabaseService] Migration: added telegram_migrated_to to contacts');
                needSave = true;
            }
            if (!names.includes('telegram_migrated_from')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN telegram_migrated_from TEXT DEFAULT ''`);
                Logger.log('[DatabaseService] Migration: added telegram_migrated_from to contacts');
                needSave = true;
            }
            // Time the other person received / read the messages I sent (services/receipts/peerReceipts.ts): ms; Telegram uses the message id.
            // reply_marked_at: marked as replied by hand / in bulk (shared/chat/replyState): the timestamp of the newest message at marking time, ms
            // read_inbox_max_id: Telegram's "read up to message no. …" of the conversation, kept with the unread count: the window opened at
            // the first unread message never starts above it (getUnreadWindow, shared/telegram/telegramHistoryGaps)
            for (const column of ['peer_delivered_ts', 'peer_read_ts', 'peer_read_max_id', 'reply_marked_at', 'read_inbox_max_id']) {
                if (!names.includes(column)) {
                    conn().exec(`ALTER TABLE contacts ADD COLUMN ${column} INTEGER DEFAULT 0`);
                    Logger.log(`[DatabaseService] Migration: added ${column} to contacts`);
                    needSave = true;
                }
            }
            if (!names.includes('alias')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN alias TEXT DEFAULT ''`);
                Logger.log('[DatabaseService] Migration: added alias to contacts');
                needSave = true;
            }
            if (!names.includes('gender')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN gender INTEGER DEFAULT NULL`);
                Logger.log('[DatabaseService] Migration: added gender to contacts');
                needSave = true;
            }
            if (!names.includes('birthday')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN birthday TEXT DEFAULT NULL`);
                Logger.log('[DatabaseService] Migration: added birthday to contacts');
                needSave = true;
            }
            // Last time the name / avatar was refreshed in bulk from the API (unix ms). 0/NULL = never.
            if (!names.includes('info_refreshed_at')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN info_refreshed_at INTEGER DEFAULT 0`);
                Logger.log('[DatabaseService] Migration: added info_refreshed_at to contacts');
                needSave = true;
            }
            const telegramColumns: Array<[string, string]> = [
                ['telegram_folder_id', 'INTEGER DEFAULT 0'],
                ['telegram_archived', 'INTEGER DEFAULT 0'],
                ['telegram_can_send', 'INTEGER DEFAULT NULL'],
                ['telegram_send_reason', "TEXT DEFAULT ''"],
                ['telegram_peer_type', "TEXT DEFAULT ''"],
                ['telegram_members_count', 'INTEGER DEFAULT 0'],
                ['telegram_online_count', 'INTEGER DEFAULT 0'],
                ['telegram_state_updated_at', 'INTEGER DEFAULT 0'],
                ['telegram_membership_state', "TEXT DEFAULT 'member'"],
                ['telegram_join_action', "TEXT DEFAULT 'none'"],
                ['is_cov_bot', 'INTEGER DEFAULT NULL'],
                ['menu_button', "TEXT DEFAULT NULL"],
                ['has_main_app', 'INTEGER DEFAULT 0'],
                // Not only Telegram: the ads a conversation came from (shared/chat/adChat)
                ['ad_ids', "TEXT DEFAULT ''"],
            ];
            for (const [column, definition] of telegramColumns) {
                if (!names.includes(column)) {
                    conn().exec(`ALTER TABLE contacts ADD COLUMN ${column} ${definition}`);
                    Logger.log(`[DatabaseService] Migration: added ${column} to contacts`);
                    needSave = true;
                }
            }
            if (needSave) this.save();
            // Partial index for getContactsWithFlags: avoids scanning tens of thousands of unflagged contacts on account switch
            conn().exec(
                `CREATE INDEX IF NOT EXISTS idx_contacts_flags ON contacts(owner_zalo_id) WHERE is_muted=1 OR mute_until>0 OR is_in_others=1 OR telegram_archived=1 OR zalo_hidden=1`
            );
            this.ensureMarkedUnreadSchema();
            this.forgetTelegramBotChecks(conn());
        } catch (err: any) {
            Logger.warn(`[DatabaseService] contacts flags migration warning: ${err.message}`);
        }

        // Migration: add display_name and phone to crm_send_log if missing
        try {
            const logCols = this.query<any>(`PRAGMA table_info(crm_send_log)`);
            const logColNames = logCols.map((c: any) => c.name);
            let needSave = false;
            if (!logColNames.includes('display_name')) {
                conn().exec(`ALTER TABLE crm_send_log ADD COLUMN display_name TEXT DEFAULT ''`);
                Logger.log('[DatabaseService] Migration: added display_name to crm_send_log');
                needSave = true;
            }
            if (!logColNames.includes('phone')) {
                conn().exec(`ALTER TABLE crm_send_log ADD COLUMN phone TEXT DEFAULT ''`);
                Logger.log('[DatabaseService] Migration: added phone to crm_send_log');
                needSave = true;
            }
            if (!logColNames.includes('contact_type')) {
                conn().exec(`ALTER TABLE crm_send_log ADD COLUMN contact_type TEXT DEFAULT 'user'`);
                Logger.log('[DatabaseService] Migration: added contact_type to crm_send_log');
                needSave = true;
            }
            if (!logColNames.includes('data_request')) {
                conn().exec(`ALTER TABLE crm_send_log ADD COLUMN data_request TEXT DEFAULT ''`);
                Logger.log('[DatabaseService] Migration: added data_request to crm_send_log');
                needSave = true;
            }
            if (!logColNames.includes('data_response')) {
                conn().exec(`ALTER TABLE crm_send_log ADD COLUMN data_response TEXT DEFAULT ''`);
                Logger.log('[DatabaseService] Migration: added data_response to crm_send_log');
                needSave = true;
            }
            if (!logColNames.includes('send_type')) {
                conn().exec(`ALTER TABLE crm_send_log ADD COLUMN send_type TEXT DEFAULT ''`);
                Logger.log('[DatabaseService] Migration: added send_type to crm_send_log');
                needSave = true;
            }
            if (needSave) this.save();
        } catch (err: any) {
            Logger.warn(`[DatabaseService] crm_send_log migration warning: ${err.message}`);
        }

        // Migration: add text_color to local_labels if missing
        try {
            const llCols = this.query<any>(`PRAGMA table_info(local_labels)`);
            if (llCols.length > 0 && !llCols.some((c: any) => c.name === 'text_color')) {
                conn().exec(`ALTER TABLE local_labels ADD COLUMN text_color TEXT NOT NULL DEFAULT '#FFFFFF'`);
                this.save();
                Logger.log('[DatabaseService] Migration: added text_color to local_labels');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] local_labels text_color migration: ${err.message}`);
        }

        // Migration: add is_active + sort_order to local_quick_messages
        try {
            const lqmCols = this.query<any>(`PRAGMA table_info(local_quick_messages)`);
            if (lqmCols.length > 0) {
                const lqmNames = lqmCols.map((c: any) => c.name);
                if (!lqmNames.includes('is_active')) {
                    conn().exec(`ALTER TABLE local_quick_messages ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`);
                    Logger.log('[DatabaseService] Migration: added is_active to local_quick_messages');
                }
                if (!lqmNames.includes('sort_order')) {
                    conn().exec(`ALTER TABLE local_quick_messages ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`);
                    Logger.log('[DatabaseService] Migration: added sort_order to local_quick_messages');
                }
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] local_quick_messages is_active/sort_order migration: ${err.message}`);
        }

        // Migration: add is_active + sort_order + shortcut to local_labels
        try {
            const llCols2 = this.query<any>(`PRAGMA table_info(local_labels)`);
            if (llCols2.length > 0) {
                const llNames2 = llCols2.map((c: any) => c.name);
                if (!llNames2.includes('is_active')) {
                    conn().exec(`ALTER TABLE local_labels ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`);
                    Logger.log('[DatabaseService] Migration: added is_active to local_labels');
                }
                if (!llNames2.includes('sort_order')) {
                    conn().exec(`ALTER TABLE local_labels ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`);
                    Logger.log('[DatabaseService] Migration: added sort_order to local_labels');
                }
                if (!llNames2.includes('shortcut')) {
                    conn().exec(`ALTER TABLE local_labels ADD COLUMN shortcut TEXT NOT NULL DEFAULT ''`);
                    Logger.log('[DatabaseService] Migration: added shortcut to local_labels');
                }
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] local_labels is_active/sort_order/shortcut migration: ${err.message}`);
        }

        // Migration: add context_message_count to ai_assistants if missing
        try {
            const aiCols = this.query<any>(`PRAGMA table_info(ai_assistants)`);
            if (aiCols.length > 0 && !aiCols.some((c: any) => c.name === 'context_message_count')) {
                conn().exec(`ALTER TABLE ai_assistants ADD COLUMN context_message_count INTEGER NOT NULL DEFAULT 30`);
                this.save();
                Logger.log('[DatabaseService] Migration: added context_message_count to ai_assistants');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] ai_assistants context_message_count migration: ${err.message}`);
        }

        // Migration: add pinned_products_json to ai_assistants if missing
        try {
            const aiCols2 = this.query<any>(`PRAGMA table_info(ai_assistants)`);
            if (aiCols2.length > 0 && !aiCols2.some((c: any) => c.name === 'pinned_products_json')) {
                conn().exec(`ALTER TABLE ai_assistants ADD COLUMN pinned_products_json TEXT NOT NULL DEFAULT '[]'`);
                this.save();
                Logger.log('[DatabaseService] Migration: added pinned_products_json to ai_assistants');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] pinned_products_json migration: ${err.message}`);
        }

        // Migration: create ai_account_assistants table for per-account assistant assignment
        try {
            const aat = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='ai_account_assistants'`);
            if (aat.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS ai_account_assistants (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        zalo_id TEXT NOT NULL,
                        role TEXT NOT NULL CHECK(role IN ('suggestion', 'panel')),
                        assistant_id TEXT NOT NULL,
                        UNIQUE(zalo_id, role),
                        FOREIGN KEY(assistant_id) REFERENCES ai_assistants(id) ON DELETE CASCADE
                    )
                `);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_ai_account_role ON ai_account_assistants(zalo_id, role)`);
                this.save();
                Logger.log('[DatabaseService] Migration: created ai_account_assistants table');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] ai_account_assistants migration: ${err.message}`);
        }

        // Migration: create ai_usage_logs table for tracking AI usage
        try {
            const aul = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='ai_usage_logs'`);
            if (aul.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS ai_usage_logs (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        assistant_id TEXT NOT NULL,
                        assistant_name TEXT DEFAULT '',
                        platform TEXT DEFAULT '',
                        model TEXT DEFAULT '',
                        prompt_text TEXT DEFAULT '',
                        response_text TEXT DEFAULT '',
                        prompt_tokens INTEGER DEFAULT 0,
                        completion_tokens INTEGER DEFAULT 0,
                        total_tokens INTEGER DEFAULT 0,
                        created_at INTEGER NOT NULL DEFAULT 0
                    )
                `);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_ai_usage_date ON ai_usage_logs(created_at)`);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_ai_usage_assistant ON ai_usage_logs(assistant_id, created_at)`);
                this.save();
                Logger.log('[DatabaseService] Migration: created ai_usage_logs table');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] ai_usage_logs migration: ${err.message}`);
        }

        // Migration: create message_drafts table if missing
        try {
            const md = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='message_drafts'`);
            if (md.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS message_drafts (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        owner_zalo_id TEXT NOT NULL,
                        thread_id TEXT NOT NULL,
                        content TEXT NOT NULL DEFAULT '',
                        updated_at INTEGER NOT NULL DEFAULT 0,
                        UNIQUE(owner_zalo_id, thread_id)
                    )
                `);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_drafts_owner ON message_drafts(owner_zalo_id)`);
                this.save();
                Logger.log('[DatabaseService] Migration: created message_drafts table');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] message_drafts migration: ${err.message}`);
        }

        // Migration: create bank_cards table if missing
        try {
            const bc = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='bank_cards'`);
            if (bc.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS bank_cards (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        owner_zalo_id TEXT NOT NULL,
                        bank_name TEXT NOT NULL DEFAULT '',
                        bin_bank INTEGER NOT NULL DEFAULT 0,
                        account_number TEXT NOT NULL DEFAULT '',
                        account_name TEXT NOT NULL DEFAULT '',
                        is_default INTEGER NOT NULL DEFAULT 0,
                        created_at INTEGER NOT NULL DEFAULT 0,
                        updated_at INTEGER NOT NULL DEFAULT 0
                    )
                `);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_bank_cards_owner ON bank_cards(owner_zalo_id)`);
                this.save();
                Logger.log('[DatabaseService] Migration: created bank_cards table');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] bank_cards migration: ${err.message}`);
        }

        // Migration: create local_pinned_conversations table if missing
        try {
            const lpc = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='local_pinned_conversations'`);
            if (lpc.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS local_pinned_conversations (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        owner_zalo_id TEXT NOT NULL,
                        thread_id TEXT NOT NULL,
                        pinned_at INTEGER NOT NULL DEFAULT 0,
                        UNIQUE(owner_zalo_id, thread_id)
                    )
                `);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_lpc_owner ON local_pinned_conversations(owner_zalo_id, pinned_at DESC)`);
                this.save();
                Logger.log('[DatabaseService] Migration: created local_pinned_conversations table');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] local_pinned_conversations migration: ${err.message}`);
        }

        // Migration: create starred_messages table if missing ("Tin đánh dấu" = starred messages)
        try {
            const starred = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='starred_messages'`);
            if (starred.length === 0) {
                conn().exec(`
            CREATE TABLE IF NOT EXISTS starred_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_zalo_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                msg_id TEXT NOT NULL,
                starred_at INTEGER NOT NULL DEFAULT 0,
                snapshot TEXT DEFAULT NULL,
                UNIQUE(owner_zalo_id, thread_id, msg_id)
            );
            CREATE INDEX IF NOT EXISTS idx_starred_owner ON starred_messages(owner_zalo_id, starred_at DESC);
                `);
                this.save();
                Logger.log('[DatabaseService] Migration: created starred_messages table');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] starred_messages migration: ${err.message}`);
        }

        // Migration: add topic_id and contact_type to crm_notes if missing
        try {
            const noteCols = this.query<any>(`PRAGMA table_info(crm_notes)`);
            if (noteCols.length > 0) {
                const noteColNames = noteCols.map((c: any) => c.name);
                let needSave = false;
                if (!noteColNames.includes('topic_id')) {
                    conn().exec(`ALTER TABLE crm_notes ADD COLUMN topic_id TEXT DEFAULT NULL`);
                    Logger.log('[DatabaseService] Migration: added topic_id to crm_notes');
                    needSave = true;
                }
                if (!noteColNames.includes('contact_type')) {
                    conn().exec(`ALTER TABLE crm_notes ADD COLUMN contact_type TEXT NOT NULL DEFAULT 'user'`);
                    Logger.log('[DatabaseService] Migration: added contact_type to crm_notes');
                    needSave = true;
                }
                // Images and quoted messages of a note (JSON, shared/crm/noteAttachments)
                if (!noteColNames.includes('attachments')) {
                    conn().exec(`ALTER TABLE crm_notes ADD COLUMN attachments TEXT DEFAULT NULL`);
                    Logger.log('[DatabaseService] Migration: added attachments to crm_notes');
                    needSave = true;
                }
                if (needSave) this.save();
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] crm_notes migration: ${err.message}`);
        }

        // Migration: create employee management tables
        try {
            const empT = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='employees'`);
            if (empT.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS employees (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        employee_id TEXT NOT NULL UNIQUE,
                        username TEXT NOT NULL UNIQUE,
                        password_hash TEXT NOT NULL,
                        display_name TEXT NOT NULL,
                        avatar_url TEXT DEFAULT '',
                        role TEXT NOT NULL DEFAULT 'employee',
                        is_active INTEGER NOT NULL DEFAULT 1,
                        created_at INTEGER NOT NULL,
                        updated_at INTEGER NOT NULL,
                        last_login INTEGER DEFAULT NULL
                    )
                `);
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS employee_permissions (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        employee_id TEXT NOT NULL,
                        module TEXT NOT NULL,
                        can_access INTEGER NOT NULL DEFAULT 0,
                        UNIQUE(employee_id, module),
                        FOREIGN KEY (employee_id) REFERENCES employees(employee_id) ON DELETE CASCADE
                    )
                `);
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS employee_account_access (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        employee_id TEXT NOT NULL,
                        zalo_id TEXT NOT NULL,
                        UNIQUE(employee_id, zalo_id),
                        FOREIGN KEY (employee_id) REFERENCES employees(employee_id) ON DELETE CASCADE
                    )
                `);
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS employee_message_log (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        employee_id TEXT NOT NULL,
                        zalo_id TEXT NOT NULL,
                        thread_id TEXT NOT NULL,
                        thread_type INTEGER NOT NULL DEFAULT 0,
                        msg_id TEXT,
                        action TEXT NOT NULL,
                        metadata TEXT DEFAULT '{}',
                        timestamp INTEGER NOT NULL
                    )
                `);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_emp_msg_log_employee ON employee_message_log(employee_id)`);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_emp_msg_log_zalo ON employee_message_log(zalo_id)`);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_emp_msg_log_ts ON employee_message_log(timestamp)`);
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS employee_sessions (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        employee_id TEXT NOT NULL,
                        machine_name TEXT DEFAULT '',
                        ip_address TEXT DEFAULT '',
                        connected_at INTEGER NOT NULL,
                        disconnected_at INTEGER DEFAULT NULL,
                        FOREIGN KEY (employee_id) REFERENCES employees(employee_id) ON DELETE CASCADE
                    )
                `);
                this.save();
                Logger.log('[DatabaseService] Migration: created employee management tables (employees, employee_permissions, employee_account_access, employee_message_log, employee_sessions)');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] employee tables migration: ${err.message}`);
        }

        // Migration: create employee_groups table + add group_id to employees
        try {
            const grpT = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='employee_groups'`);
            if (grpT.length === 0) {
                conn().exec(`
                    CREATE TABLE IF NOT EXISTS employee_groups (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        group_id TEXT NOT NULL UNIQUE,
                        name TEXT NOT NULL,
                        color TEXT DEFAULT '',
                        sort_order INTEGER DEFAULT 0,
                        created_at INTEGER NOT NULL
                    )
                `);
                this.save();
                Logger.log('[DatabaseService] Migration: created employee_groups table');
            }
            // Add group_id column to employees if missing
            const empCols = this.query<any>(`PRAGMA table_info(employees)`);
            if (empCols.length > 0 && !empCols.some((c: any) => c.name === 'group_id')) {
                conn().exec(`ALTER TABLE employees ADD COLUMN group_id TEXT DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added group_id to employees');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] employee_groups migration: ${err.message}`);
        }

        // Migration: add handled_by_employee column to messages if missing
        try {
            const msgCols = this.query<any>(`PRAGMA table_info(messages)`);
            if (msgCols.length > 0 && !msgCols.some((c: any) => c.name === 'handled_by_employee')) {
                conn().exec(`ALTER TABLE messages ADD COLUMN handled_by_employee TEXT DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added handled_by_employee to messages');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] handled_by_employee migration: ${err.message}`);
        }

        // Migration: add daily_send_limit + daily_start_time to crm_campaigns
        try {
            const campCols = this.query<any>(`PRAGMA table_info(crm_campaigns)`);
            if (campCols.length > 0 && !campCols.some((c: any) => c.name === 'daily_send_limit')) {
                conn().exec(`ALTER TABLE crm_campaigns ADD COLUMN daily_send_limit INTEGER NOT NULL DEFAULT 0`);
                conn().exec(`ALTER TABLE crm_campaigns ADD COLUMN daily_start_time TEXT NOT NULL DEFAULT '08:00'`);
                this.save();
                Logger.log('[DatabaseService] Migration: added daily_send_limit + daily_start_time to crm_campaigns');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] daily_send_limit migration: ${err.message}`);
        }

        // Migration: add delay_min_seconds + delay_max_seconds + per_contact_delay to crm_campaigns
        try {
            const campCols2 = this.query<any>(`PRAGMA table_info(crm_campaigns)`);
            if (campCols2.length > 0 && !campCols2.some((c: any) => c.name === 'delay_min_seconds')) {
                conn().exec(`ALTER TABLE crm_campaigns ADD COLUMN delay_min_seconds INTEGER NOT NULL DEFAULT 60`);
                conn().exec(`ALTER TABLE crm_campaigns ADD COLUMN delay_max_seconds INTEGER NOT NULL DEFAULT 60`);
                conn().exec(`ALTER TABLE crm_campaigns ADD COLUMN per_contact_delay_min_seconds INTEGER NOT NULL DEFAULT 0`);
                conn().exec(`ALTER TABLE crm_campaigns ADD COLUMN per_contact_delay_max_seconds INTEGER NOT NULL DEFAULT 0`);
                // Backfill existing campaigns: derive range from delay_seconds (±10s, min 30s)
                conn().exec(`UPDATE crm_campaigns SET delay_min_seconds = MAX(30, delay_seconds - 10), delay_max_seconds = delay_seconds + 10 WHERE delay_min_seconds = 60 AND delay_max_seconds = 60`);
                this.save();
                Logger.log('[DatabaseService] Migration: added delay_min/max + per_contact_delay to crm_campaigns');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] delay_min/max migration: ${err.message}`);
        }

        // ── fb_threads.is_e2ee ──────────────────────────────────────────────
        try {
            const threadCols = this.query<any>(`PRAGMA table_info(fb_threads)`);
            if (!threadCols.some((c: any) => c.name === 'is_e2ee')) {
                conn().exec(`ALTER TABLE fb_threads ADD COLUMN is_e2ee INTEGER DEFAULT 0`);
                this.save();
                Logger.log('[DatabaseService] Migration: added is_e2ee to fb_threads');
            }
            // Separate Facebook thread key of an encrypted chat (LightSpeed tasks of the chat use it)
            if (!threadCols.some((c: any) => c.name === 'fb_thread_key')) {
                conn().exec(`ALTER TABLE fb_threads ADD COLUMN fb_thread_key TEXT DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added fb_thread_key to fb_threads');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] is_e2ee migration: ${err.message}`);
        }

        // ── fb_messages.edit_history ────────────────────────────────────────
        try {
            const fbMsgCols = this.query<any>(`PRAGMA table_info(fb_messages)`);
            if (!fbMsgCols.some((c: any) => c.name === 'edit_history')) {
                conn().exec(`ALTER TABLE fb_messages ADD COLUMN edit_history TEXT DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added edit_history to fb_messages');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] edit_history migration: ${err.message}`);
        }

        // ── ai_assistants.base_url ────────────────────────────────────────────
        try {
            const aiCols = this.query<any>(`PRAGMA table_info(ai_assistants)`);
            if (aiCols.length > 0 && !aiCols.some((c: any) => c.name === 'base_url')) {
                conn().exec(`ALTER TABLE ai_assistants ADD COLUMN base_url TEXT DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added base_url to ai_assistants');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] base_url migration: ${err.message}`);
        }

        // ── ai_assistants.fallback_assistant_id (answers once when the assistant fails) ──
        try {
            const aiCols = this.query<any>(`PRAGMA table_info(ai_assistants)`);
            if (aiCols.length > 0 && !aiCols.some((c: any) => c.name === 'fallback_assistant_id')) {
                conn().exec(`ALTER TABLE ai_assistants ADD COLUMN fallback_assistant_id TEXT DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added fallback_assistant_id to ai_assistants');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] fallback_assistant_id migration: ${err.message}`);
        }

        // ── contacts.is_forum (Telegram forum detection cache) ──────────────
        try {
            const contactCols = this.query<any>(`PRAGMA table_info(contacts)`);
            if (!contactCols.some((c: any) => c.name === 'is_forum')) {
                conn().exec(`ALTER TABLE contacts ADD COLUMN is_forum INTEGER DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added is_forum column to contacts');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] is_forum migration: ${err.message}`);
        }

        // ── messages.inline_buttons (Telegram inline keyboard) ────────────────
        try {
            const msgCols = this.query<any>(`PRAGMA table_info(messages)`);
            if (!msgCols.some((c: any) => c.name === 'inline_buttons')) {
                conn().exec(`ALTER TABLE messages ADD COLUMN inline_buttons TEXT DEFAULT NULL`);
                this.save();
                Logger.log('[DatabaseService] Migration: added inline_buttons column to messages');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] inline_buttons migration: ${err.message}`);
        }

        // Telegram message IDs are only unique inside a chat. The original
        // (msg_id, owner_zalo_id) key silently dropped messages from a second
        // Telegram group/channel that reused the same numeric message ID.
        // Rebuild once with a channel + thread scoped uniqueness constraint.
        try {
            const indexes = this.query<any>(`PRAGMA index_list(messages)`);
            const hasScopedMessageKey = indexes.some((index: any) => {
                if (!Number(index?.unique)) return false;
                const name = String(index?.name || '').replace(/"/g, '""');
                const columns = this.query<any>(`PRAGMA index_info("${name}")`)
                    .sort((a: any, b: any) => Number(a.seqno) - Number(b.seqno))
                    .map((column: any) => column.name);
                return columns.join('|') === 'msg_id|owner_zalo_id|channel|thread_id';
            });

            if (!hasScopedMessageKey) {
                conn().exec(`
                    BEGIN TRANSACTION;
                    ALTER TABLE messages RENAME TO messages_legacy_unique;
                    CREATE TABLE messages (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        msg_id TEXT NOT NULL,
                        cli_msg_id TEXT,
                        owner_zalo_id TEXT NOT NULL,
                        thread_id TEXT NOT NULL,
                        thread_type INTEGER NOT NULL DEFAULT 0,
                        sender_id TEXT NOT NULL,
                        content TEXT NOT NULL DEFAULT '',
                        msg_type TEXT NOT NULL DEFAULT 'text',
                        timestamp INTEGER NOT NULL,
                        is_sent INTEGER DEFAULT 0,
                        attachments TEXT DEFAULT '[]',
                        local_paths TEXT DEFAULT '{}',
                        status TEXT DEFAULT 'received',
                        is_recalled INTEGER DEFAULT 0,
                        quote_data TEXT DEFAULT NULL,
                        reactions TEXT DEFAULT '{}',
                        recalled_content TEXT DEFAULT NULL,
                        recalled_msg_type TEXT DEFAULT NULL,
                        deleted_by TEXT DEFAULT NULL,
                        reply_to_id TEXT DEFAULT NULL,
                        edit_history TEXT DEFAULT NULL,
                        is_edited INTEGER DEFAULT 0,
                        channel TEXT DEFAULT 'zalo',
                        topic_id TEXT DEFAULT NULL,
                        handled_by_employee TEXT DEFAULT NULL,
                        UNIQUE(msg_id, owner_zalo_id, channel, thread_id)
                    );
                    INSERT OR IGNORE INTO messages (
                        id, msg_id, cli_msg_id, owner_zalo_id, thread_id, thread_type,
                        sender_id, content, msg_type, timestamp, is_sent, attachments,
                        local_paths, status, is_recalled, quote_data, reactions,
                        recalled_content, recalled_msg_type, deleted_by, reply_to_id, edit_history, is_edited,
                        channel, topic_id, handled_by_employee
                    )
                    SELECT
                        id, msg_id, cli_msg_id, owner_zalo_id, thread_id, thread_type,
                        sender_id, content, msg_type, timestamp, is_sent, attachments,
                        local_paths, status, is_recalled, quote_data, reactions,
                        recalled_content, NULL, deleted_by, reply_to_id, edit_history, is_edited,
                        COALESCE(channel, 'zalo'), NULL, handled_by_employee
                    FROM messages_legacy_unique;
                    DROP TABLE messages_legacy_unique;
                    CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(owner_zalo_id, thread_id, timestamp);
                    CREATE INDEX IF NOT EXISTS idx_messages_channel ON messages(channel, owner_zalo_id, thread_id);
                    -- Bảng cũ bị xoá kéo theo mọi chỉ mục của nó: tạo lại ngay (trước đây chỉ có 2 cái trên, phần còn lại đợi
                    -- lần mở app sau → phiên đầu của DB mới: báo cáo / phân trang chat quét cả bảng tin)
                    CREATE INDEX IF NOT EXISTS idx_messages_owner_timestamp ON messages(owner_zalo_id, timestamp);
                    CREATE INDEX IF NOT EXISTS idx_messages_owner_type_timestamp ON messages(owner_zalo_id, thread_type, timestamp);
                    CREATE INDEX IF NOT EXISTS idx_messages_thread_cursor ON messages(owner_zalo_id, thread_id, timestamp DESC, msg_id DESC);
                    CREATE INDEX IF NOT EXISTS idx_messages_cli ON messages(owner_zalo_id, cli_msg_id) WHERE cli_msg_id IS NOT NULL;
                    COMMIT;
                `);
                this.save();
                Logger.log('[DatabaseService] Migration: scoped message uniqueness by channel and thread');
            }
        } catch (err: any) {
            try { conn().exec('ROLLBACK'); } catch {}
            Logger.warn(`[DatabaseService] scoped message uniqueness migration: ${err.message}`);
        }

        // Telegram forum messages share one chat ID. Keep their root-message
        // identity in the unified message table so history can be queried
        // without mixing unrelated topics.
        try {
            const messageCols = this.query<any>(`PRAGMA table_info(messages)`);
            if (messageCols.length > 0 && !messageCols.some((column: any) => column.name === 'topic_id')) {
                conn().exec(`ALTER TABLE messages ADD COLUMN topic_id TEXT DEFAULT NULL`);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_messages_topic ON messages(owner_zalo_id, thread_id, topic_id, timestamp)`);
                this.save();
                Logger.log('[DatabaseService] Migration: added messages.topic_id for Telegram forum history');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] messages.topic_id migration: ${err.message}`);
        }
        // DBs created from 26.8.0 already have the topic_id column in CREATE TABLE, so the branch above does not run → the topic index never existed
        // (opening a forum topic scans the whole group history). Partial version: only messages with a topic, built quickly; normal messages add no
        // writes. An old DB that already has the full index under the same name keeps it; getMessages by topic works with both.
        try {
            conn().exec(`CREATE INDEX IF NOT EXISTS idx_messages_topic ON messages(owner_zalo_id, thread_id, topic_id, timestamp) WHERE topic_id IS NOT NULL`);
        } catch (err: any) {
            Logger.warn(`[DatabaseService] idx_messages_topic: ${err.message}`);
        }

        try {
            this.ensurePlainIdMapTable();
        } catch (err: any) {
            Logger.warn(`[DatabaseService] zalo_plain_id_map migration: ${err.message}`);
        }

        // Zalo media expired (the CDN no longer has the file) → the UI shows "Ảnh/Video đã hết hạn" (Photo/video expired), does not retry the download.
        try {
            const messageCols = this.query<any>(`PRAGMA table_info(messages)`);
            if (messageCols.length > 0 && !messageCols.some((column: any) => column.name === 'media_expired')) {
                conn().exec(`ALTER TABLE messages ADD COLUMN media_expired INTEGER DEFAULT 0`);
                Logger.log('[DatabaseService] Migration: added messages.media_expired');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] messages.media_expired migration: ${err.message}`);
        }

        // Messages an AI agent sent through MCP: the name of its connection (services/chat/agent/agentMarks).
        try {
            const messageCols = this.query<any>(`PRAGMA table_info(messages)`);
            if (messageCols.length > 0 && !messageCols.some((column: any) => column.name === 'sent_by_agent')) {
                conn().exec(`ALTER TABLE messages ADD COLUMN sent_by_agent TEXT DEFAULT NULL`);
                Logger.log('[DatabaseService] Migration: added messages.sent_by_agent');
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] messages.sent_by_agent migration: ${err.message}`);
        }
    }

    /** Indexes of newer versions (schema/lateIndexes.ts): a small table gets its index now, a large one when the machine is idle. */
    private ensureLateIndexes(): void {
        try {
            const target = conn();
            const left = createSmallLateIndexes(target, (index, err) => Logger.warn(`[DatabaseService] Index ${index.name}: ${err?.message || err}`));
            if (left.length > 0) this.scheduleLateIndexes(target, left);
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Late indexes: ${err?.message || err}`);
        }
    }

    /** One index at a time while nobody uses the machine: reading a table of a few hundred thousand rows holds the main thread for a second or so. */
    private scheduleLateIndexes(target: BetterSqlite3.Database, left: LateIndex[]): void {
        const timer = setTimeout(() => {
            if (!this.isOpenDb(target)) return; // another DB is open now, it has its own list
            const reason = idleWaitReason({ now: Date.now(), wakeAt: lastWakeOrStartAt(), dueSince: 0, maxWaitMs: 0, info: systemIdleInfo() });
            if (reason) { this.scheduleLateIndexes(target, left); return; }
            const [index, ...rest] = left;
            const started = Date.now();
            try {
                createLateIndex(target, index);
                Logger.log(`[DatabaseService] Index ${index.name} created (${Date.now() - started} ms)`);
            } catch (err: any) {
                Logger.warn(`[DatabaseService] Index ${index.name}: ${err?.message || err}`); // tried again after the next start
            }
            if (rest.length > 0) this.scheduleLateIndexes(target, rest);
        }, LATE_INDEX_CHECK_MS);
        (timer as any).unref?.();
    }

    /**
     * Sync from phone: caches the mapping of mobile IDs (plain, 9-10 digits) → web IDs (noise) per
     * account (the noise IDs differ between the accounts that see them), taken from the znoise API.
     * Called again in the accessor because a secondary DB (runOnBossDb/withDbPath) does not run migrate().
     */
    private ensurePlainIdMapTable(): void {
        conn().exec(`
            CREATE TABLE IF NOT EXISTS zalo_plain_id_map (
                owner_zalo_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                plain_id TEXT NOT NULL,
                noise_id TEXT NOT NULL,
                updated_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (owner_zalo_id, kind, plain_id)
            )
        `);
    }

    // ─── Account Operations ───────────────────────────────────────────────

    // ─── Forum Detection Cache ─────────────────────────────────────────────

    /** Read is_forum from the contacts table. null = not checked yet, 0 = not forum, 1 = forum */
    public getIsForum(ownerZaloId: string, contactId: string): number | null {
        if (!this.initialized) return null;
        const row = this.queryOne<any>(
            `SELECT is_forum FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`,
            [ownerZaloId, contactId]
        );
        return row?.is_forum ?? null;
    }

    /** Save is_forum to the contacts table */
    public setIsForum(ownerZaloId: string, contactId: string, isForum: boolean): void {
        if (!this.initialized) return;
        this.run(
            `UPDATE contacts SET is_forum = ? WHERE owner_zalo_id = ? AND contact_id = ?`,
            [isForum ? 1 : 0, ownerZaloId, contactId]
        );
    }

    // ─── Telegram MTProto Peer Cache ──────────────────────────────────────

    public upsertTelegramPeer(ownerZaloId: string, peer: Omit<TelegramPeer, 'accountId'>): void {
        if (!this.initialized || !peer.peerId) return;
        this.run(`
            INSERT INTO telegram_peers
                (owner_zalo_id, peer_id, peer_type, access_hash, username, display_name, phone, avatar_url, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(owner_zalo_id, peer_id) DO UPDATE SET
                peer_type = excluded.peer_type,
                access_hash = CASE WHEN excluded.access_hash != '' THEN excluded.access_hash ELSE telegram_peers.access_hash END,
                username = CASE WHEN excluded.username != '' THEN excluded.username ELSE telegram_peers.username END,
                display_name = CASE WHEN excluded.display_name != '' THEN excluded.display_name ELSE telegram_peers.display_name END,
                phone = CASE WHEN excluded.phone != '' THEN excluded.phone ELSE telegram_peers.phone END,
                avatar_url = CASE WHEN excluded.avatar_url != '' THEN excluded.avatar_url ELSE telegram_peers.avatar_url END,
                updated_at = excluded.updated_at
        `, [
            ownerZaloId,
            peer.peerId,
            peer.peerType || 'user',
            peer.accessHash || '',
            peer.username || '',
            peer.displayName || '',
            peer.phone || '',
            peer.avatarUrl || '',
            Date.now(),
        ]);
    }

    public getTelegramPeer(ownerZaloId: string, peerId: string): any | null {
        if (!this.initialized || !peerId) return null;
        return this.queryOne<any>(
            `SELECT * FROM telegram_peers WHERE owner_zalo_id = ? AND peer_id = ?`,
            [ownerZaloId, peerId]
        );
    }

    /** Saved admins of a Telegram group (role 1 = creator, 2 = admin; rank = self-set title). */
    public getTelegramGroupAdmins(ownerZaloId: string, groupId: string): Array<{ member_id: string; role: number; rank: string; updated_at: number }> {
        if (!this.initialized || !groupId) return [];
        return this.query(
            `SELECT member_id, role, rank, updated_at FROM telegram_group_admins WHERE owner_zalo_id = ? AND group_id = ?`,
            [ownerZaloId, groupId]
        );
    }

    /** Replace the group's admin list (a person whose rights were removed no longer has the label). */
    public replaceTelegramGroupAdmins(ownerZaloId: string, groupId: string, admins: Array<{ memberId: string; role: number; rank: string }>): void {
        if (!this.initialized || !groupId) return;
        const now = Date.now();
        conn().transaction(() => {
            conn().prepare(`DELETE FROM telegram_group_admins WHERE owner_zalo_id = ? AND group_id = ?`).run(ownerZaloId, groupId);
            const insert = conn().prepare(
                `INSERT OR REPLACE INTO telegram_group_admins (owner_zalo_id, group_id, member_id, role, rank, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)`
            );
            for (const admin of admins) {
                if (admin.memberId) insert.run(ownerZaloId, groupId, admin.memberId, admin.role || 2, admin.rank || '', now);
            }
        })();
    }

    public getTelegramUpdateState(ownerZaloId: string): { pts: number; qts: number; date: number; seq: number; updated_at: number } | null {
        if (!this.initialized || !ownerZaloId) return null;
        return this.queryOne<any>(
            `SELECT pts, qts, date, seq, updated_at FROM telegram_update_state WHERE owner_zalo_id = ?`,
            [ownerZaloId]
        );
    }

    public saveTelegramUpdateState(ownerZaloId: string, state: { pts: number; qts: number; date: number; seq: number }): void {
        if (!this.initialized || !ownerZaloId) return;
        this.run(`
            INSERT INTO telegram_update_state (owner_zalo_id, pts, qts, date, seq, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(owner_zalo_id) DO UPDATE SET
                pts = excluded.pts,
                qts = excluded.qts,
                date = excluded.date,
                seq = excluded.seq,
                updated_at = excluded.updated_at
        `, [
            ownerZaloId,
            Number(state.pts || 0),
            Number(state.qts || 0),
            Number(state.date || 0),
            Number(state.seq || 0),
            Date.now(),
        ]);
    }

    // ─── Telegram per-channel pts ──────────────────────────────────────────

    public getTelegramChannelPts(ownerZaloId: string, channelId: string): number {
        if (!this.initialized || !ownerZaloId || !channelId) return 0;
        const row = this.queryOne<any>(
            `SELECT pts FROM telegram_channel_pts WHERE owner_zalo_id = ? AND channel_id = ?`,
            [ownerZaloId, channelId]
        );
        return row?.pts ?? 0;
    }

    public saveTelegramChannelPts(ownerZaloId: string, channelId: string, pts: number): void {
        if (!this.initialized || !ownerZaloId || !channelId) return;
        this.run(`
            INSERT INTO telegram_channel_pts (owner_zalo_id, channel_id, pts, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(owner_zalo_id, channel_id) DO UPDATE SET
                -- A socket update and getChannelDifference can finish in a
                -- different order. PTS is monotonic, so accepting a stale
                -- lower value would reopen an already-consumed interval.
                pts = CASE WHEN excluded.pts > telegram_channel_pts.pts THEN excluded.pts ELSE telegram_channel_pts.pts END,
                updated_at = CASE WHEN excluded.pts > telegram_channel_pts.pts THEN excluded.updated_at ELSE telegram_channel_pts.updated_at END
        `, [ownerZaloId, channelId, Number(pts || 0), Date.now()]);
    }

    public getAllTelegramChannelPts(ownerZaloId: string): Array<{ channel_id: string; pts: number }> {
        if (!this.initialized || !ownerZaloId) return [];
        return this.query<any>(
            `SELECT channel_id, pts FROM telegram_channel_pts WHERE owner_zalo_id = ?`,
            [ownerZaloId]
        );
    }

    // ─── Telegram Channel Recovery Queue (persistent) ───────────────────────

    /** Enqueue a channel for post-reconnect recovery. PTS takes the lower of
     *  existing and new values to avoid missing messages in the gap. */
    public enqueueChannelRecovery(
        ownerZaloId: string,
        channelId: string,
        accessHash: string,
        pts: number,
        priority = 0,
    ): void {
        if (!this.initialized || !ownerZaloId || !channelId) return;
        const now = Date.now();
        // GramJS exposes `accessHash` as a Long/BigInteger object. SQLite only
        // accepts primitive bind values, so normalize every queue value at the
        // persistence boundary rather than trusting each caller to do it.
        const normalizedAccessHash = accessHash == null ? '' : String(accessHash);
        const toFiniteNumber = (value: unknown, fallback: number): number => {
            try {
                const numeric = Number((value as any)?.valueOf?.() ?? value);
                return Number.isFinite(numeric) ? numeric : fallback;
            } catch {
                return fallback;
            }
        };
        const normalizedPts = Math.max(0, Math.floor(toFiniteNumber(pts, 0)));
        const normalizedPriority = Math.max(0, Math.floor(toFiniteNumber(priority, 0)));
        // A row parked as `not_member` (see reconcileChannelRecoveryMembership)
        // reopens only once the account is a verified member again; otherwise
        // every re-enqueue would flip it back to an undequeueable `pending`.
        const reopenParked = this.isVerifiedTelegramChannelMember(String(ownerZaloId), String(channelId));
        // The final value binds `updated_at = ?` in the conflict-update
        // branch, in addition to created_at/updated_at used on INSERT.
        this.run(`
            INSERT INTO telegram_channel_recovery_queue
                (owner_zalo_id, channel_id, access_hash, pts, status, priority, created_at, updated_at)
            VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)
            ON CONFLICT(owner_zalo_id, channel_id) DO UPDATE SET
                access_hash = CASE WHEN excluded.access_hash != '' THEN excluded.access_hash ELSE telegram_channel_recovery_queue.access_hash END,
                pts = CASE WHEN excluded.pts > 0 AND (telegram_channel_recovery_queue.pts = 0 OR excluded.pts < telegram_channel_recovery_queue.pts)
                    THEN excluded.pts ELSE telegram_channel_recovery_queue.pts END,
                -- A fresh socket PTS gap is authoritative evidence that a
                -- previously failed recovery must be tried again. Keeping a
                -- failed row terminal made a supergroup/channel permanently
                -- ignore every subsequent realtime update. A parked row
                -- reopens once the account is a member again.
                status = CASE
                    WHEN telegram_channel_recovery_queue.status IN ('complete', 'unavailable', 'failed') THEN 'pending'
                    WHEN telegram_channel_recovery_queue.status = 'not_member' AND ? = 1 THEN 'pending'
                    ELSE telegram_channel_recovery_queue.status END,
                history_start_msg_id = CASE WHEN telegram_channel_recovery_queue.status IN ('complete', 'unavailable', 'failed')
                      OR (telegram_channel_recovery_queue.status = 'not_member' AND ? = 1)
                    THEN NULL ELSE telegram_channel_recovery_queue.history_start_msg_id END,
                priority = CASE WHEN excluded.priority > telegram_channel_recovery_queue.priority
                    THEN excluded.priority ELSE telegram_channel_recovery_queue.priority END,
                retry_at = CASE WHEN telegram_channel_recovery_queue.status IN ('complete', 'unavailable', 'failed', 'not_member')
                    THEN 0 ELSE telegram_channel_recovery_queue.retry_at END,
                -- TG-05: updated_at is the lease clock used by
                -- requeueStaleChannelRecoveries. A live PTS-gap hint is not a
                -- worker heartbeat: bumping it here let a dead worker's lease
                -- look permanently fresh and stopped the job from ever being
                -- reclaimed. Only a real status transition (the worker's own
                -- updateChannelRecoveryStatus) renews the lease.
                updated_at = CASE WHEN telegram_channel_recovery_queue.status = 'draining'
                    THEN telegram_channel_recovery_queue.updated_at ELSE ? END
        `, [String(ownerZaloId), String(channelId), normalizedAccessHash, normalizedPts, normalizedPriority, now, now,
            reopenParked ? 1 : 0, reopenParked ? 1 : 0, now]);
        this.preserveChannelRecoveryHistoryStart(String(ownerZaloId), String(channelId));
    }

    /** Membership verified from a dialog/entity reconciliation (the condition dequeue applies). */
    private isVerifiedTelegramChannelMember(ownerZaloId: string, channelId: string): boolean {
        return !!this.queryOne<{ member: number }>(
            `SELECT 1 AS member FROM contacts
             WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_user'
               AND telegram_membership_state = 'member' AND COALESCE(telegram_state_updated_at, 0) > 0`,
            [ownerZaloId, channelId],
        )?.member;
    }

    /**
     * Keep the recovery queue consistent with membership. Rows are kept but
     * parked as `not_member` when the conversation says the account is not a
     * member (left, never joined, pending request, forbidden), or when no
     * conversation exists a day after the row was queued (rows left behind by
     * older builds). Dequeue never takes such rows, and left `pending` they
     * kept the poller rescheduling itself. A parked row reopens once the
     * account is a verified member again. `draining` rows belong to a worker;
     * a fresh row whose conversation is not verified yet stays pending.
     */
    public reconcileChannelRecoveryMembership(ownerZaloId: string, orphanAfterMs = 24 * 60 * 60 * 1000): { parked: number; reopened: number } {
        if (!this.initialized || !ownerZaloId) return { parked: 0, reopened: 0 };
        const now = Date.now();
        const sameConversation = `contact.owner_zalo_id = telegram_channel_recovery_queue.owner_zalo_id
              AND contact.contact_id = telegram_channel_recovery_queue.channel_id
              AND contact.channel = 'telegram_user'`;
        const verifiedMember = `EXISTS (
            SELECT 1 FROM contacts AS contact
            WHERE ${sameConversation}
              AND contact.telegram_membership_state = 'member'
              AND COALESCE(contact.telegram_state_updated_at, 0) > 0)`;
        const parked = this.runChanges(`
            UPDATE telegram_channel_recovery_queue
            SET status = 'not_member', priority = 0, retry_at = 0, history_start_msg_id = NULL,
                last_error = 'not_member', updated_at = ?
            WHERE owner_zalo_id = ? AND status IN ('pending', 'failed') AND (
              EXISTS (
                SELECT 1 FROM contacts AS contact
                WHERE ${sameConversation}
                  AND COALESCE(contact.telegram_membership_state, 'member') != 'member')
              OR (
                NOT EXISTS (SELECT 1 FROM contacts AS contact WHERE ${sameConversation})
                AND COALESCE(created_at, 0) < ?)
            )
        `, [now, ownerZaloId, now - Math.max(0, orphanAfterMs)]);
        const reopened = this.runChanges(`
            UPDATE telegram_channel_recovery_queue
            SET status = 'pending', retry_at = 0, last_error = NULL, updated_at = ?
            WHERE owner_zalo_id = ? AND status = 'not_member' AND ${verifiedMember}
        `, [now, ownerZaloId]);
        return { parked, reopened };
    }

    /**
     * When the next recovery the workers can actually take becomes due:
     * `null` when there is none, `now` when one is due already, otherwise the
     * earliest flood/backoff retry time. Uses the same eligibility as
     * dequeueChannelRecovery, so unrecoverable rows never schedule a poll.
     */
    public getNextChannelRecoveryRunAt(ownerZaloId: string): number | null {
        if (!this.initialized || !ownerZaloId) return null;
        const now = Date.now();
        const row = this.queryOne<{ due: number; next_at: number | null }>(
            `SELECT
               SUM(CASE WHEN queue.retry_at = 0 OR queue.retry_at <= ? THEN 1 ELSE 0 END) AS due,
               MIN(CASE WHEN queue.retry_at > ? THEN queue.retry_at END) AS next_at
             FROM telegram_channel_recovery_queue AS queue
             INNER JOIN contacts AS contact
               ON contact.owner_zalo_id = queue.owner_zalo_id
              AND contact.contact_id = queue.channel_id
              AND contact.channel = 'telegram_user'
             WHERE queue.owner_zalo_id = ?
               AND queue.status = 'pending'
               AND contact.telegram_membership_state = 'member'
               AND COALESCE(contact.telegram_state_updated_at, 0) > 0`,
            [now, now, ownerZaloId],
        );
        if (Number(row?.due || 0) > 0) return now;
        return row?.next_at ? Number(row.next_at) : null;
    }

    /** Freeze the history lower bound BEFORE a live message raises MAX(msg_id).
     * PTS recovery may fall back to history; the newest live delivery must not hide
     * the older missing interval. Zero is a valid frozen first-load boundary.
     * The boundary = the largest message id among the 200 newest messages (telegramTopMessage.ts), without scanning the whole channel. */
    public preserveChannelRecoveryHistoryStart(ownerZaloId: string, channelId: string): void {
        if (!this.initialized) return;
        this.run(`UPDATE telegram_channel_recovery_queue
            SET history_start_msg_id = ${TELEGRAM_TOP_MESSAGE_ID_SQL}
            WHERE owner_zalo_id = ? AND channel_id = ?
              AND status IN ('pending', 'draining') AND history_start_msg_id IS NULL`,
            [...telegramTopMessageIdParams(ownerZaloId, channelId), ownerZaloId, channelId]);
    }

    /** Dequeue up to `limit` channels ready for recovery (pending + not throttled). */
    public dequeueChannelRecovery(
        ownerZaloId: string,
        limit = 20,
    ): Array<{ channel_id: string; access_hash: string; pts: number; priority: number; attempts: number }> {
        if (!this.initialized || !ownerZaloId) return [];
        const now = Date.now();
        return this.query<any>(
            `SELECT queue.channel_id, queue.access_hash, queue.pts, queue.priority, queue.attempts
             FROM telegram_channel_recovery_queue AS queue
             LEFT JOIN contacts AS contact
               ON contact.owner_zalo_id = queue.owner_zalo_id
              AND contact.contact_id = queue.channel_id
              AND contact.channel = 'telegram_user'
             WHERE queue.owner_zalo_id = ?
               AND queue.status = 'pending'
               AND (queue.retry_at = 0 OR queue.retry_at <= ?)
               AND contact.telegram_membership_state = 'member'
               AND COALESCE(contact.telegram_state_updated_at, 0) > 0
             ORDER BY
               -- A live PTS gap is urgent regardless of the folder. Normal
               -- reconnect work always drains the visible "Tất cả" folder
               -- before Archived/Khác.
               CASE WHEN queue.priority >= 1000 THEN 1 ELSE 0 END DESC,
               CASE WHEN COALESCE(contact.telegram_folder_id, 0) = 0
                          AND COALESCE(contact.is_in_others, 0) = 0
                    THEN 1 ELSE 0 END DESC,
               CASE WHEN COALESCE(contact.unread_count, 0) > 0 THEN 1 ELSE 0 END DESC,
               COALESCE(contact.last_message_time, 0) DESC,
               queue.retry_at ASC,
               queue.created_at ASC
             LIMIT ?`,
            [ownerZaloId, now, limit],
        );
    }

    /**
     * Dequeue only recovery work caused by a live channel PTS gap or
     * UpdateChannelTooLong. Reconnect can have thousands of historical
     * channels queued; those must never delay a message that arrived while
     * the application is already online.
     */
    public dequeueUrgentChannelRecovery(
        ownerZaloId: string,
        limit = 20,
    ): Array<{ channel_id: string; access_hash: string; pts: number; priority: number; attempts: number }> {
        if (!this.initialized || !ownerZaloId) return [];
        const now = Date.now();
        return this.query<any>(
            `SELECT queue.channel_id, queue.access_hash, queue.pts, queue.priority, queue.attempts
             FROM telegram_channel_recovery_queue AS queue
             INNER JOIN contacts AS contact
               ON contact.owner_zalo_id = queue.owner_zalo_id
              AND contact.contact_id = queue.channel_id
              AND contact.channel = 'telegram_user'
             WHERE queue.owner_zalo_id = ?
               AND queue.status = 'pending'
               AND queue.priority >= 1000
               AND (queue.retry_at = 0 OR queue.retry_at <= ?)
               AND contact.telegram_membership_state = 'member'
               AND COALESCE(contact.telegram_state_updated_at, 0) > 0
             ORDER BY priority DESC, updated_at ASC, created_at ASC
             LIMIT ?`,
            [ownerZaloId, now, limit],
        );
    }

    /** Whether a live channel recovery is ready to run. */
    public hasPendingUrgentChannelRecovery(ownerZaloId: string): boolean {
        if (!this.initialized || !ownerZaloId) return false;
        const now = Date.now();
        return !!this.queryOne<{ pending: number }>(
            `SELECT 1 AS pending
             FROM telegram_channel_recovery_queue AS queue
             INNER JOIN contacts AS contact
               ON contact.owner_zalo_id = queue.owner_zalo_id
              AND contact.contact_id = queue.channel_id
              AND contact.channel = 'telegram_user'
             WHERE queue.owner_zalo_id = ?
               AND queue.status = 'pending'
               AND queue.priority >= 1000
               AND (queue.retry_at = 0 OR queue.retry_at <= ?)
               AND contact.telegram_membership_state = 'member'
               AND COALESCE(contact.telegram_state_updated_at, 0) > 0
             LIMIT 1`,
            [ownerZaloId, now],
        )?.pending;
    }

    /** Complete a recovery and clear its transient live-priority marker. */
    public completeChannelRecovery(ownerZaloId: string, channelId: string): void {
        if (!this.initialized || !ownerZaloId || !channelId) return;
        this.run(
            `UPDATE telegram_channel_recovery_queue
             SET status = 'complete', priority = 0, retry_at = 0,
                 history_start_msg_id = NULL, last_error = NULL, updated_at = ?
             WHERE owner_zalo_id = ? AND channel_id = ?`,
            [Date.now(), ownerZaloId, channelId],
        );
    }

    /**
     * A process crash can leave a leased channel marked draining forever.
     * Requeue only leases old enough that no in-process worker can still own
     * them; active workers update the row on every terminal outcome.
     */
    public requeueStaleChannelRecoveries(ownerZaloId: string, staleAfterMs = 5 * 60 * 1000): void {
        if (!this.initialized || !ownerZaloId) return;
        const now = Date.now();
        this.run(
            `UPDATE telegram_channel_recovery_queue
             SET status = 'pending',
                 last_error = 'stale_draining_requeued',
                 updated_at = ?
             WHERE owner_zalo_id = ?
               AND status = 'draining'
               AND updated_at < ?`,
            [now, ownerZaloId, now - Math.max(1, staleAfterMs)],
        );
    }

    /** Update recovery status. Pass retryAt to schedule a delayed retry (flood wait). */
    public updateChannelRecoveryStatus(
        ownerZaloId: string,
        channelId: string,
        status: 'pending' | 'draining' | 'complete' | 'failed' | 'unavailable' | 'not_member',
        opts?: { retryAt?: number; lastError?: string; lastMsgId?: number; pts?: number },
    ): void {
        if (!this.initialized || !ownerZaloId || !channelId) return;
        const now = Date.now();
        this.run(`
            UPDATE telegram_channel_recovery_queue
            SET status = ?,
                retry_at = COALESCE(?, retry_at),
                last_error = COALESCE(?, last_error),
                last_msg_id = COALESCE(?, last_msg_id),
                pts = CASE WHEN ? > 0 AND ? > pts THEN ? ELSE pts END,
                attempts = attempts + 1,
                updated_at = ?
            WHERE owner_zalo_id = ? AND channel_id = ?
        `, [
            status,
            opts?.retryAt ?? null,
            opts?.lastError ?? null,
            opts?.lastMsgId ?? null,
            opts?.pts ?? 0, opts?.pts ?? 0, opts?.pts ?? 0,
            now, ownerZaloId, channelId,
        ]);
    }

    /** Get recovery stats for UI progress display. */
    public getChannelRecoveryStats(ownerZaloId: string): {
        pending: number; draining: number; complete: number; failed: number; unavailable: number; not_member: number;
    } {
        if (!this.initialized || !ownerZaloId) return { pending: 0, draining: 0, complete: 0, failed: 0, unavailable: 0, not_member: 0 };
        const rows = this.query<any>(
            `SELECT status, COUNT(*) as count FROM telegram_channel_recovery_queue
             WHERE owner_zalo_id = ? GROUP BY status`,
            [ownerZaloId],
        );
        const stats = { pending: 0, draining: 0, complete: 0, failed: 0, unavailable: 0, not_member: 0 };
        for (const row of rows) {
            if (row.status in stats) (stats as any)[row.status] = row.count;
        }
        return stats;
    }

    /**
     * Remove completed/unavailable entries older than threshold to prevent unbounded growth. After a week also the parked channels that have no
     * conversation here (left behind by older builds): the membership check walked through all of them every few minutes, 15,000 on a real DB. A
     * channel that turns up again gets a new row.
     */
    public cleanupChannelRecoveryQueue(ownerZaloId: string, olderThanMs = 24 * 60 * 60 * 1000): void {
        if (!this.initialized || !ownerZaloId) return;
        const now = Date.now();
        this.deleteInBackground(
            `DELETE FROM telegram_channel_recovery_queue
             WHERE rowid IN (
               SELECT rowid FROM telegram_channel_recovery_queue
               WHERE owner_zalo_id = ?
                 AND status IN ('complete', 'unavailable')
                 AND updated_at < ?
               LIMIT ?)`,
            [ownerZaloId, now - olderThanMs], 40,
        );
        this.deleteInBackground(
            `DELETE FROM telegram_channel_recovery_queue
             WHERE rowid IN (
               SELECT queue.rowid FROM telegram_channel_recovery_queue AS queue
               WHERE queue.owner_zalo_id = ? AND queue.status = 'not_member' AND queue.updated_at < ?
                 AND NOT EXISTS (SELECT 1 FROM contacts AS contact
                                 WHERE contact.owner_zalo_id = queue.owner_zalo_id AND contact.contact_id = queue.channel_id)
               LIMIT ?)`,
            [ownerZaloId, now - 7 * 24 * 60 * 60 * 1000], 40,
        );
    }

    /** Get channel IDs eligible for background recovery. Old/unjoined channel
     * history must never repopulate the recovery queue: it creates a flood of
     * ChannelDifference requests and starves channels the account still uses. */
    public getTelegramChannelIdsWithMessages(ownerZaloId: string): string[] {
        return this.runReadPlan(this.getTelegramChannelIdsWithMessagesPlan(ownerZaloId));
    }

    /** getTelegramChannelIdsWithMessages in the read worker. */
    public getTelegramChannelIdsWithMessagesAsync(...args: Parameters<DatabaseService['getTelegramChannelIdsWithMessages']>): Promise<ReturnType<DatabaseService['getTelegramChannelIdsWithMessages']>> {
        return this.runReadPlanAsync(this.getTelegramChannelIdsWithMessagesPlan(...args), 'heavy');
    }

    private *getTelegramChannelIdsWithMessagesPlan(ownerZaloId: string): ReadPlan<ReturnType<DatabaseService['getTelegramChannelIdsWithMessages']>> {
        if (!this.initialized || !ownerZaloId) return [];
        // Start from the contacts table (small) and probe EXISTS in messages through idx_messages_channel,
        // instead of scanning all messages and then DISTINCT thread_id (slow when there are many messages).
        return (yield readAll(
            `SELECT contact.contact_id AS thread_id
             FROM contacts AS contact
             WHERE contact.owner_zalo_id = ? AND contact.channel = 'telegram_user'
               AND contact.telegram_membership_state = 'member'
               AND COALESCE(contact.telegram_state_updated_at, 0) > 0
               AND contact.contact_id LIKE '-100%'
               AND EXISTS (
                 SELECT 1 FROM messages AS m
                 WHERE m.owner_zalo_id = ? AND m.channel = 'telegram_user'
                   AND m.thread_id = contact.contact_id
                 LIMIT 1
               )
             UNION
             SELECT contact.contact_id AS thread_id
             FROM contacts AS contact
             INNER JOIN telegram_channel_pts AS cursor
               ON cursor.owner_zalo_id = contact.owner_zalo_id
              AND cursor.channel_id = contact.contact_id
             WHERE contact.owner_zalo_id = ? AND contact.channel = 'telegram_user'
               AND contact.telegram_membership_state = 'member'
               AND COALESCE(contact.telegram_state_updated_at, 0) > 0`,
            [ownerZaloId, ownerZaloId, ownerZaloId],
        )).map(r => r.thread_id);
    }


    // ─── Telegram Bot durable cursor ────────────────────────────────────────

    public getBotCursor(tokenHash: string): number {
        if (!this.initialized || !tokenHash) return 0;
        const row = this.queryOne<any>(
            `SELECT offset_value FROM telegram_bot_cursor WHERE bot_token_hash = ?`,
            [tokenHash]
        );
        return row?.offset_value ?? 0;
    }

    public setBotCursor(tokenHash: string, offset: number): void {
        if (!this.initialized || !tokenHash) return;
        const now = new Date().toISOString();
        this.run(`
            INSERT INTO telegram_bot_cursor (bot_token_hash, offset_value, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(bot_token_hash) DO UPDATE SET
                offset_value = excluded.offset_value,
                updated_at = excluded.updated_at
        `, [tokenHash, offset, now]);
    }

    public deleteBotCursor(tokenHash: string): void {
        if (!this.initialized || !tokenHash) return;
        this.run(`DELETE FROM telegram_bot_cursor WHERE bot_token_hash = ?`, [tokenHash]);
    }

    public saveAccount(account: Omit<Account, 'id'>): void {
        if (!this.initialized) return;
        this.assertAccountNotBeingDeleted(account.zalo_id);
        const normalizedPhone = this.normalizeAccountPhone(account.phone || '', (account as any).channel || CHANNEL.ZALO);
        // All channels: Zalo cookies, GramJS sessions, Telegram bot tokens (before, only the JSON-string values were encrypted)
        const cookiesToStore = this.encryptCookiesForStorage(account.cookies);

        // is_business not passed = unknown (e.g. a QR login saved the account before asking bizPkg) → keep the stored value,
        // a new account = 0. Before, the default 0 overwrote the flag of a Zalo Business account.
        const isBusiness = account.is_business ?? null;
        const channel = (account as any).channel || CHANNEL.ZALO;
        const username = (account as any).username || '';
        this.run(
            `INSERT INTO accounts (zalo_id, full_name, avatar_url, phone, username, is_business, imei, user_agent, cookies, is_active, created_at, channel)
             VALUES (?,?,?,?,?,COALESCE(?, 0),?,?,?,?,?,?)
             ON CONFLICT(zalo_id) DO UPDATE SET
               full_name=excluded.full_name,
               avatar_url=excluded.avatar_url,
               phone=excluded.phone,
               username=excluded.username,
               is_business=COALESCE(?, accounts.is_business),
               imei=excluded.imei,
               user_agent=excluded.user_agent,
               cookies=excluded.cookies,
               is_active=excluded.is_active,
               channel=excluded.channel,
               last_seen=datetime('now')`,
            [account.zalo_id, account.full_name, account.avatar_url, normalizedPhone, username, isBusiness, account.imei, account.user_agent, cookiesToStore, account.is_active, account.created_at, channel, isBusiness]
        );
    }

    /**
     * Channel of one account id. Zalo and Telegram accounts live in `accounts`; Facebook accounts live only in
     * `fb_accounts` (separate login flow), so a lookup limited to `accounts` would report them as Zalo.
     * '' = unknown (the caller keeps its own fallback).
     */
    public getAccountChannel(accountId: string): string {
        if (!this.initialized || !accountId) return '';
        try {
            const row = this.queryOne<{ channel?: string }>('SELECT channel FROM accounts WHERE zalo_id=?', [accountId]);
            if (row?.channel) return row.channel;
            if (this.queryOne<{ id?: string }>('SELECT id FROM fb_accounts WHERE id=?', [accountId])) return 'facebook';
        } catch (err: any) { Logger.warn(`[DB] getAccountChannel: ${err.message}`); }
        return '';
    }

    public getAccounts(): Account[] {
        if (!this.initialized) return [];
        const accounts = this.query<Account>('SELECT * FROM accounts WHERE is_active = 1 ORDER BY created_at');
        return accounts.map((acc) => ({ ...acc, cookies: this.decryptCookies(acc.cookies) }));
    }

    /** One active account. For work done per message or per file: getAccounts() reads and decrypts the login session of every account. */
    public getActiveAccount(zaloId: string): Account | undefined {
        if (!this.initialized || !zaloId) return undefined;
        const account = this.queryOne<Account>('SELECT * FROM accounts WHERE zalo_id = ? AND is_active = 1', [zaloId]);
        return account ? { ...account, cookies: this.decryptCookies(account.cookies) } : undefined;
    }

    /** Write the latest Zalo session of a connection (synced when the workspace changes), encrypted like saveAccount. */
    public updateAccountAuth(zaloId: string, cookies: string, imei: string, userAgent: string): void {
        this.run(
            `UPDATE accounts SET cookies = ?, imei = ?, user_agent = ? WHERE zalo_id = ?`,
            [this.encryptCookiesForStorage(cookies), imei, userAgent, zaloId],
        );
    }

    /**
     * Encrypts the login session before writing accounts.cookies with safeStorage: only this machine + this Windows account can decrypt it
     * (dev and the installed build share the userData %APPDATA%\Deplao folder, so they share the key). A value that is already encrypted (and can be decrypted) is kept
     * as is, not encrypted twice; safeStorage not ready → stored as is, encryptStoredCredentials encrypts it on the next DB open.
     */
    private encryptCookiesForStorage(value: string | null | undefined): string {
        const plain = value ?? '';
        if (!plain) return plain;
        try {
            if (!safeStorage.isEncryptionAvailable()) return plain;
            if (this.tryDecryptStored(plain) !== null) return plain;
            return safeStorage.encryptString(plain).toString('base64');
        } catch {
            return plain;
        }
    }

    /** Decrypt a safeStorage value (base64); null = not an encrypted value of this machine. */
    private tryDecryptStored(value: string): string | null {
        try {
            return safeStorage.decryptString(Buffer.from(value, 'base64'));
        } catch {
            return null;
        }
    }

    /**
     * Encrypts login sessions still stored raw in the DB: runs on every DB open (idempotent, only when safeStorage is ready):
     *  - accounts.cookies: Telegram sessions / bot tokens (not encrypted before), and Zalo cookies written raw (safeStorage not
     *    ready, synced when the workspace changes). Facebook rows: raw cookie copies from migration B3, read nowhere → deleted.
     *  - fb_accounts.cookie_encrypted (a wrong column name: the cookie is RAW, a fallback for when the safeStorage key changes): moved into secure
     *    storage (fb_cookie_<id>, encrypted) if there is no readable copy yet, then deleted; a removed account (accounts.is_active = 0) is just deleted.
     */
    private encryptStoredCredentials(): void {
        try {
            if (!safeStorage.isEncryptionAvailable()) return;
        } catch {
            return;
        }
        let encrypted = 0;
        let cleared = 0;
        try {
            const rows = this.query<{ zalo_id: string; cookies: string; channel: string | null }>(
                `SELECT zalo_id, cookies, channel FROM accounts WHERE cookies IS NOT NULL AND cookies <> ''`,
            );
            for (const row of rows) {
                if (row.channel === 'facebook') {
                    this.run(`UPDATE accounts SET cookies = '' WHERE zalo_id = ?`, [row.zalo_id]);
                    cleared++;
                    continue;
                }
                const stored = this.encryptCookiesForStorage(row.cookies);
                if (stored !== row.cookies) {
                    this.run(`UPDATE accounts SET cookies = ? WHERE zalo_id = ?`, [stored, row.zalo_id]);
                    encrypted++;
                }
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] encryptStoredCredentials (accounts): ${err.message}`);
        }
        try {
            const fbRows = this.query<{ id: string; facebook_id: string | null; cookie_encrypted: string }>(
                `SELECT id, facebook_id, cookie_encrypted FROM fb_accounts WHERE cookie_encrypted IS NOT NULL AND cookie_encrypted <> ''`,
            );
            if (fbRows.length) {
                // Lazy require: SecureSettingsService import DatabaseService
                const { secureGet, secureSet } = require('../secure/SecureSettingsService');
                for (const fb of fbRows) {
                    const unified = fb.facebook_id
                        ? this.queryOne<{ is_active: number }>('SELECT is_active FROM accounts WHERE zalo_id = ?', [fb.facebook_id])
                        : undefined;
                    if (unified && Number(unified.is_active) === 0) {
                        this.clearFBAccountSession(fb.id);
                        cleared++;
                        continue;
                    }
                    const key = `fb_cookie_${fb.id}`;
                    if (!secureGet(key)) {
                        secureSet(key, fb.cookie_encrypted);
                        if (secureGet(key) !== fb.cookie_encrypted) continue; // cannot store the encrypted copy → keep the raw fallback
                    }
                    this.run(`UPDATE fb_accounts SET cookie_encrypted = '' WHERE id = ?`, [fb.id]);
                    cleared++;
                }
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] encryptStoredCredentials (fb_accounts): ${err.message}`);
        }
        if (encrypted || cleared) {
            Logger.log(`[DatabaseService] Credentials at rest: encrypted ${encrypted} session(s), removed ${cleared} raw cookie copy(ies)`);
        }
    }

    public deleteAccount(zaloId: string): void {
        this.run('UPDATE accounts SET is_active = 0 WHERE zalo_id = ?', [zaloId]);
    }

    /**
     * The "My Documents" conversation of a Zalo account already in the DB: the Zalo profile returns the private folder image
     * (`zds_cic_my_documents_*`). Used when `send2me_id` is not known yet (not connected from this version) and to cross-check.
     */
    public findMyDocumentsContactId(ownerZaloId: string): string {
        if (!this.initialized || !ownerZaloId) return '';
        const row = this.queryOne<{ contact_id: string }>(
            `SELECT contact_id FROM contacts
             WHERE owner_zalo_id = ? AND avatar_url LIKE '%zds_cic_my_documents%'
             ORDER BY COALESCE(last_message_time, 0) DESC LIMIT 1`,
            [ownerZaloId],
        );
        return row?.contact_id ? String(row.contact_id) : '';
    }

    /** My Documents conversation ID of an account (read from getAccounts): the saved send2me_id; if none yet, find it by the image. */
    public resolveMyDocumentsId(account: { zalo_id: string; channel?: string | null; send2me_id?: string | null }): string {
        if (!account?.zalo_id || (account.channel && account.channel !== 'zalo')) return '';
        if (account.send2me_id) return String(account.send2me_id);
        try { return this.findMyDocumentsContactId(account.zalo_id); } catch { return ''; }
    }

    /** resolveMyDocumentsId by zalo_id (SELECT * - no error on a DB without the send2me_id column). */
    public getMyDocumentsId(zaloId: string): string {
        if (!this.initialized || !zaloId) return '';
        try {
            const acc = this.queryOne<any>('SELECT * FROM accounts WHERE zalo_id = ?', [zaloId]);
            return acc ? this.resolveMyDocumentsId(acc) : '';
        } catch {
            return '';
        }
    }

    /** Save the My Documents conversation ID of a Zalo account (only writes when it changes). */
    public setAccountSend2MeId(zaloId: string, send2meId: string): void {
        if (!this.initialized || !zaloId || !send2meId) return;
        this.run(
            `UPDATE accounts SET send2me_id = ? WHERE zalo_id = ? AND COALESCE(send2me_id, '') != ?`,
            [send2meId, zaloId, send2meId],
        );
    }

    /**
     * Deletes the account COMPLETELY along with all its related data (hard delete), every channel.
     * Call disconnect first, so the listeners / connections get cleaned up.
     * The rows go in short slices with the event loop free in between (purge/messagePurge.ts): a single DELETE per table froze the app for minutes on an
     * account with a lot of messages. The account leaves the list at once; closing the app half way → the rest is deleted after the next start.
     * `onProgress`: 0-100 of the rows. Rejects when the DB refuses (disk full…): what is left is tried again later by itself.
     */
    public deleteAccountData(zaloId: string, onProgress?: (percent: number) => void): Promise<void> {
        if (!this.initialized || !zaloId) return Promise.resolve();
        const target = conn();
        Logger.log(`[DatabaseService] Permanently deleting all data for account: ${zaloId}`);
        target.prepare('UPDATE accounts SET is_active = 0 WHERE zalo_id = ?').run(zaloId);
        addAccountPurgeJob(target, zaloId);
        return this.finishAccountDelete(target, zaloId, WAITING_PACE, onProgress);
    }

    /** Accounts being deleted right now: a second request waits for the first. */
    private readonly accountDeletes = new Map<string, Promise<void>>();

    private finishAccountDelete(target: BetterSqlite3.Database, zaloId: string, pace: PurgePace, onProgress?: (percent: number) => void): Promise<void> {
        const running = this.accountDeletes.get(zaloId);
        if (running) return running;
        const work = this.deleteAccountRows(target, zaloId, pace, onProgress).finally(() => {
            this.accountDeletes.delete(zaloId);
        });
        this.accountDeletes.set(zaloId, work);
        return work;
    }

    private async deleteAccountRows(target: BetterSqlite3.Database, zaloId: string, pace: PurgePace, onProgress?: (percent: number) => void): Promise<void> {
        const deps = this.purgeDeps(target, pace === WAITING_PACE);
        const slices = accountSlices(target, zaloId);
        // Workflows - page_ids is a comma-separated list of account IDs. Attached only to this account → the whole workflow goes
        let onlyHere: string[] = [];
        try {
            onlyHere = (target.prepare('SELECT id, page_ids FROM workflows WHERE page_ids LIKE ?').all(`%${zaloId}%`) as Array<{ id: string; page_ids: string }>)
                .filter((wf) => (wf.page_ids || '').split(',').filter(Boolean).length <= 1).map((wf) => wf.id);
        } catch { /* workflows table may not have page_ids column on very old DBs */ }
        for (const id of onlyHere) {
            const del = target.prepare('DELETE FROM workflow_run_logs WHERE rowid IN (SELECT rowid FROM workflow_run_logs WHERE workflow_id = ? LIMIT ?)');
            slices.push({ table: 'workflow_run_logs', run: (limit) => Number(del.run(id, limit).changes) || 0 });
        }

        // The messages are nearly all of the work: the rest moves the progress a little at the end
        const messages = onProgress ? await this.countMessagesOf(target, zaloId) : 0;
        let deleted = 0;
        let shown = -1;
        const report = (percent: number) => {
            if (percent === shown) return;
            shown = percent;
            try { onProgress?.(percent); } catch { /* the window is gone */ }
        };
        const started = Date.now();
        for (const { table, run, readAhead } of slices) {
            const res = await runSlices(deps, run, pace, (rows) => {
                deleted += rows;
                if (messages) report(Math.min(99, Math.floor((deleted / (messages * 1.05)) * 100)));
            }, readAhead);
            if (res === 'stopped') {
                Logger.warn(`[DatabaseService] Deleting account ${zaloId} stopped at ${table} (the DB was closed): goes on when it opens again`);
                return;
            }
        }
        target.transaction(() => this.deleteAccountLastRows(target, zaloId, onlyHere))();
        report(100);
        Logger.log(`[DatabaseService] Deleted all data for account: ${zaloId} (${deleted} rows, ${Math.round((Date.now() - started) / 1000)} s)`);
    }

    /** The last, small part of deleteAccountData, all or nothing: workflows, settings, the account itself. */
    private deleteAccountLastRows(target: BetterSqlite3.Database, zaloId: string, workflowsOnlyHere: string[]): void {
        const run = (sql: string, ...params: any[]) => target.prepare(sql).run(...params);
        for (const id of workflowsOnlyHere) run('DELETE FROM workflows WHERE id = ?', id);
        try {
            // Attached to several accounts → only this account leaves page_ids
            const shared = target.prepare('SELECT id, page_ids FROM workflows WHERE page_ids LIKE ?').all(`%${zaloId}%`) as Array<{ id: string; page_ids: string }>;
            for (const wf of shared) {
                run('UPDATE workflows SET page_ids = ? WHERE id = ?', (wf.page_ids || '').split(',').filter(id => id && id !== zaloId).join(','), wf.id);
            }
        } catch { /* workflows table may not have page_ids column on very old DBs */ }

        // Integrations, AI assistant data: no owner_zalo_id, skipped (not tied to one specific account)

        // Notification settings + media auto-delete config
        run('DELETE FROM app_settings WHERE key LIKE ?', `notif_${zaloId}%`);
        run('DELETE FROM app_settings WHERE key = ?', `media_auto_delete_${zaloId}`);
        // Until when the account received messages (services/zalo/zaloOfflineGaps)
        run('DELETE FROM app_settings WHERE key = ?', `zalo_live_mark:${zaloId}`);
        // Last read of a Telegram bot's command menu (services/telegram/bot/telegramBotMenu)
        run('DELETE FROM app_settings WHERE key = ?', `tgbot_menu_${zaloId}`);

        // Last: hard-delete the account
        run('DELETE FROM fb_accounts WHERE facebook_id = ?', zaloId);
        run('DELETE FROM accounts WHERE zalo_id = ?', zaloId);
        removeAccountPurgeJob(target, zaloId);
    }

    /** Number of messages of an account, counted in the read worker (0 = not known). */
    private async countMessagesOf(target: BetterSqlite3.Database, zaloId: string): Promise<number> {
        if (target !== currentDb()) return 0;
        const row = await this.queryOneAsync<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE owner_zalo_id = ?', [zaloId], 'heavy').catch(() => undefined);
        return Number(row?.n) || 0;
    }

    /** true = the data of this account is still being deleted (deleteAccountData). */
    public isAccountBeingDeleted(zaloId: string): boolean {
        if (!this.initialized || !zaloId) return false;
        return readAccountPurgeJobs(conn()).includes(String(zaloId));
    }

    /** Signing in again while the old data is being deleted would lose part of the new data: refused until the delete is through. */
    public assertAccountNotBeingDeleted(zaloId: string): void {
        if (this.isAccountBeingDeleted(zaloId)) {
            throw new Error(tr('Dữ liệu cũ của tài khoản này đang được xoá. Đợi xoá xong rồi đăng nhập lại.'));
        }
    }

    // ─── Deletes that go on in the background (purge/messagePurge.ts) ─────

    /** Per DB: `owner|thread` → highest id of the messages being deleted: a conversation that comes back meanwhile does not show them. */
    private readonly deletedUpTo = new WeakMap<BetterSqlite3.Database, Map<string, number>>();
    private readonly pendingDeletesRunning = new WeakSet<BetterSqlite3.Database>();

    private hideDeletedMessages(target: BetterSqlite3.Database, jobs: MessagePurgeJob[]): void {
        this.deletedUpTo.set(target, new Map(jobs.map((job) => [`${job.owner}|${job.thread}`, job.upTo])));
    }

    /** ' AND id > n' while old messages of this conversation are still being deleted, '' otherwise. */
    private notBeingDeletedSql(ownerZaloId: string, threadId: string): string {
        const target = currentDb();
        const upTo = target ? this.deletedUpTo.get(target)?.get(`${ownerZaloId}|${threadId}`) : undefined;
        return upTo ? ` AND id > ${Math.floor(upTo)}` : '';
    }

    private purgeDeps(target: BetterSqlite3.Database, waiting: boolean): PurgeRunDeps {
        let heldSince = 0;
        let slices = 0;
        const dbPath = target === uiDb ? uiDbPath : target === _cachedSecondaryDb && _cachedSecondaryPath ? _cachedSecondaryPath : mainDbPath;
        const alive = () => (this.isOpenDb(target) ? target : null);
        const sleep = (ms: number) => new Promise<void>((resolve) => { const t = setTimeout(resolve, ms); (t as any).unref?.(); });
        return {
            conn: alive,
            sleep,
            now: () => Date.now(),
            readAhead: (sql, params) => new Promise<void>((resolve) => {
                const giveUp = setTimeout(resolve, DELETE_READ_AHEAD_MAX_MS);
                (giveUp as any).unref?.();
                const done = () => { clearTimeout(giveUp); resolve(); };
                dbReads.run({ op: 'get', dbPath, sql, params }, 'heavy').then(done, done);
            }),
            settle: async () => {
                // Every slice leaves a segment in the search index
                if (++slices % 4 === 0) mergeIfNeeded(target);
                for (let tries = 1; tries <= 20 && alive(); tries++) {
                    const walBytes = await fs.promises.stat(`${dbPath}-wal`).then((st) => st.size, () => 0);
                    if (walBytes <= DELETE_MAX_WAL_BYTES || !walCheckpoints.isHandedOff(dbPath)) return;
                    if (await walCheckpoints.checkpointNow(dbPath)) return;
                    // A long read still needs the old pages, or the disk is very busy
                    await sleep(Math.min(5_000, tries * 500));
                }
            },
            holdMs: () => {
                if (this.systemAsleep) return 30_000;
                const left = waiting ? 0 : ioPressureRemainingMs();
                if (left <= 0) { heldSince = 0; return 0; }
                const at = Date.now();
                if (!heldSince) heldSince = at;
                if (at - heldSince >= DELETE_MAX_HOLD_MS) { heldSince = at; return 0; }
                return Math.min(left, 5_000);
            },
        };
    }

    /** A DB opens: deletes the last run did not finish. Their messages stay hidden, the rest goes once the app has settled. */
    private resumePendingDeletes(target: BetterSqlite3.Database | null): void {
        if (!target) return;
        try {
            const jobs = readMessagePurgeJobs(target);
            this.hideDeletedMessages(target, jobs);
            // Read now: a copy made later belongs to no account either until it is complete
            const campaigns = (target.prepare("SELECT id FROM crm_campaigns WHERE owner_zalo_id = ''").all() as Array<{ id: number }>).map((row) => Number(row.id));
            if (!jobs.length && !campaigns.length && !readAccountPurgeJobs(target).length) return;
            whenStartupSettled(() => {
                const start = setTimeout(async () => {
                    for (const id of campaigns) await this.removeOwnerlessCampaign(target, id);
                    await this.runPendingDeletes(target);
                }, DELETE_RESUME_DELAY_MS);
                (start as any).unref?.();
            });
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Pending deletes not read: ${err?.message || err}`);
        }
    }

    /** Repairs old rows once per DB file, marked in app_settings. For migrate(): getSetting does not answer that early. */
    private oncePerDb(key: string, repair: () => void): void {
        if (this.queryOne('SELECT 1 AS x FROM app_settings WHERE key = ?', [key])) return;
        repair();
        this.run(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, 'done', datetime('now')) ON CONFLICT(key) DO NOTHING`, [key]);
    }

    /**
     * "Not a bot" and "no main app" (0) of a Telegram conversation hold for one run of the app: NULL makes the next start ask Telegram again. Done once the
     * app has settled, not while the DB opens: it reads every Telegram conversation.
     */
    private forgetTelegramBotChecks(target: BetterSqlite3.Database): void {
        whenStartupSettled(() => {
            const start = setTimeout(() => {
                const slice = (limit: number) => Number(target.prepare(TELEGRAM_BOT_CHECKS_SQL).run(limit).changes) || 0;
                runSlices(this.purgeDeps(target, false), slice, BACKGROUND_PACE, undefined, [TELEGRAM_BOT_CHECKS_READ_AHEAD_SQL])
                    .catch((err: any) => Logger.warn(`[DatabaseService] Telegram bot checks not reset: ${err?.message || err}`));
            }, DELETE_RESUME_DELAY_MS);
            (start as any).unref?.();
        });
    }

    /**
     * Deletes rows nobody looks at any more (the run logs of a deleted workflow, finished entries of a queue). `sql` ends with `LIMIT ?`: the first
     * slice runs at once (nearly always that is all of it), the rest follows in short slices. Closing the app in between leaves the rest behind.
     */
    private deleteInBackground(sql: string, params: unknown[], span: number): void {
        void this.deleteInSlices({ sql }, params, { span })
            .catch((err: any) => Logger.warn(`[DatabaseService] Background delete stopped: ${err?.message || err}`));
    }

    /**
     * Deletes the rows of `rows` in short slices, the first one at once (nearly always that is all of it). false = the DB was closed before the last one:
     * the rest stays behind. `waiting`: somebody waits for the end.
     */
    private async deleteInSlices(
        rows: ChildRows, params: unknown[], opts: { span: number; waiting?: boolean; target?: BetterSqlite3.Database },
    ): Promise<boolean> {
        const target = opts.target ?? conn();
        const slice = (limit: number) => Number(target.prepare(rows.sql).run(...params, limit).changes) || 0;
        if (slice(opts.span) < opts.span) return true;
        const pace = { ...(opts.waiting ? WAITING_PACE : BACKGROUND_PACE), span: opts.span };
        const readAhead: [string, ...unknown[]] | undefined = rows.readAhead ? [rows.readAhead, ...params] : undefined;
        return (await runSlices(this.purgeDeps(target, !!opts.waiting), slice, pace, undefined, readAhead)) === 'done';
    }

    /**
     * Writes `count` rows in short transactions with the event loop free in between, the first one at once (nearly always that is all of it).
     * `write(from, to)` writes the rows from `from` up to `to`. Rejects when a slice fails (the ones before it stay) or the workspace was switched.
     */
    private async writeInSlices(count: number, write: (from: number, to: number) => void): Promise<void> {
        const target = conn();
        const deps = this.purgeDeps(target, true);
        let from = 0;
        const slice = (limit: number) => {
            const start = from;
            const end = Math.min(count, start + limit);
            if (end > start) this.transaction(() => write(start, end));
            from = end;
            return end - start;
        };
        if (slice(WRITE_SLICE_ROWS) < WRITE_SLICE_ROWS || from >= count) return;
        // The old DB can stay open after a switch (a remote workspace is shown next to it): `write` would go to the new one
        const sameDb = () => (currentDb() === target ? deps.conn() : null);
        if (await runSlices({ ...deps, conn: sameDb }, slice, { ...WAITING_PACE, span: WRITE_SLICE_ROWS }) === 'stopped') throw this.switchedMidway();
    }

    private switchedMidway(): Error {
        return new Error(tr('Vừa đổi workspace nên chưa lưu hết. Mở lại workspace cũ rồi thử lại.'));
    }

    /** After an await: what was read belongs to the DB file `dbPath`, it must not be written into another one. */
    private mustStillBeOn(dbPath: string): void {
        if (!samePath(this.getDbPath(), dbPath)) throw this.switchedMidway();
    }

    private readonly turns = new Map<string, Promise<unknown>>();

    /** Jobs with the same key run one after the other: they read first and write in slices later, the next one has to see all of it. */
    private inTurn<T>(key: string, job: () => Promise<T>): Promise<T> {
        const before = this.turns.get(key);
        const mine = before ? before.then(job) : job();
        const over = mine.then(() => undefined, () => undefined);
        this.turns.set(key, over);
        void over.then(() => { if (this.turns.get(key) === over) this.turns.delete(key); });
        return mine;
    }

    private async runPendingDeletes(target: BetterSqlite3.Database): Promise<void> {
        if (this.pendingDeletesRunning.has(target)) return;
        this.pendingDeletesRunning.add(target);
        const started = Date.now();
        try {
            for (;;) {
                const { result, deleted } = await runMessagePurge(this.purgeDeps(target, false));
                if (result === 'stopped') return;
                this.hideDeletedMessages(target, readMessagePurgeJobs(target));
                if (deleted) Logger.log(`[DatabaseService] Finished deleting conversations in the background: ${deleted} messages, ${Math.round((Date.now() - started) / 1000)} s`);
                const owner = readAccountPurgeJobs(target).find((id) => !this.accountDeletes.has(id));
                if (!owner) {
                    if (result === 'idle') return;
                    continue;
                }
                await this.finishAccountDelete(target, owner, BACKGROUND_PACE);
                if (!this.purgeDeps(target, false).conn()) return;
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Background delete failed, trying again later: ${err?.message || err}`);
            const retry = setTimeout(() => { if (this.purgeDeps(target, false).conn()) void this.runPendingDeletes(target); }, DELETE_RETRY_MS);
            (retry as any).unref?.();
        } finally {
            this.pendingDeletesRunning.delete(target);
        }
    }

    /**
     * Gets the auto-delete media settings for the account
     */
    public getMediaAutoDeleteConfig(zaloId: string): { enabled: boolean; days: number } | null {
        if (!this.initialized) return null;
        const val = this.getSetting(`media_auto_delete_${zaloId}`);
        if (!val) return null;
        try {
            return JSON.parse(val) as { enabled: boolean; days: number };
        } catch {
            return null;
        }
    }

    /**
     * Saves the auto-delete media settings for the account
     */
    public setMediaAutoDeleteConfig(zaloId: string, config: { enabled: boolean; days: number }): void {
        if (!this.initialized) return;
        this.setSetting(`media_auto_delete_${zaloId}`, JSON.stringify(config));
    }

    public updateAccountLastSeen(zaloId: string): void {
        this.run('UPDATE accounts SET last_seen = datetime(\'now\') WHERE zalo_id = ?', [zaloId]);
    }

    /** Update the phone number of the account */
    public updateAccountPhone(zaloId: string, phone: string): void {
        if (!this.initialized) return;
        this.run('UPDATE accounts SET phone = ? WHERE zalo_id = ?', [this.normalizeAccountPhone(phone, this.getAccountChannel(zaloId)), zaloId]);
    }

    /**
     * Updates the profile info: phone + is_business + avatar_url + full_name.
     * An empty phone / null isBusiness = keep the stored value (when Zalo returns less data, the phone or the Business flag is not erased).
     */
    public updateAccountInfo(zaloId: string, phone: string, isBusiness: number | null, avatarUrl?: string, fullName?: string): void {
        if (!this.initialized) return;
        const fields: string[] = [];
        const values: any[] = [];
        const normalizedPhone = this.normalizeAccountPhone(phone, this.getAccountChannel(zaloId));
        if (normalizedPhone) {
            fields.push('phone = ?');
            values.push(normalizedPhone);
        }
        if (isBusiness === 0 || isBusiness === 1) {
            fields.push('is_business = ?');
            values.push(isBusiness);
        }
        if (avatarUrl !== undefined) {
            fields.push('avatar_url = ?');
            values.push(avatarUrl);
        }
        if (fullName !== undefined) {
            fields.push('full_name = ?');
            values.push(fullName);
        }
        if (!fields.length) return;
        values.push(zaloId);
        this.run(
            `UPDATE accounts SET ${fields.join(', ')} WHERE zalo_id = ?`,
            values
        );
    }

    /** Writes the account's Zalo Business flag (0 / 1); true when the value really changed (to notify the UI). */
    public setAccountBusiness(zaloId: string, isBusiness: 0 | 1): boolean {
        if (!this.initialized) return false;
        const row = this.queryOne<{ is_business: number | null }>('SELECT is_business FROM accounts WHERE zalo_id = ?', [zaloId]);
        if (!row || Number(row.is_business || 0) === isBusiness) return false;
        this.run('UPDATE accounts SET is_business = ? WHERE zalo_id = ?', [isBusiness, zaloId]);
        return true;
    }

    /** Check whether the account already exists in the DB */
    public hasAccount(zaloId: string): boolean {
        if (!this.initialized) return false;
        return !!this.queryOne<any>('SELECT id FROM accounts WHERE zalo_id = ?', [zaloId]);
    }

    /** Marks the listener status (1 = active, 0 = dead/failed) */
    public setListenerActive(zaloId: string, active: boolean): void {
        this.run('UPDATE accounts SET listener_active = ? WHERE zalo_id = ?', [active ? 1 : 0, zaloId]);
    }

    // ─── Proxy CRUD ───────────────────────────────────────────────────────────

    /** Saves a new proxy, returns its id */
    public saveProxy(proxy: { name: string; type: string; host: string; port: number; username?: string; password?: string }): number {
        const now = Date.now();
        const result = conn().prepare(
            `INSERT INTO proxies (name, type, host, port, username, password, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(proxy.name, proxy.type, proxy.host, proxy.port, proxy.username || '', proxy.password || '', now, now);
        return result.lastInsertRowid as number;
    }

    /** Updates a proxy by id */
    public updateProxy(id: number, proxy: { name?: string; type?: string; host?: string; port?: number; username?: string; password?: string }): void {
        const now = Date.now();
        const sets: string[] = [];
        const vals: any[] = [];
        if (proxy.name !== undefined) { sets.push('name = ?'); vals.push(proxy.name); }
        if (proxy.type !== undefined) { sets.push('type = ?'); vals.push(proxy.type); }
        if (proxy.host !== undefined) { sets.push('host = ?'); vals.push(proxy.host); }
        if (proxy.port !== undefined) { sets.push('port = ?'); vals.push(proxy.port); }
        if (proxy.username !== undefined) { sets.push('username = ?'); vals.push(proxy.username); }
        if (proxy.password !== undefined) { sets.push('password = ?'); vals.push(proxy.password); }
        if (sets.length === 0) return;
        sets.push('updated_at = ?'); vals.push(now);
        vals.push(id);
        conn().prepare(`UPDATE proxies SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    }

    /** Deletes a proxy and removes it from every account using it */
    public deleteProxy(id: number): void {
        conn().prepare(`UPDATE accounts SET proxy_id = NULL WHERE proxy_id = ?`).run(id);
        conn().prepare(`DELETE FROM proxies WHERE id = ?`).run(id);
    }

    /** Gets the list of proxies with the number of accounts using them */
    public getProxies(): any[] {
        return this.query<any>(
            `SELECT p.*, COUNT(a.id) as account_count
             FROM proxies p
             LEFT JOIN accounts a ON a.proxy_id = p.id AND a.is_active = 1
             GROUP BY p.id
             ORDER BY p.created_at DESC`
        );
    }

    /** Gets a proxy by id */
    public getProxyById(id: number): any | null {
        return this.queryOne<any>('SELECT * FROM proxies WHERE id = ?', [id]) || null;
    }

    /** Attaches / detaches a proxy for an account */
    public setAccountProxy(zaloId: string, proxyId: number | null): void {
        this.run('UPDATE accounts SET proxy_id = ? WHERE zalo_id = ?', [proxyId, zaloId]);
    }

    /** Gets the proxy attached to the account (null if none) */
    public getAccountProxy(zaloId: string): any | null {
        return this.queryOne<any>(
            `SELECT p.* FROM proxies p
             INNER JOIN accounts a ON a.proxy_id = p.id
             WHERE a.zalo_id = ?`,
            [zaloId]
        ) || null;
    }

    /** Decrypts accounts.cookies read directly with SQL (getAccounts already decrypts). */
    public decryptCookies(encrypted: string): string {
        // Fast-path: empty → nothing to decrypt (e.g., Facebook accounts in unified table)
        if (!encrypted) return encrypted;
        // Fast-path: already plain JSON (saved before encryption was added, or safeStorage was unavailable)
        const trimmed = encrypted.trimStart();
        if (trimmed.startsWith('[') || trimmed.startsWith('{')) return encrypted;
        // Fast-path: Telegram bot token format (digits:alphanumeric, e.g., "123456:ABC-DEF1234...")
        if (/^\d+:[A-Za-z0-9_-]+$/.test(trimmed)) return encrypted;

        // Try safeStorage decryption — works for Zalo cookies encrypted by safeStorage (any prefix).
        // GramJS sessions (base64 of JSON) are NOT encrypted, so safeStorage.decryptString will
        // throw → we catch and return as-is.
        try {
            if (safeStorage.isEncryptionAvailable()) {
                const decrypted = safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
                // Sanity check for JSON cookies (Zalo/FB): must be parseable JSON
                if (decrypted.startsWith('[') || decrypted.startsWith('{')) {
                    JSON.parse(decrypted);
                }
                return decrypted;
            } else {
                Logger.warn('[DatabaseService] decryptCookies: safeStorage not available, returning raw value');
            }
        } catch (err: any) {
            // safeStorage failed: could be GramJS session (not encrypted), DPAPI mismatch, or corrupted data.
            // Return as-is — GramJS sessions work as plain base64; encrypted Zalo cookies will fail downstream
            // and user will see "connect_failed" (must re-login).
        }
        return encrypted;
    }

    // ─── Message Operations ───────────────────────────────────────────────

    /** Check if a message already exists in DB (by msg_id) - used to skip duplicate broadcasts */
    public hasMessage(ownerZaloId: string, msgId: string): boolean {
        if (!this.initialized || !msgId) return false;
        try {
            const rows = this.query<any>(
                'SELECT 1 FROM messages WHERE owner_zalo_id = ? AND msg_id = ? LIMIT 1',
                [ownerZaloId, msgId]
            );
            return rows.length > 0;
        } catch {
            return false;
        }
    }

    public async saveMessage(ownerZaloId: string, rawMessage: any): Promise<void> {
        if (!this.initialized) return;
        try {
            // zca-js has already computed isSelf and threadId correctly:
            // - isSelf = true when uidFrom == "0" (sent by me, selfListen)
            // - threadId = data.idTo (if I sent it) or data.uidFrom (received from someone else)
            const isSent: boolean = rawMessage.isSelf === true;
            const threadId: string = rawMessage.threadId || '';

            // DEBUG: log all raw fields to detect errors
            Logger.log(`[DB.saveMessage] 📩 raw: isSelf=${rawMessage.isSelf} | type=${rawMessage.type} | threadId="${rawMessage.threadId}" | computed isSent=${isSent} | computed threadId="${threadId}" | data.uidFrom="${rawMessage.data?.uidFrom}" | data.idTo="${rawMessage.data?.idTo}" | data.msgId="${rawMessage.data?.msgId}" | top_keys=[${Object.keys(rawMessage).join(',')}]`);

            const row = this.buildZaloMessageRow(ownerZaloId, rawMessage);
            // Guard: skip if threadId is invalid
            if (!row) {
                Logger.warn(`[DB.saveMessage] ⚠️ SKIPPED - invalid threadId="${threadId}". rawMessage.isSelf=${rawMessage.isSelf}, rawMessage.threadId=${rawMessage.threadId}. Có thể main process chưa được rebuild với code mới!`);
                return;
            }

            // This message was synced from the phone earlier with a temporary id (mb_/cli_: the phone has no real id for a message
            // sent from another device) → change that row to the real id instead of adding a second copy
            if (!this.upgradeSyntheticZaloRow(ownerZaloId, row)) {
                this.run(
                    `INSERT OR IGNORE INTO messages
                     (msg_id, cli_msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent, attachments, local_paths, status, quote_data)
                     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                    row.params
                );
            }
            // Zalo message with an auto-delete time (ms) → saved to show the countdown; Deplao does not delete messages by TTL
            const ttl = Number(rawMessage?.data?.ttl) || 0;
            if (ttl > 0) this.setMessageTtl(ownerZaloId, String(row.params[0]), ttl);

            this.updateContactLastMessage(
                ownerZaloId, row.threadId,
                row.isGroup ? 1 : 0,
                row.content,
                row.msgType,
                row.timestamp,
                !row.isSent
            );
        } catch (err: any) {
            Logger.error(`[DatabaseService] saveMessage error: ${err.message}`);
        }
    }

    /**
     * Maps 1 zca-js message (UserMessage/GroupMessage) → the INSERT parameters of the messages table.
     * Shared by saveMessage (realtime) and saveHistoryMessagesBulk (sync from phone).
     * Returns null if threadId is invalid.
     */
    private buildZaloMessageRow(ownerZaloId: string, rawMessage: any): {
        threadId: string; isGroup: boolean; isSent: boolean;
        content: string; msgType: string; timestamp: number; params: any[];
    } | null {
        const isGroup = rawMessage.type === 1;
        const isSent: boolean = rawMessage.isSelf === true;
        const threadId: string = rawMessage.threadId || '';
        if (!threadId || threadId === 'undefined') return null;

        // JPEG XL image (newer Zalo phone builds) → save the URL of the JPG version (already done in EventBroadcaster for realtime messages;
        // here to cover messages synced from the phone / direct save paths too).
        const contentRaw = normalizeZaloPhotoContent(rawMessage.data?.content);
        // typeof null === 'object' in JS - check null/undefined before checking typeof object
        const content = contentRaw == null
            ? String(rawMessage.data?.message || '')
            : typeof contentRaw === 'object'
                ? JSON.stringify(contentRaw)
                : String(contentRaw || rawMessage.data?.message || '');

        // All metadata is in rawMessage.data (not at the top level)
        const msgId = rawMessage.data?.msgId || String(Date.now());
        const cliMsgId = rawMessage.data?.cliMsgId || null;
        const uidFrom = rawMessage.data?.uidFrom || ownerZaloId;
        const msgType = rawMessage.data?.msgType || 'text';
        // data.ts is the timestamp string in ms from the server
        const timestamp = parseInt(rawMessage.data?.ts) || Date.now();

        // Quote - saved if present
        let quoteData: string | null = null;
        const rawQuote = rawMessage.data?.quote;
        if (rawQuote && rawQuote.globalMsgId) {
            const quoteImageUrl = toZaloJpgUrl(this.extractImageUrlFromQuote(rawQuote));
            // TQuote has no msgType - only cliMsgType (number), needs converting to a string
            const quoteMsgType = DatabaseService.clientMsgTypeToMsgType(rawQuote.cliMsgType ?? 0);
            quoteData = JSON.stringify({
                msg: rawQuote.msg ?? '',
                fromD: rawQuote.fromD || '',
                attach: normalizeZaloPhotoContent(rawQuote.attach ?? ''),
                msgType: quoteMsgType,
                msgId: String(rawQuote.globalMsgId),
                cliMsgId: String(rawQuote.cliMsgId ?? ''),
                ownerId: String(rawQuote.ownerId ?? ''),
                imageUrl: quoteImageUrl,
            });
        }

        const rawAttachments = Array.isArray(rawMessage.data?.attachments)
            ? rawMessage.data.attachments
            : [];
        const rawMentions = Array.isArray(rawMessage.data?.mentions)
            ? rawMessage.data.mentions
            : [];
        // Zalo supplies authoritative uid/position/length data for group
        // mentions. Keep it with the message so every bubble type can use
        // the same renderer instead of guessing from visible names.
        const mentionAttachments = rawMentions
            .map((mention: any) => ({
                type: 'zalo_mention',
                offset: Math.max(0, Number(mention?.pos || 0)),
                length: Math.max(0, Number(mention?.len || 0)),
                user_id: String(mention?.uid || ''),
                kind: String(mention?.uid || '') === '-1' || Number(mention?.type) === 1 ? 'all' : 'user',
            }))
            .filter((mention: any) => mention.user_id && mention.length > 0);

        return {
            threadId, isGroup, isSent, content, msgType, timestamp,
            params: [
                msgId,
                cliMsgId,
                ownerZaloId,
                threadId,
                isGroup ? 1 : 0,
                String(uidFrom),
                content,
                msgType,
                timestamp,
                isSent ? 1 : 0,
                JSON.stringify([...rawAttachments, ...mentionAttachments]),
                '{}',
                'received',
                quoteData,
            ],
        };
    }

    /** Temporary id of a Zalo message without a real id: `mb_<cliMsgId>` (synced from phone), `cli_<cliMsgId>` (old imported copy). */
    public static isSyntheticZaloMsgId(msgId: unknown): boolean {
        return /^(mb|cli)_/.test(String(msgId || ''));
    }

    /**
     * The same Zalo message = same account + conversation + sender + cliMsgId (the sender's id, in milliseconds). The phone
     * does not store a real id (GlbMsgId = 0) for messages I sent from another device (Deplao / Zalo PC) → the synced copy carries the temporary id `mb_…`
     * and before this was added as a second copy (a customer reported: syncing today's messages duplicated the sent messages).
     */
    private findZaloRowByCli(
        ownerZaloId: string, threadId: string, senderId: string, cliMsgId: unknown,
    ): { id: number; msg_id: string; content: string } | undefined {
        const cli = String(cliMsgId || '');
        if (!cli) return undefined;
        // Called for every incoming Zalo message → statement prepared once per DB connection (db changes when viewing the Boss DB / a workspace).
        // Filter only by (owner, cli_msg_id) so SQLite always uses idx_messages_cli (a few rows); adding thread_id to the WHERE sometimes makes
        // it pick idx_messages_thread_cursor and scan the whole conversation history (measured on the real DB: tens of seconds per query)
        let stmt = zaloCliLookupStatements.get(conn());
        if (!stmt) {
            stmt = conn().prepare(
                `SELECT id, msg_id, thread_id, sender_id, content, COALESCE(channel, 'zalo') AS channel FROM messages
                  WHERE owner_zalo_id = ? AND cli_msg_id = ?`
            );
            zaloCliLookupStatements.set(conn(), stmt);
        }
        const rows = stmt.all(ownerZaloId, cli) as Array<{ id: number; msg_id: string; thread_id: string; sender_id: string; content: string; channel: string }>;
        const hit = rows.find(r => r.thread_id === threadId && String(r.sender_id) === senderId && r.channel === 'zalo');
        return hit ? { id: hit.id, msg_id: String(hit.msg_id), content: String(hit.content ?? '') } : undefined;
    }

    /**
     * Zalo sometimes delivers a message twice with different ids: same sender + cliMsgId + content, mostly group messages (real DB:
     * 2.723 pairs, 22/10/2026) → true to drop the later copy (not saved, not shown, no workflow run). Only messages with a real id are checked;
     * different content is still a different message.
     */
    public isDuplicateZaloDelivery(ownerZaloId: string, rawMessage: any): boolean {
        if (!this.initialized) return false;
        const row = this.buildZaloMessageRow(ownerZaloId, rawMessage);
        const msgId = String(row?.params[0] || '');
        if (!row || !rawMessage?.data?.msgId || DatabaseService.isSyntheticZaloMsgId(msgId)) return false;
        const existing = this.findZaloRowByCli(ownerZaloId, row.threadId, String(row.params[5] || ''), row.params[1]);
        return !!existing
            && existing.msg_id !== msgId
            && !DatabaseService.isSyntheticZaloMsgId(existing.msg_id)
            && existing.content === row.content;
    }

    /**
     * A message with a real id matches a temporary-id row of the same message → change that row to the real id + the server time (keeps the content, the downloaded media,
     * the read flag…). Returns true when handled (no new row inserted).
     */
    private upgradeSyntheticZaloRow(
        ownerZaloId: string,
        row: { threadId: string; timestamp: number; params: any[] },
    ): boolean {
        const msgId = String(row.params[0] || '');
        if (!msgId || DatabaseService.isSyntheticZaloMsgId(msgId)) return false;
        const existing = this.findZaloRowByCli(ownerZaloId, row.threadId, String(row.params[5] || ''), row.params[1]);
        if (!existing || existing.msg_id === msgId || !DatabaseService.isSyntheticZaloMsgId(existing.msg_id)) return false;
        try {
            conn().prepare('UPDATE messages SET msg_id = ?, timestamp = ? WHERE id = ?').run(msgId, row.timestamp, existing.id);
        } catch (err: any) {
            // The row with the real id already exists (UNIQUE) → INSERT OR IGNORE skips it as before
            Logger.warn(`[DatabaseService] Đổi id tạm ${existing.msg_id} → ${msgId} lỗi: ${err?.message}`);
            return false;
        }
        return true;
    }

    /**
     * Saves a batch of history messages (sync from phone) in 1 transaction.
     * Columns mapped exactly as saveMessage, but does NOT increase unread and only updates the conversation preview
     * with the newest message just added (updateContactLastMessage keeps the preview by itself if the DB already has a newer message).
     * `isRecalled` (message unsent on the phone) → is_recalled = 1.
     */
    public saveHistoryMessagesBulk(ownerZaloId: string, messages: any[]): { inserted: number; ignored: number; threads: string[] } {
        if (!this.initialized || messages.length === 0) return { inserted: 0, ignored: 0, threads: [] };
        const insert = conn().prepare(
            `INSERT OR IGNORE INTO messages
             (msg_id, cli_msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent, attachments, local_paths, status, quote_data, is_recalled)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        );
        let inserted = 0;
        let ignored = 0;
        const touched = new Set<string>();
        const latest = new Map<string, NonNullable<ReturnType<DatabaseService['buildZaloMessageRow']>>>();

        conn().transaction(() => {
            for (const message of messages) {
                let row: ReturnType<DatabaseService['buildZaloMessageRow']> = null;
                try {
                    row = this.buildZaloMessageRow(ownerZaloId, message);
                } catch (err: any) {
                    Logger.warn(`[DatabaseService] saveHistoryMessagesBulk: bỏ 1 tin lỗi (${err?.message})`);
                }
                if (!row) {
                    ignored++;
                    continue;
                }
                // This message already exists (same sender + cliMsgId) under another id, usually a message I sent: the phone only has the temporary id
                // mb_… while the DB has the real id from when it was sent → keep the existing row (no duplicate); an old row with a temporary id that now has a real id → upgrade it
                const sameMessage = this.findZaloRowByCli(ownerZaloId, row.threadId, String(row.params[5] || ''), row.params[1]);
                if (sameMessage && sameMessage.msg_id !== String(row.params[0])) {
                    this.upgradeSyntheticZaloRow(ownerZaloId, row);
                    ignored++;
                    continue;
                }
                const isRecalled = message.isRecalled === true;
                if (insert.run(...row.params, isRecalled ? 1 : 0).changes === 0) {
                    ignored++;
                    continue;
                }
                inserted++;
                touched.add(row.threadId);
                const ttl = Number(message?.data?.ttl) || 0;
                if (ttl > 0) this.setMessageTtl(ownerZaloId, String(row.params[0]), ttl);
                const prev = latest.get(row.threadId);
                if (!isRecalled && (!prev || row.timestamp >= prev.timestamp)) latest.set(row.threadId, row);
            }
            for (const row of latest.values()) {
                this.updateContactLastMessage(
                    ownerZaloId, row.threadId, row.isGroup ? 1 : 0,
                    row.content, row.msgType, row.timestamp, false,
                );
            }
        })();
        return { inserted, ignored, threads: Array.from(touched) };
    }

    // ─── Mobile ID (plain) ↔ web ID (noise) mapping: used for sync from phone ──

    public getPlainIdMappings(ownerZaloId: string, kind: 'user' | 'group'): Map<string, string> {
        return this.runReadPlan(this.getPlainIdMappingsPlan(ownerZaloId, kind));
    }

    /** getPlainIdMappings in the read worker. */
    public getPlainIdMappingsAsync(...args: Parameters<DatabaseService['getPlainIdMappings']>): Promise<ReturnType<DatabaseService['getPlainIdMappings']>> {
        return this.runReadPlanAsync(this.getPlainIdMappingsPlan(...args), 'heavy');
    }

    private *getPlainIdMappingsPlan(ownerZaloId: string, kind: 'user' | 'group'): ReadPlan<Map<string, string>> {
        if (!this.initialized) return new Map();
        this.ensurePlainIdMapTable();
        const rows: Array<{ plain_id: string; noise_id: string }> = yield readAll(
            `SELECT plain_id, noise_id FROM zalo_plain_id_map WHERE owner_zalo_id = ? AND kind = ?`,
            [ownerZaloId, kind]
        );
        return new Map(rows.map((r): [string, string] => [r.plain_id, r.noise_id]));
    }

    public savePlainIdMappings(ownerZaloId: string, kind: 'user' | 'group', pairs: Array<[string, string]>): void {
        if (!this.initialized || pairs.length === 0) return;
        this.ensurePlainIdMapTable();
        const stmt = conn().prepare(
            `INSERT INTO zalo_plain_id_map (owner_zalo_id, kind, plain_id, noise_id, updated_at)
             VALUES (?,?,?,?,?)
             ON CONFLICT(owner_zalo_id, kind, plain_id) DO UPDATE SET noise_id = excluded.noise_id, updated_at = excluded.updated_at`
        );
        const now = Date.now();
        conn().transaction(() => {
            for (const [plainId, noiseId] of pairs) stmt.run(ownerZaloId, kind, plainId, noiseId, now);
        })();
    }

    /** Filters the contact_ids that have no real name yet (empty display_name or still the ID itself). */
    public getContactIdsWithoutProfile(ownerZaloId: string, contactIds: string[]): string[] {
        if (!this.initialized || contactIds.length === 0) return [];
        const result: string[] = [];
        for (let i = 0; i < contactIds.length; i += 500) {
            const chunk = contactIds.slice(i, i + 500);
            const rows = this.query<{ contact_id: string }>(
                `SELECT contact_id FROM contacts
                 WHERE owner_zalo_id = ? AND contact_id IN (${chunk.map(() => '?').join(',')})
                   AND (display_name IS NULL OR display_name = '' OR display_name = contact_id)`,
                [ownerZaloId, ...chunk]
            );
            for (const r of rows) result.push(r.contact_id);
        }
        return result;
    }

    /** Mark a message as handled by a specific employee */
    public setMessageHandledByEmployee(ownerZaloId: string, msgId: string, employeeId: string): void {
        if (!this.initialized || !msgId || !employeeId) return;
        try {
            this.run(
                `UPDATE messages SET handled_by_employee = ? WHERE owner_zalo_id = ? AND msg_id = ?`,
                [employeeId, ownerZaloId, msgId]
            );
        } catch (err: any) {
            Logger.warn(`[DatabaseService] setMessageHandledByEmployee error: ${err.message}`);
        }
    }

    /**
     * Mark a message as handled by employee - matches by msg_id OR cli_msg_id (fallback for ID mismatch).
     * `threadId`: a Telegram id is unique only within one chat (messageIdScope), without it a message of another chat could get the name.
     */
    public setMessageHandledByEmployeeFlexible(ownerZaloId: string, msgId: string, employeeId: string, threadId?: string): void {
        if (!this.initialized || !msgId || !employeeId) return;
        try {
            const inChat = this.messageIdScope(ownerZaloId, msgId, threadId);
            // Not found in that chat: any row with this id, except on Telegram, whose ids repeat in other chats
            const scope = inChat.params.length ? inChat
                : { sql: ` AND COALESCE(channel, 'zalo') NOT IN ('telegram_user', 'telegram_bot')`, params: [] as string[] };
            // OR `(msg_id = ? OR cli_msg_id = ?)` disables the index → scans all messages.
            // Split into 2 UPDATEs by index (equivalent: a row matching both ids is only written twice
            // with the same value, harmless).
            this.run(
                `UPDATE messages SET handled_by_employee = ? WHERE owner_zalo_id = ? AND msg_id = ?${scope.sql}`,
                [employeeId, ownerZaloId, msgId, ...scope.params]
            );
            this.run(
                `UPDATE messages SET handled_by_employee = ? WHERE owner_zalo_id = ? AND cli_msg_id = ?${scope.sql}`,
                [employeeId, ownerZaloId, msgId, ...scope.params]
            );
        } catch (err: any) {
            Logger.warn(`[DatabaseService] setMessageHandledByEmployeeFlexible error: ${err.message}`);
        }
    }

    /**
     * Messages an AI agent sent through MCP: `agent` (the name of its connection) is kept on each of them
     * (services/chat/agent/agentMarks). Returns the ids that have no stored message yet.
     */
    public markMessagesSentByAgent(ownerZaloId: string, threadId: string, msgIds: string[], agent: string): string[] {
        if (!this.initialized || !agent || !this.hasColumn('messages', 'sent_by_agent')) return [];
        return msgIds.filter((msgId) => {
            const scope = this.messageIdScope(ownerZaloId, msgId, threadId);
            return this.runChanges(
                `UPDATE messages SET sent_by_agent = ? WHERE owner_zalo_id = ? AND msg_id = ? AND is_sent = 1${scope.sql}`,
                [agent, ownerZaloId, msgId, ...scope.params],
            ) === 0;
        });
    }

    /** Saves a system message (group event) to the DB */
    public saveSystemMessage(ownerZaloId: string, threadId: string, msgId: string, content: string, timestamp: number, updateMembers?: Array<{id: string; dName?: string; avatar?: string; avatar_25?: string}>): void {
        if (!this.initialized) return;
        try {
            const attachments = updateMembers && updateMembers.length > 0
                ? JSON.stringify(updateMembers.map(m => ({ id: m.id, dName: m.dName || '', avatar: m.avatar || m.avatar_25 || '' })))
                : '[]';
            this.run(
                `INSERT OR IGNORE INTO messages
                 (msg_id, cli_msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent, attachments, local_paths, status, quote_data)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                [msgId, null, ownerZaloId, threadId, 1, 'system', content, 'system', timestamp, 0, attachments, '{}', 'received', null]
            );
        } catch (err: any) {
            Logger.error(`[DatabaseService] saveSystemMessage error: ${err.message}`);
        }
    }

    /**
     * Saves a local call recording message (a "system" row that is never sent to Zalo): the audio file stays on this
     * machine, `local_paths.main` points at it (absolute, so employee media URLs resolve through /media/...).
     */
    public saveCallRecordingMessage(ownerZaloId: string, threadId: string, msgId: string, content: string, localPath: string, timestamp: number): void {
        if (!this.initialized) return;
        try {
            this.run(
                `INSERT OR IGNORE INTO messages
                 (msg_id, cli_msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent, attachments, local_paths, status, quote_data)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                [msgId, null, ownerZaloId, threadId, 0, 'system', content, 'call.recording', timestamp, 0, '[]',
                    JSON.stringify({ main: localPath }), 'received', null]
            );
            // The conversation preview shows the recording right away (only this machine's DB; the row is local).
            this.updateContactLastMessage(ownerZaloId, threadId, 0, content, 'call.recording', timestamp, false);
        } catch (err: any) {
            Logger.error(`[DatabaseService] saveCallRecordingMessage error: ${err.message}`);
        }
    }

    /** Removes a local call recording row (used by the "XOÁ" action of the recording bubble). */
    public deleteCallRecordingMessage(ownerZaloId: string, msgId: string, threadId?: string): boolean {
        if (!this.initialized) return false;
        try {
            const changes = threadId
                ? this.runChanges(`DELETE FROM messages WHERE owner_zalo_id = ? AND msg_id = ? AND ${SAME_THREAD_SQL}`, [ownerZaloId, msgId, threadId])
                : this.runChanges('DELETE FROM messages WHERE owner_zalo_id = ? AND msg_id = ?', [ownerZaloId, msgId]);
            this.run('DELETE FROM message_transcripts WHERE owner_zalo_id = ? AND msg_id = ?', [ownerZaloId, msgId]);
            return changes > 0;
        } catch (err: any) {
            Logger.error(`[DatabaseService] deleteCallRecordingMessage error: ${err.message}`);
            return false;
        }
    }

    /** Stored AI transcript of one message (voice message or call recording), or null. */
    public getMessageTranscript(ownerZaloId: string, msgId: string): { text: string; status: string; error?: string; language?: string; model?: string; updated_at?: number } | null {
        if (!this.initialized) return null;
        try {
            const row = this.queryOne<any>(
                'SELECT text, status, error, language, model, updated_at FROM message_transcripts WHERE owner_zalo_id = ? AND msg_id = ?',
                [ownerZaloId, msgId]
            );
            if (!row) return null;
            return {
                text: String(row.text || ''),
                status: String(row.status || 'done'),
                ...(row.error ? { error: String(row.error) } : {}),
                ...(row.language ? { language: String(row.language) } : {}),
                ...(row.model ? { model: String(row.model) } : {}),
                updated_at: Number(row.updated_at) || 0,
            };
        } catch (err: any) {
            Logger.warn(`[DatabaseService] getMessageTranscript error: ${err.message}`);
            return null;
        }
    }

    /** Stores a transcript (or its pending / error state) for one message. */
    public setMessageTranscript(ownerZaloId: string, threadId: string, msgId: string, transcript: { text?: string; status?: string; error?: string; language?: string; model?: string }): void {
        if (!this.initialized) return;
        try {
            this.run(
                `INSERT INTO message_transcripts (owner_zalo_id, msg_id, thread_id, text, status, error, language, model, updated_at)
                 VALUES (?,?,?,?,?,?,?,?,?)
                 ON CONFLICT(owner_zalo_id, msg_id) DO UPDATE SET
                   thread_id = excluded.thread_id,
                   text = CASE WHEN excluded.text <> '' THEN excluded.text ELSE message_transcripts.text END,
                   status = excluded.status,
                   error = excluded.error,
                   language = COALESCE(excluded.language, message_transcripts.language),
                   model = COALESCE(excluded.model, message_transcripts.model),
                   updated_at = excluded.updated_at`,
                [
                    ownerZaloId, msgId, threadId || null,
                    String(transcript.text || ''),
                    String(transcript.status || 'done'),
                    transcript.error ?? null,
                    transcript.language ?? null,
                    transcript.model ?? null,
                    Date.now(),
                ]
            );
        } catch (err: any) {
            Logger.error(`[DatabaseService] setMessageTranscript error: ${err.message}`);
        }
    }

    public getMessages(ownerZaloId: string, threadId: string, limit = 50, offset = 0, before?: number, topicId?: string): Message[] {
        return this.runReadPlan(this.getMessagesPlan(ownerZaloId, threadId, limit, offset, before, topicId));
    }

    /** getMessages with the SELECT running in the read worker: opening / scrolling a conversation does not block the main thread (same result). */
    public getMessagesAsync(ownerZaloId: string, threadId: string, limit = 50, offset = 0, before?: number, topicId?: string): Promise<Message[]> {
        return this.runReadPlanAsync(this.getMessagesPlan(ownerZaloId, threadId, limit, offset, before, topicId));
    }

    private *getMessagesPlan(ownerZaloId: string, threadId: string, limit: number, offset: number, before?: number, topicId?: string): ReadPlan<Message[]> {
        if (!this.initialized) return [];
        // Telegram General has UI topic ID "1", but its messages do not carry
        // a forum top_msg_id. Persist them as NULL and expose them through the
        // same topic-aware query contract.
        const isTelegramGeneralTopic = topicId === '1';
        const topicFilter = isTelegramGeneralTopic
            ? ` AND (topic_id IS NULL OR topic_id = '' OR topic_id = '1')`
            : topicId ? ' AND topic_id = ?' : '';
        const topicParams = topicId && !isTelegramGeneralTopic ? [topicId] : [];
        // One topic: `+msg_id` (same value, same order) so SQLite uses idx_messages_topic and only sorts the messages that tie on the timestamp.
        // Writing `msg_id DESC` makes it pick idx_messages_thread_cursor (no sort) and filter topic_id over the whole group history, measured on a real DB:
        // 250-600 ms per open / scroll of a forum topic in a 75k-message group, now ~0,3 ms.
        const orderBy = topicParams.length ? 'timestamp DESC, +msg_id DESC' : 'timestamp DESC, msg_id DESC';
        const alive = this.notBeingDeletedSql(ownerZaloId, threadId);
        if (before && before > 0) {
            // Use <= instead of < to handle messages with same timestamp.
            // prependMessages() deduplicates by msg_id, so duplicates are safe.
            const msgs: Message[] = yield readAll(
                `SELECT * FROM messages WHERE owner_zalo_id = ? AND thread_id = ?${topicFilter} AND timestamp <= ?${alive} ORDER BY ${orderBy} LIMIT ?`,
                [ownerZaloId, threadId, ...topicParams, before, limit]
            );
            if (msgs.length < limit && !topicId) return yield* this.withUpgradedGroupHistory(ownerZaloId, threadId, msgs, limit, before);
            return msgs;
        }
        const msgs: Message[] = yield readAll(
            // Same timestamp (Telegram only has seconds) → the later id = the later message, like the cursor query above (same index)
            `SELECT * FROM messages WHERE owner_zalo_id = ? AND thread_id = ?${topicFilter}${alive} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
            [ownerZaloId, threadId, ...topicParams, limit, offset]
        );
        if (msgs.length < limit && !topicId && offset === 0) return yield* this.withUpgradedGroupHistory(ownerZaloId, threadId, msgs, limit);
        if (msgs.length === 0) {
            Logger.log(`[DB:getMessages] No messages found for owner=${ownerZaloId} thread=${threadId}`);
        }
        return msgs;
    }

    /**
     * Telegram supergroup upgraded from a basic group: past its first message the page goes on with the old group's messages (still
     * under the old thread id, so actions on them reach the right chat), like Telegram shows them. The old group's copy of the upgrade
     * notice is left out (the supergroup has its own).
     */
    private *withUpgradedGroupHistory(ownerZaloId: string, threadId: string, msgs: Message[], limit: number, before?: number): ReadPlan<Message[]> {
        if (!/^-100\d+$/.test(String(threadId || '')) || !this.hasColumn('contacts', 'telegram_migrated_from')) return msgs;
        const oldId = this.getTelegramUpgradedFrom(ownerZaloId, threadId);
        if (!oldId) return msgs;
        const first: Array<{ ts: number | null }> = yield readAll(
            `SELECT MIN(timestamp) AS ts FROM messages WHERE owner_zalo_id = ? AND thread_id = ?`, [ownerZaloId, threadId]);
        const supergroupStart = Number(first[0]?.ts) || Number.MAX_SAFE_INTEGER;
        const upTo = Math.min(before && before > 0 ? before : Number.MAX_SAFE_INTEGER, supergroupStart - 1);
        const older: Message[] = yield readAll(
            `SELECT * FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND timestamp <= ? ORDER BY timestamp DESC, msg_id DESC LIMIT ?`,
            [ownerZaloId, oldId, upTo, limit - msgs.length]);
        return older.length ? [...msgs, ...older] : msgs;
    }

    /** Gets messages around 1 timestamp - used when you need to scroll to an old message outside the current page */
    public getMessagesAround(ownerZaloId: string, threadId: string, timestamp: number, limit = 50): Message[] {
        return this.runReadPlan(this.getMessagesAroundPlan(ownerZaloId, threadId, timestamp, limit));
    }

    /** getMessagesAround in the read worker (jump to an old message). */
    public getMessagesAroundAsync(ownerZaloId: string, threadId: string, timestamp: number, limit = 50): Promise<Message[]> {
        return this.runReadPlanAsync(this.getMessagesAroundPlan(ownerZaloId, threadId, timestamp, limit));
    }

    private *getMessagesAroundPlan(ownerZaloId: string, threadId: string, timestamp: number, limit: number): ReadPlan<Message[]> {
        if (!this.initialized) return [];
        const half = Math.floor(limit / 2);
        // Gets half of the messages OLDER than or equal to the timestamp + half of the messages NEWER than the timestamp
        const older: Message[] = yield readAll(
            'SELECT * FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND timestamp <= ? ORDER BY timestamp DESC LIMIT ?',
            [ownerZaloId, threadId, timestamp, half]
        );
        const newer: Message[] = yield readAll(
            'SELECT * FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND timestamp > ? ORDER BY timestamp ASC LIMIT ?',
            [ownerZaloId, threadId, timestamp, half]
        );
        // Merge + sort ASC by timestamp, returned in old → new order
        const combined = [...older, ...newer];
        // Dedup by msg_id (in case timestamp overlap)
        const seen = new Set<string>();
        const deduped = combined.filter(m => {
            if (seen.has(m.msg_id)) return false;
            seen.add(m.msg_id);
            return true;
        });
        deduped.sort((a, b) => a.timestamp - b.timestamp);
        return deduped;
    }

    /**
     * Opening a conversation that has unread messages (like Telegram): the window around the first unread message
     * (shared/chat/unreadWindow). The `unread`-th newest row is found on idx_messages_thread_cursor alone (covering index:
     * under 10 ms at 58k unread on a real DB; filtering is_sent in SQL would read every row: 120 ms warm, seconds cold).
     * Fewer rows on this machine than unread messages: every stored row is unread, the window starts at the oldest.
     * Telegram also keeps its own read mark (read_inbox_max_id): when the N-th newest row is already read by it, the DB lacks unread
     * messages (a catch-up that stopped short, history never loaded): the window starts right after the mark and says how many lack
     * (`missing`; `fillReadMark` when the first unread ones themselves are missing, see databaseIpc db:getUnreadWindow).
     */
    public getUnreadWindow(ownerZaloId: string, threadId: string, unread: number, before = UNREAD_WINDOW_BEFORE, after = UNREAD_WINDOW_AFTER): UnreadWindow<Message> & UnreadWindowGap {
        return this.runReadPlan(this.getUnreadWindowPlan(ownerZaloId, threadId, unread, before, after));
    }

    /** getUnreadWindow in the read worker (opening a conversation). */
    public getUnreadWindowAsync(ownerZaloId: string, threadId: string, unread: number, before = UNREAD_WINDOW_BEFORE, after = UNREAD_WINDOW_AFTER): Promise<UnreadWindow<Message> & UnreadWindowGap> {
        return this.runReadPlanAsync(this.getUnreadWindowPlan(ownerZaloId, threadId, unread, before, after));
    }

    private *getUnreadWindowPlan(ownerZaloId: string, threadId: string, unread: number, before: number, after: number): ReadPlan<UnreadWindow<Message> & UnreadWindowGap> {
        const none: UnreadWindow<Message> = { messages: [], anchorMsgId: null, hasOlder: false, hasNewer: false };
        if (!this.initialized) return none;
        const n = Math.max(1, Math.floor(Number(unread) || 1));
        let anchor: { timestamp: number; msg_id: string } | undefined = yield readOne(
            'SELECT timestamp, msg_id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC, msg_id DESC LIMIT 1 OFFSET ?',
            [ownerZaloId, threadId, n - 1],
        );
        // Telegram: the window never starts above Telegram's read mark
        let gap: { readMaxId: number; missing: number } | null = null;
        const readMaxId: number = yield* this.telegramReadMaxIdPlan(ownerZaloId, threadId);
        if (readMaxId > 0 && !(anchor && telegramMessageId(anchor.msg_id) > readMaxId)) {
            const stored: number = yield* this.telegramStoredAfterReadMarkPlan(ownerZaloId, threadId, readMaxId);
            gap = { readMaxId, missing: Math.max(0, n - stored) };
            if (stored === 0) {
                // Every stored row is read: nothing to open at until the page after the mark is loaded
                return { ...none, readMaxId, missing: significantMissing(threadId, gap.missing), fillReadMark: gap.missing > 0 };
            }
            if (stored < n) {
                // The first row after the mark: the count goes no further back
                anchor = yield readOne(
                    'SELECT timestamp, msg_id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC, msg_id DESC LIMIT 1 OFFSET ?',
                    [ownerZaloId, threadId, stored - 1],
                );
            }
        }
        if (!anchor) {
            anchor = yield readOne(
                'SELECT timestamp, msg_id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp ASC, msg_id ASC LIMIT 1',
                [ownerZaloId, threadId],
            );
        }
        if (!anchor) return none;
        // Rows of the anchor's second come back in both pages: ask for that many more
        const same: { n: number } | undefined = yield readOne(
            'SELECT COUNT(*) AS n FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND timestamp = ?',
            [ownerZaloId, threadId, anchor.timestamp],
        );
        const sameTs = Math.min(Number(same?.n) || 0, UNREAD_WINDOW_SAME_TS_MAX);
        const newer: Message[] = yield readAll(
            'SELECT * FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND timestamp >= ? ORDER BY timestamp ASC, msg_id ASC LIMIT ?',
            [ownerZaloId, threadId, anchor.timestamp, after + sameTs + 1],
        );
        // Older part through getMessagesPlan: a Telegram supergroup keeps showing its old basic group's messages above
        const older: Message[] = yield* this.getMessagesPlan(ownerZaloId, threadId, before + sameTs + 1, 0, anchor.timestamp);
        const window = buildUnreadWindow<Message>(anchor, older, newer, before, after);
        if (!gap) return window;
        // The first unread messages themselves are missing: a channel / supergroup shows it by a jump in the ids right after the mark;
        // elsewhere ids cannot tell, so a few missing messages are taken for skipped service messages
        const fillReadMark = gap.missing > 0 && (isTelegramChannelThread(threadId)
            ? !telegramIdsContiguous(gap.readMaxId, newer.map((row) => telegramMessageId(row.msg_id)))
            : gap.missing >= TELEGRAM_MISSING_MIN);
        return { ...window, readMaxId: gap.readMaxId, missing: significantMissing(threadId, gap.missing), fillReadMark };
    }

    /** Telegram's read mark of the conversation (contacts.read_inbox_max_id); 0 = not Telegram, or not known yet. */
    private *telegramReadMaxIdPlan(ownerZaloId: string, threadId: string): ReadPlan<number> {
        if (!this.hasColumn('contacts', 'read_inbox_max_id')) return 0;
        const row: { channel: string | null; r: number | null } | undefined = yield readOne(
            'SELECT channel, read_inbox_max_id AS r FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?', [ownerZaloId, threadId]);
        return row?.channel === 'telegram_user' ? Math.max(0, Math.floor(Number(row.r) || 0)) : 0;
    }

    /**
     * Rows stored after Telegram's read mark. The last read row is found walking the thread index back over the unread rows only
     * (index only: msg_id is in idx_messages_thread_cursor), the rows after it are counted on the same index.
     */
    private *telegramStoredAfterReadMarkPlan(ownerZaloId: string, threadId: string, readMaxId: number): ReadPlan<number> {
        const lastRead: { timestamp: number } | undefined = yield readOne(
            `SELECT timestamp FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND CAST(msg_id AS INTEGER) BETWEEN 1 AND ?
             ORDER BY timestamp DESC, msg_id DESC LIMIT 1`,
            [ownerZaloId, threadId, readMaxId],
        );
        if (!lastRead) {
            const all: { n: number } | undefined = yield readOne(
                'SELECT COUNT(*) AS n FROM messages WHERE owner_zalo_id = ? AND thread_id = ?', [ownerZaloId, threadId]);
            return Number(all?.n) || 0;
        }
        const later: { n: number } | undefined = yield readOne(
            'SELECT COUNT(*) AS n FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND timestamp > ?',
            [ownerZaloId, threadId, lastRead.timestamp],
        );
        const sameSecond: Array<{ msg_id: string }> = yield readAll(
            'SELECT msg_id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND timestamp = ?',
            [ownerZaloId, threadId, lastRead.timestamp],
        );
        return (Number(later?.n) || 0) + sameSecond.filter((row) => telegramMessageId(row.msg_id) > readMaxId).length;
    }

    /**
     * Messages after `afterTs` (scrolling down a window that does not reach the newest message), oldest first. `timestamp >=` like
     * the older pages use `<=`: the caller asks for as many more as it already shows at that second and drops those.
     */
    public getMessagesAfterAsync(ownerZaloId: string, threadId: string, afterTs: number, limit = 40): Promise<Message[]> {
        return this.runReadPlanAsync(this.getMessagesAfterPlan(ownerZaloId, threadId, afterTs, limit));
    }

    public getMessagesAfter(ownerZaloId: string, threadId: string, afterTs: number, limit = 40): Message[] {
        return this.runReadPlan(this.getMessagesAfterPlan(ownerZaloId, threadId, afterTs, limit));
    }

    private *getMessagesAfterPlan(ownerZaloId: string, threadId: string, afterTs: number, limit: number): ReadPlan<Message[]> {
        if (!this.initialized) return [];
        return yield readAll(
            'SELECT * FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND timestamp >= ? ORDER BY timestamp ASC, msg_id ASC LIMIT ?',
            [ownerZaloId, threadId, afterTs, limit],
        );
    }

    /**
     * Read up to one message while scrolling through unread messages (like Telegram): the unread count becomes the number of rows
     * after it, never higher than it was (a message arriving meanwhile has already been counted). The "chưa đọc" mark stays.
     * Counted on the thread index (rows after the mark only). Returns the new count, null when the conversation is unknown.
     * Telegram with a known read mark (read_inbox_max_id): the incoming messages read since that mark come off the count instead
     * (rows after the mark may be missing from the DB, counting them would drop the count too low), and the mark moves forward.
     */
    public markReadUpTo(ownerZaloId: string, contactId: string, timestamp: number, msgId: string): { unread: number; changed: boolean } | null {
        if (!this.initialized || !(timestamp > 0)) return null;
        const readMark = this.hasColumn('contacts', 'read_inbox_max_id');
        const row = this.queryOne<{ unread_count: number | null; channel?: string | null; read_inbox_max_id?: number | null }>(
            `SELECT unread_count${readMark ? ', channel, read_inbox_max_id' : ''} FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`,
            [ownerZaloId, contactId]);
        if (!row) return null;
        const current = Math.max(0, Number(row.unread_count) || 0);
        if (current === 0) return { unread: 0, changed: false };
        const markId = readMark && row.channel === 'telegram_user' ? telegramMessageId(msgId) : 0;
        if (markId > 0) {
            const readMaxId = Math.max(0, Math.floor(Number(row.read_inbox_max_id) || 0));
            // Telegram already has the conversation read further (the phone, a read update)
            if (markId <= readMaxId) return { unread: current, changed: false };
            const passed = readMaxId > 0 ? this.telegramReadBetween(ownerZaloId, contactId, readMaxId, markId, timestamp) : null;
            const next = passed !== null
                ? Math.max(0, current - passed)
                : Math.min(current, this.countRowsAfter(ownerZaloId, contactId, timestamp, msgId));
            this.runNoSave(
                'UPDATE contacts SET unread_count = ?, read_inbox_max_id = MAX(COALESCE(read_inbox_max_id, 0), ?) WHERE owner_zalo_id = ? AND contact_id = ?',
                [next, markId, ownerZaloId, contactId]);
            this.save();
            return { unread: next, changed: next !== current };
        }
        const next = Math.min(current, this.countRowsAfter(ownerZaloId, contactId, timestamp, msgId));
        if (next === current) return { unread: current, changed: false };
        this.runNoSave('UPDATE contacts SET unread_count = ? WHERE owner_zalo_id = ? AND contact_id = ?', [next, ownerZaloId, contactId]);
        this.save();
        return { unread: next, changed: true };
    }

    /**
     * Incoming Telegram messages after the previous read mark (`fromId`, exclusive) up to the new one (`markId`): what reading up to
     * `markId` takes off the unread count. The range starts at the last row at or before the previous mark (an index walk back over
     * the rows read in this step). null: the previous mark is older than every stored row up to the new one.
     */
    private telegramReadBetween(ownerZaloId: string, contactId: string, fromId: number, markId: number, markTs: number): number | null {
        const last = this.queryOne<{ timestamp: number }>(
            `SELECT timestamp FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND timestamp <= ? AND CAST(msg_id AS INTEGER) BETWEEN 1 AND ?
             ORDER BY timestamp DESC, msg_id DESC LIMIT 1`,
            [ownerZaloId, contactId, markTs, fromId]);
        if (!last) return null;
        const row = this.queryOne<{ n: number }>(
            `SELECT COUNT(*) AS n FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND timestamp >= ? AND timestamp <= ?
               AND COALESCE(is_sent, 0) = 0 AND CAST(msg_id AS INTEGER) > ? AND CAST(msg_id AS INTEGER) <= ?`,
            [ownerZaloId, contactId, last.timestamp, markTs, fromId, markId]);
        return Number(row?.n) || 0;
    }

    /** Rows of the conversation after one message (its second's rows compared by id): what is left unread past it. */
    private countRowsAfter(ownerZaloId: string, contactId: string, timestamp: number, msgId: string): number {
        const later = this.queryOne<{ n: number }>(
            'SELECT COUNT(*) AS n FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND timestamp > ?',
            [ownerZaloId, contactId, timestamp]);
        const sameSecond = this.query<{ msg_id: string }>(
            'SELECT msg_id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND timestamp = ?',
            [ownerZaloId, contactId, timestamp]);
        const mark = { timestamp, msg_id: String(msgId) };
        return (Number(later?.n) || 0)
            + sameSecond.filter((m) => compareMessageOrder({ timestamp, msg_id: m.msg_id }, mark) > 0).length;
    }

    /** Gets all file attachments in a thread - used for the File tab (pictures sent as files are with the photos: mediaMessagesQuery) */
    public getFileMessages(ownerZaloId: string, threadId: string, limit = 50, offset = 0): Message[] {
        return this.runReadPlan(this.getFileMessagesPlan(ownerZaloId, threadId, limit, offset));
    }

    /** getFileMessages in the read worker (File tab). */
    public getFileMessagesAsync(ownerZaloId: string, threadId: string, limit = 50, offset = 0): Promise<Message[]> {
        return this.runReadPlanAsync(this.getFileMessagesPlan(ownerZaloId, threadId, limit, offset), 'heavy');
    }

    private *getFileMessagesPlan(ownerZaloId: string, threadId: string, limit: number, offset: number): ReadPlan<Message[]> {
        if (!this.initialized) return [];
        return yield readAll(
            `SELECT msg_id, owner_zalo_id, thread_id, sender_id, content, msg_type, timestamp, local_paths, attachments, channel
             FROM messages
             WHERE owner_zalo_id = ? AND thread_id = ?
               AND ${FILE_MESSAGE_FILTER}
             ORDER BY timestamp DESC
             LIMIT ? OFFSET ?`,
            [ownerZaloId, threadId, limit, offset]
        );
    }
    /**
     * Photos / videos of a conversation, newest → oldest.
     * - No `cursor`: LIMIT/OFFSET pages as before (Photo/Video panel, Public API): the SQL and the order stay the same.
     * - With `cursor` (the image viewer's gallery): keyset pages by (timestamp, msg_id) on
     *   idx_messages_thread_cursor: no temp B-tree, the cost follows the page, not the OFFSET.
     *   See mediaMessagesQuery.ts.
     */
    public getMediaMessages(ownerZaloId: string, threadId: string, limit = 50, offset = 0, cursor?: MediaCursor | null): Message[] {
        return this.runReadPlan(this.getMediaMessagesPlan(ownerZaloId, threadId, limit, offset, cursor));
    }

    /** getMediaMessages in the read worker (Photo/Video panel, the image viewer's gallery). */
    public getMediaMessagesAsync(ownerZaloId: string, threadId: string, limit = 50, offset = 0, cursor?: MediaCursor | null): Promise<Message[]> {
        return this.runReadPlanAsync(this.getMediaMessagesPlan(ownerZaloId, threadId, limit, offset, cursor));
    }

    private *getMediaMessagesPlan(ownerZaloId: string, threadId: string, limit: number, offset: number, cursor?: MediaCursor | null): ReadPlan<Message[]> {
        if (!this.initialized) return [];
        if (cursor && (cursor.beforeTs !== undefined || cursor.afterTs !== undefined)) {
            const page = buildMediaCursorQuery(ownerZaloId, threadId, cursor, limit);
            const rows: Message[] = yield readAll(page.sql, page.params);
            return page.ascending ? rows.reverse() : rows;
        }
        return yield readAll(
            `SELECT ${MEDIA_MESSAGE_COLUMNS}
             FROM messages
             WHERE owner_zalo_id = ? AND thread_id = ?
               AND ${MEDIA_MESSAGE_FILTER}
             ORDER BY timestamp DESC
             LIMIT ? OFFSET ?`,
            [ownerZaloId, threadId, limit, offset]
        );
    }

    /** Gets all images saved in the media folder for an account (all threads) */
    public getAllLocalMediaMessages(ownerZaloId: string): Message[] {
        return this.runReadPlan(this.getAllLocalMediaMessagesPlan(ownerZaloId));
    }

    /** getAllLocalMediaMessages in the read worker. */
    public getAllLocalMediaMessagesAsync(ownerZaloId: string): Promise<Message[]> {
        return this.runReadPlanAsync(this.getAllLocalMediaMessagesPlan(ownerZaloId), 'heavy');
    }

    private *getAllLocalMediaMessagesPlan(ownerZaloId: string): ReadPlan<Message[]> {
        if (!this.initialized) return [];
        return yield readAll(
            `SELECT msg_id, owner_zalo_id, thread_id, sender_id, content, msg_type, timestamp, local_paths
             FROM messages
             WHERE owner_zalo_id = ?
               AND local_paths IS NOT NULL AND local_paths != '{}' AND local_paths != '' AND local_paths != 'null'
             ORDER BY timestamp DESC
             LIMIT 500`,
            [ownerZaloId]
        );
    }

    /** One page of the messages of `ownerZaloId` matching `query` (employee REST, Public API). `opts` = searchMessagesPage options. */
    public searchMessages(ownerZaloId: string, query: string, opts: Partial<Omit<MessageSearchOptions, 'query'>> = {}): Message[] {
        return this.searchMessagesPage({ ...opts, ownerIds: opts.ownerIds?.length ? opts.ownerIds : [ownerZaloId], query }).rows;
    }

    /** searchMessages in the read worker. */
    public async searchMessagesAsync(ownerZaloId: string, query: string): Promise<Message[]> {
        return (await this.searchMessagesPageAsync({ ownerIds: [ownerZaloId], query })).rows;
    }

    public searchMessagesPage(opts: MessageSearchOptions): MessageSearchPage {
        return this.runReadPlan(this.searchMessagesPagePlan(opts));
    }

    /**
     * searchMessagesPage in the read worker (the search box of the conversation list and of the chat window). `stillWanted` turns false: a newer search
     * has replaced this one, it rejects with SearchDropped before its next statement.
     * The word index is damaged: the newest messages are searched without it, and a new index takes its place and fills in the background.
     */
    public async searchMessagesPageAsync(opts: MessageSearchOptions, stillWanted?: () => boolean): Promise<MessageSearchPage> {
        const target = currentDb();
        try {
            return await this.runReadPlanAsync(this.searchMessagesPagePlan(opts), 'search', stillWanted);
        } catch (err: any) {
            if (!target || !(err instanceof DbReadFailedError) || err.trouble !== 'damaged') throw err;
            if (!(await this.searchIndexUnreadable())) {
                this.noteReadTrouble('damaged', err);
                throw err;
            }
            const page = await this.runReadPlanAsync(this.searchMessagesPagePlan(opts, false), 'search', stillWanted);
            if (currentDb() === target) this.replaceSearchIndex(target);
            return { ...page, indexingPercent: page.indexingPercent ?? 0 };
        }
    }

    /** A statement that touches nothing but the word index finds it damaged. */
    private async searchIndexUnreadable(): Promise<boolean> {
        try {
            await this.queryOneAsync("SELECT count(*) AS n FROM messages_fts WHERE messages_fts MATCH 'a*'", [], 'search');
            return false;
        } catch (err: any) {
            return err instanceof DbReadFailedError && err.trouble === 'damaged';
        }
    }

    /**
     * Message search: FTS5 prefix match on the searchable text (shared/chat/messageSearch), accent-insensitive, newest first, with the filters
     * of search/messageSearchFilters.ts; LIKE on the newest messages when the index finds nothing. How the newest matches are found:
     * search/messageSearchPlan.ts. `useIndex` false: without the word index (it is damaged).
     */
    private *searchMessagesPagePlan(opts: MessageSearchOptions, useIndex = true): ReadPlan<MessageSearchPage> {
        const empty: MessageSearchPage = { rows: [], hasMore: false, indexingPercent: null };
        if (!this.initialized) return empty;
        const text = String(opts.query ?? '').trim();
        const owners = analyticsAccountIds(opts.ownerIds);
        if (!text || owners.length === 0) return empty;
        const indexingPercent: number | null = yield* this.messageSearchIndexingPlan();
        const page: { rows: MessageSearchPage['rows']; hasMore: boolean } = yield* messageSearchPage({
            owners,
            text,
            filters: opts,
            limit: Math.min(MESSAGE_SEARCH_MAX_PAGE, Math.max(1, Math.floor(Number(opts.limit) || MESSAGE_SEARCH_LIMIT))),
            offset: Math.min(MESSAGE_SEARCH_FTS_CANDIDATES, Math.max(0, Math.floor(Number(opts.offset) || 0))),
            hiddenColumn: this.hasColumn('contacts', 'zalo_hidden'),
            useIndex: useIndex && (yield* this.hasMessagesFtsPlan()),
        });
        return { ...page, indexingPercent };
    }

    /** % of the background indexing done, null when it is complete (search results may still miss older messages). */
    private *messageSearchIndexingPlan(): ReadPlan<number | null> {
        const row: any = yield readOne('SELECT value FROM app_settings WHERE key = ?', [MESSAGE_FTS_STATE_KEY]);
        return backfillPercent(parseBackfillState(row?.value));
    }

    /** Databases whose messages_fts has the v2 layout (ensureMessageSearchIndex when the DB opens). Remembered once seen. */
    private readonly messagesFtsReady = new WeakSet<BetterSqlite3.Database>();
    private *hasMessagesFtsPlan(): ReadPlan<boolean> {
        const target = currentDb();
        if (target && this.messagesFtsReady.has(target)) return true;
        const row: any = yield readOne(`SELECT sql FROM sqlite_master WHERE type='table' AND name='messages_fts'`);
        const ready = isCurrentMessageFtsSql(row?.sql);
        if (ready && target) this.messagesFtsReady.add(target);
        return ready;
    }

    // ─── Contact Operations ───────────────────────────────────────────────

    public saveContact(contact: Omit<Contact, 'id'>): void {
        if (!this.initialized) return;
        const normalizedPhone = this.normalizeVietnamPhone(contact.phone || '');
        this.run(
            `INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, phone, is_friend, contact_type, unread_count, last_message, last_message_time)
             VALUES (?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(owner_zalo_id, contact_id) DO UPDATE SET
               display_name=excluded.display_name,
               avatar_url=excluded.avatar_url,
               phone=excluded.phone,
               is_friend=excluded.is_friend,
               contact_type=excluded.contact_type`,
            [contact.owner_zalo_id, contact.contact_id, contact.display_name, contact.avatar_url, normalizedPhone, contact.is_friend, contact.contact_type, contact.unread_count || 0, contact.last_message || '', contact.last_message_time || 0]
        );
    }

    public getContacts(ownerZaloId: string): Contact[] {
        return this.runReadPlan(this.getContactsPlan(ownerZaloId));
    }

    /** getContacts in the read worker: the whole list of a busy account is about 1000 page reads, seconds on a busy disk. */
    public getContactsAsync(...args: Parameters<DatabaseService['getContacts']>): Promise<ReturnType<DatabaseService['getContacts']>> {
        return this.runReadPlanAsync(this.getContactsPlan(...args), 'heavy');
    }

    private *getContactsPlan(ownerZaloId: string): ReadPlan<ReturnType<DatabaseService['getContacts']>> {
        if (!this.initialized) return [];
        // is_replied as in getContactsFiltered: places that reload the whole contact list (sync, startup) do not lose the state
        return yield readAll(
            `SELECT contacts.*, ${this.replyStateColumnSql()} AS is_replied, ${this.lastOutgoingColumnSql()} AS last_outgoing FROM contacts WHERE owner_zalo_id = ?${this.notUpgradedGroupSql()} ORDER BY last_message_time DESC`,
            [ownerZaloId]
        );
    }

    /** Leaves out Telegram basic groups upgraded to a supergroup (their history shows in the supergroup). */
    private notUpgradedGroupSql(): string {
        return this.hasColumn('contacts', 'telegram_migrated_to') ? " AND COALESCE(telegram_migrated_to, '') = ''" : '';
    }

    /**
     * A Telegram basic group upgraded to a supergroup ("nâng cấp lên siêu nhóm"): Telegram makes a new chat (a new id) and shows the
     * old group's history above the supergroup's. Links both rows (old.telegram_migrated_to, new.telegram_migrated_from): the old
     * group leaves the conversation list and the unread count, and the supergroup's chat window reads on into the old group's
     * messages (getMessagesPlan). Either row may not exist yet. True when the link is new.
     */
    public linkTelegramGroupUpgrade(ownerId: string, oldId: string, newId: string): boolean {
        if (!this.initialized || !oldId || !newId || oldId === newId || !this.hasColumn('contacts', 'telegram_migrated_to')) return false;
        const oldRow = this.queryOne<{ migrated_to?: string }>(
            `SELECT telegram_migrated_to AS migrated_to FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_user'`,
            [ownerId, oldId]);
        const newRow = this.queryOne<{ migrated_from?: string }>(
            `SELECT telegram_migrated_from AS migrated_from FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_user'`,
            [ownerId, newId]);
        const changed = (!!oldRow && (oldRow.migrated_to || '') !== newId) || (!!newRow && (newRow.migrated_from || '') !== oldId);
        if (!changed) return false;
        this.run(`UPDATE contacts SET telegram_migrated_to = ?, unread_count = 0 WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_user'`,
            [newId, ownerId, oldId]);
        this.run(`UPDATE contacts SET telegram_migrated_from = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_user'`,
            [oldId, ownerId, newId]);
        return true;
    }

    /** The basic group a Telegram supergroup was upgraded from ('' = none known). */
    public getTelegramUpgradedFrom(ownerId: string, chatId: string): string {
        if (!this.initialized || !/^-100\d+$/.test(String(chatId || '')) || !this.hasColumn('contacts', 'telegram_migrated_from')) return '';
        const row = this.queryOne<{ old_id?: string }>(
            `SELECT telegram_migrated_from AS old_id FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_user'`,
            [ownerId, chatId]);
        if (row?.old_id) return String(row.old_id);
        // The supergroup row did not exist yet when the upgrade was seen
        const linked = this.queryOne<{ contact_id?: string }>(
            `SELECT contact_id FROM contacts WHERE owner_zalo_id = ? AND telegram_migrated_to = ? AND channel = 'telegram_user' LIMIT 1`,
            [ownerId, chatId]);
        return linked?.contact_id ? String(linked.contact_id) : '';
    }

    /**
     * SQL column is_replied (replied / not replied) for the `contacts` table of the connection in use: shared/chat/replyState. A DB without the
     * reply_marked_at column (an old secondary DB) can still be read; it just does not count the manual marks.
     */
    public replyStateColumnSql(): string {
        return contactReplyStateSql('contacts', this.hasColumn('contacts', 'reply_marked_at'));
    }

    /** SQL column last_outgoing ('<timestamp ms>:<msg_id>' when the latest real message is mine on receipt channels). */
    public lastOutgoingColumnSql(): string {
        return contactLastOutgoingSql('contacts');
    }

    /** Whether the column exists in the table of the DB in use - remembered per connection (the main DB and the secondary DB of withDbPath differ). */
    private static readonly knownColumns = new WeakMap<object, Map<string, boolean>>();

    private hasColumn(table: string, column: string): boolean {
        if (!currentDb()) return false;
        let columns = DatabaseService.knownColumns.get(conn());
        if (!columns) {
            columns = new Map();
            DatabaseService.knownColumns.set(conn(), columns);
        }
        const key = `${table}.${column}`;
        let exists = columns.get(key);
        if (exists === undefined) {
            exists = this.query<{ name: string }>(`PRAGMA table_info(${table})`).some((row) => row.name === column);
            columns.set(key, exists);
        }
        return exists;
    }

    /**
     * Marks as replied / unmarks (no message is sent): in bulk or for one conversation. Mark: reply_marked_at = the time
     * of the conversation's newest message right now (only moves forward) → a message from the other person that arrives AFTER that becomes "chưa trả lời" (Not replied) again. Unmark:
     * 0 (the state follows the last message again). Returns the new state (is_replied) of each conversation.
     */
    public markConversationsReplied(
        ownerZaloId: string,
        contactIds: string[],
        replied: boolean,
    ): Array<{ contact_id: string; is_replied: number | null; reply_marked_at: number }> {
        if (!this.initialized || !ownerZaloId || !this.hasColumn('contacts', 'reply_marked_at')) return [];
        const ids = [...new Set((contactIds || []).map(String).filter(Boolean))];
        const results: Array<{ contact_id: string; is_replied: number | null; reply_marked_at: number }> = [];
        const now = Date.now();
        for (let i = 0; i < ids.length; i += 400) {
            const chunk = ids.slice(i, i + 400);
            const marks = chunk.map(() => '?').join(', ');
            conn().transaction(() => {
                if (replied) {
                    this.run(
                        `UPDATE contacts SET reply_marked_at = MAX(COALESCE(reply_marked_at, 0), COALESCE(
                            (SELECT MAX(m.timestamp) FROM messages m
                              WHERE m.owner_zalo_id = contacts.owner_zalo_id AND m.thread_id = contacts.contact_id),
                            NULLIF(${CONTACT_LAST_MS_SQL}, 0), ?))
                         WHERE owner_zalo_id = ? AND contact_id IN (${marks})`,
                        [now, ownerZaloId, ...chunk],
                    );
                } else {
                    this.run(`UPDATE contacts SET reply_marked_at = 0 WHERE owner_zalo_id = ? AND contact_id IN (${marks})`, [ownerZaloId, ...chunk]);
                }
            })();
            results.push(...this.query<any>(
                `SELECT contact_id, ${this.replyStateColumnSql()} AS is_replied, COALESCE(reply_marked_at, 0) AS reply_marked_at
                 FROM contacts WHERE owner_zalo_id = ? AND contact_id IN (${marks})`,
                [ownerZaloId, ...chunk],
            ));
        }
        return results;
    }

    /**
     * The workflow contact picker: search (accent-insensitive) + filter by type + paging right in the main process,
     * returns only 1 page over IPC instead of the whole contact list (several thousand rows / account).
     */
    public searchContactsForPicker(ownerZaloId: string, opts: PickerSearchOptions = {}): PickerSearchResult {
        return this.runReadPlan(this.searchContactsForPickerPlan(ownerZaloId, opts));
    }

    /** searchContactsForPicker in the read worker: it reads every contact of the account. */
    public searchContactsForPickerAsync(...args: Parameters<DatabaseService['searchContactsForPicker']>): Promise<ReturnType<DatabaseService['searchContactsForPicker']>> {
        return this.runReadPlanAsync(this.searchContactsForPickerPlan(...args), 'heavy');
    }

    private *searchContactsForPickerPlan(ownerZaloId: string, opts: PickerSearchOptions = {}): ReadPlan<ReturnType<DatabaseService['searchContactsForPicker']>> {
        if (!this.initialized || !ownerZaloId) return { items: [], total: 0, counts: { all: 0, user: 0, group: 0 } };
        const rows: PickerContactRow[] = yield readAll(
            `SELECT contact_id, display_name, alias, avatar_url, phone, contact_type, is_friend, last_message_time
             FROM contacts WHERE owner_zalo_id = ? AND ${notCommentChatSql()}${this.notUpgradedGroupSql()}`,
            [ownerZaloId]
        );
        return searchPickerContacts(rows, opts);
    }

    /** getContacts with channel, search and others filters, filtered at DB level for speed */
    public getContactsFiltered(ownerZaloId: string, opts?: {
        channel?: string;
        search?: string;
        othersOnly?: boolean;
        excludeOthers?: boolean;
        unreadOnly?: boolean;
        /** Filter by conversation type (used by Public API v1 to list groups). */
        contactType?: 'user' | 'group' | 'comment';
        /** Only these conversations (e.g. pinned conversations on a later page, not loaded yet), max 200. */
        contactIds?: string[];
        /** Leaves out the conversations hidden with a PIN on Zalo (AI agents never see them). */
        excludeHidden?: boolean;
        /** 1:1 conversations whose real newest message is from the other person (the "Chưa trả lời" (Not replied) filter). */
        unrepliedOnly?: boolean;
        /** Last message within a time range (ms, already computed from the renderer's local date and time). */
        fromTs?: number;
        toTs?: number;
        /** "Có ghi chú" (Has notes): conversations with a Deplao note (crm_notes), optionally written within a time range (ms). */
        notesOnly?: boolean;
        notesFromTs?: number;
        notesToTs?: number;
        /** Unread conversations with an @mention (IFNULL(has_mention, 0) = 1 AND unread_count > 0). */
        mentionsOnly?: boolean;
        /** Customers of a Page who came from an ad (contacts.ad_ids not empty, shared/chat/adChat). */
        adsOnly?: boolean;
        /** "Có lịch hẹn" (Has appointments): conversations linked to an erp_calendar_events row, optionally overlapping the window (ms). */
        appointmentsOnly?: boolean;
        appointmentsFromTs?: number;
        appointmentsToTs?: number;
        limit?: number;
        offset?: number;
    }): Contact[] {
        return this.runReadPlan(this.getContactsFilteredPlan(ownerZaloId, opts));
    }

    /** getContactsFiltered in the read worker (conversation list, filters, conversation search). */
    public getContactsFilteredAsync(ownerZaloId: string, opts?: Parameters<DatabaseService['getContactsFiltered']>[1]): Promise<Contact[]> {
        return this.runReadPlanAsync(this.getContactsFilteredPlan(ownerZaloId, opts));
    }

    private *getContactsFilteredPlan(ownerZaloId: string, opts?: Parameters<DatabaseService['getContactsFiltered']>[1]): ReadPlan<Contact[]> {
        if (!this.initialized) return [];
        const conditions: string[] = ['owner_zalo_id = ?'];
        const notUpgraded = this.notUpgradedGroupSql();
        if (notUpgraded) conditions.push(notUpgraded.replace(/^ AND /, ''));
        const params: any[] = [ownerZaloId];

        if (opts?.channel && opts.channel !== 'all') {
            conditions.push('channel = ?');
            params.push(opts.channel);
        }
        const search = opts?.search ? this.contactSearchSql(opts.search) : null;
        if (search) {
            conditions.push(search.sql);
            params.push(...search.params);
        }
        if (opts?.othersOnly) {
            conditions.push('is_in_others = 1');
        }
        if (opts?.excludeOthers) {
            conditions.push('is_in_others = 0');
        }
        if (opts?.unreadOnly) {
            conditions.push('unread_count > 0');
        }
        if (opts?.contactType === 'group') {
            conditions.push("contact_type = 'group'");
        } else if (opts?.contactType === 'user') {
            conditions.push("(contact_type IS NULL OR contact_type != 'group')", notCommentChatSql());
        } else if (opts?.contactType === COMMENT_CHAT_TYPE) {
            conditions.push(`contact_type = '${COMMENT_CHAT_TYPE}'`);
        }
        if (Array.isArray(opts?.contactIds)) {
            const ids = [...new Set(opts!.contactIds.map(String).filter(Boolean))].slice(0, 200);
            if (ids.length === 0) return [];
            conditions.push(`contact_id IN (${ids.map(() => '?').join(', ')})`);
            params.push(...ids);
        }
        if (opts?.excludeHidden && this.hasColumn('contacts', 'zalo_hidden')) {
            conditions.push('COALESCE(zalo_hidden, 0) != 1');
        }
        const fromTs = Number(opts?.fromTs);
        if (Number.isFinite(fromTs) && fromTs > 0) {
            conditions.push(`${CONTACT_LAST_MS_SQL} >= ?`);
            params.push(Math.floor(fromTs));
        }
        const toTs = Number(opts?.toTs);
        if (Number.isFinite(toTs) && toTs > 0) {
            conditions.push(`${CONTACT_LAST_MS_SQL} <= ?`);
            params.push(Math.floor(toTs));
        }
        if (opts?.unrepliedOnly) {
            conditions.push(personChatSql(this.hasColumn('contacts', 'is_cov_bot')));
        }
        if (opts?.notesOnly) {
            // Notes are few: the account's matching note conversations first (idx_crm_notes), then those contacts.
            const noteConditions = ['owner_zalo_id = ?'];
            const noteParams: any[] = [ownerZaloId];
            const notesFrom = Number(opts.notesFromTs);
            if (Number.isFinite(notesFrom) && notesFrom > 0) {
                noteConditions.push('created_at >= ?');
                noteParams.push(Math.floor(notesFrom));
            }
            const notesTo = Number(opts.notesToTs);
            if (Number.isFinite(notesTo) && notesTo > 0) {
                noteConditions.push('created_at <= ?');
                noteParams.push(Math.floor(notesTo));
            }
            conditions.push(`contact_id IN (SELECT contact_id FROM crm_notes WHERE ${noteConditions.join(' AND ')})`);
            params.push(...noteParams);
        }
        if (opts?.mentionsOnly) {
            conditions.push('IFNULL(has_mention, 0) = 1 AND unread_count > 0');
        }
        if (opts?.adsOnly) {
            conditions.push("COALESCE(ad_ids, '') <> ''");
        }
        if (opts?.appointmentsOnly) {
            const apptConditions = [
                "linked_contact_id IS NOT NULL AND linked_contact_id != ''",
                "(linked_account_id IS NULL OR linked_account_id = '' OR linked_account_id = ?)",
            ];
            const apptParams: any[] = [ownerZaloId];
            const apptFrom = Number(opts.appointmentsFromTs);
            if (Number.isFinite(apptFrom) && apptFrom > 0) {
                apptConditions.push('end_at >= ?');
                apptParams.push(Math.floor(apptFrom));
            }
            const apptTo = Number(opts.appointmentsToTs);
            if (Number.isFinite(apptTo) && apptTo > 0) {
                apptConditions.push('start_at <= ?');
                apptParams.push(Math.floor(apptTo));
            }
            conditions.push(`contact_id IN (SELECT linked_contact_id FROM erp_calendar_events WHERE ${apptConditions.join(' AND ')})`);
            params.push(...apptParams);
        }

        const where = conditions.join(' AND ');
        const requestedLimit = Number(opts?.limit);
        const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
            ? Math.min(Math.floor(requestedLimit), 501)
            : 0;
        const requestedOffset = Number(opts?.offset);
        const offset = Number.isFinite(requestedOffset) && requestedOffset > 0
            ? Math.floor(requestedOffset)
            : 0;
        const pagination = limit > 0 ? ' LIMIT ? OFFSET ?' : '';
        if (limit > 0) params.push(limit, offset);
        // is_replied: replied / not replied based on the real newest message (shared/chat/replyState), computed here so the list is correct
        // on app open (previously kept only in memory, lost after a restart)
        const select = `SELECT contacts.*, ${this.replyStateColumnSql()} AS is_replied, ${this.lastOutgoingColumnSql()} AS last_outgoing FROM contacts WHERE ${where}`;
        return yield readAll(
            opts?.unrepliedOnly
                ? `SELECT * FROM (${select}) WHERE is_replied = 0 ORDER BY last_message_time DESC${pagination}`
                : `${select} ORDER BY last_message_time DESC${pagination}`,
            params
        );
    }

    /**
     * Find a contact in the DB by phone number (normalized).
     * Matches both the stored phone (normalized) and the raw phone typed by the user.
     */
    public searchContactByPhone(ownerZaloId: string, phone: string): Contact | null {
        if (!this.initialized || !phone) return null;
        const normalized = this.normalizeVietnamPhone(phone);
        if (!normalized) return null;
        // Exact match or match on the last digits (for a typed number that is missing the leading digits)
        return this.queryOne<Contact>(
            `SELECT * FROM contacts
             WHERE owner_zalo_id = ?
               AND (phone = ? OR phone = ? OR phone = ? OR phone LIKE ?)
             LIMIT 1`,
            // 0xxxxxxxxx as stored by the older channels, 84xxxxxxxxx / +84xxxxxxxxx as stored by WhatsApp and Instagram
            [ownerZaloId, normalized, `84${normalized.replace(/^0+/, '')}`, `+84${normalized.replace(/^0+/, '')}`, `%${normalized.slice(-7)}`]
        ) || null;
    }

    /** Update one or more flag columns (is_muted, mute_until, is_in_others, has_mention) for a contact row */
    public setContactFlags(ownerZaloId: string, contactId: string, flags: { is_muted?: number; mute_until?: number; is_in_others?: number; has_mention?: number }): void {
        if (!this.initialized || !contactId) return;
        const sets: string[] = [];
        const vals: any[] = [];
        if (flags.is_muted !== undefined)    { sets.push('is_muted=?');    vals.push(flags.is_muted); }
        if (flags.mute_until !== undefined)  { sets.push('mute_until=?');  vals.push(flags.mute_until); }
        if (flags.is_in_others !== undefined){ sets.push('is_in_others=?');vals.push(flags.is_in_others); }
        if (flags.has_mention !== undefined) { sets.push('has_mention=?'); vals.push(flags.has_mention); }
        if (sets.length === 0) return;
        vals.push(ownerZaloId, contactId);
        this.run(`UPDATE contacts SET ${sets.join(', ')} WHERE owner_zalo_id=? AND contact_id=?`, vals);
    }

    /** Auto-delete messages on Zalo (ms, ZL-05) of a conversation; true when the value really changed. */
    public setContactAutoDeleteTtl(ownerZaloId: string, contactId: string, ttl: number): boolean {
        if (!this.initialized || !contactId) return false;
        const next = Math.max(0, Number(ttl) || 0);
        const row = this.queryOne<{ zalo_auto_delete_ttl: number | null }>(
            'SELECT zalo_auto_delete_ttl FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?', [ownerZaloId, contactId],
        );
        if (!row || (Number(row.zalo_auto_delete_ttl) || 0) === next) return false;
        this.run('UPDATE contacts SET zalo_auto_delete_ttl = ? WHERE owner_zalo_id = ? AND contact_id = ?', [next, ownerZaloId, contactId]);
        return true;
    }

    /**
     * Replaces the whole list of conversations with auto-delete turned on for an account (getAutoDeleteChat): conversations no longer in the list
     * go to 0. Returns the conversations whose value changed (to notify the UI).
     */
    public replaceContactAutoDeleteTtls(ownerZaloId: string, ttls: ReadonlyMap<string, number>): Array<{ contactId: string; ttl: number }> {
        if (!this.initialized) return [];
        const changed: Array<{ contactId: string; ttl: number }> = [];
        const enabled = this.query<{ contact_id: string }>(
            'SELECT contact_id FROM contacts WHERE owner_zalo_id = ? AND zalo_auto_delete_ttl > 0', [ownerZaloId],
        );
        conn().transaction(() => {
            for (const row of enabled) {
                if (ttls.has(row.contact_id)) continue;
                this.run('UPDATE contacts SET zalo_auto_delete_ttl = 0 WHERE owner_zalo_id = ? AND contact_id = ?', [ownerZaloId, row.contact_id]);
                changed.push({ contactId: row.contact_id, ttl: 0 });
            }
            for (const [contactId, ttl] of ttls) {
                if (this.setContactAutoDeleteTtl(ownerZaloId, contactId, ttl)) changed.push({ contactId, ttl });
            }
        })();
        return changed;
    }

    /** Auto-delete time (ms) that Zalo attaches to a message - for display only; Deplao does not delete messages by TTL. */
    public setMessageTtl(ownerZaloId: string, msgId: string, ttl: number): void {
        if (!this.initialized || !msgId || !(ttl > 0) || !this.hasColumn('messages', 'ttl')) return;
        this.run('UPDATE messages SET ttl = ? WHERE owner_zalo_id = ? AND msg_id = ?', [ttl, ownerZaloId, msgId]);
    }

    /** Auto-delete (ms) currently on for a Zalo conversation; 0 = off / unknown. Messages sent from Deplao carry this ttl (FR-ZL05.7). */
    public getContactAutoDeleteTtl(ownerZaloId: string, contactId: string): number {
        if (!this.initialized || !contactId) return 0;
        const row = this.queryOne<{ zalo_auto_delete_ttl: number | null }>(
            'SELECT zalo_auto_delete_ttl FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?', [ownerZaloId, contactId],
        );
        return Math.max(0, Number(row?.zalo_auto_delete_ttl) || 0);
    }

    /**
     * The messages in `msgIds` (msg_id or cli_msg_id) have passed their auto-delete time on Zalo: their delete / unsend events come from Zalo
     * cleaning up expired messages → Deplao keeps the content and does not mark them "đã thu hồi" (unsent) (FR-ZL05.6).
     */
    public zaloTtlExpiredMessageIds(
        ownerZaloId: string, msgIds: string[], threadId?: string, now: number = Date.now(), graceMs: number = ZALO_TTL_EXPIRY_GRACE_MS,
    ): Set<string> {
        const expired = new Set<string>();
        if (!this.initialized || msgIds.length === 0 || !this.hasColumn('messages', 'ttl')) return expired;
        for (const raw of msgIds) {
            const msgId = String(raw || '');
            if (!msgId) continue;
            const scope = this.messageIdScope(ownerZaloId, msgId, threadId);
            // msg_id then cli_msg_id (2 index lookups): OR makes SQLite scan every message of the account
            const row = this.queryOne<{ timestamp: number; ttl: number }>(
                `SELECT timestamp, ttl FROM messages WHERE owner_zalo_id = ? AND msg_id = ? AND ttl > 0${scope.sql} LIMIT 1`,
                [ownerZaloId, msgId, ...scope.params],
            ) ?? this.queryOne<{ timestamp: number; ttl: number }>(
                `SELECT timestamp, ttl FROM messages WHERE owner_zalo_id = ? AND cli_msg_id = ? AND ttl > 0${scope.sql} LIMIT 1`,
                [ownerZaloId, msgId, ...scope.params],
            );
            if (row && isZaloTtlExpired(row.timestamp, row.ttl, now, graceMs)) expired.add(msgId);
        }
        return expired;
    }

    /** Conversation hidden by PIN on Zalo (ZL-03); true when the value really changed. */
    public setContactHidden(ownerZaloId: string, contactId: string, hidden: boolean): boolean {
        if (!this.initialized || !contactId || !this.hasColumn('contacts', 'zalo_hidden')) return false;
        const next = hidden ? 1 : 0;
        const row = this.queryOne<{ zalo_hidden: number | null }>(
            'SELECT zalo_hidden FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?', [ownerZaloId, contactId],
        );
        if (!row || (Number(row.zalo_hidden) || 0) === next) return false;
        this.run('UPDATE contacts SET zalo_hidden = ? WHERE owner_zalo_id = ? AND contact_id = ?', [next, ownerZaloId, contactId]);
        return true;
    }

    /** Conversations of an account hidden by PIN on Zalo. */
    public getHiddenContactIds(ownerZaloId: string): string[] {
        if (!this.initialized || !this.hasColumn('contacts', 'zalo_hidden')) return [];
        return this.query<{ contact_id: string }>(
            'SELECT contact_id FROM contacts WHERE owner_zalo_id = ? AND zalo_hidden = 1', [ownerZaloId],
        ).map(row => String(row.contact_id));
    }

    /** Replaces the whole list of hidden conversations of an account (getHiddenConversations); returns the conversations whose value changed. */
    public replaceContactHidden(ownerZaloId: string, hiddenIds: ReadonlySet<string>): Array<{ contactId: string; hidden: boolean }> {
        if (!this.initialized || !this.hasColumn('contacts', 'zalo_hidden')) return [];
        const changed: Array<{ contactId: string; hidden: boolean }> = [];
        const current = this.getHiddenContactIds(ownerZaloId);
        conn().transaction(() => {
            for (const contactId of current) {
                if (hiddenIds.has(contactId)) continue;
                this.run('UPDATE contacts SET zalo_hidden = 0 WHERE owner_zalo_id = ? AND contact_id = ?', [ownerZaloId, contactId]);
                changed.push({ contactId, hidden: false });
            }
            for (const contactId of hiddenIds) {
                if (this.setContactHidden(ownerZaloId, contactId, true)) changed.push({ contactId, hidden: true });
            }
        })();
        return changed;
    }

    /** Replaces Zalo mute flags (getMute) for an account; returns only contacts whose mute state changed. */
    public replaceZaloMutedContacts(
        ownerZaloId: string,
        mutedMap: ReadonlyMap<string, { is_muted: number; mute_until: number }>,
    ): Array<{ contactId: string; is_muted: number; mute_until: number }> {
        if (!this.initialized || !ownerZaloId) return [];
        const changed: Array<{ contactId: string; is_muted: number; mute_until: number }> = [];
        const currentRows = this.query<{ contact_id: string; is_muted: number; mute_until: number }>(
            `SELECT contact_id, is_muted, mute_until FROM contacts
             WHERE owner_zalo_id = ? AND (is_muted = 1 OR mute_until > 0)`,
            [ownerZaloId],
        );
        const currentById = new Map<string, { is_muted: number; mute_until: number }>();
        for (const row of currentRows) {
            currentById.set(String(row.contact_id), {
                is_muted: Number(row.is_muted) || 0,
                mute_until: Number(row.mute_until) || 0,
            });
        }
        const updateStmt = conn().prepare(
            `UPDATE contacts SET is_muted = ?, mute_until = ? WHERE owner_zalo_id = ? AND contact_id = ?`,
        );
        conn().transaction(() => {
            for (const [contactId] of currentById) {
                if (mutedMap.has(contactId)) continue;
                const info = updateStmt.run(0, 0, ownerZaloId, contactId);
                if (info.changes > 0) changed.push({ contactId, is_muted: 0, mute_until: 0 });
            }
            for (const [contactId, next] of mutedMap) {
                const cur = currentById.get(contactId);
                // Skip if unchanged (for timed mutes, allow <= 5s clock jitter so periodic syncs don't churn)
                if (
                    cur
                    && cur.is_muted === next.is_muted
                    && (next.mute_until === 0 ? cur.mute_until === 0 : Math.abs(cur.mute_until - next.mute_until) <= 5000)
                ) {
                    continue;
                }
                const info = updateStmt.run(next.is_muted, next.mute_until, ownerZaloId, contactId);
                if (info.changes > 0) changed.push({ contactId, is_muted: next.is_muted, mute_until: next.mute_until });
            }
        })();
        return changed;
    }

    /** Replaces Zalo "Khác" / archived flags (getArchivedChatList) for an account; returns only contacts whose flag changed. */
    public replaceZaloArchivedContacts(
        ownerZaloId: string,
        archivedIds: ReadonlySet<string>,
    ): Array<{ contactId: string; is_in_others: number }> {
        if (!this.initialized || !ownerZaloId) return [];
        const changed: Array<{ contactId: string; is_in_others: number }> = [];
        const currentRows = this.query<{ contact_id: string }>(
            `SELECT contact_id FROM contacts WHERE owner_zalo_id = ? AND is_in_others = 1`,
            [ownerZaloId],
        );
        const currentSet = new Set(currentRows.map((row) => String(row.contact_id)));
        const updateStmt = conn().prepare(
            `UPDATE contacts SET is_in_others = ? WHERE owner_zalo_id = ? AND contact_id = ?`,
        );
        conn().transaction(() => {
            for (const contactId of currentSet) {
                if (archivedIds.has(contactId)) continue;
                const info = updateStmt.run(0, ownerZaloId, contactId);
                if (info.changes > 0) changed.push({ contactId, is_in_others: 0 });
            }
            for (const contactId of archivedIds) {
                if (currentSet.has(contactId)) continue;
                const info = updateStmt.run(1, ownerZaloId, contactId);
                if (info.changes > 0) changed.push({ contactId, is_in_others: 1 });
            }
        })();
        return changed;
    }

    /** Get flag columns for a specific contact */
    public getContactFlags(ownerZaloId: string, contactId: string): { is_muted: number; mute_until: number; is_in_others: number } | null {
        if (!this.initialized) return null;
        return this.queryOne<any>(
            'SELECT is_muted, mute_until, is_in_others FROM contacts WHERE owner_zalo_id=? AND contact_id=?',
            [ownerZaloId, contactId]
        ) || null;
    }

    /** Get all contacts that have flags set (for bulk load on startup) */
    public getContactsWithFlags(ownerZaloId: string): { contact_id: string; is_muted: number; mute_until: number; is_in_others: number; telegram_archived: number; zalo_hidden?: number }[] {
        return this.runReadPlan(this.getContactsWithFlagsPlan(ownerZaloId));
    }

    /** getContactsWithFlags in the read worker. */
    public getContactsWithFlagsAsync(...args: Parameters<DatabaseService['getContactsWithFlags']>): Promise<ReturnType<DatabaseService['getContactsWithFlags']>> {
        return this.runReadPlanAsync(this.getContactsWithFlagsPlan(...args));
    }

    private *getContactsWithFlagsPlan(ownerZaloId: string): ReadPlan<ReturnType<DatabaseService['getContactsWithFlags']>> {
        if (!this.initialized) return [];
        // zalo_hidden: conversation hidden by PIN (ZL-03): if the DB has no such column yet (test build), skip it
        const hidden = this.hasColumn('contacts', 'zalo_hidden');
        return yield readAll(
            `SELECT contact_id, is_muted, mute_until, is_in_others, telegram_archived${hidden ? ', zalo_hidden' : ''} FROM contacts
             WHERE owner_zalo_id=? AND (is_muted=1 OR mute_until>0 OR is_in_others=1 OR telegram_archived=1${hidden ? ' OR zalo_hidden=1' : ''})`,
            [ownerZaloId]
        );
    }

    /**
     * Saves the alias for a contact.
     * alias='' means delete the alias.
     * Never overwrites display_name - alias is a separate field.
     */
    public setContactAlias(ownerZaloId: string, contactId: string, alias: string): void {
        if (!this.initialized || !contactId) return;
        this.run(
            `UPDATE contacts SET alias=? WHERE owner_zalo_id=? AND contact_id=?`,
            [alias || '', ownerZaloId, contactId]
        );
    }

    /**
     * Updates the display_name and avatar_url of a contact in the DB.
     * Called when name / avatar info arrives (from senderInfo in a message event or the getUserInfo API).
     * `manualDetails`: what a person has edited by hand (shared/crm/personDetails). A save by hand that fails throws, so that it can be told.
     */
    public updateContactProfile(ownerZaloId: string, contactId: string, displayName: string, avatarUrl: string, phone: string = '', contactType: string = '', gender?: number | null, birthday?: string | null, isBot?: number | null, manualDetails: ManualDetails = false): void {
        if (!this.initialized || !contactId || contactId === 'undefined') return;
        // Comments under a post stay comments whoever writes the profile: as a 'user' they would enter customer lists and campaigns
        if (isFbpCommentThread(contactId)) contactType = COMMENT_CHAT_TYPE;
        const byHand = manualFields(manualDetails);
        try {
            const normalizedPhone = this.normalizeContactPhone(phone, ownerZaloId);
            // A save by hand of another field leaves the phone number of the row alone
            const addedPhone = byHand.length ? '' : normalizedPhone;
            this.run(
                `INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, phone, is_friend, contact_type, unread_count, channel)
                 VALUES (?,?,?,?,?,0,?,0, COALESCE((SELECT channel FROM accounts WHERE zalo_id = ?), 'zalo'))
                 ON CONFLICT(owner_zalo_id, contact_id) DO UPDATE SET
                   display_name=CASE WHEN ?!='' THEN ? ELSE contacts.display_name END,
                   avatar_url=CASE WHEN ?!='' THEN ? ELSE contacts.avatar_url END,
                   phone=CASE WHEN ?!='' THEN ? ELSE contacts.phone END,
                   contact_type=CASE WHEN ?!='' THEN ? ELSE contacts.contact_type END,
                   -- Dòng cũ mang kênh mặc định 'zalo' của tài khoản Telegram / Facebook: sửa theo kênh của tài khoản
                   channel=CASE WHEN COALESCE(contacts.channel, 'zalo') = 'zalo' THEN excluded.channel ELSE contacts.channel END`,
                [
                    ownerZaloId, contactId,
                    displayName || contactId, avatarUrl || '', normalizedPhone,
                    contactType || 'user',
                    // A new row carries the channel of the owning account: the column default is 'zalo', so Telegram people (member profiles
                    // in a group, "Nhắn tin" (Message) from a profile) used to become Zalo contacts of a Telegram account
                    ownerZaloId,
                    // ON CONFLICT params: display_name
                    displayName, displayName,
                    // avatar_url
                    avatarUrl, avatarUrl,
                    // phone
                    addedPhone, addedPhone,
                    // contact_type
                    contactType, contactType,
                ]
            );

            // Syncs only add data; what a person edits is written as given, so that a field can also be emptied
            if (byHand.length) {
                const given = { phone: normalizedPhone, gender: gender ?? null, birthday: birthday?.trim() || null };
                this.run(
                    `UPDATE contacts SET ${byHand.map((field) => `${field}=?`).join(', ')} WHERE owner_zalo_id=? AND contact_id=?`,
                    [...byHand.map((field) => given[field]), ownerZaloId, contactId]
                );
            } else if (gender !== undefined && gender !== null) {
                this.run(
                    `UPDATE contacts SET gender=? WHERE owner_zalo_id=? AND contact_id=?`,
                    [gender, ownerZaloId, contactId]
                );
            }
            if (!byHand.length && birthday !== undefined && birthday !== null && birthday !== '') {
                this.run(
                    `UPDATE contacts SET birthday=? WHERE owner_zalo_id=? AND contact_id=?`,
                    [birthday, ownerZaloId, contactId]
                );
            }
            if (isBot !== undefined && isBot !== null) {
                this.run(
                    `UPDATE contacts SET is_cov_bot=? WHERE owner_zalo_id=? AND contact_id=?`,
                    [isBot, ownerZaloId, contactId]
                );
            }
            // Facebook Page: comments under each post are rows of their own; phone, gender and birthday are those of the person in all of them
            if (fbpPageId(ownerZaloId)) sharePersonDetails(this, ownerZaloId, contactId, byHand);
        } catch (err: any) {
            Logger.error(`[DatabaseService] updateContactProfile error: ${err.message}`);
            if (byHand.length) throw err;
        }
    }

    /**
     * Writes the results of a bulk refresh (zalo:getUserInfo) into the DB by UID.
     * - Only UPDATEs rows that already exist (contacts + friends), does not create new rows.
     * - A name is only written when the API returns a non-empty name; an avatar only when there is a URL.
     * - Every UID the API was asked about (`checkedIds`, even with no profile) gets stamped with
     *   `info_refreshed_at`, so accounts that no longer exist are not asked again and again.
     * @returns number of contacts rows whose name / avatar was updated
     */
    public applyContactInfoRefresh(
        ownerZaloId: string,
        profiles: Array<{ contactId: string; displayName?: string; avatarUrl?: string }>,
        checkedIds: string[] = [],
        refreshedAt: number = Date.now(),
    ): number {
        if (!this.initialized || !ownerZaloId) return 0;
        let updated = 0;
        try {
            this.transaction(() => {
                const updateContact = conn().prepare(
                    `UPDATE contacts SET
                        display_name = CASE WHEN ? != '' THEN ? ELSE display_name END,
                        avatar_url = CASE WHEN ? != '' THEN ? ELSE avatar_url END,
                        info_refreshed_at = ?
                     WHERE owner_zalo_id = ? AND contact_id = ?`
                );
                const updateFriend = conn().prepare(
                    `UPDATE friends SET
                        display_name = CASE WHEN ? != '' THEN ? ELSE display_name END,
                        avatar = CASE WHEN ? != '' THEN ? ELSE avatar END
                     WHERE owner_zalo_id = ? AND user_id = ?`
                );
                const stamp = conn().prepare(
                    `UPDATE contacts SET info_refreshed_at = ?
                     WHERE owner_zalo_id = ? AND contact_id = ? AND COALESCE(info_refreshed_at, 0) < ?`
                );
                for (const p of profiles) {
                    const contactId = String(p?.contactId || '').trim();
                    if (!contactId || contactId === 'undefined') continue;
                    const name = String(p.displayName || '').trim();
                    const avatar = String(p.avatarUrl || '').trim();
                    if (!name && !avatar) continue;
                    const res = updateContact.run(name, name, avatar, avatar, refreshedAt, ownerZaloId, contactId);
                    if (Number(res.changes) > 0) updated++;
                    updateFriend.run(name, name, avatar, avatar, ownerZaloId, contactId);
                }
                for (const id of checkedIds) {
                    const contactId = String(id || '').trim();
                    if (contactId) stamp.run(refreshedAt, ownerZaloId, contactId, refreshedAt);
                }
            });
        } catch (err: any) {
            Logger.error(`[DatabaseService] applyContactInfoRefresh error: ${err.message}`);
        }
        return updated;
    }

    /** Converts raw content (JSON) into display text for last_message */
    private formatLastMessageContent(content: string, msgType: string): string {
        const mt = (msgType || '').toLowerCase();

        // ── Explicit type checks (fast path, no JSON parse needed) ──────────
        if (mt === 'call.recording') return tr('🎙 Ghi âm cuộc gọi');
        if (mt.includes('call')) return tr('📞 Cuộc gọi');
        if (mt === 'chat.voice' || mt.includes('voice') || mt.includes('audio')) return tr('🎙 Tin nhắn thoại');
        if (mt === 'chat.sticker' || mt.includes('sticker')) return tr('🎭 Nhãn dán');
        if (mt.includes('gif')) return '🎬 GIF';
        if (mt.includes('video')) return '🎥 Video';
        if (mt === 'photo' || mt === 'image' || mt === 'chat.photo' || mt.includes('photo')) return tr('📸 Hình ảnh');
        if (mt === 'share.file' || mt === 'file') {
            try {
                const p = JSON.parse(content);
                return p?.title ? `📂 ${p.title}` : tr('📂 File đính kèm');
            } catch { return tr('📂 File đính kèm'); }
        }

        // ── System card (chat.ecard): reminders, group notices ────────────────
        if (mt === 'chat.ecard') {
            try {
                const p = JSON.parse(content);
                if (p?.title) return `🔔 ${p.title}`;
            } catch {}
            return tr('🔔 Thông báo');
        }

        // ── Link types (chat.recommended, chat.link, share.link) ───────────────
        if (mt === 'chat.recommended' || mt === 'chat.recommend' || mt === 'chat.link' || mt === 'share.link') {
            try {
                const p = JSON.parse(content);
                const act = String(p?.action || '');
                // Call actions inside chat.recommended
                if (act === 'recommened.misscall') return tr('📵 Cuộc gọi nhỡ');
                if (act === 'recommened.calltime') {
                    let prm: any = {};
                    try { prm = typeof p.params === 'string' ? JSON.parse(p.params) : (p.params || {}); } catch {}
                    const secs = prm.duration || 0;
                    if (secs > 0) { const m = Math.floor(secs / 60), s = secs % 60; return tr('📞 Cuộc gọi ({{v1}}{{s}}s)', { v1: m > 0 ? `${m}p ` : '', s }); }
                    return tr('📞 Cuộc gọi');
                }
                if (p?.title) return `🔗 ${p.title}`;
            } catch {}
            return '🔗 Link';
        }

        // ── Bank card (chat.webcontent) ─────────────────────────────────────────
        if (mt === 'chat.webcontent') {
            try {
                const p = JSON.parse(content);
                if (p?.action === 'zinstant.bankcard') return tr('🏦 Tài khoản ngân hàng');
                if (p?.title) return p.title;
            } catch {}
        }
        // ── Official Account news / notifications (zinstant) ─────────────────
        if (mt === 'chat.webcontent' || mt === 'chat.webcontent.v2') {
            const zinstant = zinstantPreviewText(content, mt);
            if (zinstant) return zinstant;
        }

        // ── Official Account news (chat.list.action): content is an array of articles ──
        if (mt === 'chat.list.action') {
            try {
                const p = JSON.parse(content);
                const items = Array.isArray(p) ? p : [p];
                const first = items.find((it: any) => it && typeof it === 'object' && String(it.title || '').trim());
                if (first) return `📰 ${String(first.title).trim()}`;
            } catch {}
            return tr('📰 Bản tin');
        }

        // ── Poll ───────────────────────────────────────────────────────────────
        if (mt === 'group.poll') return tr('📊 Bình chọn');

        // ── Todo ──────────────────────────────────────────────────────────────
        if (mt === 'chat.todo') return tr('📝 Công việc');

        // ── Location ──────────────────────────────────────────────────────────
        if (mt === 'chat.location.new') {
            try {
                const p = JSON.parse(content);
                if (p?.description) return `📍 ${p.description}`;
                const params = typeof p?.params === 'string' ? JSON.parse(p.params) : (p?.params || {});
                if (params?.latitude && params?.longitude) return `📍 ${params.latitude.slice(0, 8)}, ${params.longitude.slice(0, 8)}`;
            } catch {}
            return tr('📍 [Vị trí]');
        }

        // ── JSON content: parse and detect type from fields ──────────────────
        try {
            const p = JSON.parse(content);
            if (p && typeof p === 'object') {
                // chat.recommended call actions (action field inside content)
                const action = String(p.action || '');
                if (action === 'recommened.misscall') return tr('📵 Cuộc gọi nhỡ');
                if (action === 'recommened.calltime') {
                    let params: any = {};
                    try { params = typeof p.params === 'string' ? JSON.parse(p.params) : (p.params || {}); } catch {}
                    const secs = params.duration || 0;
                    if (secs > 0) {
                        const m = Math.floor(secs / 60), s = secs % 60;
                        return tr('📞 Cuộc gọi ({{v1}}{{s}}s)', { v1: m > 0 ? `${m}p ` : '', s });
                    }
                    return tr('📞 Cuộc gọi');
                }
                // Legacy call object
                if (p.call_id || p.callId || p.callType !== undefined) {
                    const missed = p.missed || p.status === 2;
                    const secs = p.duration || p.call_duration;
                    if (missed) return tr('📵 Cuộc gọi nhỡ');
                    if (secs) { const m = Math.floor(secs / 60), s = secs % 60; return tr('📞 Cuộc gọi ({{v1}}{{s}}s)', { v1: m > 0 ? `${m}p ` : '', s }); }
                    return tr('📞 Cuộc gọi');
                }
                // Sticker detected from content
                if (p.sticker_id || p.stickerId) return tr('🎭 Nhãn dán');
                // Link action (recommened.link)
                if (action === 'recommened.link' || action === 'recommended.link') {
                    if (p.title) return `🔗 ${p.title}`;
                    return '🔗 Link';
                }
                // Bank card action
                if (action === 'zinstant.bankcard') return tr('🏦 Tài khoản ngân hàng');
                // parse params (may be string)
                let params: any = p.params;
                if (typeof params === 'string') { try { params = JSON.parse(params); } catch { params = null; } }
                // File: has title + file-specific fields (fileSize, fileExt, fileUrl, normalUrl)
                if (p.title && (params?.fileSize || params?.fileExt || params?.fileUrl || p.normalUrl || p.fileUrl)) return `📂 ${p.title}`;
                // Link heuristic: title + href without image params → link, not image
                if (p.title && p.href && !params?.rawUrl && !params?.hd) return `🔗 ${p.title}`;
                // Image heuristic: has rawUrl/hd, or href/thumb without title
                if (params?.rawUrl || params?.hd) return tr('🖼 Hình ảnh');
                if ((p.href || p.thumb) && !p.title) return tr('🖼 Hình ảnh');
                // Plain text stored as JSON string
                if (typeof p === 'string') return p.length > 100 ? p.substring(0, 100) + '...' : p;
                // title without file markers → show title as text (e.g. reminder, link preview)
                if (p.title && typeof p.title === 'string') return p.title;
                if (p.msg && typeof p.msg === 'string') return p.msg;
                if (p.content && typeof p.content === 'string') return p.content;
                return tr('[Đính kèm]');
            }
            if (typeof p === 'string') return p.length > 100 ? p.substring(0, 100) + '...' : p;
        } catch {}
        return content.length > 100 ? content.substring(0, 100) + '...' : content;
    }

    /**
     * Old Telegram records used a media caption as the conversation preview.
     * Rebuild only rows whose latest message is media, while keeping any group
     * sender prefix already present in the row.
     * Runs after every reconnection and reads the newest message of every Telegram conversation, so it reads in the worker: a few thousand
     * conversations held the window for minutes while a busy disk looked them up. Never rejects.
     */
    public async repairTelegramLastMessagePreviews(ownerZaloId: string, channel?: 'telegram_user' | 'telegram_bot'): Promise<number> {
        if (!this.initialized || !ownerZaloId) return 0;
        const channels = channel ? [channel] : ['telegram_user', 'telegram_bot'];
        const mediaTypes = [
            'photo', 'video', 'video_note', 'audio', 'voice', 'sticker', 'file', 'document',
            'telegram.contact', 'telegram.location', 'telegram.venue', 'telegram.poll',
            'telegram.dice', 'telegram.game', 'telegram.invoice', 'telegram.story',
            'telegram.giveaway', 'telegram.webpage',
        ];
        let repaired = 0;
        const target = conn();
        try {
            for (const currentChannel of channels) {
                const rows = await this.queryAsync<any>(`
                    SELECT c.contact_id, c.last_message, m.content, m.msg_type
                    FROM contacts c
                    JOIN messages m ON m.rowid = (
                        SELECT m2.rowid
                        FROM messages m2
                        WHERE m2.owner_zalo_id = c.owner_zalo_id
                          AND m2.thread_id = c.contact_id
                          AND m2.channel = c.channel
                        ORDER BY m2.timestamp DESC, m2.rowid DESC
                        LIMIT 1
                    )
                    WHERE c.owner_zalo_id = ? AND c.channel = ?
                      AND m.msg_type IN (${mediaTypes.map(() => '?').join(', ')})
                `, [ownerZaloId, currentChannel, ...mediaTypes], 'heavy');

                if (currentDb() !== target) return repaired; // another workspace was opened while reading

                const commit = this.beginWriteBatch();
                try {
                    for (const row of rows) {
                        const caption = String(row.content || '');
                        const marker = getTelegramMessagePreview(row.msg_type, caption);
                        const previous = String(row.last_message || '');
                        if (previous.endsWith(marker)) continue; // right already, with or without the sender in front
                        // Group previews can start with "Sender: "; preserve it.
                        const prefix = caption && previous.endsWith(caption)
                            ? previous.slice(0, previous.length - caption.length)
                            : '';
                        const preview = `${prefix}${marker}`;
                        // Only the preview that was read: a message may have arrived while the worker was reading
                        repaired += this.runChanges(
                            `UPDATE contacts SET last_message = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = ? AND COALESCE(last_message, '') = ?`,
                            [preview, ownerZaloId, row.contact_id, currentChannel, previous]
                        );
                    }
                } finally { commit(); }
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] repairTelegramLastMessagePreviews error: ${err.message}`);
        }
        return repaired;
    }

    /**
     * When a poll vote event arrives (group.poll action=vote):
     * - Updates the content of the original group.poll message (same pollId) with the latest content
     * - Updates the contact's last_message to "[dName] đã bình chọn: [question]" ([dName] voted: [question])
     * - Does NOT create a new message
     * Returns true if the original message was found and updated.
     */
    public async updatePollVoteMessage(
        ownerZaloId: string,
        threadId: string,
        pollId: string,
        newContent: string,
        voterName: string,
        question: string,
        timestamp: number,
        isSent: boolean,
    ): Promise<boolean> {
        if (!this.initialized) return false;
        try {
            const foundMsgId = await this.findPollMessageId(ownerZaloId, threadId, pollId);
            if (!foundMsgId) return false;

            // Update the content and timestamp of the original message
            this.run(
                `UPDATE messages SET content=?, timestamp=? WHERE owner_zalo_id=? AND msg_id=?`,
                [newContent, timestamp, ownerZaloId, foundMsgId]
            );

            // Update the contact's last_message
            const displayText = voterName
                ? tr('{{voterName}} đã bình chọn: {{question}}', { voterName, question })
                : tr('Có người bình chọn: {{question}}', { question });
            const existing = this.queryOne<any>(
                'SELECT unread_count FROM contacts WHERE owner_zalo_id=? AND contact_id=?',
                [ownerZaloId, threadId]
            );
            if (existing) {
                const newUnread = !isSent ? (existing.unread_count || 0) + 1 : existing.unread_count;
                this.run(
                    'UPDATE contacts SET last_message=?, last_message_time=?, unread_count=? WHERE owner_zalo_id=? AND contact_id=?',
                    [displayText, timestamp, newUnread, ownerZaloId, threadId]
                );
            }
            return true;
        } catch (err: any) {
            Logger.error(`[DatabaseService] updatePollVoteMessage error: ${err.message}`);
            return false;
        }
    }

    private updateContactLastMessage(
        ownerZaloId: string, contactId: string, threadType: number,
        content: string, msgType: string, timestamp: number, incrementUnread: boolean
    ): void {
        // Guard: do not create a contact with an invalid contactId
        if (!contactId || contactId === 'undefined' || contactId === 'null' || contactId === '') {
            Logger.warn(`[DB.updateContactLastMessage] ⚠️ SKIPPED - invalid contactId="${contactId}" for owner=${ownerZaloId}`);
            return;
        }
        const display = this.formatLastMessageContent(content, msgType);
        const unreadIncrement = incrementUnread ? 1 : 0;

        // Only update last_message if the message is newer (or there is no contact yet)
        // Avoid old messages overwriting last_message/last_message_time of the conversation
        this.run(
            `INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, is_friend, contact_type, unread_count, last_message, last_message_time)
             VALUES (?,?,?,?,0,?,?,?,?)
             ON CONFLICT(owner_zalo_id, contact_id) DO UPDATE SET
               last_message = CASE WHEN excluded.last_message_time >= COALESCE(contacts.last_message_time, 0) THEN excluded.last_message ELSE contacts.last_message END,
               last_message_time = CASE WHEN excluded.last_message_time >= COALESCE(contacts.last_message_time, 0) THEN excluded.last_message_time ELSE contacts.last_message_time END,
               unread_count=contacts.unread_count + ?`,
            [ownerZaloId, contactId, contactId, '', threadType === 1 ? 'group' : 'user', unreadIncrement, display, timestamp, unreadIncrement]
        );
    }

    /**
     * Updates one user's reaction on 1 message (PHP-like accumulation format)
     * Reactions stored as: { total, lastReact, emoji: { emojiChar: { total, users: { userId: count } } } }
     */
    public updateMessageReaction(ownerZaloId: string, msgId: string, userId: string, rawIcon: string, threadId?: string): void {
        if (!this.initialized || !msgId) return;
        try {
            // Edit EXACTLY 1 row, preferring a match within the conversation: msg_id is not unique within one account (Telegram: each
            // channel / group has its own ID range). Before, it read + wrote by (owner, msg_id) → the reaction of a channel post with a duplicate ID
            // (e.g. 💩17 🌚9) was added on top and then written to EVERY message with that ID in other conversations.
            type ReactionRow = { id: number; reactions: string; channel: string | null };
            const row = (threadId
                ? this.queryOne<ReactionRow>(
                    `SELECT id, reactions, channel FROM messages WHERE owner_zalo_id = ? AND msg_id = ? AND ${SAME_THREAD_SQL} LIMIT 1`,
                    [ownerZaloId, String(msgId), String(threadId)]
                )
                : undefined)
                ?? this.queryOne<ReactionRow>(
                    'SELECT id, reactions, channel FROM messages WHERE owner_zalo_id = ? AND msg_id = ? LIMIT 1',
                    [ownerZaloId, String(msgId)]
                );
            if (!row) {
                Logger.warn(`[DatabaseService] updateMessageReaction: msg_id=${msgId} not found`);
                return;
            }
            // Telegram: the count is a total returned by Telegram (UpdateMessageReactions / the SendReaction result), not
            // accumulated the Zalo way
            if (row.channel === 'telegram_user') return;
            // Zalo: emoji saved earlier for the same reaction (haha 😄, cry 😢) → normalise to the current one (😆, 😭) and merge the old records
            const isZaloRow = !row.channel || row.channel === 'zalo';
            const icon = isZaloRow && rawIcon ? normalizeZaloReactionEmoji(rawIcon) : rawIcon;

            let parsed: any = {};
            try { parsed = JSON.parse(row.reactions || '{}'); } catch {}

            // Migrate old format { userId: emojiChar } → new format. lastByUser: each person's latest reaction (Zalo's reaction button shows it)
            let reactions: { total: number; lastReact: string; lastByUser?: Record<string, string>; emoji: Record<string, { total: number; users: Record<string, number> }> };
            if (parsed && parsed.emoji && typeof parsed.emoji === 'object') {
                reactions = isZaloRow ? mergeZaloReactionAliases(parsed) : parsed;
            } else {
                reactions = { total: 0, lastReact: '', emoji: {} };
                for (const [uid, emo] of Object.entries(parsed as Record<string, string>)) {
                    if (!emo) continue;
                    if (!reactions.emoji[emo]) reactions.emoji[emo] = { total: 0, users: {} };
                    reactions.emoji[emo].total++;
                    reactions.emoji[emo].users[uid] = (reactions.emoji[emo].users[uid] || 0) + 1;
                    reactions.total++;
                    reactions.lastReact = emo;
                }
            }

            if (!icon) {
                // Remove all reactions by this user
                for (const emo of Object.keys(reactions.emoji)) {
                    const userCount = reactions.emoji[emo].users[userId] || 0;
                    if (userCount > 0) {
                        reactions.emoji[emo].total -= userCount;
                        reactions.total -= userCount;
                        delete reactions.emoji[emo].users[userId];
                        if (reactions.emoji[emo].total <= 0) delete reactions.emoji[emo];
                    }
                }
                if (reactions.lastByUser) delete reactions.lastByUser[userId];
            } else {
                // PHP-like: accumulate
                if (!reactions.emoji[icon]) {
                    reactions.emoji[icon] = { total: 1, users: { [userId]: 1 } };
                } else {
                    reactions.emoji[icon].total++;
                    reactions.emoji[icon].users[userId] = (reactions.emoji[icon].users[userId] || 0) + 1;
                }
                reactions.total++;
                reactions.lastReact = icon;
                reactions.lastByUser = { ...(reactions.lastByUser || {}), [userId]: icon };
            }

            this.run('UPDATE messages SET reactions = ? WHERE id = ?', [JSON.stringify(reactions), row.id]);
        } catch (err: any) {
            Logger.error(`[DatabaseService] updateMessageReaction error: ${err.message}`);
        }
    }

    /**
     * Updates the local_paths of a message after the image is downloaded
     */
    public updateLocalPaths(ownerZaloId: string, msgId: string, localPaths: Record<string, string>): void {
        if (!this.initialized || !msgId) return;
        try {
            const row = this.queryOne<{ local_paths: string }>(
                'SELECT local_paths FROM messages WHERE owner_zalo_id = ? AND msg_id = ?',
                [ownerZaloId, String(msgId)]
            );
            if (!row) return;
            let existing: Record<string, string> = {};
            try { existing = JSON.parse(row.local_paths || '{}'); } catch {}
            const merged = { ...existing, ...localPaths };
            this.run(
                'UPDATE messages SET local_paths = ? WHERE owner_zalo_id = ? AND msg_id = ?',
                [JSON.stringify(merged), ownerZaloId, String(msgId)]
            );
        } catch (err: any) {
            Logger.error(`[DatabaseService] updateLocalPaths error: ${err.message}`);
        }
    }

    /** Marks the media (image/video) of a message as expired on the Zalo CDN: the UI shows "đã hết hạn" (expired), does not download again. */
    public setMediaExpired(ownerZaloId: string, msgId: string, expired: boolean): void {
        if (!this.initialized || !msgId) return;
        try {
            this.run(
                'UPDATE messages SET media_expired = ? WHERE owner_zalo_id = ? AND msg_id = ?',
                [expired ? 1 : 0, ownerZaloId, String(msgId)]
            );
        } catch (err: any) {
            Logger.warn(`[DatabaseService] setMediaExpired error: ${err.message}`);
        }
    }

    public isMediaExpired(ownerZaloId: string, msgId: string): boolean {
        if (!this.initialized || !msgId) return false;
        try {
            const row = this.queryOne<{ media_expired: number }>(
                'SELECT media_expired FROM messages WHERE owner_zalo_id = ? AND msg_id = ? LIMIT 1',
                [ownerZaloId, String(msgId)]
            );
            return Number(row?.media_expired) === 1;
        } catch {
            return false;
        }
    }

    // ─── Saved JPEG XL images → JPG URL (runs once in the background for each DB) ────────────

    // v2: v1 only matched "/jxl/", so it missed URLs in JSON-escaped strings "\/" (params.hd, quote.attach), and messages in the old format
    // kept the URL in the attachments column → runs again once for every DB.
    private static readonly JXL_REPAIR_SETTING = 'zalo_jxl_to_jpg_v2';
    private jxlRepairTimer: NodeJS.Timeout | null = null;
    // Telegram discussion groups had their whole auto-pinned channel history stored as pins (1,088,955 rows on one account)
    private static readonly PIN_TRIM_SETTING = 'remote_pins_trimmed_v1';
    private pinTrimTimer: NodeJS.Timeout | null = null;

    /**
     * Messages saved before `normalizeZaloPhotoContent` existed still have `.jxl` image URLs (Chromium cannot display them) →
     * switch to the JPG URL and drop the downloaded `.jxl` file. Runs in the background after the DB opens, in id ranges.
     */
    /**
     * Labels used to get 🏷️ when they had no emoji of their own (new labels, Zalo labels copied in when an account is
     * added). Labels now show an emoji only when the user picks one: clear that old default once per DB.
     */
    private clearDefaultLabelEmojiOnce(): void {
        const key = 'clear_default_label_emoji_v1';
        try {
            if (this.getSetting(key) === '1') return;
            this.run(`UPDATE local_labels SET emoji = '', updated_at = ? WHERE emoji IN ('🏷️', '🏷')`, [Date.now()]);
            this.run(`UPDATE crm_tags SET emoji = '' WHERE emoji IN ('🏷️', '🏷')`);
            this.setSetting(key, '1');
        } catch (err: any) {
            Logger.warn(`[DatabaseService] clearDefaultLabelEmojiOnce: ${err?.message}`);
        }
    }

    /**
     * Official Account conversations whose last message is a zinstant news / notification (chat.webcontent / .v2): the old copies stored
     * last_message "[Đính kèm]" (Attachment) → the OA's text ("📢 …"). Runs once per DB; new messages already have the right preview when saved.
     */
    private repairZaloZinstantPreviewsOnce(): void {
        const key = 'repair_zalo_zinstant_preview_v1';
        try {
            if (this.getSetting(key) === '1') return;
            const rows = this.query<{ owner_zalo_id: string; contact_id: string; last_message: string | null; content: string; msg_type: string }>(`
                SELECT c.owner_zalo_id, c.contact_id, c.last_message, m.content, m.msg_type
                FROM contacts c
                JOIN messages m ON m.rowid = (
                    SELECT m2.rowid FROM messages m2
                    WHERE m2.owner_zalo_id = c.owner_zalo_id AND m2.thread_id = c.contact_id
                    ORDER BY m2.timestamp DESC, m2.rowid DESC
                    LIMIT 1
                )
                WHERE COALESCE(c.channel, 'zalo') = 'zalo'
                  AND COALESCE(c.last_message, '') IN ('[Đính kèm]', '')
                  AND m.msg_type IN ('chat.webcontent', 'chat.webcontent.v2')
            `);
            let repaired = 0;
            for (const row of rows) {
                const preview = zinstantPreviewText(row.content, row.msg_type);
                if (!preview || preview === row.last_message) continue;
                this.run('UPDATE contacts SET last_message = ? WHERE owner_zalo_id = ? AND contact_id = ?', [preview, row.owner_zalo_id, row.contact_id]);
                repaired++;
            }
            this.setSetting(key, '1');
            if (repaired) Logger.log(`[DatabaseService] Zalo OA zinstant previews repaired: ${repaired}`);
        } catch (err: any) {
            Logger.warn(`[DatabaseService] repairZaloZinstantPreviewsOnce: ${err?.message}`);
        }
    }

    /**
     * Contacts of a Telegram / Facebook account carry the channel 'zalo' (the column default; before 26.10.3 the profile save path did not
     * write the channel): they are missing from the channel filter (e.g. "Tin nhắn đã lưu" (Saved Messages) in Telegram), and opening one sends from the Zalo channel.
     * Fixed once, using the channel of the owning account (Telegram / Facebook accounts have no Zalo contacts).
     */
    private repairNonZaloContactChannelsOnce(): void {
        const key = 'repair_contact_channel_v1';
        try {
            if (this.getSetting(key) === '1') return;
            const where = `COALESCE(channel, 'zalo') = 'zalo'
                  AND owner_zalo_id IN (SELECT zalo_id FROM accounts WHERE COALESCE(channel, 'zalo') <> 'zalo')`;
            const count = this.queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM contacts WHERE ${where}`)?.n || 0;
            if (count > 0) {
                this.run(`UPDATE contacts SET channel = (SELECT a.channel FROM accounts a WHERE a.zalo_id = contacts.owner_zalo_id) WHERE ${where}`);
                Logger.log(`[DatabaseService] Contact channels repaired: ${count}`);
            }
            this.setSetting(key, '1');
        } catch (err: any) {
            Logger.warn(`[DatabaseService] repairNonZaloContactChannelsOnce: ${err?.message}`);
        }
    }

    private scheduleJxlImageRepair(): void {
        if (this.jxlRepairTimer) clearTimeout(this.jxlRepairTimer);
        this.jxlRepairTimer = setTimeout(() => {
            this.jxlRepairTimer = null;
            this.repairStoredJxlImages().catch(err => Logger.warn(`[DatabaseService] repairStoredJxlImages: ${err?.message}`));
        }, 15000);
        this.jxlRepairTimer.unref?.();
    }

    private async repairStoredJxlImages(): Promise<void> {
        const target = currentDb();
        if (!target || !this.initialized) return;
        if (this.getSetting(DatabaseService.JXL_REPAIR_SETTING) === '1') return;
        const update = target.prepare(
            'UPDATE messages SET content = ?, local_paths = ?, quote_data = ?, attachments = ? WHERE id = ? AND content IS ? AND attachments IS ?');
        const staleFiles: string[] = [];
        const fixed = await this.sweepMessages<{
            id: number; content: string; local_paths: string | null; quote_data: string | null; attachments: string | null;
        }>({
            columns: 'content, local_paths, quote_data, attachments',
            // "jxl" (not "/jxl/"): URLs inside nested JSON strings are escaped as "\/jxl\/".
            where: `content LIKE '%jxl%' OR quote_data LIKE '%jxl%' OR attachments LIKE '%jxl%' OR local_paths LIKE '%.jxl%'`,
            fix: (row) => {
                const content = normalizeZaloPhotoContent(row.content);
                const quoteData = this.normalizeQuoteDataJxl(row.quote_data);
                const attachments = this.normalizeAttachmentsJxl(row.attachments);
                const localPaths = this.dropJxlLocalPaths(row.local_paths, staleFiles);
                if (content === row.content && quoteData === row.quote_data
                    && attachments === row.attachments && localPaths === row.local_paths) return false;
                return Number(update.run(content, localPaths, quoteData, attachments, row.id, row.content, row.attachments).changes) > 0;
            },
        });
        if (fixed === null) return; // the workspace changed midway: the next DB open runs it again
        this.setSetting(DatabaseService.JXL_REPAIR_SETTING, '1');
        for (const file of staleFiles) {
            await fs.promises.unlink(FileStorageService.resolveAbsolutePath(file)).catch(() => undefined); // deleted
        }
        Logger.log(`[DatabaseService] Ảnh JPEG XL → JPG: sửa ${fixed} tin, xoá ${staleFiles.length} file .jxl`);
    }

    /**
     * Repairs of stored messages have to look at every one of them. The read worker does the looking, a range of ids at a time (other searches and reports
     * get their turn in between); the main thread only writes the rows that need it, in short slices. `where` must not match a row that was repaired, so
     * starting over costs only the reading. Returns how many rows changed, null = another DB was opened meanwhile.
     */
    private async sweepMessages<Row extends { id: number }>(sweep: {
        columns: string;
        where: string;
        params?: unknown[];
        /** Writes the row; false = it stays as it is. Runs inside a transaction. The row may have changed since it was read: name what it had. */
        fix: (row: Row) => boolean;
    }): Promise<number | null> {
        const target = currentDb();
        if (!target || !this.initialized) return null;
        const deps = this.purgeDeps(target, false);
        const last = Number((target.prepare('SELECT MAX(id) AS id FROM messages').get() as { id: number | null } | undefined)?.id) || 0;
        const sql = `SELECT id, ${sweep.columns} FROM messages WHERE id > ? AND id <= ? AND (${sweep.where})`;
        let changed = 0;
        for (let from = 0; from < last; from += SWEEP_RANGE_IDS) {
            const rows = await this.queryAsync<Row>(sql, [from, from + SWEEP_RANGE_IDS, ...(sweep.params ?? [])], 'heavy');
            if (deps.conn() !== target) return null;
            if (!rows.length) continue;
            const slice = (limit: number) => {
                const part = rows.splice(0, limit);
                target.transaction(() => { for (const row of part) if (sweep.fix(row)) changed++; })();
                return part.length;
            };
            if (await runSlices(deps, slice, BACKGROUND_PACE) === 'stopped') return null;
        }
        return changed;
    }

    private normalizeQuoteDataJxl(quoteData: string | null): string | null {
        if (!quoteData || !/jxl/i.test(quoteData)) return quoteData;
        try {
            const parsed = JSON.parse(quoteData);
            if (!parsed || typeof parsed !== 'object') return quoteData;
            const attach = normalizeZaloPhotoContent(parsed.attach);
            const imageUrl = typeof parsed.imageUrl === 'string' ? toZaloJpgUrl(parsed.imageUrl) : parsed.imageUrl;
            if (attach === parsed.attach && imageUrl === parsed.imageUrl) return quoteData;
            return JSON.stringify({ ...parsed, attach, imageUrl });
        } catch {
            return quoteData;
        }
    }

    /** Old-format Zalo messages (content "[Photo]") keep the image URL in the attachments column: an array of objects with hd/href/thumb. */
    private normalizeAttachmentsJxl(attachments: string | null): string | null {
        if (!attachments || !/jxl/i.test(attachments)) return attachments;
        try {
            const parsed = JSON.parse(attachments);
            if (!Array.isArray(parsed)) return attachments;
            let changed = false;
            const next = parsed.map(item => {
                const fixed = normalizeZaloPhotoContent(item);
                if (fixed !== item) changed = true;
                return fixed;
            });
            return changed ? JSON.stringify(next) : attachments;
        } catch {
            return attachments;
        }
    }

    /** Removes the `.jxl` file path from local_paths (recorded so the file gets deleted); the bubble will show the JPG from the CDN and load it again. */
    private dropJxlLocalPaths(localPaths: string | null, staleFiles: string[]): string | null {
        if (!localPaths || !/\.jxl"/i.test(localPaths)) return localPaths;
        try {
            const parsed = JSON.parse(localPaths);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return localPaths;
            let changed = false;
            for (const [key, value] of Object.entries(parsed)) {
                if (typeof value === 'string' && /\.jxl$/i.test(value)) {
                    staleFiles.push(value);
                    delete parsed[key];
                    changed = true;
                }
            }
            return changed ? JSON.stringify(parsed) : localPaths;
        } catch {
            return localPaths;
        }
    }

    /** Changes local_paths of the messages `where` finds. null = another DB was opened meanwhile. */
    private rewriteStoredPaths(where: string, params: string[], rewrite: (json: string) => string): Promise<number | null> {
        const update = conn().prepare('UPDATE messages SET local_paths = ? WHERE id = ? AND local_paths = ?');
        return this.sweepMessages<{ id: number; local_paths: string }>({
            columns: 'local_paths',
            where: `local_paths IS NOT NULL AND local_paths NOT IN ('', '{}', 'null') AND (${where})`,
            params,
            fix: (row) => {
                const next = rewrite(row.local_paths);
                return next !== row.local_paths && Number(update.run(next, row.id, row.local_paths).changes) > 0;
            },
        });
    }

    /**
     * After the data folder moved: paths below the old media folder point into the new one. Runs in the background, nobody has to wait for it: a file is
     * found by its old path as long as the old folder is there, and through the part after /media/ once it is gone (FileStorageService.resolveAbsolutePath).
     * Returns the number of messages updated.
     */
    public async rewriteLocalPaths(oldPrefix: string, newPrefix: string): Promise<number> {
        if (!this.initialized || !oldPrefix || !newPrefix || oldPrefix === newPrefix) return 0;
        // The folders as they stand in the JSON: with escaped backslashes (Windows) or forward slashes. With the slash at the end, so that
        // "D:\data\media" does not match "D:\data\media-old"
        const bare = (folder: string) => folder.replace(/[\\/]+$/, '');
        const variants = new Map<string, string>([
            [`${bare(oldPrefix)}\\`.replace(/[\\/]/g, '\\\\'), `${bare(newPrefix)}\\`.replace(/[\\/]/g, '\\\\')],
            [`${bare(oldPrefix)}/`.replace(/\\/g, '/'), `${bare(newPrefix)}/`.replace(/\\/g, '/')],
        ]);
        const updated = await this.rewriteStoredPaths(
            [...variants].map(() => 'instr(local_paths, ?) > 0').join(' OR '),
            [...variants.keys()],
            (json) => [...variants].reduce((text, [from, to]) => text.split(from).join(to), json),
        );
        Logger.log(`[DatabaseService] rewriteLocalPaths: updated ${updated ?? 0} messages${updated === null ? ' (stopped: another DB was opened)' : ''}`);
        return updated ?? 0;
    }

    /**
     * Converts the absolute local_paths of old versions to "media/zaloId/date/img.jpg" (relative to the data folder), once per DB: app_settings keeps the
     * mark. Returns the number of messages converted.
     */
    public async migrateAllAbsolutePathsToRelative(): Promise<number> {
        if (!this.initialized) return 0;
        const migrationKey = 'migration_local_paths_relative_v2';
        if (this.getSetting(migrationKey) === 'done') return 0;
        // JSON stores Windows separators escaped as `\\`, an absolute Unix path includes `/media/`; an already relative `media/...` matches neither
        const converted = await this.rewriteStoredPaths(
            `instr(local_paths, ':\\\\') > 0 OR instr(local_paths, '/media/') > 0`, [], DatabaseService.toRelativeMediaPaths);
        if (converted === null) return 0; // the workspace changed midway: the next start runs it again
        this.setSetting(migrationKey, 'done');
        Logger.log(`[DatabaseService] migrateAllAbsolutePathsToRelative: ${converted} messages converted`);
        return converted;
    }

    /** Absolute paths below a media folder → "media/…". Anything else stays: relative paths, files elsewhere on the machine, broken JSON. */
    private static toRelativeMediaPaths(json: string): string {
        try {
            const paths: Record<string, unknown> = JSON.parse(json);
            let changed = false;
            for (const key of Object.keys(paths)) {
                const value = paths[key];
                if (!value || typeof value !== 'string') continue;
                const normalized = value.replace(/\\/g, '/');
                if (!/^[A-Za-z]:\//.test(normalized) && !normalized.startsWith('/')) continue;
                const idx = normalized.lastIndexOf('/media/');
                if (idx < 0) continue;
                paths[key] = normalized.slice(idx + 1);
                changed = true;
            }
            return changed ? JSON.stringify(paths) : json;
        } catch {
            return json;
        }
    }

    /**
     * Deletes several messages by a list of msgId
     */
    public deleteMessages(ownerZaloId: string, msgIds: string[], threadId?: string): void {
        if (!this.initialized || !msgIds.length) return;
        try {
            // Telegram: msg_id is unique only within 1 conversation → delete within that conversation only, never delete by a bare msg_id
            const scoped = conn().prepare(`DELETE FROM messages WHERE owner_zalo_id = ? AND msg_id = ? AND ${SAME_THREAD_SQL}`);
            const unscoped = conn().prepare(
                `DELETE FROM messages WHERE owner_zalo_id = ? AND msg_id = ? AND ${ACCOUNT_UNIQUE_MSG_ID_SQL}`,
            );
            const commit = this.beginWriteBatch();
            try {
                for (const msgId of msgIds) {
                    const scope = this.messageIdScope(ownerZaloId, String(msgId), threadId);
                    if (scope.params.length) scoped.run(ownerZaloId, String(msgId), scope.params[0]);
                    else unscoped.run(ownerZaloId, String(msgId));
                }
            } finally { commit(); }
            Logger.log(`[DatabaseService] Deleted ${msgIds.length} messages for ${ownerZaloId}`);
        } catch (err: any) {
            Logger.error(`[DatabaseService] deleteMessages error: ${err.message}`);
        }
    }

    /**
     * Marks a message as deleted by the group owner / admin (not removed from the DB, only sets deleted_by)
     */
    public markMessageDeletedByAdmin(ownerZaloId: string, msgIds: string[], deletedByUid: string): void {
        if (!this.initialized || !msgIds.length) return;
        try {
            const stmt = conn().prepare(
                `UPDATE messages SET deleted_by = ? WHERE owner_zalo_id = ? AND msg_id = ?`
            );
            const commit = this.beginWriteBatch();
            try {
                for (const msgId of msgIds) stmt.run(deletedByUid, ownerZaloId, String(msgId));
            } finally { commit(); }
            Logger.log(`[DatabaseService] Marked ${msgIds.length} messages deleted_by=${deletedByUid} for ${ownerZaloId}`);
        } catch (err: any) {
            Logger.error(`[DatabaseService] markMessageDeletedByAdmin error: ${err.message}`);
        }
    }

    public getTotalUnread(ownerZaloId: string): number {
        return this.runReadPlan(this.getTotalUnreadPlan(ownerZaloId));
    }

    /** getTotalUnread in the read worker. */
    public getTotalUnreadAsync(...args: Parameters<DatabaseService['getTotalUnread']>): Promise<ReturnType<DatabaseService['getTotalUnread']>> {
        return this.runReadPlanAsync(this.getTotalUnreadPlan(...args));
    }

    private *getTotalUnreadPlan(ownerZaloId: string): ReadPlan<ReturnType<DatabaseService['getTotalUnread']>> {
        const row = yield readOne(
            `SELECT SUM(unread_count) as total FROM contacts WHERE owner_zalo_id = ?${this.notUpgradedGroupSql()}`,
            [ownerZaloId]
        );
        return row?.total || 0;
    }

    // ─── Friend Cache Operations ──────────────────────────────────────────

    /** Quick check whether a userId is in the friends table */
    public checkIsFriend(ownerZaloId: string, userId: string): boolean {
        if (!this.initialized) return false;
        // 1. Check dedicated friends table (populated by saveFriends / addFriend)
        const friendRow = this.queryOne<any>(
            'SELECT 1 FROM friends WHERE owner_zalo_id=? AND user_id=? LIMIT 1',
            [ownerZaloId, userId]
        );
        if (friendRow) return true;
        // 2. Fallback: check contacts.is_friend flag (populated by Zalo contact sync)
        //    This handles the case where friends table hasn't been synced yet
        const contactRow = this.queryOne<any>(
            'SELECT is_friend FROM contacts WHERE owner_zalo_id=? AND contact_id=? LIMIT 1',
            [ownerZaloId, userId]
        );
        return contactRow?.is_friend === 1;
    }

    /** Saves the whole friend list to the DB (upsert) - batch: single prepare + single save */
    public saveFriends(ownerZaloId: string, friends: Array<{ userId: string; displayName?: string; zaloName?: string; avatar?: string; phoneNumber?: string }>): void {
        if (!this.initialized) return;
        const now = Date.now();
        try {
            const stmt = conn().prepare(
                `INSERT INTO friends (owner_zalo_id, user_id, display_name, avatar, phone, updated_at)
                 VALUES (?,?,?,?,?,?)
                 ON CONFLICT(owner_zalo_id, user_id) DO UPDATE SET
                   display_name=excluded.display_name,
                   avatar=excluded.avatar,
                   phone=excluded.phone,
                   updated_at=excluded.updated_at`
            );
            // One transaction: a commit per friend wrote and synced the disk thousands of times for a long list
            const commit = this.beginWriteBatch();
            try {
                for (const f of friends) {
                    if (!f.userId) continue;
                    stmt.run(ownerZaloId, f.userId, f.displayName || f.zaloName || f.userId, f.avatar || '', this.normalizeVietnamPhone(f.phoneNumber || ''), now);
                }
            } finally { commit(); }
            Logger.log(`[DatabaseService] Saved ${friends.length} friends for ${ownerZaloId}`);
        } catch (err: any) {
            Logger.error(`[DatabaseService] saveFriends error: ${err.message}`);
        }
    }

    /**
     * Batch upsert contacts - single prepare + single disk write.
     * Used by fetchAllFriendsInBackground instead of calling saveContact() row by row.
     */
    public saveContactsBatch(contacts: Array<Omit<Contact, 'id'>>): void {
        if (!this.initialized || contacts.length === 0) return;
        try {
            const stmt = conn().prepare(
                `INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, phone, is_friend, contact_type, unread_count, last_message, last_message_time)
                 VALUES (?,?,?,?,?,?,?,?,?,?)
                 ON CONFLICT(owner_zalo_id, contact_id) DO UPDATE SET
                   display_name=excluded.display_name,
                   avatar_url=excluded.avatar_url,
                   phone=CASE WHEN excluded.phone != '' THEN excluded.phone ELSE contacts.phone END,
                   is_friend=excluded.is_friend,
                   contact_type=excluded.contact_type`
            );
            const commit = this.beginWriteBatch();
            try {
                for (const c of contacts) {
                    const normalizedPhone = this.normalizeVietnamPhone(c.phone || '');
                    stmt.run(
                        c.owner_zalo_id, c.contact_id, c.display_name, c.avatar_url,
                        normalizedPhone, c.is_friend, c.contact_type,
                        c.unread_count || 0, c.last_message || '', c.last_message_time || 0,
                    );
                }
            } finally { commit(); }
            Logger.log(`[DatabaseService] Batch saved ${contacts.length} contacts`);
        } catch (err: any) {
            Logger.error(`[DatabaseService] saveContactsBatch error: ${err.message}`);
        }
    }

    /**
     * Quick check whether 1 contact exists in the DB (single-row lookup).
     * Avoids loading all contacts just to check 1 row.
     */
    public getContactById(ownerZaloId: string, contactId: string): Contact | undefined {
        if (!this.initialized) return undefined;
        return this.queryOne<Contact>(
            'SELECT * FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?',
            [ownerZaloId, contactId]
        );
    }

    /** Gets the cached friend list from the DB */
    public getFriends(ownerZaloId: string): Array<{ userId: string; displayName: string; avatar: string; phoneNumber: string; updatedAt: number }> {
        return this.runReadPlan(this.getFriendsPlan(ownerZaloId));
    }

    /** getFriends in the read worker. */
    public getFriendsAsync(...args: Parameters<DatabaseService['getFriends']>): Promise<ReturnType<DatabaseService['getFriends']>> {
        return this.runReadPlanAsync(this.getFriendsPlan(...args), 'heavy');
    }

    private *getFriendsPlan(ownerZaloId: string): ReadPlan<ReturnType<DatabaseService['getFriends']>> {
        if (!this.initialized) return [];
        const rows: any[] = yield readAll(
            'SELECT user_id, display_name, avatar, phone, updated_at FROM friends WHERE owner_zalo_id = ? ORDER BY display_name',
            [ownerZaloId]
        );
        return rows.map(r => ({
            userId: r.user_id,
            displayName: r.display_name || r.user_id,
            avatar: r.avatar || '',
            phoneNumber: r.phone || '',
            updatedAt: r.updated_at || 0,
        }));
    }

    /** Returns the timestamp of the last friend-list cache, 0 if none */
    public getFriendsLastFetched(ownerZaloId: string): number {
        return this.runReadPlan(this.getFriendsLastFetchedPlan(ownerZaloId));
    }

    /** getFriendsLastFetched in the read worker. */
    public getFriendsLastFetchedAsync(...args: Parameters<DatabaseService['getFriendsLastFetched']>): Promise<ReturnType<DatabaseService['getFriendsLastFetched']>> {
        return this.runReadPlanAsync(this.getFriendsLastFetchedPlan(...args), 'heavy');
    }

    private *getFriendsLastFetchedPlan(ownerZaloId: string): ReadPlan<number> {
        if (!this.initialized) return 0;
        const row: { max_ts: number } | undefined = yield readOne('SELECT MAX(updated_at) as max_ts FROM friends WHERE owner_zalo_id = ?', [ownerZaloId]);
        return row?.max_ts || 0;
    }

    // ─── Friend Request Cache Operations ─────────────────────────────────

    /**
     * Saves / updates a friend request in the DB
     * @param direction 'received' = the other person sent it to me | 'sent' = I sent it
     */
    public upsertFriendRequest(
        ownerZaloId: string,
        request: { userId: string; displayName?: string; avatar?: string; phone?: string; msg?: string; createdAt?: number },
        direction: 'received' | 'sent'
    ): void {
        if (!this.initialized) return;
        try {
            this.run(
                `INSERT INTO friend_requests (owner_zalo_id, user_id, display_name, avatar, phone, direction, msg, created_at, updated_at)
                 VALUES (?,?,?,?,?,?,?,?,?)
                 ON CONFLICT(owner_zalo_id, user_id, direction) DO UPDATE SET
                   display_name=excluded.display_name,
                   avatar=excluded.avatar,
                   phone=excluded.phone,
                   msg=excluded.msg,
                   updated_at=excluded.updated_at`,
                [
                    ownerZaloId,
                    request.userId,
                    request.displayName || '',
                    request.avatar || '',
                    this.normalizeVietnamPhone(request.phone || ''),
                    direction,
                    request.msg || '',
                    request.createdAt || Date.now(),
                    Date.now(),
                ]
            );
        } catch (err: any) {
            Logger.error(`[DatabaseService] upsertFriendRequest error: ${err.message}`);
        }
    }

    /** Saves a batch of requests (replaces everything for that direction) */
    public saveFriendRequests(
        ownerZaloId: string,
        requests: Array<{ userId: string; displayName?: string; avatar?: string; phone?: string; msg?: string; createdAt?: number }>,
        direction: 'received' | 'sent'
    ): void {
        if (!this.initialized) return;
        try {
            const commit = this.beginWriteBatch();
            try {
                // Delete all old records for this direction, then insert the new ones
                this.runNoSave(
                    `DELETE FROM friend_requests WHERE owner_zalo_id = ? AND direction = ?`,
                    [ownerZaloId, direction]
                );
                const now = Date.now();
                const stmt = conn().prepare(
                    `INSERT OR IGNORE INTO friend_requests (owner_zalo_id, user_id, display_name, avatar, phone, direction, msg, created_at, updated_at)
                     VALUES (?,?,?,?,?,?,?,?,?)`
                );
                for (const req of requests) {
                    if (!req.userId) continue;
                    stmt.run(ownerZaloId, req.userId, req.displayName || '', req.avatar || '', this.normalizeVietnamPhone(req.phone || ''), direction, req.msg || '', req.createdAt || now, now);
                }
            } finally { commit(); }
            Logger.log(`[DatabaseService] Saved ${requests.length} ${direction} friend requests for ${ownerZaloId}`);
        } catch (err: any) {
            Logger.error(`[DatabaseService] saveFriendRequests error: ${err.message}`);
        }
    }

    /** Gets the list of requests from the DB */
    public getFriendRequests(
        ownerZaloId: string,
        direction: 'received' | 'sent'
    ): Array<{ userId: string; displayName: string; avatar: string; phone: string; msg: string; createdAt: number; updatedAt: number }> {
        if (!this.initialized) return [];
        try {
            const rows = this.query<any>(
                `SELECT user_id, display_name, avatar, phone, msg, created_at, updated_at
                 FROM friend_requests
                 WHERE owner_zalo_id = ? AND direction = ?
                 ORDER BY created_at DESC`,
                [ownerZaloId, direction]
            );
            return rows.map(r => ({
                userId: r.user_id,
                displayName: r.display_name || r.user_id,
                avatar: r.avatar || '',
                phone: r.phone || '',
                msg: r.msg || '',
                createdAt: r.created_at || 0,
                updatedAt: r.updated_at || 0,
            }));
        } catch (err: any) {
            Logger.error(`[DatabaseService] getFriendRequests error: ${err.message}`);
            return [];
        }
    }

    /** Deletes one friend request from the DB (when accepted / refused / cancelled) */
    public removeFriendRequest(ownerZaloId: string, userId: string, direction: 'received' | 'sent'): void {
        if (!this.initialized) return;
        try {
            this.run(
                `DELETE FROM friend_requests WHERE owner_zalo_id = ? AND user_id = ? AND direction = ?`,
                [ownerZaloId, userId, direction]
            );
        } catch (err: any) {
            Logger.error(`[DatabaseService] removeFriendRequest error: ${err.message}`);
        }
    }

    /** Adds a new friend to the friends table when a request is accepted */
    public addFriend(
        ownerZaloId: string,
        friend: { userId: string; displayName?: string; avatar?: string; phone?: string }
    ): void {
        if (!this.initialized || !friend.userId) return;
        try {
            this.run(
                `INSERT INTO friends (owner_zalo_id, user_id, display_name, avatar, phone, updated_at)
                 VALUES (?,?,?,?,?,?)
                 ON CONFLICT(owner_zalo_id, user_id) DO UPDATE SET
                   display_name=excluded.display_name,
                   avatar=excluded.avatar,
                   phone=excluded.phone,
                   updated_at=excluded.updated_at`,
                [ownerZaloId, friend.userId, friend.displayName || '', friend.avatar || '', this.normalizeVietnamPhone(friend.phone || ''), Date.now()]
            );
        } catch (err: any) {
            Logger.error(`[DatabaseService] addFriend error: ${err.message}`);
        }
    }

    /** Deletes a friend from the friends table */
    public removeFriend(ownerZaloId: string, userId: string): void {
        if (!this.initialized) return;
        try {
            this.run(
                `DELETE FROM friends WHERE owner_zalo_id = ? AND user_id = ?`,
                [ownerZaloId, userId]
            );
        } catch (err: any) {
            Logger.error(`[DatabaseService] removeFriend error: ${err.message}`);
        }
    }

    /** Gets the timestamp of the last friend-request cache */
    public getFriendRequestsLastFetched(ownerZaloId: string, direction: 'received' | 'sent'): number {
        if (!this.initialized) return 0;
        try {
            const row = this.queryOne<{ max_ts: number }>(
                'SELECT MAX(updated_at) as max_ts FROM friend_requests WHERE owner_zalo_id = ? AND direction = ?',
                [ownerZaloId, direction]
            );
            return row?.max_ts || 0;
        } catch {
            return 0;
        }
    }

    /**
     * contacts.marked_unread: "chưa đọc" set by hand (any channel) or after an AI reply (services/chat/unread/markedUnread). The
     * trigger keeps such a conversation at unread_count >= 1 whatever lowers the count (read on another device, the platform's own
     * count, my own messages), so only a read in Deplao (markAsRead without keepMark) takes it away. Runs on every DB open.
     */
    public ensureMarkedUnreadSchema(): void {
        if (!currentDb()) return;
        if (!this.hasColumn('contacts', 'marked_unread')) {
            conn().exec(`ALTER TABLE contacts ADD COLUMN marked_unread INTEGER DEFAULT 0`);
            DatabaseService.knownColumns.get(conn())?.set('contacts.marked_unread', true);
            Logger.log('[DatabaseService] Migration: added marked_unread to contacts');
        }
        conn().exec(`CREATE TRIGGER IF NOT EXISTS contacts_keep_marked_unread
            AFTER UPDATE OF unread_count ON contacts
            WHEN COALESCE(NEW.marked_unread, 0) = 1 AND COALESCE(NEW.unread_count, 0) < 1
            BEGIN UPDATE contacts SET unread_count = 1 WHERE rowid = NEW.rowid; END`);
    }

    /**
     * Marks the conversation unread and keeps it so until it is read in Deplao. A Facebook account given by its Deplao UUID is
     * looked up by its Facebook id (the contacts owner). Returns the owner id actually used and the new unread count; null when
     * the conversation is not in the DB.
     */
    public setMarkedUnread(ownerId: string, contactId: string): { ownerId: string; unread: number } | null {
        if (!this.initialized || !ownerId || !contactId) return null;
        if (!this.hasColumn('contacts', 'marked_unread')) this.ensureMarkedUnreadSchema();
        const owners = [String(ownerId)];
        if (owners[0].includes('-')) {
            const fb = this.queryOne<{ facebook_id: string }>('SELECT facebook_id FROM fb_accounts WHERE id = ?', [owners[0]]);
            if (fb?.facebook_id) owners.push(String(fb.facebook_id));
        }
        for (const owner of owners) {
            const row = this.queryOne<{ unread_count: number | null }>(
                'SELECT unread_count FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?', [owner, contactId]);
            if (!row) continue;
            const unread = Math.max(1, Number(row.unread_count) || 0);
            this.run('UPDATE contacts SET marked_unread = 1, unread_count = ? WHERE owner_zalo_id = ? AND contact_id = ?',
                [unread, owner, contactId]);
            return { ownerId: owner, unread };
        }
        return null;
    }

    /**
     * Read in Deplao: unread count 0 and the "chưa đọc" mark removed. `keepMark` (my own message came back, sent here, from the
     * phone or by an AI reply) leaves the mark, so such a conversation stays at 1. Returns true when the mark is still there.
     */
    public markAsRead(ownerZaloId: string, contactId: string, opts?: { keepMark?: boolean }): boolean {
        if (!this.initialized) return false;
        const marks = this.hasColumn('contacts', 'marked_unread');
        const unread = Number(this.queryOne<{ unread_count: number }>(
            'SELECT unread_count FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?', [ownerZaloId, contactId])?.unread_count) || 0;
        if (marks && !opts?.keepMark) {
            this.runNoSave(
                'UPDATE contacts SET unread_count = 0, marked_unread = 0 WHERE owner_zalo_id = ? AND contact_id = ? AND (unread_count != 0 OR marked_unread != 0)',
                [ownerZaloId, contactId]);
        } else {
            this.runNoSave('UPDATE contacts SET unread_count = 0 WHERE owner_zalo_id = ? AND contact_id = ? AND unread_count != 0', [ownerZaloId, contactId]);
        }
        // Only look at the unread messages and a few around them (the thread index, looked up by rowid): an unread message is always the newest, and
        // the 'read' state of a RECEIVED message is not used for display. Before, is_sent/status was filtered over the whole conversation → scans
        // every message on each open (113k messages ≈ 0,9–2 s on a cold disk), blocking main so db:getMessages has to queue. A fixed 200 messages
        // still read about 430 pages every time a conversation was opened, even with nothing unread.
        this.runNoSave(
            `UPDATE messages SET status = 'read'
             WHERE id IN (SELECT id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC LIMIT ?)
               AND is_sent = 0 AND status != 'read'`,
            [ownerZaloId, contactId, Math.min(MARK_READ_SCOPE, unread + MARK_READ_MARGIN)],
        );
        // Telegram: read up to the newest stored message, so the next window opened at the first unread message starts after it
        if (this.hasColumn('contacts', 'read_inbox_max_id')) {
            this.runNoSave(
                `UPDATE contacts SET read_inbox_max_id = MAX(COALESCE(read_inbox_max_id, 0), COALESCE((
                   SELECT MAX(CAST(msg_id AS INTEGER)) FROM (
                     SELECT msg_id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC LIMIT ?)), 0))
                 WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_user'`,
                [ownerZaloId, contactId, READ_MARK_NEWEST_SCOPE, ownerZaloId, contactId],
            );
        }
        this.save();
        if (!marks || !opts?.keepMark) return false;
        return !!this.queryOne<{ m: number }>(
            'SELECT 1 AS m FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND marked_unread = 1', [ownerZaloId, contactId]);
    }

    /**
     * Row scope for operations by msg_id. Telegram: msg_id is unique only within 1 conversation (each channel / supergroup has its own range
     * of numbers) → with a `threadId` and the message inside that conversation, only that conversation is touched; otherwise a Telegram row is never touched
     * by a bare msg_id (a channel post with the same number would be overwritten / deleted). Zalo / Facebook: msg_id is unique - keeps the old way
     * when threadId does not match.
     */
    private messageIdScope(ownerZaloId: string, msgId: string, threadId?: string): { sql: string; params: string[] } {
        const thread = String(threadId || '');
        if (thread && (
            this.queryOne<any>(`SELECT 1 FROM messages WHERE owner_zalo_id = ? AND msg_id = ? AND ${SAME_THREAD_SQL} LIMIT 1`,
                [ownerZaloId, String(msgId), thread])
            || this.queryOne<any>(`SELECT 1 FROM messages WHERE owner_zalo_id = ? AND cli_msg_id = ? AND ${SAME_THREAD_SQL} LIMIT 1`,
                [ownerZaloId, String(msgId), thread])
        )) {
            return { sql: ` AND ${SAME_THREAD_SQL}`, params: [thread] };
        }
        return { sql: ` AND ${ACCOUNT_UNIQUE_MSG_ID_SQL}`, params: [] };
    }

    /** Marks a message as unsent, keeping both the content and the original media type so it can be viewed again. */
    public markMessageRecalled(ownerZaloId: string, msgId: string, threadId?: string): void {
        if (!this.initialized || !msgId) return;
        const recalledContent = JSON.stringify({ msg: 'Tin nhắn đã bị thu hồi' });
        const scope = this.messageIdScope(ownerZaloId, String(msgId), threadId);

        // Keep the original content/type on the first recall event. Zalo can
        // deliver duplicate undo events; a duplicate must never overwrite the
        // preserved media metadata with the recalled placeholder.
        const existing = this.queryOne<any>(
            `SELECT msg_id, content, msg_type, recalled_content, recalled_msg_type FROM messages WHERE owner_zalo_id = ? AND msg_id = ?${scope.sql}`,
            [ownerZaloId, String(msgId), ...scope.params]
        ) || this.queryOne<any>(
            `SELECT msg_id, content, msg_type, recalled_content, recalled_msg_type FROM messages WHERE owner_zalo_id = ? AND cli_msg_id = ? AND msg_type != 'recalled'${scope.sql}`,
            [ownerZaloId, String(msgId), ...scope.params]
        );
        // No message (not saved / out of scope) → nothing to mark (the UPDATE below does not match any row either)
        if (!existing) return;
        const originalContent = existing?.recalled_content ?? existing?.content ?? null;
        const originalMsgType = existing?.recalled_msg_type || (existing?.msg_type !== 'recalled' ? existing?.msg_type : null);

        const SQL = `UPDATE messages SET
            is_recalled = 1,
            status = 'recalled',
            msg_type = 'recalled',
            content = ?,
            recalled_content = CASE WHEN recalled_content IS NULL OR recalled_content = '' THEN ? ELSE recalled_content END,
            recalled_msg_type = CASE WHEN recalled_msg_type IS NULL OR recalled_msg_type = '' THEN ? ELSE recalled_msg_type END
            WHERE owner_zalo_id = ? AND `;
        if (this.queryOne<any>(`SELECT 1 FROM messages WHERE owner_zalo_id = ? AND msg_id = ?${scope.sql}`, [ownerZaloId, String(msgId), ...scope.params])) {
            this.run(SQL + `msg_id = ?${scope.sql}`, [recalledContent, originalContent, originalMsgType, ownerZaloId, String(msgId), ...scope.params]);
        } else {
            this.run(SQL + `cli_msg_id = ? AND msg_type != 'recalled'${scope.sql}`, [recalledContent, originalContent, originalMsgType, ownerZaloId, String(msgId), ...scope.params]);
        }
    }

    /** If the unsent message is the conversation's last_message, updates the preview */
    public updateLastMessageIfRecalled(ownerZaloId: string, threadId: string, msgId: string): void {
        if (!this.initialized || !threadId) return;
        try {
            const contact = this.queryOne<any>('SELECT last_message FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?', [ownerZaloId, threadId]);
            if (!contact) return;
            const lastMsg = this.queryOne<any>(
                `SELECT content, msg_type, timestamp FROM messages WHERE owner_zalo_id = ? AND ${SAME_THREAD_SQL} AND msg_id = ?`,
                [ownerZaloId, threadId, String(msgId)]
            );
            if (lastMsg) {
                this.run(
                    'UPDATE contacts SET last_message = ? WHERE owner_zalo_id = ? AND contact_id = ?',
                    [tr('Tin nhắn đã bị thu hồi'), ownerZaloId, threadId]
                );
            }
        } catch (err: any) {
            Logger.warn(`[DatabaseService] updateLastMessageIfRecalled: ${err.message}`);
        }
    }

    public getMessageById(ownerZaloId: string, msgId: string, threadId?: string): Message | undefined {
        if (!this.initialized || !msgId) return undefined;
        const m = String(msgId);
        // Zalo TQuote points at globalMsgId; media events may have been persisted
        // with a distinct cli_msg_id, while ordinary text commonly has both IDs
        // equal. The old `(msg_id = ? OR cli_msg_id = ?)` OR defeats the
        // (msg_id, owner, channel, thread_id) unique index → full scan (measured ~28s
        // on an account of 1.3M messages). Split into 2 index lookups instead of OR.
        //
        // 1) Look up msg_id first (unique index). msg_id is unique only per (owner,
        //    channel, thread); with Telegram msg_id can repeat across chats, so
        //    make the choice deterministic with `id DESC` (the newest row wins).
        //    Conversation: SAME_THREAD_SQL (thread_id = ? makes SQLite scan the whole conversation).
        const byMsgId = threadId
            ? this.queryOne<Message>(
                `SELECT * FROM messages
                 WHERE owner_zalo_id = ? AND msg_id = ? AND ${SAME_THREAD_SQL}
                 ORDER BY id DESC LIMIT 1`,
                [ownerZaloId, m, threadId]
            )
            : this.queryOne<Message>(
                `SELECT * FROM messages
                 WHERE owner_zalo_id = ? AND msg_id = ?
                 ORDER BY id DESC LIMIT 1`,
                [ownerZaloId, m]
            );
        if (byMsgId) return byMsgId;
        // 2) Fallback sang cli_msg_id (idx_messages_cli) cho tin media/quote
        //    stores only the client id.
        return threadId
            ? this.queryOne<Message>(
                `SELECT * FROM messages
                 WHERE owner_zalo_id = ? AND cli_msg_id = ? AND ${SAME_THREAD_SQL}
                 ORDER BY id DESC LIMIT 1`,
                [ownerZaloId, m, threadId]
            )
            : this.queryOne<Message>(
                `SELECT * FROM messages
                 WHERE owner_zalo_id = ? AND cli_msg_id = ?
                 ORDER BY id DESC LIMIT 1`,
                [ownerZaloId, m]
            );
    }

    /**
     * Zalo reminder card (shared/zalo/zaloReminderCard): saves the whole title looked up on the group board as
     * `fullTitle` in the message content, so the card shows it without asking Zalo again. False when the message is
     * missing or is not a reminder card.
     */
    public saveZaloReminderFullTitle(ownerZaloId: string, msgId: string, threadId: string | undefined, fullTitle: string): boolean {
        if (!this.initialized || !msgId || !String(fullTitle || '').trim()) return false;
        const row = this.getMessageById(ownerZaloId, msgId, threadId) as (Message & { id?: number }) | undefined;
        if (!row?.id || !parseZaloReminderCard(row.content)) return false;
        const content = withReminderFullTitle(String(row.content || ''), fullTitle);
        if (!content) return false;
        this.run('UPDATE messages SET content = ? WHERE id = ?', [content, row.id]);
        return true;
    }

    /**
     * The Zalo poll message (group.poll) of this poll. Every vote moves it to the end of the conversation, so it is among the newest messages: read
     * from there, in the read worker. A poll older than POLL_SEARCH_MESSAGES counts as unknown (reading a whole conversation took 26 s for 136,000 messages).
     */
    private async findPollMessageId(ownerZaloId: string, threadId: string, pollId: string): Promise<string | null> {
        for (const [skip, take] of [[0, 300], [300, POLL_SEARCH_MESSAGES - 300]]) {
            const rows = await this.queryAsync<{ msg_id: string; content: string }>(
                `SELECT m.msg_id, m.content FROM (
                    SELECT id, timestamp FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC LIMIT ? OFFSET ?
                 ) AS newest CROSS JOIN messages AS m ON m.id = newest.id
                 WHERE m.msg_type = 'group.poll' ORDER BY newest.timestamp ASC`,
                [ownerZaloId, threadId, take, skip], 'heavy'
            );
            for (const row of rows) {
                try {
                    const c = JSON.parse(row.content || '{}');
                    const params = typeof c.params === 'string' ? JSON.parse(c.params) : (c.params || {});
                    if (String(params.pollId || '') === String(pollId)) return String(row.msg_id);
                } catch { /* another kind of poll line */ }
            }
        }
        return null;
    }

    /** Batch lookup: fetch many messages by IDs in 1 query */
    public getMessagesByIds(ownerZaloId: string, msgIds: string[]): Message[] {
        if (!this.initialized || !msgIds.length) return [];
        const placeholders = msgIds.map(() => '?').join(',');
        return this.query<Message>(
            `SELECT * FROM messages WHERE owner_zalo_id = ? AND msg_id IN (${placeholders})`,
            [ownerZaloId, ...msgIds.map(String)]
        );
    }

    /**
     * Deletes a conversation from the DB (deletes the contact + all its messages). The contact and the newest messages go right now; when there are many
     * messages the rest follows in the background in short slices (purge/messagePurge.ts): 100,000 messages in one DELETE froze the app for over a minute.
     */
    public deleteConversation(ownerZaloId: string, contactId: string): void {
        if (!this.initialized) return;
        try {
            const target = conn();
            const upTo = Number((target.prepare('SELECT max(id) AS n FROM messages').get() as { n?: number } | undefined)?.n) || 0;
            const job: MessagePurgeJob = { owner: String(ownerZaloId), thread: String(contactId), upTo };
            this.runNoSave('DELETE FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?', [ownerZaloId, contactId]);
            const finished = !upTo || deleteConversationNow(target, job, DELETE_NOW_BUDGET_MS);
            if (!finished) {
                addMessagePurgeJob(target, job);
                this.hideDeletedMessages(target, readMessagePurgeJobs(target));
                void this.runPendingDeletes(target);
            }
            Logger.log(`[DatabaseService] Deleted conversation ${contactId} for ${ownerZaloId}${finished ? '' : ' (its older messages follow in the background)'}`);
        } catch (err: any) {
            Logger.error(`[DatabaseService] deleteConversation error: ${err.message}`);
        }
    }

    // ─── Settings Operations ──────────────────────────────────────────────

    public getSetting(key: string): string | null {
        if (!this.initialized) return null;
        const row = this.queryOne<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [key]);
        return row?.value ?? null;
    }

    public setSetting(key: string, value: string): void {
        if (!this.initialized) return;
        this.run(
            `INSERT INTO app_settings (key, value, updated_at) VALUES (?,?,datetime('now'))
             ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
            [key, value]
        );
    }

    // ─── Image URL Helpers ────────────────────────────────────────────────

    /** Extract the image URL from a Zalo content object */
    public static extractImageUrlFromContent(contentRaw: any): string {
        if (!contentRaw || typeof contentRaw !== 'object') return '';
        let p: any = contentRaw.params;
        if (typeof p === 'string') { try { p = JSON.parse(p); } catch { p = null; } }
        return (p?.hd || p?.rawUrl) || contentRaw.normalUrl || contentRaw.hdUrl || contentRaw.hd || contentRaw.href || contentRaw.thumb || contentRaw.url || '';
    }

    /**
     * Converts cliMsgType (an integer from TQuote) to msgType (the string used by zca-js)
     * The reverse mapping of getClientMessageType() in zca-js/utils.js
     */
    public static clientMsgTypeToMsgType(cliMsgType: number): string {
        switch (cliMsgType) {
            case 1:  return 'webchat';
            case 31: return 'chat.voice';
            case 32: return 'chat.photo';
            case 36: return 'chat.sticker';
            case 37: return 'chat.doodle';
            case 38: return 'chat.recommended';
            case 43: return 'chat.location.new';
            case 44: return 'chat.video.msg';
            case 46: return 'share.file';
            case 49: return 'chat.gif';
            default: return 'webchat';
        }
    }

    /** Extract the image URL from quote data */
    public extractImageUrlFromQuote(rawQuote: any): string {
        if (!rawQuote) return '';
        const attach = rawQuote.attach;
        const msg = rawQuote.msg;

        /** only returns CDN image URLs, avoiding a plain web page href */
        const isImageUrl = (url: string): boolean => {
            if (!url) return false;
            return /\.(jpe?g|png|gif|webp|bmp)(\?|$)/i.test(url) ||
                /zdn\.vn|zadn\.vn|cloudfront\.net/i.test(url);
        };

        // 1. Try attach
        if (attach) {
            try {
                const parsed = typeof attach === 'string' ? JSON.parse(attach) : attach;
                const item = Array.isArray(parsed) ? parsed[0] : parsed;
                if (item && typeof item === 'object') {
                    const url = DatabaseService.extractImageUrlFromContent(item) || DatabaseService.extractImageUrlFromContent(item.data);
                    if (url) return url;
                }
            } catch {}
        }
        // 2. Try msg
        const msgObj: any = (msg && typeof msg === 'string' && msg !== '' && msg !== 'null')
            ? (() => { try { return JSON.parse(msg); } catch { return null; } })()
            : (msg && typeof msg === 'object' ? msg : null);

        if (msgObj && typeof msgObj === 'object') {
            const action = String(msgObj.action || '');
            // Parse params to get hd / rawUrl
            let p: any = msgObj.params;
            if (typeof p === 'string') { try { p = JSON.parse(p); } catch { p = null; } }
            if (p?.hd || p?.rawUrl) return p.hd || p.rawUrl;
            // Link preview: use only the thumb (thumbnail), NOT the href (the web page URL)
            if (action === 'recommened.link' || action === 'recommended.link') {
                return String(msgObj.thumb || '');
            }
            // Other types: return href only if it looks like a CDN image
            const hrefUrl = String(msgObj.href || '');
            if (hrefUrl && isImageUrl(hrefUrl)) return hrefUrl;
            return String(msgObj.thumb || '');
        }
        return '';
    }

    /** DB path of the running code (see currentDb). */
    public getDbPath(): string {
        const scope = currentDbScope();
        if (scope?.kind === 'path') return scope.dbPath;
        if (scope?.kind === 'ui' && uiDb && getUiRemoteWorkspace()) return uiDbPath;
        return this.dbPath;
    }

    // ─── Link Operations ──────────────────────────────────────────────

    public saveLink(ownerZaloId: string, threadId: string, msgId: string, url: string, title: string, domain: string, thumbUrl: string, timestamp: number): void {
        if (!this.initialized) return;
        try {
            this.run(
                'INSERT OR IGNORE INTO links (owner_zalo_id, thread_id, msg_id, url, title, domain, thumb_url, timestamp) VALUES (?,?,?,?,?,?,?,?)',
                [ownerZaloId, threadId, msgId, url, title, domain, thumbUrl, timestamp]
            );
        } catch (err: any) {
            Logger.warn(`[DatabaseService] saveLink error: ${err.message}`);
        }
    }

    public getLinks(ownerZaloId: string, threadId: string, limit = 50, offset = 0): any[] {
        return this.runReadPlan(this.getLinksPlan(ownerZaloId, threadId, limit, offset));
    }

    /** getLinks in the read worker: the first open of a conversation looks through all of its messages. */
    public getLinksAsync(ownerZaloId: string, threadId: string, limit = 50, offset = 0): Promise<any[]> {
        return this.runReadPlanAsync(this.getLinksPlan(ownerZaloId, threadId, limit, offset), 'heavy');
    }

    private *getLinksPlan(ownerZaloId: string, threadId: string, limit: number, offset: number): ReadPlan<any[]> {
        if (!this.initialized) return [];
        // Migrate links table if missing (for existing DBs)
        try {
            const tables = this.query<any>(`SELECT name FROM sqlite_master WHERE type='table' AND name='links'`);
            if (tables.length === 0) {
                conn().exec(`CREATE TABLE IF NOT EXISTS links (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_zalo_id TEXT NOT NULL, thread_id TEXT NOT NULL, msg_id TEXT NOT NULL, url TEXT NOT NULL, title TEXT DEFAULT '', domain TEXT DEFAULT '', thumb_url TEXT DEFAULT '', timestamp INTEGER NOT NULL, UNIQUE(owner_zalo_id, msg_id))`);
                conn().exec(`CREATE INDEX IF NOT EXISTS idx_links_thread ON links(owner_zalo_id, thread_id, timestamp)`);
                this.save();
            }
        } catch {}

        // Backfill links from old messages (data that predates the links table): once / conversation / session, new messages save links right when received
        // (saveLink, saveFBMessage). Before, it ran on every open of the Links tab: a conversation without links was rescanned in full, and
        // the Facebook message query scanned all messages of the Zalo / Telegram conversation (never matched), 113k messages ≈ 0,7 s.
        const backfillKey = `${this.getDbPath()}|${ownerZaloId}|${threadId}`;
        if (!linksBackfilledThreads.has(backfillKey)) {
            yield* this.backfillThreadLinksPlan(ownerZaloId, threadId);
            linksBackfilledThreads.add(backfillKey);
        }

        return yield readAll(
            'SELECT * FROM links WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC LIMIT ? OFFSET ?',
            [ownerZaloId, threadId, limit, offset]
        );
    }

    /** getLinks: backfills the links table from messages saved before the table existed (Zalo links not yet in the table; URLs in Facebook messages). */
    private *backfillThreadLinksPlan(ownerZaloId: string, threadId: string): ReadPlan<void> {
        // Backfill from messages table - only if no links exist yet for this thread
        try {
            const existing = yield readOne(
                'SELECT 1 FROM links WHERE owner_zalo_id = ? AND thread_id = ? LIMIT 1',
                [ownerZaloId, threadId]
            );
            if (!existing) {
                const msgs = yield readAll(
                    `SELECT msg_id, content, timestamp FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND msg_type IN ('chat.recommended','chat.recommend') ORDER BY timestamp DESC LIMIT 300`,
                    [ownerZaloId, threadId]
                );
                if (msgs.length > 0) {
                    const stmt = conn().prepare(
                        'INSERT OR IGNORE INTO links (owner_zalo_id, thread_id, msg_id, url, title, domain, thumb_url, timestamp) VALUES (?,?,?,?,?,?,?,?)'
                    );
                    let backfilled = 0;
                    const commit = this.beginWriteBatch();
                    for (const m of msgs) {
                        try {
                            const parsed = JSON.parse(m.content || '{}');
                            if (String(parsed.action || '') === 'recommened.link') {
                                const href = String(parsed.href || parsed.title || '');
                                if (!href) continue;
                                const params = (() => { try { const p = parsed.params; return typeof p === 'string' ? JSON.parse(p) : (p || {}); } catch { return {}; } })();
                                const title = String(params.mediaTitle || parsed.title || href);
                                const domain = String(params.src || '');
                                const thumbUrl = String(parsed.thumb || '');
                                stmt.run(ownerZaloId, threadId, m.msg_id, href, title, domain, thumbUrl, m.timestamp);
                                backfilled++;
                            }
                        } catch {}
                    }
                    commit();
                    if (backfilled > 0) this.save();
                }
            }
        } catch {}

        // Backfill from Facebook messages that have URLs, only Facebook conversations (the newest message is a Facebook message)
        try {
            const newest: { channel: string | null } | undefined = yield readOne(
                'SELECT channel FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC LIMIT 1',
                [ownerZaloId, threadId]
            );
            if (newest?.channel !== 'facebook') return;
            const fbMsgs: any[] = yield readAll(
                `SELECT msg_id, content, timestamp FROM messages
                 WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook'
                   AND msg_type = 'text' AND content IS NOT NULL
                 ORDER BY timestamp DESC LIMIT 500`,
                [ownerZaloId, threadId]
            );
            if (fbMsgs.length > 0) {
                const urlRegex = /(https?:\/\/[^\s"'<>]+)/g;
                const stmt = conn().prepare(
                    'INSERT OR IGNORE INTO links (owner_zalo_id, thread_id, msg_id, url, title, domain, thumb_url, timestamp) VALUES (?,?,?,?,?,?,?,?)'
                );
                let backfilled = 0;
                const commit = this.beginWriteBatch();
                for (const m of fbMsgs) {
                    const text = m.content || '';
                    const matches = text.match(urlRegex);
                    if (!matches) continue;
                    // Trailing punctuation / closing brackets are not part of the link (as in the chat frame, shared/chat/urlText)
                    for (const url of matches.map(trimUrlEnd).filter(isLinkableUrl)) {
                        try {
                            const domain = new URL(url).hostname;
                            stmt.run(ownerZaloId, threadId, m.msg_id + '_' + url.slice(0, 20), url, url, domain, '', m.timestamp);
                            backfilled++;
                        } catch {}
                    }
                }
                commit();
                if (backfilled > 0) this.save();
            }
        } catch {}
    }

    // ─── Group Member Cache ───────────────────────────────────────────────

    public saveGroupMembers(
        ownerZaloId: string,
        groupId: string,
        members: Array<{ memberId: string; displayName: string; avatar: string; role: number; username?: string }>
    ): void {
        if (!this.initialized) return;
        const now = Date.now();
        const stmt = conn().prepare(GROUP_MEMBER_UPSERT_SQL);
        // 1 transaction for the whole list (a group of several thousand members: each command committing by itself blocks the main thread many times longer)
        conn().transaction(() => {
            for (const m of members) {
                stmt.run(ownerZaloId, groupId, m.memberId, m.displayName || '', m.avatar || '', m.role || 0, m.username || '', now);
            }
        })();
        this.save();
        Logger.log(`[DB] Saved ${members.length} group members for group ${groupId}`);
    }

    /**
     * saveGroupMembers for a whole member list: every time the list is loaded everybody comes again, nearly all of them unchanged. What is stored is read in
     * the read worker and only the people who changed are written, in short slices. The first person of the list is always written: `updated_at` tells the
     * screens when the list was loaded last.
     */
    public async saveGroupMembersAsync(...[ownerZaloId, groupId, members]: Parameters<DatabaseService['saveGroupMembers']>): Promise<void> {
        if (!this.initialized) return;
        if (members.length <= FEW_GROUP_MEMBERS) return this.saveGroupMembers(ownerZaloId, groupId, members);
        const dbPath = this.getDbPath();
        const people = [...new Map(members.map((m) => [String(m.memberId), m])).values()];
        const stored = new Map<string, { display_name: string; avatar: string; role: number; username: string }>();
        for (let i = 0; i < people.length; i += 400) {
            const ids = people.slice(i, i + 400).map((m) => String(m.memberId));
            for (const row of await this.queryAsync<any>(
                `SELECT member_id, display_name, avatar, role, username FROM page_group_member
                 WHERE owner_zalo_id = ? AND group_id = ? AND member_id IN (${ids.map(() => '?').join(',')})`,
                [ownerZaloId, groupId, ...ids],
            )) stored.set(String(row.member_id), row);
        }
        // The order of getGroupMembers / getAllGroupMembers
        const first = people.reduce((a, b) => {
            const higher = (Number(b.role) || 0) - (Number(a.role) || 0);
            return higher > 0 || (higher === 0 && String(b.memberId) < String(a.memberId)) ? b : a;
        });
        const changed = people.filter((m) => {
            const row = stored.get(String(m.memberId));
            return m === first || !row || row.display_name !== (m.displayName || '') || row.avatar !== (m.avatar || '')
                || Number(row.role) !== (Number(m.role) || 0) || (!!m.username && row.username !== m.username);
        });
        this.mustStillBeOn(dbPath);
        const now = Date.now();
        await this.writeInSlices(changed.length, (from, to) => {
            const stmt = conn().prepare(GROUP_MEMBER_UPSERT_SQL);
            for (const m of changed.slice(from, to)) {
                stmt.run(ownerZaloId, groupId, m.memberId, m.displayName || '', m.avatar || '', m.role || 0, m.username || '', now);
            }
        });
        Logger.log(`[DB] Saved ${changed.length} of ${members.length} group members for group ${groupId}`);
    }

    /** Insert or update a SINGLE group member without touching others */
    public upsertGroupMember(
        ownerZaloId: string,
        groupId: string,
        member: { memberId: string; displayName: string; avatar: string; role: number; username?: string }
    ): void {
        if (!this.initialized) return;
        conn().prepare(GROUP_MEMBER_UPSERT_SQL)
            .run(ownerZaloId, groupId, member.memberId, member.displayName || '', member.avatar || '', member.role || 0, member.username || '', Date.now());
        this.save();
        // Individual member hydration is expected during Telegram catch-up;
        // emitting one line per member makes the Electron log unusable.
        // Logger.log(`[DB] Upserted member ${member.memberId} role=${member.role} in group ${groupId}`);
    }

    /**
     * One membership snapshot: people in `presentIds` are in the group. When `complete` is true, every other known row is
     * marked as left. `at` (ms) is when the evidence was collected: older evidence never overrides newer evidence, so a
     * service message replayed from history cannot undo a fresh member list.
     */
    public applyGroupMembership(
        ownerZaloId: string,
        groupId: string,
        presentIds: string[],
        options: { complete: boolean; at?: number },
    ): void {
        if (!this.initialized || !ownerZaloId || !groupId) return;
        const at = Number(options?.at) || Date.now();
        const ids = Array.from(new Set((presentIds || []).map((id) => String(id)).filter(Boolean)));
        const chunkSize = 400;
        conn().transaction(() => {
            if (options?.complete) {
                // Mark everyone left first, then restore the people in this snapshot: chunked NOT IN would let one chunk
                // mark a person who is present in another chunk.
                conn().prepare(
                    `UPDATE page_group_member SET left_at = ?, membership_at = ?
                     WHERE owner_zalo_id = ? AND group_id = ? AND left_at IS NULL AND membership_at <= ?`
                ).run(at, at, ownerZaloId, groupId, at);
            }
            for (let start = 0; start < ids.length; start += chunkSize) {
                const chunk = ids.slice(start, start + chunkSize);
                conn().prepare(
                    `UPDATE page_group_member SET left_at = NULL, membership_at = ?
                     WHERE owner_zalo_id = ? AND group_id = ? AND membership_at <= ?
                       AND member_id IN (${chunk.map(() => '?').join(', ')})`
                ).run(at, ownerZaloId, groupId, at, ...chunk);
            }
        })();
        this.save();
    }

    /**
     * Mark ONE person as left (`leftAt` ms) or back in the group (`null`). Only an existing row is updated, and only when
     * the row's newest evidence is not newer than `at`.
     */
    public setGroupMemberLeft(
        ownerZaloId: string,
        groupId: string,
        memberId: string,
        leftAt: number | null,
        at = Date.now(),
    ): void {
        if (!this.initialized || !ownerZaloId || !groupId || !memberId) return;
        const moment = Number(at) || Date.now();
        this.run(
            `UPDATE page_group_member SET left_at = ?, membership_at = ?
             WHERE owner_zalo_id = ? AND group_id = ? AND member_id = ? AND membership_at <= ?`,
            [leftAt == null ? null : Number(leftAt), moment, ownerZaloId, groupId, String(memberId), moment],
        );
        this.save();
    }

    /** Add left_at / membership_at to page_group_member of databases created before membership tracking. */
    private migrateGroupMemberMembershipColumns(): void {
        const cols = this.query<any>(`PRAGMA table_info(page_group_member)`);
        if (!cols || cols.length === 0) return;
        let changed = false;
        if (!cols.some((c: any) => c.name === 'left_at')) {
            conn().exec(`ALTER TABLE page_group_member ADD COLUMN left_at INTEGER DEFAULT NULL`);
            Logger.log('[DatabaseService] Migration: added left_at column to page_group_member');
            changed = true;
        }
        if (!cols.some((c: any) => c.name === 'membership_at')) {
            conn().exec(`ALTER TABLE page_group_member ADD COLUMN membership_at INTEGER DEFAULT 0`);
            Logger.log('[DatabaseService] Migration: added membership_at column to page_group_member');
            changed = true;
        }
        if (changed) this.save();
    }

    /** Remove a SINGLE group member from DB */
    public removeGroupMember(ownerZaloId: string, groupId: string, memberId: string): void {
        if (!this.initialized) return;
        conn().prepare(
            `DELETE FROM page_group_member WHERE owner_zalo_id = ? AND group_id = ? AND member_id = ?`
        ).run(ownerZaloId, groupId, memberId);
        this.save();
        Logger.log(`[DB] Removed member ${memberId} from group ${groupId}`);
    }

    public getGroupMembers(ownerZaloId: string, groupId: string): Array<{
        member_id: string;
        display_name: string;
        avatar: string;
        role: number;
        username: string;
        updated_at: number;
    }> {
        return this.runReadPlan(this.getGroupMembersPlan(ownerZaloId, groupId));
    }

    /** This person is stored as a member of the group (no `memberId`: anybody is). One row is read, not the whole list. */
    public hasGroupMember(ownerZaloId: string, groupId: string, memberId?: string): boolean {
        if (!this.initialized) return false;
        const one = memberId === undefined ? [] : [memberId];
        return !!this.queryOne(
            `SELECT 1 AS x FROM page_group_member WHERE owner_zalo_id = ? AND group_id = ?${one.length ? ' AND member_id = ?' : ''} LIMIT 1`,
            [ownerZaloId, groupId, ...one],
        );
    }

    /** getGroupMembers in the read worker. */
    public getGroupMembersAsync(...args: Parameters<DatabaseService['getGroupMembers']>): Promise<ReturnType<DatabaseService['getGroupMembers']>> {
        return this.runReadPlanAsync(this.getGroupMembersPlan(...args));
    }

    private *getGroupMembersPlan(ownerZaloId: string, groupId: string): ReadPlan<ReturnType<DatabaseService['getGroupMembers']>> {
        if (!this.initialized) return [];
        return yield readAll(
            `SELECT member_id, display_name, avatar, role, username, updated_at
             FROM page_group_member
             WHERE owner_zalo_id = ? AND group_id = ?
             ORDER BY role DESC`,
            [ownerZaloId, groupId]
        );
    }

    /**
     * WHERE part of a conversation search by name, alias, phone or code (the conversation list, the search box, the employee REST
     * API, Public API): accent- and case-insensitive (deplao_fold: "Đ" = "d", uppercase Vietnamese letters too), word by word in any
     * order like the search box in memory (ui/lib/chat/conversations/conversationSearch): "nhanh.vn me" finds "Nhanh.vn - Members 2026".
     * All words in the same column. null = no word.
     */
    public contactSearchSql(search: string): { sql: string; params: string[] } | null {
        const words = foldSearchText(search).split(/\s+/).filter(Boolean).slice(0, 8);
        if (words.length === 0) return null;
        this.ensureFoldFunction();
        const params: string[] = [];
        const columns = ['deplao_fold(display_name)', 'deplao_fold(alias)', 'contact_id', 'phone'].map((column) => {
            const likes = words.map((word) => {
                // A phone-like word also matches the other notation (0912... <-> 84912...): WhatsApp / Instagram store international digits
                const forms = column === 'phone' ? DatabaseService.phoneSearchForms(word) : [word];
                const alternatives = forms.map((form) => {
                    params.push(`%${escapeLikePattern(form)}%`);
                    return `${column} LIKE ? ESCAPE '\\'`;
                });
                return alternatives.length > 1 ? `(${alternatives.join(' OR ')})` : alternatives[0];
            });
            return `(${likes.join(' AND ')})`;
        });
        return { sql: `(${columns.join(' OR ')})`, params };
    }

    /**
     * WHERE part of an accent- and case-insensitive search over SQL text expressions (deplao_fold), word by word in any order:
     * every word has to appear in at least one of them. "bảng giá" finds "bang-gia-2026.jpg". null = no word to look for.
     */
    public foldedWordsSql(search: string, columns: readonly string[]): { sql: string; params: string[] } | null {
        const words = foldSearchText(search).split(/\s+/).filter(Boolean).slice(0, 8);
        if (words.length === 0 || columns.length === 0) return null;
        this.ensureFoldFunction();
        const params: string[] = [];
        const groups = words.map((word) => {
            const pattern = `%${escapeLikePattern(word)}%`;
            return `(${columns.map((column) => {
                params.push(pattern);
                return `deplao_fold(${column}) LIKE ? ESCAPE '\\'`;
            }).join(' OR ')})`;
        });
        return { sql: `(${groups.join(' AND ')})`, params };
    }

    /**
     * Search forms of one typed word that looks like a phone number (digits, optional leading +): the word itself plus the
     * other notation, 0xxxxxxxxx <-> 84xxxxxxxxx (+84 counts as 84). Any other word returns just itself.
     */
    public static phoneSearchForms(word: string): string[] {
        const text = String(word || '');
        if (!/^\+?\d{3,}$/.test(text)) return [text];
        const digits = text.replace(/\D/g, '');
        const forms = [text];
        if (digits.startsWith('0')) forms.push(`84${digits.replace(/^0+/, '')}`);
        else if (digits.startsWith('84') && digits.length >= 4) forms.push(`0${digits.slice(2).replace(/^0+/, '')}`);
        if (text.startsWith('+')) forms.push(digits);
        return Array.from(new Set(forms.filter((f) => f.length >= 3)));
    }

    /** The connection already has the SQL function `deplao_fold` (the main DB and the secondary DB of withDbPath are different connections). */
    private static readonly foldFunctionDbs = new WeakSet<object>();

    /** SQL function `deplao_fold(text)`: strips Vietnamese diacritics + lowercase (foldSearchText), for searching / sorting member names. */
    private ensureFoldFunction(): void {
        if (!currentDb() || DatabaseService.foldFunctionDbs.has(conn())) return;
        conn().function('deplao_fold', { deterministic: true }, (value: unknown) => foldSearchText(value));
        DatabaseService.foldFunctionDbs.add(conn());
    }

    /**
     * One page of group members (the "Thành viên" (Members) panel of the chat frame): every member already in the DB: member scan,
     * hidden members, members collected from Telegram message history, API sync. Search by name / @username / id, accent- and case-insensitive.
     * Fixed order for paging: group owner, deputy / admin, member; people with a name before people with only an
     * id; then by name. `ownerRole` = the role value of the group owner for the channel (Zalo 2, Telegram 1; shared/chat/groupMemberRoles).
     * @username: from the row; if the row has none, the Telegram @username known for that person is used (telegram_peers). `namedOnly`: skips
     * people without a name (id only), the @mention box.
     */
    public getGroupMembersPage(
        ownerZaloId: string,
        groupId: string,
        options: { query?: string; limit?: number; offset?: number; ownerRole?: number; namedOnly?: boolean } = {},
    ): {
        members: Array<{ member_id: string; display_name: string; avatar: string; role: number; username: string; phone: string; updated_at: number; left_at: number | null }>;
        total: number;
        leftTotal: number;
    } {
        return this.runReadPlan(this.getGroupMembersPagePlan(ownerZaloId, groupId, options));
    }

    /** getGroupMembersPage in the read worker. */
    public getGroupMembersPageAsync(...args: Parameters<DatabaseService['getGroupMembersPage']>): Promise<ReturnType<DatabaseService['getGroupMembersPage']>> {
        return this.runReadPlanAsync(this.getGroupMembersPagePlan(...args));
    }

    private *getGroupMembersPagePlan(
        ownerZaloId: string,
        groupId: string,
        options: { query?: string; limit?: number; offset?: number; ownerRole?: number; namedOnly?: boolean } = {},
    ): ReadPlan<ReturnType<DatabaseService['getGroupMembersPage']>> {
        if (!this.initialized || !ownerZaloId || !groupId) return { members: [], total: 0, leftTotal: 0 };
        this.ensureFoldFunction();
        const limit = Math.min(Math.max(Math.floor(Number(options.limit) || 50), 1), 500);
        const offset = Math.max(Math.floor(Number(options.offset) || 0), 0);
        const ownerRole = Number(options.ownerRole) === 1 ? 1 : 2;
        const { join, username, phone } = this.groupMemberSource();
        // A member id made only of digits (drops the junk from old parse errors such as "profiles"), as in CRM Groups
        const conditions = [`gm.owner_zalo_id = ?`, `gm.group_id = ?`, `gm.member_id GLOB '[0-9]*'`, `gm.member_id NOT GLOB '*[^0-9]*'`];
        const params: unknown[] = [ownerZaloId, groupId];
        if (options.namedOnly) conditions.push(`TRIM(COALESCE(gm.display_name, '')) <> ''`, `gm.display_name <> gm.member_id`);
        const query = foldSearchText(options.query);
        if (query) {
            const like = `%${escapeLikePattern(query)}%`;
            conditions.push(`(deplao_fold(gm.display_name) LIKE ? ESCAPE '\\' OR deplao_fold(${username}) LIKE ? ESCAPE '\\' OR gm.member_id LIKE ? ESCAPE '\\')`);
            params.push(like, like, like);
        }
        const where = conditions.join(' AND ');
        const columns = `gm.member_id, gm.display_name, gm.avatar, gm.role, ${username} AS username, ${phone} AS phone, gm.updated_at, gm.left_at`;
        // People who left the group go to the bottom of every page, then the usual owner / admin / name order.
        const order = `ORDER BY CASE WHEN gm.left_at IS NULL THEN 0 ELSE 1 END,
                      CASE WHEN gm.role = ? THEN 0 WHEN gm.role > 0 THEN 1 ELSE 2 END,
                      CASE WHEN TRIM(COALESCE(gm.display_name, '')) = '' OR gm.display_name = gm.member_id THEN 1 ELSE 0 END,
                      deplao_fold(gm.display_name), gm.member_id`;
        if (query) {
            // Search by @username: a required condition from telegram_peers for every row
            const total = Number((yield readOne(`SELECT COUNT(*) AS n FROM page_group_member gm ${join} WHERE ${where}`, params))?.n || 0);
            const leftTotal = Number((yield readOne(
                `SELECT COUNT(*) AS n FROM page_group_member gm ${join} WHERE ${where} AND gm.left_at IS NOT NULL`, params,
            ))?.n || 0);
            const members = yield readAll(
                `SELECT ${columns} FROM page_group_member gm ${join} WHERE ${where} ${order} LIMIT ? OFFSET ?`,
                [...params, ownerRole, limit, offset],
            );
            return { members, total, leftTotal };
        }
        // Not searching: count, sort and cut the page only on page_group_member; @username is only fetched for the rows of the page. The JOIN uses the
        // primary key, so it does not change the row count, and re-sorting on the same key (member_id is unique within the group) keeps the old order. A group of 5k people:
        // count 8 → 0,7 ms, page 28 → 12 ms (the rest is deplao_fold for each name).
        const total = Number((yield readOne(`SELECT COUNT(*) AS n FROM page_group_member gm WHERE ${where}`, params))?.n || 0);
        const leftTotal = Number((yield readOne(
            `SELECT COUNT(*) AS n FROM page_group_member gm WHERE ${where} AND gm.left_at IS NOT NULL`, params,
        ))?.n || 0);
        const members = yield readAll(
            `SELECT ${columns}
             FROM (SELECT * FROM page_group_member gm WHERE ${where} ${order} LIMIT ? OFFSET ?) gm ${join}
             ${order}`,
            [...params, ownerRole, limit, offset, ownerRole],
        );
        return { members, total, leftTotal };
    }

    /**
     * @username of a group member (`gm` = page_group_member): from the row; if missing, the Telegram @username known for that person
     * (`join` with telegram_peers, saved each time that person is seen anywhere, including before page_group_member kept @username).
     */
    private groupMemberSource(): { join: string; username: string; phone: string } {
        if (!this.hasTable('telegram_peers')) return { join: '', username: `COALESCE(gm.username, '')`, phone: `''` };
        return {
            join: 'LEFT JOIN telegram_peers tp ON tp.owner_zalo_id = gm.owner_zalo_id AND tp.peer_id = gm.member_id',
            username: `COALESCE(NULLIF(gm.username, ''), tp.username, '')`,
            // Phone known for that person (Telegram), for "add to contacts"
            phone: `COALESCE(tp.phone, '')`,
        };
    }

    /** Whether the table exists in the DB in use - remembered per connection (the main DB and the secondary DB of withDbPath differ). */
    private static readonly knownTables = new WeakMap<object, Map<string, boolean>>();

    private hasTable(name: string): boolean {
        if (!currentDb()) return false;
        let tables = DatabaseService.knownTables.get(conn());
        if (!tables) {
            tables = new Map();
            DatabaseService.knownTables.set(conn(), tables);
        }
        let exists = tables.get(name);
        if (exists === undefined) {
            exists = !!this.queryOne<{ ok: number }>(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`, [name]);
            tables.set(name, exists);
        }
        return exists;
    }

    /** Get all group members of all groups of an account (bulk load) */
    public getAllGroupMembers(ownerZaloId: string): Array<{
        group_id: string;
        member_id: string;
        display_name: string;
        avatar: string;
        role: number;
        updated_at: number;
    }> {
        return this.runReadPlan(this.getAllGroupMembersPlan(ownerZaloId));
    }

    /** getAllGroupMembers in the read worker (tens of thousands of rows for an account with many groups). */
    public getAllGroupMembersAsync(...args: Parameters<DatabaseService['getAllGroupMembers']>): Promise<ReturnType<DatabaseService['getAllGroupMembers']>> {
        return this.runReadPlanAsync(this.getAllGroupMembersPlan(...args), 'heavy');
    }

    private *getAllGroupMembersPlan(ownerZaloId: string): ReadPlan<ReturnType<DatabaseService['getAllGroupMembers']>> {
        if (!this.initialized) return [];
        return yield readAll(
            `SELECT group_id, member_id, display_name, avatar, role, updated_at
             FROM page_group_member
             WHERE owner_zalo_id = ?
             ORDER BY group_id, role DESC`,
            [ownerZaloId]
        );
    }

    // ─── Sticker Cache (device-wide) ─────────────────────────────────────

    /** Save the sticker list to the DB cache */
    public saveStickers(stickers: any[]): void {
        if (!this.initialized || !stickers?.length) return;
        try {
            const stmt = conn().prepare(
                `INSERT OR REPLACE INTO stickers
                 (sticker_id, cat_id, type, text, sticker_url, sticker_sprite_url, checksum, data_json, unsupported, updated_at)
                 VALUES (?,?,?,?,?,?,?,?,?,?)`
            );
            const now = Date.now();
            const commit = this.beginWriteBatch();
            for (const s of stickers) {
                try {
                    stmt.run(
                        s.id,
                        s.cateId ?? s.catId ?? 0,
                        s.type ?? 0,
                        s.text ?? '',
                        s.stickerUrl ?? '',
                        s.stickerSpriteUrl ?? '',
                        s.checksum ?? '',
                        JSON.stringify(s),
                        0,
                        now,
                    );
                } catch (err: any) {
                    Logger.warn(`[DB] saveStickers skip id=${s?.id}: ${err.message}`);
                }
            }
            commit();
        } catch (err: any) {
            Logger.warn(`[DB] saveStickers error: ${err.message}`);
        }
    }

    /** Get a sticker by ID from the DB cache (including the unsupported flag) */
    public getStickerById(stickerId: number): any | undefined {
        if (!this.initialized) return undefined;
        const row = this.queryOne<any>(`SELECT data_json, unsupported FROM stickers WHERE sticker_id = ?`, [stickerId]);
        if (!row) return undefined;
        try {
            const data = JSON.parse(row.data_json);
            if (data) data._unsupported = row.unsupported === 1;
            return data;
        } catch { return undefined; }
    }

    /** Mark a sticker as unsupported (avoids calling the API again) */
    public markStickerUnsupported(stickerId: number): void {
        if (!this.initialized) return;
        // If the sticker does not exist yet, create a minimal record
        this.run(
            `INSERT OR IGNORE INTO stickers (sticker_id, unsupported, data_json, updated_at) VALUES (?,1,'{}',?)`,
            [stickerId, Date.now()]
        );
        this.run(
            `UPDATE stickers SET unsupported = 1, updated_at = ? WHERE sticker_id = ?`,
            [Date.now(), stickerId]
        );
    }

    /** Check whether a sticker is marked unsupported */
    public isStickerUnsupported(stickerId: number): boolean {
        if (!this.initialized) return false;
        const row = this.queryOne<any>(`SELECT unsupported FROM stickers WHERE sticker_id = ?`, [stickerId]);
        return row?.unsupported === 1;
    }

    // ─── Sticker Packs ───────────────────────────────────────────────────

    /** Save sticker packs to the DB */
    public saveStickerPacks(packs: any[]): void {
        if (!this.initialized || !packs?.length) return;
        try {
            const stmt = conn().prepare(
                `INSERT OR REPLACE INTO sticker_packs
                 (cat_id, name, thumb_url, sticker_count, data_json, updated_at)
                 VALUES (?,?,?,?,?,?)`
            );
            const now = Date.now();
            const commit = this.beginWriteBatch();
            for (const p of packs) {
                try {
                    stmt.run(
                        p.catId ?? p.cat_id ?? 0,
                        p.name ?? '',
                        p.thumbUrl ?? p.thumb_url ?? '',
                        p.stickerCount ?? p.sticker_count ?? 0,
                        JSON.stringify(p),
                        now,
                    );
                } catch (err: any) {
                    Logger.warn(`[DB] saveStickerPacks skip catId=${p?.catId}: ${err.message}`);
                }
            }
            commit();
        } catch (err: any) {
            Logger.warn(`[DB] saveStickerPacks error: ${err.message}`);
        }
    }

    /** Get all cached sticker packs */
    public getStickerPacks(): any[] {
        if (!this.initialized) return [];
        const rows = this.query<any>(
            `SELECT data_json, updated_at FROM sticker_packs ORDER BY updated_at DESC`
        );
        return rows.map((r) => {
            try {
                const data = JSON.parse(r.data_json);
                data._updatedAt = r.updated_at;
                return data;
            } catch { return null; }
        }).filter(Boolean);
    }

    /** Get all stickers in a pack (catId) */
    public getStickersByPackId(catId: number): any[] {
        return this.runReadPlan(this.getStickersByPackIdPlan(catId));
    }

    /** getStickersByPackId in the read worker. */
    public getStickersByPackIdAsync(...args: Parameters<DatabaseService['getStickersByPackId']>): Promise<ReturnType<DatabaseService['getStickersByPackId']>> {
        return this.runReadPlanAsync(this.getStickersByPackIdPlan(...args), 'open');
    }

    private *getStickersByPackIdPlan(catId: number): ReadPlan<any[]> {
        if (!this.initialized) return [];
        const rows: any[] = yield readAll(
            `SELECT data_json, unsupported FROM stickers WHERE cat_id = ? AND unsupported = 0 ORDER BY sticker_id`,
            [catId]
        );
        return rows.map((r) => {
            try { return JSON.parse(r.data_json); } catch { return null; }
        }).filter(Boolean);
    }

    /** Get the list of recently used stickers (with full details) */
    public getRecentStickers(limit: number = 30): any[] {
        return this.runReadPlan(this.getRecentStickersPlan(limit));
    }

    /** getRecentStickers in the read worker. */
    public getRecentStickersAsync(...args: Parameters<DatabaseService['getRecentStickers']>): Promise<ReturnType<DatabaseService['getRecentStickers']>> {
        return this.runReadPlanAsync(this.getRecentStickersPlan(...args), 'open');
    }

    private *getRecentStickersPlan(limit: number = 30): ReadPlan<any[]> {
        if (!this.initialized) return [];
        // CROSS JOIN: start from the few recent stickers (SQLite would start from every sticker of the cache)
        const rows: any[] = yield readAll(
            `SELECT s.data_json
             FROM recent_stickers rs
             CROSS JOIN stickers s ON s.sticker_id = rs.sticker_id
             ORDER BY rs.used_at DESC
             LIMIT ?`,
            [limit]
        );
        return rows.map((r) => { try { return JSON.parse(r.data_json); } catch { return null; } }).filter(Boolean);
    }

    /** Add / update a sticker in the recently used list */
    public addRecentSticker(stickerId: number): void {
        if (!this.initialized) return;
        this.runNoSave(
            `INSERT OR REPLACE INTO recent_stickers (sticker_id, used_at) VALUES (?,?)`,
            [stickerId, Date.now()]
        );
        // Keep at most 50 recently used stickers
        this.runNoSave(
            `DELETE FROM recent_stickers WHERE sticker_id NOT IN (
               SELECT sticker_id FROM recent_stickers ORDER BY used_at DESC LIMIT 50
             )`
        );
        this.save();
    }

    // ─── Keyword → Sticker IDs Cache ──────────────────────────────────────

    /** Save the keyword → stickerIds mapping */
    public saveKeywordStickers(keyword: string, stickerIds: number[]): void {
        if (!this.initialized || !keyword) return;
        try {
            this.run(
                `INSERT OR REPLACE INTO keyword_stickers (keyword, sticker_ids, updated_at) VALUES (?,?,?)`,
                [keyword.toLowerCase().trim(), JSON.stringify(stickerIds), Date.now()]
            );
        } catch (err: any) {
            Logger.warn(`[DB] saveKeywordStickers error: ${err.message}`);
        }
    }

    /** Get stickerIds by keyword (null if not cached yet) */
    public getKeywordStickers(keyword: string): number[] | null {
        if (!this.initialized || !keyword) return null;
        const row = this.queryOne<any>(
            `SELECT sticker_ids, updated_at FROM keyword_stickers WHERE keyword = ?`,
            [keyword.toLowerCase().trim()]
        );
        if (!row) return null;
        try {
            return JSON.parse(row.sticker_ids);
        } catch { return null; }
    }

    /** Get sticker details by a list of IDs from the stickers table */
    public getStickersByIds(stickerIds: number[]): any[] {
        if (!this.initialized || !stickerIds?.length) return [];
        // SQLite placeholders
        const placeholders = stickerIds.map(() => '?').join(',');
        const rows = this.query<any>(
            `SELECT data_json FROM stickers WHERE sticker_id IN (${placeholders}) AND unsupported = 0`,
            stickerIds
        );
        return rows.map((r) => {
            try { return JSON.parse(r.data_json); } catch { return null; }
        }).filter(Boolean);
    }

    /** Get all cat_ids that have stickers in the cache (to build the store from the DB) */
    public getAllCachedPackSummaries(): { catId: number; count: number; thumbUrl: string }[] {
        return this.runReadPlan(this.getAllCachedPackSummariesPlan());
    }

    /** getAllCachedPackSummaries in the read worker. */
    public getAllCachedPackSummariesAsync(...args: Parameters<DatabaseService['getAllCachedPackSummaries']>): Promise<ReturnType<DatabaseService['getAllCachedPackSummaries']>> {
        return this.runReadPlanAsync(this.getAllCachedPackSummariesPlan(...args), 'open');
    }

    private *getAllCachedPackSummariesPlan(): ReadPlan<ReturnType<DatabaseService['getAllCachedPackSummaries']>> {
        if (!this.initialized) return [];
        const rows: any[] = yield readAll(
            `SELECT cat_id, COUNT(*) as cnt,
                    (SELECT sticker_url FROM stickers s2 WHERE s2.cat_id = s.cat_id AND s2.sticker_url != '' LIMIT 1) as thumb
             FROM stickers s
             WHERE cat_id > 0 AND unsupported = 0
             GROUP BY cat_id
             HAVING cnt >= 1
             ORDER BY MAX(updated_at) DESC`
        );
        return rows.map((r: any) => ({
            catId: r.cat_id,
            count: r.cnt,
            thumbUrl: r.thumb || '',
        }));
    }

    // ─── Pinned Messages ──────────────────────────────────────────────────────

    /** Get the list of pinned messages (newest first) */
    public getPinnedMessages(ownerZaloId: string, threadId: string): any[] {
        if (!this.initialized) return [];
        // Bounded: a Telegram discussion group once had its whole auto-pinned channel history stored as pins
        return this.query<any>(
            `SELECT * FROM pinned_messages WHERE owner_zalo_id=? AND thread_id=? ORDER BY pinned_at DESC LIMIT ?`,
            [ownerZaloId, threadId, PINNED_READ_LIMIT]
        );
    }

    /** Pin a message */
    public pinMessage(ownerZaloId: string, threadId: string, pin: {
        msgId: string; msgType: string; content: string;
        previewText: string; previewImage: string;
        senderId: string; senderName: string; timestamp: number;
        /** Remote channels can provide the message time, which is the only
         * stable ordering field when their API does not expose pin time. */
        pinnedAt?: number;
    }): void {
        if (!this.initialized) return;
        this.run(
            `INSERT OR REPLACE INTO pinned_messages
             (owner_zalo_id, thread_id, msg_id, msg_type, content, preview_text, preview_image, sender_id, sender_name, timestamp, pinned_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
            [ownerZaloId, threadId, pin.msgId, pin.msgType, pin.content,
             pin.previewText, pin.previewImage, pin.senderId, pin.senderName,
             pin.timestamp, pin.pinnedAt || Date.now()]
        );
    }

    /** Replace Telegram's remote pin snapshot while preserving local note pins. */
    public replaceRemotePinnedMessages(ownerZaloId: string, threadId: string, pins: Array<{
        msgId: string; msgType: string; content: string;
        previewText: string; previewImage: string;
        senderId: string; senderName: string; timestamp: number; pinnedAt?: number;
    }>): void {
        if (!this.initialized) return;
        this.transaction(() => {
            this.run(
                `DELETE FROM pinned_messages
                 WHERE owner_zalo_id=? AND thread_id=? AND msg_type <> 'note'`,
                [ownerZaloId, threadId]
            );
            for (const pin of pins) this.pinMessage(ownerZaloId, threadId, pin);
        });
    }

    /** Unpin a message */
    public unpinMessage(ownerZaloId: string, threadId: string, msgId: string): void {
        if (!this.initialized) return;
        this.run(
            `DELETE FROM pinned_messages WHERE owner_zalo_id=? AND thread_id=? AND msg_id=?`,
            [ownerZaloId, threadId, msgId]
        );
    }

    /** Keep only the newest `keep` remote pins of one conversation (notes are never trimmed). Returns the rows removed. */
    public trimRemotePinnedMessages(ownerZaloId: string, threadId: string, keep: number): number {
        if (!this.initialized) return 0;
        this.run(
            `DELETE FROM pinned_messages
             WHERE owner_zalo_id=? AND thread_id=? AND msg_type <> 'note' AND id NOT IN (
                 SELECT id FROM pinned_messages
                 WHERE owner_zalo_id=? AND thread_id=? AND msg_type <> 'note'
                 ORDER BY pinned_at DESC, id DESC LIMIT ?)`,
            [ownerZaloId, threadId, ownerZaloId, threadId, Math.max(0, Math.floor(keep))]
        );
        return Number(this.queryOne<{ n: number }>('SELECT changes() AS n')?.n || 0);
    }

    /** One-time cleanup a while after the DB opens: see trimRemotePinsOnce. */
    private scheduleRemotePinTrim(): void {
        if (this.pinTrimTimer) clearTimeout(this.pinTrimTimer);
        this.pinTrimTimer = setTimeout(() => {
            this.pinTrimTimer = null;
            this.trimRemotePinsOnce().catch(err => Logger.warn(`[DatabaseService] trimRemotePinsOnce: ${err?.message}`));
        }, 30000);
        this.pinTrimTimer.unref?.();
    }

    /**
     * Every conversation keeps its newest TELEGRAM_PINNED_LIMIT remote pins (notes stay), once per DB. SQLite runs on the main
     * process, so the work is cut small with the event loop free in between: conversations are read 50 at a time in index
     * order with a row-value seek (one GROUP BY over 1.09M rows took 1.4 s; an OR condition rescanned the index per page) and trimmed one by one (a single DELETE of ~860k rows froze the app).
     */
    private async trimRemotePinsOnce(): Promise<void> {
        const target = currentDb();
        if (!target || !this.initialized || this.getSetting(DatabaseService.PIN_TRIM_SETTING) === '1') return;
        const started = Date.now();
        const nextTick = () => new Promise(resolve => setImmediate(resolve));
        let afterOwner = '';
        let afterThread = '';
        let removed = 0;
        let trimmed = 0;
        for (;;) {
            if (currentDb() !== target) return; // the workspace changed midway: the next DB open runs it again
            const page = this.query<{ owner_zalo_id: string; thread_id: string; n: number }>(
                `SELECT owner_zalo_id, thread_id, COUNT(*) AS n FROM pinned_messages
                 WHERE (owner_zalo_id, thread_id) > (?, ?)
                 GROUP BY owner_zalo_id, thread_id ORDER BY owner_zalo_id, thread_id LIMIT 50`,
                [afterOwner, afterThread]
            );
            if (page.length === 0) break;
            for (const row of page) {
                if (Number(row.n) <= TELEGRAM_PINNED_LIMIT) continue;
                if (currentDb() !== target) return;
                removed += this.trimRemotePinnedMessages(row.owner_zalo_id, row.thread_id, TELEGRAM_PINNED_LIMIT);
                trimmed++;
                await nextTick();
            }
            const last = page[page.length - 1];
            afterOwner = last.owner_zalo_id;
            afterThread = last.thread_id;
            await nextTick();
        }
        if (currentDb() !== target) return;
        this.setSetting(DatabaseService.PIN_TRIM_SETTING, '1');
        if (removed > 0) {
            Logger.log(`[DatabaseService] Remote pins trimmed: ${removed} rows in ${trimmed} conversation(s), ${Date.now() - started} ms`);
        }
    }

    /** Move a pinned message to the top (updates pinned_at to now) */
    public bringPinnedToTop(ownerZaloId: string, threadId: string, msgId: string): void {
        if (!this.initialized) return;
        this.run(
            `UPDATE pinned_messages SET pinned_at=? WHERE owner_zalo_id=? AND thread_id=? AND msg_id=?`,
            [Date.now(), ownerZaloId, threadId, msgId]
        );
    }

    /** Get messages by msg_type in a thread (newest first) */
    public getMessagesByType(ownerZaloId: string, threadId: string, msgType: string, limit: number = 100): any[] {
        return this.runReadPlan(this.getMessagesByTypePlan(ownerZaloId, threadId, msgType, limit));
    }

    /** getMessagesByType in the read worker. */
    public getMessagesByTypeAsync(...args: Parameters<DatabaseService['getMessagesByType']>): Promise<ReturnType<DatabaseService['getMessagesByType']>> {
        return this.runReadPlanAsync(this.getMessagesByTypePlan(...args), 'heavy');
    }

    /** A type the conversation hardly has is looked for in every message of it. */
    private *getMessagesByTypePlan(ownerZaloId: string, threadId: string, msgType: string, limit: number = 100): ReadPlan<any[]> {
        if (!this.initialized) return [];
        return yield readAll(
            `SELECT * FROM messages WHERE owner_zalo_id=? AND thread_id=? AND msg_type=? AND is_recalled=0
             ORDER BY timestamp DESC LIMIT ?`,
            [ownerZaloId, threadId, msgType, limit]
        );
    }

    // ─── Local Quick Messages ──────────────────────────────────────────────

    /** Get all local quick messages (fast) of a zaloId */
    public getLocalQuickMessages(ownerZaloId: string): any[] {
        if (!this.initialized) return [];
        const rows = this.query<any>(
            `SELECT * FROM local_quick_messages WHERE owner_zalo_id=? ORDER BY keyword ASC`,
            [ownerZaloId]
        );
        return rows.map(r => ({
            id: r.id,
            keyword: r.keyword,
            title: r.title,
            media: r.media_json ? JSON.parse(r.media_json) : null,
            isActive: (r.is_active ?? 1) === 1,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
        }));
    }

    /** Upsert one local quick message */
    public upsertLocalQuickMessage(ownerZaloId: string, item: { keyword: string; title: string; media?: any }): number {
        if (!this.initialized) return 0;
        const now = Date.now();
        const existing = this.queryOne<any>(
            `SELECT id FROM local_quick_messages WHERE owner_zalo_id=? AND keyword=?`,
            [ownerZaloId, item.keyword]
        );
        if (existing) {
            this.run(
                `UPDATE local_quick_messages SET title=?, media_json=?, updated_at=? WHERE owner_zalo_id=? AND keyword=?`,
                [item.title, item.media ? JSON.stringify(item.media) : null, now, ownerZaloId, item.keyword]
            );
            return existing.id;
        } else {
            this.run(
                `INSERT INTO local_quick_messages (owner_zalo_id, keyword, title, media_json, created_at, updated_at) VALUES (?,?,?,?,?,?)`,
                [ownerZaloId, item.keyword, item.title, item.media ? JSON.stringify(item.media) : null, now, now]
            );
            const row = this.queryOne<any>(
                `SELECT id FROM local_quick_messages WHERE owner_zalo_id=? AND keyword=?`,
                [ownerZaloId, item.keyword]
            );
            return row?.id || 0;
        }
    }

    /** Delete a local quick message by id */
    public deleteLocalQuickMessage(ownerZaloId: string, id: number): void {
        if (!this.initialized) return;
        this.run(`DELETE FROM local_quick_messages WHERE owner_zalo_id=? AND id=?`, [ownerZaloId, id]);
    }

    /** Delete everything and upsert all again (used when syncing from Zalo) */
    public bulkReplaceLocalQuickMessages(ownerZaloId: string, items: Array<{ keyword: string; title: string; media?: any }>): void {
        if (!this.initialized) return;
        const commit = this.beginWriteBatch();
        try {
            this.runNoSave(`DELETE FROM local_quick_messages WHERE owner_zalo_id=?`, [ownerZaloId]);
            const now = Date.now();
            const stmt = conn().prepare(
                `INSERT OR REPLACE INTO local_quick_messages (owner_zalo_id, keyword, title, media_json, created_at, updated_at) VALUES (?,?,?,?,?,?)`
            );
            for (const item of items) {
                stmt.run(ownerZaloId, item.keyword, item.title, item.media ? JSON.stringify(item.media) : null, now, now);
            }
        } finally { commit(); }
    }

    /** Clone all local quick messages from one account to another account */
    public cloneLocalQuickMessages(sourceZaloId: string, targetZaloId: string): number {
        if (!this.initialized) return 0;
        try {
            const rows = this.query<any>(
                `SELECT keyword, title, media_json FROM local_quick_messages WHERE owner_zalo_id=? ORDER BY keyword ASC`,
                [sourceZaloId]
            );
            if (rows.length === 0) return 0;
            const now = Date.now();
            const stmt = conn().prepare(
                `INSERT OR REPLACE INTO local_quick_messages (owner_zalo_id, keyword, title, media_json, created_at, updated_at)
                 VALUES (?,?,?,?,?,?)`
            );
            let count = 0;
            const commit = this.beginWriteBatch();
            try {
                for (const row of rows) {
                    try {
                        stmt.run(targetZaloId, row.keyword, row.title, row.media_json, now, now);
                        count++;
                    } catch {}
                }
            } finally { commit(); }
            return count;
        } catch (err: any) {
            Logger.error(`[DB] cloneLocalQuickMessages: ${err.message}`);
            return 0;
        }
    }

    /** Clone labels assigned to sourceZaloId to targetZaloId.
     *  Since labels are stored with comma-separated 'page_ids', this means appending targetZaloId to relevant labels.
     */
    public cloneLocalLabels(sourceZaloId: string, targetZaloId: string): number {
        if (!this.initialized) return 0;

        let count = 0;

        try {
            const labels = this.query<any>(
                `SELECT * FROM local_labels WHERE page_ids LIKE ?`,
                [`%${sourceZaloId}%`]
            );

            for (const label of labels) {
                const pids = (label.page_ids || '').split(',').filter(Boolean);

                // 👉 If the target already exists → skip it
                if (pids.includes(targetZaloId)) continue;

                // 👉 Check whether the target already has a label with the same name
                const existed = this.queryOne<any>(
                    `SELECT * FROM local_labels
                 WHERE name = ?
                 AND page_ids LIKE ?
                 LIMIT 1`,
                    [label.name, `%${targetZaloId}%`]
                );

                if (existed) continue;

                // 👉 add the target to the current label
                pids.push(targetZaloId);
                const newIds = pids.join(',');

                this.runNoSave(
                    `UPDATE local_labels SET page_ids=?, updated_at=? WHERE id=?`,
                    [newIds, Date.now(), label.id]
                );

                count++;
            }

            if (count > 0) this.save();

            return count;
        } catch (err: any) {
            Logger.error(`[DB] cloneLocalLabels: ${err.message}`);
            return 0;
        }
    }


    /** Get all quick messages of ALL accounts - used for the Settings global list */
    public getAllLocalQuickMessages(): any[] {
        if (!this.initialized) return [];
        try {
            const rows = this.query<any>(`SELECT * FROM local_quick_messages ORDER BY owner_zalo_id ASC, sort_order ASC, keyword ASC`);
            return rows.map((r: any) => {
                const mediaObj = r.media_json ? JSON.parse(r.media_json) : null;
                const localFiles: any[] | undefined = mediaObj?.localFiles?.length ? mediaObj.localFiles : undefined;
                return {
                    id: r.id,
                    owner_zalo_id: r.owner_zalo_id,
                    keyword: r.keyword,
                    message: { title: r.title },
                    media: localFiles ? null : mediaObj,
                    _local: true,
                    _localMedia: localFiles,
                    is_active: r.is_active ?? 1,
                    sort_order: r.sort_order ?? 0,
                    createdAt: r.created_at,
                    updatedAt: r.updated_at,
                };
            });
        } catch (err: any) {
            Logger.error(`[DB] getAllLocalQuickMessages: ${err.message}`);
            return [];
        }
    }

    /** Turn on / off the active state of a quick message */
    public setLocalQMActive(id: number, isActive: number): void {
        if (!this.initialized) return;
        this.run(`UPDATE local_quick_messages SET is_active=?, updated_at=? WHERE id=?`, [isActive, Date.now(), id]);
    }

    /** Update the sort_order of a quick message */
    public setLocalQMOrder(id: number, sortOrder: number): void {
        if (!this.initialized) return;
        this.run(`UPDATE local_quick_messages SET sort_order=?, updated_at=? WHERE id=?`, [sortOrder, Date.now(), id]);
    }

    // ─── Local Labels ──────────────────────────────────────────────────────────

    /** Get all local labels.
     *  If zaloId is given → only returns the labels that apply to that account (empty page_ids = global). */
    public getLocalLabels(zaloId?: string): any[] {
        if (!this.initialized) return [];
        try {
            if (!zaloId) {
                return this.query<any>(`SELECT * FROM local_labels ORDER BY sort_order ASC, name ASC`);
            }
            return this.query<any>(
                `SELECT * FROM local_labels WHERE page_ids = '' OR page_ids LIKE ? ORDER BY sort_order ASC, name ASC`,
                [`%${zaloId}%`]
            );
        } catch (err: any) {
            Logger.error(`[DB] getLocalLabels: ${err.message}`);
            return [];
        }
    }

    /** Create or update a local label. Returns the id */
    public upsertLocalLabel(label: {
        id?: number;
        name: string;
        color: string;
        textColor?: string;
        emoji: string;
        pageIds: string;
        isActive?: number;
        sortOrder?: number;
        shortcut?: string;
    }): number {
        if (!this.initialized) return -1;

        try {
            const now = Date.now();
            const tc = label.textColor || '#FFFFFF';
            const shortcut = label.shortcut || '';

            // 👉 Check for a duplicate name within each page_id
            const pageIds = (label.pageIds || '').split(',').filter(Boolean);

            for (const pid of pageIds) {
                const existed = this.queryOne<any>(
                    `SELECT * FROM local_labels
                 WHERE name = ?
                 AND page_ids LIKE ?
                 AND (${label.id ? 'id != ?' : '1=1'})
                 LIMIT 1`,
                    label.id ? [label.name, `%${pid}%`, label.id] : [label.name, `%${pid}%`]
                );

                if (existed) {
                    // a label with the same name already exists in the page → skip it
                    return existed.id;
                }
            }

            if (label.id) {
                this.run(
                    `UPDATE local_labels
                     SET name=?, color=?, text_color=?, emoji=?, page_ids=?,
                         is_active=COALESCE(?,is_active),
                         sort_order=COALESCE(?,sort_order),
                         shortcut=?,
                         updated_at=?
                     WHERE id=?`,
                    [
                        label.name,
                        label.color,
                        tc,
                        label.emoji || '',
                        label.pageIds,
                        label.isActive ?? null,
                        label.sortOrder ?? null,
                        shortcut,
                        now,
                        label.id
                    ]
                );
                return label.id;
            } else {
                this.run(
                    `INSERT INTO local_labels
                     (name, color, text_color, emoji, page_ids, is_active, sort_order, shortcut, created_at, updated_at)
                     VALUES (?,?,?,?,?,?,?,?,?,?)`,
                    [
                        label.name,
                        label.color,
                        tc,
                        label.emoji || '',
                        label.pageIds,
                        label.isActive ?? 1,
                        label.sortOrder ?? 0,
                        shortcut,
                        now,
                        now
                    ]
                );

                return this.queryOne<any>(`SELECT last_insert_rowid() as id`)?.id ?? -1;
            }
        } catch (err: any) {
            Logger.error(`[DB] upsertLocalLabel: ${err.message}`);
            return -1;
        }
    }

    /** Turn on / off the active state of a label */
    public setLocalLabelActive(id: number, isActive: number): void {
        if (!this.initialized) return;
        this.run(`UPDATE local_labels SET is_active=?, updated_at=? WHERE id=?`, [isActive, Date.now(), id]);
    }

    /** Update the sort_order of a label */
    public setLocalLabelOrder(id: number, sortOrder: number): void {
        if (!this.initialized) return;
        this.run(`UPDATE local_labels SET sort_order=?, updated_at=? WHERE id=?`, [sortOrder, Date.now(), id]);
    }

    /** Delete a local label: its conversations first, in short slices (thousands of them for a label of a whole shop), the label itself last. */
    public async deleteLocalLabel(id: number): Promise<void> {
        if (!this.initialized) return;
        try {
            const target = conn();
            if (await this.deleteInSlices(LABEL_THREADS, [id], { span: CHILD_ROWS_NOW, waiting: true, target })) {
                target.prepare(`DELETE FROM local_labels WHERE id=?`).run(id);
            }
        } catch (err: any) {
            Logger.error(`[DB] deleteLocalLabel: ${err.message}`);
        }
    }

    /** Get all thread assignments of an account */
    public getLocalLabelThreads(ownerZaloId: string): { label_id: number; thread_id: string }[] {
        return this.runReadPlan(this.getLocalLabelThreadsPlan(ownerZaloId));
    }

    /** getLocalLabelThreads in the read worker. */
    public getLocalLabelThreadsAsync(...args: Parameters<DatabaseService['getLocalLabelThreads']>): Promise<ReturnType<DatabaseService['getLocalLabelThreads']>> {
        return this.runReadPlanAsync(this.getLocalLabelThreadsPlan(...args), 'open');
    }

    private *getLocalLabelThreadsPlan(ownerZaloId: string): ReadPlan<ReturnType<DatabaseService['getLocalLabelThreads']>> {
        if (!this.initialized) return [];
        return yield readAll(`SELECT label_id, thread_id FROM local_label_threads WHERE owner_zalo_id=?`, [ownerZaloId]);
    }

    /** Assign a label to a thread */
    public assignLocalLabelToThread(ownerZaloId: string, labelId: number, threadId: string): void {
        if (!this.initialized) return;
        try {
            this.run(
                `INSERT OR IGNORE INTO local_label_threads (owner_zalo_id, label_id, thread_id, created_at) VALUES (?,?,?,?)`,
                [ownerZaloId, labelId, threadId, Date.now()]
            );
        } catch (err: any) {
            Logger.error(`[DB] assignLocalLabelToThread: ${err.message}`);
        }
    }

    /** Assign several labels to several threads (all the chosen customers: thousands), in short slices. */
    public async bulkAssignLocalLabelToThread(ownerZaloId: string, labelIds: number[], threadIds: string[]): Promise<number> {
        const count = labelIds.length * threadIds.length;
        if (!this.initialized || !currentDb() || count === 0) return 0;
        const now = Date.now();
        await this.writeInSlices(count, (from, to) => {
            const stmt = conn().prepare(
                `INSERT OR IGNORE INTO local_label_threads (owner_zalo_id, label_id, thread_id, created_at) VALUES (?,?,?,?)`
            );
            for (let i = from; i < to; i++) stmt.run(ownerZaloId, labelIds[Math.floor(i / threadIds.length)], threadIds[i % threadIds.length], now);
        });
        return count;
    }

    /** Remove a label from a thread */
    public removeLocalLabelFromThread(ownerZaloId: string, labelId: number, threadId: string): void {
        if (!this.initialized) return;
        try {
            this.run(
                `DELETE FROM local_label_threads WHERE owner_zalo_id=? AND label_id=? AND thread_id=?`,
                [ownerZaloId, labelId, threadId]
            );
        } catch (err: any) {
            Logger.error(`[DB] removeLocalLabelFromThread: ${err.message}`);
        }
    }

    /** Get all local labels currently assigned to a thread */
    public getThreadLocalLabels(ownerZaloId: string, threadId: string): any[] {
        return this.runReadPlan(this.getThreadLocalLabelsPlan(ownerZaloId, threadId));
    }

    /** getThreadLocalLabels in the read worker. */
    public getThreadLocalLabelsAsync(...args: Parameters<DatabaseService['getThreadLocalLabels']>): Promise<ReturnType<DatabaseService['getThreadLocalLabels']>> {
        return this.runReadPlanAsync(this.getThreadLocalLabelsPlan(...args), 'open');
    }

    private *getThreadLocalLabelsPlan(ownerZaloId: string, threadId: string): ReadPlan<any[]> {
        if (!this.initialized) return [];
        // CROSS JOIN: the few labels of this conversation first (SQLite would go through every label by name). INDEXED BY: SQLite prefers the index that
        // has all three columns, although it can only use the account there and reads every labelled conversation of the account
        return yield readAll(
            `SELECT ll.* FROM local_label_threads llt INDEXED BY idx_llt_thread
             CROSS JOIN local_labels ll ON ll.id = llt.label_id
             WHERE llt.owner_zalo_id=? AND llt.thread_id=?
             ORDER BY ll.name ASC`,
            [ownerZaloId, threadId]
        );
    }

    // ─── CRM Methods ─────────────────────────────────────────────────────────

    /** Notes */
    public getCRMNotes(ownerZaloId: string, contactId: string): CRMNote[] {
        return this.runReadPlan(this.getCRMNotesPlan(ownerZaloId, contactId));
    }

    /** getCRMNotes in the read worker. */
    public getCRMNotesAsync(...args: Parameters<DatabaseService['getCRMNotes']>): Promise<ReturnType<DatabaseService['getCRMNotes']>> {
        return this.runReadPlanAsync(this.getCRMNotesPlan(...args), 'open');
    }

    private *getCRMNotesPlan(ownerZaloId: string, contactId: string): ReadPlan<CRMNote[]> {
        if (!this.initialized) return [];
        return yield readAll(`SELECT * FROM crm_notes WHERE owner_zalo_id=? AND contact_id=? ORDER BY updated_at DESC`, [ownerZaloId, contactId]);
    }

    public getCRMNote(noteId: number, ownerZaloId: string): CRMNote | null {
        if (!this.initialized) return null;
        try {
            return this.queryOne<any>(`SELECT * FROM crm_notes WHERE id=? AND owner_zalo_id=?`, [noteId, ownerZaloId]) ?? null;
        } catch (err: any) { Logger.error(`[DB] getCRMNote: ${err.message}`); return null; }
    }

    /**
     * Insert or update a note. `attachments` (JSON, already checked by crm/noteImages) is only written when the caller sends it:
     * an edit that only knows the text (CRM list, public API) keeps the images and quoted messages.
     */
    public saveCRMNote(note: CRMNote): number {
        if (!this.initialized) return 0;
        try {
            const now = Date.now();
            const contactType = note.contact_type ?? 'user';
            const topicId = note.topic_id ?? null;
            const attachments = note.attachments === undefined ? undefined : (note.attachments ?? null);
            if (note.id) {
                if (attachments === undefined) {
                    this.run(
                        `UPDATE crm_notes SET content=?, topic_id=?, updated_at=? WHERE id=? AND owner_zalo_id=?`,
                        [note.content, topicId, now, note.id, note.owner_zalo_id],
                    );
                } else {
                    this.run(
                        `UPDATE crm_notes SET content=?, topic_id=?, attachments=?, updated_at=? WHERE id=? AND owner_zalo_id=?`,
                        [note.content, topicId, attachments, now, note.id, note.owner_zalo_id],
                    );
                }
                return note.id;
            } else {
                return this.runInsert(
                    `INSERT INTO crm_notes (owner_zalo_id, contact_id, contact_type, content, topic_id, attachments, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`,
                    [note.owner_zalo_id, note.contact_id, contactType, note.content, topicId, attachments ?? null, now, now],
                );
            }
        } catch (err: any) { Logger.error(`[DB] saveCRMNote: ${err.message}`); return 0; }
    }

    /** Update topicId for a group note after the API returns it */
    public setNoteTopicId(noteId: number, ownerZaloId: string, topicId: string): void {
        if (!this.initialized) return;
        try {
            this.run(`UPDATE crm_notes SET topic_id=? WHERE id=? AND owner_zalo_id=?`, [topicId, noteId, ownerZaloId]);
        } catch (err: any) { Logger.error(`[DB] setNoteTopicId: ${err.message}`); }
    }

    public deleteCRMNote(noteId: number, ownerZaloId: string): void {
        if (!this.initialized) return;
        try { this.run(`DELETE FROM crm_notes WHERE id=? AND owner_zalo_id=?`, [noteId, ownerZaloId]); }
        catch (err: any) { Logger.error(`[DB] deleteCRMNote: ${err.message}`); }
    }

    /** Campaigns */
    public getCRMCampaigns(ownerZaloId: string): CRMCampaign[] {
        return this.runReadPlan(this.getCRMCampaignsPlan(ownerZaloId));
    }

    /** getCRMCampaigns in the read worker. */
    public getCRMCampaignsAsync(...args: Parameters<DatabaseService['getCRMCampaigns']>): Promise<ReturnType<DatabaseService['getCRMCampaigns']>> {
        return this.runReadPlanAsync(this.getCRMCampaignsPlan(...args), 'heavy');
    }

    private *getCRMCampaignsPlan(ownerZaloId: string): ReadPlan<CRMCampaign[]> {
        if (!this.initialized) return [];
        // sent_at is in milliseconds → compare with the start of today (ms)
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const rows: any[] = yield readAll('SELECT * FROM crm_campaigns WHERE owner_zalo_id=? ORDER BY created_at DESC', [ownerZaloId]);
        const counts = yield* this.campaignContactCountsPlan(ownerZaloId);
        const today = new Map<number, number>();
        if (rows.length > 0) {
            const sentToday: any[] = yield readAll(
                `SELECT campaign_id, COUNT(*) AS n FROM crm_campaign_contacts
                 WHERE campaign_id IN (SELECT id FROM crm_campaigns WHERE owner_zalo_id=?) AND status='sent' AND sent_at >= ? GROUP BY campaign_id`,
                [ownerZaloId, todayStart.getTime()],
            );
            for (const row of sentToday) today.set(Number(row.campaign_id), Number(row.n) || 0);
        }
        return rows.map((row) => {
            const n = counts.get(Number(row.id));
            return {
                ...row,
                total_contacts: n?.total ?? 0, sent_count: n?.sent ?? 0, pending_count: n?.pending ?? 0, failed_count: n?.failed ?? 0,
                sent_today_count: today.get(Number(row.id)) ?? 0,
            };
        });
    }

    /**
     * Recipients per state of the campaigns of one account (or of the given campaigns), in one pass over the index (campaign_id, status):
     * counting each state with its own statement read the same rows five times.
     */
    private *campaignContactCountsPlan(ownerZaloId: string, campaignIds?: readonly number[]): ReadPlan<Map<number, { total: number; sent: number; failed: number; pending: number }>> {
        const counts = new Map<number, { total: number; sent: number; failed: number; pending: number }>();
        if (campaignIds && campaignIds.length === 0) return counts;
        const rows: any[] = yield readAll(
            `SELECT campaign_id, status, COUNT(*) AS n FROM crm_campaign_contacts
             WHERE campaign_id IN (${campaignIds ? campaignIds.map(() => '?').join(',') : 'SELECT id FROM crm_campaigns WHERE owner_zalo_id=?'})
             GROUP BY campaign_id, status`,
            campaignIds ? [...campaignIds] : [ownerZaloId],
        );
        for (const row of rows) {
            const id = Number(row.campaign_id);
            const entry = counts.get(id) || { total: 0, sent: 0, failed: 0, pending: 0 };
            const n = Number(row.n) || 0;
            entry.total += n;
            if (row.status === 'sent' || row.status === 'failed' || row.status === 'pending') entry[row.status as 'sent' | 'failed' | 'pending'] += n;
            counts.set(id, entry);
        }
        return counts;
    }

    /** null also for a campaign without an account: it is being deleted, or a copy that is not complete yet. */
    public getCRMCampaign(campaignId: number): CRMCampaign | null {
        if (!this.initialized) return null;
        try {
            const rows = this.query<any>(`SELECT * FROM crm_campaigns WHERE id=? AND owner_zalo_id<>''`, [campaignId]);
            return rows[0] || null;
        } catch (err: any) { Logger.error(`[DB] getCRMCampaign: ${err.message}`); return null; }
    }

    public saveCRMCampaign(campaign: CRMCampaign): number {
        if (!this.initialized) return 0;
        try {
            const now = Date.now();
            const type = campaign.campaign_type || 'message';
            const channel = campaign.channel || this.getAccountChannel(campaign.owner_zalo_id) || 'zalo';
            const frMsg = campaign.friend_request_message || '';
            const status = campaign.status || 'draft';
            const mixedCfg = campaign.mixed_config || '{}';
            const dailyLimit = campaign.daily_send_limit ?? 0;
            const dailyStartTime = campaign.daily_start_time || '08:00';
            // Delay range fields (with backward compat)
            const delayMin = campaign.delay_min_seconds ?? Math.max(30, (campaign.delay_seconds || 60) - 10);
            const delayMax = campaign.delay_max_seconds ?? Math.max(delayMin, (campaign.delay_seconds || 60) + 10);
            const perContactMin = campaign.per_contact_delay_min_seconds ?? 0;
            const perContactMax = campaign.per_contact_delay_max_seconds ?? perContactMin;
            // Still write delay_seconds as the midpoint for backward compat
            const compatDelaySeconds = campaign.delay_seconds || Math.round((delayMin + delayMax) / 2);
            // Auto-stop on consecutive errors: a saved copy without this field (an employee / old API version, changed send options) → keep as is
            const stopAfterFailures = campaign.stop_after_failures == null ? null : normalizeStopAfterFailures(campaign.stop_after_failures);
            const strangersOnly = campaign.stop_strangers_only == null ? null : campaignFlag(campaign.stop_strangers_only);
            const resumeNextDay = campaign.stop_resume_next_day == null ? null : campaignFlag(campaign.stop_resume_next_day);
            // Success labels: undefined = keep the stored value (a screen / API client that does not know the field)
            const successLocal = campaign.success_local_labels == null ? null : (campaign.success_local_labels || '[]');
            const successZalo = campaign.success_zalo_labels == null ? null : (campaign.success_zalo_labels || '[]');
            if (campaign.id) {
                this.run(
                    `UPDATE crm_campaigns SET channel=?, name=?, template_message=?, friend_request_message=?, campaign_type=?, mixed_config=?, status=?, delay_seconds=?, delay_min_seconds=?, delay_max_seconds=?, per_contact_delay_min_seconds=?, per_contact_delay_max_seconds=?, daily_send_limit=?, daily_start_time=?, stop_after_failures=COALESCE(?, stop_after_failures), stop_strangers_only=COALESCE(?, stop_strangers_only), stop_resume_next_day=COALESCE(?, stop_resume_next_day), success_local_labels=COALESCE(?, success_local_labels), success_zalo_labels=COALESCE(?, success_zalo_labels), updated_at=? WHERE id=? AND owner_zalo_id=?`,
                    [channel, campaign.name, campaign.template_message || '', frMsg, type, mixedCfg, status, compatDelaySeconds, delayMin, delayMax, perContactMin, perContactMax, dailyLimit, dailyStartTime, stopAfterFailures, strangersOnly, resumeNextDay, successLocal, successZalo, now, campaign.id, campaign.owner_zalo_id]
                );
                return campaign.id;
            } else {
                return this.runInsert(
                    `INSERT INTO crm_campaigns (owner_zalo_id, channel, name, template_message, friend_request_message, campaign_type, mixed_config, status, delay_seconds, delay_min_seconds, delay_max_seconds, per_contact_delay_min_seconds, per_contact_delay_max_seconds, daily_send_limit, daily_start_time, stop_after_failures, stop_strangers_only, stop_resume_next_day, success_local_labels, success_zalo_labels, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                    [campaign.owner_zalo_id, channel, campaign.name, campaign.template_message, frMsg, type, mixedCfg, campaign.status || 'draft', compatDelaySeconds, delayMin, delayMax, perContactMin, perContactMax, dailyLimit, dailyStartTime, stopAfterFailures ?? 0, strangersOnly ?? 0, resumeNextDay ?? 0, successLocal ?? '[]', successZalo ?? '[]', now, now]
                );
            }
        } catch (err: any) { Logger.error(`[DB] saveCRMCampaign: ${err.message}`); return 0; }
    }

    /** Start / Pause / Continue / Complete: removes the auto-stop state (including the resume-tomorrow schedule), resets the consecutive error count to 0. */
    public updateCRMCampaignStatus(campaignId: number, status: CRMCampaignStatus): void {
        if (!this.initialized) return;
        try {
            this.run(
                `UPDATE crm_campaigns SET status=?, consecutive_failures=0, auto_stop_reason='', auto_stopped_at=0, auto_resume_at=0, updated_at=?
                 WHERE id=? AND owner_zalo_id<>''`,
                [status, Date.now(), campaignId],
            );
        }
        catch (err: any) { Logger.error(`[DB] updateCRMCampaignStatus: ${err.message}`); }
    }

    /**
     * Consecutive send-error streak of the campaign's contacts (shared/crm/campaignAutoStop): error +1, a successful send resets it to 0. Returns the number of
     * consecutive errors after this round.
     */
    public recordCampaignOutcome(campaignId: number, failed: boolean): number {
        if (!this.initialized) return 0;
        try {
            if (!failed) {
                this.run(`UPDATE crm_campaigns SET consecutive_failures=0 WHERE id=? AND consecutive_failures<>0`, [campaignId]);
                return 0;
            }
            const rows = this.query<{ consecutive_failures: number }>(
                `UPDATE crm_campaigns SET consecutive_failures=consecutive_failures+1 WHERE id=? RETURNING consecutive_failures`,
                [campaignId],
            );
            return Number(rows[0]?.consecutive_failures) || 0;
        } catch (err: any) { Logger.error(`[DB] recordCampaignOutcome: ${err.message}`); return 0; }
    }

    /**
     * Auto-stops the running campaign (enough consecutive errors): Pause + reason + stop time, shown on the campaign screen until
     * "Tiếp tục" (Continue) is clicked. `resumeAt` > 0 = "Mai gửi tiếp" (Resume tomorrow) (the queue runs it again at that time). false = the campaign is no longer running (just
     * paused by hand / deleted) → nothing changes.
     */
    public autoStopCRMCampaign(campaignId: number, reason: string, resumeAt = 0): boolean {
        if (!this.initialized) return false;
        try {
            const now = Date.now();
            return this.runChanges(
                `UPDATE crm_campaigns SET status='paused', auto_stop_reason=?, auto_stopped_at=?, auto_resume_at=?, updated_at=? WHERE id=? AND status='active'`,
                [reason, now, Math.max(0, Math.round(resumeAt) || 0), now, campaignId],
            ) > 0;
        } catch (err: any) { Logger.error(`[DB] autoStopCRMCampaign: ${err.message}`); return false; }
    }

    /** The earliest time an auto-stopped "Mai gửi tiếp" (Resume tomorrow) campaign needs to run again (0 = none). */
    public nextCampaignAutoResumeAt(): number {
        if (!this.initialized) return 0;
        try {
            const row = this.queryOne<{ at: number | null }>(
                `SELECT MIN(auto_resume_at) AS at FROM crm_campaigns WHERE status='paused' AND auto_resume_at>0 AND stop_resume_next_day=1`,
            );
            return Number(row?.at) || 0;
        } catch (err: any) { Logger.error(`[DB] nextCampaignAutoResumeAt: ${err.message}`); return 0; }
    }

    /** An auto-stopped "Mai gửi tiếp" (Resume tomorrow) campaign whose re-run time has come (if the option is unticked while it is stopped, it does not run again). */
    public getDueAutoResumeCampaigns(now: number): Array<{ id: number; owner_zalo_id: string; name: string }> {
        if (!this.initialized) return [];
        try {
            return this.query<{ id: number; owner_zalo_id: string; name: string }>(
                `SELECT id, owner_zalo_id, name FROM crm_campaigns
                 WHERE status='paused' AND auto_resume_at>0 AND auto_resume_at<=? AND stop_resume_next_day=1
                 ORDER BY auto_resume_at, id`,
                [now],
            );
        } catch (err: any) { Logger.error(`[DB] getDueAutoResumeCampaigns: ${err.message}`); return []; }
    }

    /**
     * Re-runs the auto-stopped "Mai gửi tiếp" (Resume tomorrow) campaign: status Running, clears the reason + the schedule, resets the error count to 0. false = the user
     * just changed its state (already "Tiếp tục" (Continue) / deleted) → nothing changes.
     */
    public resumeAutoStoppedCampaign(campaignId: number): boolean {
        if (!this.initialized) return false;
        try {
            return this.runChanges(
                `UPDATE crm_campaigns SET status='active', consecutive_failures=0, auto_stop_reason='', auto_stopped_at=0, auto_resume_at=0, updated_at=?
                 WHERE id=? AND status='paused' AND auto_resume_at>0`,
                [Date.now(), campaignId],
            ) > 0;
        } catch (err: any) { Logger.error(`[DB] resumeAutoStoppedCampaign: ${err.message}`); return false; }
    }

    /**
     * Deletes a campaign: gone from every list at once (it belongs to no account any more), its recipients follow in short slices and the campaign itself
     * goes last (ON DELETE CASCADE would take all of them in one go). What is left when the app closes goes at the next start (resumePendingDeletes).
     */
    public deleteCRMCampaign(campaignId: number, ownerZaloId: string): void {
        if (!this.initialized) return;
        try {
            const gone = this.runChanges(
                `UPDATE crm_campaigns SET owner_zalo_id='', status='done', auto_resume_at=0 WHERE id=? AND owner_zalo_id=?`, [campaignId, ownerZaloId]);
            if (gone) void this.removeOwnerlessCampaign(conn(), campaignId);
        } catch (err: any) { Logger.error(`[DB] deleteCRMCampaign: ${err.message}`); }
    }

    /** Removes a campaign without an account: a deleted one, or a copy that failed. */
    private async removeOwnerlessCampaign(target: BetterSqlite3.Database, campaignId: number): Promise<void> {
        try {
            if (await this.deleteInSlices(CAMPAIGN_RECIPIENTS, [campaignId], { span: CHILD_ROWS_NOW, target })) {
                target.prepare(`DELETE FROM crm_campaigns WHERE id=? AND owner_zalo_id=''`).run(campaignId);
            }
        } catch (err: any) { Logger.warn(`[DB] Campaign ${campaignId} not removed yet: ${err?.message || err}`); }
    }

    /** `contactIds`: only copy these contacts (filtered by effectiveness, for resending); empty = all. */
    public async cloneCRMCampaign(campaignId: number, ownerZaloId: string, includeContacts: boolean, newName?: string, contactIds?: readonly string[]): Promise<number> {
        return (await this.cloneCRMCampaignIntoAccounts(campaignId, [ownerZaloId], { includeContacts, newName, contactIds }))[0]?.id ?? 0;
    }

    /**
     * Copies a campaign as a draft into each account of `ownerZaloIds`, in order. The campaign's own account keeps every recipient
     * (or only `contactIds`). Another account of the same channel gets the content and send settings, only the recipients it can
     * reach by itself (a phone number, when `canLookUpPhone`) and no invite groups: IDs belong to the account that collected them
     * (shared/crm/campaignCopy). The source recipients are read once for every account. Returns one entry per account, null = that copy failed.
     */
    public async cloneCRMCampaignIntoAccounts(campaignId: number, ownerZaloIds: readonly string[], opts: {
        includeContacts: boolean;
        newName?: string;
        contactIds?: readonly string[];
        /** The channel looks phone numbers up when sending (Zalo): phone recipients can go to another account. */
        canLookUpPhone?: boolean;
    }): Promise<Array<{ id: number; contacts: number; inviteGroupsCleared: boolean } | null>> {
        const source = this.initialized ? this.getCRMCampaign(campaignId) : null;
        if (!source) {
            Logger.warn(`[DB] cloneCRMCampaign: campaign ${campaignId} not found`);
            return ownerZaloIds.map(() => null);
        }
        const dbPath = this.getDbPath();
        const wanted = opts.contactIds && opts.contactIds.length > 0 ? new Set(opts.contactIds.map(String)) : null;
        const rows = (opts.includeContacts ? await this.getCampaignContactsAsync(campaignId) : []).filter((c) => !wanted || wanted.has(String(c.contact_id)));
        const ownRecipients: CopiedRecipient[] = rows.map((c) => ({
            contactId: c.contact_id ?? '', displayName: c.display_name ?? '', avatar: c.avatar ?? '', phone: c.phone ?? '', message: c.custom_message ?? '',
        }));
        const otherRecipients = rows.flatMap((c) => recipientForOtherAccount(c, !!opts.canLookUpPhone) ?? []);
        const hadInviteGroups = campaignInviteGroupIds(source).length > 0;
        const name = opts.newName?.trim() || tr('{{v1}} (bản sao)', { v1: source.name || '' });

        const copies: Array<{ id: number; contacts: number; inviteGroupsCleared: boolean } | null> = [];
        for (const ownerZaloId of ownerZaloIds) {
            const otherAccount = source.owner_zalo_id !== ownerZaloId;
            const copy = ownerZaloId ? await this.copyCampaign({
                ...source, id: 0, name, status: 'draft', owner_zalo_id: ownerZaloId,
                mixed_config: otherAccount ? withoutInviteGroups(source.mixed_config) : source.mixed_config,
            }, otherAccount ? otherRecipients : ownRecipients, dbPath) : null;
            copies.push(copy && { ...copy, inviteGroupsCleared: otherAccount && hadInviteGroups });
        }
        return copies;
    }

    /**
     * One copy of cloneCRMCampaignIntoAccounts, in the DB file `dbPath` the campaign was read from. It belongs to no account until its last recipient is in, so
     * nobody sees half of it; one that was cut off goes at the next start. null = failed, nothing stays behind.
     */
    private async copyCampaign(
        campaign: CRMCampaign, recipients: readonly CopiedRecipient[], dbPath: string,
    ): Promise<{ id: number; contacts: number } | null> {
        const owner = campaign.owner_zalo_id;
        const target = conn();
        let id = 0;
        try {
            this.mustStillBeOn(dbPath);
            const channel = (campaign.channel || this.getAccountChannel(owner) || 'zalo') as CRMCampaign['channel'];
            id = this.saveCRMCampaign({ ...campaign, channel, owner_zalo_id: '' });
            if (!id) throw new Error('saveCRMCampaign returned 0');
            let contacts = 0;
            // Every copied recipient starts again as pending; the phone and the own message travel too (send log, re-copy to another account)
            await this.writeInSlices(recipients.length, (from, to) => {
                const stmt = conn().prepare(CAMPAIGN_RECIPIENT_INSERT_SQL);
                for (const r of recipients.slice(from, to)) {
                    contacts += Number(stmt.run(id, owner, r.contactId, r.displayName, r.avatar, r.phone, r.message || '').changes) || 0;
                }
            });
            if (!this.runChanges(`UPDATE crm_campaigns SET owner_zalo_id=? WHERE id=? AND owner_zalo_id=''`, [owner, id])) throw new Error('the copy is gone');
            Logger.log(`[DB] cloneCRMCampaign: campaign ${id} for ${owner}, ${contacts} contacts`);
            return { id, contacts };
        } catch (err: any) {
            Logger.error(`[DB] cloneCRMCampaign → ${owner}: ${err.message}`);
            if (id) void this.removeOwnerlessCampaign(target, id);
            return null;
        }
    }

    /**
     * Adds recipients to a campaign. `message` is the recipient's own text (shared/crm/campaignRecipientMessage).
     * A "phone:<number>" recipient that is already a chat of this account (the same number in contacts or friends, in the channel's
     * form) is added as that chat, so the number is not looked up again when sending. A recipient already in the campaign (same id,
     * or same number) is not added twice; when it is still waiting and comes with a message, its message is replaced (an agent fixing
     * one line). Returns how many were added, how many waiting recipients got a new message, and how many numbers matched a chat.
     * A long list is written in short slices; when one fails, the ones before it are taken back and the error goes to the caller.
     */
    public addCampaignContacts(
        campaignId: number,
        ownerZaloId: string,
        contacts: CampaignRecipientInput[],
    ): Promise<{ added: number; updated: number; matched: number }> {
        return this.inTurn(`campaign:${campaignId}`, () => this.addCampaignContactsNow(campaignId, ownerZaloId, contacts));
    }

    private async addCampaignContactsNow(
        campaignId: number, ownerZaloId: string, contacts: CampaignRecipientInput[],
    ): Promise<{ added: number; updated: number; matched: number }> {
        const result = { added: 0, updated: 0, matched: 0 };
        if (!this.initialized || !contacts.length) return result;
        const dbPath = this.getDbPath();
        const addedIds: number[] = [];
        let target: BetterSqlite3.Database | null = null;
        try {
            const channel = this.getAccountChannel(ownerZaloId) || this.getCRMCampaign(campaignId)?.channel || 'zalo';
            const hasPhones = contacts.some((c) => String(c?.contactId ?? '').startsWith('phone:'));
            const { chats, inCampaign } = hasPhones
                ? await this.runReadPlanAsync(this.campaignNumbersPlan(campaignId, ownerZaloId, channel), 'heavy')
                : { chats: null, inCampaign: new Map<string, string>() };
            this.mustStillBeOn(dbPath);
            target = conn();
            await this.writeInSlices(contacts.length, (from, to) => {
                const insert = conn().prepare(CAMPAIGN_RECIPIENT_INSERT_SQL);
                const setMessage = conn().prepare(
                    `UPDATE crm_campaign_contacts SET custom_message=? WHERE campaign_id=? AND contact_id=? AND status='pending'`
                );
                for (const c of contacts.slice(from, to)) {
                    let contactId = String(c?.contactId ?? '').trim();
                    if (!contactId) continue;
                    let displayName = c.displayName || '';
                    let avatar = c.avatar || '';
                    let phone = c.phone || '';
                    const message = typeof c.message === 'string' && c.message.trim() ? c.message : '';
                    let number = '';
                    let matchedChat = false;
                    if (contactId.startsWith('phone:')) {
                        number = normalizeCampaignPhone(contactId.slice(6) || phone, channel);
                        if (number) {
                            phone = number;
                            const already = inCampaign.get(number);
                            const chat = already ? undefined : chats?.get(number);
                            if (already) contactId = already;
                            else if (chat) {
                                contactId = chat.contactId;
                                if (!displayName || displayName === number) displayName = chat.name || number;
                                avatar = avatar || chat.avatar;
                                matchedChat = true;
                            } else contactId = `phone:${number}`;
                        }
                    }
                    const row = insert.run(campaignId, ownerZaloId, contactId, displayName, avatar, phone, message);
                    if (Number(row.changes) > 0) {
                        addedIds.push(Number(row.lastInsertRowid));
                        result.added++;
                        if (matchedChat) result.matched++;
                        // A chat added with its number counts as that number too: a "phone:" row for it later in the list is the same person
                        const key = number || (hasPhones ? normalizeCampaignPhone(phone, channel) : '');
                        if (key && !inCampaign.has(key)) inCampaign.set(key, contactId);
                    } else if (message) {
                        result.updated += Number(setMessage.run(message, campaignId, contactId).changes) || 0;
                    }
                }
            });
        } catch (err: any) {
            // Tell the caller instead of reporting counts that did not happen
            Logger.error(`[DB] addCampaignContacts: ${err.message}`);
            try {
                // Row ids of that DB, whichever one is shown by now
                for (let i = 0; target && i < addedIds.length; i += 500) {
                    target.prepare(`DELETE FROM crm_campaign_contacts WHERE status='pending' AND id IN (${addedIds.slice(i, i + 500).join(',')})`).run();
                }
            } catch { /* the disk is full, the file is closed: they stay */ }
            throw err;
        }
        return result;
    }

    /**
     * What a "phone:" recipient is compared with, numbers in the channel's form. `chats`: the 1-1 chats of the account, contacts first, then friends.
     * `inCampaign`: the numbers already in the campaign → their row (a "phone:" row, or one resolved to a chat that kept its number).
     */
    private *campaignNumbersPlan(campaignId: number, ownerZaloId: string, channel: string): ReadPlan<{
        chats: Map<string, { contactId: string; name: string; avatar: string }>;
        inCampaign: Map<string, string>;
    }> {
        const chats = new Map<string, { contactId: string; name: string; avatar: string }>();
        const add = (rows: Array<{ id?: string; name?: string; avatar?: string; phone?: string }>) => {
            for (const row of rows) {
                const key = normalizeCampaignPhone(row.phone, channel);
                if (!key || !row.id || chats.has(key)) continue;
                chats.set(key, { contactId: String(row.id), name: String(row.name || ''), avatar: String(row.avatar || '') });
            }
        };
        add(yield readAll(
            `SELECT contact_id AS id, COALESCE(NULLIF(alias, ''), display_name) AS name, avatar_url AS avatar, phone
             FROM contacts WHERE owner_zalo_id=? AND COALESCE(contact_type, 'user') <> 'group' AND ${notCommentChatSql()} AND phone IS NOT NULL AND phone <> ''`,
            [ownerZaloId],
        ));
        add(yield readAll(
            `SELECT user_id AS id, display_name AS name, avatar, phone FROM friends WHERE owner_zalo_id=? AND phone IS NOT NULL AND phone <> ''`,
            [ownerZaloId],
        ));
        const inCampaign = new Map<string, string>();
        const recipients: Array<{ contact_id: string; phone: string }> = yield readAll(
            `SELECT contact_id, phone FROM crm_campaign_contacts WHERE campaign_id=?`, [campaignId]);
        for (const row of recipients) {
            const id = String(row.contact_id || '');
            const key = normalizeCampaignPhone(String(row.phone || '') || (id.startsWith('phone:') ? id.slice(6) : ''), channel);
            if (key && !inCampaign.has(key)) inCampaign.set(key, id);
        }
        return { chats, inCampaign };
    }

    public getCampaignContacts(campaignId: number): CRMCampaignContact[] {
        return this.runReadPlan(this.getCampaignContactsPlan(campaignId));
    }

    /** getCampaignContacts in the read worker. */
    public getCampaignContactsAsync(...args: Parameters<DatabaseService['getCampaignContacts']>): Promise<ReturnType<DatabaseService['getCampaignContacts']>> {
        return this.runReadPlanAsync(this.getCampaignContactsPlan(...args), 'heavy');
    }

    private *getCampaignContactsPlan(campaignId: number): ReadPlan<CRMCampaignContact[]> {
        if (!this.initialized) return [];
        return yield readAll(`SELECT * FROM crm_campaign_contacts WHERE campaign_id=? ORDER BY id`, [campaignId]);
    }

    /** The campaign still has somebody to send to. Throws when it cannot be read: "nobody left" would end the campaign. */
    public hasUnsentCampaignContacts(campaignId: number): boolean {
        return this.queryStrict(`SELECT 1 FROM crm_campaign_contacts WHERE campaign_id=? AND status IN ('pending','sending') LIMIT 1`, [campaignId]).length > 0;
    }

    public deleteCampaignContacts(campaignId: number, contactIds: string[]): Promise<void> {
        return this.inTurn(`campaign:${campaignId}`, async () => {
            if (!this.initialized) return;
            await this.writeInSlices(contactIds.length, (from, to) => {
                conn().prepare(`DELETE FROM crm_campaign_contacts WHERE campaign_id=? AND contact_id IN (SELECT value FROM json_each(?))`)
                    .run(campaignId, JSON.stringify(contactIds.slice(from, to).map(String)));
            });
        });
    }

    /** Campaigns whose recipients are being removed right now, per DB: the send queue passes over them. */
    private readonly campaignsEmptied = new WeakMap<BetterSqlite3.Database, Set<number>>();

    public deleteAllCampaignContacts(campaignId: number): Promise<void> {
        return this.inTurn(`campaign:${campaignId}`, async () => {
            if (!this.initialized) return;
            const target = conn();
            const emptied = this.campaignsEmptied.get(target) ?? new Set<number>();
            this.campaignsEmptied.set(target, emptied.add(campaignId));
            try {
                await this.deleteInSlices(CAMPAIGN_RECIPIENTS, [campaignId], { span: CHILD_ROWS_NOW, waiting: true, target });
            } finally {
                emptied.delete(campaignId);
            }
        });
    }

    public updateCampaignContactStatus(id: number, status: CRMContactStatus, error?: string): void {
        if (!this.initialized) return;
        try {
            const sentAt = status === 'sent' ? Date.now() : 0;
            const incRetry = status === 'failed' ? 1 : 0;
            this.run(
                `UPDATE crm_campaign_contacts SET status=?, sent_at=CASE WHEN ?='sent' THEN ? ELSE sent_at END, error=?, retry_count=retry_count+? WHERE id=?`,
                [status, status, sentAt, error || '', incRetry, id]
            );
        } catch (err: any) { Logger.error(`[DB] updateCampaignContactStatus: ${err.message}`); }
    }

    /** Update contact_id and display_name after phone resolution at send time */
    public updateCampaignContactId(id: number, newContactId: string, displayName: string): void {
        if (!this.initialized) return;
        try {
            this.run(
                `UPDATE crm_campaign_contacts SET contact_id=?, display_name=? WHERE id=?`,
                [newContactId, displayName, id]
            );
        } catch (err: any) { Logger.error(`[DB] updateCampaignContactId: ${err.message}`); }
    }

    /** Get the next item to send for this account */
    public getNextPendingCampaignContact(ownerZaloId: string): CRMCampaignContact | null {
        if (!this.initialized) return null;
        try {
            const emptied = [...(this.campaignsEmptied.get(conn()) ?? [])].map(Number).filter(Number.isInteger);
            const rows = this.query<any>(
                `SELECT cc.*, c.template_message, c.delay_seconds, c.delay_min_seconds, c.delay_max_seconds,
                    c.per_contact_delay_min_seconds, c.per_contact_delay_max_seconds,
                    c.campaign_type, c.friend_request_message, c.mixed_config,
                    COALESCE(cont.phone, fr.phone, '') as phone,
                    COALESCE(cont.contact_type, 'user') as contact_type,
                    CASE WHEN fr.user_id IS NOT NULL OR COALESCE(cont.is_friend, 0) = 1 THEN 1 ELSE 0 END as is_friend
                 FROM crm_campaign_contacts cc
                 JOIN crm_campaigns c ON c.id=cc.campaign_id
                 LEFT JOIN contacts cont ON cont.owner_zalo_id=cc.owner_zalo_id AND cont.contact_id=cc.contact_id
                 LEFT JOIN friends fr ON fr.owner_zalo_id=cc.owner_zalo_id AND fr.user_id=cc.contact_id
                 WHERE cc.id = (
                    -- The first waiting recipient of each running campaign: the queue asks every few seconds, so it must not walk through
                    -- the recipients of paused and draft campaigns
                    SELECT MIN((SELECT p.id FROM crm_campaign_contacts p
                                WHERE p.campaign_id=a.id AND p.status='pending' AND p.retry_count < 3 AND +p.owner_zalo_id=a.owner_zalo_id
                                ORDER BY p.id LIMIT 1))
                    FROM crm_campaigns a WHERE a.owner_zalo_id=? AND a.status='active'${emptied.length ? ` AND a.id NOT IN (${emptied.join(',')})` : ''})`,
                [ownerZaloId]
            );
            return rows[0] || null;
        } catch (err: any) { Logger.error(`[DB] getNextPendingCampaignContact: ${err.message}`); return null; }
    }

    /** Check whether any campaign is active */
    public hasActiveCampaigns(ownerZaloId: string): boolean {
        if (!this.initialized) return false;
        try {
            const rows = this.query<any>(
                `SELECT 1 FROM crm_campaigns c
                 WHERE c.owner_zalo_id=? AND c.status='active'
                 AND EXISTS (SELECT 1 FROM crm_campaign_contacts cc WHERE cc.campaign_id=c.id AND cc.status='pending')
                 LIMIT 1`,
                [ownerZaloId]
            );
            return rows.length > 0;
        } catch { return false; }
    }

    /** Get the list of distinct owner_zalo_id that have an active campaign (used when resuming after a restart) */
    public getActiveCampaignOwners(): string[] {
        if (!this.initialized) return [];
        try {
            return this.query<any>(
                `SELECT DISTINCT owner_zalo_id FROM crm_campaigns WHERE status='active'`, []
            ).map((r: any) => r.owner_zalo_id);
        } catch (err: any) { Logger.error(`[DB] getActiveCampaignOwners: ${err.message}`); return []; }
    }

    /** Count the contacts sent today for 1 campaign (used for the daily limit check) */
    public getDailySentCountForCampaign(campaignId: number): number {
        if (!this.initialized) return 0;
        try {
            const todayStart = new Date();
            todayStart.setHours(0, 0, 0, 0);
            const rows = this.query<any>(
                `SELECT COUNT(*) as cnt FROM crm_campaign_contacts WHERE campaign_id=? AND status='sent' AND sent_at >= ?`,
                [campaignId, todayStart.getTime()]
            );
            return rows[0]?.cnt ?? 0;
        } catch { return 0; }
    }

    /** Send Log */
    public saveSendLog(log: CRMSendLog): void {
        if (!this.initialized) return;
        try {
            this.run(
                `INSERT INTO crm_send_log (owner_zalo_id, channel, contact_id, display_name, phone, contact_type, campaign_id, message, sent_at, status, error, data_request, data_response, send_type) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                [log.owner_zalo_id, log.channel || 'zalo', log.contact_id, log.display_name || '', this.normalizeVietnamPhone(log.phone || ''), log.contact_type || 'user', log.campaign_id || null, log.message, log.sent_at, log.status, log.error || '', log.data_request || '', log.data_response || '', log.send_type || '']
            );
        } catch (err: any) { Logger.error(`[DB] saveSendLog failed: ${err.message}`); }
    }

    /**
     * WHERE clause of the send log. `skip` leaves out one filter so the counts can ignore the filter they break down.
     * Name / content fold through deplao_fold (accent- and case-insensitive); phone / uid use LIKE. All values are bound.
     */
    private buildSendLogWhere(ownerZaloId: string, opts: SendLogOpts, skip?: 'status' | 'sendType'): { sql: string; params: any[] } {
        let sql = `owner_zalo_id=?`;
        const params: any[] = [ownerZaloId];
        if (opts.contactId) { sql += ` AND contact_id=?`; params.push(opts.contactId); }
        if (opts.campaignId) { sql += ` AND campaign_id=?`; params.push(opts.campaignId); }
        if (opts.status && skip !== 'status') { sql += ` AND status=?`; params.push(String(opts.status)); }
        if (opts.sendType && skip !== 'sendType') {
            // Old rows have send_type '' / NULL: they count as plain messages (like the history tab)
            if (opts.sendType === 'message') sql += ` AND (send_type='message' OR send_type='' OR send_type IS NULL)`;
            else { sql += ` AND send_type=?`; params.push(String(opts.sendType)); }
        }
        const search = String(opts.search || '').trim();
        if (search) {
            this.ensureFoldFunction();
            const folded = `%${foldSearchText(search).replace(/[\\%_]/g, (c) => '\\' + c)}%`;
            const raw = `%${search.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
            sql += ` AND (deplao_fold(display_name) LIKE ? ESCAPE '\\' OR deplao_fold(message) LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR contact_id LIKE ? ESCAPE '\\')`;
            params.push(folded, folded, raw, raw);
        }
        return { sql, params };
    }

    /**
     * Send log rows, newest first. Optional filters: contactId, campaignId, status ('sent' | 'failed'),
     * sendType ('message' | 'friend_request' | 'invite_to_group'), search (name / content accent-insensitive, phone / uid LIKE).
     */
    public getSendLog(ownerZaloId: string, opts: SendLogOpts = {}): CRMSendLog[] {
        return this.runReadPlan(this.getSendLogPlan(ownerZaloId, opts));
    }

    /** getSendLog in the read worker. */
    public getSendLogAsync(...args: Parameters<DatabaseService['getSendLog']>): Promise<ReturnType<DatabaseService['getSendLog']>> {
        return this.runReadPlanAsync(this.getSendLogPlan(...args), 'heavy');
    }

    private *getSendLogPlan(ownerZaloId: string, opts: SendLogOpts = {}): ReadPlan<CRMSendLog[]> {
        if (!this.initialized) return [];
        const where = this.buildSendLogWhere(ownerZaloId, opts);
        return yield readAll(`SELECT * FROM crm_send_log WHERE ${where.sql} ORDER BY sent_at DESC LIMIT ?`, [...where.params, opts.limit || 100]);
    }

    /**
     * Counts over the WHOLE campaign / contact (only contactId + campaignId apply; status, sendType, search and limit are ignored),
     * so the chips never depend on the loaded page or the chosen filter. byDay = local calendar day of sent_at, ascending, days with rows only.
     */
    public getSendLogCounts(ownerZaloId: string, opts: SendLogOpts = {}): SendLogCounts {
        return this.runReadPlan(this.getSendLogCountsPlan(ownerZaloId, opts));
    }

    /** getSendLogCounts in the read worker. */
    public getSendLogCountsAsync(...args: Parameters<DatabaseService['getSendLogCounts']>): Promise<ReturnType<DatabaseService['getSendLogCounts']>> {
        return this.runReadPlanAsync(this.getSendLogCountsPlan(...args), 'heavy');
    }

    private *getSendLogCountsPlan(ownerZaloId: string, opts: SendLogOpts = {}): ReadPlan<SendLogCounts> {
        const counts: SendLogCounts = { total: 0, sent: 0, failed: 0, byType: {}, byDay: [] };
        if (!this.initialized) return counts;
        const w = this.buildSendLogWhere(ownerZaloId, { contactId: opts.contactId, campaignId: opts.campaignId });
        // One pass over the log for the three breakdowns (each row holds the request and the answer of the platform, so a pass reads a lot)
        const rows: any[] = yield readAll(
            `SELECT CASE WHEN sent_at > 0 THEN ${sqlLocalDay('sent_at')} END AS d, status AS s, COALESCE(NULLIF(send_type,''),'message') AS t, COUNT(*) AS n
             FROM crm_send_log WHERE ${w.sql} GROUP BY 1, 2, 3`, w.params);
        const byDay = new Map<string, { day: string; sent: number; failed: number }>();
        for (const row of rows) {
            const n = Number(row.n) || 0;
            counts.total += n;
            counts.byType[String(row.t)] = (counts.byType[String(row.t)] || 0) + n;
            const state = row.s === 'sent' || row.s === 'failed' ? (row.s as 'sent' | 'failed') : null;
            if (state) counts[state] += n;
            if (!row.d) continue;
            const day = byDay.get(String(row.d)) || { day: String(row.d), sent: 0, failed: 0 };
            if (state) day[state] += n;
            byDay.set(day.day, day);
        }
        counts.byDay = [...byDay.values()].sort((x, y) => (x.day < y.day ? -1 : 1));
        return counts;
    }

    /**
     * Top N campaigns (CRM → Overview) + effectiveness: received / viewed / replied, by the shared rules
     * (shared/analytics/messageEngagement; replied_count used to count every message arriving after sent_at, including system messages).
     */
    public getTopCampaignStats(ownerZaloId: string, limit = 10): any[] {
        return this.runReadPlan(this.getTopCampaignStatsPlan(ownerZaloId, limit));
    }

    /** getTopCampaignStats in the read worker. */
    public getTopCampaignStatsAsync(...args: Parameters<DatabaseService['getTopCampaignStats']>): Promise<ReturnType<DatabaseService['getTopCampaignStats']>> {
        return this.runReadPlanAsync(this.getTopCampaignStatsPlan(...args), 'heavy');
    }

    private *getTopCampaignStatsPlan(ownerZaloId: string, limit = 10): ReadPlan<any[]> {
        if (!this.initialized) return [];
        const rows = yield* this.campaignRowsPlan(ownerZaloId, limit);
        const engagement = yield* this.campaignEngagementCountsPlan(rows);
        return rows.map(({ mixed_config: _mixed, owner_zalo_id: _owner, ...row }: any) => {
            const counts = engagement.get(Number(row.id)) || emptyEngagement();
            return {
                ...row,
                replied_count: counts.replied,
                seen_count: counts.seen,
                delivered_count: counts.delivered,
                delivered_base: counts.deliveredBase,
                sends_message: campaignSendsMessage(row.campaign_type, _mixed),
            };
        });
    }

    /** Campaigns of an account, newest first, with their recipients per state: the campaigns are picked before anything is counted. */
    private *campaignRowsPlan(ownerZaloId: string, limit?: number): ReadPlan<any[]> {
        const rows: any[] = yield readAll(
            `SELECT id, name, campaign_type, created_at, status, channel, mixed_config, owner_zalo_id
             FROM crm_campaigns WHERE owner_zalo_id = ? ORDER BY created_at DESC${limit === undefined ? '' : ' LIMIT ?'}`,
            limit === undefined ? [ownerZaloId] : [ownerZaloId, limit],
        );
        const counts = yield* this.campaignContactCountsPlan(ownerZaloId, limit === undefined ? undefined : rows.map((row) => Number(row.id)));
        return rows.map((row) => {
            const n = counts.get(Number(row.id));
            return { ...row, total_contacts: n?.total ?? 0, sent_count: n?.sent ?? 0, failed_count: n?.failed ?? 0, pending_count: n?.pending ?? 0 };
        });
    }

    /** What the channel can report for a campaign: friend requests / group invites alone have no messages to receive / view. */
    private *campaignEngagementSupportPlan(campaign: { owner_zalo_id?: string; channel?: string | null; campaign_type?: string | null; mixed_config?: string | null }): ReadPlan<EngagementSupport> {
        if (!campaignSendsMessage(campaign.campaign_type, campaign.mixed_config)) return { delivered: false, seen: false };
        const channel = campaign.channel
            || (yield readOne('SELECT channel FROM accounts WHERE zalo_id = ?', [campaign.owner_zalo_id || '']))?.channel
            || 'zalo';
        return engagementSupport(channel);
    }

    /** Effectiveness counters of several campaigns. */
    private *campaignEngagementCountsPlan(campaigns: ReadonlyArray<{ id: number; owner_zalo_id?: string; channel?: string | null; campaign_type?: string | null; mixed_config?: string | null }>): ReadPlan<Map<number, EngagementCounts>> {
        const result = new Map<number, EngagementCounts>();
        if (campaigns.length === 0) return result;
        const supportById = new Map<number, EngagementSupport>();
        for (const campaign of campaigns) {
            supportById.set(Number(campaign.id), yield* this.campaignEngagementSupportPlan(campaign));
            result.set(Number(campaign.id), emptyEngagement());
        }
        yield* campaignEngagementPlan([...supportById.keys()], (row) => {
            const id = Number(row.campaign_id);
            const support = supportById.get(id);
            const counts = result.get(id);
            if (!support || !counts) return;
            addEngagement(counts, engagementState({
                anchorTs: Number(row.anchor_ts), deliveredTs: Number(row.delivered_ts),
                readTs: Number(row.read_ts), replyTs: Number(row.reply_ts),
            }, support), support);
        });
        return result;
    }

    /**
     * Effectiveness of one campaign: each contact that was SENT → received / viewed / replied (list filters, the figures on the campaign
     * screen). Contacts not sent yet / failed are not in `items`.
     */
    public getCampaignEngagement(campaignId: number): CampaignEngagementReport | null {
        return this.runReadPlan(this.getCampaignEngagementPlan(campaignId));
    }

    /** getCampaignEngagement in the read worker. */
    public getCampaignEngagementAsync(...args: Parameters<DatabaseService['getCampaignEngagement']>): Promise<ReturnType<DatabaseService['getCampaignEngagement']>> {
        return this.runReadPlanAsync(this.getCampaignEngagementPlan(...args), 'heavy');
    }

    private *getCampaignEngagementPlan(campaignId: number): ReadPlan<CampaignEngagementReport | null> {
        if (!this.initialized) return null;
        const campaign: CRMCampaign | undefined = yield readOne(`SELECT * FROM crm_campaigns WHERE id=? AND owner_zalo_id<>''`, [campaignId]);
        if (!campaign) return null;
        const channel = campaign.channel
            || (yield readOne('SELECT channel FROM accounts WHERE zalo_id = ?', [campaign.owner_zalo_id]))?.channel
            || 'zalo';
        const support = yield* this.campaignEngagementSupportPlan({ ...campaign, channel });
        const counts = emptyEngagement();
        const items: CampaignEngagementReport['items'] = [];
        yield* campaignEngagementPlan([campaignId], (row) => {
            const state = engagementState({
                anchorTs: Number(row.anchor_ts), deliveredTs: Number(row.delivered_ts),
                readTs: Number(row.read_ts), replyTs: Number(row.reply_ts),
            }, support);
            addEngagement(counts, state, support);
            items.push({ contactId: String(row.contact_id), ...state, replyTs: Number(row.reply_ts) || 0 });
        });
        return {
            campaignId, channel, sendsMessage: campaignSendsMessage(campaign.campaign_type, campaign.mixed_config),
            support, counts, items,
        };
    }

    /** CRM Contacts - aggregate friends + contacts, dedup */
    public getCRMContacts(ownerZaloId: string, opts: {
        search?: string; tagIds?: number[]; isFriendOnly?: boolean;
        contactType?: 'all' | 'friend' | 'group' | 'non_friend';
        contactTypes?: ('friend' | 'group' | 'non_friend')[];
        sortBy?: 'name' | 'last_message'; sortDir?: 'asc' | 'desc';
        limit?: number; offset?: number;
        /** Label / Has phone / Has note / Gender / Birthday, filtered before paging (shared/crm/crmContactFilters) */
        filters?: CRMContactFilters;
        /** Leaves out the conversations hidden with a PIN on Zalo (AI agents never see them). */
        excludeHidden?: boolean;
    } = {}): { contacts: any[]; total: number } {
        return this.runReadPlan(this.getCRMContactsPlan(ownerZaloId, opts));
    }

    /** getCRMContacts in the read worker: it reads every contact of the account before sorting and paging. */
    public getCRMContactsAsync(...args: Parameters<DatabaseService['getCRMContacts']>): Promise<ReturnType<DatabaseService['getCRMContacts']>> {
        return this.runReadPlanAsync(this.getCRMContactsPlan(...args), 'heavy');
    }

    private *getCRMContactsPlan(ownerZaloId: string, opts: NonNullable<Parameters<DatabaseService['getCRMContacts']>[1]> = {}): ReadPlan<ReturnType<DatabaseService['getCRMContacts']>> {
        if (!this.initialized) return { contacts: [], total: 0 };
        try {
            const { search, isFriendOnly, contactType = 'all', contactTypes, sortBy = 'name', sortDir = 'asc', limit = 50, offset = 0, filters } = opts;

            let all: any[] = [];

            // Determine effective type filter
            // contactTypes (array) takes priority; fallback to legacy contactType
            const effectiveTypes: ('friend' | 'group' | 'non_friend')[] | null =
                (contactTypes && contactTypes.length > 0) ? contactTypes : null;
            const legacyType = isFriendOnly ? 'friend' : (contactType || 'all');

            if (!effectiveTypes && legacyType === 'group') {
                // Only group contacts (legacy fast path)
                all = yield readAll(
                    `SELECT contact_id, COALESCE(alias,'') as alias, COALESCE(display_name,'') as display_name,
                        COALESCE(avatar_url,'') as avatar, '' as phone,
                        0 as is_friend, COALESCE(last_message_time,0) as last_message_time, 'group' as contact_type,
                        gender, birthday, COALESCE(info_refreshed_at,0) as info_refreshed_at
                     FROM contacts WHERE owner_zalo_id=? AND contact_type='group'
                     AND contact_id IS NOT NULL AND contact_id != ''`,
                    [ownerZaloId]
                );
            } else if (!effectiveTypes && legacyType === 'friend') {
                // Only friends (legacy fast path)
                all = yield readAll(
                    `SELECT f.user_id as contact_id, COALESCE(c.alias,'') as alias,
                        COALESCE(c.display_name, f.display_name,'') as display_name,
                        COALESCE(c.avatar_url, f.avatar,'') as avatar,
                        COALESCE(c.phone, f.phone,'') as phone,
                        1 as is_friend,
                        COALESCE(c.last_message_time, 0) as last_message_time, 'user' as contact_type,
                        c.gender, c.birthday, COALESCE(c.info_refreshed_at,0) as info_refreshed_at
                     FROM friends f
                     LEFT JOIN contacts c ON c.owner_zalo_id=f.owner_zalo_id AND c.contact_id=f.user_id
                     WHERE f.owner_zalo_id=?`,
                    [ownerZaloId]
                );
            } else {
                // Build full list: friends + non-friend contacts (including groups)
                const friends = yield readAll(
                    `SELECT f.user_id as contact_id, COALESCE(c.alias,'') as alias,
                        COALESCE(c.display_name, f.display_name,'') as display_name,
                        COALESCE(c.avatar_url, f.avatar,'') as avatar,
                        COALESCE(c.phone, f.phone,'') as phone,
                        1 as is_friend,
                        COALESCE(c.last_message_time, 0) as last_message_time, 'user' as contact_type,
                        c.gender, c.birthday, COALESCE(c.info_refreshed_at,0) as info_refreshed_at
                     FROM friends f
                     LEFT JOIN contacts c ON c.owner_zalo_id=f.owner_zalo_id AND c.contact_id=f.user_id
                     WHERE f.owner_zalo_id=?`,
                    [ownerZaloId]
                );
                const friendIds = new Set(friends.map((f: any) => f.contact_id));
                const otherContacts = (yield readAll(
                    `SELECT contact_id, COALESCE(alias,'') as alias, COALESCE(display_name,'') as display_name,
                        COALESCE(avatar_url,'') as avatar, COALESCE(phone,'') as phone,
                        is_friend, COALESCE(last_message_time,0) as last_message_time,
                        COALESCE(contact_type,'user') as contact_type,
                        gender, birthday, COALESCE(info_refreshed_at,0) as info_refreshed_at
                     FROM contacts WHERE owner_zalo_id=? AND ${notCommentChatSql()}
                     AND contact_id IS NOT NULL AND contact_id != ''`,
                    [ownerZaloId]
                )).filter((c: any) => !friendIds.has(c.contact_id));
                all = [...friends, ...otherContacts];

                // Apply multi-type filter when provided
                if (effectiveTypes && effectiveTypes.length < 3) {
                    all = all.filter((c: any) => {
                        const isFriendContact = c.is_friend === 1;
                        const isGroup = c.contact_type === 'group';
                        const isNonFriend = !isFriendContact && !isGroup;
                        return (
                            (effectiveTypes.includes('friend') && isFriendContact) ||
                            (effectiveTypes.includes('group') && isGroup) ||
                            (effectiveTypes.includes('non_friend') && isNonFriend)
                        );
                    });
                } else if (!effectiveTypes && legacyType === 'non_friend') {
                    // Legacy non_friend single type
                    all = all.filter((c: any) => c.is_friend !== 1 && c.contact_type !== 'group');
                }
            }

            if (opts.excludeHidden) {
                const hidden = new Set(this.getHiddenContactIds(ownerZaloId));
                if (hidden.size > 0) all = all.filter(c => !hidden.has(String(c.contact_id)));
            }

            // Apply search filter
            if (search?.trim()) {
                const q = search.toLowerCase();
                all = all.filter(c =>
                    (c.display_name || '').toLowerCase().includes(q) ||
                    (c.alias || '').toLowerCase().includes(q) ||
                    (c.phone || '').toLowerCase().includes(q) ||
                    c.contact_id.toLowerCase().includes(q)
                );
            }

            // Filters of the Contacts page, over the WHOLE list (before, CRMPage only filtered the page being loaded)
            let allNoteCounts: Map<string, number> | null = null;
            if (hasCRMContactFilters(filters)) {
                const localIds = Array.from(new Set([...(filters!.localLabelIds || []), ...(filters!.labelGroups || []).flatMap(g => g.localIds || [])].map(Number).filter(Number.isFinite)));
                const localByThread = new Map<string, Set<number>>();
                if (localIds.length > 0) {
                    (yield readAll(
                        `SELECT thread_id, label_id FROM local_label_threads WHERE owner_zalo_id=? AND label_id IN (${localIds.map(() => '?').join(',')})`,
                        [ownerZaloId, ...localIds]
                    )).forEach((r: any) => {
                        const key = String(r.thread_id);
                        if (!localByThread.has(key)) localByThread.set(key, new Set());
                        localByThread.get(key)!.add(Number(r.label_id));
                    });
                }
                if (filters!.hasNotes) allNoteCounts = yield* this.crmNoteCountsPlan(ownerZaloId);
                const matches = createCRMContactFilter(filters, {
                    localLabelsOf: (id) => localByThread.get(id),
                    noteCountOf: (id) => allNoteCounts?.get(id) ?? 0,
                });
                if (matches) all = all.filter(matches);
            }

            // Sort
            all.sort((a, b) => {
                let va: any, vb: any;
                if (sortBy === 'last_message') {
                    va = a.last_message_time; vb = b.last_message_time;
                } else {
                    va = (a.alias || a.display_name || '').toLowerCase();
                    vb = (b.alias || b.display_name || '').toLowerCase();
                }
                if (va < vb) return sortDir === 'asc' ? -1 : 1;
                if (va > vb) return sortDir === 'asc' ? 1 : -1;
                return 0;
            });

            const total = all.length;

            // Paginate + note counts
            const page = all.slice(offset, offset + limit);
            const noteCounts = allNoteCounts ?? (yield* this.crmNoteCountsPlan(ownerZaloId, page.map((c: any) => String(c.contact_id))));

            const contacts = page.map((c: any) => ({
                ...c,
                note_count: noteCounts.get(String(c.contact_id)) || 0,
            }));

            return { contacts, total };
        } catch (err: any) { Logger.error(`[DB] getCRMContacts: ${err.message}`); return { contacts: [], total: 0 }; }
    }

    /**
     * CRM note counts per contact. A large page (CSV export takes up to 100.000 rows) counts the whole account with one GROUP BY.
     * A long `IN (?, …)` list exceeds SQLite's parameter limit and makes the whole query fail (the exported list comes out empty).
     */
    private *crmNoteCountsPlan(ownerZaloId: string, contactIds?: string[]): ReadPlan<Map<string, number>> {
        const counts = new Map<string, number>();
        if (contactIds && contactIds.length === 0) return counts;
        const byIds = !!contactIds && contactIds.length <= 500;
        (yield readAll(
            byIds
                ? `SELECT contact_id, COUNT(*) as n FROM crm_notes WHERE owner_zalo_id=? AND contact_id IN (${contactIds!.map(() => '?').join(',')}) GROUP BY contact_id`
                : `SELECT contact_id, COUNT(*) as n FROM crm_notes WHERE owner_zalo_id=? GROUP BY contact_id`,
            byIds ? [ownerZaloId, ...contactIds!] : [ownerZaloId]
        )).forEach((r: any) => { counts.set(String(r.contact_id), Number(r.n) || 0); });
        return counts;
    }

    /** Activity stats for a given time window - used by CRM Dashboard */
    public getActivityStats(ownerZaloId: string, sinceTs: number, untilTs: number = Date.now()): {
        conversationCount: number; messageCount: number; sentCount: number; receivedCount: number;
    } {
        return this.runReadPlan(this.getActivityStatsPlan(ownerZaloId, sinceTs, untilTs));
    }

    /** getActivityStats in the read worker. */
    public getActivityStatsAsync(...args: Parameters<DatabaseService['getActivityStats']>): Promise<ReturnType<DatabaseService['getActivityStats']>> {
        return this.runReadPlanAsync(this.getActivityStatsPlan(...args), 'heavy');
    }

    private *getActivityStatsPlan(ownerZaloId: string, sinceTs: number, untilTs: number = Date.now()): ReadPlan<ReturnType<DatabaseService['getActivityStats']>> {
        if (!this.initialized) return { conversationCount: 0, messageCount: 0, sentCount: 0, receivedCount: 0 };
        try {
            const row = yield readOne(
                `SELECT COUNT(DISTINCT thread_id) as conv_cnt,
                        COUNT(*) as msg_cnt,
                        COALESCE(SUM(CASE WHEN is_sent=1 THEN 1 ELSE 0 END), 0) as sent_cnt
                 FROM messages
                 WHERE owner_zalo_id=? AND timestamp >= ? AND timestamp <= ?
                   AND COALESCE(msg_type, '') <> 'deplao.ship_order'`,
                [ownerZaloId, sinceTs, untilTs]
            );
            const conversationCount = row?.conv_cnt || 0;
            const messageCount = row?.msg_cnt || 0;
            const sentCount = row?.sent_cnt || 0;
            return { conversationCount, messageCount, sentCount, receivedCount: messageCount - sentCount };
        } catch (err: any) {
            Logger.error(`[DB] getActivityStats: ${err.message}`);
            return { conversationCount: 0, messageCount: 0, sentCount: 0, receivedCount: 0 };
        }
    }

    /** Unfiltered aggregate stats - used by CRM Dashboard */
    public getContactStats(ownerZaloId: string): { total: number; friendCount: number; noteCount: number } {
        return this.runReadPlan(this.getContactStatsPlan(ownerZaloId));
    }

    /** getContactStats in the read worker. */
    public getContactStatsAsync(...args: Parameters<DatabaseService['getContactStats']>): Promise<ReturnType<DatabaseService['getContactStats']>> {
        return this.runReadPlanAsync(this.getContactStatsPlan(...args), 'heavy');
    }

    private *getContactStatsPlan(ownerZaloId: string): ReadPlan<ReturnType<DatabaseService['getContactStats']>> {
        if (!this.initialized) return { total: 0, friendCount: 0, noteCount: 0 };
        try {
            const friendCount: number = (yield readAll(
                `SELECT COUNT(*) as cnt FROM friends WHERE owner_zalo_id=?`,
                [ownerZaloId]
            ))[0]?.cnt || 0;

            const nonFriendCount: number = (yield readAll(
                `SELECT COUNT(*) as cnt FROM contacts
                 WHERE owner_zalo_id=? AND contact_type != 'group' AND ${notCommentChatSql()}
                 AND contact_id IS NOT NULL AND contact_id != ''
                 AND contact_id NOT IN (SELECT user_id FROM friends WHERE owner_zalo_id=?)`,
                [ownerZaloId, ownerZaloId]
            ))[0]?.cnt || 0;

            const noteCount: number = (yield readAll(
                `SELECT COUNT(DISTINCT contact_id) as cnt FROM crm_notes WHERE owner_zalo_id=?`,
                [ownerZaloId]
            ))[0]?.cnt || 0;

            return { total: friendCount + nonFriendCount, friendCount, noteCount };
        } catch (err: any) {
            Logger.error(`[DB] getContactStats: ${err.message}`);
            return { total: 0, friendCount: 0, noteCount: 0 };
        }
    }

    // ─── Analytics / Reporting ────────────────────────────────────────────────

    /**
     * Per-account overview scoped to the date and conversation filters selected
     * in Reports. It must never silently count the whole message archive.
     */
    public getDashboardOverview(zaloId: string, sinceTs?: number, untilTs?: number, threadType?: number): {
        totalMessages: number; totalSent: number; totalReceived: number;
        totalContacts: number; totalFriends: number; totalGroups: number;
        todayMessages: number; todaySent: number; todayReceived: number;
        yesterdayMessages: number;
        activeCampaigns: number; totalCampaigns: number;
    } {
        return this.runReadPlan(this.getDashboardOverviewPlan(zaloId, sinceTs, untilTs, threadType));
    }

    /** getDashboardOverview in the read worker. */
    public getDashboardOverviewAsync(...args: Parameters<DatabaseService['getDashboardOverview']>): Promise<ReturnType<DatabaseService['getDashboardOverview']>> {
        return this.runReadPlanAsync(this.getDashboardOverviewPlan(...args), 'heavy');
    }

    private *getDashboardOverviewPlan(zaloId: string, sinceTs?: number, untilTs?: number, threadType?: number): ReadPlan<ReturnType<DatabaseService['getDashboardOverview']>> {
        const empty = { totalMessages: 0, totalSent: 0, totalReceived: 0, totalContacts: 0, totalFriends: 0, totalGroups: 0, todayMessages: 0, todaySent: 0, todayReceived: 0, yesterdayMessages: 0, activeCampaigns: 0, totalCampaigns: 0 };
        if (!this.initialized || !zaloId) return empty;
        try {
            // Today range
            const now = new Date();
            const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
            const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
            const yesterdayStart = todayStart - 86400000;
            const yesterdayEnd = todayStart - 1;
            const rangeStart = Number.isFinite(sinceTs) ? Number(sinceTs) : todayStart;
            const rangeEnd = Number.isFinite(untilTs) ? Number(untilTs) : todayEnd;
            const threadFilter = threadType !== undefined && threadType !== -1 ? ' AND thread_type = ?' : '';
            const threadParams = threadFilter ? [threadType] : [];
            // Ship Nhanh order cards are UI elements, not messages: reports do not count them.
            const notCard = " AND COALESCE(msg_type, '') <> 'deplao.ship_order'";
            const periodRow = yield readOne(
                `SELECT COUNT(*) AS total,
                        COALESCE(SUM(CASE WHEN is_sent = 1 THEN 1 ELSE 0 END), 0) AS sent
                 FROM messages
                 WHERE owner_zalo_id = ? AND timestamp >= ? AND timestamp <= ?${threadFilter}${notCard}`,
                [zaloId, rangeStart, rangeEnd, ...threadParams],
            );
            const todayRow = yield readOne(
                `SELECT COUNT(*) as total, COALESCE(SUM(CASE WHEN is_sent=1 THEN 1 ELSE 0 END),0) as sent FROM messages WHERE owner_zalo_id = ? AND timestamp >= ? AND timestamp <= ?${threadFilter}${notCard}`,
                [zaloId, todayStart, todayEnd, ...threadParams]
            );
            const yestRow = yield readOne(
                `SELECT COUNT(*) as total FROM messages WHERE owner_zalo_id = ? AND timestamp >= ? AND timestamp <= ?${threadFilter}${notCard}`,
                [zaloId, yesterdayStart, yesterdayEnd, ...threadParams]
            );
            const contactRow = yield readOne(
                `SELECT COUNT(*) as cnt FROM contacts WHERE owner_zalo_id = ? AND contact_type != 'group' AND ${notCommentChatSql()}`,
                [zaloId]
            );
            const friendRow = yield readOne(
                `SELECT COUNT(*) as cnt FROM friends WHERE owner_zalo_id = ?`,
                [zaloId]
            );
            const groupRow = yield readOne(
                `SELECT COUNT(DISTINCT contact_id) as cnt FROM contacts WHERE owner_zalo_id = ? AND contact_type = 'group'`,
                [zaloId]
            );
            const campRow = yield readOne(
                `SELECT COUNT(*) as total, COALESCE(SUM(CASE WHEN status='active' THEN 1 ELSE 0 END),0) as active FROM crm_campaigns WHERE owner_zalo_id = ?`,
                [zaloId]
            );

            return {
                totalMessages: periodRow?.total || 0,
                totalSent: periodRow?.sent || 0,
                totalReceived: (periodRow?.total || 0) - (periodRow?.sent || 0),
                totalContacts: contactRow?.cnt || 0,
                totalFriends: friendRow?.cnt || 0,
                totalGroups: groupRow?.cnt || 0,
                todayMessages: todayRow?.total || 0,
                todaySent: todayRow?.sent || 0,
                todayReceived: (todayRow?.total || 0) - (todayRow?.sent || 0),
                yesterdayMessages: yestRow?.total || 0,
                activeCampaigns: campRow?.active || 0,
                totalCampaigns: campRow?.total || 0,
            };
        } catch (err: any) {
            Logger.error(`[DB] getDashboardOverview: ${err.message}`);
            return empty;
        }
    }

    /**
     * Message volume timeline: messages per local clock hour ('hour') or local calendar day ('day').
     * Buckets follow the calendar whatever sinceTs is (see shared/analytics/localTimeBuckets): bucketing by
     * (timestamp - sinceTs) / 86400000 shifted every day by the time of day of sinceTs and left
     * the last bucket ("today") always empty.
     */
    public getMessageVolume(zaloId: string, sinceTs: number, untilTs: number, granularity: 'hour' | 'day', threadType?: number): Array<{
        bucket: string; sent: number; received: number; total: number;
    }> {
        return this.runReadPlan(this.getMessageVolumePlan(zaloId, sinceTs, untilTs, granularity, threadType));
    }

    /** getMessageVolume in the read worker. */
    public getMessageVolumeAsync(...args: Parameters<DatabaseService['getMessageVolume']>): Promise<ReturnType<DatabaseService['getMessageVolume']>> {
        return this.runReadPlanAsync(this.getMessageVolumePlan(...args), 'heavy');
    }

    private *getMessageVolumePlan(zaloId: string, sinceTs: number, untilTs: number, granularity: 'hour' | 'day', threadType?: number): ReadPlan<ReturnType<DatabaseService['getMessageVolume']>> {
        if (!this.initialized || !zaloId) return [];
        try {
            const threadFilter = threadType !== undefined && threadType !== -1 ? ' AND thread_type = ?' : '';
            const threadParams = threadType !== undefined && threadType !== -1 ? [threadType] : [];
            const bucketExpr = granularity === 'hour' ? sqlLocalHour('timestamp') : sqlLocalDay('timestamp');
            const rows: any[] = yield readAll(
                `SELECT ${bucketExpr} as bucket_key,
                    COUNT(*) as total,
                    COALESCE(SUM(CASE WHEN is_sent=1 THEN 1 ELSE 0 END),0) as sent
                FROM messages
                WHERE owner_zalo_id = ? AND timestamp >= ? AND timestamp <= ?${threadFilter}
                  AND COALESCE(msg_type, '') <> 'deplao.ship_order'
                GROUP BY bucket_key`,
                [zaloId, sinceTs, untilTs, ...threadParams]
            );
            const rowMap = new Map(rows.map((r: any) => [r.bucket_key, r]));
            const buckets = granularity === 'hour' ? localHourBuckets(sinceTs, untilTs) : localDayBuckets(sinceTs, untilTs);
            return buckets.map(b => {
                const r = rowMap.get(b.key);
                const total = Number(r?.total || 0);
                const sent = Number(r?.sent || 0);
                return { bucket: b.label, sent, received: total - sent, total };
            });
        } catch (err: any) {
            Logger.error(`[DB] getMessageVolume: ${err.message}`);
            return [];
        }
    }

    /**
     * Response time analytics: measures how long it takes to reply to incoming messages.
     *
     * For each 1-to-1 thread, finds pairs of:
     *   - incoming message (is_sent=0) followed by outgoing reply (is_sent=1)
     * and calculates the time gap.
     *
     * Returns: avgSeconds, medianSeconds, minSeconds, maxSeconds,
     *          totalConversations (threads with at least 1 reply pair),
     *          totalReplies, distribution (bucketed histogram),
     *          byHour (avg response time by hour of day)
     *
     * Several accounts (Reports multi-select) are measured in one query, so the median / min / max
     * cover all their replies; a thread is keyed by (owner, thread) there — the same customer chatting
     * with two accounts stays two conversations. One account keeps the original single-owner SQL.
     */
    public getResponseTimeStats(zaloIds: string | string[], sinceTs: number, untilTs: number, threadType?: number): {
        avgSeconds: number;
        medianSeconds: number;
        minSeconds: number;
        maxSeconds: number;
        totalConversations: number;
        totalReplies: number;
        distribution: Array<{ bucket: string; count: number }>;
        byHour: Array<{ hour: number; avgSeconds: number; count: number }>;
    } {
        return this.runReadPlan(this.getResponseTimeStatsPlan(zaloIds, sinceTs, untilTs, threadType));
    }

    /** getResponseTimeStats in the read worker. */
    public getResponseTimeStatsAsync(...args: Parameters<DatabaseService['getResponseTimeStats']>): Promise<ReturnType<DatabaseService['getResponseTimeStats']>> {
        return this.runReadPlanAsync(this.getResponseTimeStatsPlan(...args), 'heavy');
    }

    private *getResponseTimeStatsPlan(zaloIds: string | string[], sinceTs: number, untilTs: number, threadType?: number): ReadPlan<ReturnType<DatabaseService['getResponseTimeStats']>> {
        const empty = { avgSeconds: 0, medianSeconds: 0, minSeconds: 0, maxSeconds: 0, totalConversations: 0, totalReplies: 0, distribution: [], byHour: [] };
        const accountIds = analyticsAccountIds(zaloIds);
        if (!this.initialized || accountIds.length === 0) return empty;
        try {
            const ttFilter = threadType !== undefined && threadType !== -1 ? threadType : 0;
            const multi = accountIds.length > 1;
            const owner = multi ? 'owner_zalo_id, ' : '';
            const threadKey = multi ? 'owner_zalo_id || char(31) || thread_id' : 'thread_id';
            // Keep aggregation inside SQLite.  The former implementation copied
            // every message in the selected period into V8 and built large JS
            // arrays before returning a small summary.  At millions of messages
            // that can exhaust Electron's main-process heap.
            const repliesCte = `
                WITH ordered AS (
                    SELECT ${owner}thread_id, is_sent, timestamp, id,
                        COALESCE(SUM(CASE WHEN is_sent = 1 THEN 1 ELSE 0 END) OVER (
                            PARTITION BY ${owner}thread_id ORDER BY timestamp ASC, id ASC
                            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                        ), 0) AS sent_before
                    FROM messages
                    WHERE ${sqlAccountFilter('owner_zalo_id', accountIds)} AND thread_type = ?
                      AND timestamp >= ? AND timestamp <= ?
                      AND COALESCE(msg_type, '') <> 'deplao.ship_order'
                ), matched AS (
                    SELECT ${owner}thread_id, is_sent, timestamp AS reply_ts,
                        MAX(CASE WHEN is_sent = 0 THEN timestamp END) OVER (
                            PARTITION BY ${owner}thread_id, sent_before
                        ) AS incoming_ts
                    FROM ordered
                ), replies AS (
                    SELECT ${owner}thread_id, reply_ts, incoming_ts, reply_ts - incoming_ts AS gap_ms
                    FROM matched
                    WHERE is_sent = 1 AND incoming_ts IS NOT NULL
                      AND reply_ts >= incoming_ts
                      AND reply_ts - incoming_ts < 604800000
                )`;
            const queryParams = [...accountIds, ttFilter, sinceTs, untilTs];
            const stats = yield readOne(`${repliesCte}
                SELECT COUNT(*) AS total_replies,
                    COUNT(DISTINCT ${threadKey}) AS total_threads,
                    COALESCE(AVG(gap_ms), 0) AS avg_ms,
                    COALESCE(MIN(gap_ms), 0) AS min_ms,
                    COALESCE(MAX(gap_ms), 0) AS max_ms,
                    COALESCE(SUM(CASE WHEN gap_ms < 60000 THEN 1 ELSE 0 END), 0) AS b0,
                    COALESCE(SUM(CASE WHEN gap_ms >= 60000 AND gap_ms < 300000 THEN 1 ELSE 0 END), 0) AS b1,
                    COALESCE(SUM(CASE WHEN gap_ms >= 300000 AND gap_ms < 900000 THEN 1 ELSE 0 END), 0) AS b2,
                    COALESCE(SUM(CASE WHEN gap_ms >= 900000 AND gap_ms < 1800000 THEN 1 ELSE 0 END), 0) AS b3,
                    COALESCE(SUM(CASE WHEN gap_ms >= 1800000 AND gap_ms < 3600000 THEN 1 ELSE 0 END), 0) AS b4,
                    COALESCE(SUM(CASE WHEN gap_ms >= 3600000 AND gap_ms < 7200000 THEN 1 ELSE 0 END), 0) AS b5,
                    COALESCE(SUM(CASE WHEN gap_ms >= 7200000 AND gap_ms < 14400000 THEN 1 ELSE 0 END), 0) AS b6,
                    COALESCE(SUM(CASE WHEN gap_ms >= 14400000 AND gap_ms < 43200000 THEN 1 ELSE 0 END), 0) AS b7,
                    COALESCE(SUM(CASE WHEN gap_ms >= 43200000 AND gap_ms < 86400000 THEN 1 ELSE 0 END), 0) AS b8,
                    COALESCE(SUM(CASE WHEN gap_ms >= 86400000 THEN 1 ELSE 0 END), 0) AS b9
                FROM replies`, queryParams);
            const totalReplies = Number(stats?.total_replies || 0);
            if (!totalReplies) return empty;

            const median = yield readOne(`${repliesCte}
                SELECT gap_ms FROM replies ORDER BY gap_ms ASC LIMIT 1 OFFSET ?`, [...queryParams, Math.floor(totalReplies / 2)]);
            const hourRows: any[] = yield readAll(`${repliesCte}
                SELECT CAST(strftime('%H', incoming_ts / 1000, 'unixepoch', 'localtime') AS INTEGER) AS hour,
                    COUNT(*) AS count, AVG(gap_ms) AS avg_ms
                FROM replies GROUP BY hour`, queryParams);
            const hourMap = new Map(hourRows.map((row: any) => [Number(row.hour), row]));
            const byHour = Array.from({ length: 24 }, (_value, hour) => {
                const row = hourMap.get(hour);
                return { hour, avgSeconds: row ? Math.round(Number(row.avg_ms) / 1000) : 0, count: Number(row?.count || 0) };
            });
            const labels = [tr('< 1 phút'), tr('1–5 phút'), tr('5–15 phút'), tr('15–30 phút'), tr('30–60 phút'), tr('1–2 giờ'), tr('2–4 giờ'), tr('4–12 giờ'), tr('12–24 giờ'), tr('> 24 giờ')];
            const distribution = labels.map((bucket, index) => ({ bucket, count: Number(stats?.[`b${index}`] || 0) }));

            return {
                avgSeconds: Math.round(Number(stats.avg_ms || 0) / 1000),
                medianSeconds: Math.round(Number(median?.gap_ms || 0) / 1000),
                minSeconds: Math.round(Number(stats.min_ms || 0) / 1000),
                maxSeconds: Math.round(Number(stats.max_ms || 0) / 1000),
                totalConversations: Number(stats.total_threads || 0),
                totalReplies,
                distribution,
                byHour,
            };
        } catch (err: any) {
            Logger.error(`[DB] getResponseTimeStats: ${err.message}`);
            return empty;
        }
    }

    /**
     * Label usage analytics: tracks how local labels are assigned to threads over time.
     *
     * Uses `local_label_threads.created_at` to build:
     *   - Total assignments in the period
     *   - Timeline (assignments per day)
     *   - Breakdown per label (name, emoji, color, count)
     *   - Recent assignments with timestamp details
     */
    public getLabelUsageAnalytics(zaloId: string, sinceTs: number, untilTs: number): {
        totalAssignments: number;
        totalLabelsUsed: number;
        avgPerDay: number;
        timeline: Array<{ bucket: string; count: number }>;
        byLabel: Array<{ labelId: number; name: string; emoji: string; color: string; count: number }>;
        recentAssignments: Array<{ labelName: string; emoji: string; color: string; threadId: string; createdAt: number }>;
    } {
        return this.runReadPlan(this.getLabelUsageAnalyticsPlan(zaloId, sinceTs, untilTs));
    }

    /** getLabelUsageAnalytics in the read worker. */
    public getLabelUsageAnalyticsAsync(...args: Parameters<DatabaseService['getLabelUsageAnalytics']>): Promise<ReturnType<DatabaseService['getLabelUsageAnalytics']>> {
        return this.runReadPlanAsync(this.getLabelUsageAnalyticsPlan(...args), 'heavy');
    }

    private *getLabelUsageAnalyticsPlan(zaloId: string, sinceTs: number, untilTs: number): ReadPlan<ReturnType<DatabaseService['getLabelUsageAnalytics']>> {
        const empty = { totalAssignments: 0, totalLabelsUsed: 0, avgPerDay: 0, timeline: [], byLabel: [], recentAssignments: [] };
        if (!this.initialized || !zaloId) return empty;
        try {
            // Total assignments in period
            const totalRow = yield readOne(
                `SELECT COUNT(*) as cnt FROM local_label_threads WHERE owner_zalo_id = ? AND created_at >= ? AND created_at <= ?`,
                [zaloId, sinceTs, untilTs]
            );
            const totalAssignments = totalRow?.cnt || 0;
            if (totalAssignments === 0) return empty;

            // Distinct labels used
            const labelsUsedRow = yield readOne(
                `SELECT COUNT(DISTINCT label_id) as cnt FROM local_label_threads WHERE owner_zalo_id = ? AND created_at >= ? AND created_at <= ?`,
                [zaloId, sinceTs, untilTs]
            );
            const totalLabelsUsed = labelsUsedRow?.cnt || 0;

            // Timeline: assignments per local calendar day; avg over the calendar days of the range
            const dayBuckets = localDayBuckets(sinceTs, untilTs);
            const days = Math.max(1, dayBuckets.length);
            const avgPerDay = Math.round((totalAssignments / days) * 10) / 10;
            const timelineRows = yield readAll(
                `SELECT ${sqlLocalDay('created_at')} as day_key, COUNT(*) as cnt
                 FROM local_label_threads
                 WHERE owner_zalo_id = ? AND created_at >= ? AND created_at <= ?
                 GROUP BY day_key`,
                [zaloId, sinceTs, untilTs]
            );
            const timelineMap = new Map<string, number>(timelineRows.map((r: any) => [r.day_key, Number(r.cnt) || 0]));
            const timeline: Array<{ bucket: string; count: number }> = dayBuckets.map(b => ({ bucket: b.label, count: timelineMap.get(b.key) || 0 }));

            // By label breakdown
            const byLabel = (yield readAll(
                `SELECT llt.label_id, ll.name, ll.emoji, ll.color, COUNT(*) as cnt
                 FROM local_label_threads llt
                 INNER JOIN local_labels ll ON ll.id = llt.label_id
                 WHERE llt.owner_zalo_id = ? AND llt.created_at >= ? AND llt.created_at <= ?
                 GROUP BY llt.label_id
                 ORDER BY cnt DESC`,
                [zaloId, sinceTs, untilTs]
            )).map((r: any) => ({
                labelId: r.label_id,
                name: r.name || tr('Không tên'),
                emoji: r.emoji || '',
                color: r.color || '#3B82F6',
                count: r.cnt,
            }));

            // Recent assignments (last 50)
            const recentAssignments = (yield readAll(
                `SELECT ll.name as label_name, ll.emoji, ll.color, llt.thread_id, llt.created_at
                 FROM local_label_threads llt
                 INNER JOIN local_labels ll ON ll.id = llt.label_id
                 WHERE llt.owner_zalo_id = ? AND llt.created_at >= ? AND llt.created_at <= ?
                 ORDER BY llt.created_at DESC
                 LIMIT 50`,
                [zaloId, sinceTs, untilTs]
            )).map((r: any) => ({
                labelName: r.label_name || tr('Không tên'),
                emoji: r.emoji || '',
                color: r.color || '#3B82F6',
                threadId: r.thread_id,
                createdAt: r.created_at,
            }));

            return { totalAssignments, totalLabelsUsed, avgPerDay, timeline, byLabel, recentAssignments };
        } catch (err: any) {
            Logger.error(`[DB] getLabelUsageAnalytics: ${err.message}`);
            return empty;
        }
    }

    /**
     * Peak Hours Heatmap: 7 days × 24 hours grid of message counts
     * Returns array of { dayOfWeek: 0-6 (Mon-Sun), hour: 0-23, count: number }
     */
    public getPeakHoursHeatmap(zaloId: string, sinceTs: number, untilTs: number, threadType?: number): Array<{
        dayOfWeek: number; hour: number; count: number;
    }> {
        return this.runReadPlan(this.getPeakHoursHeatmapPlan(zaloId, sinceTs, untilTs, threadType));
    }

    /** getPeakHoursHeatmap in the read worker. */
    public getPeakHoursHeatmapAsync(...args: Parameters<DatabaseService['getPeakHoursHeatmap']>): Promise<ReturnType<DatabaseService['getPeakHoursHeatmap']>> {
        return this.runReadPlanAsync(this.getPeakHoursHeatmapPlan(...args), 'heavy');
    }

    private *getPeakHoursHeatmapPlan(zaloId: string, sinceTs: number, untilTs: number, threadType?: number): ReadPlan<ReturnType<DatabaseService['getPeakHoursHeatmap']>> {
        if (!this.initialized || !zaloId) return [];
        try {
            const threadFilter = threadType !== undefined && threadType !== -1 ? ' AND thread_type = ?' : '';
            const threadParams = threadType !== undefined && threadType !== -1 ? [threadType] : [];
            // Return the fixed 7×24 aggregate, never one IPC object per message.
            const rows: any[] = yield readAll(
                `SELECT
                    (CAST(strftime('%w', timestamp / 1000, 'unixepoch', 'localtime') AS INTEGER) + 6) % 7 AS day_of_week,
                    CAST(strftime('%H', timestamp / 1000, 'unixepoch', 'localtime') AS INTEGER) AS hour,
                    COUNT(*) AS count
                 FROM messages
                 WHERE owner_zalo_id = ? AND timestamp >= ? AND timestamp <= ?${threadFilter}
                 GROUP BY day_of_week, hour`,
                [zaloId, sinceTs, untilTs, ...threadParams]
            );
            const grid = new Map(rows.map((row: any) => [`${row.day_of_week}_${row.hour}`, Number(row.count)]));
            const result: Array<{ dayOfWeek: number; hour: number; count: number }> = [];
            for (let d = 0; d < 7; d++) {
                for (let h = 0; h < 24; h++) {
                    result.push({ dayOfWeek: d, hour: h, count: grid.get(`${d}_${h}`) || 0 });
                }
            }
            return result;
        } catch (err: any) {
            Logger.error(`[DB] getPeakHoursHeatmap: ${err.message}`);
            return [];
        }
    }

    /**
     * Contact growth: new contacts appearing over time (by first message date)
     * Returns array of { bucket: 'dd/MM', newContacts: number, newFriends: number }
     */
    public getContactGrowth(zaloId: string, sinceTs: number, untilTs: number): Array<{
        bucket: string; newContacts: number; newFriends: number;
    }> {
        return this.runReadPlan(this.getContactGrowthPlan(zaloId, sinceTs, untilTs));
    }

    /** getContactGrowth in the read worker. */
    public getContactGrowthAsync(...args: Parameters<DatabaseService['getContactGrowth']>): Promise<ReturnType<DatabaseService['getContactGrowth']>> {
        return this.runReadPlanAsync(this.getContactGrowthPlan(...args), 'heavy');
    }

    private *getContactGrowthPlan(zaloId: string, sinceTs: number, untilTs: number): ReadPlan<ReturnType<DatabaseService['getContactGrowth']>> {
        if (!this.initialized || !zaloId) return [];
        try {
            const rows = yield readAll(
                `SELECT thread_id, owner_zalo_id, MIN(timestamp) as first_ts
                 FROM messages
                 WHERE owner_zalo_id = ? AND thread_type = 0 AND timestamp >= ? AND timestamp <= ?
                 GROUP BY owner_zalo_id, thread_id
                 HAVING first_ts >= ? AND first_ts <= ?`,
                [zaloId, sinceTs, untilTs, sinceTs, untilTs]
            );
            const friendSet = new Set<string>();
            const friendRows = yield readAll(
                `SELECT owner_zalo_id, user_id FROM friends WHERE owner_zalo_id = ?`,
                [zaloId]
            );
            for (const f of friendRows) friendSet.add(`${f.owner_zalo_id}_${f.user_id}`);

            // Bucket by the local calendar day of the first message.
            const dayMap = new Map<string, { contacts: number; friends: number }>();
            for (const r of rows) {
                if (isFbpCommentThread(r.thread_id)) continue; // comments under a post: nobody the shop has a chat with yet
                const dayKey = localDayKey(Number(r.first_ts));
                const entry = dayMap.get(dayKey) || { contacts: 0, friends: 0 };
                entry.contacts++;
                if (friendSet.has(`${r.owner_zalo_id}_${r.thread_id}`)) entry.friends++;
                dayMap.set(dayKey, entry);
            }
            return localDayBuckets(sinceTs, untilTs).map(b => {
                const entry = dayMap.get(b.key);
                return { bucket: b.label, newContacts: entry?.contacts || 0, newFriends: entry?.friends || 0 };
            });
        } catch (err: any) {
            Logger.error(`[DB] getContactGrowth: ${err.message}`);
            return [];
        }
    }

    /**
     * Contact segmentation: breaks contacts down by type, friend status, tag, note
     */
    public getContactSegmentation(zaloId: string): {
        byType: Array<{ type: string; count: number }>;
        tagged: number; untagged: number;
        withNotes: number; withoutNotes: number;
    } {
        return this.runReadPlan(this.getContactSegmentationPlan(zaloId));
    }

    /** getContactSegmentation in the read worker. */
    public getContactSegmentationAsync(...args: Parameters<DatabaseService['getContactSegmentation']>): Promise<ReturnType<DatabaseService['getContactSegmentation']>> {
        return this.runReadPlanAsync(this.getContactSegmentationPlan(...args), 'heavy');
    }

    private *getContactSegmentationPlan(zaloId: string): ReadPlan<ReturnType<DatabaseService['getContactSegmentation']>> {
        const empty = { byType: [], tagged: 0, untagged: 0, withNotes: 0, withoutNotes: 0 };
        if (!this.initialized || !zaloId) return empty;
        try {
            const friendCount = (yield readOne(
                `SELECT COUNT(*) as cnt FROM friends WHERE owner_zalo_id = ?`,
                [zaloId]
            ))?.cnt || 0;
            const nonFriendCount = (yield readOne(
                `SELECT COUNT(*) as cnt FROM contacts
                 WHERE owner_zalo_id = ? AND contact_type != 'group' AND ${notCommentChatSql()}
                 AND contact_id NOT IN (SELECT user_id FROM friends WHERE owner_zalo_id = ?)`,
                [zaloId, zaloId]
            ))?.cnt || 0;
            const groupCount = (yield readOne(
                `SELECT COUNT(DISTINCT contact_id) as cnt FROM contacts WHERE owner_zalo_id = ? AND contact_type = 'group'`,
                [zaloId]
            ))?.cnt || 0;

            const byType = [
                { type: 'Bạn bè', count: friendCount },
                { type: 'Người lạ', count: nonFriendCount },
                { type: 'Nhóm', count: groupCount },
            ];

            // Tagged vs untagged (CRM tags + local labels)
            const taggedContacts = (yield readOne(
                `SELECT COUNT(DISTINCT contact_id) as cnt FROM crm_contact_tags WHERE owner_zalo_id = ?`,
                [zaloId]
            ))?.cnt || 0;
            const labeledThreads = (yield readOne(
                `SELECT COUNT(DISTINCT thread_id) as cnt FROM local_label_threads WHERE owner_zalo_id = ?`,
                [zaloId]
            ))?.cnt || 0;
            const tagged = taggedContacts + labeledThreads;
            const totalContacts = friendCount + nonFriendCount;
            const untagged = Math.max(0, totalContacts - tagged);

            // With notes vs without
            const withNotes = (yield readOne(
                `SELECT COUNT(DISTINCT contact_id) as cnt FROM crm_notes WHERE owner_zalo_id = ?`,
                [zaloId]
            ))?.cnt || 0;
            const withoutNotes = Math.max(0, totalContacts - withNotes);

            return { byType, tagged, untagged, withNotes, withoutNotes };
        } catch (err: any) {
            Logger.error(`[DB] getContactSegmentation: ${err.message}`);
            return empty;
        }
    }

    /**
     * Campaign comparison: all campaigns with detailed metrics
     */
    public getCampaignComparison(zaloId: string): Array<{
        id: number; name: string; type: string; status: string; created_at: number;
        total: number; sent: number; failed: number; pending: number; replied: number;
        /** Sent successfully: sent / total, % */
        deliveryRate: number; replyRate: number;
        /** Message effectiveness (shared/analytics/messageEngagement): received / viewed; deliveredBase = the received denominator */
        delivered: number; deliveredBase: number; seen: number;
        /** received / deliveredBase, %; null: the channel does not report received (Telegram) / the campaign sent no message */
        receivedRate: number | null; seenRate: number;
        sendsMessage: boolean; channel: string;
    }> {
        return this.runReadPlan(this.getCampaignComparisonPlan(zaloId));
    }

    /** getCampaignComparison in the read worker. */
    public getCampaignComparisonAsync(...args: Parameters<DatabaseService['getCampaignComparison']>): Promise<ReturnType<DatabaseService['getCampaignComparison']>> {
        return this.runReadPlanAsync(this.getCampaignComparisonPlan(...args), 'heavy');
    }

    private *getCampaignComparisonPlan(zaloId: string): ReadPlan<ReturnType<DatabaseService['getCampaignComparison']>> {
        if (!this.initialized || !zaloId) return [];
        const rows = yield* this.campaignRowsPlan(zaloId);
        const engagement = yield* this.campaignEngagementCountsPlan(rows);
        return rows.map((r: any) => {
            const total = r.total_contacts || 0;
            const sent = r.sent_count || 0;
            const counts = engagement.get(Number(r.id)) || emptyEngagement();
            const rates = engagementRates(counts);
            return {
                id: r.id,
                name: r.name,
                type: r.campaign_type,
                status: r.status,
                created_at: r.created_at,
                total,
                sent,
                failed: r.failed_count || 0,
                pending: r.pending_count || 0,
                replied: counts.replied,
                deliveryRate: total > 0 ? Math.round(sent / total * 100) : 0,
                replyRate: sent > 0 ? Math.round(counts.replied / sent * 100) : 0,
                delivered: counts.delivered,
                deliveredBase: counts.deliveredBase,
                seen: counts.seen,
                receivedRate: rates.deliveredRate,
                seenRate: sent > 0 ? Math.round(counts.seen / sent * 100) : 0,
                sendsMessage: campaignSendsMessage(r.campaign_type, r.mixed_config),
                channel: String(r.channel || 'zalo'),
            };
        });
    }

    /**
     * Sent messages (Reports → Messages): 1:1 recipients who got a message from me in the range → received / viewed / replied
     * (shared/analytics/messageEngagement). Each person is counted once, by the first message I sent in the range; timeline by
     * the day of that message (the hour when granularity = 'hour').
     */
    public getOutreachStats(zaloId: string, sinceTs: number, untilTs: number, granularity: 'hour' | 'day' = 'day'): OutreachStats {
        return this.runReadPlan(this.getOutreachStatsPlan(zaloId, sinceTs, untilTs, granularity));
    }

    /** getOutreachStats in the read worker. */
    public getOutreachStatsAsync(...args: Parameters<DatabaseService['getOutreachStats']>): Promise<ReturnType<DatabaseService['getOutreachStats']>> {
        return this.runReadPlanAsync(this.getOutreachStatsPlan(...args), 'heavy');
    }

    private *getOutreachStatsPlan(zaloId: string, sinceTs: number, untilTs: number, granularity: 'hour' | 'day' = 'day'): ReadPlan<ReturnType<DatabaseService['getOutreachStats']>> {
        const account = zaloId
            ? yield readOne('SELECT channel, send2me_id FROM accounts WHERE zalo_id = ?', [zaloId])
            : undefined;
        const channel = account?.channel || 'zalo';
        const support = engagementSupport(channel);
        const empty = { ...emptyEngagement(), channel, support, timeline: [] as Array<EngagementCounts & { bucket: string }> };
        if (!this.initialized || !zaloId) return empty;
        try {
            const hourly = granularity === 'hour';
            const buckets = hourly ? localHourBuckets(sinceTs, untilTs) : localDayBuckets(sinceTs, untilTs);
            const counts = emptyEngagement();
            const byBucket = new Map<string, EngagementCounts>();
            // Conversations with yourself: Telegram Saved Messages (= the account id), Zalo My Documents (send2me_id)
            const outreach = outreachQuery(zaloId, sinceTs, untilTs, [zaloId, account?.send2me_id || '']);
            for (const row of yield readAll(outreach.sql, outreach.params)) {
                const state = engagementState({
                    anchorTs: Number(row.anchor_ts), deliveredTs: Number(row.delivered_ts),
                    readTs: Number(row.read_ts), replyTs: Number(row.reply_ts),
                }, support);
                addEngagement(counts, state, support);
                const key = hourly ? localHourKey(Number(row.anchor_ts)) : localDayKey(Number(row.anchor_ts));
                let bucket = byBucket.get(key);
                if (!bucket) { bucket = emptyEngagement(); byBucket.set(key, bucket); }
                addEngagement(bucket, state, support);
            }
            const timeline = buckets.map((b) => ({ bucket: b.label, ...(byBucket.get(b.key) || emptyEngagement()) }));
            return { ...counts, channel, support, timeline };
        } catch (err: any) {
            Logger.error(`[DB] getOutreachStats: ${err.message}`);
            return empty;
        }
    }

    /**
     * Friend request analytics: sent/received/accepted over time
     */
    public getFriendRequestAnalytics(zaloId: string, sinceTs: number, untilTs: number): {
        totalSent: number; totalReceived: number;
        timeline: Array<{ bucket: string; sent: number; received: number }>;
    } {
        return this.runReadPlan(this.getFriendRequestAnalyticsPlan(zaloId, sinceTs, untilTs));
    }

    /** getFriendRequestAnalytics in the read worker. */
    public getFriendRequestAnalyticsAsync(...args: Parameters<DatabaseService['getFriendRequestAnalytics']>): Promise<ReturnType<DatabaseService['getFriendRequestAnalytics']>> {
        return this.runReadPlanAsync(this.getFriendRequestAnalyticsPlan(...args), 'heavy');
    }

    private *getFriendRequestAnalyticsPlan(zaloId: string, sinceTs: number, untilTs: number): ReadPlan<ReturnType<DatabaseService['getFriendRequestAnalytics']>> {
        const empty = { totalSent: 0, totalReceived: 0, timeline: [] };
        if (!this.initialized || !zaloId) return empty;
        try {
            const sentCount = (yield readOne(
                `SELECT COUNT(*) as cnt FROM friend_requests WHERE owner_zalo_id = ? AND direction='sent' AND created_at >= ? AND created_at <= ?`,
                [zaloId, sinceTs, untilTs]
            ))?.cnt || 0;
            const receivedCount = (yield readOne(
                `SELECT COUNT(*) as cnt FROM friend_requests WHERE owner_zalo_id = ? AND direction='received' AND created_at >= ? AND created_at <= ?`,
                [zaloId, sinceTs, untilTs]
            ))?.cnt || 0;

            const sentRows = yield readAll(
                `SELECT ${sqlLocalDay('created_at')} as day_key, COUNT(*) as cnt
                 FROM friend_requests WHERE owner_zalo_id = ? AND direction='sent' AND created_at >= ? AND created_at <= ?
                 GROUP BY day_key`,
                [zaloId, sinceTs, untilTs]
            );
            const recvRows = yield readAll(
                `SELECT ${sqlLocalDay('created_at')} as day_key, COUNT(*) as cnt
                 FROM friend_requests WHERE owner_zalo_id = ? AND direction='received' AND created_at >= ? AND created_at <= ?
                 GROUP BY day_key`,
                [zaloId, sinceTs, untilTs]
            );
            const sentMap = new Map<string, number>(sentRows.map((r: any) => [r.day_key, Number(r.cnt) || 0]));
            const recvMap = new Map<string, number>(recvRows.map((r: any) => [r.day_key, Number(r.cnt) || 0]));

            const timeline: Array<{ bucket: string; sent: number; received: number }> = localDayBuckets(sinceTs, untilTs)
                .map(b => ({ bucket: b.label, sent: sentMap.get(b.key) || 0, received: recvMap.get(b.key) || 0 }));

            return { totalSent: sentCount, totalReceived: receivedCount, timeline };
        } catch (err: any) {
            Logger.error(`[DB] getFriendRequestAnalytics: ${err.message}`);
            return empty;
        }
    }

    // ─── Workflow Analytics ─────────────────────────────────────────────────

    /**
     * Workflow analytics for an account: run counts, success/error rate, top workflows.
     * Several accounts (Reports multi-select): workflows attached to ANY of them, each run counted
     * once — runs carry no account, so summing per-account reports would count a workflow shared by
     * two selected accounts (page_ids) twice.
     */
    public getWorkflowAnalytics(zaloIds: string | string[], sinceTs: number, untilTs: number): {
        totalRuns: number; successRuns: number; errorRuns: number; successRate: number;
        avgDuration: number;
        topWorkflows: Array<{ workflowName: string; runs: number; successRate: number }>;
        timeline: Array<{ bucket: string; success: number; error: number }>;
    } {
        return this.runReadPlan(this.getWorkflowAnalyticsPlan(zaloIds, sinceTs, untilTs));
    }

    /** getWorkflowAnalytics in the read worker. */
    public getWorkflowAnalyticsAsync(...args: Parameters<DatabaseService['getWorkflowAnalytics']>): Promise<ReturnType<DatabaseService['getWorkflowAnalytics']>> {
        return this.runReadPlanAsync(this.getWorkflowAnalyticsPlan(...args), 'heavy');
    }

    private *getWorkflowAnalyticsPlan(zaloIds: string | string[], sinceTs: number, untilTs: number): ReadPlan<ReturnType<DatabaseService['getWorkflowAnalytics']>> {
        const empty = { totalRuns: 0, successRuns: 0, errorRuns: 0, successRate: 0, avgDuration: 0, topWorkflows: [], timeline: [] };
        const accountIds = analyticsAccountIds(zaloIds);
        if (!this.initialized || accountIds.length === 0) return empty;
        try {
            // Get workflows that belong to these accounts
            const wanted = new Set(accountIds);
            const allWfs = yield readAll(`SELECT id, name, page_ids FROM workflows`);
            const accountWfIds = allWfs
                .filter((w: any) => (w.page_ids || '').split(',').filter(Boolean).some((id: string) => wanted.has(id)))
                .map((w: any) => w.id);
            if (accountWfIds.length === 0) return empty;

            const ph = accountWfIds.map(() => '?').join(',');

            // Overall stats
            const statsRow = yield readOne(
                `SELECT COUNT(*) as total,
                    COALESCE(SUM(CASE WHEN status='success' THEN 1 ELSE 0 END),0) as success_cnt,
                    COALESCE(SUM(CASE WHEN status='error' THEN 1 ELSE 0 END),0) as error_cnt,
                    COALESCE(AVG(CASE WHEN finished_at > 0 AND started_at > 0 THEN finished_at - started_at END),0) as avg_dur
                 FROM workflow_run_logs
                 WHERE workflow_id IN (${ph}) AND started_at >= ? AND started_at <= ?`,
                [...accountWfIds, sinceTs, untilTs]
            );

            const totalRuns = statsRow?.total || 0;
            const successRuns = statsRow?.success_cnt || 0;
            const errorRuns = statsRow?.error_cnt || 0;

            // Top workflows
            const topRows = yield readAll(
                `SELECT workflow_name, COUNT(*) as runs,
                    COALESCE(SUM(CASE WHEN status='success' THEN 1 ELSE 0 END),0) as success_cnt
                 FROM workflow_run_logs
                 WHERE workflow_id IN (${ph}) AND started_at >= ? AND started_at <= ?
                 GROUP BY workflow_id
                 ORDER BY runs DESC LIMIT 10`,
                [...accountWfIds, sinceTs, untilTs]
            );
            const topWorkflows = topRows.map((r: any) => ({
                workflowName: r.workflow_name,
                runs: r.runs,
                successRate: r.runs > 0 ? Math.round(r.success_cnt / r.runs * 100) : 0,
            }));

            // Timeline by local calendar day
            const tlRows: any[] = yield readAll(
                `SELECT ${sqlLocalDay('started_at')} as day_key,
                    COALESCE(SUM(CASE WHEN status='success' THEN 1 ELSE 0 END),0) as s,
                    COALESCE(SUM(CASE WHEN status='error' THEN 1 ELSE 0 END),0) as e
                 FROM workflow_run_logs
                 WHERE workflow_id IN (${ph}) AND started_at >= ? AND started_at <= ?
                 GROUP BY day_key`,
                [...accountWfIds, sinceTs, untilTs]
            );
            const tlMap = new Map(tlRows.map((r: any) => [r.day_key, r]));
            const timeline: Array<{ bucket: string; success: number; error: number }> = localDayBuckets(sinceTs, untilTs).map(b => {
                const r = tlMap.get(b.key);
                return { bucket: b.label, success: Number(r?.s || 0), error: Number(r?.e || 0) };
            });

            return {
                totalRuns, successRuns, errorRuns,
                successRate: totalRuns > 0 ? Math.round(successRuns / totalRuns * 100) : 0,
                avgDuration: Math.round(statsRow?.avg_dur || 0),
                topWorkflows,
                timeline,
            };
        } catch (err: any) {
            Logger.error(`[DB] getWorkflowAnalytics: ${err.message}`);
            return empty;
        }
    }

    // ─── AI Analytics ─────────────────────────────────────────────────────

    /**
     * AI usage analytics: tokens consumed, request counts, model breakdown
     */
    public getAIAnalytics(sinceTs: number, untilTs: number): {
        totalRequests: number; totalTokens: number; totalPromptTokens: number; totalCompletionTokens: number;
        byModel: Array<{ model: string; requests: number; tokens: number }>;
        byAssistant: Array<{ assistantName: string; requests: number; tokens: number }>;
        timeline: Array<{ bucket: string; requests: number; tokens: number }>;
    } {
        return this.runReadPlan(this.getAIAnalyticsPlan(sinceTs, untilTs));
    }

    /** getAIAnalytics in the read worker. */
    public getAIAnalyticsAsync(...args: Parameters<DatabaseService['getAIAnalytics']>): Promise<ReturnType<DatabaseService['getAIAnalytics']>> {
        return this.runReadPlanAsync(this.getAIAnalyticsPlan(...args), 'heavy');
    }

    private *getAIAnalyticsPlan(sinceTs: number, untilTs: number): ReadPlan<ReturnType<DatabaseService['getAIAnalytics']>> {
        const empty = { totalRequests: 0, totalTokens: 0, totalPromptTokens: 0, totalCompletionTokens: 0, byModel: [], byAssistant: [], timeline: [] };
        if (!this.initialized) return empty;
        try {
            // Overall stats
            const statsRow = yield readOne(
                `SELECT COUNT(*) as total,
                    COALESCE(SUM(total_tokens),0) as tokens,
                    COALESCE(SUM(prompt_tokens),0) as prompt_tokens,
                    COALESCE(SUM(completion_tokens),0) as completion_tokens
                 FROM ai_usage_logs WHERE created_at >= ? AND created_at <= ?`,
                [sinceTs, untilTs]
            );

            // By model
            const modelRows = yield readAll(
                `SELECT model, COUNT(*) as requests, COALESCE(SUM(total_tokens),0) as tokens
                 FROM ai_usage_logs WHERE created_at >= ? AND created_at <= ?
                 GROUP BY model ORDER BY tokens DESC`,
                [sinceTs, untilTs]
            );

            // By assistant
            const assistantRows = yield readAll(
                `SELECT assistant_name, COUNT(*) as requests, COALESCE(SUM(total_tokens),0) as tokens
                 FROM ai_usage_logs WHERE created_at >= ? AND created_at <= ?
                 GROUP BY assistant_id ORDER BY tokens DESC`,
                [sinceTs, untilTs]
            );

            // Timeline by local calendar day
            const tlRows: any[] = yield readAll(
                `SELECT ${sqlLocalDay('created_at')} as day_key,
                    COUNT(*) as requests, COALESCE(SUM(total_tokens),0) as tokens
                 FROM ai_usage_logs WHERE created_at >= ? AND created_at <= ?
                 GROUP BY day_key`,
                [sinceTs, untilTs]
            );
            const tlMap = new Map(tlRows.map((r: any) => [r.day_key, r]));
            const timeline: Array<{ bucket: string; requests: number; tokens: number }> = localDayBuckets(sinceTs, untilTs).map(b => {
                const r = tlMap.get(b.key);
                return { bucket: b.label, requests: Number(r?.requests || 0), tokens: Number(r?.tokens || 0) };
            });

            return {
                totalRequests: statsRow?.total || 0,
                totalTokens: statsRow?.tokens || 0,
                totalPromptTokens: statsRow?.prompt_tokens || 0,
                totalCompletionTokens: statsRow?.completion_tokens || 0,
                byModel: modelRows.map((r: any) => ({ model: r.model || 'unknown', requests: r.requests, tokens: r.tokens })),
                byAssistant: assistantRows.map((r: any) => ({ assistantName: r.assistant_name || 'unknown', requests: r.requests, tokens: r.tokens })),
                timeline,
            };
        } catch (err: any) {
            Logger.error(`[DB] getAIAnalytics: ${err.message}`);
            return empty;
        }
    }

    // ─── Workflow Engine ──────────────────────────────────────────────────────

    public getWorkflows(): any[] {
        return this.runReadPlan(this.getWorkflowsPlan());
    }

    /** getWorkflows in the read worker. */
    public getWorkflowsAsync(...args: Parameters<DatabaseService['getWorkflows']>): Promise<ReturnType<DatabaseService['getWorkflows']>> {
        return this.runReadPlanAsync(this.getWorkflowsPlan(...args), 'open');
    }

    private *getWorkflowsPlan(): ReadPlan<any[]> {
        if (!this.initialized) return [];
        const rows: any[] = yield readAll(`SELECT * FROM workflows ORDER BY updated_at DESC`);
        return rows.map(r => ({
            ...r,
            channel: this.normalizeWorkflowChannel(r.channel),
            // Normalise: prefer page_ids, fall back to page_id for old rows
            page_ids: r.page_ids && r.page_ids.trim()
                ? r.page_ids
                : (r.page_id && r.page_id.trim() ? r.page_id : ''),
        }));
    }

    public getWorkflowById(id: string): any | null {
        if (!this.initialized) return null;
        try {
            const r = this.queryOne<any>(`SELECT * FROM workflows WHERE id=?`, [id]);
            if (!r) return null;
            return {
                ...r,
                channel: this.normalizeWorkflowChannel(r.channel),
                page_ids: r.page_ids && r.page_ids.trim()
                    ? r.page_ids
                    : (r.page_id && r.page_id.trim() ? r.page_id : ''),
            };
        } catch (err: any) {
            Logger.error(`[DB] getWorkflowById: ${err.message}`);
            return null;
        }
    }

    public saveWorkflow(wf: any): void {
        if (!this.initialized) throw new Error('DatabaseService not initialized');
        // pageIds: array → comma-separated string
        const pageIds = Array.isArray(wf.pageIds)
            ? wf.pageIds.filter(Boolean).join(',')
            : (wf.pageId || '');
        const channel = this.normalizeWorkflowChannel(wf.channel);
        this.run(
            `INSERT OR REPLACE INTO workflows
             (id, name, description, enabled, channel, page_id, page_ids, nodes_json, edges_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                wf.id, wf.name, wf.description || '', wf.enabled ? 1 : 0,
                channel,
                pageIds,   // keep page_id in sync with first page for legacy compat
                pageIds,
                JSON.stringify(wf.nodes || []), JSON.stringify(wf.edges || []),
                wf.createdAt || Date.now(), wf.updatedAt || Date.now(),
            ]
        );
    }

    public deleteWorkflow(id: string): void {
        if (!this.initialized) return;
        try {
            this.runNoSave(`DELETE FROM workflows WHERE id=?`, [id]);
            this.deleteInBackground(
                `DELETE FROM workflow_run_logs WHERE rowid IN (SELECT rowid FROM workflow_run_logs WHERE workflow_id=? LIMIT ?)`, [id], 40);
        } catch (err: any) {
            Logger.error(`[DB] deleteWorkflow: ${err.message}`);
        }
    }

    public toggleWorkflow(id: string, enabled: boolean): void {
        if (!this.initialized) return;
        try {
            this.run(`UPDATE workflows SET enabled=?, updated_at=? WHERE id=?`, [enabled ? 1 : 0, Date.now(), id]);
        } catch (err: any) {
            Logger.error(`[DB] toggleWorkflow: ${err.message}`);
        }
    }

    /**
     * Clones a workflow to the target page.
     * Creates a new copy (new uuid) with pageIds = [targetZaloId], enabled = false.
     */
    public cloneWorkflow(sourceId: string, targetZaloId: string): string | null {
        if (!this.initialized) return null;
        try {
            const source = this.getWorkflowById(sourceId);
            if (!source) return null;
            const { v4: uuidv4 } = require('uuid');
            const newId = uuidv4();
            const now = Date.now();
            const channel = this.normalizeWorkflowChannel(source.channel);
            this.run(
                `INSERT INTO workflows
                 (id, name, description, enabled, channel, page_id, page_ids, nodes_json, edges_json, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    newId,
                    `${source.name} (copy)`,
                    source.description || '',
                    0,                // disabled by default
                    channel,
                    targetZaloId,
                    targetZaloId,
                    source.nodes_json,
                    source.edges_json,
                    now, now,
                ]
            );
            return newId;
        } catch (err: any) {
            Logger.error(`[DB] cloneWorkflow: ${err.message}`);
            return null;
        }
    }

    public saveWorkflowRunLog(log: any): void {
        if (!this.initialized) return;
        try {
            this.run(
                `INSERT OR REPLACE INTO workflow_run_logs (id, workflow_id, workflow_name, triggered_by, started_at, finished_at, status, error_message, node_results)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    log.id, log.workflowId, log.workflowName, log.triggeredBy,
                    log.startedAt, log.finishedAt, log.status, log.errorMessage || null,
                    JSON.stringify(log.nodeResults || []),
                ]
            );
        } catch (err: any) {
            Logger.error(`[DB] saveWorkflowRunLog: ${err.message}`);
        }
    }

    public getWorkflowRunLogs(workflowId: string, limit: number = 50): any[] {
        return this.runReadPlan(this.getWorkflowRunLogsPlan(workflowId, limit));
    }

    /** getWorkflowRunLogs in the read worker. */
    public getWorkflowRunLogsAsync(...args: Parameters<DatabaseService['getWorkflowRunLogs']>): Promise<ReturnType<DatabaseService['getWorkflowRunLogs']>> {
        return this.runReadPlanAsync(this.getWorkflowRunLogsPlan(...args), 'heavy');
    }

    private *getWorkflowRunLogsPlan(workflowId: string, limit: number = 50): ReadPlan<any[]> {
        if (!this.initialized) return [];
        const rows: any[] = yield readAll(
            `SELECT * FROM workflow_run_logs WHERE workflow_id=? ORDER BY started_at DESC LIMIT ?`,
            [workflowId, limit]
        );
        return rows.map((r) => ({ ...r, nodeResults: parseRunLogNodes(r.node_results) }));
    }

    public getRecentRunLogs(limit: number = 100): any[] {
        return this.runReadPlan(this.getRecentRunLogsPlan(limit));
    }

    /** getRecentRunLogs in the read worker. */
    public getRecentRunLogsAsync(...args: Parameters<DatabaseService['getRecentRunLogs']>): Promise<ReturnType<DatabaseService['getRecentRunLogs']>> {
        return this.runReadPlanAsync(this.getRecentRunLogsPlan(...args), 'heavy');
    }

    /**
     * The runs saved last, in the order they started. There is no index on the start time alone and the log is never trimmed: sorting all of it
     * read every run ever made (with the result of each step). A run is saved when it ends, so a few long runs are picked up by the extra rows.
     */
    private *getRecentRunLogsPlan(limit: number = 100): ReadPlan<any[]> {
        if (!this.initialized) return [];
        const rows: any[] = yield readAll(
            `SELECT * FROM (SELECT * FROM workflow_run_logs ORDER BY rowid DESC LIMIT ?) ORDER BY started_at DESC LIMIT ?`,
            [limit + 200, limit]
        );
        return rows.map((r) => ({ ...r, nodeResults: parseRunLogNodes(r.node_results) }));
    }

    public deleteOldRunLogs(olderThanDays: number = 30): void {
        if (!this.initialized) return;
        try {
            const cutoff = Date.now() - olderThanDays * 86400_000;
            this.run(`DELETE FROM workflow_run_logs WHERE started_at < ?`, [cutoff]);
        } catch (err: any) {
            Logger.error(`[DB] deleteOldRunLogs: ${err.message}`);
        }
    }

    // ─── Integration Hub Operations ───────────────────────────────────────────

    public getIntegrations(): any[] {
        if (!this.initialized) return [];
        try {
            return this.query<any>(`SELECT * FROM integrations ORDER BY created_at ASC`);
        } catch (err: any) {
            Logger.error(`[DB] getIntegrations: ${err.message}`);
            return [];
        }
    }

    public upsertIntegration(row: {
        id: string; type: string; name: string; enabled: number;
        credentials_encrypted: string; settings: string;
        connected_at: number | null; created_at: number; updated_at: number;
    }): void {
        if (!this.initialized) return;
        try {
            this.run(
                `INSERT INTO integrations (id, type, name, enabled, credentials_encrypted, settings, connected_at, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                   type=excluded.type, name=excluded.name, enabled=excluded.enabled,
                   credentials_encrypted=excluded.credentials_encrypted,
                   settings=excluded.settings, connected_at=excluded.connected_at,
                   updated_at=excluded.updated_at`,
                [row.id, row.type, row.name, row.enabled, row.credentials_encrypted,
                 row.settings, row.connected_at, row.created_at, row.updated_at]
            );
        } catch (err: any) {
            Logger.error(`[DB] upsertIntegration: ${err.message}`);
        }
    }

    public deleteIntegration(id: string): void {
        if (!this.initialized) return;
        try {
            this.run(`DELETE FROM integrations WHERE id = ?`, [id]);
        } catch (err: any) {
            Logger.error(`[DB] deleteIntegration: ${err.message}`);
        }
    }

    public toggleIntegration(id: string, enabled: boolean): void {
        if (!this.initialized) return;
        try {
            this.run(`UPDATE integrations SET enabled = ?, updated_at = ? WHERE id = ?`,
                [enabled ? 1 : 0, Date.now(), id]);
        } catch (err: any) {
            Logger.error(`[DB] toggleIntegration: ${err.message}`);
        }
    }

    public markIntegrationConnected(id: string, connectedAt: number): void {
        if (!this.initialized) return;
        try {
            this.run(`UPDATE integrations SET connected_at = ?, updated_at = ? WHERE id = ?`,
                [connectedAt, Date.now(), id]);
        } catch (err: any) {
            Logger.error(`[DB] markIntegrationConnected: ${err.message}`);
        }
    }

    // ─── Message Draft Operations ─────────────────────────────────────────

    /** Upsert draft: save or update the draft content for 1 thread */
    public upsertDraft(ownerZaloId: string, threadId: string, content: string): void {
        if (!this.initialized || !threadId) return;
        try {
            this.run(
                `INSERT INTO message_drafts (owner_zalo_id, thread_id, content, updated_at)
                 VALUES (?,?,?,?)
                 ON CONFLICT(owner_zalo_id, thread_id) DO UPDATE SET
                   content=excluded.content,
                   updated_at=excluded.updated_at`,
                [ownerZaloId, threadId, content, Date.now()]
            );
        } catch (err: any) {
            Logger.error(`[DB] upsertDraft error: ${err.message}`);
        }
    }

    /** Delete the draft for 1 thread (when a message is sent or all text is cleared) */
    public deleteDraft(ownerZaloId: string, threadId: string): void {
        if (!this.initialized || !threadId) return;
        try {
            this.run(
                `DELETE FROM message_drafts WHERE owner_zalo_id = ? AND thread_id = ?`,
                [ownerZaloId, threadId]
            );
        } catch (err: any) {
            Logger.error(`[DB] deleteDraft error: ${err.message}`);
        }
    }

    /** Get the draft for 1 thread */
    public getDraft(ownerZaloId: string, threadId: string): { content: string; updatedAt: number } | null {
        if (!this.initialized) return null;
        try {
            const row = this.queryOne<any>(
                `SELECT content, updated_at FROM message_drafts WHERE owner_zalo_id = ? AND thread_id = ?`,
                [ownerZaloId, threadId]
            );
            return row ? { content: row.content, updatedAt: row.updated_at } : null;
        } catch (err: any) {
            Logger.error(`[DB] getDraft error: ${err.message}`);
            return null;
        }
    }

    /** Get all drafts for 1 account - used when the app starts */
    public getDrafts(ownerZaloId: string): Array<{ threadId: string; content: string; updatedAt: number }> {
        if (!this.initialized) return [];
        try {
            return this.query<any>(
                `SELECT thread_id, content, updated_at FROM message_drafts WHERE owner_zalo_id = ? ORDER BY updated_at DESC`,
                [ownerZaloId]
            ).map(r => ({ threadId: r.thread_id, content: r.content, updatedAt: r.updated_at }));
        } catch (err: any) {
            Logger.error(`[DB] getDrafts error: ${err.message}`);
            return [];
        }
    }

    /** Delete all drafts older than N days - cleanup */
    public deleteOldDrafts(olderThanDays: number = 7): void {
        if (!this.initialized) return;
        try {
            const cutoff = Date.now() - olderThanDays * 86400_000;
            this.run(`DELETE FROM message_drafts WHERE updated_at < ?`, [cutoff]);
        } catch (err: any) {
            Logger.error(`[DB] deleteOldDrafts error: ${err.message}`);
        }
    }

    // ─── Bank Cards ───────────────────────────────────────────────────────

    /** Get the list of bank cards of the account */
    public getBankCards(ownerZaloId: string): any[] {
        if (!this.initialized) return [];
        try {
            return this.query<any>(
                `SELECT * FROM bank_cards WHERE owner_zalo_id = ? ORDER BY is_default DESC, created_at DESC`,
                [ownerZaloId]
            );
        } catch (err: any) {
            Logger.error(`[DB] getBankCards error: ${err.message}`);
            return [];
        }
    }

    /** Add / edit a bank card */
    public upsertBankCard(ownerZaloId: string, card: {
        id?: number; bank_name: string; bin_bank: number;
        account_number: string; account_name: string; is_default?: number;
    }): number {
        if (!this.initialized) return -1;
        try {
            const now = Date.now();
            // If set as default → remove the default from the other cards
            if (card.is_default) {
                this.run(`UPDATE bank_cards SET is_default = 0 WHERE owner_zalo_id = ?`, [ownerZaloId]);
            }
            if (card.id) {
                this.run(
                    `UPDATE bank_cards SET bank_name=?, bin_bank=?, account_number=?, account_name=?, is_default=?, updated_at=?
                     WHERE id=? AND owner_zalo_id=?`,
                    [card.bank_name, card.bin_bank, card.account_number, card.account_name, card.is_default ?? 0, now, card.id, ownerZaloId]
                );
                return card.id;
            } else {
                this.run(
                    `INSERT INTO bank_cards (owner_zalo_id, bank_name, bin_bank, account_number, account_name, is_default, created_at, updated_at)
                     VALUES (?,?,?,?,?,?,?,?)`,
                    [ownerZaloId, card.bank_name, card.bin_bank, card.account_number, card.account_name, card.is_default ?? 0, now, now]
                );
                const row = this.queryOne<any>(`SELECT last_insert_rowid() as id`);
                return row?.id ?? -1;
            }
        } catch (err: any) {
            Logger.error(`[DB] upsertBankCard error: ${err.message}`);
            return -1;
        }
    }

    /** Delete a bank card */
    public deleteBankCard(ownerZaloId: string, id: number): void {
        if (!this.initialized) return;
        try {
            this.run(`DELETE FROM bank_cards WHERE id = ? AND owner_zalo_id = ?`, [id, ownerZaloId]);
        } catch (err: any) {
            Logger.error(`[DB] deleteBankCard error: ${err.message}`);
        }
    }

    // ─── Automatically mark as read ─────────────────────────────────────────

    /**
     * Unread conversations (still with unread messages or an @ mark) of 1 account, filtered by the time of the last message
     * (ms, both ends included), newest first. Used for "Tự động đánh dấu đã đọc" (Automatically mark as read).
     */
    public getUnreadConversations(ownerZaloId: string, opts: {
        from?: number; to?: number; includeOthers?: boolean; channel?: string;
    } = {}): Array<{
        contact_id: string; contact_type: string; channel: string; display_name: string; alias: string;
        unread_count: number; has_mention: number; last_message_time: number; is_in_others: number;
        telegram_membership_state: string | null;
    }> {
        return this.runReadPlan(this.getUnreadConversationsPlan(ownerZaloId, opts));
    }

    /** getUnreadConversations in the read worker. */
    public getUnreadConversationsAsync(...args: Parameters<DatabaseService['getUnreadConversations']>): Promise<ReturnType<DatabaseService['getUnreadConversations']>> {
        return this.runReadPlanAsync(this.getUnreadConversationsPlan(...args));
    }

    private *getUnreadConversationsPlan(ownerZaloId: string, opts: {
        from?: number; to?: number; includeOthers?: boolean; channel?: string;
    } = {}): ReadPlan<ReturnType<DatabaseService['getUnreadConversations']>> {
        if (!this.initialized || !ownerZaloId) return [];
        try {
            const conditions = ['owner_zalo_id = ?', '(unread_count > 0 OR IFNULL(has_mention, 0) = 1)'];
            const params: any[] = [ownerZaloId];
            // Old group of an upgraded Telegram supergroup: deactivated, nothing to read there
            if (this.hasColumn('contacts', 'telegram_migrated_to')) conditions.push("COALESCE(telegram_migrated_to, '') = ''");
            if (!opts.includeOthers) conditions.push('IFNULL(is_in_others, 0) = 0');
            if (Number.isFinite(opts.from)) { conditions.push('IFNULL(last_message_time, 0) >= ?'); params.push(Number(opts.from)); }
            if (Number.isFinite(opts.to)) { conditions.push('IFNULL(last_message_time, 0) <= ?'); params.push(Number(opts.to)); }
            if (opts.channel && opts.channel !== 'all') { conditions.push("IFNULL(channel, 'zalo') = ?"); params.push(opts.channel); }
            return yield readAll(
                `SELECT contact_id, contact_type, channel, display_name, alias, unread_count, has_mention,
                        last_message_time, is_in_others, telegram_membership_state
                 FROM contacts WHERE ${conditions.join(' AND ')}
                 ORDER BY last_message_time DESC
                 LIMIT 20000`,
                params,
            );
        } catch (err: any) {
            Logger.error(`[DB] getUnreadConversations error: ${err.message}`);
            return [];
        }
    }

    // ─── Starred messages ("Tin đánh dấu") ───────────────────────────────

    /** (thread_id, msg_id) of the messages marked as starred for 1 account. */
    public getStarredMessageKeys(ownerZaloId: string): Array<{ thread_id: string; msg_id: string }> {
        if (!this.initialized || !ownerZaloId) return [];
        try {
            return this.query<{ thread_id: string; msg_id: string }>(
                `SELECT thread_id, msg_id FROM starred_messages WHERE owner_zalo_id = ?`,
                [ownerZaloId],
            );
        } catch (err: any) {
            Logger.error(`[DB] getStarredMessageKeys error: ${err.message}`);
            return [];
        }
    }

    /**
     * Starred messages of the accounts, most recently starred first. Includes the current message (LEFT JOIN - null when the message was
     * deleted from the app; the renderer then uses the snapshot), the sender's name / avatar and the conversation.
     */
    public getStarredMessages(ownerZaloIds: string[], limit = 50, offset = 0): any[] {
        return this.runReadPlan(this.getStarredMessagesPlan(ownerZaloIds, limit, offset));
    }

    /** getStarredMessages in the read worker. */
    public getStarredMessagesAsync(...args: Parameters<DatabaseService['getStarredMessages']>): Promise<ReturnType<DatabaseService['getStarredMessages']>> {
        return this.runReadPlanAsync(this.getStarredMessagesPlan(...args), 'heavy');
    }

    private *getStarredMessagesPlan(ownerZaloIds: string[], limit = 50, offset = 0): ReadPlan<any[]> {
        const owners = [...new Set((ownerZaloIds || []).map(String).filter(Boolean))].slice(0, 50);
        if (!this.initialized || owners.length === 0) return [];
        try {
            const placeholders = owners.map(() => '?').join(',');
            // The page is picked first, from the index alone: joining every starred message (each with its saved copy) before sorting read all of them.
            // CAST(m.thread_id AS TEXT) (the same value as before): `m.thread_id = s.thread_id` makes SQLite pick idx_messages_thread_cursor
            // and scan every message of the conversation for EACH starred message (a 100k-message conversation ~12 ms / row); now it looks up the message-id index.
            return yield readAll(
                `SELECT s.owner_zalo_id, s.thread_id, s.msg_id, s.starred_at, s.snapshot,
                        m.sender_id, m.content, m.msg_type, m.timestamp, m.attachments, m.local_paths,
                        m.thread_type, m.channel, m.is_sent, m.is_recalled,
                        COALESCE(NULLIF(gm.display_name, ''), NULLIF(sc.alias, ''), NULLIF(sc.display_name, '')) AS sender_name,
                        COALESCE(NULLIF(gm.avatar, ''), NULLIF(sc.avatar_url, '')) AS sender_avatar,
                        c.display_name AS thread_name, c.alias AS thread_alias, c.avatar_url AS thread_avatar,
                        c.contact_type AS thread_contact_type, c.channel AS thread_channel
                 FROM (SELECT id FROM starred_messages WHERE owner_zalo_id IN (${placeholders}) ORDER BY starred_at DESC LIMIT ? OFFSET ?) page
                 CROSS JOIN starred_messages s ON s.id = page.id
                 LEFT JOIN messages m ON m.msg_id = s.msg_id AND m.owner_zalo_id = s.owner_zalo_id AND CAST(m.thread_id AS TEXT) = s.thread_id
                 LEFT JOIN contacts c ON c.owner_zalo_id = s.owner_zalo_id AND c.contact_id = s.thread_id
                 LEFT JOIN page_group_member gm ON gm.owner_zalo_id = s.owner_zalo_id AND gm.group_id = s.thread_id AND gm.member_id = m.sender_id
                 LEFT JOIN contacts sc ON sc.owner_zalo_id = s.owner_zalo_id AND sc.contact_id = m.sender_id
                 ORDER BY s.starred_at DESC`,
                [...owners, Math.max(1, Math.min(500, Number(limit) || 50)), Math.max(0, Number(offset) || 0)],
            );
        } catch (err: any) {
            Logger.error(`[DB] getStarredMessages error: ${err.message}`);
            return [];
        }
    }

    /** Star / unstar 1 message. `snapshot` (JSON) keeps the content so it can still be viewed when the message is deleted from the app. */
    public setMessageStarred(ownerZaloId: string, threadId: string, msgId: string, starred: boolean, snapshot?: unknown): void {
        if (!this.initialized || !ownerZaloId || !threadId || !msgId) return;
        try {
            if (starred) {
                let snap: string | null = null;
                if (snapshot && typeof snapshot === 'object') {
                    snap = JSON.stringify(snapshot);
                    // Keep the table lean: content too large → drop the heavy part, keep the name / type / time
                    if (snap.length > 32_000) {
                        const { content, attachments, localPaths, ...light } = snapshot as Record<string, unknown>;
                        void content; void attachments; void localPaths;
                        snap = JSON.stringify(light);
                    }
                } else if (typeof snapshot === 'string' && snapshot.length <= 32_000) {
                    snap = snapshot;
                }
                this.run(
                    `INSERT INTO starred_messages (owner_zalo_id, thread_id, msg_id, starred_at, snapshot) VALUES (?,?,?,?,?)
                     ON CONFLICT(owner_zalo_id, thread_id, msg_id) DO UPDATE SET
                       starred_at = excluded.starred_at,
                       snapshot = COALESCE(excluded.snapshot, starred_messages.snapshot)`,
                    [ownerZaloId, threadId, msgId, Date.now(), snap],
                );
            } else {
                this.run(
                    `DELETE FROM starred_messages WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ?`,
                    [ownerZaloId, threadId, msgId],
                );
            }
        } catch (err: any) {
            Logger.error(`[DB] setMessageStarred error: ${err.message}`);
        }
    }

    // ─── Local Pinned Conversations ──────────────────────────────────────

    /** Returns the list of threadIds pinned locally, newest first. */
    public getLocalPinnedConversations(ownerZaloId: string): string[] {
        if (!this.initialized) return [];
        try {
            const rows = this.query<{ thread_id: string }>(
                `SELECT thread_id FROM local_pinned_conversations WHERE owner_zalo_id = ? ORDER BY pinned_at DESC`,
                [ownerZaloId],
            );
            return rows.map(r => r.thread_id);
        } catch (err: any) {
            Logger.error(`[DB] getLocalPinnedConversations error: ${err.message}`);
            return [];
        }
    }

    /** Pins or unpins a conversation locally. */
    public setLocalPinnedConversation(ownerZaloId: string, threadId: string, isPinned: boolean): void {
        if (!this.initialized) return;
        try {
            if (isPinned) {
                this.run(
                    `INSERT OR REPLACE INTO local_pinned_conversations (owner_zalo_id, thread_id, pinned_at) VALUES (?,?,?)`,
                    [ownerZaloId, threadId, Date.now()],
                );
            } else {
                this.run(
                    `DELETE FROM local_pinned_conversations WHERE owner_zalo_id = ? AND thread_id = ?`,
                    [ownerZaloId, threadId],
                );
            }
        } catch (err: any) {
            Logger.error(`[DB] setLocalPinnedConversation error: ${err.message}`);
        }
    }

    // ─── Employee Management ──────────────────────────────────────────────

    public getEmployees(): any[] {
        if (!this.initialized) return [];
        try {
            return this.query<any>(`SELECT * FROM employees ORDER BY created_at DESC`);
        } catch (err: any) {
            Logger.error(`[DB] getEmployees error: ${err.message}`);
            return [];
        }
    }

    public getEmployeeById(employeeId: string): any | undefined {
        if (!this.initialized) return undefined;
        try {
            return this.queryOne<any>(`SELECT * FROM employees WHERE employee_id = ?`, [employeeId]);
        } catch (err: any) {
            Logger.error(`[DB] getEmployeeById error: ${err.message}`);
            return undefined;
        }
    }

    public getEmployeeByUsername(username: string): any | undefined {
        if (!this.initialized) return undefined;
        try {
            return this.queryOne<any>(`SELECT * FROM employees WHERE username = ?`, [username]);
        } catch (err: any) {
            Logger.error(`[DB] getEmployeeByUsername error: ${err.message}`);
            return undefined;
        }
    }

    public createEmployee(employee: { employee_id: string; username: string; password_hash: string; display_name: string; avatar_url?: string; role?: string }): number {
        if (!this.initialized) return 0;
        try {
            const now = Date.now();
            return this.runInsert(
                `INSERT INTO employees (employee_id, username, password_hash, display_name, avatar_url, role, is_active, created_at, updated_at)
                 VALUES (?,?,?,?,?,?,1,?,?)`,
                [employee.employee_id, employee.username.toLowerCase().trim(), employee.password_hash, employee.display_name, employee.avatar_url || '', employee.role || 'employee', now, now]
            );
        } catch (err: any) {
            Logger.error(`[DB] createEmployee error: ${err.message}`);
            return 0;
        }
    }

    public updateEmployee(employeeId: string, updates: { display_name?: string; avatar_url?: string; password_hash?: string; is_active?: number; role?: string; group_id?: string | null }): void {
        if (!this.initialized) return;
        try {
            const sets: string[] = [];
            const params: any[] = [];
            if (updates.display_name !== undefined) { sets.push('display_name = ?'); params.push(updates.display_name); }
            if (updates.avatar_url !== undefined) { sets.push('avatar_url = ?'); params.push(updates.avatar_url); }
            if (updates.password_hash !== undefined) { sets.push('password_hash = ?'); params.push(updates.password_hash); }
            if (updates.is_active !== undefined) { sets.push('is_active = ?'); params.push(updates.is_active); }
            if (updates.role !== undefined) { sets.push('role = ?'); params.push(updates.role); }
            if (updates.group_id !== undefined) { sets.push('group_id = ?'); params.push(updates.group_id); }
            if (sets.length === 0) return;
            sets.push('updated_at = ?'); params.push(Date.now());
            params.push(employeeId);
            this.run(`UPDATE employees SET ${sets.join(', ')} WHERE employee_id = ?`, params);
        } catch (err: any) {
            Logger.error(`[DB] updateEmployee error: ${err.message}`);
        }
    }

    public deleteEmployee(employeeId: string): void {
        if (!this.initialized) return;
        try {
            const commit = this.beginWriteBatch();
            try {
                this.run(`DELETE FROM employee_permissions WHERE employee_id = ?`, [employeeId]);
                this.run(`DELETE FROM employee_account_access WHERE employee_id = ?`, [employeeId]);
                this.run(`DELETE FROM employee_sessions WHERE employee_id = ?`, [employeeId]);
                this.run(`DELETE FROM employees WHERE employee_id = ?`, [employeeId]);
            } finally { commit(); }
        } catch (err: any) {
            Logger.error(`[DB] deleteEmployee error: ${err.message}`);
        }
    }

    public updateEmployeeLastLogin(employeeId: string): void {
        if (!this.initialized) return;
        try {
            this.run(`UPDATE employees SET last_login = ? WHERE employee_id = ?`, [Date.now(), employeeId]);
        } catch (err: any) {
            Logger.error(`[DB] updateEmployeeLastLogin error: ${err.message}`);
        }
    }

    // ─── Employee Permissions ──────────────────────────────────────────

    public getEmployeePermissions(employeeId: string): Array<{ module: string; can_access: number }> {
        if (!this.initialized) return [];
        try {
            return this.query<any>(`SELECT module, can_access FROM employee_permissions WHERE employee_id = ?`, [employeeId]);
        } catch (err: any) {
            Logger.error(`[DB] getEmployeePermissions error: ${err.message}`);
            return [];
        }
    }

    public setEmployeePermissions(employeeId: string, permissions: Array<{ module: string; can_access: number }>): void {
        if (!this.initialized) return;
        try {
            const commit = this.beginWriteBatch();
            try {
                this.runNoSave(`DELETE FROM employee_permissions WHERE employee_id = ?`, [employeeId]);
                for (const perm of permissions) {
                    this.runNoSave(
                        `INSERT INTO employee_permissions (employee_id, module, can_access) VALUES (?,?,?)`,
                        [employeeId, perm.module, perm.can_access ? 1 : 0]
                    );
                }
            } finally { commit(); }
        } catch (err: any) {
            Logger.error(`[DB] setEmployeePermissions error: ${err.message}`);
        }
    }

    // ─── Employee Account Access ──────────────────────────────────────

    public getEmployeeAccountAccess(employeeId: string): string[] {
        if (!this.initialized) return [];
        try {
            return this.query<{ zalo_id: string }>(`SELECT zalo_id FROM employee_account_access WHERE employee_id = ?`, [employeeId]).map(r => r.zalo_id);
        } catch (err: any) {
            Logger.error(`[DB] getEmployeeAccountAccess error: ${err.message}`);
            return [];
        }
    }

    public setEmployeeAccountAccess(employeeId: string, zaloIds: string[]): void {
        if (!this.initialized) return;
        try {
            const commit = this.beginWriteBatch();
            try {
                this.runNoSave(`DELETE FROM employee_account_access WHERE employee_id = ?`, [employeeId]);
                for (const zaloId of zaloIds) {
                    this.runNoSave(
                        `INSERT INTO employee_account_access (employee_id, zalo_id) VALUES (?,?)`,
                        [employeeId, zaloId]
                    );
                }
            } finally { commit(); }
        } catch (err: any) {
            Logger.error(`[DB] setEmployeeAccountAccess error: ${err.message}`);
        }
    }

    public getEmployeesForAccount(zaloId: string): any[] {
        if (!this.initialized) return [];
        try {
            return this.query<any>(
                `SELECT e.* FROM employees e JOIN employee_account_access ea ON e.employee_id = ea.employee_id WHERE ea.zalo_id = ?`,
                [zaloId]
            );
        } catch (err: any) {
            Logger.error(`[DB] getEmployeesForAccount error: ${err.message}`);
            return [];
        }
    }

    // ─── Employee Message Log ──────────────────────────────────────────

    public logEmployeeAction(params: { employee_id: string; zalo_id: string; thread_id: string; thread_type?: number; msg_id?: string; action: string; metadata?: string }): number {
        if (!this.initialized) return 0;
        try {
            return this.runInsert(
                `INSERT INTO employee_message_log (employee_id, zalo_id, thread_id, thread_type, msg_id, action, metadata, timestamp)
                 VALUES (?,?,?,?,?,?,?,?)`,
                [params.employee_id, params.zalo_id, params.thread_id, params.thread_type || 0, params.msg_id || null, params.action, params.metadata || '{}', Date.now()]
            );
        } catch (err: any) {
            Logger.error(`[DB] logEmployeeAction error: ${err.message}`);
            return 0;
        }
    }

    /** Start a new employee session (returns session id) */
    public startEmployeeSession(employeeId: string, ipAddress: string, machineName?: string): number {
        if (!this.initialized) return 0;
        try {
            return this.runInsert(
                `INSERT INTO employee_sessions (employee_id, machine_name, ip_address, connected_at) VALUES (?,?,?,?)`,
                [employeeId, machineName || '', ipAddress || '', Date.now()]
            );
        } catch (err: any) {
            Logger.error(`[DB] startEmployeeSession error: ${err.message}`);
            return 0;
        }
    }

    /** End an employee session (set disconnected_at) */
    public endEmployeeSession(employeeId: string): void {
        if (!this.initialized) return;
        try {
            // Close all open sessions for this employee
            this.run(
                `UPDATE employee_sessions SET disconnected_at = ? WHERE employee_id = ? AND disconnected_at IS NULL`,
                [Date.now(), employeeId]
            );
        } catch (err: any) {
            Logger.error(`[DB] endEmployeeSession error: ${err.message}`);
        }
    }

    /**
     * @param zaloIds only activity on these accounts (Reports account filter); omitted = every account.
     *                Online hours come from login sessions, which are not per account, and ignore it.
     */
    public getEmployeeStats(employeeId: string, sinceTs?: number, untilTs?: number, zaloIds?: string[] | null): any {
        return this.runReadPlan(this.getEmployeeStatsPlan(employeeId, sinceTs, untilTs, zaloIds));
    }

    /** getEmployeeStats in the read worker. */
    public getEmployeeStatsAsync(...args: Parameters<DatabaseService['getEmployeeStats']>): Promise<ReturnType<DatabaseService['getEmployeeStats']>> {
        return this.runReadPlanAsync(this.getEmployeeStatsPlan(...args), 'heavy');
    }

    private *getEmployeeStatsPlan(employeeId: string, sinceTs?: number, untilTs?: number, zaloIds?: string[] | null): ReadPlan<any> {
        if (!this.initialized) return {};
        const stats = yield* this.employeeStatsPlan(sinceTs || 0, untilTs || Date.now(), zaloIds, employeeId);
        return stats.get(employeeId) || { messages_sent: 0, conversations_handled: 0, avg_response_time_ms: 0, total_online_hours: 0 };
    }

    /**
     * Figures of every employee (or of one) in a period: one pass over the activity log + one over the login sessions. Reading them employee by
     * employee went through the same rows three times for each person.
     */
    private *employeeStatsPlan(since: number, until: number, zaloIds: string[] | null | undefined, employeeId?: string): ReadPlan<Map<string, {
        messages_sent: number; conversations_handled: number; avg_response_time_ms: number; total_online_hours: number;
    }>> {
        const acc = employeeLogAccountFilter(zaloIds);
        const one = employeeId === undefined ? { sql: '', params: [] as string[] } : { sql: ' AND employee_id = ?', params: [employeeId] };
        const log: any[] = yield readAll(
            `SELECT employee_id, SUM(action = 'sent') AS sent, COUNT(DISTINCT thread_id) AS threads,
                    AVG(CASE WHEN action = 'replied' THEN CAST(json_extract(metadata, '$.response_time_ms') AS REAL) END) AS avg_ms
             FROM employee_message_log WHERE timestamp >= ? AND timestamp <= ?${acc.sql}${one.sql} GROUP BY employee_id`,
            [since, until, ...acc.params, ...one.params],
        );
        // Include sessions that OVERLAP with the [since, until] window (not just sessions that started within the window)
        const sessions: any[] = yield readAll(
            `SELECT employee_id, connected_at, disconnected_at FROM employee_sessions
             WHERE connected_at <= ? AND (disconnected_at >= ? OR disconnected_at IS NULL)${employeeId === undefined ? '' : ' AND employee_id = ?'}`,
            [until, since, ...one.params],
        );
        const onlineMs = new Map<string, number>();
        const now = Date.now();
        for (const s of sessions) {
            const ms = Math.min(s.disconnected_at || now, until) - Math.max(s.connected_at, since);
            if (ms > 0) onlineMs.set(s.employee_id, (onlineMs.get(s.employee_id) || 0) + ms);
        }
        const logOf = new Map(log.map((row) => [row.employee_id as string, row]));
        return new Map([...new Set([...logOf.keys(), ...onlineMs.keys()])].map((id) => [id, {
            messages_sent: Number(logOf.get(id)?.sent) || 0,
            conversations_handled: Number(logOf.get(id)?.threads) || 0,
            avg_response_time_ms: Number(logOf.get(id)?.avg_ms) || 0,
            total_online_hours: Math.round(((onlineMs.get(id) || 0) / 3600000) * 10) / 10,
        }]));
    }

    public getEmployeeSessions(employeeId: string, limit: number = 50): any[] {
        return this.runReadPlan(this.getEmployeeSessionsPlan(employeeId, limit));
    }

    /** getEmployeeSessions in the read worker. */
    public getEmployeeSessionsAsync(...args: Parameters<DatabaseService['getEmployeeSessions']>): Promise<ReturnType<DatabaseService['getEmployeeSessions']>> {
        return this.runReadPlanAsync(this.getEmployeeSessionsPlan(...args), 'heavy');
    }

    private *getEmployeeSessionsPlan(employeeId: string, limit: number = 50): ReadPlan<any[]> {
        if (!this.initialized) return [];
        return yield readAll(`SELECT * FROM employee_sessions WHERE employee_id = ? ORDER BY connected_at DESC LIMIT ?`, [employeeId, limit]);
    }

    // ─── Employee Groups ──────────────────────────────────────────────

    public getEmployeeGroups(): any[] {
        if (!this.initialized) return [];
        try {
            return this.query<any>(`SELECT * FROM employee_groups ORDER BY sort_order ASC, created_at ASC`);
        } catch (err: any) {
            Logger.error(`[DB] getEmployeeGroups error: ${err.message}`);
            return [];
        }
    }

    public createEmployeeGroup(params: { group_id: string; name: string; color?: string }): void {
        if (!this.initialized) return;
        try {
            this.run(
                `INSERT INTO employee_groups (group_id, name, color, sort_order, created_at) VALUES (?,?,?,?,?)`,
                [params.group_id, params.name, params.color || '', 0, Date.now()]
            );
        } catch (err: any) {
            Logger.error(`[DB] createEmployeeGroup error: ${err.message}`);
        }
    }

    public updateEmployeeGroup(groupId: string, updates: { name?: string; color?: string; sort_order?: number }): void {
        if (!this.initialized) return;
        try {
            const sets: string[] = [];
            const params: any[] = [];
            if (updates.name !== undefined) { sets.push('name = ?'); params.push(updates.name); }
            if (updates.color !== undefined) { sets.push('color = ?'); params.push(updates.color); }
            if (updates.sort_order !== undefined) { sets.push('sort_order = ?'); params.push(updates.sort_order); }
            if (sets.length === 0) return;
            params.push(groupId);
            this.run(`UPDATE employee_groups SET ${sets.join(', ')} WHERE group_id = ?`, params);
        } catch (err: any) {
            Logger.error(`[DB] updateEmployeeGroup error: ${err.message}`);
        }
    }

    public deleteEmployeeGroup(groupId: string): void {
        if (!this.initialized) return;
        try {
            // Unset group_id for employees in this group
            this.run(`UPDATE employees SET group_id = NULL WHERE group_id = ?`, [groupId]);
            this.run(`DELETE FROM employee_groups WHERE group_id = ?`, [groupId]);
        } catch (err: any) {
            Logger.error(`[DB] deleteEmployeeGroup error: ${err.message}`);
        }
    }

    // ─── Employee Analytics (Advanced) ──────────────────────────────

    /**
     * Get message volume per employee per day (for timeline charts)
     * @param zaloIds only activity on these accounts; omitted = every account.
     */
    public getEmployeeMessageTimeline(sinceTs: number, untilTs: number, zaloIds?: string[] | null): any[] {
        return this.runReadPlan(this.getEmployeeMessageTimelinePlan(sinceTs, untilTs, zaloIds));
    }

    /** getEmployeeMessageTimeline in the read worker. */
    public getEmployeeMessageTimelineAsync(...args: Parameters<DatabaseService['getEmployeeMessageTimeline']>): Promise<ReturnType<DatabaseService['getEmployeeMessageTimeline']>> {
        return this.runReadPlanAsync(this.getEmployeeMessageTimelinePlan(...args), 'heavy');
    }

    private *getEmployeeMessageTimelinePlan(sinceTs: number, untilTs: number, zaloIds?: string[] | null): ReadPlan<any[]> {
        if (!this.initialized) return [];
        const acc = employeeLogAccountFilter(zaloIds);
        // day_index = local calendar days since the day of sinceTs
        // (EmployeeAnalyticsTab labels it with addLocalDays(sinceTs, day_index)).
        return yield readAll(
            `SELECT
                employee_id,
                CAST(julianday(${sqlLocalDay('timestamp')}) - julianday(?) AS INTEGER) as day_index,
                COUNT(*) as count,
                SUM(CASE WHEN action = 'sent' THEN 1 ELSE 0 END) as sent,
                SUM(CASE WHEN action = 'received' THEN 1 ELSE 0 END) as received
             FROM employee_message_log
             WHERE timestamp >= ? AND timestamp <= ?${acc.sql}
             GROUP BY employee_id, day_index
             ORDER BY day_index ASC`,
            [localDayKey(sinceTs), sinceTs, untilTs, ...acc.params]
        );
    }

    /**
     * Get online hours breakdown per employee per day
     */
    public getEmployeeOnlineTimeline(sinceTs: number, untilTs: number): any[] {
        return this.runReadPlan(this.getEmployeeOnlineTimelinePlan(sinceTs, untilTs));
    }

    /** getEmployeeOnlineTimeline in the read worker. */
    public getEmployeeOnlineTimelineAsync(...args: Parameters<DatabaseService['getEmployeeOnlineTimeline']>): Promise<ReturnType<DatabaseService['getEmployeeOnlineTimeline']>> {
        return this.runReadPlanAsync(this.getEmployeeOnlineTimelinePlan(...args), 'heavy');
    }

    private *getEmployeeOnlineTimelinePlan(sinceTs: number, untilTs: number): ReadPlan<any[]> {
        if (!this.initialized) return [];
        try {
            const sessions: any[] = yield readAll(
                `SELECT es.employee_id, es.connected_at, es.disconnected_at
                 FROM employee_sessions es
                 WHERE es.connected_at <= ? AND (es.disconnected_at >= ? OR es.disconnected_at IS NULL)
                 ORDER BY es.connected_at ASC`,
                [untilTs, sinceTs]
            );

            // Build per-employee per-day hours (day 0 = the local calendar day of sinceTs)
            const result: any[] = [];
            const map = new Map<string, Map<number, number>>(); // employeeId -> dayIndex -> ms

            for (const s of sessions) {
                const start = Math.max(s.connected_at, sinceTs);
                const end = Math.min(s.disconnected_at || Date.now(), untilTs);
                if (end <= start) continue;

                if (!map.has(s.employee_id)) map.set(s.employee_id, new Map());
                const empMap = map.get(s.employee_id)!;

                // Split at local midnights
                let cursor = start;
                while (cursor < end) {
                    const dayIdx = localDayDiff(sinceTs, cursor);
                    const segmentEnd = Math.min(end, addLocalDays(cursor, 1));
                    empMap.set(dayIdx, (empMap.get(dayIdx) || 0) + (segmentEnd - cursor));
                    cursor = segmentEnd;
                }
            }

            for (const [employee_id, dayMap] of map) {
                for (const [day_index, ms] of dayMap) {
                    result.push({
                        employee_id,
                        day_index,
                        online_hours: Math.round((ms / 3600000) * 10) / 10,
                    });
                }
            }
            return result;
        } catch (err: any) {
            Logger.error(`[DB] getEmployeeOnlineTimeline error: ${err.message}`);
            return [];
        }
    }

    /**
     * Get response time distribution for all employees (buckets: <1m, 1-5m, 5-15m, 15-30m, 30-60m, 1-4h, 4-24h, >24h)
     * @param zaloIds only replies on these accounts; omitted = every account.
     */
    public getEmployeeResponseDistribution(sinceTs: number, untilTs: number, zaloIds?: string[] | null): any[] {
        return this.runReadPlan(this.getEmployeeResponseDistributionPlan(sinceTs, untilTs, zaloIds));
    }

    /** getEmployeeResponseDistribution in the read worker. */
    public getEmployeeResponseDistributionAsync(...args: Parameters<DatabaseService['getEmployeeResponseDistribution']>): Promise<ReturnType<DatabaseService['getEmployeeResponseDistribution']>> {
        return this.runReadPlanAsync(this.getEmployeeResponseDistributionPlan(...args), 'heavy');
    }

    private *getEmployeeResponseDistributionPlan(sinceTs: number, untilTs: number, zaloIds?: string[] | null): ReadPlan<any[]> {
        if (!this.initialized) return [];
        const acc = employeeLogAccountFilter(zaloIds);
        const buckets = ['<1m', '1-5m', '5-15m', '15-30m', '30-60m', '1-4h', '4-24h', '>24h'];
        // Counted in SQL: a busy team has hundreds of thousands of replies in a period, only the counts leave the read worker
        const rows: any[] = yield readAll(
            `SELECT employee_id,
                CASE WHEN rt < 60000 THEN 0 WHEN rt < 300000 THEN 1 WHEN rt < 900000 THEN 2 WHEN rt < 1800000 THEN 3
                     WHEN rt < 3600000 THEN 4 WHEN rt < 14400000 THEN 5 WHEN rt < 86400000 THEN 6 ELSE 7 END AS bucket,
                COUNT(*) AS count
             FROM (SELECT employee_id, CAST(json_extract(metadata, '$.response_time_ms') AS REAL) AS rt
                   FROM employee_message_log
                   WHERE action = 'replied' AND timestamp >= ? AND timestamp <= ?${acc.sql})
             WHERE rt IS NOT NULL
             GROUP BY employee_id, bucket
             ORDER BY employee_id, bucket`,
            [sinceTs, untilTs, ...acc.params]
        );
        return rows.map((row) => ({ employee_id: row.employee_id, bucket: buckets[Number(row.bucket)], count: Number(row.count) }));
    }

    /**
     * Get hourly activity pattern for employees (which hours they are most active)
     * @param zaloIds only activity on these accounts; omitted = every account.
     */
    public getEmployeeHourlyActivity(sinceTs: number, untilTs: number, zaloIds?: string[] | null): any[] {
        return this.runReadPlan(this.getEmployeeHourlyActivityPlan(sinceTs, untilTs, zaloIds));
    }

    /** getEmployeeHourlyActivity in the read worker. */
    public getEmployeeHourlyActivityAsync(...args: Parameters<DatabaseService['getEmployeeHourlyActivity']>): Promise<ReturnType<DatabaseService['getEmployeeHourlyActivity']>> {
        return this.runReadPlanAsync(this.getEmployeeHourlyActivityPlan(...args), 'heavy');
    }

    private *getEmployeeHourlyActivityPlan(sinceTs: number, untilTs: number, zaloIds?: string[] | null): ReadPlan<any[]> {
        if (!this.initialized) return [];
        const acc = employeeLogAccountFilter(zaloIds);
        return yield readAll(
            `SELECT
                employee_id,
                CAST(strftime('%H', timestamp / 1000, 'unixepoch', 'localtime') AS INTEGER) as hour,
                COUNT(*) as count
             FROM employee_message_log
             WHERE timestamp >= ? AND timestamp <= ?${acc.sql}
             GROUP BY employee_id, hour
             ORDER BY hour ASC`,
            [sinceTs, untilTs, ...acc.params]
        );
    }

    /**
     * Comprehensive all-employees comparison for a date range
     * @param zaloIds only activity on these accounts (online hours stay per session); omitted = every account.
     */
    public getEmployeeComparison(sinceTs: number, untilTs: number, zaloIds?: string[] | null): any[] {
        return this.runReadPlan(this.getEmployeeComparisonPlan(sinceTs, untilTs, zaloIds));
    }

    /** getEmployeeComparison in the read worker. */
    public getEmployeeComparisonAsync(...args: Parameters<DatabaseService['getEmployeeComparison']>): Promise<ReturnType<DatabaseService['getEmployeeComparison']>> {
        return this.runReadPlanAsync(this.getEmployeeComparisonPlan(...args), 'heavy');
    }

    private *getEmployeeComparisonPlan(sinceTs: number, untilTs: number, zaloIds?: string[] | null): ReadPlan<any[]> {
        if (!this.initialized) return [];
        const employees: any[] = yield readAll(
            `SELECT employee_id, display_name, avatar_url, role, is_active, group_id FROM employees ORDER BY display_name ASC`
        );
        if (employees.length === 0) return [];
        const statsOf = yield* this.employeeStatsPlan(sinceTs || 0, untilTs || Date.now(), zaloIds);
        return employees.map((emp: any) => {
            const stats = statsOf.get(emp.employee_id);
            return {
                employee_id: emp.employee_id,
                display_name: emp.display_name,
                avatar_url: emp.avatar_url || '',
                role: emp.role,
                is_active: emp.is_active,
                group_id: emp.group_id,
                messages_sent: stats?.messages_sent || 0,
                conversations_handled: stats?.conversations_handled || 0,
                avg_response_time_ms: stats?.avg_response_time_ms || 0,
                total_online_hours: stats?.total_online_hours || 0,
            };
        });
    }

    // ─── Facebook Integration Methods ────────────────────────────────────────────

    // ── FB Accounts ──

    public saveFBAccount(account: {
        id: string; facebook_id: string; name: string; avatar_url: string;
        cookie_encrypted: string; session_data: string; status: string;
    }): void {
        const now = Date.now();
        this.run(`
            INSERT INTO fb_accounts (id, facebook_id, name, avatar_url, cookie_encrypted, session_data, status, last_cookie_check, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              facebook_id = excluded.facebook_id, name = excluded.name, avatar_url = excluded.avatar_url,
              cookie_encrypted = excluded.cookie_encrypted, session_data = excluded.session_data,
              status = excluded.status, updated_at = excluded.updated_at
        `, [account.id, account.facebook_id, account.name, account.avatar_url,
            account.cookie_encrypted, account.session_data, account.status, now, now, now]);
    }

    public getFBAccounts(): any[] {
        return this.query<any>(`SELECT * FROM fb_accounts ORDER BY created_at ASC`);
    }

    public getFBAccount(id: string): any | undefined {
        return this.queryOne<any>(`SELECT * FROM fb_accounts WHERE id = ?`, [id]);
    }

    public getFBAccountByFacebookId(facebookId: string): any | undefined {
        return this.queryOne<any>(`SELECT * FROM fb_accounts WHERE facebook_id = ?`, [facebookId]);
    }

    public updateFBAccountStatus(id: string, status: string): void {
        this.run(`UPDATE fb_accounts SET status = ?, updated_at = ? WHERE id = ?`, [status, Date.now(), id]);
    }

    public updateFBAccountSession(id: string, sessionData: string): void {
        this.run(`UPDATE fb_accounts SET session_data = ?, last_cookie_check = ?, updated_at = ? WHERE id = ?`,
            [sessionData, Date.now(), Date.now(), id]);
    }

    public updateFBAccountProfile(id: string, name: string, avatarUrl: string, facebookId: string): void {
        this.run(`UPDATE fb_accounts SET name = ?, avatar_url = ?, facebook_id = ?, updated_at = ? WHERE id = ?`,
            [name, avatarUrl, facebookId, Date.now(), id]);
    }

    /**
     * Removes a Facebook account but KEEPS its data (as Zalo / Telegram do): only deletes the login session of the fb_accounts row:
     * the raw cookie (cookie_encrypted) and session_data. Reconnecting (reconnectAllFBAccounts, getFBServiceOrReconnect) uses the
     * raw cookie as a fallback, so if a cookie is still there, the removed account reconnects by itself. The fb_accounts row stays: conversations /
     * messages / CRM contacts are linked by the internal ID, and logging in again to the same account, _addFBAccountCommon (finds by
     * facebook_id) reuses that ID. To delete everything: deleteAccountData (Settings → Accounts → "Xoá tất cả dữ liệu" (Delete all data)).
     */
    public clearFBAccountSession(id: string): void {
        this.run(`UPDATE fb_accounts SET cookie_encrypted = '', session_data = '', status = 'disconnected', updated_at = ? WHERE id = ?`,
            [Date.now(), id]);
    }

    // ── FB Threads ──

    public saveFBThread(thread: {
        id: string; account_id: string; name: string; type: string;
        emoji?: string; participant_count: number; last_message_preview?: string;
        last_message_at?: number; unread_count: number; is_muted: number;
        is_e2ee?: number;
        metadata?: Record<string, any>;
    }, options?: { preserveUnread?: boolean }): void {
        const now = Date.now();
        const metadata = thread.metadata && Object.keys(thread.metadata).length > 0
            ? JSON.stringify(thread.metadata)
            : null;
        this.run(`
            INSERT INTO fb_threads (id, account_id, name, type, emoji, participant_count,
                last_message_preview, last_message_at, unread_count, is_muted, is_e2ee, metadata, synced_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              name = CASE WHEN excluded.name != '' THEN excluded.name ELSE fb_threads.name END,
              type = excluded.type, emoji = excluded.emoji,
              participant_count = excluded.participant_count,
              last_message_preview = excluded.last_message_preview,
              last_message_at = excluded.last_message_at,
              unread_count = ${options?.preserveUnread ? 'fb_threads.unread_count' : 'excluded.unread_count'},
              is_muted = ${options?.preserveUnread ? 'fb_threads.is_muted' : 'excluded.is_muted'},
              is_e2ee = CASE WHEN excluded.is_e2ee = 1 THEN 1 ELSE fb_threads.is_e2ee END,
              metadata = CASE WHEN excluded.metadata IS NOT NULL AND excluded.metadata != '' THEN excluded.metadata ELSE fb_threads.metadata END,
              synced_at = excluded.synced_at
        `, [thread.id, thread.account_id, thread.name, thread.type, thread.emoji || null,
            thread.participant_count, thread.last_message_preview || null,
            thread.last_message_at || null, thread.unread_count, thread.is_muted,
            thread.is_e2ee ?? 0, metadata, now]);
    }

    /**
     * Mark the thread as E2EE-encrypted. With `kind` (the caller knows the thread type) a missing thread row is created:
     * an encrypted 1:1 often has no row, and the flag would be lost after a restart.
     */
    public markFBThreadE2EE(threadId: string, accountId: string, kind?: 'user' | 'group'): void {
        if (kind && /^\d+$/.test(String(threadId || ''))) {
            this.run(`INSERT OR IGNORE INTO fb_threads (id, account_id, name, type, unread_count, is_e2ee) VALUES (?, ?, '', ?, 0, 1)`,
                [threadId, accountId, kind]);
        }
        this.run(`UPDATE fb_threads SET is_e2ee = 1 WHERE id = ? AND account_id = ?`, [threadId, accountId]);
    }

    /** Facebook thread keys of encrypted chats (bridge hybridThreads): saved on the chat's thread row, which is an encrypted chat. */
    public saveFBHybridThreads(accountId: string, links: Array<{ threadKey: string; threadId: string; isGroup?: boolean }>): number {
        if (!this.initialized) return 0;
        let saved = 0;
        const commit = this.beginWriteBatch();
        try {
            for (const link of links || []) {
                const threadId = String(link?.threadId || '');
                const threadKey = String(link?.threadKey || '');
                if (!/^\d+$/.test(threadId) || !/^\d+$/.test(threadKey) || threadId === threadKey) continue;
                this.markFBThreadE2EE(threadId, accountId, link.isGroup ? 'group' : 'user');
                this.run(`UPDATE fb_threads SET fb_thread_key = ? WHERE id = ? AND account_id = ?`, [threadKey, threadId, accountId]);
                saved++;
            }
        } finally { commit(); }
        return saved;
    }

    /** Saved Facebook thread keys of encrypted chats, given back to the bridge after it starts. */
    public getFBHybridThreads(accountId: string): Array<{ threadKey: string; threadId: string; isGroup: boolean }> {
        return this.runReadPlan(this.getFBHybridThreadsPlan(accountId));
    }

    /** getFBHybridThreads in the read worker. */
    public getFBHybridThreadsAsync(...args: Parameters<DatabaseService['getFBHybridThreads']>): Promise<ReturnType<DatabaseService['getFBHybridThreads']>> {
        return this.runReadPlanAsync(this.getFBHybridThreadsPlan(...args), 'heavy');
    }

    private *getFBHybridThreadsPlan(accountId: string): ReadPlan<ReturnType<DatabaseService['getFBHybridThreads']>> {
        if (!this.initialized) return [];
        const rows: Array<{ id: string; fb_thread_key: string; type: string }> = yield readAll(
            `SELECT id, fb_thread_key, type FROM fb_threads WHERE account_id = ? AND fb_thread_key IS NOT NULL AND fb_thread_key != ''`,
            [accountId],
        );
        return rows.map(r => ({ threadKey: String(r.fb_thread_key), threadId: String(r.id), isGroup: r.type === 'group' }));
    }

    /**
     * Messenger conversation read on another device (phone, Messenger web) up to `readUpToMs`: the unread count becomes the
     * received messages newer than that (among the newest 200), never more than before; 0 also clears the @ flag and marks
     * the newest received messages read. Returns the new count only when it changed (like Zalo's applyZaloClearUnread).
     */
    public applyFBReadElsewhere(ownerId: string, threadId: string, readUpToMs: number): { unread?: number; mentionCleared: boolean } {
        const result: { unread?: number; mentionCleared: boolean } = { mentionCleared: false };
        if (!this.initialized || !/^\d+$/.test(String(threadId || ''))) return result;
        const contact = this.queryOne<{ unread_count: number | null; has_mention: number | null }>(
            `SELECT unread_count, has_mention FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`,
            [ownerId, threadId]);
        if (!contact) return result;
        const current = Math.max(0, Number(contact.unread_count || 0));
        let remaining = 0;
        if (readUpToMs > 0) {
            const row = this.queryOne<{ n: number }>(
                `SELECT COUNT(*) AS n FROM (
                   SELECT is_sent, msg_type FROM messages
                   WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook' AND timestamp > ? ORDER BY timestamp DESC LIMIT 200
                 ) WHERE is_sent = 0 AND COALESCE(msg_type, '') NOT IN ('system', 'recalled')`,
                [ownerId, threadId, readUpToMs]);
            remaining = Math.max(0, Number(row?.n || 0));
        }
        const unread = Math.min(current, remaining);
        const clearMention = unread === 0 && Number(contact.has_mention || 0) !== 0;
        if (unread === current && !clearMention) return result;
        this.run(`UPDATE contacts SET unread_count = ?${clearMention ? ', has_mention = 0' : ''}
                  WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`, [unread, ownerId, threadId]);
        this.run(`UPDATE fb_threads SET unread_count = ? WHERE id = ? AND account_id IN (SELECT id FROM fb_accounts WHERE facebook_id = ?)`,
            [unread, threadId, ownerId]);
        if (unread === 0) {
            this.run(`UPDATE messages SET status = 'read'
                      WHERE id IN (SELECT id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook'
                                   ORDER BY timestamp DESC LIMIT ?)
                        AND is_sent = 0 AND COALESCE(status, '') != 'read'`, [ownerId, threadId, Math.min(MARK_READ_SCOPE, current + MARK_READ_MARGIN)]);
        }
        if (unread !== current) result.unread = unread;
        result.mentionCleared = clearMention;
        return result;
    }

    /**
     * Catch-up of missed Messenger messages (FacebookHistorySyncService): the conversation's unread count becomes Facebook's
     * (`serverUnread`; read on another device meanwhile → 0) or grows by the new messages from other people (`addUnread`, when
     * Facebook gave no count). 0 also clears the @ flag and marks the newest received messages read, like applyFBReadElsewhere;
     * a conversation marked unread keeps at least 1 (trigger). `asOfMs`: the moment Facebook's count is from; a received message
     * stored after it (came live meanwhile, already counted) keeps the stored count. Returns the new count when it changed.
     */
    public applyFBCatchUpUnread(
        ownerId: string,
        accountId: string,
        threadId: string,
        change: { serverUnread?: number; addUnread?: number; asOfMs?: number },
    ): number | undefined {
        if (!this.initialized || !/^\d+$/.test(String(threadId || ''))) return undefined;
        const contact = this.queryOne<{ unread_count: number | null; has_mention: number | null }>(
            `SELECT unread_count, has_mention FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`,
            [ownerId, threadId]);
        if (!contact) return undefined;
        if (change.serverUnread !== undefined && Number(change.asOfMs) > 0) {
            const newer = this.queryOne<{ found: number }>(
                `SELECT 1 AS found FROM messages
                 WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook' AND is_sent = 0 AND timestamp > ? LIMIT 1`,
                [ownerId, threadId, Number(change.asOfMs)]);
            if (newer) return undefined;
        }
        const current = Math.max(0, Number(contact.unread_count || 0));
        const server = Number(change.serverUnread);
        const next = change.serverUnread !== undefined && Number.isFinite(server)
            ? Math.max(0, Math.floor(server))
            : current + Math.max(0, Math.floor(Number(change.addUnread) || 0));
        const clearMention = next === 0 && Number(contact.has_mention || 0) !== 0;
        if (next === current && !clearMention) return undefined;
        this.run(`UPDATE contacts SET unread_count = ?${clearMention ? ', has_mention = 0' : ''}
                  WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`, [next, ownerId, threadId]);
        this.run(`UPDATE fb_threads SET unread_count = ? WHERE id = ? AND account_id = ?`, [next, threadId, accountId]);
        if (next === 0 && current > 0) {
            this.run(`UPDATE messages SET status = 'read'
                      WHERE id IN (SELECT id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook'
                                   ORDER BY timestamp DESC LIMIT ?)
                        AND is_sent = 0 AND COALESCE(status, '') != 'read'`, [ownerId, threadId, Math.min(MARK_READ_SCOPE, current + MARK_READ_MARGIN)]);
        }
        return next;
    }

    /**
     * Block state Messenger sent with its contact rows. Blocked people get "blocked"; people sent as not blocked lose a
     * stored "blocked" (other reasons stay). Returns the conversations whose state changed.
     */
    public applyFBContactBlocks(ownerId: string, blocked: string[], unblocked: string[]): Array<{ threadId: string; reason: string }> {
        const changed: Array<{ threadId: string; reason: string }> = [];
        if (!this.initialized) return changed;
        for (const id of blocked || []) {
            if (this.setFBCannotReply(ownerId, String(id), 'blocked')) changed.push({ threadId: String(id), reason: 'blocked' });
        }
        const clear = (unblocked || []).map(String).filter(id => /^\d+$/.test(id));
        for (let i = 0; i < clear.length; i += 200) {
            const chunk = clear.slice(i, i + 200);
            const marks = chunk.map(() => '?').join(',');
            const rows = this.query<{ contact_id: string }>(
                `SELECT contact_id FROM contacts WHERE owner_zalo_id = ? AND channel = 'facebook' AND fb_cannot_reply = 'blocked'
                 AND contact_id IN (${marks})`, [ownerId, ...chunk]);
            for (const row of rows) {
                if (this.setFBCannotReply(ownerId, String(row.contact_id), '')) changed.push({ threadId: String(row.contact_id), reason: '' });
            }
        }
        return changed;
    }

    /**
     * A Messenger group moved to end-to-end encryption continues in a new (encrypted) thread: its local history, members,
     * name and picture move to the new thread, which shows it like Messenger does; the old conversation row goes away
     * (its messages are not deleted, they now belong to the new one). Returns how many messages moved.
     */
    public mergeFBGroupIntoEncrypted(accountId: string, ownerId: string, openThreadId: string, encryptedThreadId: string): number {
        if (!this.initialized || !/^\d+$/.test(openThreadId) || !/^\d+$/.test(encryptedThreadId) || openThreadId === encryptedThreadId) return 0;
        const old = this.queryOne<{ display_name?: string; avatar_url?: string; last_message?: string; last_message_time?: number }>(
            `SELECT display_name, avatar_url, last_message, last_message_time FROM contacts
             WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`, [ownerId, openThreadId]);
        const moved = this.queryOne<{ n: number }>(
            `SELECT COUNT(*) AS n FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook'`,
            [ownerId, openThreadId]);
        const count = Number(moved?.n || 0);
        if (!old && !count) return 0;
        this.run(`INSERT OR IGNORE INTO fb_threads (id, account_id, name, type, unread_count, is_e2ee) VALUES (?, ?, '', 'group', 0, 1)`,
            [encryptedThreadId, accountId]);
        this.run(`UPDATE messages SET thread_id = ? WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook'`,
            [encryptedThreadId, ownerId, openThreadId]);
        this.run(`UPDATE fb_messages SET thread_id = ? WHERE account_id = ? AND thread_id = ?`, [encryptedThreadId, accountId, openThreadId]);
        this.run(`INSERT OR IGNORE INTO page_group_member (owner_zalo_id, group_id, member_id, display_name, avatar, role)
                  SELECT owner_zalo_id, ?, member_id, display_name, avatar, role FROM page_group_member
                  WHERE owner_zalo_id = ? AND group_id = ?`, [encryptedThreadId, ownerId, openThreadId]);
        const exists = this.queryOne<{ found: number }>(
            `SELECT 1 AS found FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`, [ownerId, encryptedThreadId]);
        if (exists) {
            this.run(`UPDATE contacts SET
                        display_name = CASE WHEN COALESCE(display_name, '') IN ('', contact_id) THEN ? ELSE display_name END,
                        avatar_url = CASE WHEN COALESCE(avatar_url, '') = '' THEN ? ELSE avatar_url END
                      WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`,
                [old?.display_name || '', old?.avatar_url || '', ownerId, encryptedThreadId]);
        } else if (old) {
            this.run(`INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, is_friend, contact_type, unread_count,
                        last_message, last_message_time, channel)
                      VALUES (?, ?, ?, ?, 0, 'group', 0, ?, ?, 'facebook')`,
                [ownerId, encryptedThreadId, old.display_name || '', old.avatar_url || '', old.last_message || '', Number(old.last_message_time) || 0]);
        }
        this.run(`DELETE FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`, [ownerId, openThreadId]);
        try {
            const row = this.queryOne<{ metadata?: string }>(`SELECT metadata FROM fb_threads WHERE id = ? AND account_id = ?`, [encryptedThreadId, accountId]);
            let meta: Record<string, unknown> = {};
            try { meta = JSON.parse(row?.metadata || '{}') || {}; } catch { meta = {}; }
            meta.open_thread_id = openThreadId;
            this.run(`UPDATE fb_threads SET metadata = ? WHERE id = ? AND account_id = ?`, [JSON.stringify(meta), encryptedThreadId, accountId]);
        } catch { /* link kept for history paging only */ }
        Logger.log(`[DB] Facebook group ${openThreadId} moved to encrypted thread ${encryptedThreadId}: ${count} messages`);
        return count;
    }

    /** The ordinary thread an encrypted group continues (set by mergeFBGroupIntoEncrypted), '' when none. */
    public getFBOpenThreadId(accountId: string, threadId: string): string {
        try {
            const row = this.queryOne<{ metadata?: string }>(`SELECT metadata FROM fb_threads WHERE id = ? AND account_id = ?`, [threadId, accountId]);
            const id = String(JSON.parse(row?.metadata || '{}')?.open_thread_id || '');
            return /^\d+$/.test(id) ? id : '';
        } catch {
            return '';
        }
    }

    /** Why Messenger does not let the account reply in a conversation ('' = it can). True when it changed. */
    public setFBCannotReply(ownerId: string, threadId: string, reason: string): boolean {
        if (!this.initialized || !/^\d+$/.test(String(threadId || ''))) return false;
        const next = String(reason || '').trim().slice(0, 64);
        const row = this.queryOne<{ fb_cannot_reply?: string | null }>(
            `SELECT fb_cannot_reply FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`, [ownerId, threadId]);
        if (!row || String(row.fb_cannot_reply || '') === next) return false;
        this.run(`UPDATE contacts SET fb_cannot_reply = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`, [next, ownerId, threadId]);
        return true;
    }

    /** Disappearing-message timer (ms) of an encrypted Messenger chat; 0 = off. True when it changed. */
    public setFBDisappearingTtl(ownerId: string, threadId: string, ttlMs: number): boolean {
        if (!this.initialized || !/^\d+$/.test(String(threadId || ''))) return false;
        const next = Math.max(0, Math.round(Number(ttlMs) || 0));
        const row = this.queryOne<{ fb_disappearing_ttl?: number | null }>(
            `SELECT fb_disappearing_ttl FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`, [ownerId, threadId]);
        if (!row || (Number(row.fb_disappearing_ttl) || 0) === next) return false;
        this.run(`UPDATE contacts SET fb_disappearing_ttl = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`, [next, ownerId, threadId]);
        return true;
    }

    /** Encrypted Messenger chats with a disappearing timer: thread id, timer (ms) and whether it is a group. */
    public getFBDisappearingTimers(ownerId: string): Array<{ threadId: string; ttl: number; isGroup: boolean }> {
        if (!this.initialized) return [];
        try {
            return this.query<{ contact_id: string; fb_disappearing_ttl: number; contact_type: string }>(
                `SELECT contact_id, fb_disappearing_ttl, contact_type FROM contacts
                 WHERE owner_zalo_id = ? AND channel = 'facebook' AND fb_disappearing_ttl > 0`,
                [ownerId],
            ).map(r => ({ threadId: String(r.contact_id), ttl: Number(r.fb_disappearing_ttl) || 0, isGroup: r.contact_type === 'group' }));
        } catch {
            return [];
        }
    }

    /** A 1:1 that went through the normal (not encrypted) way: no longer an encrypted chat. */
    public unmarkFBThreadE2EE(threadId: string, accountId: string): void {
        this.run(`UPDATE fb_threads SET is_e2ee = 0 WHERE id = ? AND account_id = ? AND is_e2ee = 1`, [threadId, accountId]);
    }

    /** Get the list of E2EE-encrypted thread IDs of the account */
    public getE2EEThreadIds(accountId: string): string[] {
        return this.runReadPlan(this.getE2EEThreadIdsPlan(accountId));
    }

    /** getE2EEThreadIds in the read worker. */
    public getE2EEThreadIdsAsync(...args: Parameters<DatabaseService['getE2EEThreadIds']>): Promise<ReturnType<DatabaseService['getE2EEThreadIds']>> {
        return this.runReadPlanAsync(this.getE2EEThreadIdsPlan(...args), 'heavy');
    }

    private *getE2EEThreadIdsPlan(accountId: string): ReadPlan<string[]> {
        const rows: Array<{ id: string }> = yield readAll(`SELECT id FROM fb_threads WHERE account_id = ? AND is_e2ee = 1`, [accountId]);
        return rows.map(r => r.id);
    }

    /**
     * Save Facebook threads. Bridge history has no read-state field, so it may
     * refresh names/messages but must preserve local unread state until the
     * GraphQL inbox returns an authoritative count.
     */
    public saveFBThreads(accountId: string, threads: any[], options?: { preserveUnread?: boolean }): void {
        // Resolve facebook_id (numeric UID) for unified contacts table
        // accountId here is internal UUID, but contacts.owner_zalo_id uses facebook_id
        let ownerZaloId = accountId;
        try {
            const fbAcc = this.queryOne<any>(`SELECT facebook_id FROM fb_accounts WHERE id = ?`, [accountId]);
            if (fbAcc?.facebook_id) ownerZaloId = fbAcc.facebook_id;
        } catch {}

        const commit = this.beginWriteBatch();
        try {
            for (const t of threads) this.saveFBThreadAndContact(ownerZaloId, accountId, t, options);
        } finally { commit(); }
    }

    private saveFBThreadAndContact(ownerZaloId: string, accountId: string, t: any, options?: { preserveUnread?: boolean }): void {
        this.saveFBThread({
            id: t.id, account_id: accountId, name: t.name, type: t.type,
            emoji: t.emoji, participant_count: t.participant_count || 0,
            last_message_preview: t.last_message_preview,
            last_message_at: t.last_message_at, unread_count: t.unread_count || 0,
            is_muted: t.is_muted ? 1 : 0,
            is_e2ee: t.is_e2ee,
            metadata: t.metadata,
        }, options);
        const avatarUrl = t.metadata?.avatar_url || '';
        // Sync to unified contacts table - use facebook_id as owner_zalo_id
        this.run(`
            INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, is_friend, contact_type, unread_count, last_message, last_message_time, channel)
            VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, 'facebook')
            ON CONFLICT(owner_zalo_id, contact_id) DO UPDATE SET
              display_name = CASE WHEN excluded.display_name != '' THEN excluded.display_name ELSE contacts.display_name END,
              avatar_url = CASE
                WHEN excluded.avatar_url != '' AND (contacts.avatar_url IS NULL OR contacts.avatar_url = '' OR contacts.avatar_url NOT LIKE 'media/%')
                THEN excluded.avatar_url
                ELSE contacts.avatar_url
              END,
              contact_type = excluded.contact_type,
              last_message = CASE WHEN excluded.last_message_time > COALESCE(contacts.last_message_time, 0) THEN excluded.last_message ELSE contacts.last_message END,
              last_message_time = MAX(COALESCE(contacts.last_message_time, 0), excluded.last_message_time),
              unread_count = ${options?.preserveUnread ? 'contacts.unread_count' : 'excluded.unread_count'},
              channel = 'facebook'
        `, [ownerZaloId, t.id, t.name || '', avatarUrl, t.type === 'group' ? 'group' : 'user',
            t.unread_count || 0, t.last_message_preview || '', t.last_message_at || 0]);
    }

    public getFBThreads(accountId: string): any[] {
        return this.runReadPlan(this.getFBThreadsPlan(accountId));
    }

    /** getFBThreads in the read worker. */
    public getFBThreadsAsync(...args: Parameters<DatabaseService['getFBThreads']>): Promise<ReturnType<DatabaseService['getFBThreads']>> {
        return this.runReadPlanAsync(this.getFBThreadsPlan(...args), 'heavy');
    }

    private *getFBThreadsPlan(accountId: string): ReadPlan<any[]> {
        return yield readAll(`SELECT * FROM fb_threads WHERE account_id = ? ORDER BY last_message_at DESC NULLS LAST`, [accountId]);
    }

    public updateFBThreadUnread(accountId: string, threadId: string, count: number): void {
        this.run(`UPDATE fb_threads SET unread_count = ? WHERE id = ? AND account_id = ?`,
            [count, threadId, accountId]);
    }

    public markFBThreadAsRead(accountId: string, threadId: string): void {
        this.run(`UPDATE fb_threads SET unread_count = 0 WHERE id = ? AND account_id = ?`,
            [threadId, accountId]);
    }

    // ── FB Messages ──

    public saveFBMessage(msg: {
        id: string; account_id: string; thread_id: string; sender_id: string;
        sender_name?: string; body?: string; timestamp: number; type: string;
        attachments?: string; reply_to_id?: string; is_self: number; is_unsent: number;
        reactions?: string;
        /** Historical backfill must never create a new unread notification. */
        is_history?: boolean;
        /** Thread kind when the source knows it for sure (MQTT thread key, bridge thread type, E2EE chat JID). */
        thread_kind?: 'user' | 'group';
        /** Quoted message text / sender sent with a reply (used when the original is not in the DB, e.g. older than the sync). */
        reply_text?: string;
        reply_sender_id?: string;
        /** Conversation list text when `body` is not readable on its own (call card JSON, poll). */
        preview?: string;
    }): FbSaveOutcome {
        const now = Date.now();
        let repaired = false;
        // `INSERT OR IGNORE` below makes message persistence idempotent, but
        // the preview/contact work used to run even when the row already
        // existed. Replayed MQTT events then produced a second unread badge.
        let isNewMessage = true;
        try {
            isNewMessage = !this.queryOne<{ id: string }>(
                `SELECT id FROM fb_messages WHERE id = ? AND account_id = ? LIMIT 1`,
                [msg.id, msg.account_id],
            );
        } catch (err: any) {
            Logger.warn(`[DB:saveFBMessage] Could not check duplicate message: ${err.message}`);
        }
        Logger.log(`[DB:saveFBMessage] id=${msg.id} account_id=${msg.account_id} thread_id=${msg.thread_id} sender=${msg.sender_id} is_self=${msg.is_self} type=${msg.type} body="${(msg.body || '').slice(0,50)}" reply_to_id=${msg.reply_to_id || '(none)'}`);
        if (msg.type === 'sticker') {
          Logger.log(`[DB:saveFBMessage] [STICKER] Saving sticker msg: id=${msg.id} thread_id=${msg.thread_id} attachments=${(msg.attachments || '').slice(0,200)}`);
        }

        // If this message is a reply, look up the original message content for quote_data
        let quoteData: string | undefined;
        if (msg.reply_to_id) {
          try {
            const orig = this.queryOne<any>(`SELECT body, type, sender_id FROM fb_messages WHERE id = ? AND account_id = ?`, [msg.reply_to_id, msg.account_id]);
            if (orig) {
              quoteData = JSON.stringify({
                msgId: msg.reply_to_id,
                msg: orig.body || '',
                // The quoted person's name is shown from the sender id (it used to be empty)
                senderId: String(orig.sender_id || msg.reply_sender_id || ''),
                msgType: orig.type || 'text',
              });
              Logger.log(`[DB:saveFBMessage] Resolved reply_to_id=${msg.reply_to_id} → content="${(orig.body || '').slice(0,50)}"`);
            } else {
              Logger.log(`[DB:saveFBMessage] reply_to_id=${msg.reply_to_id} not found in fb_messages, will try unified messages table`);
              // Fallback: try unified messages table
              const orig2 = this.queryOne<any>(`SELECT content, msg_type, sender_id FROM messages WHERE msg_id = ?`, [msg.reply_to_id]);
              if (orig2) {
                quoteData = JSON.stringify({
                  msgId: msg.reply_to_id,
                  msg: orig2.content || '',
                  senderId: String(orig2.sender_id || msg.reply_sender_id || ''),
                  msgType: orig2.msg_type || 'text',
                });
              } else if (msg.reply_text || msg.reply_sender_id) {
                // The original is older than what Deplao has: keep the text / sender the reply carried (was "[Tin nhắn]" with no name)
                quoteData = JSON.stringify({
                  msgId: msg.reply_to_id,
                  msg: msg.reply_text || '',
                  senderId: msg.reply_sender_id || '',
                  msgType: 'text',
                });
              }
            }
          } catch (e: any) {
            Logger.warn(`[DB:saveFBMessage] reply_to_id lookup error: ${e.message}`);
          }
        }

        this.run(`
            INSERT OR IGNORE INTO fb_messages
              (id, account_id, thread_id, sender_id, sender_name, body, timestamp, type,
               attachments, reply_to_id, is_self, is_unsent, reactions, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [msg.id, msg.account_id, msg.thread_id, msg.sender_id, msg.sender_name || '',
            msg.body || null, msg.timestamp, msg.type, msg.attachments || '[]',
            msg.reply_to_id || null, msg.is_self, msg.is_unsent, msg.reactions || '{}', now]);

        // Also save to unified messages table - use facebook_id as owner_zalo_id
        let ownerZaloId = msg.account_id;
        try {
            const fbAcc = this.queryOne<any>(`SELECT facebook_id FROM fb_accounts WHERE id = ?`, [msg.account_id]);
            Logger.log(`[DB:saveFBMessage] Resolved fbAcc: ${JSON.stringify(fbAcc)} → ownerZaloId will be: ${fbAcc?.facebook_id || msg.account_id}`);
            if (fbAcc?.facebook_id) ownerZaloId = fbAcc.facebook_id;
        } catch (e: any) {
            Logger.warn(`[DB:saveFBMessage] Failed to resolve facebook_id: ${e.message}`);
        }
        Logger.log(`[DB:saveFBMessage] INSERT INTO messages: msg_id=${msg.id} owner_zalo_id=${ownerZaloId} thread_id=${msg.thread_id} is_sent=${msg.is_self} channel=facebook`);
        // Generate display content for unified messages table when body is empty
        const displayContent = msg.body || msg.preview || (() => {
            if (msg.type === 'image' || msg.type === 'photo') return '🖼️ Hình ảnh';
            if (msg.type === 'video') return '🎬 Video';
            if (msg.type === 'audio') return '🎵 Audio';
            if (msg.type === 'sticker') return '🎨 Sticker';
            // The Page's sample message: the card text (title, description…), never left empty
            if (msg.type === FB_TEMPLATE_MSG_TYPE) {
                return fbTemplateText(fbTemplateFromAttachments(msg.attachments)) || tr('📎 Tin nhắn mẫu');
            }
            if (msg.type !== 'text') {
                try {
                    const atts = JSON.parse(msg.attachments || '[]');
                    const name = atts[0]?.name || atts[0]?.fileName;
                    return name ? `📎 ${name}` : '📎 Tệp đính kèm';
                } catch { return '📎 Tệp đính kèm'; }
            }
            return '';
        })();
        // Thread kind: the stored thread row wins; a kind the source is sure of creates the missing row, so a brand-new
        // conversation gets its real type (group / person) and group messages get thread_type 1 (sender names in bubbles).
        // Before, every row was saved with thread_type 0 and a new group became a 'user' conversation.
        let threadKind: 'user' | 'group' | undefined;
        try {
            const knownThread = this.queryOne<{ type?: string }>(
                `SELECT type FROM fb_threads WHERE id = ? AND account_id = ?`, [msg.thread_id, msg.account_id]);
            if (knownThread?.type === 'group' || knownThread?.type === 'user') {
                threadKind = knownThread.type;
            } else if (msg.thread_kind && !knownThread) {
                threadKind = msg.thread_kind;
                this.run(
                    `INSERT OR IGNORE INTO fb_threads (id, account_id, name, type, last_message_at, unread_count) VALUES (?, ?, '', ?, ?, 0)`,
                    [msg.thread_id, msg.account_id, threadKind, msg.timestamp]);
            }
        } catch (err: any) {
            Logger.warn(`[DB:saveFBMessage] thread kind lookup error: ${err.message}`);
        }
        // Rows just inserted into messages (even when fb_messages already had them) also count as new messages for the caller
        const insertedUnified = this.runChanges(`
            INSERT OR IGNORE INTO messages
              (msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent, attachments, status, channel, reply_to_id, quote_data)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'facebook', ?, ?)
        `, [msg.id, ownerZaloId, msg.thread_id, threadKind === 'group' ? 1 : 0, msg.sender_id,
            displayContent, msg.type || 'text', msg.timestamp,
            msg.is_self, msg.attachments || '[]', msg.is_self ? 'sent' : 'received',
            msg.reply_to_id || null, quoteData || null]);

        // A row that exists but is still empty (sample message / attachment that the older copy could not read; MQTT and the bridge both receive a message, the
        // one written first wins) → the next receive / sync that has the data fixes it. Only touches an empty row, not an unsent one; a row
        // just inserted or already has unchanged content (the WHERE condition).
        const newAttachments = msg.attachments || '[]';
        const hasNewAttachments = !['', '[]', 'null'].includes(newAttachments);
        if (!msg.is_unsent && (displayContent || hasNewAttachments)) {
            try {
                const filled = this.runChanges(`
                    UPDATE messages SET content = ?, msg_type = ?, attachments = ?
                    WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook'
                      AND COALESCE(is_recalled, 0) = 0 AND COALESCE(content, '') = ''
                      AND COALESCE(attachments, '[]') IN ('', '[]', 'null')
                `, [displayContent, msg.type || 'text', newAttachments, msg.id, ownerZaloId, msg.thread_id]);
                if (filled > 0 && !isNewMessage) repaired = true;
                this.run(`
                    UPDATE fb_messages SET body = ?, type = ?, attachments = ?
                    WHERE id = ? AND account_id = ? AND COALESCE(is_unsent, 0) = 0 AND COALESCE(body, '') = ''
                      AND COALESCE(attachments, '[]') IN ('', '[]', 'null')
                `, [msg.body || null, msg.type, newAttachments, msg.id, msg.account_id]);
                // The conversation preview comes from this very message and it is "[Tệp đính kèm]" (Attachment) / empty → the real text
                if (displayContent) {
                    this.run(`
                        UPDATE contacts SET last_message = ?
                        WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'
                          AND last_message_time <= ? AND COALESCE(last_message, '') IN ('', '[Tệp đính kèm]')
                    `, [displayContent.slice(0, 200), ownerZaloId, msg.thread_id, msg.timestamp]);
                }
            } catch (err: any) {
                Logger.warn(`[DB:saveFBMessage] repair empty row error: ${err.message}`);
            }
        }
        // The saved sample message is the replacement card "File đính kèm không hiển thị" (Attachment not shown) (MQTT arrived first) or text only, the later copy (bridge
        // LightSpeed, synced at app open) has buttons / images / links → replace it with the full copy. Never the other way round
        // (shouldUpgradeFbTemplate).
        if (!isNewMessage && !msg.is_unsent && msg.type === FB_TEMPLATE_MSG_TYPE) {
            try {
                const stored = this.queryOne<{ content?: string; msg_type?: string; attachments?: string; is_recalled?: number }>(
                    `SELECT content, msg_type, attachments, is_recalled FROM messages
                     WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook' LIMIT 1`,
                    [msg.id, ownerZaloId, msg.thread_id],
                );
                if (stored && !stored.is_recalled && stored.msg_type === FB_TEMPLATE_MSG_TYPE
                    && shouldUpgradeFbTemplate(fbTemplateFromAttachments(stored.attachments), fbTemplateFromAttachments(newAttachments))) {
                    this.run(`
                        UPDATE messages SET content = ?, attachments = ?
                        WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook'
                    `, [displayContent, newAttachments, msg.id, ownerZaloId, msg.thread_id]);
                    this.run(`UPDATE fb_messages SET body = ?, attachments = ? WHERE id = ? AND account_id = ?`,
                        [msg.body || displayContent || null, newAttachments, msg.id, msg.account_id]);
                    // The conversation preview is currently the text of the replacement card (this message is the newest) → the real text
                    const oldPreview = String(stored.content || '').slice(0, 200);
                    if (displayContent && oldPreview) {
                        this.run(`
                            UPDATE contacts SET last_message = ?
                            WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook' AND last_message = ?
                        `, [displayContent.slice(0, 200), ownerZaloId, msg.thread_id, oldPreview]);
                        this.run(`UPDATE fb_threads SET last_message_preview = ? WHERE id = ? AND account_id = ? AND last_message_preview = ?`,
                            [displayContent.slice(0, 200), msg.thread_id, msg.account_id, oldPreview]);
                    }
                    Logger.log(`[DB:saveFBMessage] template upgraded: id=${msg.id} thread_id=${msg.thread_id}`);
                    repaired = true;
                }
            } catch (err: any) {
                Logger.warn(`[DB:saveFBMessage] upgrade template row error: ${err.message}`);
            }
        }
        // Poll: Deplao's own MQTT listener usually saves the admin line ("… đã tạo cuộc thăm dò ý kiến") first, then the bridge brings
        // the same message with the poll → the poll card replaces the line (never the other way round)
        if (!isNewMessage && !msg.is_unsent && msg.type === FB_POLL_MSG_TYPE && hasNewAttachments) {
            try {
                const stored = this.queryOne<{ msg_type?: string; is_recalled?: number }>(
                    `SELECT msg_type, is_recalled FROM messages
                     WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook' LIMIT 1`,
                    [msg.id, ownerZaloId, msg.thread_id],
                );
                if (stored && !stored.is_recalled && stored.msg_type === 'system') {
                    this.run(`
                        UPDATE messages SET content = ?, msg_type = ?, attachments = ?
                        WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook'
                    `, [displayContent, msg.type, newAttachments, msg.id, ownerZaloId, msg.thread_id]);
                    this.run(`UPDATE fb_messages SET body = ?, type = ?, attachments = ? WHERE id = ? AND account_id = ?`,
                        [msg.body || displayContent || null, msg.type, newAttachments, msg.id, msg.account_id]);
                    Logger.log(`[DB:saveFBMessage] poll card replaced its admin line: id=${msg.id} thread_id=${msg.thread_id}`);
                    repaired = true;
                }
            } catch (err: any) {
                Logger.warn(`[DB:saveFBMessage] upgrade poll row error: ${err.message}`);
            }
        }
        // The replacement card "File đính kèm không hiển thị" (Attachment not shown) (MQTT arrived first) and the later copy is real text without the card (old bridge
        // did not join the buttons of a "chữ + nút" (text + buttons) message) → replace with the text: readable content instead of "Tin nhắn chưa hiển thị được" (Message cannot be displayed yet).
        if (!isNewMessage && !msg.is_unsent && msg.type !== FB_TEMPLATE_MSG_TYPE && msg.type !== 'system' && displayContent && !repaired) {
            try {
                const stored = this.queryOne<{ content?: string; msg_type?: string; attachments?: string; is_recalled?: number }>(
                    `SELECT content, msg_type, attachments, is_recalled FROM messages
                     WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook' LIMIT 1`,
                    [msg.id, ownerZaloId, msg.thread_id],
                );
                if (stored && !stored.is_recalled && stored.msg_type === FB_TEMPLATE_MSG_TYPE
                    && isFbUnavailableTemplate(fbTemplateFromAttachments(stored.attachments))) {
                    this.run(`
                        UPDATE messages SET content = ?, msg_type = ?, attachments = ?
                        WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook'
                    `, [displayContent, msg.type || 'text', newAttachments, msg.id, ownerZaloId, msg.thread_id]);
                    this.run(`UPDATE fb_messages SET body = ?, type = ?, attachments = ? WHERE id = ? AND account_id = ?`,
                        [msg.body || displayContent, msg.type || 'text', newAttachments, msg.id, msg.account_id]);
                    const oldPreview = String(stored.content || '').slice(0, 200);
                    if (oldPreview) {
                        this.run(`
                            UPDATE contacts SET last_message = ?
                            WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook' AND last_message = ?
                        `, [displayContent.slice(0, 200), ownerZaloId, msg.thread_id, oldPreview]);
                        this.run(`UPDATE fb_threads SET last_message_preview = ? WHERE id = ? AND account_id = ? AND last_message_preview = ?`,
                            [displayContent.slice(0, 200), msg.thread_id, msg.account_id, oldPreview]);
                    }
                    Logger.log(`[DB:saveFBMessage] template placeholder replaced by text: id=${msg.id} thread_id=${msg.thread_id}`);
                    repaired = true;
                }
            } catch (err: any) {
                Logger.warn(`[DB:saveFBMessage] replace placeholder with text error: ${err.message}`);
            }
        }
        // A message the account sends in an encrypted chat with disappearing messages on carries the chat's timer (the bridge sends it
        // with the timer too): the clock shows next to the time, Deplao keeps the message
        if (isNewMessage && msg.is_self) {
            try {
                const timer = this.queryOne<{ ttl: number | null }>(
                    `SELECT fb_disappearing_ttl AS ttl FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`,
                    [ownerZaloId, msg.thread_id]);
                if (Number(timer?.ttl) > 0) this.setMessageTtl(ownerZaloId, msg.id, Number(timer!.ttl));
            } catch { /* clock only */ }
        }
        // An encrypted message saved as "not decrypted yet" (attachments [{ type: fb_undecryptable }]): the sender's re-send carries
        // the same id and replaces it (mautrix-meta WANowDecryptableMessage)
        if (!isNewMessage && !msg.is_unsent && !repaired && !newAttachments.includes(`"${FB_UNDECRYPTABLE_ATTACHMENT}"`)) {
            try {
                const stored = this.queryOne<{ content?: string; attachments?: string; is_recalled?: number }>(
                    `SELECT content, attachments, is_recalled FROM messages
                     WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook' LIMIT 1`,
                    [msg.id, ownerZaloId, msg.thread_id],
                );
                if (stored && !stored.is_recalled && String(stored.attachments || '').includes(`"${FB_UNDECRYPTABLE_ATTACHMENT}"`)) {
                    this.run(`
                        UPDATE messages SET content = ?, msg_type = ?, attachments = ?
                        WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook'
                    `, [displayContent, msg.type || 'text', newAttachments, msg.id, ownerZaloId, msg.thread_id]);
                    this.run(`UPDATE fb_messages SET body = ?, type = ?, attachments = ? WHERE id = ? AND account_id = ?`,
                        [msg.body || displayContent || null, msg.type || 'text', newAttachments, msg.id, msg.account_id]);
                    const oldPreview = String(stored.content || '').slice(0, 200);
                    if (oldPreview && displayContent) {
                        this.run(`
                            UPDATE contacts SET last_message = ?
                            WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook' AND last_message = ?
                        `, [displayContent.slice(0, 200), ownerZaloId, msg.thread_id, oldPreview]);
                        this.run(`UPDATE fb_threads SET last_message_preview = ? WHERE id = ? AND account_id = ? AND last_message_preview = ?`,
                            [displayContent.slice(0, 200), msg.thread_id, msg.account_id, oldPreview]);
                    }
                    Logger.log(`[DB:saveFBMessage] decrypted copy replaced its placeholder: id=${msg.id} thread_id=${msg.thread_id}`);
                    repaired = true;
                }
            } catch (err: any) {
                Logger.warn(`[DB:saveFBMessage] replace undecryptable placeholder error: ${err.message}`);
            }
        }
        // Message unsent in the history (bridge / GraphQL): shows "đã thu hồi" (unsent) instead of an empty bubble
        if (msg.is_unsent) {
            this.run(`
                UPDATE messages SET is_recalled = 1, content = ''
                WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook' AND COALESCE(is_recalled, 0) = 0
            `, [msg.id, ownerZaloId, msg.thread_id]);
        }

        // Update thread preview + contacts (unified conversation list).
        // A bridge/API history sync calls this method to persist old rows too;
        // those rows are not new notifications and must not re-increment unread
        // counts every time the application starts.
        if (!msg.is_unsent && !msg.is_history && isNewMessage) {
            const lastMsgPreview = msg.preview?.slice(0, 200) || msg.body?.slice(0, 200) || (msg.type === FB_TEMPLATE_MSG_TYPE && displayContent ? displayContent.slice(0, 200) : msg.type === 'image' ? '🖼️ Hình ảnh' : msg.type === 'video' ? '🎬 Video' : msg.type === 'audio' ? '🎵 Audio' : msg.type === 'sticker' ? '🎨 Sticker' : tr('[Tệp đính kèm]'));
            this.run(`
                UPDATE fb_threads SET last_message_preview = ?, last_message_at = ?,
                  unread_count = unread_count + ?
                WHERE id = ? AND account_id = ?
            `, [lastMsgPreview, msg.timestamp,
                msg.is_self ? 0 : 1, msg.thread_id, msg.account_id]);

            // Update unified contacts table (used by left-side conversation list)
            // Mirror logic from FacebookService.handleIncomingMessage
            try {
                const fbThread = this.queryOne<any>(
                    `SELECT name, type, metadata FROM fb_threads WHERE id = ? AND account_id = ?`,
                    [msg.thread_id, msg.account_id]
                );
                let threadName = fbThread?.name || '';
                const contactType = fbThread?.type === 'group' ? 'group' : 'user';

                // For 1:1 contacts with no name (e.g. newly discovered E2EE thread),
                // try to resolve from existing contacts table
                if (!threadName && contactType === 'user') {
                    const existing = this.queryOne<any>(
                        `SELECT display_name FROM contacts
                         WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook' AND display_name != '' LIMIT 1`,
                        [ownerZaloId, msg.thread_id]
                    );
                    if (existing?.display_name) threadName = existing.display_name;
                }
                const avatarUrl = fbThread?.metadata
                    ? (() => { try { return JSON.parse(fbThread.metadata)?.avatar_url || ''; } catch { return ''; } })()
                    : '';
                this.run(`
                    INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, is_friend, contact_type, unread_count, last_message, last_message_time, channel)
                    VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, 'facebook')
                    ON CONFLICT(owner_zalo_id, contact_id) DO UPDATE SET
                      display_name = CASE WHEN excluded.display_name != '' AND contacts.display_name = '' THEN excluded.display_name ELSE contacts.display_name END,
                      avatar_url = CASE
                        WHEN excluded.avatar_url != '' AND (contacts.avatar_url IS NULL OR contacts.avatar_url = '' OR contacts.avatar_url NOT LIKE 'media/%')
                        THEN excluded.avatar_url
                        ELSE contacts.avatar_url
                      END,
                      last_message = excluded.last_message,
                      last_message_time = excluded.last_message_time,
                      unread_count = CASE WHEN ? = 0 THEN contacts.unread_count + 1 ELSE contacts.unread_count END,
                      channel = 'facebook'
                `, [ownerZaloId, msg.thread_id, threadName, avatarUrl, contactType,
                    msg.is_self ? 0 : 1, lastMsgPreview, msg.timestamp, msg.is_self]);
            } catch (err: any) {
                Logger.warn(`[DB:saveFBMessage] contacts update error: ${err.message}`);
            }
        }

        // Extract and save links from FB text messages
        if (msg.type === 'text' && msg.body) {
            try {
                const urlRegex = /(https?:\/\/[^\s"'<>]+)/g;
                const matches = msg.body.match(urlRegex);
                if (matches) {
                    for (const url of matches.map(trimUrlEnd).filter(isLinkableUrl)) {
                        try {
                            const domain = new URL(url).hostname;
                            this.saveLink(ownerZaloId, msg.thread_id, msg.id + '_' + url.slice(0, 20), url, url, domain, '', msg.timestamp);
                        } catch {}
                    }
                }
            } catch {}
        }
        return isNewMessage || insertedUnified > 0 ? 'new' : repaired ? 'repaired' : 'duplicate';
    }

    /**
     * Links a Messenger poll's vote line to the poll card (attachments = a poll_update entry). 'attached' = linked now,
     * 'present' = the line already has its data (linked before, or not a system line), 'missing' = the line is not saved yet.
     */
    public attachFBPollUpdate(ownerZaloId: string, threadId: string, msgId: string, attachments: string): 'attached' | 'present' | 'missing' {
        const row = this.queryOne<{ attachments?: string | null; msg_type?: string }>(
            `SELECT attachments, msg_type FROM messages WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook' LIMIT 1`,
            [msgId, ownerZaloId, threadId],
        );
        if (!row) return 'missing';
        if (row.msg_type !== 'system' || !['', '[]', 'null'].includes(String(row.attachments ?? '[]'))) return 'present';
        this.run(`
            UPDATE messages SET attachments = ?
            WHERE msg_id = ? AND owner_zalo_id = ? AND thread_id = ? AND channel = 'facebook'
        `, [attachments, msgId, ownerZaloId, threadId]);
        this.run(`
            UPDATE fb_messages SET attachments = ?
            WHERE id = ? AND COALESCE(attachments, '[]') IN ('', '[]', 'null')
        `, [attachments, msgId]);
        return 'attached';
    }

    /** contacts.owner_zalo_id of a Facebook account (its facebook_id; the internal id when unknown). */
    public fbOwnerId(accountId: string): string {
        try {
            const fbAcc = this.queryOne<any>(`SELECT facebook_id FROM fb_accounts WHERE id = ?`, [accountId]);
            if (fbAcc?.facebook_id) return String(fbAcc.facebook_id);
        } catch {}
        return accountId;
    }

    /**
     * Messenger thread rows from the bridge (folder, picture, mute). A thread moving into the message request folder
     * ("pending") goes to "Khác" (is_in_others) and is flagged fb_request; accepting it (folder "inbox") brings it back.
     * is_in_others only changes on a folder change, so a conversation the user moved to "Khác" by hand stays there.
     * Missing rows are created only for message requests (the inbox rows come with their messages). Returns the ids changed.
     */
    public applyFBThreadUpdates(accountId: string, updates: Array<{
        threadId: string; type?: number; kind?: 'user' | 'group' | 'unknown'; name?: string; snippet?: string;
        lastActivityMs?: number; folderName?: string; pictureUrl?: string; muteExpireTimeMs?: number;
    }>): string[] {
        const ownerId = this.fbOwnerId(accountId);
        const changed: string[] = [];
        for (const u of updates) {
            const threadId = String(u?.threadId || '').replace(/@.*$/, '');
            if (!/^\d+$/.test(threadId)) continue;
            const folder = String(u.folderName || '');
            if (folder === 'spam') continue;
            try {
                const row = this.queryOne<{ fb_request?: number; is_in_others?: number; display_name?: string }>(
                    `SELECT fb_request, is_in_others, display_name FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`,
                    [ownerId, threadId]);
                const isRequest = folder === 'pending';
                const kind = u.kind === 'group' || u.kind === 'user' ? u.kind : null;
                if (!row) {
                    if (!isRequest) continue;
                    this.run(
                        `INSERT OR IGNORE INTO fb_threads (id, account_id, name, type, last_message_preview, last_message_at, unread_count) VALUES (?, ?, ?, ?, ?, ?, 0)`,
                        [threadId, accountId, u.name || '', kind || 'user', u.snippet || '', Number(u.lastActivityMs) || 0]);
                    this.run(`
                        INSERT OR IGNORE INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, is_friend, contact_type, unread_count,
                          last_message, last_message_time, channel, is_in_others, fb_request)
                        VALUES (?, ?, ?, '', 0, ?, 0, ?, ?, 'facebook', 1, 1)
                    `, [ownerId, threadId, u.name || '', kind || 'user', (u.snippet || '').slice(0, 200), Number(u.lastActivityMs) || 0]);
                    changed.push(threadId);
                    continue;
                }
                const wasRequest = Number(row.fb_request) === 1;
                if (folder && isRequest !== wasRequest) {
                    this.run(
                        `UPDATE contacts SET fb_request = ?, is_in_others = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`,
                        [isRequest ? 1 : 0, isRequest ? 1 : 0, ownerId, threadId]);
                    changed.push(threadId);
                }
                if (u.name && kind === 'group') {
                    this.run(`UPDATE fb_threads SET name = ? WHERE id = ? AND account_id = ? AND COALESCE(name, '') != ?`, [u.name, threadId, accountId, u.name]);
                    if (row.display_name !== u.name) {
                        this.run(`UPDATE contacts SET display_name = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`, [u.name, ownerId, threadId]);
                        if (!changed.includes(threadId)) changed.push(threadId);
                    }
                }
                if (u.muteExpireTimeMs !== undefined && u.muteExpireTimeMs !== null) {
                    if (this.applyFBThreadMute(accountId, threadId, Number(u.muteExpireTimeMs)) && !changed.includes(threadId)) changed.push(threadId);
                }
            } catch (err: any) {
                Logger.warn(`[DB:applyFBThreadUpdates] ${threadId}: ${err.message}`);
            }
        }
        return changed;
    }

    /**
     * Mute state from Messenger: -1 = muted until turned back on, > now = muted until then, otherwise not muted.
     * contacts keeps Deplao's own format (mute_until 0 = forever). Returns true when the row changed.
     */
    public applyFBThreadMute(accountId: string, threadId: string, muteExpireTimeMs: number): boolean {
        const ownerId = this.fbOwnerId(accountId);
        const now = Date.now();
        const muted = muteExpireTimeMs === -1 || muteExpireTimeMs > now;
        const until = muteExpireTimeMs > now ? muteExpireTimeMs : 0;
        const changes = this.runChanges(
            `UPDATE contacts SET is_muted = ?, mute_until = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'
               AND (COALESCE(is_muted, 0) != ? OR COALESCE(mute_until, 0) != ?)`,
            [muted ? 1 : 0, until, ownerId, threadId, muted ? 1 : 0, until]);
        this.run(`UPDATE fb_threads SET is_muted = ? WHERE id = ? AND account_id = ?`, [muted ? 1 : 0, threadId, accountId]);
        return changes > 0;
    }

    /**
     * Members of a Messenger group from the bridge (LSAddParticipantIdToGroupThread): page_group_member rows with the
     * Zalo role convention (2 = owner / super admin, 1 = admin). Names / pictures already known are kept; the nickname is
     * used when the member has no name yet. Only for threads stored as groups.
     */
    public saveFBGroupParticipants(
        accountId: string,
        threadId: string,
        members: Array<{ id: string; isAdmin?: boolean; isSuperAdmin?: boolean; nickname?: string }>,
        /** The bridge knows the thread is a group: a missing thread row is created (members can arrive before its first message). */
        kindHint?: 'user' | 'group' | 'unknown',
    ): number {
        if (!this.initialized || !/^\d+$/.test(threadId)) return 0;
        let thread = this.queryOne<{ type?: string }>(`SELECT type FROM fb_threads WHERE id = ? AND account_id = ?`, [threadId, accountId]);
        if (!thread && kindHint === 'group') {
            this.run(`INSERT OR IGNORE INTO fb_threads (id, account_id, name, type, unread_count) VALUES (?, ?, '', 'group', 0)`, [threadId, accountId]);
            thread = { type: 'group' };
        }
        if (thread?.type !== 'group') return 0;
        const ownerId = this.fbOwnerId(accountId);
        const valid = members.filter(m => /^\d+$/.test(String(m?.id || '')));
        if (!valid.length) return 0;
        const known = new Map<string, { display_name: string; avatar: string }>();
        try {
            const placeholders = valid.map(() => '?').join(',');
            for (const row of this.query<{ member_id: string; display_name: string; avatar: string }>(
                `SELECT member_id, display_name, avatar FROM page_group_member WHERE owner_zalo_id = ? AND group_id = ? AND member_id IN (${placeholders})`,
                [ownerId, threadId, ...valid.map(m => String(m.id))])) {
                known.set(String(row.member_id), { display_name: row.display_name || '', avatar: row.avatar || '' });
            }
        } catch {}
        this.saveGroupMembers(ownerId, threadId, valid.map(m => {
            const prev = known.get(String(m.id));
            return {
                memberId: String(m.id),
                displayName: prev?.display_name || String(m.nickname || ''),
                avatar: prev?.avatar || '',
                role: m.isSuperAdmin ? 2 : m.isAdmin ? 1 : 0,
            };
        }));
        try {
            const total = this.queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM page_group_member WHERE owner_zalo_id = ? AND group_id = ?`, [ownerId, threadId]);
            if (total?.n) this.run(`UPDATE fb_threads SET participant_count = ? WHERE id = ? AND account_id = ?`, [total.n, threadId, accountId]);
        } catch {}
        return valid.length;
    }

    /**
     * People Messenger sent with a table (name, picture): fills group member rows that have no name / picture and
     * 1-1 conversations whose name is missing or is the id. Returns the conversation ids whose name changed.
     */
    public applyFBPeople(accountId: string, people: Array<{ id: string; name?: string; avatarUrl?: string }>): string[] {
        if (!this.initialized) return [];
        const ownerId = this.fbOwnerId(accountId);
        const renamed: string[] = [];
        const updateMember = conn().prepare(`
            UPDATE page_group_member SET
              display_name = CASE WHEN COALESCE(display_name, '') IN ('', member_id) AND ? != '' THEN ? ELSE display_name END,
              avatar = CASE WHEN COALESCE(avatar, '') = '' AND ? != '' THEN ? ELSE avatar END
            WHERE owner_zalo_id = ? AND member_id = ?`);
        conn().transaction(() => {
            for (const person of people) {
                const id = String(person?.id || '');
                if (!/^\d+$/.test(id)) continue;
                const name = String(person.name || '').trim();
                const avatar = String(person.avatarUrl || '');
                updateMember.run(name, name, avatar, avatar, ownerId, id);
                if (name && this.runChanges(
                    `UPDATE contacts SET display_name = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'
                       AND contact_type != 'group' AND COALESCE(display_name, '') IN ('', contact_id)`,
                    [name, ownerId, id]) > 0) {
                    renamed.push(id);
                }
            }
        })();
        return renamed;
    }

    /** The stored Facebook poll message (fb.poll) of a poll id, if Deplao has it. */
    public findFBPollMessage(ownerId: string, threadId: string, pollId: string): { msg_id: string; attachments: string } | undefined {
        if (!/^\d+$/.test(pollId)) return undefined;
        return this.queryOne<{ msg_id: string; attachments: string }>(
            `SELECT msg_id, attachments FROM messages
             WHERE owner_zalo_id = ? AND CAST(thread_id AS TEXT) = ? AND channel = 'facebook' AND msg_type = 'fb.poll'
               AND attachments LIKE ? LIMIT 1`,
            [ownerId, threadId, `%"poll_id":"${pollId}"%`]);
    }

    /** Replaces the attachments of a Facebook message in both tables (poll votes, refreshed media links). */
    public updateFBMessageAttachments(accountId: string, messageId: string, attachments: string): void {
        const ownerId = this.fbOwnerId(accountId);
        this.run(`UPDATE messages SET attachments = ? WHERE msg_id = ? AND owner_zalo_id = ? AND channel = 'facebook'`, [attachments, messageId, ownerId]);
        this.run(`UPDATE fb_messages SET attachments = ? WHERE id = ? AND account_id = ?`, [attachments, messageId, accountId]);
    }

    public getFBMessages(accountId: string, threadId: string, limit: number = 50, offset: number = 0): any[] {
        return this.query<any>(DatabaseService.FB_MESSAGES_SQL, [accountId, threadId, limit, offset]);
    }

    /** getFBMessages in the read worker (opens a Facebook conversation). */
    public getFBMessagesAsync(accountId: string, threadId: string, limit: number = 50, offset: number = 0): Promise<any[]> {
        return this.queryAsync<any>(DatabaseService.FB_MESSAGES_SQL, [accountId, threadId, limit, offset]);
    }

    private static readonly FB_MESSAGES_SQL = `SELECT * FROM fb_messages
             WHERE account_id = ? AND thread_id = ?
             ORDER BY timestamp DESC
             LIMIT ? OFFSET ?`;

    public updateFBMessageUnsent(id: string): void {
        // Read current body from fb_messages to preserve as recalled_content
        const existing = this.queryOne<any>(
            `SELECT body FROM fb_messages WHERE id = ?`, [id]
        );
        this.run(`UPDATE fb_messages SET is_unsent = 1, body = null WHERE id = ?`, [id]);
        const originalContent = existing?.body || null;
        // Unsend reported a second time (MQTT and the bridge both report it): the body was erased on the first report → keep the saved original content, do not overwrite it with empty
        this.run(
            `UPDATE messages SET is_recalled = 1, content = '', recalled_content = COALESCE(recalled_content, ?) WHERE msg_id = ? AND channel = 'facebook'`,
            [originalContent, id]
        );
    }

    public updateFBMessageReaction(id: string, reactions: string): void {
        this.run(`UPDATE fb_messages SET reactions = ? WHERE id = ?`, [reactions, id]);
        this.run(`UPDATE messages SET reactions = ? WHERE msg_id = ? AND channel = 'facebook'`, [reactions, id]);
    }

    public updateFBMessageEdit(id: string, newBody: string, editCount: number, timestampMs: number): void {
        // Read current body + edit_history + account + thread from fb_messages
        // Also resolve owner_zalo_id (facebook_id) for contacts update
        const existing = this.queryOne<any>(
            `SELECT fm.body, fm.edit_history, fm.account_id, fm.thread_id,
                    COALESCE(fa.facebook_id, fm.account_id) as owner_zalo_id
             FROM fb_messages fm
             LEFT JOIN fb_accounts fa ON fa.id = fm.account_id
             WHERE fm.id = ?`, [id]
        );
        if (!existing) return; // message not found

        // Build edit history entry from current body
        let historyArr: Array<{ oldBody: string | null; editedAt: number; editCount: number }> = [];
        if (existing.edit_history) {
            try { historyArr = JSON.parse(existing.edit_history); } catch { historyArr = []; }
        }
        historyArr.push({
            oldBody: existing.body,
            editedAt: timestampMs,
            editCount: editCount,
        });

        // Update fb_messages + unified messages
        this.run(
            `UPDATE fb_messages SET body = ?, edit_history = ? WHERE id = ?`,
            [newBody, JSON.stringify(historyArr), id]
        );
        this.run(
            `UPDATE messages SET content = ?, edit_history = ?, is_edited = 1 WHERE msg_id = ? AND channel = 'facebook'`,
            [newBody, JSON.stringify(historyArr), id]
        );

        // Update contact last_message if this message IS the last message in the thread
        if (existing.account_id && existing.thread_id && existing.owner_zalo_id) {
            const isLatest = this.queryOne<any>(
                `SELECT 1 FROM fb_messages
                 WHERE account_id = ? AND thread_id = ? AND id = ?
                 AND timestamp = (SELECT MAX(timestamp) FROM fb_messages WHERE account_id = ? AND thread_id = ? AND is_unsent = 0)`,
                [existing.account_id, existing.thread_id, id, existing.account_id, existing.thread_id]
            );
            if (isLatest) {
                this.run(
                    `UPDATE contacts SET last_message = ?, last_message_time = ?
                     WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'facebook'`,
                    [newBody?.slice(0, 100) || tr('[Đã chỉnh sửa]'), timestampMs, existing.owner_zalo_id, existing.thread_id]
                );
            }
        }
    }

    public hasFBMessage(accountId: string, messageId: string): boolean {
        const row = this.queryOne<any>(
            `SELECT id FROM fb_messages WHERE id = ? AND account_id = ?`,
            [messageId, accountId]
        );
        return !!row;
    }

    // ── FB CRM Contacts ──

    public saveFBCRMContact(contact: {
        id: string; fb_account_id: string; facebook_user_id: string;
        facebook_thread_id?: string; display_name: string; avatar_url?: string;
    }): void {
        const now = Date.now();
        this.run(`
            INSERT INTO fb_crm_contacts (id, fb_account_id, facebook_user_id, facebook_thread_id,
                display_name, avatar_url, tag_ids, notes, custom_fields, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, '[]', '[]', '{}', ?, ?)
            ON CONFLICT(fb_account_id, facebook_user_id) DO UPDATE SET
              display_name = excluded.display_name, avatar_url = excluded.avatar_url,
              facebook_thread_id = excluded.facebook_thread_id, updated_at = excluded.updated_at
        `, [contact.id, contact.fb_account_id, contact.facebook_user_id,
            contact.facebook_thread_id || null, contact.display_name,
            contact.avatar_url || '', now, now]);
    }

    public getFBCRMContacts(fbAccountId: string): any[] {
        return this.query<any>(
            `SELECT * FROM fb_crm_contacts WHERE fb_account_id = ? ORDER BY display_name ASC`,
            [fbAccountId]
        );
    }

    /**
     * Migration: media library tables
     */
    public migrateMediaLibrary(): void {
        try {
            // Import LibraryService dynamically to avoid circular dependency
            const LibraryService = require('../library/LibraryService').default;
            LibraryService.getInstance().migrate();
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Media library migration skipped: ${err.message}`);
        }
    }

    // ═════════════════════════════════════════════════════════════════════
    // FTS5 Migration — Full-text search cho messages
    // ═════════════════════════════════════════════════════════════════════

    /**
     * The message search index (messages_fts v2, services/database/search/messageSearchIndex.ts) when a DB opens: schema only,
     * milliseconds. A missing / old index or missing triggers are repaired here; the existing messages are indexed later in the
     * background (scheduleMessageSearchIndex), never here: indexing 1.9 million messages on the main thread froze the app.
     */
    public migrateFTS5(): void {
        try {
            const result = ensureMessageSearchIndex(conn());
            if (result === 'created') {
                Logger.log('[DatabaseService] Search index v2 created (accent-insensitive, captions, file names): messages are indexed in the background');
            } else if (result === 'triggers') {
                Logger.warn('[DatabaseService] Search index triggers were missing: restored, the gaps are filled in the background');
            } else if (result === 'unsupported') {
                Logger.warn('[DatabaseService] FTS5 not supported by this SQLite build - search will use LIKE');
            }
            if (result !== 'unsupported') setOwnMerging(conn(), true);
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Search index check skipped: ${err.message}. Search will use LIKE fallback.`);
        }
        this.messagesFtsReady.delete(conn());
    }

    private searchIndexTimer: ReturnType<typeof setTimeout> | null = null;
    private searchIndexRunning = false;
    private retiredIndexTimer: ReturnType<typeof setTimeout> | null = null;
    private systemAsleep = false;
    private powerWatchInstalled = false;

    /**
     * Fills the search index of the main DB in the background: once the app has settled AND a few quiet minutes after it
     * opened / the machine woke up (MESSAGE_SEARCH_INDEX_QUIET_MS), in small batches with pauses (runMessageSearchBackfill).
     */
    private scheduleMessageSearchIndex(): void {
        if (!this.powerWatchInstalled) {
            this.powerWatchInstalled = true;
            onSystemPower((ev) => { this.systemAsleep = ev === 'suspend'; });
        }
        whenStartupSettled(() => {
            this.startMessageSearchMerge();
            if (this.searchIndexTimer) clearTimeout(this.searchIndexTimer);
            const wait = Math.max(0, lastWakeOrStartAt() + MESSAGE_SEARCH_INDEX_QUIET_MS - Date.now());
            this.searchIndexTimer = setTimeout(() => {
                this.searchIndexTimer = null;
                void this.runMessageSearchIndex();
            }, wait);
            (this.searchIndexTimer as any).unref?.();
        });
    }

    private searchMergeTimer: ReturnType<typeof setInterval> | null = null;
    private searchMergeRunning = false;
    private searchMergeFailedAt = 0;

    /** Merges the segments of the search index between other work instead of inside the INSERT of a message (search/messageSearchMerge.ts). */
    private startMessageSearchMerge(): void {
        if (this.searchMergeTimer) return;
        this.searchMergeTimer = setInterval(() => { void this.runMessageSearchMerge(); }, MESSAGE_SEARCH_MERGE_EVERY_MS);
        (this.searchMergeTimer as any).unref?.();
    }

    private async runMessageSearchMerge(): Promise<void> {
        if (this.searchMergeRunning || !this.initialized || Date.now() - this.searchMergeFailedAt < DELETE_RETRY_MS) return;
        this.searchMergeRunning = true;
        try {
            for (const target of [db, uiDb]) {
                if (target) await this.mergeMessageSearch(target);
            }
        } catch (err: any) {
            this.searchMergeFailedAt = Date.now();
            Logger.warn(`[Tìm kiếm] Chưa gộp được chỉ mục tìm kiếm: ${err?.message || err}`);
        } finally {
            this.searchMergeRunning = false;
        }
    }

    private mergeMessageSearch(target: BetterSqlite3.Database, large?: boolean): Promise<unknown> {
        return runMessageSearchMerge({
            conn: () => (this.isOpenDb(target) ? target : null),
            sleep: (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); (t as any).unref?.(); }),
            now: () => Date.now(),
            holdMs: () => (this.systemAsleep ? 30_000 : ioPressureRemainingMs()),
            mayMergeLarge: () => large || (systemIdleInfo()?.idleMs ?? Infinity) >= MESSAGE_SEARCH_LARGE_MERGE_IDLE_MS,
        });
    }

    /** `target` is still one of the DBs in use (not closed, no switch under way). */
    private isOpenDb(target: BetterSqlite3.Database): boolean {
        if (target.open === false) return false;
        if (target === db || target === uiDb) return true;
        if (target !== _cachedSecondaryDb) return false;
        keepCachedSecondaryDb();
        return true;
    }

    private async runMessageSearchIndex(): Promise<void> {
        const target = db;
        if (!target || this.searchIndexRunning) return;
        this.searchIndexRunning = true;
        try {
            const result = await runMessageSearchBackfill({
                conn: () => (db === target ? target : null),
                sleep: (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); (t as any).unref?.(); }),
                now: () => Date.now(),
                // Asleep, or just woke up (Windows reloads memory from disk, channels catch up), or the app is struggling (busy disk /
                // RAM full, utils/startup/ioPressure): wait for a quiet machine again
                holdMs: () => {
                    if (this.systemAsleep) return 30_000;
                    const sinceWake = Date.now() - lastWakeOrStartAt();
                    if (sinceWake < MESSAGE_SEARCH_INDEX_QUIET_MS) return MESSAGE_SEARCH_INDEX_QUIET_MS - sinceWake;
                    return ioPressureRemainingMs();
                },
                merge: () => this.mergeMessageSearch(target, true),
                log: (message) => Logger.log(message),
            });
            if (result !== 'stopped') this.scheduleRetiredIndexDrop(target, Date.now());
        } catch (err: any) {
            Logger.warn(`[DatabaseService] Search index fill stopped: ${err?.message || err}`);
        } finally {
            this.searchIndexRunning = false;
        }
    }

    /**
     * Drops the old index (renamed by ensureMessageSearchIndex): up to a few hundred MB on a large DB. Its pages go in small slices first, and it waits for
     * an idle machine like the other heavy work (systemIdle), at most RETIRED_INDEX_MAX_WAIT_MS.
     */
    private scheduleRetiredIndexDrop(target: BetterSqlite3.Database, dueSince: number): void {
        if (this.retiredIndexTimer) clearTimeout(this.retiredIndexTimer);
        this.retiredIndexTimer = null;
        if (db !== target) return;
        let names: string[] = [];
        try { names = listRetiredIndexTables(target); } catch { return; }
        if (!names.length) return;
        const reason = idleWaitReason({
            now: Date.now(), wakeAt: lastWakeOrStartAt(), dueSince, maxWaitMs: RETIRED_INDEX_MAX_WAIT_MS, info: systemIdleInfo(),
        });
        if (reason) {
            this.retiredIndexTimer = setTimeout(() => this.scheduleRetiredIndexDrop(target, dueSince), 5 * 60_000);
            (this.retiredIndexTimer as any).unref?.();
            return;
        }
        void this.dropRetiredIndexes(target, names);
    }

    private retiredIndexDropping = false;

    private async dropRetiredIndexes(target: BetterSqlite3.Database, names: string[]): Promise<void> {
        if (this.retiredIndexDropping) return;
        this.retiredIndexDropping = true;
        try {
            for (const name of names) {
                const started = Date.now();
                try {
                    for (const slice of retiredIndexSlices(target, name)) {
                        const result = await runSlices(this.purgeDeps(target, false), (limit) => withoutProtection(target, () => slice(limit)), BACKGROUND_PACE);
                        if (result === 'stopped') return;
                    }
                    dropRetiredIndexTable(target, name);
                    Logger.log(`[Tìm kiếm] Đã xoá chỉ mục tìm kiếm cũ ${name} (${Math.round((Date.now() - started) / 1000)} s ở nền)`);
                } catch (err: any) {
                    Logger.warn(`[Tìm kiếm] Không xoá được chỉ mục cũ ${name}: ${err?.message || err}`);
                }
            }
        } finally {
            this.retiredIndexDropping = false;
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // AI CONVERSATIONS — Chat history persistence per thread + assistant
    // ═══════════════════════════════════════════════════════════════════════

    /** Create or get the latest conversation for (zaloId, threadId, assistantId) */
    public getOrCreateAIConversation(zaloId: string, threadId: string, assistantId: string): any {
        if (!this.initialized) return null;
        try {
            // Find the latest conversation
            const existing = this.queryOne<any>(
                `SELECT * FROM ai_conversations WHERE zalo_id = ? AND thread_id = ? AND assistant_id = ? ORDER BY last_message_at DESC LIMIT 1`,
                [zaloId, threadId, assistantId]
            );
            if (existing) return existing;

            // Create a new one
            const id = `aiconv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            const now = Date.now();
            this.run(
                `INSERT INTO ai_conversations (id, zalo_id, thread_id, assistant_id, title, last_message_at, created_at, updated_at) VALUES (?, ?, ?, ?, '', ?, ?, ?)`,
                [id, zaloId, threadId, assistantId, now, now, now]
            );
            return this.queryOne<any>(`SELECT * FROM ai_conversations WHERE id = ?`, [id]);
        } catch (err: any) {
            Logger.error(`[DB] getOrCreateAIConversation: ${err.message}`);
            return null;
        }
    }

    /** Get all messages of 1 conversation */
    public getAIConversationMessages(conversationId: string): any[] {
        return this.runReadPlan(this.getAIConversationMessagesPlan(conversationId));
    }

    /** getAIConversationMessages in the read worker. */
    public getAIConversationMessagesAsync(...args: Parameters<DatabaseService['getAIConversationMessages']>): Promise<ReturnType<DatabaseService['getAIConversationMessages']>> {
        return this.runReadPlanAsync(this.getAIConversationMessagesPlan(...args), 'open');
    }

    private *getAIConversationMessagesPlan(conversationId: string): ReadPlan<any[]> {
        if (!this.initialized) return [];
        return yield readAll(`SELECT * FROM ai_conversation_messages WHERE conversation_id = ? ORDER BY created_at ASC`, [conversationId]);
    }

    /** Add a message to the conversation */
    public addAIConversationMessage(conversationId: string, role: string, content: string, segmentsJson?: string): void {
        if (!this.initialized) return;
        try {
            const now = Date.now();
            this.run(
                `INSERT INTO ai_conversation_messages (conversation_id, role, content, segments_json, created_at) VALUES (?, ?, ?, ?, ?)`,
                [conversationId, role, content, segmentsJson || null, now]
            );
            // Update last_message_at and title if this is the first message
            this.run(
                `UPDATE ai_conversations SET last_message_at = ?, updated_at = ? WHERE id = ?`,
                [now, now, conversationId]
            );
            // Auto-set the title from the first user message
            if (role === 'user') {
                const msgCount = this.queryOne<any>(`SELECT COUNT(*) as cnt FROM ai_conversation_messages WHERE conversation_id = ?`, [conversationId]);
                if (msgCount?.cnt === 1) {
                    const title = content.slice(0, 80) + (content.length > 80 ? '...' : '');
                    this.run(`UPDATE ai_conversations SET title = ? WHERE id = ? AND title = ''`, [title, conversationId]);
                }
            }
        } catch (err: any) {
            Logger.error(`[DB] addAIConversationMessage: ${err.message}`);
        }
    }

    /** Get the list of conversations of 1 thread */
    public getAIConversations(zaloId: string, threadId: string): any[] {
        if (!this.initialized) return [];
        try {
            return this.query<any>(
                `SELECT * FROM ai_conversations WHERE zalo_id = ? AND thread_id = ? ORDER BY last_message_at DESC`,
                [zaloId, threadId]
            );
        } catch (err: any) {
            Logger.error(`[DB] getAIConversations: ${err.message}`);
            return [];
        }
    }

    /** Delete a conversation + its messages */
    public deleteAIConversation(conversationId: string): void {
        if (!this.initialized) return;
        try {
            this.run(`DELETE FROM ai_conversation_messages WHERE conversation_id = ?`, [conversationId]);
            this.run(`DELETE FROM ai_conversations WHERE id = ?`, [conversationId]);
        } catch (err: any) {
            Logger.error(`[DB] deleteAIConversation: ${err.message}`);
        }
    }

    /** Delete all conversations of 1 thread */
    public deleteAIConversationsForThread(zaloId: string, threadId: string): void {
        if (!this.initialized) return;
        try {
            const convs = this.query<any>(`SELECT id FROM ai_conversations WHERE zalo_id = ? AND thread_id = ?`, [zaloId, threadId]);
            const commit = this.beginWriteBatch();
            try {
                for (const c of convs) {
                    this.run(`DELETE FROM ai_conversation_messages WHERE conversation_id = ?`, [c.id]);
                }
                this.run(`DELETE FROM ai_conversations WHERE zalo_id = ? AND thread_id = ?`, [zaloId, threadId]);
            } finally { commit(); }
        } catch (err: any) {
            Logger.error(`[DB] deleteAIConversationsForThread: ${err.message}`);
        }
    }
}

export default DatabaseService;
