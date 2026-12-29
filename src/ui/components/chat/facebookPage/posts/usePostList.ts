/**
 * The posts of a Page, a page at a time: those with comments (the newest change first; kept on this computer and followed live), or every
 * post it has (the newest first; asked for at Facebook each time).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { fbpIpc, type FbpEventData } from '@/lib/facebookPage/fbpIpc';
import type { FbpPost } from '../../../../../models/facebookPage/comments';
import { tr } from '../../../../../shared/i18n';

/** What a post in the list is like now. `follow`: the list is in the order of the last change, and a post with its first comment joins it. */
export function withPostNews(posts: FbpPost[], post: FbpPost, { was = '', follow, more }: { was?: string; follow: boolean; more: boolean }): FbpPost[] {
  const at = posts.findIndex((one) => one.id === post.id || one.id === was);
  if (at < 0) {
    const last = posts[posts.length - 1];
    if (!follow || !post.changedAt || (more && last && post.changedAt < last.changedAt)) return posts;
  }
  const others = posts.filter((one) => one.id !== post.id && one.id !== was);
  if (!follow) return [...others.slice(0, at), post, ...others.slice(at)];
  const before = others.findIndex((one) => one.changedAt < post.changedAt);
  return before < 0 ? [...others, post] : [...others.slice(0, before), post, ...others.slice(before)];
}

export interface PostListInView {
  posts: FbpPost[];
  hasMore: boolean;
  /** 'more': the next page is being asked for. */
  state: 'loading' | 'more' | 'ready';
  error: string;
  loadMore: () => void;
  reload: () => void;
}

export function usePostList(accountId: string, all: boolean): PostListInView {
  const [list, setList] = useState<{ posts: FbpPost[]; next: string }>({ posts: [], next: '' });
  const [state, setState] = useState<PostListInView['state']>('loading');
  const [error, setError] = useState('');
  // Only the answer to the last question counts: the user may have chosen another Page meanwhile
  const asked = useRef(0);
  const now = useRef({ next: '', state });
  now.current = { next: list.next, state };

  const ask = useCallback(async (next: string) => {
    const turn = ++asked.current;
    setState(next ? 'more' : 'loading');
    setError('');
    const res = await fbpIpc.listPosts({ accountId, ...(all ? { all } : {}), ...(next ? { next } : {}) })
      .catch((err: any) => ({ success: false as const, error: String(err?.message || err) }));
    if (turn !== asked.current) return;
    setState('ready');
    if ('error' in res) {
      setError(res.error || tr('Lỗi không xác định'));
      return;
    }
    setList((old) => {
      const known = next ? old.posts : [];
      return { posts: [...known, ...res.posts.filter((post) => !known.some((one) => one.id === post.id))], next: res.next };
    });
  }, [accountId, all]);

  useEffect(() => {
    setList({ posts: [], next: '' });
    void ask('');
    return () => { asked.current++; };
  }, [ask]);

  useEffect(() => fbpIpc.onEvent(({ type, accountId: from, data }) => {
    if (type !== 'comments' || from !== accountId || !data?.post) return;
    const { post, was } = data as FbpEventData['comments'];
    setList((old) => ({ ...old, posts: withPostNews(old.posts, post!, { was, follow: !all, more: !!old.next }) }));
  }), [accountId, all]);

  return {
    posts: list.posts, hasMore: !!list.next, state, error,
    loadMore: useCallback(() => { if (now.current.next && now.current.state === 'ready') void ask(now.current.next); }, [ask]),
    reload: useCallback(() => void ask(''), [ask]),
  };
}
