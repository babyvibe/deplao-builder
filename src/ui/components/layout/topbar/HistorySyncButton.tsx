/**
 * The top bar's single "Tải tin nhắn cũ" button, for every channel; what it opens depends on the account:
 *  - Zalo: "Đồng bộ tin nhắn từ điện thoại" (MobileSyncButton owns that flow and draws this button through renderButton);
 *  - Facebook, Facebook Page, personal Telegram, Instagram, WhatsApp: HistorySyncDialog (download a time range);
 *  - Telegram bots have no history: no button for them alone.
 * The account comes from the view (the open account, or the merged inbox's filter / open / first account). A Zalo account
 * that missed messages while offline turns the button red (it opens the Zalo sync, with the reminder card under it); a run
 * in progress makes a dot pulse and the button opens that run. Both dialogs list every account, so the other kind is one
 * pick away.
 */
import React, { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { historyChannelOfAccount, isSyncableAccount } from '@/lib/chat/history/historySyncUi';
import { isZalo } from '@/lib/channels/channelHelper';
import { useAppStore } from '@/store/app/appStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useHistorySyncStore } from '@/store/chat/historySyncStore';
import { HistoryIcon } from '@/components/common/icons';
import MobileSyncButton, { type ZaloSyncButtonState } from './MobileSyncButton';
import HistorySyncDialog from './HistorySyncDialog';
import { isHistorySyncActive } from '../../../../shared/chat/historySync';
import { tr } from '../../../../shared/i18n';

export default function HistorySyncButton() {
  const { mergedInboxMode, mergedInboxAccounts, mergedInboxFilterAccount } = useAppStore(useShallow(s => ({
    mergedInboxMode: s.mergedInboxMode, mergedInboxAccounts: s.mergedInboxAccounts, mergedInboxFilterAccount: s.mergedInboxFilterAccount,
  })));
  const { activeAccountId, accounts } = useAccountStore(useShallow(s => ({ activeAccountId: s.activeAccountId, accounts: s.accounts })));
  const { statuses, dialogAccountId, openDialog, closeDialog, requestZaloSync } = useHistorySyncStore(useShallow(s => ({
    statuses: s.statuses, dialogAccountId: s.dialogAccountId, openDialog: s.openDialog, closeDialog: s.closeDialog,
    requestZaloSync: s.requestZaloSync,
  })));

  const syncableAccounts = useMemo(() => accounts.filter(isSyncableAccount), [accounts]);
  // Accounts of this view: the open account, or the accounts of the merged inbox
  const viewAccounts = useMemo(() => {
    if (!mergedInboxMode) return syncableAccounts.filter(a => a.zalo_id === activeAccountId);
    const merged = new Set(mergedInboxAccounts);
    return syncableAccounts.filter(a => merged.size === 0 || merged.has(a.zalo_id));
  }, [mergedInboxMode, mergedInboxAccounts, syncableAccounts, activeAccountId]);
  const focusAccount = mergedInboxMode
    ? viewAccounts.find(a => a.zalo_id === mergedInboxFilterAccount) ?? viewAccounts.find(a => a.zalo_id === activeAccountId) ?? viewAccounts[0]
    : viewAccounts[0];
  // A download / catch-up of another channel running in this view
  const otherRunning = viewAccounts.find(a => !!historyChannelOfAccount(a) && isHistorySyncActive(statuses[a.zalo_id]));
  const otherRunningStatus = otherRunning ? statuses[otherRunning.zalo_id] : undefined;

  const handlePick = (accountId: string) => {
    if (isZalo(accounts.find(a => a.zalo_id === accountId)?.channel)) requestZaloSync(accountId);
    else openDialog(accountId);
  };

  const renderButton = (zalo: ZaloSyncButtonState | null): React.ReactNode => {
    // Which flow the button opens: missed Zalo messages first, then a run in progress, then the account in view
    let action: (() => void) | null = null;
    let title = tr('Tải tin nhắn cũ');
    let tone: 'missed' | 'busy' | 'idle' = 'idle';
    let unseenDot = false;
    if (zalo?.missed) {
      action = () => zalo.openModal(zalo.targetId);
      title = zalo.title;
      tone = 'missed';
    } else if (zalo?.running) {
      action = () => zalo.openModal(zalo.targetId);
      title = zalo.title;
      tone = 'busy';
    } else if (otherRunning && otherRunningStatus) {
      action = () => openDialog(otherRunning.zalo_id);
      title = otherRunningStatus.kind === 'catchup'
        ? tr('Đang tự tải tin bị lỡ: {{v1}}', { v1: otherRunningStatus.message })
        : tr('Đang tải tin nhắn cũ: {{v1}}', { v1: otherRunningStatus.message });
      tone = 'busy';
    } else if (focusAccount && isZalo(focusAccount.channel) && zalo) {
      action = () => zalo.openModal(focusAccount.zalo_id);
      title = zalo.title;
      unseenDot = zalo.featureUnseen;
    } else if (focusAccount && historyChannelOfAccount(focusAccount)) {
      action = () => openDialog(focusAccount.zalo_id);
    } else if (zalo) {
      action = () => zalo.openModal(zalo.targetId);
      title = zalo.title;
      unseenDot = zalo.featureUnseen;
    }
    if (!action) return null;
    const open = !!zalo?.open || !!dialogAccountId;
    return (
      <button
        type="button"
        onClick={action}
        className={`relative w-9 h-9 flex items-center justify-center transition-colors ${
          open || tone === 'busy' ? 'text-blue-400 bg-muted'
            : tone === 'missed' ? 'text-red-400 hover:bg-muted'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'} press-sm`}
        title={title}
        aria-label={tr('Tải tin nhắn cũ')}
      >
        <HistoryIcon className="size-3.5" />
        {tone === 'busy'
          ? <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-blue-400 animate-pulse" />
          : unseenDot && <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-destructive pointer-events-none" />}
      </button>
    );
  };

  return (
    <>
      <MobileSyncButton renderButton={renderButton} />
      {dialogAccountId && (
        <HistorySyncDialog
          accountId={dialogAccountId}
          accounts={syncableAccounts}
          onAccountChange={handlePick}
          onClose={closeDialog}
        />
      )}
    </>
  );
}
