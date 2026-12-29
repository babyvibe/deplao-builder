/**
 * Stores the comments of a Page: each one in fbp_comments, and those of a customer, with the Page's answers to them, as
 * messages too. A comment conversation then has everything a chat has in Deplao: list, search, labels, notes, reply state.
 *
 *  - One conversation = one customer under one post: thread `cmt_<post>_<customer>`, contacts.contact_type 'comment'.
 *  - A comment is in one conversation only. A customer's comment is in their own, also when it answers somebody else; the
 *    Page's is in that of the comment it answers. What the Page writes directly under its post is shown with the post only.
 *  - Facebook tells a comment in parts (a push knows less than a page of the list): what it leaves out stays as it was.
 *  - A new comment is announced as `event:comment`, never as `event:message`: whoever answers messages by itself (AI,
 *    workflows, API subscribers) must not answer in public by accident.
 */
import type { FbpAttachment } from '../../../models/facebookPage';
import type { FbpComment, FbpCommentFile, FbpCommentsChanged, FbpPost, FbpStoredComment } from '../../../models/facebookPage/comments';
import { COMMENT_CHAT_TYPE } from '../../../shared/chat/commentChat';
import { contactReplyStateSql } from '../../../shared/chat/replyState';
import { commentEntry, commentFiles, commentReactions, commentWords } from '../../../shared/facebookPage/commentMessage';
import { FBP_CHANNEL, fbpCommentThread, fbpCommentThreadId, fbpPageId } from '../../../shared/facebookPage/ids';
import { tr } from '../../../shared/i18n';
import { ensureFbpTables, fbpBinding } from '../accounts/fbpTables';
import { takePersonDetails } from '../contacts/fbpPerson';
import { fbpDeps, requireDb, safeEmit, safeEmitFbp, type FbpDb } from '../fbpDeps';
import { mapFbpMessage, type FbpRow } from '../ingest/fbpMessageMap';
import { addFbpAds } from '../ingest/fbpAds';
import { each, refreshListSoon } from '../ingest/fbpStore';
import { queueFbpDownloads } from '../media/fbpMedia';
import { postLinkOf } from './commentDocs';
import {
  AD_POST, answersUnder, commentByPlace, commentRow, homelessAnswers, newestBy, postRow, publicComment, publicPost, saveComment, savePost, type PostRow,
} from './commentTables';

/**
 * live: pushed just now. missed: found by looking, news when it was written after `since`. old: part of a post that is
 * read for the first time. own: done by Deplao itself.
 */
export type CommentSource = 'live' | 'missed' | 'old' | 'own';

const DAY_MS = 24 * 3_600_000;
/** What was found by looking is some minutes old already: a comment makes no sound when it is older than this. */
const LATE_MS = 6 * 60_000;
/** More than this at once is no news for the screens: they read the list again. */
const TELL_MAX = 60;

interface Ctx {
  db: FbpDb;
  accountId: string;
  from: CommentSource;
  since: number;
  links: boolean;
  /** Facebook's time. */
  now: number;
  posts: Map<string, PostRow | null>;
  /** Announcements: they go out after the commit. */
  after: Array<() => void>;
  changed: Map<string, FbpStoredComment>;
  inserted: number;
  silent: boolean;
}

export interface StoreOptions {
  from: CommentSource;
  since?: number;
  /** The screens hear about old comments too: somebody looks at the post. */
  tell?: boolean;
  /** New picture links are what it was asked for: they replace the stored ones, however long those should work. */
  links?: boolean;
}

function store(accountId: string, { from, since = 0, tell = from !== 'old', links = false }: StoreOptions, work: (c: Ctx) => void): number {
  const db = requireDb();
  ensureFbpTables(db);
  const c: Ctx = {
    db, accountId, from, since, links, now: fbpDeps().serverNow(accountId), posts: new Map(), after: [], changed: new Map(), inserted: 0, silent: false,
  };
  db.transaction(() => work(c));
  for (const run of c.after) run();
  if (tell && c.changed.size) tellScreens(accountId, [...c.changed.values()]);
  if (c.silent) refreshListSoon(accountId, c.inserted);
  return c.inserted;
}

