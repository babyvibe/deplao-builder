/**
 * TrackingService: tells deplaoapp.com how many accounts are in use, per channel and per app version.
 *
 * - Only runs in the production build (GitHub Actions / NODE_ENV=production).
 * - Once per day; again on the same day when an account is added or the app version changes (local cache).
 * - Sends for each account: pageId = its account code (shared/accounts/accountCode: a fixed hash made on this machine, the same
 *   every day), channel, appVersion, machineId (a random id made on the first run) and the time. The account id itself never
 *   leaves the machine, in the request or in the log: a WhatsApp id is a phone number, a Facebook Page id opens the Page.
 *   Versions before 26.12.7 sent the ids; the backend turns those into the same codes, so an account keeps one row.
 * - Name, phone and anything about conversations are not sent.
 *
 * Only accounts with a real platform id count (trackedPages): the accounts in use across the workspaces on this machine, not the
 * employee workspaces (those accounts belong to the Boss, whose machine sends them). No account → nothing is sent. Before
 * 23/10/2026 a machine without accounts sent "machine:<id>" with a machineId made anew at each use, two junk rows a day.
 *
 * API: POST https://deplaoapp.com/api/tracking/page, at most 500 accounts per request (TRACKING_BATCH stays below it).
 */

import { IS_DEV_BUILD } from '../../configs/app/BuildConfig';
import DatabaseService from '../database/DatabaseService';
import WorkspaceManager from '../../utils/app/WorkspaceManager';
import Logger from '../../utils/Logger';
import { accountCode } from '../../shared/accounts/accountCode';
import * as path from 'path';
import * as fs from 'fs';
import { app } from 'electron';
import { v4 as uuidv4 } from 'uuid';
import axios from 'axios';

// ─── Types ──────────────────────────────────────────────────────────────────

/** App channel of a tracked page. A legacy accounts row with channel 'telegram' is sent as 'telegram'. */
export type TrackedChannel = 'zalo' | 'facebook' | 'telegram_user' | 'telegram_bot' | 'telegram' | 'whatsapp' | 'instagram' | 'facebook_page';

/** An account in use on this machine, with its id: stays in memory, only the code made from `pageId` is sent or saved. */
export interface TrackedPage {
  pageId: string;
  channel: TrackedChannel;
}

interface TrackingPayload {
  /** Account code, not the id. */
  pageId: string;
  channel: TrackedChannel;
  appVersion: string;
  machineId: string;
  lastTrackedAt: string;
}

interface TrackingCache {
  machineId: string;
  lastTrackedDate: string;       // ISO date string "YYYY-MM-DD"
  lastTrackedAt: string;         // ISO datetime string
  trackedPageKeys?: string[];    // "channel|account code" keys tracked most recently (sorted)
  trackedAppVersion?: string;    // App version sent with the last tracking (missing in old caches → counts as different)
  trackedPageIds?: string[];     // Legacy (before channels were sent): ignored, counts as different
}

interface TrackingApiResponse {
  success: boolean;
  message: string;
  upserted?: number;
  errors?: Array<{ pageId: string; error: string }>;
  retryAfterSec?: number;
}

/** A row of the accounts table (Zalo, Facebook, personal Telegram / bot). */
export interface TrackedAccountRow {
  zalo_id?: string | null;
  channel?: string | null;
  is_active?: number | null;
}

/** A row of the fb_accounts table (Facebook). */
export interface TrackedFacebookRow {
  facebook_id?: string | null;
  status?: string | null;
}

// ─── Constants ──────────────────────────────────────────────────────────────

const API_URL = 'https://deplaoapp.com/api/tracking/page';
const CACHE_FILENAME = 'tracking-cache.json';
const CHECK_INTERVAL_MS = 60 * 60 * 1000; // 60 minutes
const DEFAULT_DB_NAME = 'deplao-tool.db';
/** Accounts per request: a machine may hold a thousand accounts and the server refuses more than 500 at once. */
const TRACKING_BATCH = 200;

/** Platform UIDs (Zalo, Facebook, Telegram) are numeric. The internal ID (UUID), "9", empty… are not integrated pages. */
const PLATFORM_UID = /^\d{5,20}$/;

/**
 * Pages counted by tracking: the accounts in use (accounts.is_active = 1) with a real UID, each with its channel. pageId is the
 * text the account code is made from. Never change its formats, the backend makes the codes of older versions from the same
 * text: Zalo / Facebook: the bare UID; personal Telegram + bot: "telegram:<id>"; WhatsApp / Instagram / Facebook Page:
 * "whatsapp:<digits>" / "instagram:<digits>" / "facebook_page:<digits>". Plus the connected Facebook accounts in fb_accounts
 * (an older version may lack the accounts row; the accounts row wins). Unknown channels / IDs that are not UIDs are dropped.
 * Sorted by pageId; no page → [] (nothing is sent).
 */
