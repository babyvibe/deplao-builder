import DatabaseService from '../database/DatabaseService';
import EventBroadcaster from '../event/EventBroadcaster';
import Logger from '../../utils/Logger';
import AccountSendQueue from '../workflow/AccountSendQueue';
import { BULK_RECIPIENT_GAP_SECONDS } from '../workflow/recipientPacing';
import type { ErpNotification, ErpNotificationType } from '../../models/erp';
import { erpWhenText } from '../../shared/erp/erpNotifyText';
import {
  ERP_ZALO_DAILY_CAP, ERP_ZALO_SETTING_KEYS, erpZaloMessageText, mergeErpZaloSettings, parseErpZaloSettings, zaloPhoneDigits,
  type ErpZaloNotifySettings, type ErpZaloNotifyStatus, type ErpZaloRecipient, type ErpZaloRecipientState, type ErpZaloSendLog,
} from '../../shared/erp/erpZaloNotify';
import { erpPersonName } from './erpPeople';
import { tr } from '../../shared/i18n';

/** The Zalo message recipient, read from the DB when queued (the send runs a few seconds later, and the DB may have changed workspace by then). */
interface ZaloTarget {
  accountId: string;
  employeeId: string;
  name: string;
  /** Normalised phone number (zaloPhoneDigits). */
  phone: string;
}

/** Result of sending one Zalo message: `error` = the text for the user when it could not be sent. */
export interface ErpZaloDelivery { ok: boolean; error?: string }

/** Notifications deleted per step. */
const DELETE_ROWS = 300;

export default class ErpNotificationService {
  private static instance: ErpNotificationService;
  private dueSoonTimer: ReturnType<typeof setInterval> | null = null;
  private overdueTimer: ReturnType<typeof setInterval> | null = null;
  /** task_id → Set of yyyy-mm-dd markers already notified. */
  private dueSoonSeen: Map<string, Set<string>> = new Map();

  static getInstance(): ErpNotificationService {
    if (!this.instance) this.instance = new ErpNotificationService();
    return this.instance;
  }

  private db() { return DatabaseService.getInstance(); }

  notify(
    recipientId: string,
    type: ErpNotificationType,
    title: string,
    body: string = '',
    link: string = '',
    payload: Record<string, any> = {},
  ): ErpNotification {
    const now = Date.now();
    const newId = this.db().runInsert(
      `INSERT INTO erp_notifications (recipient_id, type, title, body, link, payload, read, created_at)
       VALUES (?,?,?,?,?,?,0,?)`,
      [recipientId, type, title, body, link, JSON.stringify(payload), now]
    );
    const row = this.db().queryOne<ErpNotification>(
      `SELECT * FROM erp_notifications WHERE id = ?`, [newId]
    )!;
    EventBroadcaster.emit('erp:event:notification', { notification: row });

    // Sent along via Zalo according to the Task Management settings (on + the selected notification types). payload.channels is now only
    // saved info; it no longer decides whether to send via Zalo.
    this.queueZalo(recipientId, type, title, body);
    return row;
  }

  listInbox(recipientId: string, unreadOnly = false, opts: { limit?: number; offset?: number } = {}): Promise<ErpNotification[]> {
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
    const offset = Math.max(opts.offset ?? 0, 0);
    const sql = unreadOnly
      ? `SELECT * FROM erp_notifications WHERE recipient_id = ? AND read = 0 ORDER BY created_at DESC LIMIT ? OFFSET ?`
      : `SELECT * FROM erp_notifications WHERE recipient_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`;
    return this.db().queryAsync<ErpNotification>(sql, [recipientId, limit, offset]);
  }

  /**
   * Marks as read. `recipientId` → only that person's notifications (other people's notification ids are ignored): the IPC handler
   * always passes the caller's identity; before, it worked by any id → an employee (REST) could mark / delete another person's inbox.
   */
  markRead(ids: number[], recipientId?: string): void {
    if (!ids.length) return;
    const placeholders = ids.map(() => '?').join(',');
    if (recipientId === undefined) {
      this.db().run(`UPDATE erp_notifications SET read = 1 WHERE id IN (${placeholders})`, ids);
      return;
    }
    this.db().run(`UPDATE erp_notifications SET read = 1 WHERE id IN (${placeholders}) AND recipient_id = ?`, [...ids, recipientId]);
  }

  markAllRead(recipientId: string): void {
    this.db().run(`UPDATE erp_notifications SET read = 1 WHERE recipient_id = ? AND read = 0`, [recipientId]);
  }

