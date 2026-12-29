/**
 * Posts and comments of a Page as this computer knows them (tables fbp_posts and fbp_comments, accounts/fbpTables).
 * A post Facebook's list names by its row only is kept as `item:<row>` until its number is known.
 */
import type { FbpPost, FbpStoredComment } from '../../../models/facebookPage/comments';
import { UNKNOWN_AD } from '../../../shared/chat/adChat';
import { COMMENT_CHAT_TYPE } from '../../../shared/chat/commentChat';
import { fbpCommentThreadId } from '../../../shared/facebookPage/ids';
import type { FbpDb } from '../fbpDeps';

// ─── Settings and place reached ─────────────────────────────────────────────

/** `at`: every comment up to this time is here (0 = Deplao never looked). */
export function commentState(db: FbpDb, accountId: string): { on: boolean; at: number } {
  const on = db.queryOne<{ n: number }>(`SELECT comments_on AS n FROM fbp_accounts WHERE account_id = ?`, [accountId]);
  const at = db.queryOne<{ n: number }>(`SELECT comments_at AS n FROM fbp_sync_state WHERE account_id = ?`, [accountId]);
  return { on: Number(on?.n ?? 1) === 1, at: Number(at?.n) || 0 };
}

export function saveCommentsOn(db: FbpDb, accountId: string, on: boolean): void {
  db.run(`UPDATE fbp_accounts SET comments_on = ? WHERE account_id = ?`, [on ? 1 : 0, accountId]);
}

export function saveCommentsAt(db: FbpDb, accountId: string, at: number): void {
  db.run(`UPDATE fbp_sync_state SET comments_at = MAX(comments_at, ?) WHERE account_id = ?`, [at, accountId]);
}

// ─── Posts ──────────────────────────────────────────────────────────────────

/** A post with what the reading of its comments needs. */
export interface PostRow extends Omit<FbpPost, 'uncounted'> {
  /** Its row in Facebook's list of posts with comments. */
  itemId: string;
  /** Number of its newest comment, as that list tells it. */
  newest: string;
  /** The change up to which its comments are here (0 = never read). */
  readTo: number;
  /**
   * The comments directly under the post are here from `at` on without a hole; older ones go on at Facebook's mark `cursor`
   * ('' = there are none). null = never read.
   */
  older: { at: number; cursor: string } | null;
}

const POST_COLUMNS: Record<keyof Omit<PostRow, 'id'>, string> = {
  itemId: 'item_id', storyId: 'story_id', feedbackId: 'feedback_id', text: 'text', picture: 'picture', link: 'link', kind: 'kind', at: 'posted_at',
  comments: 'comments', reactions: 'reactions', shares: 'shares', changedAt: 'changed_at', newest: 'newest_comment', isRead: 'is_read', readTo: 'read_to',
  older: 'older',
};
const NUMBERS = new Set<string>(['at', 'comments', 'reactions', 'shares', 'changedAt', 'readTo']);

/** Kept as `<time>|<mark>`. */
function readOlder(value: unknown): PostRow['older'] {
  const [, at, cursor] = /^(\d+)\|(.*)$/.exec(String(value ?? '')) || [];
  return at === undefined ? null : { at: Number(at), cursor };
}

function toPost(r: any): PostRow {
  const post: any = { id: String(r.post_id) };
  for (const [key, column] of Object.entries(POST_COLUMNS)) {
    const value = r[column];
    post[key] = NUMBERS.has(key) ? Number(value) || 0 : key === 'isRead' ? Number(value) === 1 : key === 'older' ? readOlder(value) : String(value ?? '');
  }
  return post;
}

/** What the screens get of a post. */
export function publicPost({ itemId: _item, newest: _newest, readTo: _read, older, ...post }: PostRow): FbpPost {
  return { ...post, ...(older || post.comments ? {} : { uncounted: true }) };
}

export const itemPostId = (itemId: string): string => `item:${itemId}`;
/** The number of the post is not known yet. */
export const isItemPost = (postId: string): boolean => postId.startsWith('item:');

export function postRow(db: FbpDb, accountId: string, postId: string): PostRow | null {
  const row = db.queryOne<any>(`SELECT * FROM fbp_posts WHERE owner_zalo_id = ? AND post_id = ?`, [accountId, postId]);
  return row ? toPost(row) : null;
}

export function postOfItem(db: FbpDb, accountId: string, itemId: string): PostRow | null {
  const row = db.queryOne<any>(`SELECT * FROM fbp_posts WHERE owner_zalo_id = ? AND item_id = ? LIMIT 1`, [accountId, itemId]);
  return row ? toPost(row) : null;
}

