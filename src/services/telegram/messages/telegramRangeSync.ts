/**
 * "Tải tin nhắn cũ" for personal Telegram (driver of HistoryRangeSyncService). The dialog list comes from Telegram (main list
 * + archived, newest first, stopping at the first dialog older than the range). Each chat then loads page by page from the
 * end of the range down to its start through getMessages, the same import as "Tải tin nhắn" (rows stored silently, media
 * left to the on-view repair), at most 5,000 messages per chat. GramJS sleeps through short flood waits by itself; a longer
 * one pauses the run (shown in the dialog) and tries the page again once.
 * Test: src/__tests__/telegram/telegramRangeSync.test.ts.
 */
import { tr } from '../../../shared/i18n';
import type { HistorySyncDriver, HistoryThread } from '../../chat/history/HistoryRangeSyncService';

/** Messages per request (Telegram's page). */
const PAGE_SIZE = 100;
/** Per chat: 50 pages × 100 = 5,000 messages, the cap of "Tải tin nhắn". */
const THREAD_PAGES_MAX = 50;
/** Between two pages of one chat. */
const PAGE_GAP_MS = 1_200;
/** Between two chats. */
const THREAD_GAP_MS = 1_500;
/** Longer flood waits end the run instead of holding it for ages. */
const FLOOD_WAIT_MAX_MS = 10 * 60_000;
/** The session is gone or the connection dropped: every next chat would fail the same way. */
const FATAL_ERROR = /AUTH_KEY_UNREGISTERED|AUTH_KEY_DUPLICATED|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|Not connected/i;

type ListenerModule = typeof import('../TelegramUserListener');

function listener(): ListenerModule {
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  return require('../TelegramUserListener') as ListenerModule;
}

/** "A wait of 420 seconds is required" / FLOOD_WAIT_420 → ms (0 = not a flood wait). */
export function telegramFloodWaitMs(error: unknown): number {
  const match = /wait of (\d+) seconds|FLOOD_WAIT_(\d+)/i.exec(String(error || ''));
  const seconds = match ? Number(match[1] || match[2]) : 0;
  return seconds > 0 ? seconds * 1000 : 0;
}

function telegramError(message: unknown): Error {
  const text = String(message || 'Telegram error');
  const err: any = new Error(text);
  if (FATAL_ERROR.test(text)) err.code = 'TG_FATAL';
  return err;
}

export function telegramHistoryDriverFor(_accountId: string): HistorySyncDriver {
  return {
    channel: 'telegram_user',

    ensureReady(id) {
      if (!listener().isConnected(id)) {
        const err: any = new Error(tr('Tài khoản Telegram chưa kết nối, kết nối lại rồi tải'));
        err.code = 'TG_FATAL';
        throw err;
      }
    },

    async listThreads(id, ctx) {
      ctx.note(tr('Đang lấy danh sách hội thoại…'));
      let dialogs;
      try {
        dialogs = await listener().listTelegramDialogsForHistory(id, ctx.range.fromTs, () => ctx.stopped());
      } catch (err: any) {
        throw telegramError(err?.message || err);
      }
      ctx.note(tr('Đang lấy danh sách hội thoại… ({{v1}})', { v1: dialogs.length }));
      return dialogs.map((d): HistoryThread => ({ threadId: d.threadId, name: d.name || undefined, lastActivity: d.lastActivity || undefined }));
    },

    async syncThread(id, thread, ctx) {
      const { getMessages } = listener();
      const { fromTs, toTs } = ctx.range;
      let offsetId = 0;
      let floodRetried = false;
      let pages = 0;
      while (pages < THREAD_PAGES_MAX) {
        if (ctx.stopped()) return;
        const res = await getMessages(id, thread.threadId, {
          limit: PAGE_SIZE,
          offsetId,
          // offset_date returns messages strictly before it: one second past the range end keeps that last second
          offsetDateMs: offsetId === 0 && toTs ? toTs + 1000 : undefined,
          minDateMs: fromTs ?? undefined,
          mediaDownloads: 0,
          quiet: true,
          returnMessages: false,
        });
        if (!res.success) {
          const wait = telegramFloodWaitMs(res.error);
          if (wait > 0 && wait <= FLOOD_WAIT_MAX_MS && !floodRetried) {
            floodRetried = true;
            if (!(await ctx.wait(wait, 'slowdown'))) return;
            continue;
          }
          if (wait > 0) {
            // Every next chat would hit the same limit: end the run with the time to wait
            const err: any = new Error(tr('Telegram đang giới hạn, chờ khoảng {{v1}} phút rồi tải lại', { v1: Math.ceil(wait / 60_000) }));
            err.code = 'TG_FATAL';
            throw err;
          }
          throw telegramError(res.error);
        }
        floodRetried = false;
        pages += 1;
        ctx.page(thread.threadId, Number(res.count) || 0, Number(res.inserted) || 0);
        const fetched = Number(res.fetched) || 0;
        const oldestId = Number(res.oldestId) || 0;
        // Start of the range, start of the chat, or no way further down
        if (res.reachedMinDate || fetched < PAGE_SIZE || !oldestId || (offsetId > 0 && oldestId >= offsetId)) return;
        offsetId = oldestId;
        if (!(await ctx.wait(PAGE_GAP_MS, 'pace'))) return;
      }
    },

    threadGapMs() {
      return THREAD_GAP_MS;
    },

    isFatal(err: any) {
      return err?.code === 'TG_FATAL';
    },
  };
}
