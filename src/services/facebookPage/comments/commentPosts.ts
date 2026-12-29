/**
 * What the screens ask about posts: the list, one post with its comments, more of them, the comment conversations of a
 * customer, whether the Page takes comments at all. One payload object in, a plain object out, a BridgeError with a text
 * for the screen on failure (like send/).
 *
 * A post answers from what is stored at once. Only the first time somebody opens it, or scrolls further down than was ever
 * read, Facebook is asked; whatever comes in afterwards reaches the screen as the event 'comments'.
 */
import type { FbpComment, FbpPost, FbpStoredComment } from '../../../models/facebookPage/comments';
import { notCommentChatSql } from '../../../shared/chat/commentChat';
import { fbpCommentThread, fbpPageId } from '../../../shared/facebookPage/ids';
import { tr } from '../../../shared/i18n';
import { BridgeError } from '../../bridges/BridgeError';
import { ensureFbpTables } from '../accounts/fbpTables';
import { fbpDeps, fbpWarn, reasonOf, requireDb, safeEmit } from '../fbpDeps';
import { askAllPosts, markItemRead } from './commentDocs';
import { outdatedError, readFacebook, writeFacebook } from './commentGraph';
import { listFurther } from './commentList';
import { readAllPosts } from './commentParse';
import { namedPost, readAnswersUnder, readAround, readPostPage, renewDetails, rest } from './commentRead';
import { storePost } from './commentStore';
import { commentProblem, followOpenPost, readFirstPage, startFbpComments, stopFbpComments } from './commentSync';
import {
  answersUnder, changedPosts, commentRow, commentState, isItemPost, postCalled, postRow, publicComment, publicPost, rootComments, saveCommentsOn, savePost, type PostRow,
} from './commentTables';

export interface AccountPayload { accountId: string }
export interface PostPayload extends AccountPayload { postId: string }

/** Comments directly under the post in one page of the screen. */
const PAGE = 20;
const POSTS = 20;
/** Pages of Facebook asked for at once to find older comments. */
const MORE_PAGES = 5;

export function accountOf(p: AccountPayload): string {
  const accountId = String(p?.accountId ?? '').trim();
  if (!fbpPageId(accountId)) throw new BridgeError('BAD_REQUEST', tr('Thiếu tài khoản Page'));
  ensureFbpTables(requireDb());
  return accountId;
}

export function postOf(p: PostPayload): { accountId: string; post: PostRow } {
  const accountId = accountOf(p);
  const post = postCalled(requireDb(), accountId, String(p.postId ?? ''));
  if (!post) throw new BridgeError('NOT_FOUND', tr('Deplao chưa có bài viết này'));
  return { accountId, post };
}

// ─── The list ───────────────────────────────────────────────────────────────

export interface PostList {
  posts: FbpPost[];
  /** Asks for the page after this one; '' = the end. */
  next: string;
}

/**
 * Posts with comments, the newest change first; `all`: every post of the Page, asked for at Facebook; `ids`: only these, as
 * they are here, always under their number (a setting that names a post has to hold it).
 */
export async function listPosts(p: AccountPayload & { all?: boolean; next?: string; ids?: string[] }): Promise<PostList> {
  const accountId = accountOf(p);
  const next = String(p.next ?? '');
  if (Array.isArray(p.ids)) return { posts: await postsCalled(accountId, p.ids.map(String)), next: '' };
  return p.all ? allPosts(accountId, next) : commentedPosts(accountId, Number(next) || Number.MAX_SAFE_INTEGER);
}

async function postsCalled(accountId: string, ids: string[]): Promise<FbpPost[]> {
  const posts: FbpPost[] = [];
  for (const id of ids) {
    const post = postCalled(requireDb(), accountId, id);
    if (post) posts.push(publicPost(isItemPost(post.id) ? await namedPost(accountId, post) : post));
  }
  return posts;
}

