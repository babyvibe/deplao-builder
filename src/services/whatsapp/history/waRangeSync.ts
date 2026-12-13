/**
 * "Tải tin nhắn cũ" for WhatsApp (driver of HistoryRangeSyncService). WhatsApp gives a linked device no history of its own:
 * older messages come from the phone, 50 at a time, before the oldest message stored in a chat (loadWaMoreHistory, the same
 * request as "Tải thêm"). So the run goes chat by chat through the conversations active in the range and asks again until
 * the chat reaches the start of the range, the phone has nothing older, or the per-chat cap. The phone must be online:
 * two requests in a row without an answer end the run with a clear message.
 */
import { tr } from '../../../shared/i18n';
import { pageReachedRangeStart } from '../../../shared/chat/historySync';
import type { HistorySyncDriver, HistoryThread } from '../../chat/history/HistoryRangeSyncService';
import { openWaDb } from '../contacts/waIdentity';
import { WA_HISTORY_ANSWER_WAIT_MS, loadWaMoreHistory, setWaHistoryQuiet, waitWaHistoryAnswer } from './waHistory';

/** Messages per request (the phone's maximum). */
const REQUEST_COUNT = 50;
/** Per chat: 100 requests × 50 = 5,000 messages. */
const THREAD_REQUESTS_MAX = 100;
/** Between two requests (the phone works through them one by one). */
const REQUEST_GAP_MS = 1_500;
/** Requests in a row without an answer before the run stops (phone off, WhatsApp closed, no network). */
const NO_ANSWER_LIMIT = 2;

function isOnline(accountId: string): boolean {
  try {
    /* eslint-disable-next-line @typescript-eslint/no-var-requires */
    const { hasWhatsAppService, getWhatsAppService } = require('../WhatsAppService') as typeof import('../WhatsAppService');
    return hasWhatsAppService() && getWhatsAppService().isOnline(accountId);
  } catch {
    return false;
  }
}

function phoneAwayError(): Error {
  const err: any = new Error(tr('Điện thoại không trả lời. Mở WhatsApp trên điện thoại, kiểm tra mạng rồi tải lại.'));
  err.code = 'PHONE_AWAY';
  return err;
}

function oldestStoredTs(accountId: string, threadId: string): number {
  const row = openWaDb()?.queryOne<{ ts: number | null }>(
    `SELECT MIN(timestamp) AS ts FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'whatsapp' AND msg_id NOT LIKE 'wa_sys_%'`,
    [accountId, threadId],
  );
  return Number(row?.ts) || 0;
}

/** One driver per run: the "no answer" count spans the chats (the phone is away for all of them). */
export function whatsappHistoryDriverFor(accountId: string): HistorySyncDriver {
  let unanswered = 0;
  return {
    channel: 'whatsapp',

    ensureReady(id) {
      if (!isOnline(id)) throw new Error(tr('Tài khoản WhatsApp chưa kết nối, kết nối lại rồi tải'));
    },

    async listThreads(id, ctx) {
      const db = openWaDb();
      if (!db) return [];
      const from = ctx.range.fromTs;
      // Status updates and channels (newsletters) have no history from the phone
      const rows = db.query<{ contact_id: string; display_name: string | null; last_message_time: number | null }>(
        `SELECT contact_id, display_name, last_message_time FROM contacts
         WHERE owner_zalo_id = ? AND channel = 'whatsapp' AND contact_id NOT LIKE '%@broadcast' AND contact_id NOT LIKE '%@newsletter'
           AND (? IS NULL OR COALESCE(last_message_time, 0) >= ?)
         ORDER BY last_message_time DESC`,
        [id, from, from],
      );
      ctx.note(tr('Đang lấy danh sách hội thoại… ({{v1}})', { v1: rows.length }));
      return rows.map((r): HistoryThread => ({
        threadId: String(r.contact_id),
        name: r.display_name || undefined,
        lastActivity: Number(r.last_message_time) || undefined,
      }));
    },

    async syncThread(id, thread, ctx) {
      for (let n = 0; n < THREAD_REQUESTS_MAX; n++) {
        if (ctx.stopped()) return;
        const oldest = oldestStoredTs(id, thread.threadId);
        // Nothing stored (no anchor for the phone) or the chat already reaches the start of the range
        if (!oldest || pageReachedRangeStart(oldest, ctx.range)) return;
        const res = await loadWaMoreHistory(id, thread.threadId, REQUEST_COUNT);
        if (!res.requested || !res.requestId) return;
        const inserted = await waitWaHistoryAnswer(res.requestId, WA_HISTORY_ANSWER_WAIT_MS);
        if (inserted === null) {
          unanswered += 1;
          if (unanswered >= NO_ANSWER_LIMIT) throw phoneAwayError();
          return;
        }
        unanswered = 0;
        ctx.page(thread.threadId, inserted, inserted);
        if (inserted === 0) return;
        if (!(await ctx.wait(REQUEST_GAP_MS, 'phone'))) return;
      }
    },

    threadGapMs() {
      return REQUEST_GAP_MS;
    },

    isFatal(err: any) {
      return err?.code === 'PHONE_AWAY' || err?.code === 'NOT_CONNECTED' || err?.code === 'NOT_LOGGED_IN';
    },

    onStart() {
      setWaHistoryQuiet(accountId, true);
    },

    onEnd() {
      setWaHistoryQuiet(accountId, false);
    },
  };
}
