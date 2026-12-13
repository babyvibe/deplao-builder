/**
 * "Tải tin nhắn cũ" for Instagram (driver of HistoryRangeSyncService): reads the inbox page by page down to the conversations
 * last active before the start of the range (plus a few pages of message requests), then loads each conversation newest
 * first, cursor after cursor, until its page reaches the start of the range. Already stored messages are skipped by the
 * import; a hole left by a capped catch-up gets filled on the way down.
 *
 * Instagram belongs to Meta like Messenger, so requests are paced like a real user with the same pacer (random pauses, rest
 * breaks, hourly cap, slowing down on errors); a sign of blocking or an expired session ends the run.
 */
import { tr } from '../../../shared/i18n';
import { messageInRange, pageReachedRangeStart, threadActiveInRange, activityMs } from '../../../shared/chat/historySync';
import type { IgThread } from '../../../models/instagram';
import { FacebookHumanPacer, isFacebookRiskError } from '../../facebook/send/FacebookHumanPacer';
import type { HistorySyncDriver, HistoryThread } from '../../chat/history/HistoryRangeSyncService';
import { igDeps } from '../ingest/igIngestDeps';
import type { IgWireMessage } from '../ingest/igMessageMap';
import { countIgThreadMessages, importIgMessagesBatch, setIgRangeListing } from './igHistory';

/** Inbox pages of up to 50 conversations (the first page comes from getMailbox, about 20). */
const LIST_PAGE_LIMIT = 50;
const LIST_PAGES_MAX = 40;
const PENDING_PAGES_MAX = 3;
/** Messages per request (the bridge reads Instagram pages of 20 until it has this many). */
const PAGE_LIMIT = 50;
/** Safety net per conversation: 400 requests × 50 = 20,000 messages. */
const THREAD_CALLS_MAX = 400;
const RPC_TIMEOUT_MS = 120_000;

/** Errors that end the run: the session is gone or Instagram wants a check. */
const FATAL_CODES = new Set(['AUTH_EXPIRED', 'CHECKPOINT', 'TEMP_BANNED', 'RATE_LIMITED', 'NOT_CONNECTED', 'NOT_LOGGED_IN']);

const pacers = new Map<string, FacebookHumanPacer>();
function pacerOf(accountId: string): FacebookHumanPacer {
  let pacer = pacers.get(accountId);
  if (!pacer) pacers.set(accountId, (pacer = new FacebookHumanPacer()));
  return pacer;
}

function isOnline(accountId: string): boolean {
  try {
    /* eslint-disable-next-line @typescript-eslint/no-var-requires */
    const { peekInstagramService } = require('../InstagramService') as typeof import('../InstagramService');
    return !!peekInstagramService()?.isOnline(accountId);
  } catch {
    return false;
  }
}

function riskError(): Error {
  const err: any = new Error(tr('Instagram có dấu hiệu hạn chế hoặc cần xác minh, đã dừng để bảo vệ tài khoản'));
  err.code = 'CHECKPOINT';
  return err;
}

/** One request through the pacer: a sign of blocking turns into a run-ending error. */
async function paced<T>(accountId: string, method: string, params: Record<string, any>, countsAsPage = true): Promise<T> {
  const pacer = pacerOf(accountId);
  if (pacer.cooldownRemaining() > 0) throw riskError();
  pacer.recordRequest(countsAsPage);
  const startedAt = Date.now();
  try {
    const res = await igDeps().rpc<T>(accountId, method, params, RPC_TIMEOUT_MS);
    pacer.recordResult(true, Date.now() - startedAt);
    return res;
  } catch (err: any) {
    const risk = pacer.recordResult(false, Date.now() - startedAt, `${err?.code || ''} ${err?.message || ''}`);
    if (risk === 'risk' || err?.code === 'CHECKPOINT') throw riskError();
    throw err;
  }
}

interface MailboxPage { threads?: IgThread[]; cursor?: string; hasMore?: boolean }