  /** Delete a notification: `recipientId` works like markRead, only that person's notifications. */
  delete(ids: number[], recipientId?: string): void {
    if (!ids.length) return;
    const placeholders = ids.map(() => '?').join(',');
    if (recipientId === undefined) {
      this.db().run(`DELETE FROM erp_notifications WHERE id IN (${placeholders})`, ids);
      return;
    }
    this.db().run(`DELETE FROM erp_notifications WHERE id IN (${placeholders}) AND recipient_id = ?`, [...ids, recipientId]);
  }

  /** A few hundred at a time: somebody who never cleared the bell has thousands. */
  async deleteAll(recipientId: string): Promise<void> {
    const db = this.db();
    while (db.runChanges(
      `DELETE FROM erp_notifications WHERE id IN (SELECT id FROM erp_notifications WHERE recipient_id = ? LIMIT ?)`,
      [recipientId, DELETE_ROWS]) === DELETE_ROWS) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
  }

  getUnreadCount(recipientId: string): number {
    const row = this.db().queryOne<any>(
      `SELECT COUNT(*) as cnt FROM erp_notifications WHERE recipient_id = ? AND read = 0`,
      [recipientId]
    );
    return row?.cnt ?? 0;
  }

  // ─── Schedulers (Phase 2) ─────────────────────────────────────────────────

  /**
   * Start due-soon (1m) + overdue (hourly) crons. Idempotent - safe to call twice.
   */
  startSchedulers(): void {
    if (this.dueSoonTimer) clearInterval(this.dueSoonTimer);
    if (this.overdueTimer) clearInterval(this.overdueTimer);
    this.dueSoonTimer = setInterval(() => { void this._runDueSoonScan(); }, 60_000);
    this.overdueTimer = setInterval(() => { void this._runOverdueScan(); }, 60 * 60_000);
    // Run once shortly after start to pick up immediate tasks.
    setTimeout(() => { void this._runDueSoonScan(); void this._runOverdueScan(); }, 5_000);
    Logger.log('[ErpNotificationService] schedulers started (due-soon/60s, overdue/1h)');
  }

  stopSchedulers(): void {
    if (this.dueSoonTimer) { clearInterval(this.dueSoonTimer); this.dueSoonTimer = null; }
    if (this.overdueTimer) { clearInterval(this.overdueTimer); this.overdueTimer = null; }
  }

  private _todayKey(): string {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }

  private async _runDueSoonScan(): Promise<void> {
    try {
      const now = Date.now();
      const soon = now + 60 * 60_000; // next 60m
      const rows = await this.db().queryAsync<any>(
        `SELECT t.id, t.title, t.due_date,
                (SELECT GROUP_CONCAT(employee_id) FROM erp_task_assignees WHERE task_id = t.id) AS assignees
         FROM erp_tasks t
         WHERE t.archived = 0
           AND t.status NOT IN ('done','cancelled')
           AND t.due_date IS NOT NULL
           AND t.due_date BETWEEN ? AND ?`,
        [now, soon]
      );
      const todayKey = this._todayKey();
      for (const r of rows) {
        const seen = this.dueSoonSeen.get(r.id) ?? new Set<string>();
        if (seen.has(todayKey)) continue;
        const assignees: string[] = r.assignees ? r.assignees.split(',') : [];
        for (const empId of assignees) {
          try {
            this.notify(
              empId, 'task_due_soon',
              tr('Task sắp đến hạn: {{title}}', { title: r.title }),
              tr('Hạn: {{v1}}', { v1: erpWhenText(Number(r.due_date), false, now) }),
              `erp://task/${r.id}`,
              { taskId: r.id, channels: ['toast', 'zalo'] }
            );
          } catch { /* ignore */ }
        }
        seen.add(todayKey); this.dueSoonSeen.set(r.id, seen);
      }
    } catch (err: any) {
      Logger.warn(`[ErpNotificationService] due-soon scan error: ${err.message}`);
    }
  }