const postOf = (c: Ctx, postId: string): PostRow | null => {
  if (!c.posts.has(postId)) c.posts.set(postId, postRow(c.db, c.accountId, postId));
  return c.posts.get(postId)!;
};

/** The open post and the open conversations follow this. */
function tellScreens(accountId: string, changed: FbpStoredComment[]): void {
  const byPost = new Map<string, FbpStoredComment[]>();
  for (const one of changed) byPost.set(one.postId, [...(byPost.get(one.postId) ?? []), publicComment(one)]);
  for (const [postId, comments] of byPost) {
    const post = postRow(requireDb(), accountId, postId);
    const event: FbpCommentsChanged = {
      postId, ...(comments.length > TELL_MAX ? { comments: [], many: true } : { comments }), ...(post ? { post: publicPost(post) } : {}),
    };
    safeEmitFbp('comments', accountId, event);
  }
}

// ─── Taking a comment in ────────────────────────────────────────────────────

/** Returns how many of them are new in a conversation. */
export function storeComments(accountId: string, comments: FbpComment[], options: StoreOptions): number {
  return store(accountId, options, (c) => {
    // By time, a comment comes before its answers.
    each('comment', [...comments].sort((a, b) => a.at - b.at), (one) => take(c, one));
  });
}

/** Unix ms a link of Facebook's file servers works until; 0 = it does not say. */
const linkEnd = (url: string): number => parseInt(/[?&]oe=([0-9a-f]{8})(?:&|$)/i.exec(url)?.[1] || '0', 16) * 1000;

/** Facebook signs the same picture anew with every answer: the stored link stays until its last day. */
const lasts = (c: Ctx, link: string | undefined): boolean => !!link && !c.links && (linkEnd(link) || Infinity) > c.now + DAY_MS;

const sameFiles = (c: Ctx, old: FbpCommentFile[], told: FbpCommentFile[]): boolean =>
  old.length === told.length && old.every((f, i) => f.type === told[i].type && (f.id || '') === (told[i].id || '') && lasts(c, f.url || f.previewUrl));

function take(c: Ctx, told: FbpComment): void {
  const old = commentRow(c.db, c.accountId, told.id);
  if (old?.deleted) return; // an answer that was under way when it was deleted
  const post = postOf(c, told.postId);
  if (told.postPlace && post && !post.feedbackId) learnPlace(c, post, told.postPlace);
  const parent = told.parentId ? commentRow(c.db, c.accountId, told.parentId) : null;
  const next = merge(c, told, old, parent);
  if (old && plain(old) === plain(next)) return;
  if (!old && c.from === 'own' && post) savePost(c.db, c.accountId, post.id, { comments: ++post.comments });
  keep(c, next, parent, { news: !old && isNews(c, next), housed: !!old?.threadId });
}

const isNews = (c: Ctx, one: FbpStoredComment): boolean => c.from === 'live' || c.from === 'own' || (c.from === 'missed' && one.at > c.since);

/** For comparing: the token is a new one every time. */
const plain = ({ moreToken: _token, ...comment }: FbpStoredComment): string =>
  JSON.stringify(comment, (_key, value) => (value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))) : value));

