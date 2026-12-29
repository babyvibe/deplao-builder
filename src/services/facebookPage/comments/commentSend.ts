/**
 * What a Page writes under its posts: answers, comments of its own, edits, likes, hiding, deleting, and the one private
 * message a comment allows. Same shape as send/fbpSend.ts: one payload object in, a plain object out, a BridgeError with a
 * text for the screen on failure.
 *
 *  - Everything here is public, except the private message. send/index.ts leads what is written in a comment conversation
 *    here, so workflows, campaigns and the composer need no second way to send.
 *  - An answer goes to the quoted comment, else to the newest one of the customer. Under a comment all answers stand in one
 *    row: one to an answer starts with the name of its author, as on Facebook, and the named person hears of it.
 *  - Facebook takes up to eleven seconds for a comment. When its answer stays out, the post is read again before anybody is
 *    told anything: nothing is written a second time by itself, the whole world would see it twice.
 */
import { randomUUID } from 'crypto';
import type { FbpStoredComment } from '../../../models/facebookPage/comments';
import { FBP_MAX_COMMENT_BYTES, commentBytes, fbpCommentThread, fbpPageId } from '../../../shared/facebookPage/ids';
import { fbpReactionEmoji, fbpReactionId } from '../../../shared/facebookPage/reactions';
import { tr } from '../../../shared/i18n';
import { BridgeError, isBridgeError } from '../../bridges/BridgeError';
import { resolveOriginalLibraryPath } from '../../library/libraryCopy';
import { fbpDeps, fbpWarn, reasonOf, requireDb } from '../fbpDeps';
import { newClientId } from '../line/PageLine';
import { checkText, fileOf, type FbpChatPayload, type FbpMediaOutcome, type FbpReplyInput, type FbpSendOutcome } from '../send/fbpSend';
import {
  deleteComment as askDelete, editComment as askEdit, hideComment as askHide, reactTo, writeComment, writePrivately, type CommentText, type GraphQuestion,
} from './commentDocs';
import { readFacebook, sendPhotoUp, writeFacebook } from './commentGraph';
import { dig, readReactionCounts, readWritten } from './commentParse';
import { accountOf, commentOf, postOf, type AccountPayload, type PostPayload } from './commentPosts';
import { namedPost, nodeIdOf, pageIdsOf, placedPost, readAround, readPostPage, rereadComment, within } from './commentRead';
import { dropComments, keepSentPhoto, patchComment, storeComments } from './commentStore';
import { whileWriting } from './commentSync';
import { commentRow, newestBy, pageCommentsSince, postRow, publicComment, type PostRow } from './commentTables';

export interface CommentPayload extends AccountPayload { commentId: string }

/** The clock of Facebook and ours may disagree a little. */
const CLOCK_MS = 2 * 60_000;

const refused = (message: string): BridgeError => new BridgeError('BAD_REQUEST', message);
const goneError = (): BridgeError => new BridgeError('NOT_FOUND', tr('Bình luận này đã bị xoá trên Facebook'));

// ─── Writing a comment ──────────────────────────────────────────────────────

interface Draft {
  text: string;
  /** Path of a photo that goes with it. */
  photo?: string;
}

/** The photo of a comment: Facebook takes one, and no other kind of file is offered. */
function photoOf(raw: unknown): string {
  const file = fileOf(raw);
  if (file.kind !== 'image') throw new BridgeError('UNSUPPORTED', tr('Bình luận chỉ gửi kèm được ảnh'));
  return file.path;
}

/** The text of an answer. One to an answer names its author. */
function addressed(target: FbpStoredComment | null, text: string): CommentText {
  const name = target?.depth && !target.fromPage ? target.author.name : '';
  if (!name) return { text };
  return { text: text.startsWith(name) ? text : `${name} ${text}`.trim(), mention: { id: target!.author.id, length: name.length } };
}

function checkSize({ text }: CommentText): void {
  if (commentBytes(text) > FBP_MAX_COMMENT_BYTES) throw refused(tr('Bình luận dài quá, bạn viết ngắn lại giúp nhé'));
}

/** The comment under the post that an answer belongs to: all answers go to its place. */
async function rootOf(accountId: string, post: PostRow, target: FbpStoredComment): Promise<FbpStoredComment> {
  const here = () => commentRow(requireDb(), accountId, target.rootId);
  if (!here()?.feedbackId) await readAround(accountId, post, target.id, { from: 'old' });
  const root = here();
  if (!root?.feedbackId || root.deleted) throw goneError();
  return root;
}

