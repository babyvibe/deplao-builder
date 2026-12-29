/**
 * Facebook's list of the posts with comments, the newest change first: what a page of it changes here, and the way
 * further down in it. The pages are small (2 KB a post).
 */
import { fbpPageId } from '../../../shared/facebookPage/ids';
import { requireDb } from '../fbpDeps';
import { askChangedPosts } from './commentDocs';
import { outdatedError, readFacebook } from './commentGraph';
import { readChangedPosts, type ChangedPost } from './commentParse';
import { clearUnread, tellPost } from './commentStore';
import { itemPostId, postOfItem, postRow, publicPost, savePost } from './commentTables';

/** Pages read on in one go. */
const PAGES = 30;

/** Rows of the list as they are now. */
export function takeList(accountId: string, posts: ChangedPost[]): void {
  const db = requireDb();
  const after: Array<() => void> = [];
  db.transaction(() => {
    for (const p of posts) {
      const old = postOfItem(db, accountId, p.itemId);
      const id = old?.id ?? itemPostId(p.itemId);
      // The title may be cut short: a longer text that begins with it is the better one.
      const text = old?.text.startsWith(p.text.replace(/(\.{3}|…)$/, '')) ? old.text : p.text;
      savePost(db, accountId, id, {
        itemId: p.itemId, changedAt: Math.max(p.changedAt, old?.changedAt || 0), newest: p.newest, isRead: p.isRead, kind: p.kind, text, ...(old?.picture ? {} : { picture: p.picture }),
      });
      // Read on another screen: nothing came since it was unread here.
      if (old && p.isRead && !old.isRead && p.changedAt <= old.changedAt) clearUnread(db, accountId, 'contact_id GLOB ?', [`cmt_${id}_*`], after);
      if (old && (p.changedAt > old.changedAt || p.isRead !== old.isRead)) after.push(() => tellPost(accountId, publicPost(postRow(db, accountId, id)!)));
    }
  });
  for (const run of after) run();
}

/** How far down the list was read since the app started: where it goes on, null = it ended. */
const reached = new Map<string, string | null>();

/** It was read from the top down to here. */
export const listReadTo = (accountId: string, cursor: string | null): void => { reached.set(accountId, cursor); };

/** Reads on until the list brings a post from before `before` that is not here yet. false = it has no more of them. */
export async function listFurther(accountId: string, before: number, pause: () => Promise<void> = async () => undefined): Promise<boolean> {
  let cursor = reached.get(accountId);
  for (let pages = 0; pages < PAGES && cursor !== null; pages++) {
    if (pages) await pause();
    const page: ReturnType<typeof readChangedPosts> = readChangedPosts(await readFacebook(accountId, askChangedPosts(fbpPageId(accountId), cursor ?? null)));
    if (!page) throw outdatedError();
    const db = requireDb();
    const found = page.posts.some((row) => row.changedAt < before && !postOfItem(db, accountId, row.itemId));
    takeList(accountId, page.posts);
    cursor = page.next;
    reached.set(accountId, cursor);
    if (found) return true;
  }
  return false;
}

export function resetCommentListForTests(): void {
  reached.clear();
}
