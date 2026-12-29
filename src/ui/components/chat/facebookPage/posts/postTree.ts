/**
 * The comments of one post as the view of it keeps and orders them (no React). Those directly under the post stand with the newest first and
 * are loaded page by page; below each of them everything that answers it, the oldest first, in two steps like on Facebook.
 */
import type { FbpStoredComment } from '../../../../../models/facebookPage/comments';

export interface PostComments {
  byId: ReadonlyMap<string, FbpStoredComment>;
  /** The last comment under the post the loaded pages reach; null = none is loaded. */
  oldest: { at: number; id: string } | null;
  hasOlder: boolean;
}

export const NO_COMMENTS: PostComments = { byId: new Map(), oldest: null, hasOlder: false };

export interface CommentBranch {
  root: FbpStoredComment;
  answers: Array<{ one: FbpStoredComment; level: 1 | 2 }>;
  /** Answers Facebook counts and Deplao does not have yet. */
  missing: number;
}

/** The order the database pages with: time, then the number as text. */
const compare = (a: { at: number; id: string }, b: { at: number; id: string }): number => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const isRoot = (one: FbpStoredComment): boolean => !one.depth;

/** The comment under the post that this one belongs to; '' = it is not here. */
export function rootOf({ byId }: PostComments, commentId: string): string {
  const one = byId.get(commentId);
  return one ? (isRoot(one) ? one.id : one.rootId) : '';
}

/** A picture saved on this computer stays known: an event does not tell it. */
const renewed = (old: FbpStoredComment | undefined, one: FbpStoredComment): FbpStoredComment =>
  (old?.localPath && !one.localPath ? { ...one, localPath: old.localPath } : one);

/** The first page, or the one after what is shown. */
export function withPage(shown: PostComments, page: FbpStoredComment[], hasOlder: boolean): PostComments {
  const byId = new Map(shown.byId);
  for (const one of page) byId.set(one.id, renewed(byId.get(one.id), one));
  const oldest = page.filter(isRoot).reduce<PostComments['oldest']>((low, one) => (!low || compare(one, low) < 0 ? { at: one.at, id: one.id } : low), shown.oldest);
  return { byId, oldest, hasOlder };
}

/**
 * The first page once more. What is shown further down stays as long as the two meet; otherwise comments would be missing between them,
 * and only what belongs to the comment somebody came for (`focusId`) stays.
 */
export function withNewest(shown: PostComments, page: FbpStoredComment[], hasOlder: boolean, focusId = ''): PostComments {
  const fresh = withPage(NO_COMMENTS, page.map((one) => renewed(shown.byId.get(one.id), one)), hasOlder);
  const goesFurther = !!shown.oldest && (!fresh.oldest || compare(shown.oldest, fresh.oldest) <= 0);
  if (goesFurther && page.some((one) => isRoot(one) && shown.byId.has(one.id))) return withPage(shown, page, shown.hasOlder);
  const root = rootOf(shown, focusId);
  return root ? withBranch(fresh, [...shown.byId.values()].filter((one) => (one.id === root || one.rootId === root) && !fresh.byId.has(one.id))) : fresh;
}

/** One comment under the post with everything below it, wherever it stands in the list. */
export function withBranch(shown: PostComments, comments: FbpStoredComment[]): PostComments {
  return { ...withPage(shown, comments, shown.hasOlder), oldest: shown.oldest };
}

/** What changed meanwhile. A comment that belongs further down than the list reaches comes with its page. */
export function withNews(shown: PostComments, news: FbpStoredComment[]): PostComments {
  const byId = new Map(shown.byId);
  let changed = false;
  for (const one of [...news].sort((a, b) => (a.depth || 0) - (b.depth || 0))) {
    const belongs = byId.has(one.id) || (isRoot(one) ? !shown.hasOlder || !shown.oldest || compare(one, shown.oldest) > 0 : byId.has(one.rootId));
    if (!belongs) continue;
    byId.set(one.id, renewed(byId.get(one.id), one));
    changed = true;
  }
  return changed ? { ...shown, byId } : shown;
}

/** Answers to an answer stand below that one, all in one row however deep they go. */
function inSteps(answers: FbpStoredComment[]): CommentBranch['answers'] {
  const byId = new Map(answers.map((one) => [one.id, one]));
  const below = new Map<string, FbpStoredComment[]>();
  const first: FbpStoredComment[] = [];
  for (const one of answers) {
    let top = one;
    for (let parent = byId.get(top.parentId), steps = 0; parent && steps < answers.length; parent = byId.get(top.parentId), steps++) top = parent;
    if (top === one) first.push(one);
    else below.set(top.id, [...(below.get(top.id) ?? []), one]);
  }
  return first.flatMap((one) => [{ one, level: 1 as const }, ...(below.get(one.id) ?? []).map((answer) => ({ one: answer, level: 2 as const }))]);
}

/**
 * `focusId`: the comment somebody came for. The one it belongs to stands on top, like on Facebook. Deleted comments are gone, also like
 * there (their conversation still shows them), except the one somebody came for.
 */
export function branchesOf(shown: PostComments, focusId = ''): CommentBranch[] {
  const roots: FbpStoredComment[] = [];
  const answers = new Map<string, FbpStoredComment[]>();
  for (const one of shown.byId.values()) {
    if (isRoot(one)) roots.push(one);
    else answers.set(one.rootId, [...(answers.get(one.rootId) ?? []), one]);
  }
  const top = rootOf(shown, focusId);
  return roots.sort((a, b) => Number(b.id === top) - Number(a.id === top) || compare(b, a)).flatMap((root) => {
    const own = (answers.get(root.id) ?? []).sort(compare);
    const there = own.filter((one) => !one.deleted || one.id === focusId);
    if (root.deleted && root.id !== top && !there.length) return [];
    // Those deleted since Facebook counted are in that number
    return [{ root, answers: inSteps(there), missing: Math.max(0, (root.answers || 0) - own.length) }];
  });
}

/** A long row of answers starts folded: this many of the first ones are left out, never cutting between an answer and those to it. */
export function foldedAnswers(answers: CommentBranch['answers'], focusId = ''): number {
  if (answers.length <= 3 || answers.some(({ one }) => one.id === focusId)) return 0;
  let first = answers.length - 2;
  while (first > 0 && answers[first].level === 2) first--;
  return first;
}

/** The comment with the Page's reaction set to `emoji` ('' = taken back), before Facebook has said so. */
export function withOwnReaction(one: FbpStoredComment, emoji: string): Pick<FbpStoredComment, 'own' | 'reactions'> {
  const reactions = { ...one.reactions };
  if (one.own && !(--reactions[one.own] > 0)) delete reactions[one.own];
  if (emoji) reactions[emoji] = (reactions[emoji] || 0) + 1;
  return { own: emoji, reactions };
}
