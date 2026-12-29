/**
 * The Pages a Messenger account manages, for the add-account window. Another account loads another list, and an answer that comes
 * after the account was changed is dropped. A Page found by its link goes to the top of the list.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { fbpIpc, type FbpPageChoice } from '@/lib/facebookPage/fbpIpc';
import { tr } from '../../../../../shared/i18n';

interface State {
  pages: FbpPageChoice[];
  loading: boolean;
  /** Facebook gave only a part of the list. */
  more: boolean;
  error: string;
  /** Only signing in to this Messenger account again helps. */
  signIn: boolean;
}

const EMPTY: State = { pages: [], loading: false, more: false, error: '', signIn: false };

export function useManagedPages(hostAccountId: string | null) {
  const [state, setState] = useState<State>(EMPTY);
  const turn = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++turn.current;
    if (!hostAccountId) { setState(EMPTY); return; }
    setState({ ...EMPTY, loading: true });
    const res = await fbpIpc.listPages({ hostAccountId }).catch((err: any) => ({ success: false as const, error: String(err?.message || ''), code: '' }));
    if (mine !== turn.current) return;
    setState('pages' in res
      ? { ...EMPTY, pages: res.pages, more: res.more }
      : { ...EMPTY, error: res.error || tr('Không tải được danh sách Page'), signIn: res.code === 'AUTH_EXPIRED' });
  }, [hostAccountId]);

  useEffect(() => {
    void reload();
    return () => { turn.current++; };
  }, [reload]);

  const put = useCallback((page: FbpPageChoice) => {
    setState((s) => ({ ...s, pages: [page, ...s.pages.filter((p) => p.pageId !== page.pageId)] }));
  }, []);

  return { ...state, reload, put };
}