  private async _runOverdueScan(): Promise<void> {
    try {
      // Only fire once per day per assignee at 09:00–10:00 local
      const now = new Date();
      const hour = now.getHours();
      if (hour !== 9) return;
      const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
      const rows = await this.db().queryAsync<any>(
        `SELECT GROUP_CONCAT(t.title, '||') AS titles, a.employee_id, COUNT(*) AS cnt
         FROM erp_tasks t
         JOIN erp_task_assignees a ON a.task_id = t.id
         WHERE t.archived = 0
           AND t.status NOT IN ('done','cancelled')
           AND t.due_date IS NOT NULL AND t.due_date < ?
         GROUP BY a.employee_id`,
        [todayStart.getTime()]
      );
      const todayKey = this._todayKey();
      for (const r of rows) {
        const dedupeKey = `overdue:${r.employee_id}:${todayKey}`;
        const exists = this.db().queryOne<any>(
          `SELECT 1 AS x FROM erp_notifications
           WHERE recipient_id = ? AND type = 'task_overdue'
             AND created_at >= ?`,
          [r.employee_id, todayStart.getTime()]
        );
        if (exists) continue;
        const titles = String(r.titles || '').split('||').filter(Boolean);
        const more = Number(r.cnt) > 3 ? tr(' và {{v1}} task khác', { v1: Number(r.cnt) - 3 }) : '';
        this.notify(
          r.employee_id, 'task_overdue',
          tr('{{cnt}} task quá hạn', { cnt: r.cnt }),
          `${titles.slice(0, 3).join(', ')}${more}`,
          'erp://tasks/overdue',
          { count: r.cnt, channels: ['toast', 'zalo'], dedupeKey }
        );
      }
    } catch (err: any) {
      Logger.warn(`[ErpNotificationService] overdue scan error: ${err.message}`);
    }
  }

  // ─── Zalo notifications (Task Management → Settings) ─────────────────────

  /** Phone → Zalo uid looked up, per sending account (`${account}|${number}`): the uid, or null = the number has no Zalo (look up again after the TTL) */
  private zaloUidCache: Map<string, { uid: string | null; at: number }> = new Map();
  private zaloUidInflight: Map<string, Promise<string | null>> = new Map();
  /** Recently sent messages, newest first (shown on the Settings page; this run only). */
  private zaloLog: ErpZaloSendLog[] = [];
  /** Number of messages waiting for their turn in the account's send queue. */
  private zaloPending = 0;
  /** `${day}|${recipient}` → number of messages queued for sending that day (max ERP_ZALO_DAILY_CAP). */
  private zaloDaily: Map<string, number> = new Map();

  getZaloSettings(): ErpZaloNotifySettings {
    const keys = Object.values(ERP_ZALO_SETTING_KEYS);
    const rows = this.db().query<{ key: string; value: string | null }>(
      `SELECT key, value FROM app_settings WHERE key IN (${keys.map(() => '?').join(',')})`, keys,
    ) || [];
    const value = (key: string) => rows.find(row => row.key === key)?.value ?? null;
    return parseErpZaloSettings({
      enabled: value(ERP_ZALO_SETTING_KEYS.enabled),
      accountId: value(ERP_ZALO_SETTING_KEYS.accountId),
      types: value(ERP_ZALO_SETTING_KEYS.types),
    });
  }

  /** Save the settings (only the fields that are sent). Changing the account → it must be a Zalo account in the app; turning it on without choosing an account → error. */
  setZaloSettings(patch: unknown): ErpZaloNotifySettings {
    const current = this.getZaloSettings();
    const next = mergeErpZaloSettings(current, patch);
    if (next.accountId && next.accountId !== current.accountId) {
      const problem = this.zaloAccountProblem(next.accountId);
      if (problem) throw new Error(problem);
    }
    if (next.enabled && !next.accountId) throw new Error(tr('Chọn tài khoản Zalo gửi trước khi bật'));
    const db = this.db();
    db.setSetting(ERP_ZALO_SETTING_KEYS.enabled, next.enabled ? '1' : '0');
    db.setSetting(ERP_ZALO_SETTING_KEYS.accountId, next.accountId);
    db.setSetting(ERP_ZALO_SETTING_KEYS.types, JSON.stringify(next.types));
    Logger.log(`[ErpNotificationService] Zalo: ${next.enabled ? 'bật' : 'tắt'}, tài khoản ${next.accountId || '-'}, ${next.types.length} loại`);
    return next;
  }

  /** State for the Settings page: the settings, the sending account (connected or not), the recipients, recent messages. */
  getZaloStatus(): ErpZaloNotifyStatus {
    const settings = this.getZaloSettings();
    return {
      settings,
      account: settings.accountId ? this.zaloAccountInfo(settings.accountId) : null,
      recipients: this.zaloRecipients(settings.accountId),
      recent: this.zaloLog.slice(),
      pending: this.zaloPending,
      gapSeconds: { min: BULK_RECIPIENT_GAP_SECONDS.min, max: BULK_RECIPIENT_GAP_SECONDS.max },
      dailyCap: ERP_ZALO_DAILY_CAP,
    };
  }

