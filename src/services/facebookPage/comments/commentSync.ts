/**
 * Keeps the comments of a Page current while its line is open.
 *
 *  - New and deleted comments under the posts with the latest changes come over the line within a second (LiveStreams).
 *  - Everything else is found by looking: Facebook's list of posts with comments, the newest change first, is asked for
 *    after connecting, then about every 75 seconds while somebody uses this computer and every 4 minutes otherwise. It is
 *    small (2 KB) and tells when each post changed: only a post with news is read.
 *  - After a time offline the same look finds what changed meanwhile, and only that is loaded.
 *  - The first time only that list is loaded. The newest comments follow slowly in the background, whichever post they
 *    stand under, until the list of conversations has a few hundred of them; older ones come when somebody opens their
 *    post (commentPosts). Comments found that way are stored in silence.
 */
import { fbpPageId } from '../../../shared/facebookPage/ids';
import { BridgeError, isBridgeError } from '../../bridges/BridgeError';
import { ensureFbpTables } from '../accounts/fbpTables';
import { fbpDeps, fbpLog, fbpWarn, reasonOf, requireDb } from '../fbpDeps';
import { LiveStreams, type StreamQuestion } from '../line/liveStreams';
import { FbpTurn } from '../history/fbpTurn';
import { listFurther, listReadTo, resetCommentListForTests, takeList } from './commentList';
import { askChangedPosts, followCommentReactions, followDeletedComments, followNewComments, followNotifications, followPostReactions } from './commentDocs';
import { isPaused, outdatedError, readFacebook } from './commentGraph';
import { readChangedPosts, readLive, type LiveCommentNews } from './commentParse';
import { namedPost, pageIdsOf, placedPost, readAnswersUnder, readAround, readPostPage, rest, within } from './commentRead';
import { dropComments, storeComments, storeReactions, tellPost } from './commentStore';
import {
  changedPosts, commentRow, commentsSince, commentState, listedDownTo, newestUnread, postOfItem, postRow, postsToRead, publicPost, saveCommentsAt, savePost,
  type PostRow,
} from './commentTables';

/** Time between two looks. */
const IN_USE_MS = 75_000;
const IDLE_MS = 4 * 60_000;
const LONGEST_MS = 15 * 60_000;
/** A hint of the line is followed at most this often. */
const HINT_GAP_MS = 15_000;
/** Pages of the list (20 posts each): the first time, and after a time offline. */
const FIRST_PAGES = 3;
const LIST_PAGES = 10;
/** Pages of comments (10 each) read down to the time known before. */
const POST_PAGES = 20;
/** Posts followed live. */
const FOLLOWED = 12;
/** Comment conversations that come by themselves, the newest ones (as many as chats: history/fbpHistory). */
const FILL_CHATS = 300;
/** The clocks may disagree a little, and the list a moment behind: what came just before a look is looked at again. */
const MARGIN_MS = 2 * 60_000;
/** A post that cannot be read this often is left alone until it changes again. */
const TRIES = 3;

interface Run {
  accountId: string;
  stopped: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  looking: Promise<void> | null;
  /** Older comments that are read in the background. */
  filling: Promise<void> | null;
  /** Posts that could not be read that way: they are left alone until the next connection. */
  left: Set<string>;
  /** Another look was asked for while this one ran. */
  again: boolean;
  lookedAt: number;
  errors: number;
  /** When a post was read last: whatever came later, its stream told. */
  readAt: Map<string, number>;
  failed: Map<string, number>;
}

const runs = new Map<string, Run>();
/** Why the last look at a Page did not work. */
const problems = new Map<string, unknown>();

// ─── The life of a line ─────────────────────────────────────────────────────

/** The line is open. Never rejects: messages do not depend on comments. */
export async function startFbpComments(accountId: string): Promise<void> {
  stopFbpComments(accountId);
  const run: Run = {
    accountId, stopped: false, timer: null, looking: null, filling: null, left: new Set(), again: false, lookedAt: 0, errors: 0, readAt: new Map(), failed: new Map(),
  };
  try {
    const db = requireDb();
    ensureFbpTables(db);
    const { on, at } = commentState(db, accountId);
    if (!on) return;
    runs.set(accountId, run);
    streamsOf(accountId).again();
    follow(accountId);
    if (!at) await fbpDeps().settled();
    await look(run);
    await run.filling;
  } catch (err) {
    if (!run.stopped) fbpWarn(`comments: ${reasonOf(err)}`);
  }
}

