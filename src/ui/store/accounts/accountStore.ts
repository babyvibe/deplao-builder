import { create } from 'zustand';
import type { Channel } from '@/../configs/channels/channelConfig';
import { CHANNEL } from '@/lib/channels/channelHelper';

export interface AccountInfo {
  display_name: string | undefined;
  zalo_id: string;
  full_name: string;
  avatar_url: string;
  phone?: string;
  /** 1 = Zalo Business account (paid), 0 = personal account */
  is_business?: number;
  imei: string;
  user_agent: string;
  cookies: string;
  is_active: number;
  created_at: string;
  isOnline?: boolean;
  isConnected?: boolean;
  listenerActive?: boolean;
  channel?: Channel;
  facebook_id?: string;
  proxy_id?: number | null;
  username?: string; // @username telegram
  /** Zalo: ID of Zalo's built-in "My Documents" conversation (loginInfo.send2me_id), not zalo_id */
  send2me_id?: string;
}

interface AccountStore {
  accounts: AccountInfo[];
  activeAccountId: string | null;
  setAccounts: (accounts: AccountInfo[]) => void;
  addAccount: (account: AccountInfo) => void;
  removeAccount: (zaloId: string) => void;
  updateAccountStatus: (zaloId: string, isOnline: boolean, isConnected: boolean) => void;
  updateListenerActive: (zaloId: string, active: boolean) => void;
  updateAccount: (zaloId: string, fields: Partial<AccountInfo>) => void;
  setActiveAccount: (zaloId: string | null) => void;
  getActiveAccount: () => AccountInfo | undefined;
  reorderAccounts: (fromIndex: number, toIndex: number) => void;
  /** Get all accounts filtered by channel */
  getAccountsByChannel: (channel: Channel | 'all') => AccountInfo[];
}

/** True when the account is missing or already has every given value (the update would change nothing). */
export function accountUnchanged(accounts: AccountInfo[], zaloId: string, fields: Partial<AccountInfo>): boolean {
  const account = accounts.find((a) => a.zalo_id === zaloId);
  if (!account) return true;
  return Object.keys(fields).every((key) => Object.is((account as any)[key], (fields as any)[key]));
}

export const useAccountStore = create<AccountStore>((set, get) => ({
  accounts: [],
  activeAccountId: null,

  setAccounts: (accounts) => {
    // Avoid no-op updates that cause infinite render loops
    const current = get().accounts;
    if (current === accounts) return;
    if (current.length === 0 && accounts.length === 0) return;
    // Deep-ish compare: skip if same zalo_ids in same order AND key fields match
    if (
      current.length === accounts.length &&
      current.every((a, i) => {
        const b = accounts[i];
        return a.zalo_id === b?.zalo_id
          && a.full_name === b?.full_name
          && a.avatar_url === b?.avatar_url
          && a.phone === b?.phone
          && a.is_active === b?.is_active
          && a.isOnline === b?.isOnline
          && a.isConnected === b?.isConnected
          && a.listenerActive === b?.listenerActive
          && a.channel === b?.channel
          // proxy changed / removed in Settings → reloading the list must show the new proxy
          && (a.proxy_id ?? null) === (b?.proxy_id ?? null);
      })
    ) {
      // The list did not change, but still make sure there is an active account if one is missing.
      const cur = get().activeAccountId;
      if ((!cur || !current.some(a => a.zalo_id === cur)) && accounts.length > 0) {
        set({ activeAccountId: accounts[0].zalo_id });
      }
      return;
    }
    // Auto-select the first account as active if there is none, or the old active one no longer exists.
    // Many account load paths (workspace switch, employee snapshot, reconnect) do not set active by themselves
    // → without this step, CRM / labels / campaigns receive activeAccountId=null at startup.
    const curActive = get().activeAccountId;
    const stillValid = curActive && accounts.some(a => a.zalo_id === curActive);
    set({
      accounts,
      ...(stillValid ? {} : { activeAccountId: accounts.length > 0 ? accounts[0].zalo_id : null }),
    });
  },

  addAccount: (account) =>
    set((state) => ({
      accounts: state.accounts.some((a) => a.zalo_id === account.zalo_id)
        ? state.accounts.map((a) => (a.zalo_id === account.zalo_id ? { ...a, ...account } : a))
        : [...state.accounts, account],
    })),

  removeAccount: (zaloId) =>
    set((state) => ({
      accounts: state.accounts.filter((a) => a.zalo_id !== zaloId),
      activeAccountId: state.activeAccountId === zaloId ? null : state.activeAccountId,
    })),

  // No-op when nothing changes: the health check reports every account as connected every minute, and a new `accounts`
  // array re-renders every subscriber (the app root, the conversation list, the chat window…).
  updateAccountStatus: (zaloId, isOnline, isConnected) =>
    set((state) => (accountUnchanged(state.accounts, zaloId, { isOnline, isConnected }) ? state : {
      accounts: state.accounts.map((a) =>
        a.zalo_id === zaloId ? { ...a, isOnline, isConnected } : a
      ),
    })),

  updateListenerActive: (zaloId, active) =>
    set((state) => (accountUnchanged(state.accounts, zaloId, { listenerActive: active }) ? state : {
      accounts: state.accounts.map((a) =>
        a.zalo_id === zaloId ? { ...a, listenerActive: active } : a
      ),
    })),

  updateAccount: (zaloId, fields) =>
    set((state) => (accountUnchanged(state.accounts, zaloId, fields) ? state : {
      accounts: state.accounts.map((a) =>
        a.zalo_id === zaloId ? { ...a, ...fields } : a
      ),
    })),

  setActiveAccount: (zaloId) => set({ activeAccountId: zaloId }),

  getActiveAccount: () => {
    const { accounts, activeAccountId } = get();
    return accounts.find((a) => a.zalo_id === activeAccountId);
  },

  reorderAccounts: (fromIndex, toIndex) =>
    set((state) => {
      const arr = [...state.accounts];
      const [moved] = arr.splice(fromIndex, 1);
      arr.splice(toIndex, 0, moved);
      return { accounts: arr };
    }),

  getAccountsByChannel: (channel) => {
    const { accounts } = get();
    if (channel === 'all') return accounts;
    return accounts.filter((a) => (a.channel || CHANNEL.ZALO) === channel);
  },
}));
