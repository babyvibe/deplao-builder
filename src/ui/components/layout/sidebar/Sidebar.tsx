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
import { BrandLogo } from '@/components/common/brand/BrandLogo';
import { cn } from '@/lib/cn';
import { useFeatureSeen } from '@/lib/app/settingsSeenTabs';
import { BellIcon, BookIcon, BotIcon, BrainIcon, CampaignIcon, ChartIcon, ChatIcon, CheckIcon, CloudIcon, CreditCardIcon, DiamondIcon, DollarIcon, EditIcon, FileTextIcon, FolderIcon, GlobeIcon, HelpCircleIcon, LightningIcon, LinkIcon, LightbulbIcon, MailIcon, MessageCircleIcon, PackageIcon, RefreshIcon, SaveIcon, SearchIcon, SettingsIcon, ShoppingCartIcon, SmartphoneIcon, StoreIcon, SunIcon, TagIcon, TrendingUpIcon, TruckIcon, UserIcon, UsersIcon, WaveIcon } from '@/components/common/icons';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Button, Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui';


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
  // Red dot on + until the channel picker is opened (WhatsApp and Instagram are new)
  const newChannelsSeen = useFeatureSeen('newChannels');
  // Use visible (filtered) accounts for rendering
  const accounts = visibleAccounts;
  const { view, setView, mergedInboxMode, mergedInboxAccounts, mergedInboxFilterAccount, setMergedInboxFilter, exitMergedInbox, sidebarExpanded, toggleSidebarExpanded } = useAppStore(useShallow(s => ({
    view: s.view, setView: s.setView, mergedInboxMode: s.mergedInboxMode,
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
  const [showToolsGuide, setShowToolsGuide] = useState(false);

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

  const showExpanded = sidebarExpanded && view === 'chat';

  return (
    // --badge-ring = the rail colour: the ring around the Telegram Bot robot blends with the rail, not with the avatar
    <div className="flex flex-col w-16 bg-sidebar border-r border-sidebar-foreground/15 h-full [--badge-ring:var(--sidebar)]">
      {/* ─── Toggle expand/collapse - only shown on the Chat screen ─── */}
      {view === 'chat' && (
        <div className="pt-2 pb-1 flex justify-center">
          <button
            onClick={toggleSidebarExpanded}
            title={showExpanded ? tr('Ẩn danh sách tài khoản đầy đủ') : tr('Hiện danh sách tài khoản đầy đủ')}
            className={`font-semibold w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
              showExpanded
                ? 'bg-sidebar-foreground/15 text-sidebar-foreground hover:bg-sidebar-hover'
                : 'bg-sidebar-foreground/15 text-sidebar-foreground/70 hover:bg-sidebar-hover hover:text-sidebar-foreground'
            } press-sm`}
          >
            {showExpanded ? (
              /* X - close */
              <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            ) : (
              /* Hamburger - expand */
              <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="4" y1="6" x2="20" y2="6" /><line x1="4" y1="12" x2="20" y2="12" /><line x1="4" y1="18" x2="20" y2="18" />
              </svg>
            )}
          </button>
        </div>
      )}

      {/* ─── Account list ─── */}
      {showExpanded ? (
        /* ── Expanded: hide the collapsed avatars, nav moves up ── */
        <div className="" />
      ) : mergedInboxMode ? (
        <div className="flex-1 overflow-y-auto py-2 flex flex-col items-center gap-2">
          {/* "Tất cả" (All) - clears the filter, with an exit button at the top right */}
          <div className="relative flex-shrink-0">
            <button
              onClick={() => setMergedInboxFilter(null)}
              title={tr('Chọn tất cả tài khoản')}
              className={`w-8 h-8 rounded-full flex items-center justify-center transition-[color,background-color,border-color,box-shadow] flex-shrink-0 ring-2 ${
                mergedInboxFilterAccount === null
                  ? 'bg-sidebar-active text-sidebar-active-foreground ring-sidebar-foreground'
                  : 'bg-sidebar-foreground/15 text-sidebar-foreground/70 hover:bg-sidebar-hover hover:text-sidebar-foreground ring-transparent'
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
              className="absolute -top-2 -right-3 w-5 h-5 rounded-full bg-sidebar-foreground/15 flex items-center justify-center text-sidebar-foreground/70 hover:bg-sidebar-hover hover:text-sidebar-foreground transition-colors z-10 press-sm"
            >
              <svg width="0.5625rem" height="0.5625rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>

          {/* Account filter avatars */}
          {mergedInboxAccounts.map(zaloId => {
            const account = accounts.find(a => a.zalo_id === zaloId);
            if (!account) return null;
            const unreadConvCount = unreadCounts[zaloId] || 0;
            const isSelected = mergedInboxFilterAccount === zaloId;
            const isAllMode = mergedInboxFilterAccount === null;
            return (
              <div key={zaloId} className="relative flex-shrink-0">
                {isSelected && <span className="absolute -left-3 top-0.5 bottom-0.5 w-[0.1875rem] rounded-r-full bg-sidebar-active pointer-events-none" />}
                <button
                  onClick={() => setMergedInboxFilter(isSelected ? null : zaloId)}
                  title={`${account.full_name || zaloId}${account.isConnected ? '' : tr(' · Chưa kết nối')}${isSelected ? tr(' - đang lọc') : tr(' - nhấn để lọc')}`}
                  className={`w-10 h-10 rounded-full overflow-hidden ring-2 transition-[opacity,transform,box-shadow] flex-shrink-0 ${
                    isSelected
                      ? 'ring-[3px] ring-sidebar-active scale-110'
                      : isAllMode
                        ? 'ring-transparent opacity-90 hover:ring-sidebar-foreground/60'
                        : 'ring-transparent opacity-40 hover:opacity-80 hover:ring-sidebar-foreground/60'
                  }`}
                >
                  {/* No picture, or it failed (expired Facebook link…): the first letter, as on the dashboard (the channel is the corner badge) */}
                  <AccountAvatarImage account={account} alt={account.full_name}
                    className={`w-full h-full object-cover${account.isConnected ? '' : ' grayscale opacity-60'}`}
                    fallback={<AccountFallbackAvatar account={account} variant="letter" className={cn('text-base', !account.isConnected && 'grayscale opacity-60')} />} />
                </button>
                {unreadConvCount > 0 && (
                  <span className="absolute -top-1 -right-1 bg-red-500 text-white text-9 font-bold rounded-full min-w-4 h-4 flex items-center justify-center px-0.5 leading-none z-10 shadow-md pointer-events-none">
                    {unreadLabel(unreadConvCount)}
                  </span>
                )}
                {/* Channel badge */}
                <div className="absolute -top-2 -left-0.5 z-10 pointer-events-none">
                  <ChannelBadge channel={(account.channel as any) || CHANNEL.ZALO} size="sm" />
                </div>
                {/* Not connected (merged accounts) */}
                {!account.isConnected && <DisconnectedBadge />}
              </div>
            );
          })}

        </div>
      ) : (
        /* ── Collapsed / non-chat: compact avatar list ── */
        <div className="flex-1 overflow-y-auto py-2 flex flex-col items-center gap-2">
          {accounts.map((account, index) => {
            const unreadConvCount = unreadCounts[account.zalo_id] || 0;
            const listenerDead = account.isConnected && account.listenerActive === false;
            const isDragOver = dragOverIndex === index;

            const tooltipLines = [
              account.full_name || account.zalo_id,
              account.is_business ? tr('💼 Tài khoản Zalo Business') : null,
              listenerDead ? tr('⚠ Listener chết') : null,
              !account.isConnected ? tr('⚠ Chưa kết nối') : null,
            ].filter(Boolean).join('\n');

            return (
              <div
                key={account.zalo_id}
                draggable
                onDragStart={(e) => handleDragStart(e, index)}
                onDragOver={(e) => handleDragOver(e, index)}
                onDrop={(e) => handleDrop(e, index)}
                onDragEnd={handleDragEnd}
                className={`relative flex-shrink-0 transition-[opacity,transform] ${isDragOver ? 'scale-110 opacity-70' : ''}`}
                style={{ cursor: 'grab' }}
              >
                <button
                  onClick={() => {
                    if (activeAccountId && activeThreadId) {
                      saveAccountThread(activeAccountId, activeThreadId, activeThreadType);
                    }
                    setActiveAccount(account.zalo_id);
                    setView('chat');
                  }}
                  title={tooltipLines}
                  className={`relative w-10 h-10 rounded-full overflow-visible ring-2 transition-shadow flex-shrink-0 ${
                    activeAccountId === account.zalo_id
                      ? 'ring-[3px] ring-sidebar-active'
                      : listenerDead
                        ? 'ring-red-600'
                          : 'ring-transparent hover:ring-sidebar-foreground/60'
                  }`}
                  style={{ cursor: 'pointer' }}
                >
                  {activeAccountId === account.zalo_id && <span className="absolute -left-3 top-0.5 bottom-0.5 w-[0.1875rem] rounded-r-full bg-sidebar-active pointer-events-none" />}
                  <div className={`w-10 h-10 rounded-full overflow-hidden transition-[filter,opacity]${account.isConnected ? '' : ' grayscale opacity-60'}`}>
                    {/* No picture, or it failed (expired Facebook link…): the first letter, as on the dashboard (the channel is the corner badge) */}
                    <AccountAvatarImage account={account} alt={account.full_name} className="w-full h-full object-cover"
                      fallback={<AccountFallbackAvatar account={account} variant="letter" className="text-base" />} />
                  </div>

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
                  <div className="absolute -top-2 -left-0.5 z-10">
                    <ChannelBadge channel={(account.channel as any) || CHANNEL.ZALO} size="sm" />
                  </div>

                  {/* ── Not connected (bottom right corner) ── */}
                  {!account.isConnected && !listenerDead ? <DisconnectedBadge /> : null}
                </button>
              </div>
            );
          })}

          {/* Add Account Button - hidden in employee mode and during employee simulation */}
          {empMode !== 'employee' && !isSimulating && (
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
          )}
        </div>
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
            onGuide={() => setShowToolsGuide(true)}
          />
        ))}
      </div>
      )}

      {/* Tools Guide Modal */}
      {showToolsGuide && <ToolsGuideModal onClose={() => setShowToolsGuide(false)} />}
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


// ─── Tools Guide Modal ────────────────────────────────────────────────────────

const TOOLS_GUIDE = [
  {
    id: 'crm' as const,
    icon: <ChartIcon className="w-4 h-4" />, title: tr('CRM - Quản lý khách hàng'),
    color: 'border-blue-500/40 bg-blue-900/30',
    badgeColor: 'bg-card text-foreground/80',
    purpose: tr('Quản lý liên hệ của các tài khoản Zalo, Facebook, WhatsApp, Instagram, Telegram: phân loại bằng nhãn, ghi chú nội bộ, chạy chiến dịch gửi tin / kết bạn / mời vào nhóm và quét thành viên nhóm Zalo để tìm khách mới.'),
    sections: [
      {
        icon: <UsersIcon className="w-4 h-4 inline" />,
        title: tr('Quản lý liên hệ'),
        items: [
          tr('Xem liên hệ theo từng tài khoản (chọn tài khoản ở góc phải): bạn bè, người chưa kết bạn, nhóm'),
          tr('Lọc theo nhãn, loại (bạn bè / chưa là bạn bè / nhóm / có SĐT / có ghi chú), giới tính, sinh nhật; sắp xếp theo tên hoặc tin nhắn cuối'),
          tr('Panel chi tiết: SĐT, giới tính, sinh nhật, nhãn, ghi chú và lịch sử gửi tin của từng liên hệ'),
          tr('Xuất danh sách ra file CSV; xem số liệu ở trang Báo cáo (nút biểu đồ ở góc trên)'),
        ],
      },
      {
        icon: <TagIcon className="w-4 h-4 inline" />,
        title: tr('Hệ thống nhãn kép'),
        items: [
          tr('Nhãn Zalo: đồng bộ 2 chiều với app Zalo - gán từ Deplao, thấy trên Zalo và ngược lại'),
          tr('Nhãn Local: nhãn riêng của Deplao, chọn màu + emoji, dùng chung cho nhiều tài khoản'),
          tr('Chọn người nhận chiến dịch theo nhãn (vd. chỉ gửi cho khách có nhãn "VIP")'),
          tr('Dùng nhãn làm Trigger trong Workflow: "Khi gán hoặc gỡ nhãn" → tự động chạy luồng xử lý'),
        ],
      },
      {
        icon: <FileTextIcon className="w-4 h-4 inline" />,
        title: tr('Ghi chú nội bộ'),
        items: [
          tr('Thêm ghi chú riêng cho từng liên hệ - khách hàng không thấy được'),
          tr('Sửa / xoá ghi chú bất kỳ lúc nào ở tab Nhãn/Ghi chú của panel chi tiết'),
          tr('Nhóm Zalo: xem thêm ghi chú nhóm của Zalo (chỉ đọc)'),
        ],
      },
      {
        icon: <CampaignIcon className="w-4 h-4 inline" />,
        title: tr('Chiến dịch & tìm khách mới'),
        items: [
          tr('Loại chiến dịch: Tin nhắn, Kết bạn, Mời nhóm, Hỗn hợp (Telegram: chỉ Tin nhắn)'),
          tr('Chọn người nhận: thủ công, theo nhãn, SĐT, UID, bạn bè, nhóm, thành viên nhóm'),
          tr('Chèn tên người nhận bằng {name}; xem trước nội dung như khung chat; chọn chữ trước / ảnh trước hoặc gộp ảnh + chữ thành 1 tin'),
          tr('Tự giãn cách ngẫu nhiên giữa các liên hệ (tối thiểu 30 giây), tối đa 60 tin/giờ mỗi tài khoản để tránh bị coi là spam; bật Tự dừng khi lỗi để chiến dịch tự tạm dừng khi tài khoản bị chặn, bị giới hạn'),
          tr('Theo dõi realtime: đã gửi / đang chờ / lỗi - tạm dừng, tiếp tục bất cứ lúc nào; tab Lịch sử xem từng tin đã gửi'),
          tr('Tab Nhóm → Quét thành viên: lấy thành viên nhóm Zalo (cả nhóm ẩn danh sách, nhóm đang chờ duyệt) vào CRM'),
        ],
      },
    ],
  },
  {
    id: 'workflow' as const,
    icon: <LightningIcon className="w-4 h-4" />, title: tr('Workflow - Tự động hoá'),
    color: 'border-purple-500/40 bg-purple-900/30',
    badgeColor: 'bg-card text-foreground/80',
    purpose: tr('Tạo luồng xử lý tự động bằng kéo-thả: nhận sự kiện → xử lý logic → thực hiện hành động trên Zalo, Facebook, WhatsApp, Instagram, Telegram. Không cần viết code; Kho mẫu có hơn 100 mẫu và nút AI giúp thiết kế bằng câu lệnh.'),
    sections: [
      {
        icon: <LightningIcon className="w-4 h-4 inline" />,
        title: tr('Trigger - sự kiện kích hoạt'),
        items: [
          tr('Zalo: Khi nhận tin nhắn (lọc từ khóa / regex, cá nhân / nhóm, vai trò người gửi), lời mời kết bạn, sự kiện nhóm, react tin nhắn, gán / gỡ nhãn'),
          tr('Facebook Messenger: tin nhắn (chữ, ảnh, video, file, sticker), reaction, thu hồi, sự kiện nhóm'),
          tr('WhatsApp, Instagram: khi nhận tin nhắn (lọc từ khóa, người gửi, khung giờ)'),
          tr('Telegram: tin nhắn, thu hồi, sự kiện nhóm; Telegram Bot: tin nhắn, lệnh, nút bấm, thành viên vào / rời nhóm, yêu cầu vào nhóm…'),
          tr('Dùng chung: Chạy theo lịch hẹn (mỗi ngày, mỗi giờ, mỗi tuần… hoặc tự đặt), Chạy thủ công, Khi nhận thanh toán (Casso / SePay), Khi phần mềm bán hàng gửi webhook (KiotViet / Haravan / Sapo / Nhanh.vn / Pancake, cần khoá xác thực), Webhook bên ngoài, Khi API/ứng dụng gọi'),
        ],
      },
      {
        icon: <MessageCircleIcon className="w-4 h-4 inline" />,
        title: tr('Hành động trên Zalo, Facebook, WhatsApp, Instagram, Telegram'),
        items: [
          tr('Gửi tin nhắn - chèn tên người gửi, nội dung tin… bằng nút "Chèn biến"'),
          tr('Hiệu ứng "đang gõ..." + chờ vài giây → trả lời tự nhiên như người thật'),
          tr('Gửi ảnh, file đính kèm (PDF, Excel...); tìm user bằng SĐT, lấy thông tin người dùng'),
          tr('Chấp nhận / từ chối / gửi lời mời kết bạn; thêm / xoá thành viên nhóm, tạo bình chọn'),
          tr('Gắn / gỡ nhãn, thu hồi, chuyển tiếp, thả cảm xúc, đổi tên gợi nhớ'),
          tr('Facebook, WhatsApp, Instagram, Telegram và Telegram Bot có bộ hành động riêng; "Chuyển tiếp đa kênh" gửi lại tin sang kênh khác'),
          tr('Telegram Bot: menu nút bấm, duyệt người xin vào nhóm, cấm / bỏ cấm / hạn chế thành viên, rời nhóm'),
        ],
      },
      {
        icon: <BrainIcon className="w-4 h-4 inline" />,
        title: tr('Logic & Dữ liệu'),
        items: [
          tr('Rẽ nhánh Đúng/Sai (IF) và Phân nhiều nhánh (Switch) theo giá trị'),
          tr('Lưu giá trị vào biến, Dừng workflow nếu…, Tạm dừng chờ N giây'),
          tr('Lặp qua danh sách: chạy các bước cho từng sản phẩm / đơn / dòng tồn kho (tối đa 100), nhánh "Xong" chạy một lần sau cùng'),
          tr('Chọn đối tượng nhận tin: lấy bạn bè / thành viên nhóm / nhãn / liên hệ CRM để gửi hàng loạt (tự giãn cách 5-10 giây giữa từng người nhận)'),
          tr('Ghép nội dung văn bản, chọn ngẫu nhiên 1 mục, định dạng ngày giờ, đọc dữ liệu JSON'),
        ],
      },
      {
        icon: <BotIcon className="w-4 h-4 inline" />,
        title: tr('AI & Tích hợp ngoài'),
        items: [
          tr('Tạo nội dung bằng AI: dùng Trợ lý AI đã tạo hoặc tự chọn OpenAI, Gemini, Claude, DeepSeek, Grok, Mistral, OpenRouter'),
          tr('Phân loại văn bản bằng AI: tự nhận diện hỏi giá / khiếu nại / hỗ trợ...'),
          tr('Google Sheets: ghi thêm dòng, đọc dữ liệu, cập nhật ô'),
          tr('Gửi tin qua Telegram, Discord, Email; ghi vào Notion Database'),
          tr('Gọi API bên ngoài (HTTP) để kết nối hệ thống khác'),
        ],
      },
      {
        icon: <StoreIcon className="w-4 h-4 inline" />,
        title: tr('POS & Thanh toán'),
        items: [
          tr('KiotViet / Haravan / Sapo / Nhanh.vn / Pancake: tra cứu khách hàng, đơn hàng, sản phẩm, tạo đơn (Sapo có thêm tồn kho); webhook đơn mới / đổi trạng thái kích hoạt "Khi phần mềm bán hàng gửi webhook"'),
          tr('Tra cứu theo SĐT đã lưu của người nhắn; khách chưa lưu SĐT thì không tra cứu (tránh trả nhầm đơn của khách khác)'),
          tr('Casso / SePay: kích hoạt "Khi nhận thanh toán" (báo nhóm nội bộ, Telegram, ghi Sheets), lấy lịch sử giao dịch'),
        ],
      },
      {
        icon: <SettingsIcon className="w-4 h-4 inline" />,
        title: tr('Soạn & chạy thử'),
        items: [
          tr('Kho mẫu: hơn 100 workflow mẫu, có tab Telegram Bot riêng; chọn rồi sửa theo nhu cầu'),
          tr('Nút AI trong trình sửa: trò chuyện với Trợ lý AI để thiết kế hoặc sửa workflow'),
          tr('Mô phỏng: chạy thử không gửi tin thật, xem luồng dạng khung chat'),
          tr('Lịch sử chạy: xem từng lần chạy và lỗi để kiểm tra'),
        ],
      },
    ],
  },
  {
    id: 'integration' as const,
    icon: <LinkIcon className="w-4 h-4" />, title: tr('Tích hợp - Kết nối bên thứ 3'),
    color: 'border-green-500/40 bg-green-900/30',
    badgeColor: 'bg-card text-foreground/80',
    purpose: tr('Kết nối Deplao với phần mềm bán hàng, cổng thanh toán và đơn vị vận chuyển. Tra cứu dữ liệu ngay trong khung chat, nhận thông báo chuyển khoản tự động, kết hợp Workflow để xử lý trọn quy trình.'),
    sections: [
      {
        icon: <ShoppingCartIcon className="w-4 h-4 inline" />,
        title: tr('POS / Bán hàng (5 nền tảng)'),
        items: [
          'KiotViet, Haravan, Sapo, Nhanh.vn, Pancake POS',
          tr('Tra cứu khách hàng, đơn hàng, sản phẩm (giá, tồn kho) và tạo đơn ngay trong hội thoại qua bảng Tích hợp nhanh'),
          tr('Kết nối ở Công cụ → Tích hợp → POS / Bán hàng; bấm Test kết nối để nền tảng hiện trong Tích hợp nhanh'),
          tr('Nhận webhook: KiotViet / Sapo bấm Đăng ký webhook tự động trong trang nền tảng; nền tảng khác đặt khoá xác thực webhook rồi dán Địa chỉ nhận webhook vào phần mềm bán hàng → workflow "Khi phần mềm bán hàng gửi webhook" chạy (webhook sai / thiếu khoá bị từ chối)'),
        ],
      },
      {
        icon: <CreditCardIcon className="w-4 h-4 inline" />,
        title: tr('Thanh toán (2 nền tảng)'),
        items: [
          tr('Casso, SePay (VietQR): nhận thông báo ngay khi có chuyển khoản vào tài khoản'),
          tr('Workflow "Khi nhận thanh toán": tự ghi sổ, báo nhân viên khi có tiền vào (lọc theo số tiền, nội dung chuyển khoản)'),
          tr('Trong hội thoại: Tích hợp nhanh → Lịch sử giao dịch để xem nhanh giao dịch gần nhất'),
        ],
      },
      {
        icon: <TruckIcon className="w-4 h-4 inline" />,
        title: tr('Vận chuyển (Ship Nhanh)'),
        items: [
          tr('Ship Nhanh.vn: miễn phí, giao qua nhiều hãng; kết nối bằng tài khoản Ship Nhanh qua máy chủ Deplao (không dán khoá), gắn page chat vào Ship Nhanh'),
          tr('Tạo vận đơn ngay trong chat bằng nút Tạo vận đơn cạnh Gợi ý AI, hoặc trong Trung tâm Ship Nhanh (nút Ship Nhanh trên thanh trên cùng; toàn trang ở Công cụ → Tích hợp → Ship Nhanh)'),
          tr('Đơn cập nhật realtime kèm thông báo; Gửi cho khách điền mẫu tin báo khách vào ô soạn'),
        ],
      },
      {
        icon: <GlobeIcon className="w-4 h-4 inline" />,
        title: tr('Địa chỉ Internet - nhận thông báo từ bên ngoài'),
        items: [
          tr('Casso / SePay gửi thông báo qua Internet: bật dòng "Thanh toán, tích hợp" ở Cài đặt → Internet & Cloud → Địa chỉ Internet'),
          tr('Cloudflare tự động: địa chỉ cố định; Địa chỉ tạm đổi mỗi lần khởi động lại - phải dán lại vào Casso / SePay'),
          tr('Địa chỉ nhận của từng kết nối nằm ngay trong trang Casso / SePay (nút sao chép)'),
          tr('Website / dịch vụ ngoài kích hoạt Workflow qua dòng "Webhook workflow" ở cùng trang'),
          tr('Chỉ nhận được khi Deplao đang mở'),
        ],
      },
      {
        icon: <LightningIcon className="w-4 h-4 inline" />,
        title: tr('Tích hợp nhanh trong hội thoại'),
        items: [
          tr('Mở bằng nút hình mắt xích trên thanh tiêu đề hội thoại (hoặc ⋯ Thêm tính năng → Tích hợp nhanh)'),
          tr('Ghim thao tác hay dùng ra thanh công cụ ô soạn tin - bấm một lần là mở đúng thao tác, SĐT điền sẵn nếu hội thoại có số'),
          tr('Kết quả hiện ngay trong bảng bên phải - không cần rời khung chat'),
          tr('Máy nhân viên: tra cứu chạy trên máy Boss (kết nối nằm ở Boss), cần quyền Tích hợp'),
        ],
      },
    ],
  },
];

// ─── Combination scenarios ────────────────────────────────────────────────────

const COMBO_SCENARIOS = [
  {
    icon: <DollarIcon className="w-4 h-4" />,
    title: tr('Xác nhận chuyển khoản tự động'),
    tags: ['Tích hợp', 'Workflow'],
    color: 'border-emerald-500/30',
    flow: [
      { icon: <span className="inline-flex items-center gap-0.5"><BrandLogo brand="casso" size={14} /><BrandLogo brand="sepay" size={14} /></span>, text: tr('Casso / SePay báo có CK') },
      { icon: <SettingsIcon className="w-3 h-3" />, text: tr('Khi nhận thanh toán') },
      { icon: <BrandLogo brand="google-sheets" size={14} />, text: 'Ghi Google Sheets' },
      { icon: <MessageCircleIcon className="w-3 h-3" />, text: tr('Báo nhóm Zalo nội bộ') },
    ],
    desc: tr('Khách chuyển khoản → Casso / SePay báo về Deplao → Workflow ghi sổ và báo ngay cho nhân viên để xác nhận đơn, không cần ngồi soát sao kê.'),
  },
  {
    icon: <BotIcon className="w-4 h-4" />,
    title: tr('Chatbot AI tư vấn bán hàng'),
    tags: ['Workflow', 'AI'],
    color: 'border-violet-500/30',
    flow: [
      { icon: <MessageCircleIcon className="w-3 h-3" />, text: tr('Khách nhắn hỏi') },
      { icon: <BrainIcon className="w-3 h-3" />, text: tr('AI phân loại (hỏi giá / CSKH / khiếu nại)') },
      { icon: <BotIcon className="w-3 h-3" />, text: tr('AI soạn câu trả lời') },
      { icon: <EditIcon className="w-3 h-3" />, text: tr('Hiệu ứng đang gõ') },
      { icon: <MessageCircleIcon className="w-3 h-3" />, text: tr('Gửi phản hồi') },
    ],
    desc: tr('Khách nhắn tin → AI phân loại câu hỏi → Trợ lý AI soạn câu trả lời phù hợp → gửi tự động kèm hiệu ứng đang gõ.'),
  },
  {
    icon: <WaveIcon className="w-4 h-4" />,
    title: tr('Chào mừng + phân loại khách mới'),
    tags: ['Workflow', 'CRM'],
    color: 'border-blue-500/30',
    flow: [
      { icon: <UserIcon className="w-3 h-3" />, text: tr('Nhận lời mời KB') },
      { icon: <CheckIcon className="w-3 h-3" />, text: tr('Tự chấp nhận') },
      { icon: <MessageCircleIcon className="w-3 h-3" />, text: tr('Gửi tin chào') },
      { icon: <TagIcon className="w-3 h-3" />, text: tr('Gắn nhãn "Khách mới"') },
      { icon: <BrandLogo brand="google-sheets" size={14} />, text: 'Ghi Google Sheets' },
    ],
    desc: tr('Có người gửi lời mời kết bạn → tự chấp nhận → gửi lời chào + giới thiệu dịch vụ → gắn nhãn CRM → ghi thông tin vào Sheets.'),
  },
  {
    icon: <ShoppingCartIcon className="w-4 h-4" />,
    title: tr('Tra cứu đơn hàng qua tin nhắn'),
    tags: ['Tích hợp', 'Workflow'],
    color: 'border-orange-500/30',
    flow: [
      { icon: <MessageCircleIcon className="w-3 h-3" />, text: tr('Khách nhắn SĐT đặt hàng') },
      { icon: <SearchIcon className="w-3 h-3" />, text: tr('Tra cứu đơn hàng (POS)') },
      { icon: <SettingsIcon className="w-3 h-3" />, text: tr('Rẽ nhánh: tìm thấy?') },
      { icon: <MessageCircleIcon className="w-3 h-3" />, text: tr('Gửi trạng thái đơn') },
    ],
    desc: tr('Khách gửi số điện thoại đặt hàng (hoặc đã lưu SĐT trong thông tin liên hệ) → Workflow tra đơn trên KiotViet / Haravan / Sapo / Nhanh.vn / Pancake → trả lời trạng thái đơn ngay. Nhân viên cũng tra tay được bằng bảng Tích hợp nhanh.'),
  },
  {
    icon: <CampaignIcon className="w-4 h-4" />,
    title: tr('Chiến dịch remarketing theo nhãn'),
    tags: ['CRM'],
    color: 'border-pink-500/30',
    flow: [
      { icon: <ChartIcon className="w-3 h-3" />, text: tr('Chọn KH nhãn "Chưa mua"') },
      { icon: <CampaignIcon className="w-3 h-3" />, text: tr('Tạo chiến dịch') },
      { icon: <EditIcon className="w-3 h-3" />, text: tr('Soạn tin ưu đãi + {name}') },
      { icon: <MessageCircleIcon className="w-3 h-3" />, text: tr('Gửi giãn cách (≤ 60 tin/giờ)') },
      { icon: <TrendingUpIcon className="w-3 h-3" />, text: tr('Theo dõi đã gửi / lỗi') },
    ],
    desc: tr('Chọn người nhận theo nhãn → tạo chiến dịch với nội dung có tên từng khách → gửi tự động, giãn cách để tránh spam → theo dõi tiến độ realtime.'),
  },
  {
    icon: <PackageIcon className="w-4 h-4" />,
    title: tr('Chốt đơn trong chat → vận đơn Ship Nhanh'),
    tags: ['Tích hợp'],
    color: 'border-cyan-500/30',
    flow: [
      { icon: <MessageCircleIcon className="w-3 h-3" />, text: tr('Khách chốt đơn') },
      { icon: <BrandLogo brand="ship-nhanh" size={14} />, text: tr('Tạo vận đơn') },
      { icon: <DollarIcon className="w-3 h-3" />, text: tr('So cước, chọn hãng') },
      { icon: <BellIcon className="w-3 h-3" />, text: tr('Báo khách khi đổi trạng thái') },
    ],
    desc: tr('Khách chốt đơn trong chat → bấm Tạo vận đơn cạnh Gợi ý AI, so cước các hãng rồi Tạo và gửi hãng → bật Tự gửi ở Chăm sóc tự động để Deplao báo khách mỗi khi đơn đổi trạng thái.'),
  },
  {
    icon: <BellIcon className="w-4 h-4" />,
    title: tr('Thông báo đa kênh khi có tiền vào'),
    tags: ['Workflow', 'Tích hợp'],
    color: 'border-amber-500/30',
    flow: [
      { icon: <DollarIcon className="w-3 h-3" />, text: tr('Nhận thanh toán') },
      { icon: <MessageCircleIcon className="w-3 h-3" />, text: tr('Báo nhóm Zalo nội bộ') },
      { icon: <BrandLogo brand="telegram" size={14} />, text: 'Telegram cho admin' },
      { icon: <MailIcon className="w-3 h-3" />, text: tr('Email cho kế toán') },
      { icon: <BrandLogo brand="notion" size={14} />, text: 'Ghi Notion' },
    ],
    desc: tr('Một giao dịch → nhiều hành động cùng lúc: báo nhóm Zalo nội bộ, Telegram cho admin, email cho kế toán và ghi vào Notion.'),
  },
  {
    icon: <TagIcon className="w-4 h-4" />,
    title: tr('Tự động gắn nhãn theo nội dung chat'),
    tags: ['Workflow', 'AI', 'CRM'],
    color: 'border-rose-500/30',
    flow: [
      { icon: <MessageCircleIcon className="w-3 h-3" />, text: tr('Khách nhắn tin') },
      { icon: <BrainIcon className="w-3 h-3" />, text: tr('AI phân loại nội dung') },
      { icon: <TagIcon className="w-3 h-3" />, text: tr('Gắn nhãn tương ứng') },
      { icon: <ChartIcon className="w-3 h-3" />, text: tr('CRM cập nhật') },
    ],
    desc: tr('AI đọc tin nhắn → phân loại (hỏi giá / khiếu nại / khen / hỏi giao hàng) → tự động gắn nhãn CRM phù hợp.'),
  },
];

export function ToolsGuideModal({ onClose }: { onClose: () => void }) {
  const [activeTab, setActiveTab] = useState<'overview' | 'crm' | 'workflow' | 'integration' | 'combo'>('overview');

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }} size="lg" className="max-w-3xl">
        {/* Header */}
        <DialogHeader>
          <div>
            <DialogTitle className="flex items-center gap-2">
              {trx('<0><1/></0> Hướng dẫn - Công cụ nâng cao', { 0: <span />, 1: <BookIcon className="w-4 h-4" /> })}
            </DialogTitle>
            <DialogDescription>{tr('Mô tả chi tiết tính năng và cách phối hợp các công cụ')}</DialogDescription>
          </div>
          <DialogClose />
        </DialogHeader>

        {/* Tabs */}
        <div className="flex border-b border-border/60 px-2 flex-shrink-0 overflow-x-auto gap-0.5">
          {([
            { id: 'overview', icon: <LightbulbIcon className="w-3.5 h-3.5" />, label: tr('Tổng quan') },
            { id: 'crm', icon: <ChartIcon className="w-3.5 h-3.5" />, label: 'CRM' },
            { id: 'workflow', icon: <SettingsIcon className="w-3.5 h-3.5" />, label: 'Workflow' },
            { id: 'integration', icon: <LinkIcon className="w-3.5 h-3.5" />, label: tr('Tích hợp') },
            { id: 'combo', icon: <RefreshIcon className="w-3.5 h-3.5" />, label: tr('Kết hợp') },
          ] as const).map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-2.5 text-11 flex font-medium whitespace-nowrap border-b-2 transition-colors ${
                activeTab === tab.id
                  ? 'border-blue-500 text-blue-400'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              {tab.icon} <span className="ml-1">{tab.label}</span>
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5 space-y-4">

          {/* ── Overview Tab ── */}
          {activeTab === 'overview' && (
            <>
              <div className="bg-muted/30 rounded-xl p-4 flex items-start gap-3">
                <span className="text-2xl leading-none"><SunIcon className="w-4 h-4" /></span>
                <div className="space-y-2">
                  <p className="text-foreground/80 text-xs leading-relaxed">
                    {trx('Ba công cụ <0>CRM</0>, <1>Workflow</1> và <2>Tích hợp</2> phối hợp với nhau tạo thành hệ thống tự động hoá hoàn chỉnh:', { 0: <strong className="text-foreground" />, 1: <strong className="text-foreground" />, 2: <strong className="text-foreground" /> })}
                  </p>
                  <div className="flex items-center gap-2 text-11 flex-wrap">
                    <span className="bg-green-900/30 text-foreground px-2.5 py-1 rounded-lg border border-green-700/40">{trx('<0/> Tích hợp nhận dữ liệu', { 0: <LinkIcon className="w-4 h-4 inline" /> })}</span>
                    <span className="text-muted-foreground">→</span>
                    <span className="bg-purple-900/30 text-foreground px-2.5 py-1 rounded-lg border border-purple-700/40">{trx('<0/> Workflow xử lý logic', { 0: <SettingsIcon className="w-3.5 h-3.5 inline" /> })}</span>
                    <span className="text-muted-foreground">→</span>
                    <span className="bg-blue-900/30 text-blue-300 px-2.5 py-1 rounded-lg border border-blue-700/40">{trx('<0/> CRM quản lý KH', { 0: <ChartIcon className="w-4 h-4 inline" /> })}</span>
                  </div>
                </div>
              </div>

              {/* Summary cards */}
              {TOOLS_GUIDE.map((tool, i) => (
                <button
                  key={i}
                  onClick={() => setActiveTab(tool.id)}
                  className={`w-full border rounded-xl p-4 text-left transition-colors hover:bg-muted/30 ${tool.color} press-lg`}
                >
                  <div className="flex items-center gap-2 mb-2">
                    <span className="text-lg">{tool.icon}</span>
                    <h3 className="text-sm font-bold text-foreground">{tool.title}</h3>
                    <span className="text-muted-foreground ml-auto text-10">{tr('Bấm để xem chi tiết →')}</span>
                  </div>
                  <p className="text-sm text-muted-foreground leading-relaxed">{tool.purpose}</p>
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {tool.sections.map((s, j) => (
                      <span key={j} className={`text-12 px-2 py-0.5 rounded-full ${tool.badgeColor}`}>
                        {s.title}
                      </span>
                    ))}
                  </div>
                </button>
              ))}

              {/* Combo preview */}
              <button
                onClick={() => setActiveTab('combo')}
                className="w-full border border-amber-500/30 bg-amber-900/10 rounded-xl p-4 text-left hover:bg-amber-900/20 transition-colors press-lg"
              >
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-lg"><RefreshIcon className="w-4 h-4" /></span>
                  <h3 className="text-sm font-bold text-foreground">{trx('{{count}} kịch bản kết hợp thực tế', { count: COMBO_SCENARIOS.length })}</h3>
                  <span className="text-muted-foreground ml-auto text-10">{tr('Bấm để xem →')}</span>
                </div>
                <p className="text-xs text-muted-foreground">{tr('Xem các ví dụ phối hợp CRM + Workflow + Tích hợp trong thực tế kinh doanh.')}</p>
              </button>
            </>
          )}

          {/* ── Tool Detail Tabs (CRM / Workflow / Integration) ── */}
          {(activeTab === 'crm' || activeTab === 'workflow' || activeTab === 'integration') && (() => {
            const tool = TOOLS_GUIDE.find(t => t.id === activeTab)!;
            return (
              <>
                <div className={`border rounded-xl p-4 ${tool.color}`}>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-lg">{tool.icon}</span>
                    <h3 className="text-sm font-bold text-foreground">{tool.title}</h3>
                  </div>
                  <p className="text-xs text-foreground/80 leading-relaxed">{tool.purpose}</p>
                </div>

                {tool.sections.map((section, i) => (
                  <div key={i} className="space-y-2">
                    <h4 className="text-xs font-bold text-foreground/80 flex items-center gap-1.5">{section.icon} {section.title}</h4>
                    <ul className="space-y-1 pl-1">
                      {section.items.map((item, j) => (
                        <li key={j} className="flex items-start gap-2 text-xs text-muted-foreground">
                          <span className="text-blue-400 mt-0.5 flex-shrink-0">•</span>
                          <span className="leading-relaxed">{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}

                {/* Related combos */}
                <div className="border-t border-border/60 pt-4 mt-2">
                  <p className="text-10 font-semibold text-muted-foreground uppercase tracking-wider mb-2">{trx('<0/> Kịch bản kết hợp liên quan', { 0: <RefreshIcon className="w-4 h-4 inline" /> })}</p>
                  <div className="space-y-2">
                    {COMBO_SCENARIOS.filter(c =>
                      (activeTab === 'crm' && c.tags.includes('CRM')) ||
                      (activeTab === 'workflow' && c.tags.includes('Workflow')) ||
                      (activeTab === 'integration' && c.tags.includes('Tích hợp'))
                    ).slice(0, 3).map((combo, i) => (
                      <div key={i} className={`border rounded-lg p-3 bg-muted/20 ${combo.color}`}>
                        <div className="flex items-center gap-2 mb-1">
                          <span>{combo.icon}</span>
                          <span className="text-xs font-semibold text-foreground">{combo.title}</span>
                          <div className="flex gap-1 ml-auto">
                            {combo.tags.map(t => (
                              <span key={t} className="text-9 px-1.5 py-0.5 rounded bg-accent/50 text-muted-foreground">{t === 'Tích hợp' ? tr('Tích hợp') : t}</span>
                            ))}
                          </div>
                        </div>
                        <p className="text-11 text-muted-foreground leading-relaxed">{combo.desc}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            );
          })()}

          {/* ── Combo Tab ── */}
          {activeTab === 'combo' && (
            <>
              <div className="bg-muted/30 rounded-xl p-4">
                <p className="text-xs text-foreground/80 leading-relaxed">
                  {trx('Sức mạnh thực sự nằm ở việc <0>kết hợp</0> các công cụ. Dưới đây là {{count}} kịch bản thực tế giúp bạn hình dung cách ứng dụng vào kinh doanh.', { 0: <strong className="text-foreground" />, count: COMBO_SCENARIOS.length })}
                </p>
              </div>

              {COMBO_SCENARIOS.map((combo, i) => (
                <div key={i} className={`border rounded-xl p-4 space-y-2.5 bg-muted/10 ${combo.color}`}>
                  <div className="flex items-center gap-2">
                    <span className="text-lg">{combo.icon}</span>
                    <h3 className="text-xs font-bold text-foreground">{combo.title}</h3>
                    <div className="flex gap-1 ml-auto">
                      {combo.tags.map(t => (
                        <span key={t} className="text-9 px-1.5 py-0.5 rounded bg-accent/50 text-muted-foreground">{t === 'Tích hợp' ? tr('Tích hợp') : t}</span>
                      ))}
                    </div>
                  </div>
                  <p className="text-11 text-muted-foreground leading-relaxed">{combo.desc}</p>
                  {/* Flow diagram */}
                  <div className="flex items-center gap-1.5 text-10 flex-wrap pt-1">
                    {combo.flow.map((step, j) => (
                      <React.Fragment key={j}>
                        {j > 0 && <span className="text-muted-foreground">→</span>}
                        <span className="bg-card text-foreground/80 px-2 py-0.5 rounded-md border border-border/60 whitespace-nowrap inline-flex items-center gap-1">{step.icon} {step.text}</span>
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              ))}
            </>
          )}

        </div>

        {/* Footer */}
        <DialogFooter>
          <Button onClick={onClose}>{tr('Đã hiểu')}</Button>
        </DialogFooter>
    </Dialog>
  );
}
