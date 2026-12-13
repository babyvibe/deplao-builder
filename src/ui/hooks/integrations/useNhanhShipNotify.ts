/**
 * Ship Nhanh notifications: listens to the `nhanhship:notify` window event (dispatched by useNhanhShipEvents with the
 * ShipChangeEvent) and shows an in-app card or an OS notification, following the per-machine switches.
 *
 * - The conversation is open on screen → nothing (the order detail is right there).
 * - The window is hidden → an OS notification (browser Notification, click opens the conversation).
 * - Catch-up events are collected and shown once, a little after the app settles, as one "N đơn đổi trạng thái khi bạn vắng".
 * - The token reminder also waits for the app to settle, once per milestone (30 and 7 days).
 *
 * Mounted once in App.tsx.
 */
import { useEffect } from 'react';
import { onUiSettled } from '@/lib/app/startupSettled';
import { showDesktopNotification } from '@/lib/notifications/NotificationService';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore } from '@/store/chat/chatStore';
import { useInAppNotifyStore } from '@/store/chat/inAppNotifyStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import {
  countCatchUpChanges, readShipNotifyPrefs, readTokenReminderState, shipCatchUpMessage,
  shipNotifyForEvent, shipTokenReminder, writeTokenReminderState, type ShipNotifyMessage,
} from '@/lib/integrations/nhanhship/notify';
import type { ShipChangeEvent } from '../../../shared/integrations/nhanhship/types';
import { tr } from '../../../shared/i18n';

/** Catch-up card / token reminder: give the app a moment after it settled before adding a card. */
const SETTLE_DELAY_MS = 1_500;
const NOTIFY_BRAND = 'Ship Nhanh';

interface ResolvedConversation {
  threadId: string;
  threadType: 0 | 1;
  name: string;
}

/** Conversation of an event: from the event's local part, else from the cached order. */
function resolveConversation(message: ShipNotifyMessage): ResolvedConversation | null {
  const order = message.appOrderId ? useNhanhShipStore.getState().orders[message.appOrderId] : undefined;
  const threadId = String(message.threadId ?? order?.local?.threadId ?? '');
  if (!threadId) return null;
  const threadType: 0 | 1 = Number(message.threadType ?? order?.local?.threadType ?? 0) === 1 ? 1 : 0;
  const contacts = useChatStore.getState().contacts[message.accountId] || [];
  const contact = contacts.find((item) => String(item.contact_id) === threadId);
  const name = order?.local?.customerName
    || order?.local?.receiver?.name
    || contact?.alias
    || contact?.display_name
    || message.orderCode
    || tr('Khách hàng');
  return { threadId, threadType, name };
}

/** The conversation is the one on screen (chat page, right account, right thread). */
function isConversationOnScreen(accountId: string, threadId: string): boolean {
  const app = useAppStore.getState();
  const account = useAccountStore.getState();
  const chat = useChatStore.getState();
  return app.view === 'chat'
    && account.activeAccountId === accountId
    && String(chat.activeThreadId || '') === String(threadId);
}

/** In-app card of one conversation, or the global toast when the order has no conversation. */
function showInApp(message: ShipNotifyMessage): void {
  const conversation = resolveConversation(message);
  if (conversation) {
    if (isConversationOnScreen(message.accountId, conversation.threadId)) return;
    useInAppNotifyStore.getState().push({
      accountId: message.accountId,
      threadId: conversation.threadId,
      threadType: conversation.threadType,
      msgId: `ship:${message.appOrderId || message.orderCode || ''}:${message.kind}`,
      conversation: conversation.name,
      text: message.body,
    });
    return;
  }
  useAppStore.getState().showNotification(message.body, message.tone);
}

function showOs(message: ShipNotifyMessage): void {
  const conversation = resolveConversation(message);
  showDesktopNotification(
    NOTIFY_BRAND,
    message.body,
    undefined,
    conversation ? { zaloId: message.accountId, threadId: conversation.threadId, threadType: conversation.threadType } : undefined,
  );
}

function deliver(message: ShipNotifyMessage): void {
  const prefs = readShipNotifyPrefs();
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (hidden) {
    if (prefs.os) showOs(message);
    return;
  }
  if (prefs.toast) showInApp(message);
}

export function useNhanhShipNotify(): void {
  useEffect(() => {
    let catchUpIds = new Set<string>();
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    let tokenCheckTimer: ReturnType<typeof setTimeout> | null = null;

    const flushCatchUp = () => {
      flushTimer = null;
      if (!settled) return;
      const count = catchUpIds.size;
      catchUpIds = new Set();
      const body = shipCatchUpMessage(count);
      if (!body) return;
      if (!readShipNotifyPrefs().toast) return;
      useAppStore.getState().showNotification(body, 'info');
    };

    const collectCatchUp = (evt: ShipChangeEvent) => {
      if (!evt.catchUp || evt.kind !== 'order' || !evt.appOrderId) return;
      if (countCatchUpChanges([evt]) === 0) return;
      catchUpIds.add(String(evt.appOrderId));
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = setTimeout(flushCatchUp, SETTLE_DELAY_MS);
    };

    const checkToken = () => {
      tokenCheckTimer = null;
      const state = useNhanhShipStore.getState().state;
      if (!state || state.status !== 'connected') return;
      const reminder = shipTokenReminder(state.daysLeft, state.tokenExpiredAt, readTokenReminderState());
      if (!reminder) return;
      writeTokenReminderState(reminder.next);
      if (!readShipNotifyPrefs().toast) return;
      useAppStore.getState().showNotification(reminder.body, 'warning');
    };

    const scheduleTokenCheck = () => {
      if (!settled || tokenCheckTimer) return;
      tokenCheckTimer = setTimeout(checkToken, SETTLE_DELAY_MS);
    };

    const onNotify = (event: Event) => {
      const evt = (event as CustomEvent<ShipChangeEvent>).detail;
      if (!evt) return;
      if (evt.catchUp) {
        collectCatchUp(evt);
        return;
      }
      const message = shipNotifyForEvent(evt);
      if (message) deliver(message);
    };

    window.addEventListener('nhanhship:notify', onNotify as EventListener);

    // A new connection state: the token may have crossed a milestone (or a reconnect reset the list).
    const unsubscribe = useNhanhShipStore.subscribe((state, prev) => {
      if (state.state !== prev.state) scheduleTokenCheck();
    });

    // Catch-up cards and the token reminder wait until the app has settled (same idea as the Zalo "sync from phone" reminder).
    onUiSettled(() => {
      settled = true;
      scheduleTokenCheck();
      if (catchUpIds.size) {
        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = setTimeout(flushCatchUp, SETTLE_DELAY_MS);
      }
    });

    return () => {
      window.removeEventListener('nhanhship:notify', onNotify as EventListener);
      unsubscribe();
      if (flushTimer) clearTimeout(flushTimer);
      if (tokenCheckTimer) clearTimeout(tokenCheckTimer);
    };
  }, []);
}
