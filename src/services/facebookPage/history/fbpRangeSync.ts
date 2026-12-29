/**
 * "Tải tin nhắn cũ" for a Facebook Page (driver of HistoryRangeSyncService). The chats are in the database already: the
 * list is read once after the first sign-in, and a list still being read is waited for. Each chat is then read backwards
 * from the end of the range until a page reaches its start. The line's own batches store everything along the way.
 *
 * Paced like a person with the pacer of the Messenger download (pauses, breaks, hourly cap), one request at a time over
 * all Pages (fbpTurn); past the recent conversations the pauses between two chats get much longer. A line that breaks in the
 * middle of a long run is waited for: it comes back by itself.
 */
import { notCommentChatSql } from '../../../shared/chat/commentChat';
import { messageInRange, pageReachedRangeStart, threadActiveInRange } from '../../../shared/chat/historySync';
import { FBP_CHANNEL } from '../../../shared/facebookPage/ids';
import { tr } from '../../../shared/i18n';
import { BridgeError, isBridgeError } from '../../bridges/BridgeError';
import type { HistorySyncDriver, HistorySyncDriverContext } from '../../chat/history/HistoryRangeSyncService';
import { FacebookHumanPacer, isFacebookRiskError } from '../../facebook/send/FacebookHumanPacer';
import { ensureFbpTables, fbpListState, saveFbpThread } from '../accounts/fbpTables';
import { fbpDeps, requireDb } from '../fbpDeps';
import { LineError, type MessagePage } from '../line/PageLine';
import { loadFbpPage, messageTimes } from './fbpHistory';
import { FBP_RECENT_CHATS, FbpTurn, fbpRecentSince, fbpSpreadMs } from './fbpTurn';

/** Safety net per chat: 1,000 pages of 20 messages. */
const PAGES_MAX = 1000;
/** How long a broken line may take to come back. */
const LINE_WAIT_SEC = 180;

const pacers = new Map<string, FacebookHumanPacer>();
function pacerOf(accountId: string): FacebookHumanPacer {
  let pacer = pacers.get(accountId);
  if (!pacer) pacers.set(accountId, (pacer = new FacebookHumanPacer()));
  return pacer;
}

const isOnline = (accountId: string): boolean => { try { return fbpDeps().line(accountId).isOpen; } catch { return false; } };
const isLineDown = (err: unknown): boolean => isBridgeError(err, 'NOT_CONNECTED') || (err instanceof LineError && (err.code === 'CLOSED' || err.code === 'TIMEOUT'));

const riskError = (): BridgeError => new BridgeError('CHECKPOINT', tr('Facebook có dấu hiệu hạn chế hoặc cần xác minh, đã dừng để bảo vệ tài khoản'));

/** false = the run was stopped meanwhile. */
async function lineBack(accountId: string, ctx: HistorySyncDriverContext): Promise<boolean> {
  for (let i = 0; !isOnline(accountId); i++) {
    if (i >= LINE_WAIT_SEC) throw new BridgeError('NOT_CONNECTED', tr('Page mất kết nối với Facebook, kết nối lại rồi tải tiếp'));
    if (!(await ctx.wait(1000))) return false;
  }
  return !ctx.stopped();
}

/** One page of messages before a time. null = the run was stopped meanwhile. */
async function pageBefore(accountId: string, threadId: string, at: number, ctx: HistorySyncDriverContext): Promise<(MessagePage & { inserted: number }) | null> {
  const pacer = pacerOf(accountId);
  for (let tries = 0; ; tries++) {
    if (!(await lineBack(accountId, ctx))) return null;
    if (pacer.cooldownRemaining() > 0) throw riskError();
    const turn = new FbpTurn(accountId, 'user');
    await turn.take();
    if (ctx.stopped()) { turn.close(); return null; }
    pacer.recordRequest();
    const startedAt = Date.now();
    try {
      const page = await loadFbpPage(accountId, threadId, at);
      pacer.recordResult(true, Date.now() - startedAt);
      return page;
    } catch (err: any) {
      if (pacer.recordResult(false, Date.now() - startedAt, `${err?.code || ''} ${err?.message || ''}`) === 'risk') throw riskError();
      if (tries >= 2 || !isLineDown(err)) throw err;
    } finally {
      turn.close();
    }
  }
}

export const facebookPageHistoryDriver: HistorySyncDriver = {
  channel: FBP_CHANNEL,

  ensureReady(accountId) {
    if (!isOnline(accountId)) throw new Error(tr('Page chưa kết nối, kết nối lại rồi tải'));
  },

  async listThreads(accountId, ctx) {
    const db = requireDb();
    ensureFbpTables(db);
    while (fbpListState(db, accountId)) {
      ctx.note(tr('Đang chờ lấy xong danh sách hội thoại…'));
      if (!(await ctx.wait(1000))) return [];
    }
    return db.query<{ contact_id: string; display_name: string; last_message_time: number }>(
      `SELECT contact_id, display_name, last_message_time FROM contacts WHERE owner_zalo_id = ? AND channel = '${FBP_CHANNEL}' AND ${notCommentChatSql()}
       ORDER BY last_message_time DESC`, [accountId],
    ).filter((c) => threadActiveInRange(c.last_message_time, ctx.range))
      .map((c) => ({ threadId: String(c.contact_id), name: c.display_name || undefined, lastActivity: Number(c.last_message_time) || undefined }));
  },

  async syncThread(accountId, thread, ctx) {
    const { range } = ctx;
    // The time asked for is left out of a page, and several messages may share one: always one step behind it.
    let at = (range.toTs ?? fbpDeps().serverNow(accountId) + 60_000) + 1;
    for (let pages = 0; pages < PAGES_MAX; pages++) {
      const page = await pageBefore(accountId, thread.threadId, at, ctx);
      if (!page) return;
      const times = messageTimes(accountId, page);
      ctx.page(thread.threadId, times.filter((t) => messageInRange(t, range)).length, page.inserted);
      saveFbpThread(requireDb(), accountId, thread.threadId, { ...(range.toTs == null ? { loaded: true } : {}), ...(page.more ? {} : { hasOlder: false }) });
      const oldest = Math.min(...times);
      if (!page.more || !times.length || oldest + 1 >= at || pageReachedRangeStart(oldest, range)) return;
      at = oldest + 1;
      const wait = pacerOf(accountId).planBackgroundPage();
      if (!(await ctx.wait(wait.ms, wait.reason))) return;
    }
  },

  isFatal(err: any) {
    return isLineDown(err) || ['CHECKPOINT', 'AUTH_EXPIRED'].includes(String(err?.code || '')) || isFacebookRiskError(err?.message);
  },
};

/** The pause between two chats comes from the account's pacer: the run looks like somebody switching chats. */
export function facebookPageHistoryDriverFor(accountId: string): HistorySyncDriver {
  const since = fbpRecentSince(fbpDeps().now());
  let chats = 0;
  let spread = false;
  return {
    ...facebookPageHistoryDriver,
    syncThread(id, thread, ctx) {
      spread = ++chats >= FBP_RECENT_CHATS || (!!thread.lastActivity && thread.lastActivity < since);
      return facebookPageHistoryDriver.syncThread(id, thread, ctx);
    },
    threadGapMs: () => Math.max(pacerOf(accountId).planThreadSwitch().ms, spread ? fbpSpreadMs() : 0),
  };
}

export function resetFbpRangeSyncForTests(): void {
  pacers.clear();
}
