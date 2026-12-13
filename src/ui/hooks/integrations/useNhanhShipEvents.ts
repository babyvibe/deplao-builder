/**
 * Ship Nhanh events: connection state, order / ticket changes, chat cards, resync requests.
 * Mounted once in App.tsx. Channel names are written out literally (relaySyncContract test scans this file).
 */
import { useEffect } from 'react';
import ipc from '@/lib/ipc';
import { useChatStore, type MessageItem } from '@/store/chat/chatStore';
import { installNhanhShipAutoRefresh, useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import type { ShipChangeEvent } from '../../../shared/integrations/nhanhship/types';

export interface ShipCardAddedPayload {
  accountId: string;
  threadId: string;
  threadType?: number | null;
  message: MessageItem;
}

export function useNhanhShipEvents(): void {
  useEffect(() => {
    // The payload is only a signal: read the full state (already filtered by permission) once per burst.
    const offState = ipc.on?.('nhanhship:state', () => {
      useNhanhShipStore.getState().scheduleRefresh(1000);
    });

    const offChanged = ipc.on?.('nhanhship:changed', (evt: ShipChangeEvent) => {
      if (!evt) return;
      useNhanhShipStore.getState().applyChange(evt);
      window.dispatchEvent(new CustomEvent('nhanhship:notify', { detail: evt }));
    });

    const offCard = ipc.on?.('nhanhship:cardAdded', (payload: ShipCardAddedPayload) => {
      if (!payload?.message) return;
      useChatStore.getState().insertShipOrderCard(payload);
    });

    const offResync = ipc.on?.('nhanhship:resync', () => {
      void useNhanhShipStore.getState().resync();
    });

    // App open + window focus (>= 60 s apart) refresh the connection state.
    installNhanhShipAutoRefresh();

    return () => {
      offState?.();
      offChanged?.();
      offCard?.();
      offResync?.();
    };
  }, []);
}