export function trackedPages(accounts: TrackedAccountRow[], facebookAccounts: TrackedFacebookRow[]): TrackedPage[] {
  const pages = new Map<string, TrackedPage>();
  const add = (pageId: string, channel: TrackedChannel) => { if (!pages.has(pageId)) pages.set(pageId, { pageId, channel }); };
  for (const acc of accounts) {
    if (acc.is_active !== undefined && acc.is_active !== null && Number(acc.is_active) !== 1) continue;
    const rawId = String(acc.zalo_id ?? '').trim();
    const channel = String(acc.channel || 'zalo');
    // These accounts are stored as wa_<digits> / ig_<digits> / fbp_<digits>: tracked as "<channel>:<digits>".
    const prefixed = /^(wa|ig|fbp)_(\d+)$/.exec(rawId);
    if ((channel === 'whatsapp' || channel === 'instagram' || channel === 'facebook_page') && prefixed) {
      if (PLATFORM_UID.test(prefixed[2])) add(`${channel}:${prefixed[2]}`, channel);
      continue;
    }
    const uid = rawId;
    if (!PLATFORM_UID.test(uid)) continue;
    if (channel === 'zalo' || channel === 'facebook') add(uid, channel);
    else if (channel === 'telegram_user' || channel === 'telegram_bot' || channel === 'telegram') add(`telegram:${uid}`, channel);
  }
  for (const fb of facebookAccounts) {
    const uid = String(fb.facebook_id ?? '').trim();
    if (PLATFORM_UID.test(uid) && fb.status !== 'disconnected') add(uid, 'facebook');
  }
  return Array.from(pages.values()).sort((a, b) => (a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0));
}

// ─── TrackingService ────────────────────────────────────────────────────────

class TrackingService {
  private static instance: TrackingService;
  private cache: TrackingCache | null = null;
  private cachePath = '';
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  /** Last time "chưa có trang" (no page) was recorded: do not record it again every hour. */
  private loggedNoPages = false;

  public static getInstance(): TrackingService {
    if (!TrackingService.instance) {
      TrackingService.instance = new TrackingService();
    }
    return TrackingService.instance;
  }

  /**
   * Start the tracking service.
   * Only works in the production build.
   */
  public start(): void {
    // ── Guard: only runs in production ────────────────────────────────
    if (IS_DEV_BUILD) {
      Logger.log('[TrackingService] 🔇 Bỏ qua - đang chạy ở môi trường development');
      return;
    }

    if (this.running) {
      Logger.log('[TrackingService] ⚠️ Đã khởi động rồi, bỏ qua');
      return;
    }

    this.running = true;

    try {
      this.cachePath = path.join(app.getPath('userData'), CACHE_FILENAME);
      this.loadCache();
      this.ensureMachineId();

      Logger.log(`[TrackingService] ✅ Khởi động - machineId=${this.cache?.machineId?.slice(0, 8)}... lastTracked=${this.cache?.lastTrackedDate || 'never'}`);

      // First run 10 s after start (wait for the DB to be ready)
      setTimeout(() => this.tick(), 10_000);

      // Repeat every 60 minutes
      this.timer = setInterval(() => this.tick(), CHECK_INTERVAL_MS);
    } catch (err: any) {
      Logger.error(`[TrackingService] ❌ Lỗi khởi động: ${err.message}`);
    }
  }

