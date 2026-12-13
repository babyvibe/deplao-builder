/**
 * Ship Nhanh orders created in one conversation: the "Đơn của khách" list of the quick panel and the count on its
 * toolbar pin. Reads this machine's order copy through the adapter (`listThreadOrders`, no network on the shop
 * machine) and reads again when an order of the same page changes or an order card lands in this conversation.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import ipc from '@/lib/ipc';
import { shipCall, type ShipCallError } from '@/lib/integrations/nhanhship/api';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import type { ShipChangeEvent, ShipOrderView } from '../../../shared/integrations/nhanhship/types';
import type { ShipCardAddedPayload } from './useNhanhShipEvents';

export interface ShipThreadOrders {
  items: ShipOrderView[];
  total: number;
  /** First read of this conversation; a later read keeps the current rows on screen. */
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/** A burst of changes (create → send → status) reads the list once. */
const RELOAD_DELAY_MS = 400;

interface LoadedState {
  key: string;
  items: ShipOrderView[];
  total: number;
  error: string | null;
}

const EMPTY: LoadedState = { key: '', items: [], total: 0, error: null };

/** `limit` 0 reads only the total (the toolbar pin). */
export function useShipThreadOrders(
  accountId: string | null | undefined,
  threadId: string | null | undefined,
  limit = 50,
): ShipThreadOrders {
  const connected = useNhanhShipStore((s) => s.state?.status === 'connected');
  const account = String(accountId || '');
  const thread = String(threadId || '');
  const key = connected && account && thread ? `${account}|${thread}|${limit}` : '';
  const [loaded, setLoaded] = useState<LoadedState>(EMPTY);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    if (!key) return;
    const request = ++requestRef.current;
    const res = await shipCall<{ items: ShipOrderView[]; total: number }>('listThreadOrders', {
      accountId: account, threadId: thread, limit,
    });
    // A newer read (or another conversation) already started: drop this answer.
    if (request !== requestRef.current) return;
    if (res.ok) {
      setLoaded({
        key,
        items: Array.isArray(res.data?.items) ? res.data.items : [],
        total: Number(res.data?.total || 0),
        error: null,
      });
      return;
    }
    const error = (res as { ok: false; error: ShipCallError }).error;
    setLoaded((prev) => (prev.key === key ? { ...prev, error: error.message } : { key, items: [], total: 0, error: error.message }));
  }, [key, account, thread, limit]);

  // First read, and again on every conversation switch.
  useEffect(() => {
    if (!key) {
      requestRef.current += 1;
      return;
    }
    void load();
  }, [key, load]);

  // Order changes of this page, and a card added or moved in this conversation.
  useEffect(() => {
    if (!key) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void load();
      }, RELOAD_DELAY_MS);
    };
    const onNotify = (event: Event) => {
      const change = (event as CustomEvent<ShipChangeEvent>).detail;
      if (!change || change.kind === 'ticket') return;
      if (String(change.accountId || '') === account) schedule();
    };
    window.addEventListener('nhanhship:notify', onNotify);
    const offCard = ipc.on?.('nhanhship:cardAdded', (payload: ShipCardAddedPayload) => {
      if (payload && String(payload.accountId) === account && String(payload.threadId) === thread) schedule();
    });
    return () => {
      window.removeEventListener('nhanhship:notify', onNotify);
      offCard?.();
      if (timer) clearTimeout(timer);
    };
  }, [key, account, thread, load]);

  const reload = useCallback(() => { void load(); }, [load]);
  const current = key && loaded.key === key ? loaded : EMPTY;
  return {
    items: current.items,
    total: current.total,
    loading: !!key && loaded.key !== key,
    error: current.error,
    reload,
  };
}
