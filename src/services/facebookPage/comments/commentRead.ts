/**
 * Brings the comments of one post from Facebook into the store. The list gives ten comments at a time, the newest first,
 * with the number of answers under each; the answers are asked for one comment at a time, and only when that number is
 * not the one stored here. What is stored and no longer listed is asked for by its number before it counts as deleted.
 */
import type { FbpComment, FbpStoredComment } from '../../../models/facebookPage/comments';
import { fbpCommentThread, fbpPageId } from '../../../shared/facebookPage/ids';
import { tr } from '../../../shared/i18n';
import { BridgeError } from '../../bridges/BridgeError';
import { fbpBinding, saveFbpBinding } from '../accounts/fbpTables';
import { fbpDeps, requireDb } from '../fbpDeps';
import { askAnswers, askComment, askComments, askPost, askPostOfItem, commentNodeId, postLinkOf, profileOfStory, storyIdOf } from './commentDocs';
import { readFacebook } from './commentGraph';
import { isGone, readAnswers, readComments, readOneComment, readPost, readPostOfItem, type CommentPage, type PageIds } from './commentParse';
import type { FbpProfile } from '../contacts/fbpProfiles';
import { dropComments, storeComments, storePost, tellPost, type StoreOptions } from './commentStore';
import {
  answersBelow, answersHere, answersUnder, commentRow, isItemPost, namePost, newestBy, postRow, publicPost, rootsBetween, savePost, type PostRow,
} from './commentTables';

/** Pages of answers under one comment and visit. */
const ANSWER_PAGES = 5;
/** Comments asked for by number in one go because the list does not show them any more. */
const CHECKS = 5;
/** Counts and text of a post are asked for again when somebody opens it after this time. */
const DETAILS_MS = 5 * 60_000;

export const rest = (from: number, to: number): Promise<void> => fbpDeps().pause(from + Math.random() * (to - from));

const lost = (): BridgeError => new BridgeError('NOT_FOUND', tr('Không mở được bài viết này trên Facebook'));

// ─── The post itself ────────────────────────────────────────────────────────

/** The two ids the Page writes under. Without the second one its own comments would pass for a customer's. */
export function pageIdsOf(accountId: string): PageIds {
  const profileId = fbpBinding(requireDb(), accountId)?.profileId || '';
  if (!profileId) throw new BridgeError('INTERNAL', tr('Chưa đọc được thông tin Page trên Facebook, bạn thử lại nhé'));
  return { pageId: fbpPageId(accountId), profileId };
}

function learnProfile(accountId: string, storyId: string): void {
  const db = requireDb();
  const binding = fbpBinding(db, accountId);
  const profileId = profileOfStory(storyId);
  if (binding && !binding.profileId && profileId) saveFbpBinding(db, { ...binding, profileId }, fbpDeps().now());
}

/** Facebook's list names a post by its row only: its number, from the row. */
export async function namedPost(accountId: string, post: PostRow): Promise<PostRow> {
  const nameless = isItemPost(post.id);
  if (!nameless && fbpBinding(requireDb(), accountId)?.profileId) return post;
  if (post.storyId) learnProfile(accountId, post.storyId);
  if (!nameless && fbpBinding(requireDb(), accountId)?.profileId) return post;
  const found = post.itemId ? readPostOfItem(await readFacebook(accountId, askPostOfItem(post.itemId))) : null;
  if (!found) throw lost();
  learnProfile(accountId, found.storyId);
  if (!nameless) return post;
  const named = namePost(requireDb(), accountId, post.id, found.postId, found.storyId);
  tellPost(accountId, publicPost(named), post.id);
  return named;
}

/** Asks for a post by its story id and keeps what comes, under the number it is known by here. */
async function readStory(accountId: string, storyId: string, known?: PostRow): Promise<PostRow> {
  const { profileId } = pageIdsOf(accountId);
  const told = readPost(await readFacebook(accountId, askPost(storyId)));
  if (!told) throw lost();
  const { id, ...details } = told;
  storePost(accountId, known?.id ?? id, { ...details, link: told.link || postLinkOf(profileId, told.feedbackId) || known?.link || '' });
  return postRow(requireDb(), accountId, known?.id ?? id)!;
}