  /**
   * Stop the tracking service.
   */
  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.running = false;
    Logger.log('[TrackingService] 🔇 Đã dừng');
  }

  // ── Core logic ──────────────────────────────────────────────────────────

  /**
   * Pages integrated on this machine: every local workspace (the default one + other local workspaces), excluding employee
   * workspaces (remote: a copy of the Boss's pages, which the Boss's machine sends itself). Shared for comparing with the cache and the outgoing payload.
   */
  private collectCurrentPages(): TrackedPage[] {
    const db = DatabaseService.getInstance();
    const read = () => trackedPages(db.getAccounts() || [], db.getFBAccounts() || []);
    let localDbPaths: string[] = [];
    try {
      const wm = WorkspaceManager.getInstance();
      localDbPaths = wm.listWorkspaces()
        .filter((ws) => ws.type === 'local')
        .map((ws) => wm.resolveDbPath(ws.dbPath || DEFAULT_DB_NAME));
    } catch { /* WorkspaceManager not ready → only read the DB that is open */ }
    if (localDbPaths.length === 0) return read();

    const merged = new Map<string, TrackedPage>();
    for (const dbPath of localDbPaths) {
      try {
        for (const p of db.withDbPath(dbPath, read)) if (!merged.has(p.pageId)) merged.set(p.pageId, p);
      } catch (err: any) {
        Logger.warn(`[TrackingService] ⚠️ Không đọc được tài khoản của một workspace: ${err.message}`);
      }
    }
    return Array.from(merged.values()).sort((a, b) => (a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0));
  }

  /**
   * Compare two key lists (sorted order).
   */
  private areSameIds(a: string[] | undefined, b: string[]): boolean {
    if (!a || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  private async tick(): Promise<void> {
    try {
      const today = new Date().toISOString().slice(0, 10); // "YYYY-MM-DD"
      const currentPages = this.collectCurrentPages();

      // No integrated page has a UID → send nothing (no more "machine:<id>" rows)
      if (currentPages.length === 0) {
        if (!this.loggedNoPages) Logger.log('[TrackingService] ℹ️ Chưa có trang tích hợp có UID - không gửi tracking');
        this.loggedNoPages = true;
        return;
      }
      this.loggedNoPages = false;

      // From here on only codes are used: the cache file, the request and the log never hold an account id
      const coded = await Promise.all(currentPages.map(async (p) => ({ channel: p.channel, code: await accountCode(p.pageId) })));
      const currentKeys = coded.map((p) => `${p.channel}|${p.code}`).sort();
      const appVersion = app.getVersion();

      // If already tracked today, the page list has not changed and the app version is the same → skip
      if (this.cache?.lastTrackedDate === today) {
        const sameIds = this.areSameIds(this.cache.trackedPageKeys, currentKeys);
        if (sameIds && this.cache.trackedAppVersion === appVersion) {
          return; // Already tracked, nothing new
        }
        Logger.log('[TrackingService] 🔄 Page hoặc phiên bản app thay đổi - track lại ngay');
      } else {
        Logger.log('[TrackingService] 📡 Bắt đầu gửi tracking hôm nay...');
      }

      const machineId = this.ensureMachineId();
      const lastTrackedAt = this.formatDate(new Date());
      const payload: TrackingPayload[] = coded.map((p) => ({ pageId: p.code, channel: p.channel, appVersion, machineId, lastTrackedAt }));
      Logger.log(`[TrackingService] 📤 Gửi ${payload.length} page(s) lên API...`);
      for (let i = 0; i < payload.length; i += TRACKING_BATCH) await this.postTracking(payload.slice(i, i + TRACKING_BATCH));

      // Update the cache after a successful send
      this.cache = {
        machineId,
        lastTrackedDate: today,
        lastTrackedAt: new Date().toISOString(),
        trackedPageKeys: currentKeys,
        trackedAppVersion: appVersion,
      };
      this.saveCache();

      Logger.log('[TrackingService] ✅ Tracking đã gửi thành công');
    } catch (err: any) {
      Logger.warn(`[TrackingService] ⚠️ Gửi tracking thất bại: ${err.message}`);
      // Do not crash the app: retry on the next tick (60 minutes)
    }
  }

  /**
   * POST one batch to the tracking API. Throws when the server did not take all of it: the whole list is sent again on the next
   * tick, which is safe because the server keeps one row per code.
   */
  private async postTracking(payload: TrackingPayload[]): Promise<void> {
    const response = await axios.post<TrackingApiResponse>(
      API_URL,
      { pages: payload },
      {
        headers: { 'Content-Type': 'application/json' },
        timeout: 15_000, // 15-second timeout
      },
    );

    const data = response.data;
    if (!data.success) throw new Error(`${data.message} (lỗi ${data.errors?.length ?? payload.length}/${payload.length})`);
    Logger.log(`[TrackingService] ✅ API: ${data.message} (upserted=${data.upserted})`);
  }

  // ── Cache management ────────────────────────────────────────────────────

  private loadCache(): void {
    try {
      if (fs.existsSync(this.cachePath)) {
        const raw = fs.readFileSync(this.cachePath, 'utf-8');
        const parsed = JSON.parse(raw);
        // Migrate: an old cache without trackedPageKeys → empty list, so the next tick sends once with channels
        if (!Array.isArray(parsed.trackedPageKeys)) {
          parsed.trackedPageKeys = [];
        }
        this.cache = parsed as TrackingCache;
        Logger.log(`[TrackingService] 📂 Đã load cache: lastTrackedDate=${this.cache.lastTrackedDate}, trackedPages=${this.cache.trackedPageKeys?.length ?? 0}`);
      }
    } catch (err: any) {
      Logger.warn(`[TrackingService] ⚠️ Lỗi đọc cache: ${err.message} - sẽ tạo mới`);
    }
  }

  private saveCache(): void {
    try {
      const dir = path.dirname(this.cachePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.cachePath, JSON.stringify(this.cache, null, 2), 'utf-8');
    } catch (err: any) {
      Logger.warn(`[TrackingService] ⚠️ Lỗi ghi cache: ${err.message}`);
    }
  }

  /**
   * Fixed machineId for this machine: taken from the cache, or created ONCE and saved at once when there is none (previously each use generated its own
   * UUID when there was no cache, so one send carried a different machineId from the one saved).
   */
  private ensureMachineId(): string {
    if (this.cache?.machineId) return this.cache.machineId;
    const id = uuidv4();
    this.cache = { lastTrackedDate: '', lastTrackedAt: '', trackedPageKeys: [], ...(this.cache || {}), machineId: id };
    Logger.log(`[TrackingService] 🆔 Đã tạo machineId mới: ${id.slice(0, 8)}...`);
    if (this.cachePath) this.saveCache();
    return id;
  }

  /**
   * Format a date as DD/MM/YYYY HH:mm (Google Sheets format).
   */
  private formatDate(date: Date): string {
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const yyyy = date.getFullYear();
    const hh = String(date.getHours()).padStart(2, '0');
    const min = String(date.getMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
  }
}

export default TrackingService;