function merge(c: Ctx, told: FbpComment, old: FbpStoredComment | null, parent: FbpStoredComment | null): FbpStoredComment {
  const { postPlace: _place, ...known } = Object.fromEntries(Object.entries(told).filter(([, value]) => value !== undefined)) as FbpComment;
  const parentId = told.parentId || old?.parentId || '';
  const rootId = told.rootId || old?.rootId || parent?.rootId || parentId || told.id;
  const above = parent ?? (rootId !== told.id ? commentRow(c.db, c.accountId, rootId) : null);
  return {
    ...old, ...known, parentId, rootId,
    depth: told.depth ?? old?.depth ?? (parent ? (parent.depth ?? 0) + 1 : parentId ? 1 : 0),
    threadId: old?.threadId || (told.fromPage ? above?.threadId || '' : fbpCommentThreadId(told.postId, told.author.id)),
    feedbackId: told.feedbackId || old?.feedbackId || '', link: told.link || old?.link || '',
    author: {
      id: told.author.id, name: told.author.name || old?.author.name || '',
      picture: !told.author.picture || lasts(c, old?.author.picture) ? old?.author.picture || '' : told.author.picture,
    },
    files: old && sameFiles(c, old.files, told.files) ? old.files : told.files,
    ...(old && old.text !== told.text ? { edited: true } : {}),
  };
}

function learnPlace(c: Ctx, post: PostRow, feedbackId: string): void {
  const link = post.link || postLinkOf(fbpBinding(c.db, c.accountId)?.profileId || '', feedbackId);
  savePost(c.db, c.accountId, post.id, { feedbackId, link });
  Object.assign(post, { feedbackId, link });
}

/** `housed`: it was in its conversation before. No message there now means that the user deleted it. */
interface Keeping { news: boolean; housed: boolean }

/** Writes a comment as it is now, and its message when it is in a conversation. */
function keep(c: Ctx, one: FbpStoredComment, parent: FbpStoredComment | null, how: Keeping): void {
  const answeredNow = one.privateReply === 'done' && commentRow(c.db, c.accountId, one.id)?.privateReply !== 'done';
  if (one.threadId) putMessage(c, one, parent, how);
  saveComment(c.db, c.accountId, one);
  c.changed.set(one.id, one);
  if (!one.threadId) return;
  if (answeredNow) settle(c, one);
  // The Page's answers that got here before the comment they belong to.
  for (const answer of homelessAnswers(c.db, c.accountId, one.id)) keep(c, { ...answer, threadId: one.threadId }, one, { news: false, housed: false });
}

// ─── Its message ────────────────────────────────────────────────────────────

const asAttachment = ({ type, url, previewUrl, id, width, height, name }: FbpCommentFile): FbpAttachment =>
  ({ type: type as FbpAttachment['type'], url, previewUrl, id, width, height, name, expiresAt: linkEnd(url) || undefined });

const typeOf = (one: FbpComment): string => {
  const [file] = commentFiles(one);
  return !file ? 'text' : file.type === 'gif' ? 'image' : file.type;
};

function messageOf(accountId: string, one: FbpStoredComment, parent: FbpStoredComment | null): FbpRow {
  const { parentId } = one;
  const row = mapFbpMessage({
    kind: 'message', threadId: one.threadId, messageId: one.id, senderId: one.author.id, fromPage: one.fromPage, at: one.at, fresh: false, text: commentWords(one),
    attachments: commentFiles(one).map(asAttachment),
  });
  row.attachments.push(commentEntry(one));
  if (!parentId) return row;
  const picture = parent && commentFiles(parent)[0];
  return {
    ...row, replyToId: parentId,
    quoteData: JSON.stringify({
      msgId: parentId, msg: parent?.text || '', msgType: parent ? typeOf(parent) : 'text',
      senderId: parent ? (parent.fromPage ? fbpPageId(accountId) : parent.author.id) : '',
      ...(parent && !parent.fromPage ? { senderName: parent.author.name } : {}), ...(picture ? { imageUrl: picture.previewUrl || picture.url } : {}),
    }),
  };
}

interface StoredRow { id: number; content: string; msg_type: string; attachments: string; reactions: string }