/** The line is gone, or the Page takes no comments any more. */
export function stopFbpComments(accountId: string): void {
  const live = streams.get(accountId);
  for (const key of live?.keys ?? []) live!.close(key);
  streams.delete(accountId);
  const run = runs.get(accountId);
  if (!run) return;
  run.stopped = true;
  if (run.timer) clearTimeout(run.timer);
  runs.delete(accountId);
}

/** Looks now (again, when a look is running already). */
export function lookForComments(accountId: string): Promise<void> {
  const run = runs.get(accountId);
  return run ? look(run) : Promise.resolve();
}

/** What keeps the comments of a Page from coming, for its settings; '' = nothing does. */
export function commentProblem(accountId: string): string {
  const err: any = problems.get(accountId);
  return err instanceof BridgeError && ['UNKNOWN_METHOD', 'TEMP_BANNED', 'AUTH_EXPIRED'].includes(err.code) ? err.message : '';
}

function look(run: Run): Promise<void> {
  if (run.stopped) return Promise.resolve();
  if (run.looking) { run.again = true; return run.looking; }
  if (run.timer) clearTimeout(run.timer);
  run.lookedAt = fbpDeps().now();
  const looking = lookOnce(run).then(() => {
    run.errors = 0;
    problems.delete(run.accountId);
    run.filling ??= fill(run).catch((err) => { if (!run.stopped) fbpWarn(`comments in the background: ${reasonOf(err)}`); }).finally(() => { run.filling = null; });
  }, (err) => {
    if (run.stopped) return;
    run.errors++;
    problems.set(run.accountId, err);
    fbpWarn(`looking for comments failed: ${reasonOf(err)}`);
  }).finally(() => {
    run.looking = null;
    const now = run.again;
    run.again = false;
    lookIn(run, now ? HINT_GAP_MS : pauseOf(run));
  });
  run.looking = looking;
  return looking;
}

function lookIn(run: Run, ms: number): void {
  if (run.stopped) return;
  if (run.timer) clearTimeout(run.timer);
  run.timer = setTimeout(() => { void look(run); }, ms);
  (run.timer as any).unref?.();
}

function pauseOf({ accountId, errors }: Run): number {
  const usual = fbpDeps().idle() || isPaused(accountId) ? IDLE_MS : IN_USE_MS;
  return Math.min(LONGEST_MS, usual * 2 ** errors) * (0.9 + Math.random() * 0.2);
}

/** The line says that there is something new. */
function hint(accountId: string): void {
  const run = runs.get(accountId);
  if (!run) return;
  if (run.looking) run.again = true;
  else lookIn(run, Math.max(0, run.lookedAt + HINT_GAP_MS - fbpDeps().now()));
}

// ─── One look ───────────────────────────────────────────────────────────────

async function lookOnce(run: Run): Promise<void> {
  const { accountId } = run;
  const db = requireDb();
  const known = commentState(db, accountId).at;
  const startedAt = fbpDeps().serverNow(accountId);
  await readList(run, known);
  let all = true;
  for (const post of known ? postsToRead(db, accountId, known) : []) {
    if (run.stopped) return;
    if (!(await catchUp(run, post, known))) all = false;
  }
  if (run.stopped) return;
  // Until then the next look goes back to the same time.
  if (all) saveCommentsAt(db, accountId, startedAt - MARGIN_MS);
  follow(accountId);
}

/** The posts with comments, down to the last one that did not change since `known`. */
async function readList(run: Run, known: number): Promise<void> {
  const { accountId } = run;
  let cursor: string | null = null;
  for (let pages = 0; pages < (known ? LIST_PAGES : FIRST_PAGES); pages++) {
    if (pages) await rest(300, 900);
    const page: ReturnType<typeof readChangedPosts> = readChangedPosts(await readFacebook(accountId, askChangedPosts(fbpPageId(accountId), cursor)));
    if (!page) throw outdatedError();
    if (run.stopped) return;
    takeList(accountId, page.posts);
    cursor = page.next;
    if (!known || !cursor) listReadTo(accountId, cursor);
    if (!cursor || (known && page.posts.some((p) => p.changedAt <= known))) return;
  }
  if (known) fbpWarn(`more than ${LIST_PAGES} pages of posts with new comments, the older ones are read when opened`);
}

