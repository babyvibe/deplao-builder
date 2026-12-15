/**
 * Ctrl+Tab account switcher (appStore actions + AccountSwitcherOverlay). Merged mode: "Tất cả tài khoản" first, then the
 * merged accounts, the same list as the account panel; picking one filters the conversations to that page. Otherwise every
 * account, and picking one opens it.
 */
import { mergedModeAccounts, type AccountPanelState } from './accountPanelModel';

export type AccountSwitcherState = AccountPanelState;

/** The accounts on the cards, in list order. */
export function switcherAccounts<T extends { zalo_id: string }>(
  accounts: readonly T[],
  state: Pick<AccountSwitcherState, 'mergedInboxMode' | 'mergedInboxAccounts'>,
): T[] {
  return mergedModeAccounts(accounts, state);
}

/** Number of cards: merged mode adds "Tất cả tài khoản" in front. */
export function switcherItemCount(accountCount: number, mergedInboxMode: boolean): number {
  return mergedInboxMode ? accountCount + 1 : accountCount;
}

/** The account of a card. Null for "Tất cả tài khoản" (merged mode, card 0) and outside the list. */
export function switcherAccountAt<T>(list: readonly T[], mergedInboxMode: boolean, index: number): T | null {
  return (mergedInboxMode ? list[index - 1] : list[index]) ?? null;
}

/**
 * The card selected when the switcher opens: what is shown now. Merged mode: the page the conversations are filtered to,
 * "Tất cả tài khoản" when none (not the account of the open conversation). Otherwise the active account.
 */
export function switcherStartIndex(list: readonly { zalo_id: string }[], state: AccountSwitcherState): number {
  if (state.mergedInboxMode) {
    const filter = state.mergedInboxFilterAccount;
    const index = filter ? list.findIndex((account) => account.zalo_id === filter) : -1;
    return index < 0 ? 0 : index + 1;
  }
  const index = list.findIndex((account) => account.zalo_id === state.activeAccountId);
  return index < 0 ? 0 : index;
}

/** Tab / Shift+Tab: the next or previous card, wrapping around. 0 when there is no card. */
export function switcherStep(index: number, count: number, step: 1 | -1): number {
  if (count <= 0) return 0;
  return (((index + step) % count) + count) % count;
}
