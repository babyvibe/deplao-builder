/**
 * One post with its comments, for the view of it. The main process answers from what it has at once and reads Facebook only the first time or
 * further down; everything that comes in later arrives with 'fbp:event' comments. One mount shows one post.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fbpIpc, type FbpEventData, type FbpResult } from '@/lib/facebookPage/fbpIpc';
import { useAppStore } from '@/store/app/appStore';
import { fbpThreadKey, useFbpPostStore, type FbpPostsView } from '@/store/facebookPage/fbpPostStore';
import type { FbpPost, FbpStoredComment } from '../../../../../models/facebookPage/comments';
import { tr } from '../../../../../shared/i18n';
import { reactToComment } from '../comments/fbpCommentActions';
import {
  NO_COMMENTS, branchesOf, rootOf, withBranch, withNewest, withNews, withOwnReaction, withPage, type CommentBranch, type PostComments,
} from './postTree';

interface Shown { post: FbpPost | null; comments: PostComments }

/** The posts looked at last: opened again they are there at once, and brought up to date behind the scenes. */
const recent = new Map<string, Shown>();
const RECENT = 5;

function remember(key: string, shown: Shown): void {
  recent.delete(key);
  recent.set(key, shown);
  if (recent.size > RECENT) recent.delete(recent.keys().next().value as string);
}

export const forgetPostsForTests = (): void => recent.clear();

const answer = <T,>(asked: Promise<FbpResult<T>>): Promise<FbpResult<T>> =>
  asked.catch((err: any) => ({ success: false as const, error: String(err?.message || err) }));

const complain = (text: string): void => useAppStore.getState().showNotification(text, 'error');

export interface PostInView {
  /** null = nothing is known of it yet. */
  post: FbpPost | null;
  branches: CommentBranch[];
  hasOlder: boolean;
  state: 'loading' | 'ready' | 'failed';
  error: string;
  loadingOlder: boolean;
  /** Facebook is being asked for the newest comments again. */
  refreshing: boolean;
  /** The comment under the post that this one belongs to; '' = it is not here. */
  rootOf: (commentId: string) => string;
  /** Opens it once more; `fresh`: with what Facebook has now. */
  reload: (fresh?: boolean) => Promise<void>;
  loadOlder: () => Promise<void>;
  /** A comment under the post with everything below it. `quiet`: a failure is not told. */
  loadAnswers: (commentId: string, quiet?: boolean) => Promise<void>;
  /** A picture below this comment is gone: Facebook's links run out after some days. New ones are asked for once, one comment after the other. */
  renewPictures: (rootId: string) => void;
  react: (one: FbpStoredComment, emoji: string) => Promise<void>;
}

export function usePost({ accountId, postId, commentId = '', post: known = null }: FbpPostsView): PostInView {
  const [shown, setShown] = useState<Shown>(() => recent.get(fbpThreadKey(accountId, postId)) ?? { post: known, comments: NO_COMMENTS });
  const [state, setState] = useState<PostInView['state']>(() => (recent.has(fbpThreadKey(accountId, postId)) ? 'ready' : 'loading'));
  const [error, setError] = useState('');
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const now = useRef({ shown, postId, loadingOlder, state });
  now.current = { shown, postId, loadingOlder, state };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (state === 'ready' && shown.post) remember(fbpThreadKey(accountId, shown.post.id), shown);
  }, [accountId, shown, state]);

  const loadAnswers = useCallback(async (id: string, quiet = false): Promise<void> => {
    const res = await answer(fbpIpc.loadAnswers({ accountId, commentId: id }));
    if (!mounted.current) return;
    if ('error' in res) {
      if (!quiet) complain(tr('Chưa tải được trả lời: {{reason}}', { reason: res.error || tr('Lỗi không xác định') }));
      return;
    }
    setShown((s) => ({ ...s, comments: withBranch(s.comments, res.comments) }));
  }, [accountId]);

  const reload = useCallback(async (fresh = false) => {
    const { postId: asked, state: before } = now.current;
    if (before === 'failed') setState('loading');
    if (fresh) setRefreshing(true);
    const res = await answer(fbpIpc.openPost({ accountId, postId: asked, ...(fresh ? { fresh } : {}) }));
    if (!mounted.current) return;
    if (fresh) setRefreshing(false);
    if ('error' in res) {
      const reason = res.error || tr('Lỗi không xác định');
      if (before !== 'ready') { setError(reason); setState('failed'); }
      else if (fresh) complain(tr('Chưa tải lại được bài viết: {{reason}}', { reason }));
      return;
    }
    if (res.post.id !== asked) useFbpPostStore.getState().postNamed(accountId, asked, res.post.id);
    setShown((s) => ({ post: res.post, comments: withNewest(s.comments, res.comments, res.hasOlder, commentId) }));
    setState('ready');
    if (commentId && !res.comments.some((one) => one.id === commentId)) await loadAnswers(commentId);
  }, [accountId, commentId, loadAnswers]);

  useEffect(() => { void reload(); }, [reload]);

  useEffect(() => fbpIpc.onEvent(({ type, accountId: from, data }) => {
    if (type !== 'comments' || from !== accountId || !data) return;
    const { postId: about, was, comments, post, many } = data as FbpEventData['comments'];
    const mine = [now.current.postId, now.current.shown.post?.id];
    if (!mine.includes(about) && !(was && mine.includes(was))) return;
    if (many) void reload();
    setShown((s) => ({ post: post ?? s.post, comments: withNews(s.comments, comments) }));
  }), [accountId, reload]);

  const loadOlder = useCallback(async () => {
    const { shown: { post, comments }, loadingOlder: busy } = now.current;
    if (!post || !comments.oldest || busy) return;
    setLoadingOlder(true);
    const res = await answer(fbpIpc.moreComments({ accountId, postId: post.id, before: comments.oldest }));
    if (!mounted.current) return;
    setLoadingOlder(false);
    if ('error' in res) {
      complain(tr('Chưa tải được bình luận cũ hơn: {{reason}}', { reason: res.error || tr('Lỗi không xác định') }));
      return;
    }
    setShown((s) => ({ post: res.post, comments: withPage(s.comments, res.comments, res.hasOlder) }));
  }, [accountId]);

  const links = useRef({ asked: new Set<string>(), last: Promise.resolve() });
  const renewPictures = useCallback((rootId: string) => {
    const { asked, last } = links.current;
    if (asked.has(rootId)) return;
    asked.add(rootId);
    links.current.last = last.then(() => (mounted.current ? loadAnswers(rootId, true) : undefined));
  }, [loadAnswers]);

  const react = useCallback(async (one: FbpStoredComment, emoji: string) => {
    const change = (patch: Partial<FbpStoredComment>) => setShown((s) => {
      const old = s.comments.byId.get(one.id);
      return old ? { ...s, comments: withNews(s.comments, [{ ...old, ...patch }]) } : s;
    });
    change(withOwnReaction(one, emoji));
    if (!await reactToComment({ accountId, id: one.id }, emoji) && mounted.current) change({ own: one.own, reactions: one.reactions });
  }, [accountId]);

  const branches = useMemo(() => branchesOf(shown.comments, commentId), [shown.comments, commentId]);

  return {
    post: shown.post, branches, hasOlder: shown.comments.hasOlder, state, error, loadingOlder, refreshing,
    rootOf: useCallback((id: string) => rootOf(now.current.shown.comments, id), []), reload, loadOlder, loadAnswers, renewPictures, react,
  };
}
