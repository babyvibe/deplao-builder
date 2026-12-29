import React, { useRef, useState, useCallback } from 'react';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore } from '@/store/chat/chatStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import ChannelBadge from '../../common/avatars/ChannelBadge';
import { useVisibleAccounts } from '@/hooks/accounts/useVisibleAccounts';
import { useAccountUnreadCounts } from '@/hooks/accounts/useAccountUnreadCounts';
import { beginAccountDrag, endAccountDrag } from '@/lib/accounts/accountBump';
import { unreadLabel } from '@/lib/accounts/accountUnread';
import { useMainNav, type MainNavItem } from '../nav/useMainNav';
import NavIcon from '../nav/NavIcon';
import { AccountAvatarImage } from '@/components/common/accounts/AccountAvatarImage';
import { AccountFallbackAvatar } from '@/components/common/accounts/AccountFallbackAvatar';
import { cn } from '@/lib/cn';
import { RailScrollArea } from './RailScrollArea';
import ipc from '@/lib/ipc';
import { USER_GUIDE_URL } from '@/lib/app/appLinks';
import { useFeatureSeen } from '@/lib/app/settingsSeenTabs';
import { BookIcon, FolderIcon } from '@/components/common/icons';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { tr } from '../../../../shared/i18n';


interface SidebarProps {
  onAddAccount: () => void;
}

/**
 * Account not connected: an orange badge with a power icon (off) at the bottom right; the avatar is also greyed out and faded.
 * Colors use fixed values (not Tailwind color classes) so the light theme mapping does not change the badge color.
 * Red is reserved for unread messages / a dead listener ("!"), so it does not clash with this meaning.
 */
function DisconnectedBadge() {
  return (
    <span
      className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-[rgb(234_88_12)] ring-2 ring-sidebar flex items-center justify-center z-10 pointer-events-none"
      title={tr('Chưa kết nối')}
      aria-label={tr('Chưa kết nối')}
    >
      <svg width="0.5625rem" height="0.5625rem" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M18.4 6.6a9 9 0 1 1-12.8 0" />
        <line x1="12" y1="2" x2="12" y2="12" />
      </svg>
    </span>
  );
}

