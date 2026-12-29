/**
 * Rules of the account list in full view (AccountPanel): which accounts it shows, which one is highlighted, what the quick
 * merge button merges, and drag-and-drop by id. Pure, so the panel and its tests share them.
 */
import { matchAccountSearch, type SearchableAccount } from './accountSearch';

export interface AccountPanelState {
  mergedInboxMode: boolean;
  mergedInboxAccounts: readonly string[];
  /** Merged mode: the page the conversation list is filtered to, null = all merged pages. */
  mergedInboxFilterAccount: string | null;
  activeAccountId: string | null;
}

/**
 * Merged mode lists only the merged accounts, in the order of the account list (the panel, the Ctrl+Tab switcher). A copy
 * of every account otherwise.
 */
export function mergedModeAccounts<T extends { zalo_id: string }>(
  accounts: readonly T[],
  state: Pick<AccountPanelState, 'mergedInboxMode' | 'mergedInboxAccounts'>,
): T[] {
  if (!state.mergedInboxMode) return [...accounts];
  const merged = new Set(state.mergedInboxAccounts);
  return accounts.filter((account) => merged.has(account.zalo_id));
}

/** Accounts in the list: in merged mode only the merged ones, in the order of the account list; then the search. */
export function panelAccounts<T extends SearchableAccount>(
  accounts: readonly T[],
  state: Pick<AccountPanelState, 'mergedInboxMode' | 'mergedInboxAccounts'>,
  query: string,
): T[] {
  return mergedModeAccounts(accounts, state).filter((account) => matchAccountSearch(account, query));
}

/**
 * The highlighted account. In merged mode it is the page the conversations are filtered to (none while all pages show,
 * the "Tất cả tài khoản" entry is highlighted then), not the account of the open conversation.
 */
export function isPanelAccountActive(accountId: string, state: AccountPanelState): boolean {
  return state.mergedInboxMode ? state.mergedInboxFilterAccount === accountId : state.activeAccountId === accountId;
}

/**
 * Accounts whose conversations are on screen, what a search covers: the page picked on the left in merged mode, every merged
 * page while none is picked, the open account outside merged mode. A picked page that is no longer merged is ignored.
 */
export function visibleAccountIds(state: AccountPanelState): string[] {
  const { mergedInboxMode, mergedInboxAccounts, mergedInboxFilterAccount, activeAccountId } = state;
  if (mergedInboxMode && mergedInboxAccounts.length > 0) {
    return mergedInboxFilterAccount && mergedInboxAccounts.includes(mergedInboxFilterAccount)
      ? [mergedInboxFilterAccount]
      : [...mergedInboxAccounts];
  }
  return activeAccountId ? [activeAccountId] : [];
}

/** Accounts the quick merge button merges: the ones listed (all, or the search results). Empty under 2: nothing to merge. */
export function quickMergeIds(listed: readonly { zalo_id: string }[]): string[] {
  const ids = [...new Set(listed.map((account) => account.zalo_id))];
  return ids.length >= 2 ? ids : [];
}

/** Clicking a page in merged mode filters the conversations to it; clicking it again shows every merged page. */
export function nextMergedFilter(current: string | null, clicked: string): string | null {
  return current === clicked ? null : clicked;
}

/** Conversations with unread messages over all merged pages (the "Tất cả tài khoản" entry). */
export function mergedUnreadTotal(accountIds: readonly string[], counts: Readonly<Record<string, number>>): number {
  let total = 0;
  for (const id of accountIds) total += counts[id] || 0;
  return total;
}

/**
 * Drag-and-drop in a list that hides accounts (search, merged mode, employee view): the store reorders its full list, so the
 * dragged and the target account are looked up there. Null when one is missing or both are the same.
 */
export function reorderIndexes(
  all: readonly { zalo_id: string }[],
  fromId: string,
  toId: string,
): { from: number; to: number } | null {
  if (fromId === toId) return null;
  const from = all.findIndex((account) => account.zalo_id === fromId);
  const to = all.findIndex((account) => account.zalo_id === toId);
  return from < 0 || to < 0 ? null : { from, to };
}