export const instagramHistoryDriver: HistorySyncDriver = {
  channel: 'instagram',

  ensureReady(accountId) {
    if (!isOnline(accountId)) throw new Error(tr('Tài khoản Instagram chưa kết nối, kết nối lại rồi tải'));
  },

  async listThreads(accountId, ctx) {
    const found = new Map<string, HistoryThread>();
    const take = (page: MailboxPage) => {
      for (const t of page?.threads || []) {
        const threadId = String(t?.threadId || '');
        if (!threadId || found.has(threadId) || !threadActiveInRange(t.lastActivity, ctx.range)) continue;
        found.set(threadId, { threadId, name: t.name || undefined, lastActivity: activityMs(t.lastActivity) || undefined });
      }
      ctx.note(tr('Đang lấy danh sách hội thoại… ({{v1}})', { v1: found.size }));
    };
    // The page is past the range: its oldest (not pinned) conversation was last active before the start
    const pastRange = (page: MailboxPage) => {
      const times = (page?.threads || []).filter((t) => !t?.pinned).map((t) => activityMs(t?.lastActivity)).filter((n) => n > 0);
      return ctx.range.fromTs != null && times.length > 0 && Math.min(...times) < ctx.range.fromTs;
    };
    setIgRangeListing(accountId, true);
    try {
      let page = await paced<MailboxPage>(accountId, 'getMailbox', {}, false);
      for (let n = 1; ; n++) {
        take(page);
        if (!page?.hasMore || !page.cursor || pastRange(page) || n >= LIST_PAGES_MAX) break;
        const wait = pacerOf(accountId).planListPage();
        if (!(await ctx.wait(wait.ms, wait.reason))) return [];
        page = await paced<MailboxPage>(accountId, 'paginateMailbox', { cursor: page.cursor, limit: LIST_PAGE_LIMIT }, false);
      }
      // Message requests ("Tin nhắn chờ")
      let cursor = '';
      for (let n = 0; n < PENDING_PAGES_MAX; n++) {
        if (ctx.stopped()) return [];
        const pending = await paced<MailboxPage>(accountId, 'paginateMailbox', { cursor, folder: 'pending', limit: LIST_PAGE_LIMIT }, false);
        take(pending);
        cursor = String(pending?.cursor || '');
        if (!pending?.hasMore || !cursor || pastRange(pending)) break;
        const wait = pacerOf(accountId).planListPage();
        if (!(await ctx.wait(wait.ms, wait.reason))) return [];
      }
    } finally {
      setIgRangeListing(accountId, false);
    }
    // Newest first, like the inbox
    return [...found.values()].sort((a, b) => (b.lastActivity || 0) - (a.lastActivity || 0));
  },

  async syncThread(accountId, thread, ctx) {
    const { range } = ctx;
    let params: Record<string, any> = { threadId: thread.threadId, limit: PAGE_LIMIT, ...(range.toTs != null ? { beforeTs: range.toTs + 1 } : {}) };
    for (let call = 1; call <= THREAD_CALLS_MAX; call++) {
      // The page also comes back as a backfillBatch event (imported on its own path): count stored rows, not this import's
      const before = countIgThreadMessages(accountId, thread.threadId);
      const res: any = await paced(accountId, 'paginateMessages', params);
      const messages: IgWireMessage[] = Array.isArray(res?.messages) ? res.messages : [];
      await importIgMessagesBatch(
        accountId, { threadId: thread.threadId, messages, cursor: res?.cursor, hasMore: res?.hasMore }, { countForSync: false },
      );
      const saved = Math.max(0, countIgThreadMessages(accountId, thread.threadId) - before);
      ctx.page(thread.threadId, messages.filter((m) => messageInRange(m.timestamp, range)).length, saved);
      if (!res?.hasMore || !res?.cursor || !messages.length) return;
      const times = messages.map((m) => activityMs(m.timestamp)).filter((n) => n > 0);
      if (times.length && pageReachedRangeStart(Math.min(...times), range)) return;
      params = { threadId: thread.threadId, limit: PAGE_LIMIT, cursor: String(res.cursor) };
      const wait = pacerOf(accountId).planBackgroundPage();
      if (!(await ctx.wait(wait.ms, wait.reason))) return;
    }
  },

  threadGapMs() {
    return 0;
  },

  isFatal(err: any) {
    return FATAL_CODES.has(String(err?.code || '')) || isFacebookRiskError(err?.message);
  },
};

/** Pause between two conversations, taken from the account's pacer (so the run looks like someone switching chats). */
export function instagramHistoryDriverFor(accountId: string): HistorySyncDriver {
  return { ...instagramHistoryDriver, threadGapMs: () => pacerOf(accountId).planThreadSwitch().ms };
}

/** Tests. */
export function resetIgRangeSyncForTests(): void {
  pacers.clear();
}