export default function Sidebar({ onAddAccount }: SidebarProps) {
  const { activeAccountId, setActiveAccount, reorderAccounts } = useAccountStore(useShallow(s => ({
    activeAccountId: s.activeAccountId, setActiveAccount: s.setActiveAccount,
    reorderAccounts: s.reorderAccounts,
  })));
  const visibleAccounts = useVisibleAccounts();
  const previewEmployeeId = useEmployeeStore(s => s.previewEmployeeId);
  const empMode = useEmployeeStore(s => s.mode);
  const isSimulating = empMode !== 'employee' && !!previewEmployeeId;
  // Red dot on + until the channel picker is opened (Facebook Page is new)
  const newChannelsSeen = useFeatureSeen('newChannels2');
  // Use visible (filtered) accounts for rendering
  const accounts = visibleAccounts;
  const { setView, mergedInboxMode, mergedInboxAccounts, mergedInboxFilterAccount, setMergedInboxFilter, exitMergedInbox, sidebarExpanded, toggleSidebarExpanded } = useAppStore(useShallow(s => ({
    setView: s.setView, mergedInboxMode: s.mergedInboxMode,
    mergedInboxAccounts: s.mergedInboxAccounts, mergedInboxFilterAccount: s.mergedInboxFilterAccount,
    setMergedInboxFilter: s.setMergedInboxFilter, exitMergedInbox: s.exitMergedInbox,
    sidebarExpanded: s.sidebarExpanded, toggleSidebarExpanded: s.toggleSidebarExpanded,
  })));
  const navEntries = useMainNav();
  const { activeThreadId, activeThreadType, saveAccountThread } = useChatStore(useShallow(s => ({
    activeThreadId: s.activeThreadId, activeThreadType: s.activeThreadType,
    saveAccountThread: s.saveAccountThread,
  })));
  // Conversations with unread messages per account (the red number on each avatar; same count as the full list)
  const unreadCounts = useAccountUnreadCounts();

  const dragIndexRef = useRef<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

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
    // --badge-ring = the rail colour: the ring around the Telegram Bot robot blends with the rail, not with the avatar
    <div className="flex flex-col w-16 bg-sidebar border-r border-sidebar-foreground/15 h-full [--badge-ring:var(--sidebar)]">
      {/* ─── Open the full view (horizontal menu; in Chat the account list), on every page. In the full view the rail stays
           on the other pages without this button: the exit button starts the horizontal menu (MainNavBar). ─── */}
      {!sidebarExpanded && (
        <div className="pt-2 pb-1 flex justify-center">
          <button
            type="button"
            onClick={toggleSidebarExpanded}
            title={tr('Mở chế độ xem đầy đủ')}
            aria-label={tr('Mở chế độ xem đầy đủ')}
            className="w-8 h-8 rounded-lg flex items-center justify-center transition-colors bg-sidebar-foreground/15 text-sidebar-foreground/70 hover:bg-sidebar-hover hover:text-sidebar-foreground press-sm"
          >
            {/* Mirror of the exit icon in MainNavBar: the panel with its arrow pointing out */}
            <svg className="size-[1.125rem]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18" /><path d="m14 9 3 3-3 3" />
            </svg>
          </button>
        </div>
      )}

      {/* ─── Account list ─── */}
      {mergedInboxMode ? (
        <RailScrollArea className="pb-2 flex flex-col items-center gap-0.5">
          {/* "Tất cả" (All) - clears the filter, with an exit button at the top right */}
          <div className={cn('relative w-full flex-shrink-0 flex justify-center py-2.5', mergedInboxFilterAccount === null && 'bg-sidebar-selected [--badge-ring:var(--sidebar-selected)]')}>
            {mergedInboxFilterAccount === null && <span className="absolute left-0 top-0 bottom-0 w-[0.1875rem] bg-primary pointer-events-none" />}
            <div className="relative flex-shrink-0">
              <button
                onClick={() => setMergedInboxFilter(null)}
                title={tr('Chọn tất cả tài khoản')}
                className={`w-10 h-10 rounded-full border flex items-center justify-center transition-[color,background-color,border-color,box-shadow] flex-shrink-0 ${
                  mergedInboxFilterAccount === null
                    ? 'bg-sidebar-active text-sidebar-active-foreground border-sidebar-active'
                    : 'bg-sidebar-foreground/10 border-sidebar-foreground/35 text-sidebar-foreground/70 hover:bg-sidebar-hover hover:text-sidebar-foreground'
                } press-sm`}
              >
                <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
                  <circle cx="9" cy="7" r="4"/>
                  <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
                  <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
                </svg>
              </button>
              {/* Exit button - top right corner */}
              <button
                onClick={exitMergedInbox}
                title={tr('Thoát chế độ Gộp tài khoản')}
                className="absolute -top-1.5 -right-2 w-5 h-5 rounded-full border border-sidebar-foreground/25 bg-card flex items-center justify-center text-sidebar-foreground/70 hover:bg-sidebar-hover hover:text-sidebar-foreground transition-colors z-10 press-sm"
              >
                <svg width="0.5625rem" height="0.5625rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                  <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
              </button>
            </div>
          </div>

          {/* Account filter avatars */}
          {mergedInboxAccounts.map(zaloId => {
            const account = accounts.find(a => a.zalo_id === zaloId);
            if (!account) return null;
            const unreadConvCount = unreadCounts[zaloId] || 0;
            const isSelected = mergedInboxFilterAccount === zaloId;
            const isAllMode = mergedInboxFilterAccount === null;
            return (
              <button
                key={zaloId}
                type="button"
                onClick={() => setMergedInboxFilter(isSelected ? null : zaloId)}
                title={`${account.full_name || zaloId}${account.isConnected ? '' : tr(' · Chưa kết nối')}${isSelected ? tr(' - đang lọc') : tr(' - nhấn để lọc')}`}
                className={cn(
                  'relative w-full flex-shrink-0 flex justify-center py-2.5 cursor-pointer transition-colors',
                  isSelected ? 'bg-sidebar-selected [--badge-ring:var(--sidebar-selected)]' : 'hover:bg-sidebar-hover [--badge-ring:var(--sidebar)] hover:[--badge-ring:var(--sidebar-hover)]',
                )}
              >
                {isSelected && <span className="absolute left-0 top-0 bottom-0 w-[0.1875rem] bg-primary pointer-events-none" />}
                <span className="relative flex-shrink-0">
                  <span className={`block w-10 h-10 rounded-full overflow-hidden transition-opacity flex-shrink-0 ${
                    isSelected
                      ? 'opacity-100'
                      : isAllMode
                        ? 'opacity-90'
                        : 'opacity-45'
                  }`}>
                    {/* No picture, or it failed (expired Facebook link…): the first letter, as on the dashboard (the channel is the corner badge) */}
                    <AccountAvatarImage account={account} alt={account.full_name}
                      className={`w-full h-full object-cover${account.isConnected ? '' : ' grayscale opacity-60'}`}
                      fallback={<AccountFallbackAvatar account={account} variant="letter" className={cn('text-base', !account.isConnected && 'grayscale opacity-60')} />} />
                  </span>
                  {unreadConvCount > 0 && (
                    <span className="absolute -top-1 -right-1 bg-red-500 text-white text-9 font-bold rounded-full min-w-4 h-4 flex items-center justify-center px-0.5 leading-none z-10 shadow-md pointer-events-none">
                      {unreadLabel(unreadConvCount)}
                    </span>
                  )}
                  {/* Channel badge */}
                  <span className="absolute -top-2 -left-0.5 z-10 pointer-events-none">
                    <ChannelBadge channel={(account.channel as any) || CHANNEL.ZALO} size="sm" />
                  </span>
                  {/* Not connected (merged accounts) */}
                  {!account.isConnected && <DisconnectedBadge />}
                </span>
              </button>
            );
          })}

        </RailScrollArea>
      ) : (
        /* ── Collapsed / non-chat: compact avatar list ── */
        <RailScrollArea className="pb-2 flex flex-col items-center gap-0.5">
          {accounts.map((account, index) => {
            const unreadConvCount = unreadCounts[account.zalo_id] || 0;
            const listenerDead = account.isConnected && account.listenerActive === false;
            const isDragOver = dragOverIndex === index;
            const isActive = activeAccountId === account.zalo_id;

            const tooltipLines = [
              account.full_name || account.zalo_id,
              account.is_business ? tr('Tài khoản Zalo Business') : null,
              listenerDead ? tr('Mất kết nối nhận tin') : null,
              !account.isConnected ? tr('Chưa kết nối') : null,
            ].filter(Boolean).join('\n');

            return (
              <div
                key={account.zalo_id}
                draggable
                onDragStart={(e) => handleDragStart(e, index)}
                onDragOver={(e) => handleDragOver(e, index)}
                onDrop={(e) => handleDrop(e, index)}
                onDragEnd={handleDragEnd}
                className={cn(
                  'relative w-full flex-shrink-0 transition-[opacity,transform]',
                  isDragOver && 'scale-105 opacity-70',
                )}
                style={{ cursor: 'grab' }}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (activeAccountId && activeThreadId) {
                      saveAccountThread(activeAccountId, activeThreadId, activeThreadType);
                    }
                    setActiveAccount(account.zalo_id);
                    setView('chat');
                  }}
                  title={tooltipLines}
                  className={cn(
                    'relative w-full flex justify-center py-2.5 cursor-pointer transition-colors',
                    isActive ? 'bg-sidebar-selected [--badge-ring:var(--sidebar-selected)]' : 'hover:bg-sidebar-hover [--badge-ring:var(--sidebar)] hover:[--badge-ring:var(--sidebar-hover)]',
                  )}
                >
                  {isActive && <span className="absolute left-0 top-0 bottom-0 w-[0.1875rem] bg-primary pointer-events-none" />}
                  <span className={`relative w-10 h-10 rounded-full overflow-visible transition-shadow flex-shrink-0 ${
                    listenerDead ? 'ring-2 ring-red-600' : ''
                  }`}>
                    <span className={`block w-10 h-10 rounded-full overflow-hidden transition-[filter,opacity]${account.isConnected ? '' : ' grayscale opacity-60'}`}>
                      {/* No picture, or it failed (expired Facebook link…): the first letter, as on the dashboard (the channel is the corner badge) */}
                      <AccountAvatarImage account={account} alt={account.full_name} className="w-full h-full object-cover"
                        fallback={<AccountFallbackAvatar account={account} variant="letter" className="text-base" />} />
                    </span>

                    {/* ── Top-right: listener dead / unread badge ── */}
                    {listenerDead ? (
                      <span className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 rounded-full border-2 border-sidebar flex items-center justify-center z-10">
                        <span className="text-white text-8 font-bold leading-none">!</span>
                      </span>
                    ) : unreadConvCount > 0 ? (
                      <span className="absolute -top-1 -right-1 bg-red-500 text-white text-9 font-bold rounded-full min-w-4 h-4 flex items-center justify-center px-0.5 leading-none z-10 shadow-md">
                        {unreadLabel(unreadConvCount)}
                      </span>
                    ) : null}

                    {/* ── Bottom-left: Zalo Business badge ── */}
                    {account.is_business ? (
                      <span
                        className="absolute -bottom-1 -left-1 bg-amber-500 text-white text-7 font-bold rounded-full border border-sidebar z-10 leading-none flex items-center justify-center"
                        style={{ minWidth: '0.875rem', height: '0.875rem', padding: '0 0.125rem' }}
                        title="Zalo Business"
                      ><FolderIcon className="w-4 h-4 inline" /> </span>
                    ) : null}

                    {/* ── Channel badge (Zalo/Facebook) ── */}
                    <span className="absolute -top-2 -left-0.5 z-10">
                      <ChannelBadge channel={(account.channel as any) || CHANNEL.ZALO} size="sm" />
                    </span>

                    {/* ── Not connected (bottom right corner) ── */}
                    {!account.isConnected && !listenerDead ? <DisconnectedBadge /> : null}
                  </span>
                </button>
              </div>
            );
          })}

          {/* Add Account Button - hidden in employee mode and during employee simulation */}
          {empMode !== 'employee' && !isSimulating && (
          <div className="w-full flex-shrink-0 flex justify-center py-2">
            <button
              onClick={onAddAccount}
              title={tr('Thêm tài khoản')}
              // With many accounts, the list scrolls: flex must not squash the buttons (account tiles also use flex-shrink-0)
              className="relative w-10 h-10 flex-shrink-0 rounded-full bg-sidebar-foreground/15 hover:bg-sidebar-hover flex items-center justify-center text-sidebar-foreground/70 hover:text-sidebar-foreground transition-colors border-2 border-dashed border-sidebar-foreground/40 press-sm"
            >
              <svg width="1rem" height="1rem" viewBox="0 0 16 16" fill="currentColor">
                <path d="M8 2a.75.75 0 0 1 .75.75v4.5h4.5a.75.75 0 0 1 0 1.5h-4.5v4.5a.75.75 0 0 1-1.5 0v-4.5h-4.5a.75.75 0 0 1 0-1.5h4.5v-4.5A.75.75 0 0 1 8 2Z" />
              </svg>
              {!newChannelsSeen && <span aria-hidden className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-destructive ring-2 ring-sidebar pointer-events-none" />}
            </button>
          </div>
          )}
        </RailScrollArea>
      )}

      {/* Nav bottom */}
      {/* In full view the menu lives in the top bar (MainNavBar) */}
      {!sidebarExpanded && (
      <div className="border-t border-sidebar-foreground/15 py-2 flex flex-col items-center gap-1">
        {navEntries.map((entry) => entry.kind === 'item' ? (
          <NavBtn key={entry.id} icon={entry.icon} label={entry.label} active={entry.active} onClick={entry.onSelect} dot={entry.dot} />
        ) : (
          <NavFlyout
            key={entry.id}
            icon={entry.icon}
            label={entry.label}
            active={entry.active}
            items={entry.items}
            onGuide={() => ipc.shell?.openExternal(USER_GUIDE_URL)}
          />
        ))}
      </div>
      )}

    </div>
  );
}

