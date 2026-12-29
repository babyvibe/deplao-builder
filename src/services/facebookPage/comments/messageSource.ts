/**
 * Finds what a line of Facebook is about: the ad or the post a customer answered ("… đã trả lời một quảng cáo."), the comment the Page answered in
 * private. The line carries a link only, and the code it has for the post appears nowhere else. So the post is looked for once, when somebody sees the
 * line, and kept with it (FBP_ENTRY.source). Ways to it, the light ones first:
 *  1. the comment the link names is here already;
 *  2. the comments of the post: Facebook gives them for that code, and their names hold the number of the post;
 *  3. the page behind the link, which names its post (about 1 MB);
 *  4. for an ad, what the inbox itself asks about the chat: the words and the picture of the ad, and where it leads.
 */
import type { FbpPost, FbpSource } from '../../../models/facebookPage/comments';
import { commentWords } from '../../../shared/facebookPage/commentMessage';
import { FBP_CHANNEL, FBP_ENTRY } from '../../../shared/facebookPage/ids';
import { commentOfLink, facebookAddress, missedLately, postOfLink, sourceEntryOf, sourceKindOf, type FbpSourceEntry } from '../../../shared/facebookPage/messageSource';
import { tr } from '../../../shared/i18n';
import { BridgeError, isBridgeError } from '../../bridges/BridgeError';
import { fbpDeps, fbpWarn, reasonOf, requireDb } from '../fbpDeps';
import { noteAdNumber } from '../ingest/fbpAds';
import { LineError } from '../line/PageLine';
import { askAdLinkOfChat, askAdOfChat, askComments, feedbackIdOf, storyIdOf } from './commentDocs';
import { readFacebook } from './commentGraph';
import { readAdLink, readAdNumberOfChat, readAdOfChat, readComments, readStoryOfPage } from './commentParse';
import { accountOf, type AccountPayload } from './commentPosts';
import { pageIdsOf, readAround, readPostOfStory, renewDetails, rest, within } from './commentRead';
import { storeComments } from './commentStore';
import { commentRow, postRow, publicPost, savePost, type PostRow } from './commentTables';

/** `again`: ask Facebook, even if it did not show the post a moment ago. */
export interface SourcePayload extends AccountPayload { threadId: string; msgId: string; again?: boolean }

export interface ChatSourcePayload extends AccountPayload { threadId: string }

export async function messageSource(p: SourcePayload): Promise<{ source: FbpSource | null }> {
  const accountId = accountOf(p);
  const settled = (): FbpSource | null | undefined => {
    const entry = entryOf(lineOf(accountId, p));
    return isSettled(accountId, entry, !!p.again) ? sourceHere(accountId, entry) : undefined;
  };
  const here = settled();
  if (here !== undefined) return { source: here };
  return inTurn(accountId, async () => {
    // Another screen may have asked for the same line meanwhile
    const found = settled();
    if (found !== undefined) return { source: found };
    const entry = await find(accountId, lineOf(accountId, p)).catch((err) => {
      throw err instanceof LineError ? new BridgeError('NETWORK', tr('Không kết nối được Facebook, bạn thử lại nhé')) : err;
    });
    keep(lineOf(accountId, p), entry);
    return { source: sourceHere(accountId, entry) };
  });
}

/**
 * Which ad, post or comment a Messenger chat came from: its newest line of Facebook that is about one (`at`: the time of that line). Reads the database
 * only, for the AI, the API and MCP: Facebook is asked when somebody looks at the line, one line at a time (messageSource).
 */
export function chatSource(p: ChatSourcePayload): { source: FbpSource | null; at: number } {
  const accountId = accountOf(p);
  const lines = requireDb().query<any>(`${LINE} ORDER BY timestamp DESC LIMIT 200`, [accountId, String(p.threadId ?? '')]);
  for (const row of lines) {
    const line = toLine(row);
    const source = sourceHere(accountId, entryOf(line));
    if (source) return { source, at: line.at };
  }
  return { source: null, at: 0 };
}

// ─── The line ───────────────────────────────────────────────────────────────

