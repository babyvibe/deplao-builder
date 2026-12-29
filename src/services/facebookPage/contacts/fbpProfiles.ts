/**
 * Names and pictures of the customers of a Page. They come along with their messages; a chat that got none (or whose
 * picture link ran out) asks for it, at most once a minute per person. A comment conversation gets them from the newest
 * comment of its customer.
 */
import { FBP_CHANNEL, isFbpCommentThread } from '../../../shared/facebookPage/ids';
import { fbpDeps, fbpWarn, reasonOf, requireDb, safeEmitFbp, type FbpDb } from '../fbpDeps';

export interface FbpProfile { id: string; name: string; picture: string }

const ASK_AGAIN_MS = 60_000;
const asked = new Map<string, number>();

/** Writes a name / picture on an existing conversation. Returns true when there was something to show. */
export function saveFbpProfile(db: FbpDb, accountId: string, p: FbpProfile): boolean {
  if (!p.name && !p.picture) return false;
  const old = db.queryOne<{ display_name: string; avatar_url: string }>(
    `SELECT display_name, avatar_url FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${FBP_CHANNEL}'`, [accountId, p.id],
  );
  if (!old) return false;
  const name = p.name || old.display_name;
  const picture = p.picture || old.avatar_url || '';
  if (name === old.display_name && picture === old.avatar_url) return false;
  db.run(
    `UPDATE contacts SET display_name = ?, avatar_url = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${FBP_CHANNEL}'`,
    [name, picture, accountId, p.id],
  );
  // Every message brings the picture again under a new link: only a new name or a first picture is news.
  return name !== old.display_name || !old.avatar_url;
}

export const announceFbpProfile = (accountId: string, p: FbpProfile): void =>
  safeEmitFbp('profileUpdated', accountId, { userId: p.id, name: p.name, avatarUrl: p.picture });

/** Asks Facebook for the name and picture of a conversation. null: asked a moment ago, or nothing came back. */
export async function refreshFbpProfile(accountId: string, userId: string): Promise<FbpProfile | null> {
  const key = `${accountId}|${userId}`;
  const now = fbpDeps().now();
  if (now - (asked.get(key) ?? -ASK_AGAIN_MS) < ASK_AGAIN_MS) return null;
  asked.set(key, now);
  try {
    const card = isFbpCommentThread(userId)
      ? await (await import('../comments/commentRead')).readCustomer(accountId, userId) : await fbpDeps().line(accountId).loadContact(userId);
    if (!card?.name && !card?.picture) return null;
    saveFbpProfile(requireDb(), accountId, card);
    announceFbpProfile(accountId, card);
    return card;
  } catch (err) {
    asked.delete(key); // no answer is not an answer: ask again when the line is back
    fbpWarn(`profile lookup failed: ${reasonOf(err)}`);
    return null;
  }
}

export function resetFbpProfilesForTests(): void {
  asked.clear();
}
