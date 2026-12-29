/**
 * "Tải tin nhắn cũ" for personal Telegram, Instagram, WhatsApp and Facebook Pages: downloads every conversation active in the time range the
 * user picked, in the background on the machine that holds the connection, one run per account. Progress goes out as
 * `event:historySync` (Boss renderer); when the run ends, `event:messagesSynced` tells the employees to reload. Facebook has
 * its own service (FacebookHistorySyncService: Messenger pacing, E2EE, automatic catch-up) with the same status shape.
 *
 * A channel plugs in a driver: list the conversations active in the range, then load each one page by page until the start
 * of the range. Pages are saved by the channel's own history import (silent: no notification, no automation). The driver
 * waits between requests through ctx.wait, which stops at once when the run is cancelled.
 * Test: src/__tests__/chat/historyRangeSync.test.ts.
 */
import EventBroadcaster from '../../event/EventBroadcaster';
import Logger from '../../../utils/Logger';
import { tr, appLocale } from '../../../shared/i18n';
import type { MessagesSyncedEvent, MessagesSyncSource } from '../../../shared/chat/messagesSynced';
import {
  HISTORY_SYNC_EVENT, emptyHistorySyncProgress, isHistorySyncActive, normalizeHistoryRange,
  type HistorySyncChannel, type HistorySyncRange, type HistorySyncStatus,
} from '../../../shared/chat/historySync';

export interface HistoryThread {
  threadId: string;
  name?: string;
  /** Last activity (ms) when the list knows it. */
  lastActivity?: number;
}

export interface HistorySyncDriverContext {
  readonly range: HistorySyncRange;
  /** The run was cancelled: stop before the next request. */
  stopped(): boolean;
  /** Waits (shown in the dialog when long enough). false = cancelled meanwhile. */
  wait(ms: number, reason?: string): Promise<boolean>;
  /** One page was imported: `received` messages of the range, `saved` of them new to the machine. */
  page(threadId: string, received: number, saved: number): void;
  /** Status line while listing ("Đang lấy danh sách hội thoại… (40)"). */
  note(message: string): void;
}

export interface HistorySyncDriver {
  readonly channel: Exclude<HistorySyncChannel, 'facebook'>;
  /** Throws (its message is shown) when the account cannot download now, e.g. not connected. */
  ensureReady(accountId: string): void | Promise<void>;
  listThreads(accountId: string, ctx: HistorySyncDriverContext): Promise<HistoryThread[]>;
  syncThread(accountId: string, thread: HistoryThread, ctx: HistorySyncDriverContext): Promise<void>;
  /** Pause between two conversations (ms). */
  threadGapMs?(): number;
  /** An error that ends the whole run (session expired, checkpoint, phone away) instead of skipping one conversation. */
  isFatal?(err: unknown): boolean;
  /** Run start / end (WhatsApp keeps its per-request announcements quiet during a run). */
  onStart?(accountId: string): void;
  onEnd?(accountId: string): void;
}

interface Job {
  status: HistorySyncStatus;
  driver: HistorySyncDriver;
  cancelled: boolean;
  done?: Promise<void>;
}

/** At most one progress event per account in this time (pages can come fast); stage changes always go out. */
const EMIT_INTERVAL_MS = 400;
/** event:messagesSynced source per channel. */
const SYNC_SOURCE: Record<Exclude<HistorySyncChannel, 'facebook'>, MessagesSyncSource> = {
  telegram_user: 'telegram', instagram: 'instagram', whatsapp: 'whatsapp', facebook_page: 'facebook_page',
};
/** Pauses shorter than this are not shown. */
const SHOW_PAUSE_FROM_MS = 4_000;

/** Sleeps `ms`, waking early when `stop()` turns true. false = stopped. */
export async function sleepUnless(ms: number, stop: () => boolean, tickMs = 250): Promise<boolean> {
  const end = Date.now() + Math.max(0, ms);
  while (Date.now() < end) {
    if (stop()) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(tickMs, Math.max(0, end - Date.now()))));
  }
  return !stop();
}

export default class HistoryRangeSyncService {
  private static instance: HistoryRangeSyncService | null = null;
  private readonly jobs = new Map<string, Job>();
  private readonly lastEmit = new Map<string, number>();

  static getInstance(): HistoryRangeSyncService {
    if (!this.instance) this.instance = new HistoryRangeSyncService();
    return this.instance;
  }

  /** Tests. */
  static resetForTests(): void {
    this.instance = null;
  }

  getStatus(accountId: string): HistorySyncStatus | null {
    return this.jobs.get(accountId)?.status ?? null;
  }

  start(accountId: string, driver: HistorySyncDriver, range?: Partial<HistorySyncRange> | null): { success: boolean; status: HistorySyncStatus | null; error?: string } {
    if (!accountId) return { success: false, status: null, error: tr('Thiếu tài khoản') };
    const running = this.jobs.get(accountId);
    if (running && isHistorySyncActive(running.status)) {
      return { success: false, status: running.status, error: tr('Đang đồng bộ tài khoản này') };
    }
    const job: Job = {
      driver,
      cancelled: false,
      status: {
        ...emptyHistorySyncProgress(accountId, normalizeHistoryRange(range), 'range'),
        channel: driver.channel,
        stage: 'listing',
        message: tr('Đang lấy danh sách hội thoại…'),
        startedAt: Date.now(),
      },
    };
    this.jobs.set(accountId, job);
    this.emit(job, true);
    job.done = this.run(job).catch((err: any) => {
      if (isHistorySyncActive(job.status)) this.finish(job, 'failed', err?.message || String(err));
    });
    return { success: true, status: job.status };
  }