function putMessage(c: Ctx, one: FbpStoredComment, parent: FbpStoredComment | null, { news, housed }: Keeping): void {
  const { db, accountId } = c;
  const row = messageOf(accountId, one, parent);
  const attachments = JSON.stringify(row.attachments);
  const reactions = JSON.stringify(commentReactions(accountId, one));
  const old = db.queryOne<StoredRow>(
    `SELECT id, content, msg_type, attachments, reactions FROM messages WHERE owner_zalo_id = ? AND msg_id = ? AND channel = '${FBP_CHANNEL}'`, [accountId, one.id],
  );
  if (old) {
    if (old.content === row.content && old.msg_type === row.msgType && old.attachments === attachments && old.reactions === reactions) return;
    db.run(`UPDATE messages SET content = ?, msg_type = ?, attachments = ?, reactions = ?, media_expired = 0 WHERE id = ?`,
      [row.content, row.msgType, attachments, reactions, old.id]);
    if (old.content !== row.content) refreshPreview(c, one.threadId, old.id, row.preview);
    return;
  }
  if (housed) return;
  db.run(
    `INSERT INTO messages (msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp, is_sent, attachments, reactions, status,
       channel, reply_to_id, quote_data)
     VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, '${FBP_CHANNEL}', ?, ?)`,
    [one.id, accountId, one.threadId, one.fromPage ? fbpPageId(accountId) : one.author.id, row.content, row.msgType, one.at, one.fromPage ? 1 : 0, attachments,
      reactions, one.fromPage ? 'sent' : 'received', row.replyToId, row.quoteData],
  );
  c.inserted++;
  const post = postOf(c, one.postId);
  // Found by looking, and the post is read on Facebook: somebody saw it there.
  const unread = news && !one.fromPage && !(c.from === 'missed' && post?.isRead);
  const first = saveConversation(c, one, row.preview, unread ? 1 : 0);
  if (news && one.fromPage) answered(c, one);
  if (!news || c.now - one.at > DAY_MS) { c.silent = true; return; }
  c.after.push(() => {
    announce(c, one, row, post, { quiet: one.fromPage || c.now - one.at > LATE_MS, first });
    if (c.from !== 'own') queueFbpDownloads(accountId, one.threadId, one.id, row.attachments);
  });
}