/** Without an answer of Facebook nothing else is worth trying now. */
const isOver = (err: unknown): boolean => ['NOT_CONNECTED', 'NETWORK', 'AUTH_EXPIRED', 'TEMP_BANNED', 'UNKNOWN_METHOD'].some((code) => isBridgeError(err, code as any));

/** Reads what came under a post since `known`. false = it did not work, the next look tries again. */
async function catchUp(run: Run, post: PostRow, known: number): Promise<boolean> {
  const { accountId } = run;
  const db = requireDb();
  if (toldLive(run, post)) {
    savePost(db, accountId, post.id, { readTo: post.changedAt });
    return true;
  }
  try {
    await readNews(run, await placedPost(accountId, await namedPost(accountId, post)), known);
    run.failed.delete(post.itemId);
    return true;
  } catch (err) {
    if (run.stopped || isOver(err)) throw err;
    const times = (run.failed.get(post.itemId) || 0) + 1;
    run.failed.set(post.itemId, times);
    fbpWarn(`comments of a post could not be read (${times}): ${reasonOf(err)}`);
    if (times < TRIES) return false;
    run.failed.delete(post.itemId);
    const now = postOfItem(db, accountId, post.itemId);
    if (now) savePost(db, accountId, now.id, { readTo: post.changedAt });
    return true;
  }
}

/** Its streams ran since before it was read last, and brought the newest comment: there is nothing to look for. */
function toldLive(run: Run, post: PostRow): boolean {
  const live = streamsOf(run.accountId);
  const readAt = run.readAt.get(post.id) ?? 0;
  const held = (kind: string) => { const since = live.since(`${kind}:${post.id}`); return since > 0 && since <= readAt; };
  return held('new') && held('gone') && !!commentRow(requireDb(), run.accountId, post.newest);
}

async function readNews(run: Run, post: PostRow, known: number): Promise<void> {
  const { accountId } = run;
  const db = requireDb();
  const startedAt = fbpDeps().now();
  const options = { from: 'missed' as const, since: known };
  let cursor: string | null = null;
  let below = Infinity;
  let reached = false;
  for (let pages = 0; pages < POST_PAGES && !run.stopped; pages++) {
    if (pages) await rest(300, 900);
    const page = await readPostPage(accountId, post, cursor, below, options);
    for (const one of page.open) {
      if (run.stopped) return;
      await rest(300, 700);
      await readAnswersUnder(accountId, post, one, options);
    }
    below = page.low;
    cursor = page.next;
    // An answer can come under any comment: a post read before is read on until everything in a page was known.
    reached = !cursor || (below <= known && (page.known || !post.older));
    if (reached) break;
  }
  if (run.stopped) return;
  // Under a comment further down than that: Facebook names only the newest one.
  if (post.newest && !commentRow(db, accountId, post.newest)) await readAround(accountId, post, post.newest, options);
  savePost(db, accountId, post.id, {
    readTo: post.changedAt,
    ...(!cursor ? { older: { at: 0, cursor: '' } } : !post.older || !reached ? { older: { at: below, cursor } } : {}),
  });
  run.readAt.set(post.id, startedAt);
}

// ─── In the background ──────────────────────────────────────────────────────

/** Pages of comments loaded at the normal pace (about 20 each). */
const RECENT_STEPS = 5;

let fillChats = FILL_CHATS;
/** One step after the other, also for several Pages: they are all asked for with the session of a person. */
let steps: Promise<unknown> = Promise.resolve();

/**
 * The conversations are there before somebody opens the post. Each step reads one page of comments, always where the
 * newest unread ones can be; every post knows how far it was read, so this goes on where it stopped, after a restart too.
 */
async function fill(run: Run): Promise<void> {
  await fbpDeps().settled();
  let done = 0;
  for (let more = true; more && !run.stopped; done += Number(more)) {
    // The first pages (the newest comments) with the recent conversations, the others in the slow part (history/fbpTurn)
    const turn = new FbpTurn(run.accountId, done < RECENT_STEPS ? 'recent' : 'slow');
    const step = steps.then(async () => { await turn.take(); return fillStep(run); });
    steps = step.then((went) => (went ? turn.rest(3000, 6000) : undefined), () => undefined).finally(() => turn.close());
    more = await step;
  }
  if (done) fbpLog(`${done} pages of comments of ${run.accountId} loaded in the background`);
}

