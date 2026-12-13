/**
 * Moves the account that received a new message to the top of the account list (rules in accountBump.ts).
 *
 * Called once per incoming message by the two renderer entry points, after the message was counted as unread:
 * hooks/chat/useZaloEvents (event:message: Zalo, Telegram, WhatsApp, Instagram) and hooks/chat/useChatEvents
 * (fb:onMessage: Facebook). The list order is the shared one in useAccountStore, so every view follows.
 */
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { visibleAccountsNow } from '@/hooks/accounts/useVisibleAccounts';
import { isAccountDragging, shouldBumpAccount } from './accountBump';

export interface IncomingForBump {
  threadId: string;
  msgType?: string | null;
  /** Time of the message (ms). */
  timestamp?: number | null;
  /** History import / catch-up / flagged silent. */
  silent?: boolean;
  /** The conversation is open on screen in the window in use. */
  onScreen?: boolean;
}

/**
 * True when the account was moved. Never throws: a list reorder must not break message handling.
 * `accountId` is the id of the event: the account's `zalo_id`, or its `facebook_id` for Facebook (the list may use either).
 */
export function bumpAccountOnMessage(accountId: string, incoming: IncomingForBump): boolean {
  try {
    const app = useAppStore.getState();
    if (!app.accountAutoBump) return false;
    const visible = visibleAccountsNow();
    const target = visible.find((a) => a.zalo_id === accountId || a.facebook_id === accountId);
    if (!target) return false;
    const bump = shouldBumpAccount({
      enabled: true,
      accountId: target.zalo_id,
      visibleAccountIds: visible.map((a) => a.zalo_id),
      silent: incoming.silent,
      onScreen: incoming.onScreen,
      muted: app.isMuted(accountId, incoming.threadId),
      inOthers: app.isInOthers(accountId, incoming.threadId),
      hidden: app.isZaloHidden(accountId, incoming.threadId),
      msgType: incoming.msgType,
      timestamp: incoming.timestamp,
      dragging: isAccountDragging(),
      switcherOpen: app.accountSwitcherOpen,
    });
    if (!bump) return false;
    useAccountStore.getState().moveAccountToFront(target.zalo_id);
    return true;
  } catch {
    return false;
  }
}