/** "mới" (new) red dot at the corner of a rail button - shared by NavBtn and NavFlyout so the dots look identical. */
const RAIL_DOT_CLASS = 'absolute top-1 right-1 w-2 h-2 bg-destructive rounded-full border border-sidebar pointer-events-none';

function NavBtn({ icon, label, active, onClick, dot }: { icon: string; label: string; active: boolean; onClick: () => void; dot?: boolean }) {
  return (
    <button onClick={onClick} title={label}
      className={`relative w-11 h-11 rounded-xl flex items-center justify-center transition-colors ${active ? 'bg-sidebar-active text-sidebar-active-foreground shadow-md shadow-sidebar-active/40' : 'text-sidebar-foreground/90 hover:bg-sidebar-hover hover:text-sidebar-foreground'} press-sm`}>
      <NavIcon name={icon} />
      {active && <span className="absolute -left-2.5 top-1.5 bottom-1.5 w-[0.1875rem] rounded-r-full bg-sidebar-active pointer-events-none" />}
      {dot && <span className={RAIL_DOT_CLASS} />}
    </button>
  );
}

// ─── Flyout menu (hover to expand submenu to the right) ───────────────────────

function NavFlyout({ icon, label, active, items, onGuide }: { icon: string; label: string; active: boolean; items: MainNavItem[]; onGuide?: () => void }) {
  const [open, setOpen] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const handleEnter = useCallback(() => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    setOpen(true);
  }, []);

  const handleLeave = useCallback(() => {
    timeoutRef.current = setTimeout(() => setOpen(false), 200);
  }, []);

  // Reuse the same icon lookup as NavBtn
  const btnRef = useRef<HTMLButtonElement>(null);
  const hasDot = items.some((item) => item.dot);

  return (
    <div
      ref={containerRef}
      className="relative"
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
    >
      <button
        ref={btnRef}
        title={label}
        className={`relative w-11 h-11 rounded-xl flex items-center justify-center transition-colors ${
          active ? 'bg-sidebar-active text-sidebar-active-foreground shadow-md shadow-sidebar-active/40' : 'text-sidebar-foreground/90 hover:bg-sidebar-hover hover:text-sidebar-foreground'
        } press-sm`}
      >
        <NavIcon name={icon} />
        {active && <span className="absolute -left-2.5 top-1.5 bottom-1.5 w-[0.1875rem] rounded-r-full bg-sidebar-active pointer-events-none" />}
        {hasDot && <span className={RAIL_DOT_CLASS} />}
      </button>

      {/* Flyout submenu - appears to the right */}
      {open && (
        <div
          className="absolute left-full -bottom-12 ml-1.5 z-[9999] min-w-40 bg-card border border-input rounded-xl shadow-2xl py-1.5 animate-in fade-in slide-in-from-left-2 duration-150"
        >
          {/* Header */}
          <div className="px-3 py-1.5 border-b border-border/60 mb-1">
            <span className="text-10 font-semibold text-muted-foreground uppercase tracking-wider">{label}</span>
          </div>
          {items.map((item) => (
            <button
              key={item.id}
              onClick={() => { item.onSelect(); setOpen(false); }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 text-left transition-colors ${
                item.active
                  ? 'bg-selected text-primary'
                  : 'text-foreground/80 hover:bg-muted hover:text-foreground'
              }`}
            >
              <span className="w-5 h-5 flex items-center justify-center flex-shrink-0">
                <NavIcon name={item.icon} size={16} />
              </span>
              <span className="text-xs font-medium whitespace-nowrap">{item.label}</span>
              {item.dot && (
                <span className="ml-auto w-2 h-2 rounded-full bg-destructive flex-shrink-0" />
              )}
              {item.active && (
                <span className={`${item.dot ? '' : 'ml-auto '}w-1.5 h-1.5 rounded-full bg-primary flex-shrink-0`} />
              )}
            </button>
          ))}
          {/* Guide button */}
          {onGuide && (
            <>
              <div className="border-t border-border/60 my-1" />
              <button
                onClick={() => { onGuide(); setOpen(false); }}
                className="w-full flex items-center gap-2.5 px-3 py-2 text-left text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              >
                <span className="w-5 h-5 flex items-center justify-center flex-shrink-0 text-sm"><BookIcon className="w-4 h-4" /></span>
                <span className="text-xs font-medium whitespace-nowrap">{tr('Hướng dẫn sử dụng')}</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
