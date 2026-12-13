import React, { useState } from 'react';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore } from '@/store/chat/chatStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useVisibleAccounts } from '@/hooks/accounts/useVisibleAccounts';
import { useAccountUnreadCounts } from '@/hooks/accounts/useAccountUnreadCounts';
import ChannelBadge, { BADGE_RING_COLOR } from '../../common/avatars/ChannelBadge';
import { AccountAvatarImage } from '@/components/common/accounts/AccountAvatarImage';
import { AccountFallbackAvatar } from '@/components/common/accounts/AccountFallbackAvatar';
import { formatPhone } from '@/lib/contacts/phoneUtils';
import { FolderIcon } from '@/components/common/icons';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { beginAccountDrag, endAccountDrag } from '@/lib/accounts/accountBump';
import { unreadLabel } from '@/lib/accounts/accountUnread';
import { cn } from '@/lib/cn';
import { useFeatureSeen } from '@/lib/app/settingsSeenTabs';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Input } from '@/components/ui';

interface AccountPanelProps {
  onAddAccount: () => void;
}

export default function AccountPanel({ onAddAccount }: AccountPanelProps) {
  const { activeAccountId, setActiveAccount, reorderAccounts } = useAccountStore(useShallow(s => ({
    activeAccountId: s.activeAccountId, setActiveAccount: s.setActiveAccount,
    reorderAccounts: s.reorderAccounts,
  })));
  const visibleAccounts = useVisibleAccounts();
  const previewEmployeeId = useEmployeeStore(s => s.previewEmployeeId);
  const empMode = useEmployeeStore(s => s.mode);
  const isSimulating = empMode !== 'employee' && !!previewEmployeeId;
  // Red dot on "Thêm tài khoản" until the channel picker is opened (WhatsApp and Instagram are new)
  const newChannelsSeen = useFeatureSeen('newChannels');
  const accounts = visibleAccounts;
  const { view, setView, toggleSidebarExpanded, mergedInboxMode, mergedInboxFilterAccount, setMergedInboxFilter } = useAppStore(useShallow(s => ({
    view: s.view, setView: s.setView, toggleSidebarExpanded: s.toggleSidebarExpanded,
    mergedInboxMode: s.mergedInboxMode, mergedInboxFilterAccount: s.mergedInboxFilterAccount,
    setMergedInboxFilter: s.setMergedInboxFilter,
  })));
  const { activeThreadId, activeThreadType, saveAccountThread, setActiveThread } = useChatStore(useShallow(s => ({
    activeThreadId: s.activeThreadId, activeThreadType: s.activeThreadType,
    saveAccountThread: s.saveAccountThread, setActiveThread: s.setActiveThread,
  })));
  // Conversations with unread messages per account (same count as the rail)
  const unreadCounts = useAccountUnreadCounts();

  const [accountSearch, setAccountSearch] = useState('');
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const dragIndexRef = React.useRef<number | null>(null);

  const filteredAccounts = accountSearch
    ? accounts.filter(a =>
        (a.full_name || '').toLowerCase().includes(accountSearch.toLowerCase()) ||
        (a.phone || '').includes(accountSearch)
      )
    : accounts;

  const handleDragStart = (e: React.DragEvent, index: number) => {
    dragIndexRef.current = index;
    e.dataTransfer.effectAllowed = 'move';
    // The list must not jump under the pointer when a new message moves an account up
    beginAccountDrag();
  };
  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverIndex(index);
  };
  const handleDrop = (e: React.DragEvent, toIndex: number) => {
    e.preventDefault();
    const from = dragIndexRef.current;
    if (from !== null && from !== toIndex) reorderAccounts(from, toIndex);
    dragIndexRef.current = null;
    setDragOverIndex(null);
    endAccountDrag();
  };
  const handleDragEnd = () => {
    dragIndexRef.current = null;
    setDragOverIndex(null);
    endAccountDrag();
  };

  return (
    <div className="w-64 bg-background border-r border-border flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-3 h-11 border-b border-border/60 flex-shrink-0">
        <span className="text-xs font-semibold text-foreground/80 uppercase tracking-wider">
          {trx('Tài khoản <0>({{count}})</0>', { 0: <span className="font-bold" />, count: accounts.length })}
        </span>
      </div>

      {/* Search */}
      <div className="px-3 pt-2.5 pb-2 flex-shrink-0">
        <div className="relative">
          <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground pointer-events-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
          <Input controlSize="sm"
            value={accountSearch}
            onChange={(e) => setAccountSearch(e.target.value)}
            placeholder={tr('Tìm tài khoản...')}
            className="w-full pl-8 pr-7"
          />
          {accountSearch && (
            <button
              onClick={() => setAccountSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground/80"
            >
              <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* Account list: one raised card per account */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pb-3 pt-1">
        {filteredAccounts.map((account, index) => {
          const listenerDead = account.isConnected && account.listenerActive === false;
          const isDragOver = dragOverIndex === index;
          const isActive = activeAccountId === account.zalo_id;
          const unread = unreadCounts[account.zalo_id] || 0;

          return (
            <div
              key={account.zalo_id}
              draggable
              onDragStart={(e) => handleDragStart(e, index)}
              onDragOver={(e) => handleDragOver(e, index)}
              onDrop={(e) => handleDrop(e, index)}
              onDragEnd={handleDragEnd}
              className={cn('relative shrink-0 rounded-xl transition-[opacity,transform]', isDragOver && 'scale-[1.02] opacity-70')}
              style={{ cursor: 'grab' }}
            >
              <button
                onClick={() => {
                  if (mergedInboxMode) {
                    setMergedInboxFilter(
                      mergedInboxFilterAccount === account.zalo_id ? null : account.zalo_id
                    );
                  } else {
                    if (activeAccountId && activeThreadId) {
                      saveAccountThread(activeAccountId, activeThreadId, activeThreadType);
                    }
                    // Reset the thread first so ChatWindow clears the old view
                    setActiveThread(null);
                    setActiveAccount(account.zalo_id);
                    setView('chat');
                  }
                }}
                aria-current={isActive ? 'true' : undefined}
                // --badge-ring = the card colour under the avatar badges (the robot ring, the status dot)
                className={cn(
                  'press-lg relative flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left shadow-card',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isActive
                    ? 'border-primary/40 bg-selected [--badge-ring:var(--selected)]'
                    : 'border-border bg-card [--badge-ring:var(--card)] hover:border-border-strong hover:bg-muted hover:[--badge-ring:var(--muted)]',
                )}
              >
                {/* Avatar */}
                <div className="relative flex-shrink-0">
                  <div className="w-10 h-10 rounded-full overflow-hidden ring-1 ring-foreground/10">
                    <AccountAvatarImage account={account} alt={account.full_name} className="w-full h-full object-cover"
                      fallback={<AccountFallbackAvatar account={account} variant="letter" className="text-base" />} />
                  </div>
                  {/* Status indicator */}
                  {listenerDead ? (
                    <span className="absolute -top-0.5 -right-0.5 w-3 h-3 bg-red-500 rounded-full border-2" style={{ borderColor: BADGE_RING_COLOR }} title={tr('Listener chết')} />
                  ) : account.isConnected ? (
                    <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 bg-green-500 rounded-full border-2" style={{ borderColor: BADGE_RING_COLOR }} title={tr('Đã kết nối')} />
                  ) : (
                    <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 bg-accent rounded-full border-2" style={{ borderColor: BADGE_RING_COLOR }} title={tr('Chưa kết nối')} />
                  )}
                  {/* Channel badge */}
                  <div className="absolute -top-1 -left-1 z-10 pointer-events-none">
                    <ChannelBadge channel={(account.channel as any) || CHANNEL.ZALO} size="sm" />
                  </div>
                </div>

                {/* Name + phone */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="min-w-0 truncate text-13 font-medium text-foreground" title={account.full_name || account.zalo_id}>
                      {account.full_name || account.zalo_id}
                    </span>
                    {account.is_business ? (
                      <span className="shrink-0 text-9 leading-none" title="Zalo Business"><FolderIcon className="w-4 h-4" /></span>
                    ) : null}
                    {/* Conversations with unread messages, like the rail */}
                    {unread > 0 && (
                      <span
                        className="ml-auto flex h-[1.125rem] min-w-[1.125rem] shrink-0 items-center justify-center rounded-full bg-red-500 px-1.5 text-11 font-bold leading-none text-white tabular-nums"
                        title={tr('{{count}} hội thoại chưa đọc', { count: unread })}
                        aria-label={tr('{{count}} hội thoại chưa đọc', { count: unread })}
                      >
                        {unreadLabel(unread)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    {account.phone ? (
                      <span className="min-w-0 truncate text-11 text-muted-foreground">{formatPhone(account.phone)}</span>
                    ) : account.username ? (
                      <span className="min-w-0 truncate text-11 text-muted-foreground">@{account.username}</span>
                    ) : null}
                    {!account.isConnected && !listenerDead && (
                      <span className="shrink-0 text-10 font-medium text-destructive">{tr('Chưa kết nối')}</span>
                    )}
                    {listenerDead && (
                      <span className="shrink-0 text-10 font-medium text-destructive">{tr('⚠ Listener')}</span>
                    )}
                  </div>
                </div>
              </button>
            </div>
          );
        })}

        {/* Add account */}
        {empMode !== 'employee' && !isSimulating && (
          <button
            onClick={onAddAccount}
            className="press-lg flex w-full shrink-0 items-center gap-3 rounded-xl border border-dashed border-border-strong px-3 py-2.5 text-left text-muted-foreground hover:border-primary/50 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="flex size-10 shrink-0 items-center justify-center rounded-full border-2 border-dashed border-input">
              <svg width="0.75rem" height="0.75rem" viewBox="0 0 16 16" fill="currentColor">
                <path d="M8 2a.75.75 0 0 1 .75.75v4.5h4.5a.75.75 0 0 1 0 1.5h-4.5v4.5a.75.75 0 0 1-1.5 0v-4.5h-4.5a.75.75 0 0 1 0-1.5h4.5v-4.5A.75.75 0 0 1 8 2Z" />
              </svg>
            </div>
            <span className="text-13 font-medium">{tr('Thêm tài khoản')}</span>
            {!newChannelsSeen && <span aria-hidden className="ml-auto size-2 shrink-0 rounded-full bg-destructive" />}
          </button>
        )}
      </div>
    </div>
  );
}