  /**
   * Test send (Settings page): one message to an employee from the selected account, even when it is not turned on. It joins the account's
   * queue; if the queue is longer than ZALO_TEST_WAIT_MS → report busy and skip this turn (never sent late).
   */
  async sendZaloTest(employeeId: string): Promise<ErpZaloDelivery> {
    const settings = this.getZaloSettings();
    if (!settings.accountId) return { ok: false, error: tr('Chưa chọn tài khoản Zalo gửi') };
    const target = this.zaloTarget(employeeId, settings.accountId);
    if (typeof target === 'string') return { ok: false, error: target };
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const busy = new Promise<ErpZaloDelivery>((resolve) => {
      timer = setTimeout(() => {
        cancelled = true;
        resolve({ ok: false, error: tr('Tài khoản Zalo đang bận gửi tin khác, thử lại sau ít phút') });
      }, ZALO_TEST_WAIT_MS);
    });
    const text = erpZaloMessageText(tr('Tin thử từ Quản lý công việc'), tr('Thông báo công việc sẽ gửi vào Zalo này.'));
    const result = await Promise.race([this.enqueueZalo(target, text, () => cancelled), busy])
      .finally(() => { if (timer) clearTimeout(timer); });
    this.logZalo({
      at: Date.now(), employeeId, name: target.name, title: tr('Tin thử'), ok: result.ok, test: true,
      ...(result.ok ? {} : { error: result.error }),
    });
    return result;
  }

  /**
   * A notification just created → a Zalo message to the recipient if Settings has this type turned on. Reads the DB right away (settings, phone, account), then sends
   * through the account's queue (AccountSendQueue, shared with auto-replies): 5 - 10 seconds apart, each person at most
   * ERP_ZALO_DAILY_CAP messages / day. Never throws (the in-app notification is still created).
   */
  private queueZalo(recipientId: string, type: ErpNotificationType, title: string, body: string): void {
    try {
      if (isEmployeeMachine()) return; // the employee machine has no Zalo connection; Boss sends
      const settings = this.getZaloSettings();
      if (!settings.enabled || !settings.accountId || !settings.types.includes(type)) return;
      const target = this.zaloTarget(recipientId, settings.accountId);
      if (typeof target === 'string') return; // no phone number yet… → the Settings page shows it in the recipient list
      if (!this.takeZaloDailySlot(recipientId)) {
        this.logZalo({
          at: Date.now(), employeeId: recipientId, name: target.name, title, ok: false, skipped: true,
          error: tr('Đã đủ {{ERP_ZALO_DAILY_CAP}} tin hôm nay, chỉ báo trong app', { ERP_ZALO_DAILY_CAP }),
        });
        return;
      }
      void this.enqueueZalo(target, erpZaloMessageText(title, body)).then((result) => {
        this.logZalo({
          at: Date.now(), employeeId: recipientId, name: target.name, title, ok: result.ok,
          ...(result.ok ? {} : { error: result.error }),
        });
        if (!result.ok) Logger.warn(`[ErpNotificationService] Zalo → ${recipientId}: ${result.error}`);
      });
    } catch (err: any) {
      Logger.warn(`[ErpNotificationService] Zalo: ${err?.message || err}`);
    }
  }

  /** Reason the account cannot send ('' = it can). */
  private zaloAccountProblem(accountId: string): string {
    const account = this.db().queryOne<{ channel?: string | null }>(`SELECT channel FROM accounts WHERE zalo_id = ?`, [accountId]);
    if (!account) return tr('Không tìm thấy tài khoản gửi trong app');
    if (account.channel && account.channel !== 'zalo') return tr('Tài khoản gửi phải là tài khoản Zalo');
    return '';
  }

  /** Recipient + sending account usable → the send info; otherwise the reason. */
  private zaloTarget(employeeId: string, accountId: string): ZaloTarget | string {
    const problem = this.zaloAccountProblem(accountId);
    if (problem) return problem;
    const profile = this.db().queryOne<{ phone?: string | null }>(
      `SELECT phone FROM erp_employee_profiles WHERE employee_id = ?`, [employeeId],
    );
    const phone = zaloPhoneDigits(profile?.phone);
    if (!phone) return tr('Chưa có SĐT trong hồ sơ Nhân sự');
    return { accountId, employeeId, name: erpPersonName(employeeId), phone };
  }

