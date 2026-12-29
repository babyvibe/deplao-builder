/**
 * Account list of the full view, beside the conversation list. Two forms, saved on this machine: cards with name, phone
 * and status, or a column of avatars (the collapse button in the header). In merged mode it lists the merged accounts under
 * an "all accounts" entry and highlights the page the conversations are filtered to.
 */
import React, { useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAccountStore } from '@/store/accounts/accountStore';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore } from '@/store/chat/chatStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useVisibleAccounts } from '@/hooks/accounts/useVisibleAccounts';
import { useAccountUnreadCounts } from '@/hooks/accounts/useAccountUnreadCounts';
import ChannelBadge, { BADGE_RING_COLOR } from '../../common/avatars/ChannelBadge';
import { AccountAvatarImage } from '@/components/common/accounts/AccountAvatarImage';
import { AccountFallbackAvatar } from '@/components/common/accounts/AccountFallbackAvatar';
import { formatPhone } from '@/lib/contacts/phoneUtils';
import { AlertIcon, CloseIcon, FolderIcon, SearchIcon, UsersIcon } from '@/components/common/icons';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { beginAccountDrag, endAccountDrag } from '@/lib/accounts/accountBump';
import { unreadLabel } from '@/lib/accounts/accountUnread';
import {
  isPanelAccountActive, mergedUnreadTotal, nextMergedFilter, panelAccounts, quickMergeIds, reorderIndexes,
} from '@/lib/accounts/accountPanelModel';
import { cn } from '@/lib/cn';
import { RailScrollArea } from './RailScrollArea';
import { useFeatureSeen } from '@/lib/app/settingsSeenTabs';
import { tr } from '../../../../shared/i18n';
import { fbpPageId } from '../../../../shared/facebookPage/ids';
import { trx } from '@/lib/i18n/trx';
import { Input, Tooltip } from '@/components/ui';

interface AccountPanelProps {
  onAddAccount: () => void;
}

// Cards of the full list. --badge-ring = the card colour under the avatar badges (the robot ring, the status dot).
const CARD = 'press-lg relative flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const CARD_ACTIVE = 'border-primary/50 bg-sidebar-selected [--badge-ring:var(--sidebar-selected)]';
const CARD_IDLE = 'border-border bg-card [--badge-ring:var(--card)] hover:border-border-strong hover:bg-muted hover:[--badge-ring:var(--muted)]';
const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const HEADER_BUTTON = cn('press-sm flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground', FOCUS_RING);
const FIELD_BUTTON = cn('press-sm flex size-7 shrink-0 items-center justify-center rounded-md', FOCUS_RING);

/** « collapse, » expand. */
function ChevronsIcon({ direction }: { direction: 'left' | 'right' }) {
  return (
    <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {direction === 'left'
        ? <><path d="m11 17-5-5 5-5" /><path d="m18 17-5-5 5-5" /></>
        : <><path d="m6 17 5-5-5-5" /><path d="m13 17 5-5-5-5" /></>}
    </svg>
  );
}

function PlusIcon({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <path d="M8 2a.75.75 0 0 1 .75.75v4.5h4.5a.75.75 0 0 1 0 1.5h-4.5v4.5a.75.75 0 0 1-1.5 0v-4.5h-4.5a.75.75 0 0 1 0-1.5h4.5v-4.5A.75.75 0 0 1 8 2Z" />
    </svg>
  );
}

/** Conversations with unread messages, at the right of a card's name row (same count as the rail). */
function UnreadPill({ count }: { count: number }) {
  const label = tr('{{count}} hội thoại chưa đọc', { count });
  return (
    <span
      className="ml-auto flex h-[1.125rem] min-w-[1.125rem] shrink-0 items-center justify-center rounded-full bg-red-500 px-1.5 text-11 font-bold leading-none text-white tabular-nums"
      title={label}
      aria-label={label}
    >
      {unreadLabel(count)}
    </span>
  );
}

const secondaryLine = (account: AccountInfo): string => {
  if (account.phone) return formatPhone(account.phone);
  if (account.username) return `@${account.username}`;
  if (account.channel === CHANNEL.FACEBOOK_PAGE) return fbpPageId(account.zalo_id);
  return '';
};