/** A post as a screen calls it: it may still know the row, while the number turned up. */
export const postCalled = (db: FbpDb, accountId: string, id: string): PostRow | null =>
  postRow(db, accountId, id) ?? (isItemPost(id) ? postOfItem(db, accountId, id.slice(itemPostId('').length)) : null);

/** Facebook's name for a post that exists as an ad only. */
export const AD_POST = 'FB_AD_POST';

/** The list of all posts names a post by what is in it (PHOTOS…): one known to be an ad stays one. */
const setColumn = (name: string): string =>
  (name === 'kind' ? `kind = CASE WHEN fbp_posts.kind = '${AD_POST}' THEN fbp_posts.kind ELSE excluded.kind END` : `${name} = excluded.${name}`);

/** Writes only what is given. */
export function savePost(db: FbpDb, accountId: string, postId: string, patch: Partial<Omit<PostRow, 'id'>>): void {
  const entries = Object.entries(patch).filter(([key, value]) => value !== undefined && key in POST_COLUMNS) as Array<[keyof Omit<PostRow, 'id'>, any]>;
  const names = entries.map(([key]) => POST_COLUMNS[key]);
  const plain = (value: any) => (typeof value === 'boolean' ? Number(value) : value && typeof value === 'object' ? `${value.at}|${value.cursor}` : value);
  db.run(
    `INSERT INTO fbp_posts (${['owner_zalo_id', 'post_id', ...names].join(', ')}) VALUES (${['?', '?', ...names.map(() => '?')].join(', ')})
     ON CONFLICT(owner_zalo_id, post_id) DO ${names.length ? `UPDATE SET ${names.map(setColumn).join(', ')}` : 'NOTHING'}`,
    [accountId, postId, ...entries.map(([, value]) => plain(value))],
  );
  // Whoever comments on an ad came from it. Its comments name no number of the ad.
  if (patch.kind === AD_POST) {
    db.run(`UPDATE contacts SET ad_ids = '${UNKNOWN_AD}' WHERE owner_zalo_id = ? AND contact_id > ? AND contact_id < ? AND COALESCE(ad_ids, '') = ''`,
      [accountId, fbpCommentThreadId(postId, ''), fbpCommentThreadId(postId, 'x')]);
  }
}

/** The number of a post turned up: its row goes on under it, together with what was known under that number already. */
export function namePost(db: FbpDb, accountId: string, from: string, postId: string, storyId: string): PostRow {
  const old = postRow(db, accountId, from);
  const known = postRow(db, accountId, postId);
  const { id: _id, ...rest } = old ?? ({} as PostRow);
  savePost(db, accountId, postId, {
    ...(known ? {
      itemId: rest.itemId, changedAt: rest.changedAt, newest: rest.newest, isRead: rest.isRead, comments: Math.max(known.comments, rest.comments || 0),
      ...(rest.kind === AD_POST ? { kind: rest.kind } : {}),
    } : rest),
    storyId,
  });
  if (from !== postId) db.run(`DELETE FROM fbp_posts WHERE owner_zalo_id = ? AND post_id = ?`, [accountId, from]);
  return postRow(db, accountId, postId)!;
}

/** The posts with comments, the newest change first. */
export function changedPosts(db: FbpDb, accountId: string, limit: number, before = Number.MAX_SAFE_INTEGER): PostRow[] {
  return db.query<any>(
    `SELECT * FROM fbp_posts WHERE owner_zalo_id = ? AND changed_at > 0 AND changed_at < ? ORDER BY changed_at DESC LIMIT ?`, [accountId, before, limit],
  ).map(toPost);
}

/**
 * Posts with news since `known`, the oldest change first. One nobody read yet counts only when it changed after that time:
 * the older ones wait until somebody opens them.
 */
export function postsToRead(db: FbpDb, accountId: string, known: number): PostRow[] {
  return db.query<any>(
    `SELECT * FROM fbp_posts WHERE owner_zalo_id = ? AND changed_at > read_to AND (read_to > 0 OR changed_at > ?) ORDER BY changed_at`, [accountId, known],
  ).map(toPost);
}

/**
 * The post that holds the newest comments nobody read yet: at its top when it was never opened, else below what is here of
 * it. `at`: none of them is newer than this. `without`: posts to leave out.
 */