  private takeZaloDailySlot(employeeId: string): boolean {
    const today = this._todayKey();
    const key = `${today}|${employeeId}`;
    const used = this.zaloDaily.get(key) ?? 0;
    if (used >= ERP_ZALO_DAILY_CAP) return false;
    if (!used) {
      // New day: drop the counts from earlier days
      for (const k of [...this.zaloDaily.keys()]) if (!k.startsWith(`${today}|`)) this.zaloDaily.delete(k);
    }
    this.zaloDaily.set(key, used + 1);
    return true;
  }

  private enqueueZalo(target: ZaloTarget, text: string, isCancelled: () => boolean = () => false): Promise<ErpZaloDelivery> {
    this.zaloPending += 1;
    const { min, max } = BULK_RECIPIENT_GAP_SECONDS;
    return AccountSendQueue.getInstance()
      .enqueue<ErpZaloDelivery>(
        target.accountId,
        () => (isCancelled() ? Promise.resolve<ErpZaloDelivery>({ ok: false, error: tr('Đã huỷ') }) : this.deliverZalo(target, text)),
        min * 1000,
        max * 1000,
      )
      .catch((err: any): ErpZaloDelivery => ({ ok: false, error: err?.message || String(err) }))
      .finally(() => { this.zaloPending -= 1; });
  }

  /**
   * Sends a 1-1 message over the account's running Zalo connection (ConnectionManager, like the CRM campaigns): looks up the uid by phone number
   * → sendMessage. Never throws: an error is returned as `{ ok: false, error }` (the text for the user).
   */
  private async deliverZalo(target: ZaloTarget, text: string): Promise<ErpZaloDelivery> {
    let api: any;
    try { api = zaloApiOf(target.accountId); } catch { api = undefined; }
    if (!api) return { ok: false, error: tr('Tài khoản Zalo gửi chưa kết nối') };
    let uid: string | null;
    try {
      uid = await this.resolveZaloUid(api, target.accountId, target.phone);
    } catch (err: any) {
      return { ok: false, error: tr('Không tìm được SĐT trên Zalo: {{v1}}', { v1: err?.message || err }) };
    }
    if (!uid) return { ok: false, error: tr('SĐT chưa có Zalo hoặc đã tắt tìm qua SĐT') };
    if (uid === target.accountId) return { ok: false, error: tr('SĐT này là của chính tài khoản gửi') };
    try {
      await withTimeout(api.sendMessage({ msg: text }, uid, 0 /* ThreadType.User */), ZALO_BOT_TIMEOUT_MS);
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: zaloSendErrorText(err) };
    }
  }

  /**
   * Phone number (normalised) → Zalo uid (findUser). Zalo limits how many phone lookups are allowed per day, so the result is cached: found → cached for the whole
   * session; no Zalo account → retried after ZALO_NOT_FOUND_TTL_MS; network errors are not cached. Two lookups of the same number at the same time share one call.
   */
  private async resolveZaloUid(api: any, accountId: string, phone: string): Promise<string | null> {
    const key = `${accountId}|${phone}`;
    const cached = this.zaloUidCache.get(key);
    if (cached && (cached.uid || Date.now() - cached.at < ZALO_NOT_FOUND_TTL_MS)) return cached.uid;
    const pending = this.zaloUidInflight.get(key);
    if (pending) return pending;
    const lookup = (async () => {
      const found: any = await withTimeout(api.findUser(phone), ZALO_BOT_TIMEOUT_MS);
      const uid = found?.uid ? String(found.uid) : null;
      this.zaloUidCache.set(key, { uid, at: Date.now() });
      return uid;
    })().finally(() => { this.zaloUidInflight.delete(key); });
    this.zaloUidInflight.set(key, lookup);
    return lookup;
  }

  private zaloAccountInfo(accountId: string): NonNullable<ErpZaloNotifyStatus['account']> {
    const row = this.db().queryOne<{ full_name?: string | null; channel?: string | null }>(
      `SELECT full_name, channel FROM accounts WHERE zalo_id = ?`, [accountId],
    );
    if (!row) return { id: accountId, name: accountId, ready: false, missing: true };
    let ready = false;
    try { ready = !!zaloApiOf(accountId); } catch { ready = false; }
    return {
      id: accountId,
      name: String(row.full_name ?? '').trim() || accountId,
      ready,
      ...(row.channel && row.channel !== 'zalo' ? { notZalo: true } : {}),
    };
  }

  /** Active employees (+ the Boss if they have an HR profile) with the phone number in their profile and the Zalo lookup state. */
  private zaloRecipients(accountId: string): ErpZaloRecipient[] {
    let rows: Array<{ employee_id: string; display_name?: string | null; phone?: string | null }> = [];
    try {
      rows = this.db().query<{ employee_id: string; display_name?: string | null; phone?: string | null }>(
        `SELECT e.employee_id, e.display_name, p.phone
         FROM employees e LEFT JOIN erp_employee_profiles p ON p.employee_id = e.employee_id
         WHERE e.is_active = 1
         ORDER BY e.display_name COLLATE NOCASE`,
      ) || [];
    } catch { rows = []; }
    // The Boss gets notifications when acting as the leave approver, or the calendar event organiser…: included in the list once an HR profile exists
    const boss = this.db().queryOne<{ phone?: string | null }>(`SELECT phone FROM erp_employee_profiles WHERE employee_id = 'boss'`);
    const people = boss ? [{ employee_id: 'boss', display_name: 'Boss', phone: boss.phone }, ...rows] : rows;
    const now = Date.now();
    return people.map((person): ErpZaloRecipient => {
      const employeeId = String(person.employee_id);
      const phone = String(person.phone ?? '').trim();
      const digits = zaloPhoneDigits(phone);
      const cached = accountId && digits ? this.zaloUidCache.get(`${accountId}|${digits}`) : undefined;
      const state: ErpZaloRecipientState = !digits ? 'no_phone'
        : cached?.uid ? 'ok'
          : cached && now - cached.at < ZALO_NOT_FOUND_TTL_MS ? 'not_found'
            : 'unchecked';
      const last = this.zaloLog.find(entry => entry.employeeId === employeeId);
      return {
        employeeId,
        name: String(person.display_name ?? '').trim() || employeeId,
        phone,
        state,
        ...(last ? { last: { at: last.at, ok: last.ok, ...(last.error ? { error: last.error } : {}) } } : {}),
      };
    });
  }

  private logZalo(entry: ErpZaloSendLog): void {
    this.zaloLog.unshift(entry);
    if (this.zaloLog.length > ZALO_LOG_MAX) this.zaloLog.length = ZALO_LOG_MAX;
  }
}

