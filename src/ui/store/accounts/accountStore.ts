import { create } from 'zustand';
import { isKnownChannel, type Channel } from '@/../configs/channels/channelConfig';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { moveAccountToFront } from '@/lib/accounts/accountBump';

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
  /** Put one account first in the list (a new message arrived). No update when it is missing or already first. */
  moveAccountToFront: (zaloId: string) => void;
  /** Get all accounts filtered by channel */
  getAccountsByChannel: (channel: Channel | 'all') => AccountInfo[];
}

/** No channel = an old Zalo account; a channel this version does not know comes from a newer Deplao. */
const usableAccount = (account: AccountInfo): boolean => !account.channel || isKnownChannel(account.channel);

/**
 * Leaves out the accounts of channels this version does not know (added by a newer Deplao on the same data folder): every
 * channel lookup on them (colour, label, capabilities, adapter) fails and took the whole window down. Same array back when
 * nothing is left out.
 */
export function usableAccounts(accounts: AccountInfo[]): AccountInfo[] {
  if (accounts.every(usableAccount)) return accounts;
  const skipped = accounts.filter((a) => !usableAccount(a)).map((a) => a.channel);
  console.warn(`[accounts] Bỏ qua ${skipped.length} tài khoản của kênh bản này chưa hỗ trợ: ${[...new Set(skipped)].join(', ')}`);
  return accounts.filter(usableAccount);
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

  setAccounts: (incoming) => {
    const accounts = usableAccounts(incoming);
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
    set((state) => (!usableAccount(account) ? state : {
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

  moveAccountToFront: (zaloId) =>
    set((state) => {
      const accounts = moveAccountToFront(state.accounts, zaloId);
      return accounts === state.accounts ? state : { accounts };
    }),

  getAccountsByChannel: (channel) => {
    const { accounts } = get();
    if (channel === 'all') return accounts;
    return accounts.filter((a) => (a.channel || CHANNEL.ZALO) === channel);
  },
}));