export function newestUnread(db: FbpDb, accountId: string, without: ReadonlySet<string>): { post: PostRow; at: number } | null {
  const row = db.query<any>(
    `SELECT *, CASE WHEN older IS NULL THEN changed_at ELSE CAST(older AS INTEGER) END AS top FROM fbp_posts
     WHERE owner_zalo_id = ? AND changed_at > 0 AND (older IS NULL OR older NOT LIKE '%|') ORDER BY top DESC LIMIT ?`, [accountId, without.size + 1],
  ).find((r) => !without.has(String(r.post_id)));
  return row ? { post: toPost(row), at: Number(row.top) } : null;
}

/** The last change of the post furthest down in the list of posts with comments; 0 = there is none. */
export const listedDownTo = (db: FbpDb, accountId: string): number =>
  number(db, `SELECT MIN(changed_at) AS n FROM fbp_posts WHERE owner_zalo_id = ? AND changed_at > 0`, [accountId]);

/** Conversations under posts, or posts, with something newer than a time: whichever are more. */
export const commentsSince = (db: FbpDb, accountId: string, at: number): number => Math.max(
  number(db, `SELECT COUNT(*) AS n FROM contacts WHERE owner_zalo_id = ? AND contact_type = '${COMMENT_CHAT_TYPE}' AND last_message_time > ?`, [accountId, at]),
  number(db, `SELECT COUNT(*) AS n FROM fbp_posts WHERE owner_zalo_id = ? AND changed_at > ?`, [accountId, at]));

/** Every post seen, the newest first. */
export function newestPosts(db: FbpDb, accountId: string, limit: number, before = Number.MAX_SAFE_INTEGER): PostRow[] {
  return db.query<any>(
    `SELECT * FROM fbp_posts WHERE owner_zalo_id = ? AND posted_at > 0 AND posted_at < ? ORDER BY posted_at DESC LIMIT ?`, [accountId, before, limit],
  ).map(toPost);
}

// ─── Comments ───────────────────────────────────────────────────────────────

const COLUMNS = `comment_id, post_id, parent_id, root_id, depth, thread_id, author_id, from_page, at, deleted, data`;

function toComment(r: any): FbpStoredComment {
  let data: any = {};
  try { data = JSON.parse(String(r.data || '{}')) || {}; } catch { /* a broken row still has its columns */ }
  const { name = '', picture = '', ...rest } = data;
  return {
    feedbackId: '', text: '', mentions: [], files: [], link: '', ...rest,
    id: String(r.comment_id), postId: String(r.post_id), parentId: String(r.parent_id || ''), rootId: String(r.root_id), depth: Number(r.depth) || 0,
    threadId: String(r.thread_id || ''), author: { id: String(r.author_id), name, picture }, fromPage: Number(r.from_page) === 1, at: Number(r.at) || 0,
    ...(Number(r.deleted) ? { deleted: true } : {}),
  };
}

export function commentRow(db: FbpDb, accountId: string, commentId: string): FbpStoredComment | null {
  const row = db.queryOne<any>(`SELECT ${COLUMNS} FROM fbp_comments WHERE owner_zalo_id = ? AND comment_id = ?`, [accountId, commentId]);
  return row ? toComment(row) : null;
}

/** What the screens get of a comment: without the marks only Facebook's answers need. */
export function publicComment({ moreToken: _token, feedbackId: _place, postPlace: _post, nodeId: _node, ...comment }: FbpStoredComment): FbpStoredComment {
  return { ...comment, feedbackId: '' };
}

/** A push about likes names a comment by the place its likes go. */
export function commentByPlace(db: FbpDb, accountId: string, postId: string, feedbackId: string): FbpStoredComment | null {
  const row = db.queryOne<any>(
    `SELECT ${COLUMNS} FROM fbp_comments WHERE owner_zalo_id = ? AND post_id = ? AND json_extract(data, '$.feedbackId') = ? LIMIT 1`, [accountId, postId, feedbackId],
  );
  return row ? toComment(row) : null;
}

export function saveComment(db: FbpDb, accountId: string, c: FbpStoredComment): void {
  const { id, postId, parentId, rootId, depth, threadId, author, fromPage, at, deleted, localPath: _path, postPlace: _place, moreToken, ...rest } = c;
  // The token asks for the answers under a comment: without any there is nothing to ask for.
  const data = { ...rest, name: author.name, picture: author.picture, ...(rest.answers && moreToken ? { moreToken } : {}) };
  db.run(
    `INSERT INTO fbp_comments (owner_zalo_id, ${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_zalo_id, comment_id) DO UPDATE SET parent_id = excluded.parent_id, root_id = excluded.root_id, depth = excluded.depth,
       thread_id = excluded.thread_id, author_id = excluded.author_id, from_page = excluded.from_page, at = excluded.at, deleted = excluded.deleted, data = excluded.data`,
    [accountId, id, postId, parentId, rootId || id, depth ?? 0, threadId, author.id, fromPage ? 1 : 0, at, deleted ? 1 : 0, JSON.stringify(data)],
  );
}