interface Line { id: number; threadId: string; at: number; words: string; attachments: string }

const toLine = (r: any): Line =>
  ({ id: Number(r.id), threadId: String(r.thread_id), at: Number(r.timestamp), words: String(r.content || ''), attachments: String(r.attachments || '[]') });
const LINE = `SELECT id, thread_id, timestamp, content, attachments FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND channel = '${FBP_CHANNEL}' AND msg_type = 'system'`;

function lineOf(accountId: string, { threadId, msgId }: SourcePayload): Line {
  const row = requireDb().queryOne<any>(`${LINE} AND msg_id = ?`, [accountId, String(threadId ?? ''), String(msgId ?? '')]);
  if (!row) throw new BridgeError('NOT_FOUND', tr('Không tìm thấy tin nhắn'));
  return toLine(row);
}

/** Lines stored before Deplao read links have their words only. */
const entryOf = (line: Line): FbpSourceEntry =>
  sourceEntryOf(line.attachments) ?? { type: FBP_ENTRY.source, kind: sourceKindOf(line.words), url: '' };

function keep(line: Line, entry: FbpSourceEntry): void {
  const others = (JSON.parse(line.attachments) as any[]).filter((a) => a?.type !== FBP_ENTRY.source);
  requireDb().run(`UPDATE messages SET attachments = ? WHERE id = ?`, [JSON.stringify([entry, ...others]), line.id]);
}

/** Enough of a post to recognise it. */
const shows = (post: PostRow | null): boolean => !!post && !!(post.text || post.picture);

/** There is nothing to ask Facebook about it for now. */
function isSettled(accountId: string, entry: FbpSourceEntry, again: boolean): boolean {
  if (!entry.kind) return true;
  if (entry.missedAt) return !again && missedLately(entry, fbpDeps().now());
  return !!entry.postId && !!postRow(requireDb(), accountId, entry.postId);
}

/** What is known of it here. null: it is about no post. */
function sourceHere(accountId: string, { kind, url, postId = '', ad }: FbpSourceEntry): FbpSource | null {
  if (!kind) return null;
  const db = requireDb();
  const comment = kind === 'comment' ? commentRow(db, accountId, commentOfLink(url)) : null;
  const row = postRow(db, accountId, postId);
  const post: FbpPost | null = shows(row) ? publicPost(row) : null;
  return {
    kind, link: facebookAddress(url) || url || post?.link || '', ...(post ? { post } : {}), ...(ad ? { ad } : {}),
    ...(comment ? { comment: { id: comment.id, text: commentWords(comment), threadId: comment.threadId } } : {}),
  };
}

// ─── Looking for it ─────────────────────────────────────────────────────────

const turns = new Map<string, Promise<unknown>>();

/** A chat may show several of these lines at once: Facebook gets one question after the other. */
function inTurn<T>(accountId: string, work: () => Promise<T>): Promise<T> {
  const mine = (turns.get(accountId) ?? Promise.resolve()).then(work);
  turns.set(accountId, mine.then(() => rest(500, 1500), () => rest(500, 1500)));
  return mine;
}

/** That one way leads nowhere is no failure: the next one is tried. Only when Facebook cannot be asked at all the user hears of it. */
async function attempt<T>(what: string, way: () => Promise<T | null>): Promise<T | null> {
  try {
    return await way();
  } catch (err) {
    if (!isBridgeError(err) || !['NOT_FOUND', 'BAD_REQUEST', 'UNKNOWN_METHOD'].includes(err.code)) throw err;
    fbpWarn(`${what}: ${reasonOf(err)}`);
    return null;
  }
}