async function commentedPosts(accountId: string, before: number): Promise<PostList> {
  const db = requireDb();
  let posts = changedPosts(db, accountId, POSTS, before);
  if (posts.length < POSTS) {
    const more = await listFurther(accountId, before).catch((err) => {
      fbpWarn(`older posts could not be listed: ${reasonOf(err)}`);
      return false; // what is here is shown all the same
    });
    if (more) posts = changedPosts(db, accountId, POSTS, before);
  }
  return { posts: posts.map(publicPost), next: posts.length === POSTS ? String(posts[posts.length - 1].changedAt) : '' };
}

/** Facebook lists posts by day. When one day holds more than a page, more are asked for at once until the day ends. */
async function allPosts(accountId: string, until: string): Promise<PostList> {
  for (let count = 12; ; count *= 2) {
    const page = readAllPosts(await readFacebook(accountId, askAllPosts(fbpPageId(accountId), until, count)));
    if (!page) throw outdatedError();
    if (page.next && page.next === until && count < 90) continue;
    const db = requireDb();
    for (const { id, ...told } of page.posts) {
      const old = postRow(db, accountId, id);
      savePost(db, accountId, id, {
        at: told.at, storyId: told.storyId || old?.storyId || '', kind: told.kind || old?.kind || '', text: old?.text || told.text, picture: old?.picture || told.picture,
      });
    }
    return { posts: page.posts.map((told) => publicPost(postRow(db, accountId, told.id)!)), next: page.next === until ? '' : page.next };
  }
}

// ─── One post ───────────────────────────────────────────────────────────────

export interface PostView {
  post: FbpPost;
  /** Comments under the post, the newest first, then the answers below them, the oldest first. */
  comments: FbpStoredComment[];
  hasOlder: boolean;
}

/** Local copies of the pictures, where there are any (comments in a conversation have them). */
function withFiles(accountId: string, comments: FbpStoredComment[]): FbpStoredComment[] {
  const paths = new Map(requireDb().query<{ msg_id: string; local_paths: string }>(
    `SELECT msg_id, local_paths FROM messages WHERE owner_zalo_id = ? AND msg_id IN (${comments.map(() => '?').join(', ') || "''"}) AND local_paths LIKE '%"main"%'`,
    [accountId, ...comments.map((c) => c.id)],
  ).map((r) => [String(r.msg_id), JSON.parse(r.local_paths).main as string]));
  return comments.map((c) => ({ ...publicComment(c), ...(paths.get(c.id) ? { localPath: paths.get(c.id) } : {}) }));
}

function viewOf(accountId: string, postId: string, before?: { at: number; id: string }): PostView {
  const db = requireDb();
  const post = postRow(db, accountId, postId)!;
  const roots = rootComments(db, accountId, postId, PAGE + 1, before).filter((c) => c.at >= (post.older?.at ?? 0));
  const shown = roots.slice(0, PAGE);
  return {
    post: publicPost(post), comments: withFiles(accountId, [...shown, ...answersUnder(db, accountId, shown.map((c) => c.id))]),
    hasOlder: roots.length > PAGE || !!post.older?.cursor,
  };
}

/** The answers of a page that was just read, one comment after the other: the screen shows them as they come. */
async function answersLater(accountId: string, post: PostRow, open: FbpComment[]): Promise<void> {
  try {
    for (const one of open) {
      await rest(300, 900);
      await readAnswersUnder(accountId, post, one, { from: 'old', tell: true });
    }
  } catch (err) {
    fbpWarn(`answers of a post could not be loaded: ${reasonOf(err)}`);
  }
}

/** The post itself, for a screen that shows its picture or needs all of its text. */
export async function postDetails(p: PostPayload): Promise<{ post: FbpPost }> {
  const { accountId, post } = postOf(p);
  const { id } = await renewDetails(accountId, post);
  return { post: publicPost(postRow(requireDb(), accountId, id)!) };
}