interface Written { id: string; at: number }

/** Writes under a post (`target` null) or answers one of its comments. */
async function write(accountId: string, asked: PostRow, target: FbpStoredComment | null, draft: Draft): Promise<Written> {
  const post = await placedPost(accountId, await namedPost(accountId, asked));
  const words = addressed(target, draft.text);
  checkSize(words);
  const root = target && await rootOf(accountId, post, target);
  const placeId = root?.feedbackId || post.feedbackId;
  const photoId = draft.photo ? await sendPhotoUp(accountId, pageIdsOf(accountId).profileId, placeId, draft.photo) : undefined;
  const question = writeComment(fbpPageId(accountId), {
    ...words, feedbackId: placeId, ...(target ? { answerTo: nodeIdOf(target) } : {}), photoId, onceId: randomUUID(), sessionId: randomUUID(),
  });
  const written = await whileWriting(accountId, put(accountId, post, root, target, words.text, question));
  if (draft.photo) {
    keepSentPhoto(accountId, written.id, fbpDeps().toRelativePath(resolveOriginalLibraryPath(draft.photo)));
  }
  return written;
}

/** The writing itself, up to the comment being stored here. */
async function put(accountId: string, post: PostRow, root: FbpStoredComment | null, target: FbpStoredComment | null, text: string, question: GraphQuestion): Promise<Written> {
  const since = fbpDeps().serverNow(accountId) - CLOCK_MS;
  const before = new Set(pageCommentsSince(requireDb(), accountId, post.id, since).map((c) => c.id));
  let lines: any[] = [];
  try {
    lines = await writeFacebook(accountId, question);
  } catch (err) {
    if (!isBridgeError(err, 'TIMEOUT')) throw err;
  }
  const told = readWritten(lines, pageIdsOf(accountId));
  if (!told) return findWritten(accountId, post, root, text, since, before);
  const [comment] = within(post.id, [told]);
  try {
    storeComments(accountId, [target ? { ...comment, parentId: comment.parentId || target.id, rootId: root!.id } : comment], { from: 'own' });
  } catch (err) {
    // It is on Facebook: a problem of the database here must not look like a failed answer.
    fbpWarn(`a written comment could not be stored: ${reasonOf(err)}`);
  }
  return { id: comment.id, at: comment.at };
}

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** No answer that can be read: the post itself tells whether the comment is there. */
async function findWritten(accountId: string, post: PostRow, root: FbpStoredComment | null, text: string, since: number, before: Set<string>): Promise<Written> {
  try {
    if (root) await readAround(accountId, post, root.id, { from: 'missed', since });
    else await readPostPage(accountId, post, null, Infinity, { from: 'missed', since });
  } catch (err) {
    fbpWarn(`cannot tell whether a comment was written: ${reasonOf(err)}`);
    throw new BridgeError('TIMEOUT', tr('Facebook chưa xác nhận bình luận này. Xem lại bài viết trước khi gửi lại.'));
  }
  const found = pageCommentsSince(requireDb(), accountId, post.id, since)
    .find((c) => !before.has(c.id) && plain(c.text) === plain(text) && (root ? c.rootId === root.id && c.id !== root.id : !c.depth));
  if (found) return { id: found.id, at: found.at };
  throw new BridgeError('NETWORK', tr('Bình luận chưa đăng được, bạn gửi lại nhé'));
}

// ─── In a comment conversation ──────────────────────────────────────────────

interface AnswerBase extends FbpChatPayload { replyTo?: FbpReplyInput | null }

/** The comment an answer in this conversation goes to. */
function targetOf(p: AnswerBase): { accountId: string; post: PostRow; target: FbpStoredComment } {
  const accountId = accountOf(p);
  const db = requireDb();
  const thread = fbpCommentThread(p.threadId);
  if (!thread) throw refused(tr('Thiếu cuộc trò chuyện'));
  const { post } = postOf({ accountId, postId: thread.postId });
  const quoted = String((typeof p.replyTo === 'string' ? p.replyTo : p.replyTo?.msgId) ?? '').trim();
  const target = quoted ? commentRow(db, accountId, quoted) : newestBy(db, accountId, thread.customerId, post.id);
  if (!target || target.deleted || target.postId !== post.id) {
    throw quoted ? goneError() : new BridgeError('NOT_FOUND', tr('Khách không còn bình luận nào dưới bài này để trả lời'));
  }
  return { accountId, post, target };
}

