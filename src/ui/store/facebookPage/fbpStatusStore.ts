/**
 * What the screens know about the line of each Facebook Page: its last state (with the reason in words), the Messenger account that
 * opens it, and the loading behind the scenes. Filled by hooks/facebookPage/useFacebookPageEvents, kept in memory only.
 */
import { create } from 'zustand';
import type { FbpSyncProgress } from '../../../models/facebookPage';
import type { FbpStatusEntry } from '@/lib/facebookPage/fbpIpc';

interface FbpStatusStore {
  status: Record<string, FbpStatusEntry>;
  progress: Record<string, FbpSyncProgress>;
  /** An event does not name the Messenger account: the one already known stays. */
  setStatus: (accountId: string, entry: FbpStatusEntry) => void;
  setProgress: (accountId: string, progress: FbpSyncProgress) => void;
}

export const useFbpStatusStore = create<FbpStatusStore>((set) => ({
  status: {},
  progress: {},
  setStatus: (accountId, entry) => set((s) => ({
    status: { ...s.status, [accountId]: { ...entry, hostAccountId: entry.hostAccountId ?? s.status[accountId]?.hostAccountId } },
  })),
  setProgress: (accountId, progress) => set((s) => ({ progress: { ...s.progress, [accountId]: progress } })),
}));