/** Somebody opens a post: its newest comments. Its likes are followed live from now on. `fresh`: ask Facebook, whatever is here. */
export async function openPost(p: PostPayload & { fresh?: boolean }): Promise<PostView> {
  const { accountId, post: asked } = postOf(p);
  let post = asked;
  if (!post.older || p.fresh) {
    const first = await readFirstPage(accountId, post);
    post = first.post;
    // Everybody who asked meanwhile got this same list: whoever comes first reads the answers
    void answersLater(accountId, post, first.open.splice(0));
  }
  followOpenPost(accountId, post.id);
  void renewDetails(accountId, post).catch((err) => fbpWarn(`details of a post could not be read: ${reasonOf(err)}`));
  return viewOf(accountId, post.id);
}

/** The comments before one of them. */
export async function moreComments(p: PostPayload & { before: { at: number; id: string } }): Promise<PostView> {
  const { accountId, post } = postOf(p);
  const before = { at: Number(p.before?.at) || 0, id: String(p.before?.id ?? '') };
  if (!before.at) throw new BridgeError('BAD_REQUEST', tr('Thiếu bình luận'));
  const open: FbpComment[] = [];
  for (let pages = 0; ; pages++) {
    const here = viewOf(accountId, post.id, before);
    const roots = here.comments.filter((c) => !c.depth).length;
    const older = postRow(requireDb(), accountId, post.id)?.older;
    // One more page is enough, unless the screen is further down than what was read last: then nothing of it is new there
    if (roots >= PAGE || (pages && roots) || pages === MORE_PAGES || !older?.cursor) {
      void answersLater(accountId, post, open);
      return here;
    }
    const page = await readPostPage(accountId, post, older.cursor, older.at, { from: 'old' });
    savePost(requireDb(), accountId, post.id, { older: { at: page.low, cursor: page.next || '' } });
    open.push(...page.open);
  }
}

/** A comment under the post with everything below it, asked for now. */
export async function loadAnswers(p: AccountPayload & { commentId: string }): Promise<{ comments: FbpStoredComment[] }> {
  const { accountId, one } = commentOf(p);
  await readAround(accountId, postOf({ accountId, postId: one.postId }).post, one.rootId, { from: 'old' });
  const db = requireDb();
  const root = commentRow(db, accountId, one.rootId);
  return { comments: withFiles(accountId, [...(root ? [root] : []), ...answersUnder(db, accountId, [one.rootId])]) };
}

export function commentOf(p: AccountPayload & { commentId: string }): { accountId: string; one: FbpStoredComment } {
  const accountId = accountOf(p);
  const one = commentRow(requireDb(), accountId, String(p.commentId ?? ''));
  if (!one) throw new BridgeError('NOT_FOUND', tr('Deplao chưa có bình luận này'));
  if (one.deleted) throw new BridgeError('NOT_FOUND', tr('Bình luận này đã bị xoá trên Facebook'));
  return { accountId, one };
}

// ─── Conversations ──────────────────────────────────────────────────────────

export interface CommentThread {
  threadId: string;
  postId: string;
  postText: string;
  postPicture: string;
  lastMessage: string;
  at: number;
  unread: number;
}

/** Everywhere a customer talks with the Page: under which posts, and whether there is a Messenger chat. */
export async function customerThreads(p: AccountPayload & { customerId: string }): Promise<{ threads: CommentThread[]; hasChat: boolean }> {
  const accountId = accountOf(p);
  const customerId = String(p.customerId ?? '');
  const db = requireDb();
  const threads = db.query<any>(
    `SELECT c.contact_id, c.last_message, c.last_message_time, c.unread_count, w.post_id, p.text, p.picture
     FROM (SELECT DISTINCT thread_id, post_id FROM fbp_comments WHERE owner_zalo_id = ? AND author_id = ? AND thread_id != '') w
     JOIN contacts c ON c.owner_zalo_id = ? AND c.contact_id = w.thread_id
     LEFT JOIN fbp_posts p ON p.owner_zalo_id = ? AND p.post_id = w.post_id ORDER BY c.last_message_time DESC LIMIT 50`,
    [accountId, customerId, accountId, accountId],
  ).map((r) => ({
    threadId: String(r.contact_id), postId: String(r.post_id), postText: String(r.text || ''), postPicture: String(r.picture || ''),
    lastMessage: String(r.last_message || ''), at: Number(r.last_message_time) || 0, unread: Number(r.unread_count) || 0,
  }));
  return { threads, hasChat: hasChatWith(accountId, customerId) };
}