/** Everything about the post: text, picture, counts, and where its comments go. The largest answer of all (1.4 MB). */
export const readPostDetails = async (accountId: string, post: PostRow): Promise<PostRow> =>
  readStory(accountId, post.storyId || storyIdOf(pageIdsOf(accountId).profileId, post.id), post);

/** A post Deplao may not have seen yet: a link led to it. */
export const readPostOfStory = (accountId: string, storyId: string): Promise<PostRow> => readStory(accountId, storyId);

/** The last question about each post itself, also while it is on its way. */
const details = new Map<string, { at: number; asked: Promise<PostRow> }>();

/** Text, large picture and counts of a post as Facebook has them; not more often than every few minutes, whoever asks. */
export function renewDetails(accountId: string, post: PostRow): Promise<PostRow> {
  const key = `${accountId}|${post.id}`;
  const last = details.get(key);
  if (last && fbpDeps().now() - last.at <= DETAILS_MS) return last.asked;
  const asked = (async () => readPostDetails(accountId, await namedPost(accountId, post)))();
  details.set(key, { at: fbpDeps().now(), asked });
  asked.catch(() => { if (details.get(key)?.asked === asked) details.delete(key); });
  return asked;
}

/** The place its comments go: a customer's comment tells it, for a third of the size of the whole post. */
export async function placedPost(accountId: string, post: PostRow): Promise<PostRow> {
  if (post.feedbackId) return post;
  const ids = pageIdsOf(accountId);
  if (post.newest) {
    const place = readOneComment(await readFacebook(accountId, askComment(commentNodeId(post.id, post.newest))), ids)?.postPlace;
    if (place) {
      savePost(requireDb(), accountId, post.id, { feedbackId: place, link: post.link || postLinkOf(ids.profileId, place) });
      return postRow(requireDb(), accountId, post.id)!;
    }
  }
  return readPostDetails(accountId, post);
}

// ─── Its comments ───────────────────────────────────────────────────────────

/** Some posts are known by the number of their photo or video, and their comments name another one: the comment keeps that name. */
export const within = (postId: string, comments: FbpComment[]): FbpComment[] =>
  comments.map((c) => (c.postId === postId ? c : { ...c, postId, nodeId: commentNodeId(c.postId, c.id) }));

export const nodeIdOf = (one: FbpStoredComment): string => one.nodeId || commentNodeId(one.postId, one.id);

export interface PostPage {
  /** The oldest comment under the post in this page; 0 = there are none after it. */
  low: number;
  next: string | null;
  /** Deplao had all of it before. */
  known: boolean;
  /** Comments of this page whose answers are not all here. */
  open: FbpComment[];
}

/** Facebook counts under a comment all answers below it. */
function answersMissing(accountId: string, one: FbpComment): boolean {
  if (one.answers === undefined) return false;
  const db = requireDb();
  return one.answers !== (one.depth ? answersBelow(db, accountId, one.rootId, one.id) : answersHere(db, accountId, one.id));
}

/** One page of comments. `below`: the place the page before it ended (its oldest comment). */
export async function readPostPage(accountId: string, post: PostRow, cursor: string | null, below: number, options: StoreOptions): Promise<PostPage> {
  const db = requireDb();
  const askedAt = fbpDeps().serverNow(accountId);
  const page = readComments(await readFacebook(accountId, askComments(post.feedbackId, cursor)), pageIdsOf(accountId));
  if (!page) throw lost();
  const comments = within(post.id, page.comments);
  const roots = comments.filter((c) => page.own.includes(c.id));
  const known = roots.every((c) => commentRow(db, accountId, c.id) && !answersMissing(accountId, c));
  if (page.total !== undefined) savePost(db, accountId, post.id, { comments: page.total });
  storeComments(accountId, comments, options);
  const low = !page.next ? 0 : roots.length ? Math.min(...roots.map((c) => c.at)) : below;
  // A comment that came while the answer was under way is not missing.
  const missing = rootsBetween(db, accountId, post.id, low, Math.min(below, askedAt) - 1).filter((id) => !page.own.includes(id));
  await dropGone(accountId, post, missing);
  return { low, next: page.next, known, open: roots.filter((c) => answersMissing(accountId, c)) };
}

