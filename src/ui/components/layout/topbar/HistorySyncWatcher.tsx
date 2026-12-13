/**
 * Progress of "Tải tin nhắn cũ" for every channel other than Zalo, always mounted in the top bar for Boss: Facebook
 * (`event:fbHistorySync`, also its automatic catch-up of missed messages) and personal Telegram, Instagram, WhatsApp
 * (`event:historySync`). Keeps the last status per account in useHistorySyncStore (button + dialog), shows saved pages in
 * the open conversation, reloads the conversation list and the taskbar badge when a run ends, and reports the end in a
 * toast unless the dialog shows that account. Renders nothing.
 */
import { useEffect, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import ipc from '@/lib/ipc';
import { reloadNewestPage } from '@/lib/chat/realtime/messagesSyncedReload';
import { getHistorySyncStatus } from '@/lib/chat/history/historySyncApi';
import {
  HISTORY_LIVE_RELOAD_MS, historyChannelOfAccount, openThreadOf, reloadAfterHistorySync,
} from '@/lib/chat/history/historySyncUi';
import { useAppStore } from '@/store/app/appStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import { isHistoryDialogShowing, useHistorySyncStore } from '@/store/chat/historySyncStore';
import {
  HISTORY_SYNC_EVENT, isHistorySyncActive, type HistorySyncChannel, type HistorySyncStatus,
} from '../../../../shared/chat/historySync';
import { FB_HISTORY_SYNC_EVENT, type FbHistorySyncStatus } from '../../../../shared/facebook/facebookHistorySync';
import { getChannelLabel } from '../../../../configs/channels/channelConfig';
import { tr, appLocale } from '../../../../shared/i18n';

const fmt = (n: number) => (Number(n) || 0).toLocaleString(appLocale());

export default function HistorySyncWatcher(): null {
  const showNotification = useAppStore(s => s.showNotification);
  // "id:channel" of every account with a history download, to fetch runs already going (app reloaded mid-run)
  const syncableKey = useAccountStore(useShallow(s => s.accounts
    .map(a => { const channel = historyChannelOfAccount(a); return channel ? `${a.zalo_id}:${channel}` : ''; })
    .filter(Boolean)
    .join('|')));
  const syncable = useMemo(
    () => (syncableKey ? syncableKey.split('|').map(entry => {
      const at = entry.lastIndexOf(':');
      return { accountId: entry.slice(0, at), channel: entry.slice(at + 1) as HistorySyncChannel };
    }) : []),
    [syncableKey],
  );

  useEffect(() => {
    let cancelled = false;
    for (const { accountId, channel } of syncable) {
      getHistorySyncStatus(channel, accountId)
        .then(res => { if (!cancelled && res?.status) useHistorySyncStore.getState().seedStatus(res.status); })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [syncable]);

  useEffect(() => {
    if (!ipc.on) return;
    const savedSoFar = new Map<string, number>();
    const liveTimers = new Map<string, number>();
    const reloadOpenSoon = (accountId: string, threadId: string) => {
      if (liveTimers.has(accountId)) return;
      liveTimers.set(accountId, window.setTimeout(() => {
        liveTimers.delete(accountId);
        if (openThreadOf(accountId) === threadId) void reloadNewestPage(accountId, threadId).catch(() => {});
      }, HISTORY_LIVE_RELOAD_MS));
    };

    const handle = (data: HistorySyncStatus) => {
      const accountId = data.accountId;
      useHistorySyncStore.getState().setStatus(data);
      const catchUp = data.kind === 'catchup';
      const savedBefore = savedSoFar.get(accountId) ?? 0;
      savedSoFar.set(accountId, isHistorySyncActive(data) ? data.messagesSaved : 0);
      const ended = data.stage === 'completed' || data.stage === 'cancelled' || data.stage === 'failed';
      if (ended) {
        const pending = liveTimers.get(accountId);
        if (pending) window.clearTimeout(pending);
        liveTimers.delete(accountId);
        if (data.stage !== 'failed' || data.messagesSaved > 0) void reloadAfterHistorySync(accountId);
      }
      // The dialog showing this account reports the result itself
      const quiet = isHistoryDialogShowing(accountId);
      const label = getChannelLabel(data.channel);
      if (data.stage === 'completed') {
        if (!quiet && (!catchUp || data.messagesSaved > 0)) {
          showNotification(catchUp
            ? tr('Đã tải {{v1}} tin nhắn Facebook bị lỡ', { v1: fmt(data.messagesSaved) })
            : `${label}: ${data.message || tr('Đã tải xong tin nhắn cũ')}`, 'success');
        }
      } else if (data.stage === 'failed') {
        // A catch-up tries again by itself: no error for something the user did not start
        if (!quiet && !catchUp) showNotification(`${label}: ${data.error || tr('Tải tin nhắn cũ thất bại')}`, 'error');
      } else if (data.messagesSaved > savedBefore && data.lastSavedThreadId && data.lastSavedThreadId === openThreadOf(accountId)) {
        reloadOpenSoon(accountId, data.lastSavedThreadId);
      }
    };

    const offFacebook = ipc.on(FB_HISTORY_SYNC_EVENT, (data: FbHistorySyncStatus) => {
      if (data?.accountId) handle({ ...data, channel: 'facebook' });
    });
    const offOthers = ipc.on(HISTORY_SYNC_EVENT, (data: HistorySyncStatus) => {
      if (data?.accountId && data.channel) handle(data);
    });
    return () => {
      if (typeof offFacebook === 'function') offFacebook();
      if (typeof offOthers === 'function') offOthers();
      for (const timer of liveTimers.values()) window.clearTimeout(timer);
      liveTimers.clear();
    };
  }, [showNotification]);

  return null;
}