const list = (db: FbpDb, where: string, params: any[]): FbpStoredComment[] => db.query<any>(`SELECT ${COLUMNS} FROM fbp_comments WHERE ${where}`, params).map(toComment);

/** Comments directly under a post, the newest first; `before`: the ones older than that. */
export const rootComments = (db: FbpDb, accountId: string, postId: string, limit: number, before?: { at: number; id: string }): FbpStoredComment[] => list(db,
  `owner_zalo_id = ? AND post_id = ? AND depth = 0 ${before ? 'AND (at < ? OR (at = ? AND comment_id < ?))' : ''} ORDER BY at DESC, comment_id DESC LIMIT ?`,
  [accountId, postId, ...(before ? [before.at, before.at, before.id] : []), limit]);

/** Every answer under some comments of a post, the oldest first. */
export const answersUnder = (db: FbpDb, accountId: string, rootIds: string[]): FbpStoredComment[] => (rootIds.length ? list(db,
  `owner_zalo_id = ? AND root_id IN (${rootIds.map(() => '?').join(', ')}) AND comment_id != root_id ORDER BY at, comment_id`, [accountId, ...rootIds]) : []);

/** Answers of the Page that came before the comment they belong to. */
export const homelessAnswers = (db: FbpDb, accountId: string, parentId: string): FbpStoredComment[] =>
  list(db, `owner_zalo_id = ? AND post_id = (SELECT post_id FROM fbp_comments WHERE owner_zalo_id = ? AND comment_id = ?) AND parent_id = ? AND from_page = 1 AND thread_id = ''`,
    [accountId, accountId, parentId, parentId]);

/** The newest comment somebody wrote under a post. */
export const newestBy = (db: FbpDb, accountId: string, authorId: string, postId = ''): FbpStoredComment | null => list(db,
  `owner_zalo_id = ? AND author_id = ? ${postId ? 'AND post_id = ?' : ''} AND deleted = 0 ORDER BY at DESC, comment_id DESC LIMIT 1`,
  [accountId, authorId, ...(postId ? [postId] : [])])[0] ?? null;

const number = (db: FbpDb, sql: string, params: any[]): number => Number(db.queryOne<{ n: number }>(sql, params)?.n) || 0;

/** How many answers under a comment are here. */
export const answersHere = (db: FbpDb, accountId: string, rootId: string): number =>
  number(db, `SELECT COUNT(*) AS n FROM fbp_comments WHERE owner_zalo_id = ? AND root_id = ? AND comment_id != root_id AND deleted = 0`, [accountId, rootId]);

/** How many answers below an answer are here: those to it, those to them, and so on. */
export const answersBelow = (db: FbpDb, accountId: string, rootId: string, answerId: string): number => number(db,
  `WITH RECURSIVE below(id) AS (
     SELECT ? UNION SELECT c.comment_id FROM fbp_comments c JOIN below b ON c.parent_id = b.id WHERE c.owner_zalo_id = ? AND c.root_id = ?
   ) SELECT COUNT(*) AS n FROM fbp_comments WHERE owner_zalo_id = ? AND comment_id IN (SELECT id FROM below) AND comment_id != ? AND deleted = 0`,
  [answerId, accountId, rootId, accountId, answerId]);

/** What the Page wrote under a post since a time, the newest first. */
export const pageCommentsSince = (db: FbpDb, accountId: string, postId: string, since: number): FbpStoredComment[] =>
  list(db, `owner_zalo_id = ? AND post_id = ? AND from_page = 1 AND deleted = 0 AND at >= ? ORDER BY at DESC, comment_id DESC`, [accountId, postId, since]);

export const commentsHere = (db: FbpDb, accountId: string, postId: string): number =>
  number(db, `SELECT COUNT(*) AS n FROM fbp_comments WHERE owner_zalo_id = ? AND post_id = ? AND deleted = 0`, [accountId, postId]);

/** Comments directly under a post between two times: what Facebook should still show there. */
export const rootsBetween = (db: FbpDb, accountId: string, postId: string, from: number, to: number): string[] => db.query<{ comment_id: string }>(
  `SELECT comment_id FROM fbp_comments WHERE owner_zalo_id = ? AND post_id = ? AND depth = 0 AND deleted = 0 AND at BETWEEN ? AND ? ORDER BY at DESC`,
  [accountId, postId, from, to]).map((r) => String(r.comment_id));
