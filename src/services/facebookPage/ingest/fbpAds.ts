/**
 * The ads a conversation of a Page came from (contacts.ad_ids, shared/chat/adChat). Facebook tells it in several ways: beside the chat or among its
 * labels (line/pageEvents), with the line "… đã trả lời một quảng cáo.", in its own list of chats from ads (history/fbpAdChats), and by the post a
 * comment stands under. Only the first two bring the number of the ad, so it may have to be asked for.
 */
import { UNKNOWN_AD, addAdIds } from '../../../shared/chat/adChat';
import { isFbpCommentThread } from '../../../shared/facebookPage/ids';
import { ensureFbpTables, fbpThread, saveFbpThread } from '../accounts/fbpTables';
import { askAdOfChat } from '../comments/commentDocs';
import { readFacebook } from '../comments/commentGraph';
import { readAdNumberOfChat } from '../comments/commentParse';
import { fbpDeps, fbpWarn, reasonOf, requireDb, safeEmit, type FbpDb } from '../fbpDeps';

const HERE = `owner_zalo_id = ? AND contact_id = ?`;

const storedAds = (db: FbpDb, accountId: string, threadId: string): string | null => {
  const row = db.queryOne<{ ad_ids: string | null }>(`SELECT ad_ids FROM contacts WHERE ${HERE}`, [accountId, threadId]);
  return row ? String(row.ad_ids || '') : null;
};

/** `found`: numbers of ads, none when it is only known that the chat came from one. Returns what is stored now, null when nothing changed. */
export function addFbpAds(db: FbpDb, accountId: string, threadId: string, found: readonly string[]): string | null {
  const stored = storedAds(db, accountId, threadId);
  if (stored === null) return null;
  const next = addAdIds(stored, found.length ? found : [UNKNOWN_AD]);
  if (next === stored) return null;
  db.run(`UPDATE contacts SET ad_ids = ? WHERE ${HERE}`, [next, accountId, threadId]);
  return next;
}

/** Its row in the lists shows the mark, on every screen that has it. */
export const tellFbpAds = (accountId: string, threadId: string, adIds: string): void =>
  safeEmit('db:contactFlagsChanged', { ownerZaloId: accountId, zaloId: accountId, contactId: threadId, flags: { ad_ids: adIds } });

/** The number stood in an answer about something else: it is kept, and the lists hear of it. */
export function noteAdNumber(accountId: string, threadId: string, adId: string): void {
  const adIds = adId ? addFbpAds(requireDb(), accountId, threadId, [adId]) : null;
  if (adIds) tellFbpAds(accountId, threadId, adIds);
}

/** Chats Facebook was asked about in the second way since the app started. */
const looked = new Set<string>();

/**
 * Asks Facebook for the number of the ad a chat came from (nothing when the chat came from none, or its number is known). The labels of the chat name it, they come over the line. `look`: somebody has this customer
 * before them, so if the labels do not name it, what the inbox shows above such a chat is asked for too (a question of its own, therefore not in the
 * background).
 */
export async function askAdNumber(accountId: string, threadId: string, { look = false } = {}): Promise<void> {
  if (isFbpCommentThread(threadId)) return; // comments under an ad: Facebook names no ad there
  const db = requireDb();
  ensureFbpTables(db);
  const open = (): boolean => storedAds(db, accountId, threadId) === UNKNOWN_AD;
  if (!open()) return;
  if (!look || !fbpThread(db, accountId, threadId).adAsked) {
    const line = fbpDeps().line(accountId);
    // The answer is stored like everything the line brings, before this resolves
    await line.loadLabels(threadId).catch((err) => { if (!line.isOpen) throw err; fbpWarn(`the labels of a chat stayed out: ${reasonOf(err)}`); });
    saveFbpThread(db, accountId, threadId, { adAsked: fbpDeps().now() });
  }
  const key = `${accountId}|${threadId}`;
  if (!look || !open() || looked.has(key)) return;
  looked.add(key);
  noteAdNumber(accountId, threadId, readAdNumberOfChat(await readFacebook(accountId, askAdOfChat(threadId))));
}

/** Facebook puts its labels on a chat a moment after the customer's first message. */
const SOON_MS = 5_000;
const waiting = new Set<string>();

/** A chat came from an ad just now, and nobody named the ad. */
export function askAdNumberSoon(accountId: string, threadId: string): void {
  const key = `${accountId}|${threadId}`;
  if (waiting.has(key)) return;
  waiting.add(key);
  void fbpDeps().pause(SOON_MS)
    .then(() => askAdNumber(accountId, threadId))
    .catch((err) => fbpWarn(`the ad of a new chat has no number yet: ${reasonOf(err)}`)) // asked again when the Page connects the next time
    .finally(() => waiting.delete(key));
}

export function resetFbpAdsForTests(): void {
  looked.clear();
  waiting.clear();
}