async function find(accountId: string, line: Line): Promise<FbpSourceEntry> {
  const { missedAt: _missed, ...entry } = await withLink(accountId, line);
  let post = await postBehind(accountId, entry.url, entry.kind !== 'comment');
  if (!shows(post) && entry.kind === 'ad' && isNewestAd(accountId, line)) {
    const about = await attempt('the ad of a chat', () => readFacebook(accountId, askAdOfChat(line.threadId))) ?? [];
    entry.ad = readAdOfChat(about) ?? entry.ad;
    noteAdNumber(accountId, line.threadId, readAdNumberOfChat(about));
    const link = await attempt('the link of an ad', async () => readAdLink(await readFacebook(accountId, askAdLinkOfChat(line.threadId))));
    if (link && link !== entry.url) post = await postBehind(accountId, link, true) ?? post;
    entry.url ||= link || '';
  }
  return { ...entry, ...(post ? { postId: post.id } : {}), ...(shows(post) ? {} : { missedAt: fbpDeps().now() }) };
}

/** A line that was stored without its link: the page of the chat that holds it brings the link along (ingest/fbpStore). */
async function withLink(accountId: string, line: Line): Promise<FbpSourceEntry> {
  const entry = entryOf(line);
  if (entry.url) return entry;
  await fbpDeps().line(accountId).loadMessages(line.threadId, { at: line.at + 1 });
  const row = requireDb().queryOne<any>(`SELECT id, thread_id, timestamp, content, attachments FROM messages WHERE id = ?`, [line.id]);
  return row ? entryOf(toLine(row)) : entry;
}

/** What the inbox says about the ad of a chat is about the last one. */
const isNewestAd = (accountId: string, { threadId, at }: Line): boolean =>
  !requireDb().query<any>(`${LINE} AND timestamp > ? LIMIT 200`, [accountId, threadId, at]).some((row) => entryOf(toLine(row)).kind === 'ad');

/** Where a link led since the app started: the next customer of the same ad needs no question. */
const led = new Map<string, string>();

/** The post a link leads to; `whole`: with all of its text and its large picture, as Facebook has them now. null = nothing is known of it. */
async function postBehind(accountId: string, link: string, whole: boolean): Promise<PostRow | null> {
  if (!link) return null;
  const db = requireDb();
  const code = postOfLink(link);
  const commentId = commentOfLink(link);
  const key = `${accountId}|${code || link}`;
  const postId = commentRow(db, accountId, commentId)?.postId || led.get(key)
    || (/\D/.test(code) && await attempt('comments behind a link', () => postOfComments(accountId, code, commentId))) || '';
  let post = postRow(db, accountId, postId);
  if (!shows(post) || (whole && led.get(key) !== postId)) {
    const known = post;
    const story = postId || code;
    post = (known || /^\d+$/.test(story)
      ? await attempt('a post behind a link', () => (known ? renewDetails(accountId, known) : readPostOfStory(accountId, storyIdOf(pageIdsOf(accountId).profileId, story))))
      : null) ?? known;
  }
  if (!shows(post) && facebookAddress(link)) {
    post = await attempt('a page behind a link', async () => {
      const story = readStoryOfPage(await fbpDeps().openLink(accountId, facebookAddress(link)), pageIdsOf(accountId));
      return story ? readPostOfStory(accountId, story) : null;
    }) ?? post;
  }
  if (!shows(post)) return post;
  led.set(key, post.id);
  const { id, feedbackId } = post;
  if (commentId && feedbackId && !commentRow(db, accountId, commentId)) {
    await attempt('a comment behind a link', async () => { await readAround(accountId, postRow(db, accountId, id)!, commentId, { from: 'old' }); return null; });
  }
  return post;
}

/** The number of the post a code stands for, from the names of its comments; '' = it has none. The comment a link is about is stored with those around it. */
async function postOfComments(accountId: string, code: string, commentId: string): Promise<string> {
  const page = readComments(await readFacebook(accountId, askComments(feedbackIdOf(code), null, commentId || null)), pageIdsOf(accountId));
  const postId = page?.comments[0]?.postId;
  if (!page || !postId) return '';
  const db = requireDb();
  savePost(db, accountId, postId, { comments: page.total, feedbackId: postRow(db, accountId, postId)?.feedbackId || feedbackIdOf(code) });
  if (commentId) storeComments(accountId, within(postId, page.comments), { from: 'old' });
  return postId;
}

export function resetMessageSourceForTests(): void {
  turns.clear();
  led.clear();
}
