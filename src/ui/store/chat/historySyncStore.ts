/**
 * The top bar's single "Tải tin nhắn cũ" button, for every channel: Zalo opens its phone sync (MobileSyncButton), Facebook,
 * personal Telegram, Instagram and WhatsApp open HistorySyncDialog. This store keeps the last progress of each non-Zalo
 * account (fed by HistorySyncWatcher from event:fbHistorySync + event:historySync), which account the dialog shows, and the
 * request to open the Zalo sync for an account (the account picker of the dialog hands Zalo accounts over). While the
 * dialog shows an account, its run reports there instead of a toast.
 */
import { create } from 'zustand';
import type { HistorySyncStatus } from '../../../shared/chat/historySync';

interface HistorySyncState {
  /** Last progress per account (accounts.zalo_id). */
  statuses: Record<string, HistorySyncStatus>;
  /** Account shown in the dialog; null = dialog closed. */
  dialogAccountId: string | null;
  /** Open the Zalo phone sync for this account (seq changes on every request, even for the same account). */
  zaloRequest: { accountId: string; seq: number } | null;
  setStatus: (status: HistorySyncStatus) => void;
  /** Seeds a status fetched on start-up unless an event already brought a newer one. */
  seedStatus: (status: HistorySyncStatus) => void;
  openDialog: (accountId: string) => void;
  closeDialog: () => void;
  requestZaloSync: (accountId: string) => void;
}

export const useHistorySyncStore = create<HistorySyncState>((set) => ({
  statuses: {},
  dialogAccountId: null,
  zaloRequest: null,
  setStatus: (status) => set((state) => ({ statuses: { ...state.statuses, [status.accountId]: status } })),
  seedStatus: (status) => set((state) => (state.statuses[status.accountId]
    ? state
    : { statuses: { ...state.statuses, [status.accountId]: status } })),
  openDialog: (accountId) => set({ dialogAccountId: accountId }),
  closeDialog: () => set({ dialogAccountId: null }),
  requestZaloSync: (accountId) => set((state) => ({
    dialogAccountId: null,
    zaloRequest: { accountId, seq: (state.zaloRequest?.seq ?? 0) + 1 },
  })),
}));

/** The dialog shows this account: its run reports there, not in a toast. */
export function isHistoryDialogShowing(accountId: string): boolean {
  return useHistorySyncStore.getState().dialogAccountId === accountId;
}