/** Returns true when it begins with this comment. */
function saveConversation(c: Ctx, one: FbpStoredComment, preview: string, unread: number): boolean {
  const known = c.db.queryOne<{ avatar_url: string }>(`SELECT avatar_url FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [c.accountId, one.threadId]);
  // The Page's answer comes first only in a conversation the user deleted: its name is that of the customer all the same.
  const customer = !one.fromPage ? one.author : known ? null : newestBy(c.db, c.accountId, fbpCommentThread(one.threadId)?.customerId || '')?.author;
  c.db.run(
    `INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, is_friend, contact_type, unread_count, last_message, last_message_time, channel)
     VALUES (?, ?, ?, ?, 0, '${COMMENT_CHAT_TYPE}', ?, ?, ?, '${FBP_CHANNEL}')
     ON CONFLICT(owner_zalo_id, contact_id) DO UPDATE SET
       last_message = CASE WHEN excluded.last_message_time >= COALESCE(contacts.last_message_time, 0) THEN excluded.last_message ELSE contacts.last_message END,
       last_message_time = MAX(excluded.last_message_time, COALESCE(contacts.last_message_time, 0)),
       unread_count = COALESCE(contacts.unread_count, 0) + excluded.unread_count, contact_type = excluded.contact_type`,
    [c.accountId, one.threadId, customer?.name || one.threadId, customer?.picture || '', unread, preview, one.at],
  );
  if (!known) {
    c.silent = true;
    takePersonDetails(c.db, c.accountId, one.threadId);
    if (postOf(c, one.postId)?.kind === AD_POST) addFbpAds(c.db, c.accountId, one.threadId, []);
  }
  else if (customer?.picture && !lasts(c, known.avatar_url)) {
    c.db.run(`UPDATE contacts SET avatar_url = ? WHERE owner_zalo_id = ? AND contact_id = ?`, [customer.picture, c.accountId, one.threadId]);
  }
  return !known;
}

/** The Page answered, here or on Facebook: nothing in this conversation waits to be read. "Marked unread" stays (a trigger keeps it). */
function answered(c: Ctx, one: FbpStoredComment): void {
  clearUnread(c.db, c.accountId, `contact_id = ? AND last_message_time <= ?`, [one.threadId, one.at], c.after);
}

/** Its author was answered in Messenger, here or on Facebook: up to this comment nobody waits in this conversation. */
function settle(c: Ctx, one: FbpStoredComment): void {
  const here = `owner_zalo_id = ? AND contact_id = ?`;
  const moved = c.db.runChanges(`UPDATE contacts SET reply_marked_at = ? WHERE ${here} AND COALESCE(reply_marked_at, 0) < ?`, [one.at, c.accountId, one.threadId, one.at]);
  if (!moved) return;
  c.after.push(() => {
    const state = c.db.queryOne<{ contact_id: string; is_replied: number | null; reply_marked_at: number }>(
      `SELECT contact_id, ${contactReplyStateSql()} AS is_replied, reply_marked_at FROM contacts WHERE ${here}`, [c.accountId, one.threadId],
    );
    if (state) safeEmit('db:replyStateChanged', { zaloId: c.accountId, items: [state] });
  });
}

/** Sets conversations to read and tells the screens. */
export function clearUnread(db: FbpDb, accountId: string, where: string, params: any[], after: Array<() => void>): void {
  const rows = db.query<{ contact_id: string }>(`SELECT contact_id FROM contacts WHERE owner_zalo_id = ? AND unread_count > 0 AND ${where}`, [accountId, ...params]);
  for (const { contact_id: contactId } of rows) {
    db.run(`UPDATE contacts SET unread_count = 0 WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, contactId]);
    const unread = Number(db.queryOne<{ n: number }>(`SELECT unread_count AS n FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, contactId])?.n) || 0;
    after.push(() => safeEmit('db:unreadChanged', { zaloId: accountId, contactId, unread, source: 'read_progress' }));
  }
}

/** `first`: the customer had written nothing under this post before. */
function announce(c: Ctx, one: FbpStoredComment, row: FbpRow, post: PostRow | null, { quiet, first }: { quiet: boolean; first: boolean }): void {
  safeEmit('event:comment', {
    zaloId: c.accountId, channel: FBP_CHANNEL,
    message: {
      channel: FBP_CHANNEL, type: 0, threadId: one.threadId, isSelf: one.fromPage, _silentNotification: quiet,
      data: {
        uidFrom: one.fromPage ? fbpPageId(c.accountId) : one.author.id, idTo: one.threadId, msgId: one.id, content: row.content, preview: row.preview,
        msgType: row.msgType, channel: FBP_CHANNEL, ts: String(one.at), dName: one.fromPage ? '' : one.author.name, attachments: row.attachments, first,
        ...(row.replyToId ? { replyToId: row.replyToId, quoteData: row.quoteData } : {}),
      },
    },
    post: { id: one.postId, text: post?.text || '', picture: post?.picture || '', link: post?.link || '' },
  });
}

/** The newest message of a conversation reads differently now. */
function refreshPreview(c: Ctx, threadId: string, rowId: number, lastMessage: string): void {
  const newest = c.db.queryOne<{ id: number }>(
    `SELECT id FROM messages WHERE owner_zalo_id = ? AND thread_id = ? ORDER BY timestamp DESC, id DESC LIMIT 1`, [c.accountId, threadId],
  );
  if (newest?.id !== rowId) return;
  c.db.run(`UPDATE contacts SET last_message = ? WHERE owner_zalo_id = ? AND contact_id = ?`, [lastMessage, c.accountId, threadId]);
  c.after.push(() => safeEmit('event:contactPreview', { zaloId: c.accountId, contactId: threadId, lastMessage }));
}

// ─── Changes ────────────────────────────────────────────────────────────────

/** Facebook does not have these comments any more. The text stays readable here, marked as deleted. */
export function dropComments(accountId: string, ids: string[], from: CommentSource = 'live'): void {
  store(accountId, { from }, (c) => {
    for (const id of ids) {
      const one = commentRow(c.db, accountId, id);
      if (!one || one.deleted) continue;
      // The answers go with a comment under the post. Those under an answer stay and move one level up.
      const gone = [one, ...(one.depth ? [] : answersUnder(c.db, accountId, [id]).filter((answer) => !answer.deleted))];
      gone.forEach((comment) => drop(c, comment));
      const post = postOf(c, one.postId);
      if (post) savePost(c.db, accountId, post.id, { comments: (post.comments = Math.max(0, post.comments - gone.length)) });
    }
  });
}

function drop(c: Ctx, one: FbpStoredComment): void {
  const next = { ...one, deleted: true };
  saveComment(c.db, c.accountId, next);
  c.changed.set(one.id, next);
  const row = c.db.queryOne<StoredRow>(`SELECT id, content, msg_type FROM messages WHERE owner_zalo_id = ? AND msg_id = ? AND channel = '${FBP_CHANNEL}'`, [c.accountId, one.id]);
  if (!row) return;
  c.db.run(`UPDATE messages SET msg_type = 'recalled', status = 'recalled', is_recalled = 1, recalled_content = ?, recalled_msg_type = ? WHERE id = ?`,
    [row.content || null, row.msg_type, row.id]);
  c.after.push(() => safeEmit('event:messagesDeleted', { zaloId: c.accountId, messageIds: [one.id], threadId: one.threadId }));
  refreshPreview(c, one.threadId, row.id, tr('Bình luận đã bị xoá'));
}

/** A change Deplao made itself, or one it was told about beside the comment. */
export function patchComment(accountId: string, commentId: string, patch: Partial<FbpStoredComment>, from: CommentSource = 'own'): FbpStoredComment | null {
  let next: FbpStoredComment | null = null;
  store(accountId, { from }, (c) => {
    const old = commentRow(c.db, accountId, commentId);
    if (!old || old.deleted) return;
    next = { ...old, ...patch };
    if (plain(old) !== plain(next)) keep(c, next, next.parentId ? commentRow(c.db, accountId, next.parentId) : null, { news: false, housed: !!old.threadId });
  });
  return next;
}

/** Likes of a comment, or of the post itself, changed. */
export function storeReactions(accountId: string, post: PostRow, feedbackId: string, reactions: Record<string, number>): void {
  if (feedbackId === post.feedbackId) {
    storePost(accountId, post.id, { reactions: Object.values(reactions).reduce((sum, n) => sum + n, 0) });
    return;
  }
  const one = commentByPlace(requireDb(), accountId, post.id, feedbackId);
  if (one) patchComment(accountId, one.id, { reactions }, 'live');
}

/** What is known of a post now; the screens that show it follow. */
export function storePost(accountId: string, postId: string, patch: Partial<Omit<PostRow, 'id'>>): void {
  const db = requireDb();
  const before = postRow(db, accountId, postId);
  savePost(db, accountId, postId, patch);
  const post = postRow(db, accountId, postId);
  if (!post || (before && JSON.stringify(publicPost(before)) === JSON.stringify(publicPost(post)))) return;
  tellPost(accountId, publicPost(post));
}

/** `was`: what it was called until now (see FbpCommentsChanged). */
export const tellPost = (accountId: string, post: FbpPost, was = ''): void =>
  safeEmitFbp('comments', accountId, { postId: post.id, comments: [], post, ...(was ? { was } : {}) } satisfies FbpCommentsChanged);

/** The local copy of a photo that was sent with a comment. */
export function keepSentPhoto(accountId: string, commentId: string, file: string): void {
  const db = requireDb();
  const localPaths = { att_0: file, main: file };
  const threadId = commentRow(db, accountId, commentId)?.threadId;
  if (!threadId) return;
  db.run(`UPDATE messages SET local_paths = ? WHERE owner_zalo_id = ? AND msg_id = ? AND channel = '${FBP_CHANNEL}'`, [JSON.stringify(localPaths), accountId, commentId]);
  safeEmit('event:localPath', { zaloId: accountId, msgId: commentId, threadId, localPaths });
}