const hasChatWith = (accountId: string, customerId: string): boolean =>
  !!requireDb().queryOne(`SELECT 1 FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND ${notCommentChatSql()}`, [accountId, customerId]);

/** What a comment conversation is about: the post as it is known here, and whether there is a Messenger chat with its customer. */
export async function threadPost(p: AccountPayload & { threadId: string }): Promise<{ post: FbpPost; hasChat: boolean }> {
  const accountId = accountOf(p);
  const thread = fbpCommentThread(p.threadId);
  const { post } = postOf({ accountId, postId: thread?.postId || '' });
  return { post: publicPost(post), hasChat: hasChatWith(accountId, thread!.customerId) };
}

/** The user read a comment conversation in Deplao. Facebook knows "read" for a whole post only: it is told with the last one. */
export async function markCommentsRead(accountId: string, threadId: string): Promise<void> {
  const db = requireDb();
  ensureFbpTables(db);
  db.run(`UPDATE contacts SET unread_count = 0, marked_unread = 0, has_mention = 0 WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId]);
  const post = postRow(db, accountId, fbpCommentThread(threadId)?.postId || '');
  if (!post) return;
  if (db.queryOne(`SELECT 1 FROM contacts WHERE owner_zalo_id = ? AND contact_id GLOB ? AND unread_count > 0 LIMIT 1`, [accountId, `cmt_${post.id}_*`])) return;
  await tellRead(accountId, post);
}

async function tellRead(accountId: string, post: PostRow): Promise<void> {
  if (!post.itemId || post.isRead) return;
  storePost(accountId, post.id, { isRead: true });
  try {
    await writeFacebook(accountId, markItemRead(fbpPageId(accountId), [post.itemId]));
  } catch (err) {
    storePost(accountId, post.id, { isRead: false }); // the next look at the conversation tries again
    throw err;
  }
}

/** The user has seen all of a post: its conversations hold nothing unread any more. `read`: how many of them did. */
export async function markPostRead(p: PostPayload): Promise<{ read: number }> {
  const { accountId, post } = postOf(p);
  const db = requireDb();
  const unread = db.query<{ contact_id: string }>(
    `SELECT contact_id FROM contacts WHERE owner_zalo_id = ? AND contact_id GLOB ? AND (unread_count > 0 OR marked_unread = 1)`, [accountId, `cmt_${post.id}_*`],
  );
  db.transaction(() => {
    for (const { contact_id: id } of unread) {
      db.run(`UPDATE contacts SET unread_count = 0, marked_unread = 0, has_mention = 0 WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, id]);
    }
  });
  for (const { contact_id: contactId } of unread) safeEmit('db:unreadChanged', { zaloId: accountId, contactId, unread: 0, source: 'read_progress' });
  await tellRead(accountId, post).catch((err) => fbpWarn(`a post could not be marked as read on Facebook: ${reasonOf(err)}`));
  return { read: unread.length };
}

// ─── Settings ───────────────────────────────────────────────────────────────

export async function getCommentSettings(p: AccountPayload): Promise<{ on: boolean; problem: string }> {
  const accountId = accountOf(p);
  return { on: commentState(requireDb(), accountId).on, problem: commentProblem(accountId) };
}

/** Off: nothing new comes in, what is here stays. */
export async function setCommentSettings(p: AccountPayload & { on: boolean }): Promise<{ on: boolean; problem: string }> {
  const accountId = accountOf(p);
  saveCommentsOn(requireDb(), accountId, !!p.on);
  stopFbpComments(accountId);
  let online = false;
  try { online = fbpDeps().line(accountId).isOpen; } catch { /* it starts when the Page connects */ }
  if (p.on && online) void startFbpComments(accountId);
  return getCommentSettings({ accountId });
}