const outcome = ({ id, at }: Written): FbpSendOutcome => ({ messageId: id, msgId: id, otid: '', timestamp: at });

export async function answerText(p: AnswerBase & { text: string }): Promise<FbpSendOutcome> {
  const { accountId, post, target } = targetOf(p);
  return outcome(await write(accountId, post, target, { text: textOf(p.text) }));
}

function textOf(text: unknown): string {
  const value = String(text ?? '');
  if (!value.trim()) throw refused(tr('Bình luận trống'));
  return value;
}

export const answerMedia = (p: AnswerBase & { filePath: string; caption?: string }): Promise<FbpMediaOutcome> =>
  answerPhotos({ ...p, filePaths: [p.filePath] });

/** A comment holds one photo: the text goes with the first, the others follow as comments of their own. */
export async function answerPhotos(p: AnswerBase & { filePaths: string[]; caption?: string }): Promise<FbpMediaOutcome> {
  const { accountId, post, target } = targetOf(p);
  const photos = (p.filePaths || []).filter(Boolean).map(photoOf);
  if (!photos.length) throw refused(tr('Không có ảnh để gửi'));
  const written: Written[] = [];
  for (const photo of photos) {
    try {
      written.push(await write(accountId, post, target, { text: written.length ? '' : String(p.caption ?? '').trim(), photo }));
    } catch (err: any) {
      if (!written.length) throw err;
      // Sending all of them again would show the first ones twice.
      throw new BridgeError(err?.code || 'INTERNAL', tr('Đã đăng {{done}} trên {{total}} ảnh, ảnh tiếp theo chưa đăng được: {{reason}}', { done: written.length, total: photos.length, reason: reasonText(err) }));
    }
  }
  return { ...outcome(written[0]), messageIds: written.map((w) => w.id) };
}

const reasonText = (err: any): string => String(err?.message || err);

export async function noVoice(): Promise<never> {
  throw new BridgeError('UNSUPPORTED', tr('Bình luận không gửi được tin thoại'));
}

// ─── Comment by comment (the view of a post, workflows, the API) ────────────

export interface CommentOutcome {
  /** Both are the number of the comment. */
  commentId: string;
  messageId: string;
  /** The conversation it is shown in; '' = only under the post. */
  threadId: string;
  comment: FbpStoredComment | null;
}

const shown = (accountId: string, id: string): CommentOutcome => {
  const one = commentRow(requireDb(), accountId, id);
  return { commentId: id, messageId: id, threadId: one?.threadId || '', comment: one && publicComment(one) };
};

export interface WritePayload { text?: string; filePath?: string }

const draftOf = (p: WritePayload): Draft => (p.filePath ? { text: String(p.text ?? '').trim(), photo: photoOf(p.filePath) } : { text: textOf(p.text) });

/** A new comment of the Page directly under a post. */
export async function commentOnPost(p: PostPayload & WritePayload): Promise<CommentOutcome> {
  const { accountId, post } = postOf(p);
  return shown(accountId, (await write(accountId, post, null, draftOf(p))).id);
}

/** An answer to one comment. */
export async function answerComment(p: CommentPayload & WritePayload): Promise<CommentOutcome> {
  const { accountId, one } = commentOf(p);
  return shown(accountId, (await write(accountId, postRow(requireDb(), accountId, one.postId)!, one, draftOf(p))).id);
}

/** Does something with a comment. A refusal is often the first sign that the comment is gone. */
async function act(accountId: string, one: FbpStoredComment, question: GraphQuestion): Promise<any[]> {
  try {
    return await writeFacebook(accountId, question);
  } catch (err) {
    if (!isBridgeError(err, 'BAD_REQUEST')) throw err;
    const now = await rereadComment(accountId, one.id).catch(() => one);
    throw now ? err : goneError();
  }
}

/** Where its likes and answers go. */
async function placeOf(accountId: string, one: FbpStoredComment): Promise<string> {
  const place = one.feedbackId || (await rereadComment(accountId, one.id))?.feedbackId;
  if (!place) throw goneError();
  return place;
}

