import React from 'react';
import { useAppStore } from '@/store/app/appStore';
import { useShallow } from 'zustand/react/shallow';
import { useAccountStore } from '@/store/accounts/accountStore';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { PhoneIcon } from '../icons';
import { Channel, getChannelLabel, getChannelColor } from '../../../../configs/channels/channelConfig';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

/**
 * AccountSwitcherOverlay - Ctrl+Tab quick account switcher
 *
 * Shows the account list as horizontal cards in the middle of the screen.
 * Like Windows Alt+Tab: hold Ctrl + Tab to navigate, release Ctrl to select.
 * Index 0 = "Tất cả tài khoản" (All accounts) (virtual), indices 1..N = accounts[0..N-1].
 * More cards than fit: the row slides so the selected card stays in the middle, faded edges show there are more.
 */
export default function AccountSwitcherOverlay() {
  const { accountSwitcherOpen, accountSwitcherIndex, mergedInboxMode } = useAppStore(useShallow(s => ({
    accountSwitcherOpen: s.accountSwitcherOpen, accountSwitcherIndex: s.accountSwitcherIndex,
    mergedInboxMode: s.mergedInboxMode,
  })));
  const { accounts } = useAccountStore(useShallow(s => ({
    accounts: s.accounts,
  })));
  const theme = useAppStore(s => s.theme);
  const isLight = theme === 'light';

  // Normal mode: accounts[] directly. Merged mode: ["Tất cả" (All), ...accounts]
  const totalItems = mergedInboxMode ? accounts.length + 1 : accounts.length;

  // Many accounts: keep the selected card in view (centered). Opening jumps straight to it, each Tab slides to the next one.
  const scrollerRef = React.useRef<HTMLDivElement>(null);
  const shownRef = React.useRef(false);
  const [edges, setEdges] = React.useState({ left: false, right: false });
  React.useLayoutEffect(() => {
    if (!accountSwitcherOpen) {
      shownRef.current = false;
      return;
    }
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    const card = scroller.querySelector<HTMLElement>(`[data-switcher-index="${accountSwitcherIndex}"]`);
    const left = card
      ? Math.min(max, Math.max(0, card.offsetLeft + card.offsetWidth / 2 - scroller.clientWidth / 2))
      : Math.min(max, scroller.scrollLeft);
    // Wrapping from the last card back to the first (a jump across the row) moves at once, like Alt+Tab; one step slides
    const far = Math.abs(left - scroller.scrollLeft) > scroller.clientWidth / 2;
    scroller.scrollTo({ left, behavior: shownRef.current && !far ? 'smooth' : 'auto' });
    shownRef.current = true;
    const next = { left: left > 1, right: left < max - 1 };
    setEdges(prev => (prev.left === next.left && prev.right === next.right ? prev : next));
  }, [accountSwitcherOpen, accountSwitcherIndex, totalItems]);

  if (!accountSwitcherOpen || accounts.length === 0) return null;

  const fade = (on: boolean) => (on ? '3rem' : '0px');
  const edgeMask = edges.left || edges.right
    ? `linear-gradient(to right, transparent 0, #000 ${fade(edges.left)}, #000 calc(100% - ${fade(edges.right)}), transparent 100%)`
    : undefined;

  /** Get the real account for a virtual index (null if it is "Tất cả" (All) in merged mode) */
  const getAcc = (vi: number) => mergedInboxMode ? accounts[vi - 1] ?? null : accounts[vi] ?? null;

  const renderCard = (virtualIdx: number) => {
    const sel = virtualIdx === accountSwitcherIndex;
    if (virtualIdx === 0 && mergedInboxMode) {
      // "Tất cả tài khoản" (All accounts) virtual card (merged mode only)
      return (
        <div
          key="__all__"
          data-switcher-index={virtualIdx}
          className={`flex flex-col items-center gap-2 p-4 rounded-2xl transition-[background-color,border-color,box-shadow,opacity,transform] duration-150 min-w-40 ${
            sel
              ? isLight
                ? 'bg-white/90 border-2 border-blue-500 shadow-xl shadow-blue-500/20 scale-105'
                : 'bg-muted/90 border-2 border-blue-500 shadow-xl shadow-blue-500/20 scale-105'
              : isLight
                ? 'bg-white/60 border border-gray-300/50 opacity-60 hover:opacity-80'
                : 'bg-card/60 border border-input/50 opacity-60 hover:opacity-80'
          }`}
        >
          {/* All-accounts icon */}
          <div className="w-14 h-14 rounded-full flex items-center justify-center bg-gradient-to-br from-blue-400 to-purple-500">
            <svg width="1.375rem" height="1.375rem" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
              <circle cx="9" cy="7" r="4"/>
              <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
              <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
            </svg>
          </div>

          {/* Title */}
          <p className={`text-sm font-semibold text-center truncate w-full max-w-[8.75rem] ${
            isLight ? 'text-gray-800' : 'text-foreground'
          }`}>
            {tr('Tất cả tài khoản')}
          </p>

          {/* Hint */}
          <p className={`text-10 text-center truncate w-full max-w-[8.75rem] ${
            isLight ? 'text-muted-foreground' : 'text-muted-foreground'
          }`}>
            {mergedInboxMode ? tr('Hiện tất cả hội thoại') : tr('{{count}} tài khoản', { count: accounts.length })}
          </p>

          {/* Empty spacing to align with account cards */}
          <div className="h-3.5" />
        </div>
      );
    }

    // Account card (virtualIdx = 1..N → accounts[0..N-1])
    const acc = getAcc(virtualIdx);
    if (!acc) return null;

    const channel = (acc.channel || CHANNEL.ZALO) as string;
    const channelLabel = getChannelLabel(channel as Channel);
    const channelColor = getChannelColor(channel as Channel);

    const cardBg = sel
      ? isLight
        ? 'bg-white/90 border-2 border-blue-500 shadow-xl shadow-blue-500/20 scale-105'
        : 'bg-muted/90 border-2 border-blue-500 shadow-xl shadow-blue-500/20 scale-105'
      : isLight
        ? 'bg-white/60 border border-gray-300/50 opacity-60 hover:opacity-80'
        : 'bg-card/60 border border-input/50 opacity-60 hover:opacity-80';

    return (
      <div
        key={acc.zalo_id}
        data-switcher-index={virtualIdx}
        className={`flex flex-col items-center gap-2 p-4 rounded-2xl transition-[background-color,border-color,box-shadow,opacity,transform] duration-150 min-w-40 ${cardBg}`}
      >
        {/* Avatar */}
        <div className="relative">
          {acc.avatar_url ? (
            <img
              src={toLocalMediaUrl(acc.avatar_url)}
              alt={acc.full_name}
              className="w-14 h-14 rounded-full object-cover"
            />
          ) : (
            <div className="w-14 h-14 rounded-full flex items-center justify-center text-white text-xl font-bold bg-blue-600">
              {(acc.full_name || 'A').charAt(0).toUpperCase()}
            </div>
          )}
          {/* Channel badge */}
          <span
            className="absolute -bottom-1 -right-1 text-9 px-1.5 py-0.5 rounded-full font-semibold border leading-none"
            style={{ backgroundColor: channelColor, color: '#fff', borderColor: isLight ? '#e5e7eb' : '#1f2937' }}
          >
            {channelLabel}
          </span>
        </div>

        {/* Name */}
        <p className={`text-sm font-semibold text-center truncate w-full max-w-[8.75rem] ${
          isLight ? 'text-gray-800' : 'text-foreground'
        }`}>
          {acc.full_name}
        </p>

        {/* UID */}
        <p className={`text-10 font-mono truncate w-full max-w-[8.75rem] text-center ${
          isLight ? 'text-muted-foreground' : 'text-muted-foreground'
        }`}>
          {trx('ID: {{zalo_id}}', { zalo_id: acc.zalo_id })}
        </p>

        {/* Phone */}
        {acc.phone && (
          <p className={`text-10 truncate w-full max-w-[8.75rem] text-center ${
            isLight ? 'text-muted-foreground' : 'text-muted-foreground'
          }`}>
            <PhoneIcon className="w-3 h-3 inline" /> {acc.phone}
          </p>
        )}
      </div>
    );
  };

  return (
    <div className={`fixed inset-0 z-[9999] flex items-center justify-center ${
      isLight ? 'bg-white/60 backdrop-blur-sm' : 'bg-black/50 backdrop-blur-sm'
    }`}>
      <div ref={scrollerRef} className="relative flex items-center gap-4 px-6 py-8 overflow-x-auto max-w-[90vw]"
        style={{ scrollbarWidth: 'none', maskImage: edgeMask, WebkitMaskImage: edgeMask }}>
        {Array.from({ length: totalItems }, (_, i) => renderCard(i))}
      </div>
    </div>
  );
}
