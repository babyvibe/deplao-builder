/**
 * Account list order by activity. With more than ACCOUNT_BUMP_MIN_ACCOUNTS accounts, the account that just received a
 * new incoming message moves to the top of the shared account list (full panel, rail, Dashboard, Ctrl+Tab switcher), so
 * a message on an account far down the list is not missed.
 *
 * Pure rules only (no store, no IPC): bumpAccountOnMessage wires them to the stores, the message hooks call that.
 *
 * Only a real new message from someone else moves an account: not my own message, not history / catch-up / silent
 * imports, not system or deleted lines, not a conversation that is muted, in "Khác" or hidden (the same set the
 * notification sound skips), not a conversation already on screen in the window in use.
 */
import { isFreshForNotify } from '@/lib/chat/notifications/inAppNotify';

/** The list reorders itself only when it has MORE accounts than this. */
export const ACCOUNT_BUMP_MIN_ACCOUNTS = 5;

/** Message types that are not a message from a person. */
const NOT_A_MESSAGE = new Set(['system', 'deleted']);

export interface AccountBumpCheck {
  /** The setting (Cài đặt → Hội thoại → Danh sách tài khoản). */
  enabled: boolean;
  /** Account that received the message, same id as in the account list. */
  accountId: string;
  /** Ids of the accounts in the list, in display order (employee / simulation filter already applied). */
  visibleAccountIds: readonly string[];
  isSelf?: boolean;
  /** History import, catch-up sync, anything flagged silent. */
  silent?: boolean;
  /** The conversation is open on screen in the window in use: the message is seen already. */
  onScreen?: boolean;
  muted?: boolean;
  inOthers?: boolean;
  /** Hidden conversation (PIN code). */
  hidden?: boolean;
  msgType?: string | null;
  /** Time of the message (ms). Missing = new. */
  timestamp?: number | null;
  /** An account card is being dragged: the list must not move under the pointer. */
  dragging?: boolean;
  /** The Ctrl+Tab switcher is open: it picks an account by its position in the list. */
  switcherOpen?: boolean;
  now?: number;
}

export function shouldBumpAccount(check: AccountBumpCheck): boolean {
  if (!check.enabled) return false;
  if (check.dragging || check.switcherOpen) return false;
  if (check.isSelf || check.silent || check.onScreen) return false;
  if (check.muted || check.inOthers || check.hidden) return false;
  if (NOT_A_MESSAGE.has(String(check.msgType ?? ''))) return false;
  if (!isFreshForNotify(check.timestamp, check.now)) return false;
  const ids = check.visibleAccountIds;
  if (ids.length <= ACCOUNT_BUMP_MIN_ACCOUNTS) return false;
  // -1: not in the list (another workspace, filtered out), 0: already first
  return ids.indexOf(check.accountId) > 0;
}

/**
 * The account moved to the front, the rest keep their order. Returns the SAME array when the account is missing or
 * already first, so a store update can be skipped.
 */
export function moveAccountToFront<T extends { zalo_id: string }>(accounts: T[], accountId: string): T[] {
  const index = accounts.findIndex((a) => a.zalo_id === accountId);
  if (index <= 0) return accounts;
  const next = accounts.slice();
  const [moved] = next.splice(index, 1);
  next.unshift(moved);
  return next;
}

// ─── Drag flag ──────────────────────────────────────────────────────────────
// Set by every place that lets the user drag an account card (panel, rail, Dashboard) while a drag is going on.

/** A dragend that never fires (the card was re-rendered away) must not block the reorder for good. */
const DRAG_STALE_MS = 60_000;
let dragStartedAt = 0;

export function beginAccountDrag(now: number = Date.now()): void {
  dragStartedAt = now;
}

export function endAccountDrag(): void {
  dragStartedAt = 0;
}

export function isAccountDragging(now: number = Date.now()): boolean {
  return dragStartedAt > 0 && now - dragStartedAt < DRAG_STALE_MS;
}