export async function editComment(p: CommentPayload & { text: string }): Promise<CommentOutcome> {
  const { accountId, one } = commentOf(p);
  if (!one.fromPage) throw refused(tr('Chỉ sửa được bình luận của Page'));
  const file = one.files.find((f) => f.type !== 'link');
  if (file && (file.type !== 'image' || !file.id)) throw new BridgeError('UNSUPPORTED', tr('Bình luận có nhãn dán, GIF hay video thì sửa trên Facebook'));
  const text = file ? String(p.text ?? '').trim() : textOf(p.text);
  // The person named at its start stays named.
  const named = one.mentions.find((m) => !m.at && text.startsWith(one.text.slice(0, m.length)));
  const words: CommentText = { text, ...(named ? { mention: { id: named.id, length: named.length } } : {}) };
  checkSize(words);
  await act(accountId, one, askEdit(fbpPageId(accountId), nodeIdOf(one), words, file?.id));
  patchComment(accountId, one.id, { text, edited: true, mentions: named ? [named] : [] });
  return shown(accountId, one.id);
}

export async function deleteComment(p: CommentPayload): Promise<Record<string, never>> {
  const { accountId, one } = commentOf(p);
  try {
    await act(accountId, one, askDelete(fbpPageId(accountId), nodeIdOf(one)));
  } catch (err) {
    if (isBridgeError(err, 'NOT_FOUND')) return {}; // gone is gone
    if (!isBridgeError(err, 'TIMEOUT') || await rereadComment(accountId, one.id).catch(() => one)) throw err;
    return {};
  }
  dropComments(accountId, [one.id], 'own');
  return {};
}

/** Hidden: its author and their friends still see it, nobody else does. */
export async function hideComment(p: CommentPayload & { hidden?: boolean }): Promise<CommentOutcome> {
  const { accountId, one } = commentOf(p);
  if (one.fromPage) throw refused(tr('Không ẩn được bình luận của chính Page'));
  const hidden = p.hidden !== false;
  await act(accountId, one, askHide(fbpPageId(accountId), nodeIdOf(one), hidden));
  patchComment(accountId, one.id, { hidden });
  return shown(accountId, one.id);
}

/** The Page's reaction; without an emoji it is taken back. */
export async function reactToComment(p: CommentPayload & { emoji?: string }): Promise<Record<string, never>> {
  const { accountId, one } = commentOf(p);
  const reactionId = p.emoji ? fbpReactionId(p.emoji) : '0';
  if (!reactionId) throw refused(tr('Page không thả được cảm xúc này vào bình luận'));
  const lines = await act(accountId, one, reactTo(fbpPageId(accountId), await placeOf(accountId, one), reactionId, randomUUID()));
  const reactions = readReactionCounts(dig(lines[0], 'feedback', (f) => !!f.top_reactions));
  patchComment(accountId, one.id, { own: p.emoji ? fbpReactionEmoji(reactionId) : '', ...(reactions ? { reactions } : {}) });
  return {};
}

/** A message to the author of a comment, in their Messenger chat with the Page (`threadId`). Facebook takes one per comment. */
export async function replyPrivately(p: CommentPayload & { text: string }): Promise<{ threadId: string }> {
  const { accountId, one } = commentOf(p);
  const text = checkText(p.text);
  if (one.fromPage) throw refused(tr('Chỉ nhắn riêng được cho bình luận của khách'));
  if (one.privateReply === 'done') throw refused(tr('Bình luận này đã được nhắn riêng. Facebook chỉ cho nhắn một lần, hãy nhắn tiếp trong Messenger.'));
  const question = writePrivately(fbpPageId(accountId), await placeOf(accountId, one), text, newClientId(fbpDeps().now()));
  let lines: any[] = [];
  try {
    lines = await act(accountId, one, question);
  } catch (err) {
    if (!isBridgeError(err, 'TIMEOUT')) throw err;
    if ((await rereadComment(accountId, one.id).catch(() => null))?.privateReply !== 'done') {
      throw new BridgeError('TIMEOUT', tr('Facebook chưa xác nhận tin này. Xem lại cuộc trò chuyện trước khi gửi lại.'));
    }
  }
  if (dig(lines[0], 'status') === 'REPLYABLE') throw refused(tr('Facebook không cho nhắn riêng bình luận này'));
  patchComment(accountId, one.id, { privateReply: 'done' });
  return { threadId: one.author.id };
}