/** false = there is nothing left to do. */
async function fillStep(run: Run): Promise<boolean> {
  const { accountId } = run;
  if (run.stopped || isPaused(accountId)) return false;
  const db = requireDb();
  const listed = listedDownTo(db, accountId);
  if (!listed) return false;
  const enough = (at: number): boolean => commentsSince(db, accountId, at) >= fillChats;
  const next = newestUnread(db, accountId, run.left);
  // Everything newer than that is here. Posts further down in Facebook's list may come before the rest of these.
  if (!next || next.at < listed) {
    if (enough(listed)) return false;
    if (await listFurther(accountId, listed, () => rest(300, 900))) return true;
  }
  if (!next || enough(next.at)) return false;
  const { post } = next;
  try {
    const { post: read, open } = post.older ? await readFurther(accountId, post) : await readFirstPage(accountId, post);
    for (const one of open) {
      if (run.stopped) return false;
      await rest(800, 1600);
      await readAnswersUnder(accountId, read, one, { from: 'old' });
    }
    const now = postRow(db, accountId, read.id)!;
    if (post.older && now.older?.cursor === post.older.cursor) run.left.add(read.id); // Facebook turns in a circle
    tellPost(accountId, publicPost(now)); // a list of posts on the screen gets its count
  } catch (err) {
    if (run.stopped || isOver(err)) throw err;
    run.left.add(post.id);
    fbpWarn(`comments of a post could not be loaded: ${reasonOf(err)}`);
  }
  follow(accountId);
  return true;
}

/** Comments that need their answers read, with their post as it is known by then. */
interface ReadPage { post: PostRow; open: Awaited<ReturnType<typeof readPostPage>>['open'] }

/** The comments after those that are here. */
async function readFurther(accountId: string, post: PostRow): Promise<ReadPage> {
  const { at, cursor } = post.older!;
  const db = requireDb();
  const page = await readPostPage(accountId, post, cursor, at, { from: 'old' });
  // Unless somebody scrolled down there meanwhile
  if (postRow(db, accountId, post.id)?.older?.cursor === cursor) savePost(db, accountId, post.id, { older: { at: page.low, cursor: page.next || '' } });
  return { post, open: page.open };
}

const firstPages = new Map<string, Promise<ReadPage>>();

/** The newest comments of a post nobody read yet. Whoever asks while they are on their way gets the same ones. */
export function readFirstPage(accountId: string, post: PostRow): Promise<ReadPage> {
  const key = `${accountId}|${post.itemId || post.id}`;
  let running = firstPages.get(key);
  if (!running) {
    running = (async () => {
      const startedAt = fbpDeps().now();
      const placed = await placedPost(accountId, await namedPost(accountId, post));
      const page = await readPostPage(accountId, placed, null, Infinity, { from: 'old' });
      savePost(requireDb(), accountId, placed.id, { readTo: placed.changedAt, older: { at: page.low, cursor: page.next || '' } });
      runs.get(accountId)?.readAt.set(placed.id, startedAt);
      return { post: postRow(requireDb(), accountId, placed.id)!, open: page.open };
    })().finally(() => firstPages.delete(key));
    firstPages.set(key, running);
  }
  return running;
}

// ─── Live ───────────────────────────────────────────────────────────────────

const streams = new Map<string, LiveStreams>();
/** Posts somebody has open: their likes are followed too. */
const opened = new Map<string, string[]>();

function streamsOf(accountId: string): LiveStreams {
  let live = streams.get(accountId);
  if (!live) {
    live = new LiveStreams({
      publish: async (topic, body) => fbpDeps().line(accountId).publish(topic, body),
      referer: `https://business.facebook.com/latest/inbox/facebook?asset_id=${fbpPageId(accountId)}`,
      onData: (key, data) => {
        try { takeData(accountId, key, data); } catch (err) { fbpWarn(`a live comment was not read: ${reasonOf(err)}`); }
      },
      now: () => fbpDeps().now(),
    });
    streams.set(accountId, live);
  }
  return live;
}

