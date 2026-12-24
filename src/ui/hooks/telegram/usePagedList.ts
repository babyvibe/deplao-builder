/**
 * A list Telegram hands out page by page (links, people waiting, the admin log). The first page is read when the component appears and
 * whenever `key` changes (another tab, another search); an answer that comes too late is dropped.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { tr } from '../../../shared/i18n';

export interface ListPage<T, Next = null> {
  items: T[];
  total?: number;
  /** Where the next page starts; null = this was the last one. */
  next: Next | null;
}

export interface PagedList<T> {
  /** null = the first page is not here yet. */
  items: T[] | null;
  total: number;
  loading: boolean;
  error: string;
  hasMore: boolean;
  /** Next page; after an error, the same page again. */
  loadMore: () => void;
  reload: () => void;
  /** Changes the rows on screen after an action (someone approved, a link deleted). */
  update: (change: (items: T[]) => T[], totalChange?: number) => void;
}

/** `fetchPage` throws, or answers with the page. Without `Next` the list comes in one piece. */
export function usePagedList<T, Next = null>(key: string, fetchPage: (next: Next | null) => Promise<ListPage<T, Next>>): PagedList<T> {
  const [state, setState] = useState<{ items: T[] | null; total: number; next: Next | null; loading: boolean; error: string }>(
    { items: null, total: 0, next: null, loading: true, error: '' },
  );
  const turn = useRef(0);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const stateRef = useRef(state);
  stateRef.current = state;

  const read = useCallback(async (next: Next | null, fromStart: boolean) => {
    const mine = ++turn.current;
    setState((previous) => ({ ...previous, loading: true, error: '' }));
    try {
      const page = await fetchRef.current(next);
      if (mine !== turn.current) return;
      setState((previous) => {
        const items = fromStart ? page.items : [...(previous.items ?? []), ...page.items];
        return { items, total: page.total ?? items.length, next: page.next, loading: false, error: '' };
      });
    } catch (err: any) {
      if (mine === turn.current) setState((previous) => ({ ...previous, loading: false, error: err?.message || tr('Không tải được danh sách') }));
    }
  }, []);

  useEffect(() => {
    setState({ items: null, total: 0, next: null, loading: true, error: '' });
    void read(null, true);
    return () => { turn.current += 1; };
  }, [key, read]);

  const loadMore = useCallback(() => {
    const { items, next, loading } = stateRef.current;
    if (loading) return;
    void read(items === null ? null : next, items === null);
  }, [read]);
  const reload = useCallback(() => { void read(null, true); }, [read]);
  const update = useCallback<PagedList<T>['update']>((change, totalChange = 0) => setState((previous) => (
    previous.items ? { ...previous, items: change(previous.items), total: Math.max(0, previous.total + totalChange) } : previous
  )), []);

  return { items: state.items, total: state.total, loading: state.loading, error: state.error, hasMore: state.next !== null, loadMore, reload, update };
}

/** Turns an IPC answer into its value, or throws the sentence it carries. */
export function answered<T extends { success: boolean; error?: string }>(answer: T | undefined): T {
  if (!answer?.success) throw new Error(answer?.error || tr('Telegram không trả lời'));
  return answer;
}