/** Everything under one comment of a list. */
export async function readAnswersUnder(accountId: string, post: PostRow, above: FbpComment, options: StoreOptions): Promise<void> {
  if (!above.moreToken || !above.feedbackId) return;
  const db = requireDb();
  const listed: FbpComment[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    if (pages) await rest(300, 700);
    const page: CommentPage | null = readAnswers(await readFacebook(accountId, askAnswers(above.feedbackId, above.moreToken, above.depth ? 1 : 0, cursor)), pageIdsOf(accountId));
    if (!page) return;
    const comments = within(post.id, page.comments);
    storeComments(accountId, comments, options);
    listed.push(...comments);
    cursor = page.next;
  } while (cursor && ++pages < ANSWER_PAGES);
  for (const answer of listed) {
    if (answer.depth !== 1 || !answersMissing(accountId, answer)) continue;
    await rest(300, 700);
    await readAnswersUnder(accountId, post, answer, options);
  }
  if (cursor || !answersMissing(accountId, above)) return;
  const seen = new Set(listed.map((c) => c.id));
  await dropGone(accountId, post, answersUnder(db, accountId, [above.rootId])
    .filter((c) => !c.deleted && !seen.has(c.id) && (!above.depth || c.parentId === above.id)).map((c) => c.id));
}

/** A comment anywhere in a post with the one it belongs to and the answers there. */
export async function readAround(accountId: string, post: PostRow, commentId: string, options: StoreOptions): Promise<void> {
  const page = readComments(await readFacebook(accountId, askComments(post.feedbackId, null, commentId)), pageIdsOf(accountId));
  if (!page) throw lost();
  const comments = within(post.id, page.comments);
  storeComments(accountId, comments, options);
  const rootId = comments.find((c) => c.id === commentId)?.rootId || commentRow(requireDb(), accountId, commentId)?.rootId;
  const root = comments.find((c) => c.id === rootId);
  if (root && answersMissing(accountId, root)) await readAnswersUnder(accountId, post, root, options);
}

async function dropGone(accountId: string, post: PostRow, ids: string[]): Promise<void> {
  const gone: string[] = [];
  for (const id of ids.slice(0, CHECKS)) {
    const one = commentRow(requireDb(), accountId, id);
    if (one && isGone(await readFacebook(accountId, askComment(nodeIdOf(one))))) gone.push(id);
  }
  if (gone.length) dropComments(accountId, gone, 'missed');
}

/** One comment as it is now: new picture links, for instance. null: Facebook does not have it any more. */
export async function rereadComment(accountId: string, commentId: string): Promise<FbpStoredComment | null> {
  const db = requireDb();
  const old = commentRow(db, accountId, commentId);
  if (!old) return null;
  const lines = await readFacebook(accountId, askComment(nodeIdOf(old)));
  if (isGone(lines)) { dropComments(accountId, [commentId], 'missed'); return null; }
  const told = readOneComment(lines, pageIdsOf(accountId));
  if (told) storeComments(accountId, within(old.postId, [told]), { from: 'old', tell: true, links: true });
  return commentRow(db, accountId, commentId);
}

/** Name and picture of the customer of a comment conversation. */
export async function readCustomer(accountId: string, threadId: string): Promise<FbpProfile | null> {
  const { customerId = '', postId = '' } = fbpCommentThread(threadId) ?? {};
  const newest = newestBy(requireDb(), accountId, customerId, postId);
  const author = newest && (await rereadComment(accountId, newest.id))?.author;
  return author ? { id: threadId, name: author.name, picture: author.picture } : null;
}

export function resetCommentReadForTests(): void {
  details.clear();
}