/** What the line brings besides the inbox. */
export function takeFbpTopic(accountId: string, topic: string, text: string): void {
  if (topic === '/sr_res') streams.get(accountId)?.handle(text);
}

/** Follows the posts with the latest changes and the ones that are open. */
function follow(accountId: string): void {
  if (!runs.has(accountId)) return;
  const db = requireDb();
  const open = (opened.get(accountId) ?? []).map((id) => postRow(db, accountId, id));
  const wanted = new Map<string, StreamQuestion>([['bell:', followNotifications(fbpPageId(accountId))]]);
  for (const post of [...changedPosts(db, accountId, FOLLOWED), ...open]) {
    if (!post?.feedbackId) continue;
    wanted.set(`new:${post.id}`, followNewComments(post.feedbackId));
    wanted.set(`gone:${post.id}`, followDeletedComments(post.feedbackId));
    if (!open.some((p) => p?.id === post.id)) continue;
    wanted.set(`likes:${post.id}`, followCommentReactions(post.feedbackId));
    wanted.set(`postLikes:${post.id}`, followPostReactions(post.feedbackId));
  }
  const live = streamsOf(accountId);
  for (const key of live.keys) if (!wanted.has(key)) live.close(key);
  for (const [key, question] of wanted) live.open(key, question);
}

/** Somebody looks at this post now; the last three stay followed. */
export function followOpenPost(accountId: string, postId: string): void {
  opened.set(accountId, [postId, ...(opened.get(accountId) ?? []).filter((id) => id !== postId)].slice(0, 3));
  follow(accountId);
}

const order = new Map<string, Promise<unknown>>();
/** Comments of the Page that Deplao is just writing: their own answer stores them first. */
const writing = new Map<string, Set<Promise<unknown>>>();

export async function whileWriting<T>(accountId: string, work: Promise<T>): Promise<T> {
  const all = writing.get(accountId) ?? new Set();
  writing.set(accountId, all.add(work));
  try { return await work; } finally { all.delete(work); }
}

function takeData(accountId: string, key: string, data: any): void {
  const [kind, postId] = key.split(':');
  if (kind === 'bell') { hint(accountId); return; }
  const news = readLive(data, pageIdsOf(accountId));
  if (!news) return;
  const inOrder = () => {
    const turn = (order.get(accountId) ?? Promise.resolve()).then(() => takeLive(accountId, postId, news))
      .catch((err) => fbpWarn(`a live comment was not taken: ${reasonOf(err)}`));
    order.set(accountId, turn);
  };
  const own = news.kind === 'comment' && news.comment.fromPage ? [...(writing.get(accountId) ?? [])] : [];
  if (own.length) void Promise.allSettled(own).then(inOrder);
  else inOrder();
}

async function takeLive(accountId: string, postId: string, news: LiveCommentNews): Promise<void> {
  const db = requireDb();
  if (news.kind === 'deleted') { dropComments(accountId, [news.commentId]); return; }
  const post = postRow(db, accountId, postId);
  if (!post) return;
  if (news.kind === 'reactions') { storeReactions(accountId, post, news.feedbackId, news.reactions); return; }
  const [comment] = within(postId, [news.comment]);
  if (comment.parentId && !commentRow(db, accountId, comment.parentId)) {
    // It answers one Deplao does not have: that one first, with whom it belongs to.
    await readAround(accountId, post, comment.id, { from: 'missed', since: commentState(db, accountId).at })
      .catch((err) => fbpWarn(`the comment above a new one could not be read: ${reasonOf(err)}`));
  }
  savePost(db, accountId, postId, {
    newest: comment.id, changedAt: Math.max(post.changedAt, comment.at), ...(comment.fromPage ? {} : { isRead: false }), ...(news.total === undefined ? {} : { comments: news.total }),
  });
  storeComments(accountId, [comment], { from: 'live' });
}

export async function drainLiveCommentsForTests(accountId: string): Promise<void> {
  await order.get(accountId);
}

/** `chats`: comment conversations that come by themselves. */
export function resetFbpCommentsForTests(chats = FILL_CHATS): void {
  for (const accountId of [...runs.keys()]) stopFbpComments(accountId);
  for (const map of [streams, opened, order, writing, firstPages, problems]) map.clear();
  resetCommentListForTests();
  steps = Promise.resolve();
  fillChats = chats;
}