/** If Zalo does not reply within this time → give up (as in the CRM campaigns), so the call never hangs */
const ZALO_BOT_TIMEOUT_MS = 15_000;
/** A phone number with no Zalo account: look again after 6 hours (the employee may have just created Zalo / changed the number) */
const ZALO_NOT_FOUND_TTL_MS = 6 * 60 * 60_000;
/** Test send waits its turn for at most this long (if the account's queue is long → report busy). */
const ZALO_TEST_WAIT_MS = 60_000;
/** Number of messages kept in "Gửi gần đây" (Recently sent). */
const ZALO_LOG_MAX = 30;

/** The running Zalo connection of the account. Lazy require: avoids an import cycle, zca-js is only loaded when really needed. */
function zaloApiOf(accountId: string): any {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ConnectionManager = require('../../utils/connection/ConnectionManager').default;
  return ConnectionManager.getConnection(accountId)?.api;
}

/** Employee machine (Boss connection): no direct Zalo connection, so the Boss sends. */
function isEmployeeMachine(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('../../utils/app/AppModeManager').default.getInstance().getMode() === 'employee';
  } catch {
    return false;
  }
}

/** Zalo error on send → text for the user; errors like "chỉ nhận tin từ bạn bè" (only accepts messages from friends) also suggest sending a friend request (same codes as the CRM campaigns). */
function zaloSendErrorText(err: any): string {
  const message = String(err?.message || err || tr('Lỗi không rõ'));
  const code = Number(err?.code ?? err?.errorCode ?? err?.error_code);
  const lower = message.toLowerCase();
  const strangerBlocked = [4, 9, 214, 216, 576, 579].includes(code)
    || ['chặn', 'block', 'stranger', 'bạn bè', 'not friend'].some(word => lower.includes(word));
  return strangerBlocked
    ? tr('{{message}} (có thể người nhận chỉ nhận tin từ bạn bè: kết bạn Zalo với tài khoản gửi)', { message })
    : message;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(tr('Zalo không trả lời sau {{v1}} giây', { v1: ms / 1000 }))), ms);
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}
