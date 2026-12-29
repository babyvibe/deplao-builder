/**
 * Marks the conversations of a Page that came from an ad. Facebook keeps a list of them (line/PageLine loadThreads `ads`): it is read whole the first
 * time, later only down to what was marked before. The numbers of the ads follow slowly, one question per conversation. New conversations from ads say
 * so when they come in (ingest/fbpStore): looking again is for the ones that did not.
 */
import { UNKNOWN_AD } from '../../../shared/chat/adChat';
import { notCommentChatSql } from '../../../shared/chat/commentChat';
import { FBP_CHANNEL } from '../../../shared/facebookPage/ids';
import { sourceEntryOf, sourceKindOf } from '../../../shared/facebookPage/messageSource';
import { fbpAdsAt, saveFbpAdsAt } from '../accounts/fbpTables';
import { fbpDeps, fbpLog, fbpWarn, reasonOf, requireDb, type FbpDb } from '../fbpDeps';
import { addFbpAds, askAdNumber } from '../ingest/fbpAds';
import { refreshListSoon } from '../ingest/fbpStore';
import type { ThreadMark } from '../line/PageLine';

/** Pages of that list per run (about 20 conversations each). */
const LIST_PAGES = 100;
/** Numbers asked for per run: the conversations with the newest messages. */
const NUMBERS = 300;
/** The clocks of both sides may disagree a little: what came just before the last run is looked at again. */
const CLOCK_MARGIN_MS = 60_000;
/** A line that comes back sooner than this has nothing to look for. */
const AGAIN_MS = 3_600_000;

/** The run these belong to: whether it was stopped, and its pause between two requests (fbpTurn). */
interface AdRun { readonly stopped: boolean; rest: (from: number, to: number) => Promise<void> }

/** Chats with the line "… đã trả lời một quảng cáo." that was stored before Deplao marked them. */
const chatsWithAdLine = (db: FbpDb, accountId: string): Set<string> => new Set(
  db.query<any>(
    `SELECT thread_id, content, attachments FROM messages WHERE owner_zalo_id = ? AND channel = '${FBP_CHANNEL}' AND msg_type = 'system'`, [accountId],
  ).filter((row) => (sourceEntryOf(row.attachments)?.kind ?? sourceKindOf(row.content)) === 'ad').map((row) => String(row.thread_id)),
);

export async function markAdChats(accountId: string, run: AdRun): Promise<void> {
  const db = requireDb();
  const readAt = fbpAdsAt(db, accountId);
  const startedAt = fbpDeps().serverNow(accountId);
  if (startedAt - readAt < AGAIN_MS) return;
  const line = fbpDeps().line(accountId);
  let marked = 0;
  // They count even if Facebook does not list them
  if (!readAt) for (const threadId of chatsWithAdLine(db, accountId)) if (addFbpAds(db, accountId, threadId, [])) marked++;
  try {
    let mark: ThreadMark | null = null;
    for (let page = 0; page < LIST_PAGES; page++) {
      const { threads, next } = await line.loadThreads(mark, { ads: true });
      if (run.stopped) return;
      for (const { threadId } of threads) if (addFbpAds(db, accountId, threadId, [])) marked++;
      if (!next || Math.min(...threads.map((t) => t.at)) <= readAt - CLOCK_MARGIN_MS) break;
      mark = next;
      await run.rest(1200, 3500);
      if (run.stopped) return;
    }
    saveFbpAdsAt(db, accountId, startedAt);
  } catch (err) {
    if (!line.isOpen) throw err;
    fbpWarn(`the conversations from ads could not be listed: ${reasonOf(err)}`);
  }
  if (!marked) return;
  fbpLog(`${marked} conversations of ${accountId} came from ads`);
  refreshListSoon(accountId);
}

export async function askAdNumbers(accountId: string, run: AdRun): Promise<void> {
  const line = fbpDeps().line(accountId);
  const chats = requireDb().query<{ contact_id: string }>(
    `SELECT c.contact_id FROM contacts c LEFT JOIN fbp_threads t ON t.owner_zalo_id = c.owner_zalo_id AND t.thread_id = c.contact_id
     WHERE c.owner_zalo_id = ? AND c.channel = '${FBP_CHANNEL}' AND c.ad_ids = '${UNKNOWN_AD}' AND ${notCommentChatSql('c.contact_type')}
       AND COALESCE(t.ad_asked, 0) = 0 ORDER BY c.last_message_time DESC LIMIT ${NUMBERS}`, [accountId],
  );
  for (const { contact_id: threadId } of chats) {
    if (run.stopped) return;
    try {
      await askAdNumber(accountId, String(threadId));
    } catch (err) {
      if (!line.isOpen) throw err;
      fbpWarn(`the number of an ad stayed out: ${reasonOf(err)}`);
    }
    await run.rest(1000, 2500);
  }
}