export default function AccountPanel({ onAddAccount }: AccountPanelProps) {
  const { activeAccountId, setActiveAccount, reorderAccounts } = useAccountStore(useShallow(s => ({
    activeAccountId: s.activeAccountId, setActiveAccount: s.setActiveAccount,
    reorderAccounts: s.reorderAccounts,
  })));
  const accounts = useVisibleAccounts();
  const previewEmployeeId = useEmployeeStore(s => s.previewEmployeeId);
  const empMode = useEmployeeStore(s => s.mode);
  const isSimulating = empMode !== 'employee' && !!previewEmployeeId;
  const canAddAccount = empMode !== 'employee' && !isSimulating;
  // Red dot on "Thêm tài khoản" until the channel picker is opened (Facebook Page is new)
  const newChannelsSeen = useFeatureSeen('newChannels2');
  const {
    setView, compact, setCompact, mergedInboxMode, mergedInboxAccounts, mergedInboxFilterAccount,
    setMergedInboxFilter, enterMergedInbox, exitMergedInbox,
  } = useAppStore(useShallow(s => ({
    setView: s.setView, compact: s.accountPanelCompact, setCompact: s.setAccountPanelCompact,
    mergedInboxMode: s.mergedInboxMode, mergedInboxAccounts: s.mergedInboxAccounts,
    mergedInboxFilterAccount: s.mergedInboxFilterAccount, setMergedInboxFilter: s.setMergedInboxFilter,
    enterMergedInbox: s.enterMergedInbox, exitMergedInbox: s.exitMergedInbox,
  })));
  const { activeThreadId, activeThreadType, saveAccountThread, setActiveThread } = useChatStore(useShallow(s => ({
    activeThreadId: s.activeThreadId, activeThreadType: s.activeThreadType,
    saveAccountThread: s.saveAccountThread, setActiveThread: s.setActiveThread,
  })));
  // Conversations with unread messages per account (same count as the rail)
  const unreadCounts = useAccountUnreadCounts();

  const [query, setQuery] = useState('');
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const dragIdRef = useRef<string | null>(null);

  const panelState = { mergedInboxMode, mergedInboxAccounts, mergedInboxFilterAccount, activeAccountId };
  // The avatar column has no search box: a search typed in the card list does not hide accounts there
  const listed = panelAccounts(accounts, panelState, compact ? '' : query);
  const merged = mergedInboxMode ? panelAccounts(accounts, panelState, '') : [];
  const mergedUnread = mergedUnreadTotal(merged.map(a => a.zalo_id), unreadCounts);
  const allPagesActive = mergedInboxMode && mergedInboxFilterAccount === null;

  // Quick merge: the accounts listed now (all of them, or the search results). The same button leaves merged mode.
  const showMergeButton = mergedInboxMode || accounts.length >= 2;
  const mergeIds = quickMergeIds(listed);
  const mergeBlocked = !mergedInboxMode && mergeIds.length === 0;
  const mergeLabel = mergedInboxMode
    ? tr('Bỏ gộp tài khoản')
    : mergeBlocked
      ? tr('Cần ít nhất 2 tài khoản để gộp')
      : mergeIds.length === accounts.length
        ? tr('Gộp nhanh tất cả tài khoản')
        : tr('Gộp nhanh {{count}} tài khoản đang hiện', { count: mergeIds.length });
  const toggleMerge = () => {
    if (mergedInboxMode) exitMergedInbox();
    else if (!mergeBlocked) enterMergedInbox(mergeIds);
  };

  const selectAccount = (accountId: string) => {
    if (mergedInboxMode) {
      setMergedInboxFilter(nextMergedFilter(mergedInboxFilterAccount, accountId));
      return;
    }
    setView('chat');
    // The account already open keeps its conversation
    if (accountId === activeAccountId) return;
    if (activeAccountId && activeThreadId) {
      saveAccountThread(activeAccountId, activeThreadId, activeThreadType);
    }
    // Reset the thread first so ChatWindow clears the old view
    setActiveThread(null);
    setActiveAccount(accountId);
  };

  const finishDrag = () => {
    dragIdRef.current = null;
    setDragOverId(null);
    endAccountDrag();
  };
  const dragProps = (accountId: string) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      dragIdRef.current = accountId;
      e.dataTransfer.effectAllowed = 'move';
      // The list must not jump under the pointer when a new message moves an account up
      beginAccountDrag();
    },
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDragOverId(accountId);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      const fromId = dragIdRef.current;
      // The store orders its full list, this one may hide accounts (search, merged mode, employee view)
      const move = fromId ? reorderIndexes(useAccountStore.getState().accounts, fromId, accountId) : null;
      if (move) reorderAccounts(move.from, move.to);
      finishDrag();
    },
    onDragEnd: finishDrag,
    style: { cursor: 'grab' },
  });

  if (compact) {
    return (
      <div className="flex h-full w-16 shrink-0 flex-col overflow-hidden border-r border-border bg-sidebar [--badge-ring:var(--sidebar)]">
        <div className="flex h-11 shrink-0 items-center justify-center border-b border-border/60">
          <Tooltip content={tr('Mở rộng danh sách tài khoản')} side="right">
            <button type="button" onClick={() => setCompact(false)} aria-label={tr('Mở rộng danh sách tài khoản')} className={HEADER_BUTTON}>
              <ChevronsIcon direction="right" />
            </button>
          </Tooltip>
        </div>

        <RailScrollArea className="flex flex-col items-center gap-0.5 pb-2">
          {mergedInboxMode ? (
            // "Tất cả tài khoản" clears the page filter; the corner button leaves merged mode
            <div className={cn('relative flex w-full shrink-0 justify-center py-2.5', allPagesActive && 'bg-sidebar-selected [--badge-ring:var(--sidebar-selected)]')}>
              {allPagesActive && <span aria-hidden className="pointer-events-none absolute bottom-0 left-0 top-0 w-[0.1875rem] bg-primary" />}
              <div className="relative flex shrink-0">
                <Tooltip content={tr('Tất cả tài khoản')} side="right">
                  <button
                    type="button"
                    onClick={() => setMergedInboxFilter(null)}
                    aria-label={tr('Tất cả tài khoản')}
                    aria-current={allPagesActive ? 'true' : undefined}
                    className={cn(
                      'press-sm flex size-10 items-center justify-center rounded-full border transition-colors', FOCUS_RING,
                      allPagesActive
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border-strong bg-muted/60 text-muted-foreground hover:border-primary/50 hover:bg-muted hover:text-foreground',
                    )}
                  >
                    <UsersIcon className="size-5" />
                  </button>
                </Tooltip>
                <Tooltip content={tr('Bỏ gộp tài khoản')} side="right" wrapperClassName="absolute -right-2 -top-1.5 z-10">
                  <button
                    type="button"
                    onClick={exitMergedInbox}
                    aria-label={tr('Bỏ gộp tài khoản')}
                    className={cn('press-sm flex size-5 items-center justify-center rounded-full border border-border-strong bg-card text-muted-foreground shadow-sm hover:text-foreground', FOCUS_RING)}
                  >
                    <CloseIcon className="size-3" />
                  </button>
                </Tooltip>
              </div>
            </div>
          ) : showMergeButton ? (
            <div className="flex w-full shrink-0 justify-center py-1.5">
              <Tooltip content={mergeLabel} side="right">
                <button
                  type="button"
                  onClick={toggleMerge}
                  aria-pressed={false}
                  aria-label={mergeLabel}
                  className={cn('press-sm flex size-10 items-center justify-center rounded-full border border-border-strong bg-muted/60 text-muted-foreground transition-colors hover:border-primary/50 hover:bg-muted hover:text-foreground', FOCUS_RING)}
                >
                  <UsersIcon className="size-5" />
                </button>
              </Tooltip>
            </div>
          ) : null}
          {showMergeButton && <span aria-hidden className="my-1 h-px w-8 shrink-0 bg-border" />}

          {listed.map((account) => {
            const id = account.zalo_id;
            const active = isPanelAccountActive(id, panelState);
            const unread = unreadCounts[id] || 0;
            const listenerDead = account.isConnected && account.listenerActive === false;
            const name = account.full_name || id;
            const status = listenerDead ? tr('Mất kết nối nhận tin') : account.isConnected ? '' : tr('Chưa kết nối');
            const secondary = secondaryLine(account);
            const label = [name, status, unread > 0 ? tr('{{count}} hội thoại chưa đọc', { count: unread }) : '']
              .filter(Boolean).join(', ');
            return (
              <div
                key={id}
                {...dragProps(id)}
                className={cn('relative w-full shrink-0 transition-[opacity,transform]', dragOverId === id && 'scale-105 opacity-70')}
              >
                <Tooltip
                  side="right"
                  wrapperClassName="flex w-full"
                  content={(
                    <span className="flex flex-col">
                      <span className="font-medium">{name}</span>
                      {secondary && <span>{secondary}</span>}
                      {status && <span>{status}</span>}
                    </span>
                  )}
                >
                  <button
                    type="button"
                    onClick={() => selectAccount(id)}
                    aria-label={label}
                    aria-current={active ? 'true' : undefined}
                    // Entire row is clickable (not just the avatar circle) with comfortable vertical padding
                    className={cn(
                      'relative flex w-full cursor-pointer justify-center py-2.5 transition-colors', FOCUS_RING,
                      active ? 'bg-sidebar-selected [--badge-ring:var(--sidebar-selected)]' : 'hover:bg-sidebar-hover [--badge-ring:var(--sidebar)] hover:[--badge-ring:var(--sidebar-hover)]',
                    )}
                  >
                    {active && <span aria-hidden className="pointer-events-none absolute bottom-0 left-0 top-0 w-[0.1875rem] bg-primary" />}
                    <span className="relative size-10 shrink-0 rounded-full">
                      <span className={cn('block size-10 overflow-hidden rounded-full ring-1 ring-foreground/10', !account.isConnected && 'opacity-60 grayscale')}>
                        <AccountAvatarImage account={account} alt={name} className="h-full w-full object-cover"
                          fallback={<AccountFallbackAvatar account={account} variant="letter" className="text-base" />} />
                      </span>
                      <span className="pointer-events-none absolute -left-1 -top-1 z-10">
                        <ChannelBadge channel={(account.channel as any) || CHANNEL.ZALO} size="sm" />
                      </span>
                      {unread > 0 && (
                        <span aria-hidden className="pointer-events-none absolute -right-1.5 -top-1 z-10 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-9 font-bold leading-none text-white tabular-nums ring-2" style={{ borderColor: BADGE_RING_COLOR, '--tw-ring-color': BADGE_RING_COLOR } as React.CSSProperties}>
                          {unreadLabel(unread)}
                        </span>
                      )}
                      <span
                        aria-hidden
                        className={cn('absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2', listenerDead ? 'bg-red-500' : account.isConnected ? 'bg-green-500' : 'bg-accent')}
                        style={{ borderColor: BADGE_RING_COLOR }}
                      />
                    </span>
                  </button>
                </Tooltip>
              </div>
            );
          })}

          {canAddAccount && (
            <div className="flex w-full shrink-0 justify-center py-2">
              <Tooltip content={tr('Thêm tài khoản')} side="right">
                <button
                  type="button"
                  onClick={onAddAccount}
                  aria-label={tr('Thêm tài khoản')}
                  className={cn('press-sm relative flex size-10 shrink-0 items-center justify-center rounded-full border-2 border-dashed border-border-strong text-muted-foreground hover:border-primary/50 hover:bg-muted hover:text-foreground', FOCUS_RING)}
                >
                  <PlusIcon className="size-4" />
                  {!newChannelsSeen && <span aria-hidden className="pointer-events-none absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-destructive ring-2 ring-sidebar" />}
                </button>
              </Tooltip>
            </div>
          )}
        </RailScrollArea>
      </div>
    );
  }

  return (
    <div className="flex h-full w-64 shrink-0 flex-col overflow-hidden border-r border-border bg-background">
      {/* Header */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 pl-3 pr-2">
        <span className="min-w-0 truncate text-xs font-semibold uppercase tracking-wider text-foreground/80">
          {trx('Tài khoản <0>({{count}})</0>', { 0: <span className="font-bold" />, count: accounts.length })}
        </span>
        <Tooltip content={tr('Thu gọn danh sách tài khoản')} side="bottom">
          <button type="button" onClick={() => setCompact(true)} aria-label={tr('Thu gọn danh sách tài khoản')} className={HEADER_BUTTON}>
            <ChevronsIcon direction="left" />
          </button>
        </Tooltip>
      </div>

      {/* Search, with the quick merge button */}
      <div className="shrink-0 px-3 pb-2 pt-2.5">
        <Input
          controlSize="sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) {
              e.preventDefault();
              e.stopPropagation();
              setQuery('');
            }
          }}
          placeholder={tr('Tìm tài khoản...')}
          aria-label={tr('Tìm tài khoản')}
          spellCheck={false}
          leftIcon={<SearchIcon className="size-3.5" />}
          rightSlot={query || showMergeButton ? (
            <span className="flex items-center gap-0.5">
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label={tr('Xoá tìm kiếm')}
                  className={cn(FIELD_BUTTON, 'text-muted-foreground hover:bg-muted hover:text-foreground')}
                >
                  <CloseIcon className="size-3.5" />
                </button>
              )}
              {showMergeButton && (
                <Tooltip content={mergeLabel} side="bottom">
                  <button
                    type="button"
                    onClick={toggleMerge}
                    aria-pressed={mergedInboxMode}
                    aria-label={mergeLabel}
                    aria-disabled={mergeBlocked || undefined}
                    className={cn(
                      FIELD_BUTTON,
                      'rounded-full border',
                      mergedInboxMode
                        ? 'border-primary/40 bg-primary/15 text-primary hover:bg-primary/25'
                        : mergeBlocked
                          ? 'cursor-not-allowed border-border text-muted-foreground opacity-50'
                          : 'border-border-strong/70 text-muted-foreground hover:border-primary/50 hover:bg-muted hover:text-foreground',
                    )}
                  >
                    <UsersIcon className="size-4" />
                  </button>
                </Tooltip>
              )}
            </span>
          ) : undefined}
          className={cn(query && showMergeButton && 'pr-[4.5rem]')}
        />
      </div>

      {/* Account list: one raised card per account */}
      <div className="scrollbar-hover flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pb-3 pt-1">
        {mergedInboxMode && (
          <button
            type="button"
            onClick={() => setMergedInboxFilter(null)}
            aria-current={allPagesActive ? 'true' : undefined}
            className={cn(CARD, 'shrink-0', allPagesActive ? CARD_ACTIVE : CARD_IDLE)}
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
              <UsersIcon className="size-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="min-w-0 truncate text-13 font-medium text-foreground">{tr('Tất cả tài khoản')}</span>
                {mergedUnread > 0 && <UnreadPill count={mergedUnread} />}
              </span>
              <span className="mt-0.5 block truncate text-11 text-muted-foreground">
                {tr('Gộp {{count}} tài khoản', { count: merged.length })}
              </span>
            </span>
          </button>
        )}

        {listed.map((account) => {
          const id = account.zalo_id;
          const listenerDead = account.isConnected && account.listenerActive === false;
          const isActive = isPanelAccountActive(id, panelState);
          const unread = unreadCounts[id] || 0;
          const secondary = secondaryLine(account);

          return (
            <div
              key={id}
              {...dragProps(id)}
              className={cn('relative shrink-0 rounded-xl transition-[opacity,transform]', dragOverId === id && 'scale-[1.02] opacity-70')}
            >
              <button
                type="button"
                onClick={() => selectAccount(id)}
                aria-current={isActive ? 'true' : undefined}
                className={cn(CARD, isActive ? CARD_ACTIVE : CARD_IDLE)}
              >
                {/* Avatar */}
                <div className="relative flex-shrink-0">
                  <div className="w-10 h-10 rounded-full overflow-hidden ring-1 ring-foreground/10">
                    <AccountAvatarImage account={account} alt={account.full_name} className="w-full h-full object-cover"
                      fallback={<AccountFallbackAvatar account={account} variant="letter" className="text-base" />} />
                  </div>
                  {/* Status indicator */}
                  {listenerDead ? (
                    <span className="absolute -top-0.5 -right-0.5 w-3 h-3 bg-red-500 rounded-full border-2" style={{ borderColor: BADGE_RING_COLOR }} title={tr('Mất kết nối nhận tin')} />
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
                    <span className="min-w-0 truncate text-13 font-medium text-foreground" title={account.full_name || id}>
                      {account.full_name || id}
                    </span>
                    {account.is_business ? (
                      <span className="shrink-0 text-9 leading-none" title="Zalo Business"><FolderIcon className="w-4 h-4" /></span>
                    ) : null}
                    {/* Conversations with unread messages, like the rail */}
                    {unread > 0 && <UnreadPill count={unread} />}
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    {secondary && <span className="min-w-0 truncate text-11 text-muted-foreground">{secondary}</span>}
                    {!account.isConnected && !listenerDead && (
                      <span className="shrink-0 text-10 font-medium text-destructive">{tr('Chưa kết nối')}</span>
                    )}
                    {listenerDead && (
                      <span className="shrink-0 flex items-center gap-0.5 text-10 font-medium text-destructive"><AlertIcon className="size-3 shrink-0" />{tr('Mất kết nối')}</span>
                    )}
                  </div>
                </div>
              </button>
            </div>
          );
        })}

        {query && listed.length === 0 && (
          <p className="px-1 py-2 text-13 text-muted-foreground">{tr('Không tìm thấy tài khoản')}</p>
        )}

        {/* Add account */}
        {canAddAccount && (
          <button
            type="button"
            onClick={onAddAccount}
            className={cn('press-lg flex w-full shrink-0 items-center gap-3 rounded-xl border border-dashed border-border-strong px-3 py-2.5 text-left text-muted-foreground hover:border-primary/50 hover:bg-muted hover:text-foreground', FOCUS_RING)}
          >
            <div className="flex size-10 shrink-0 items-center justify-center rounded-full border-2 border-dashed border-input">
              <PlusIcon className="size-3" />
            </div>
            <span className="text-13 font-medium">{tr('Thêm tài khoản')}</span>
            {!newChannelsSeen && <span aria-hidden className="ml-auto size-2 shrink-0 rounded-full bg-destructive" />}
          </button>
        )}
      </div>
    </div>
  );
}