  cancel(accountId: string): { success: boolean; status: HistorySyncStatus | null } {
    const job = this.jobs.get(accountId);
    if (!job || !isHistorySyncActive(job.status)) return { success: false, status: job?.status ?? null };
    job.cancelled = true;
    job.status.message = tr('Đang dừng…');
    this.emit(job, true);
    return { success: true, status: job.status };
  }

  /** Waits for the run of this account to end (tests, app quit). */
  async whenIdle(accountId: string): Promise<void> {
    await this.jobs.get(accountId)?.done;
  }

  private emit(job: Job, force = false): void {
    const now = Date.now();
    const last = this.lastEmit.get(job.status.accountId) || 0;
    if (!force && now - last < EMIT_INTERVAL_MS) return;
    this.lastEmit.set(job.status.accountId, now);
    EventBroadcaster.emit(HISTORY_SYNC_EVENT, { ...job.status });
  }

  private context(job: Job): HistorySyncDriverContext {
    const s = job.status;
    return {
      range: s.range,
      stopped: () => job.cancelled,
      wait: async (ms: number, reason = 'pace') => {
        if (job.cancelled) return false;
        const shown = ms >= SHOW_PAUSE_FROM_MS;
        if (shown) {
          s.pausedUntil = Date.now() + ms;
          s.pauseReason = reason;
          this.emit(job, true);
        }
        const ok = await sleepUnless(ms, () => job.cancelled);
        if (shown) {
          s.pausedUntil = undefined;
          s.pauseReason = undefined;
          this.emit(job, true);
        }
        return ok;
      },
      page: (threadId: string, received: number, saved: number) => {
        s.messagesReceived += Math.max(0, received);
        if (saved > 0) {
          s.messagesSaved += saved;
          s.lastSavedThreadId = threadId;
        }
        this.emit(job);
      },
      note: (message: string) => {
        s.message = message;
        this.emit(job);
      },
    };
  }

  private async run(job: Job): Promise<void> {
    const s = job.status;
    const { driver } = job;
    const ctx = this.context(job);
    driver.onStart?.(s.accountId);
    try {
      await driver.ensureReady(s.accountId);
      const threads = await driver.listThreads(s.accountId, ctx);
      if (job.cancelled) return this.finish(job, 'cancelled');
      s.threadsTotal = threads.length;
      if (!threads.length) {
        s.message = tr('Không có hội thoại nào trong khoảng thời gian này');
        return this.finish(job, 'completed');
      }
      s.stage = 'syncing';
      s.message = tr('Đang tải tin nhắn {{v1}} hội thoại…', { v1: threads.length.toLocaleString(appLocale()) });
      this.emit(job, true);
      for (const thread of threads) {
        if (job.cancelled) return this.finish(job, 'cancelled');
        s.currentThreadName = thread.name || thread.threadId;
        this.emit(job);
        try {
          await driver.syncThread(s.accountId, thread, ctx);
        } catch (err: any) {
          if (driver.isFatal?.(err)) throw err;
          s.failedThreads += 1;
          Logger.warn(`[HistorySync:${driver.channel}:${s.accountId}] ${thread.threadId} failed: ${err?.code || ''} ${err?.message || err}`);
        }
        s.threadsDone += 1;
        this.emit(job);
        if (job.cancelled) return this.finish(job, 'cancelled');
        // Only before a next conversation (a pacer counts every switch it plans)
        if (s.threadsDone < threads.length) {
          const gap = driver.threadGapMs?.() ?? 0;
          if (gap > 0 && !(await ctx.wait(gap, 'thread'))) return this.finish(job, 'cancelled');
        }
      }
      this.finish(job, 'completed');
    } catch (err: any) {
      if (job.cancelled) this.finish(job, 'cancelled');
      else this.finish(job, 'failed', err?.message || String(err));
    } finally {
      driver.onEnd?.(s.accountId);
    }
  }

  private finish(job: Job, stage: 'completed' | 'failed' | 'cancelled', error?: string): void {
    const s = job.status;
    if (!isHistorySyncActive(s)) return;
    s.stage = stage;
    s.finishedAt = Date.now();
    s.currentThreadName = undefined;
    s.pausedUntil = undefined;
    s.pauseReason = undefined;
    if (error) s.error = error;
    const saved = s.messagesSaved.toLocaleString(appLocale());
    if (stage === 'completed') {
      if (s.threadsTotal > 0) s.message = tr('Đã đồng bộ {{v1}} hội thoại, {{saved}} tin mới', { v1: s.threadsDone.toLocaleString(appLocale()), saved });
    } else {
      s.message = stage === 'cancelled' ? tr('Đã dừng, đã lưu {{saved}} tin mới', { saved }) : error || tr('Đồng bộ thất bại');
    }
    Logger.log(`[HistorySync:${s.channel}:${s.accountId}] ${stage}: threads=${s.threadsDone}/${s.threadsTotal} received=${s.messagesReceived} saved=${s.messagesSaved} failed=${s.failedThreads}${error ? ` error=${error}` : ''}`);
    this.emit(job, true);
    // Pages were saved without an event per message: employees reload what they show (also after a stop or an error midway)
    if (s.messagesSaved > 0) {
      EventBroadcaster.emit('event:messagesSynced', { zaloId: s.accountId, source: SYNC_SOURCE[s.channel as keyof typeof SYNC_SOURCE] || 'telegram', inserted: s.messagesSaved, asked: true } satisfies MessagesSyncedEvent);
    }
  }
}
