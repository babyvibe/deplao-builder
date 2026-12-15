import React from 'react';
import { useAppStore } from '@/store/app/appStore';
import { useShallow } from 'zustand/react/shallow';
import { useAccountStore } from '@/store/accounts/accountStore';
import { PhoneIcon } from '../icons';
import ChannelBadge from '../avatars/ChannelBadge';
import { AccountAvatarImage } from './AccountAvatarImage';
import { AccountFallbackAvatar } from './AccountFallbackAvatar';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { switcherAccountAt, switcherAccounts, switcherItemCount } from '@/lib/accounts/accountSwitcher';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

/**
 * AccountSwitcherOverlay - Ctrl+Tab quick account switcher
 *
 * Shows the account list as horizontal cards in the middle of the screen.
 * Like Windows Alt+Tab: hold Ctrl + Tab to navigate, release Ctrl to select. The channel is the logo on the avatar corner, as in
 * the rail and the account list.
 * Merged mode: index 0 = "Tất cả tài khoản" (All accounts) (virtual), indices 1..N = the merged accounts only (the same list as
 * the store actions, lib/accounts/accountSwitcher).
 * More cards than fit: the row slides so the selected card stays in the middle, faded edges show there are more.
 */
export default function AccountSwitcherOverlay() {
  const { accountSwitcherOpen, accountSwitcherIndex, mergedInboxMode, mergedInboxAccounts } = useAppStore(useShallow(s => ({
    accountSwitcherOpen: s.accountSwitcherOpen, accountSwitcherIndex: s.accountSwitcherIndex,
    mergedInboxMode: s.mergedInboxMode, mergedInboxAccounts: s.mergedInboxAccounts,
  })));
  const allAccounts = useAccountStore(s => s.accounts);
  const theme = useAppStore(s => s.theme);
  const isLight = theme === 'light';

  // Normal mode: every account. Merged mode: ["Tất cả" (All), ...the merged accounts]
  const accounts = React.useMemo(
    () => switcherAccounts(allAccounts, { mergedInboxMode, mergedInboxAccounts }),
    [allAccounts, mergedInboxMode, mergedInboxAccounts],
  );
  const totalItems = switcherItemCount(accounts.length, mergedInboxMode);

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
  const getAcc = (vi: number) => switcherAccountAt(accounts, mergedInboxMode, vi);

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

    // --badge-ring = the card colour under the channel logo (the ring of the Telegram Bot robot)
    const cardBg = sel
      ? isLight
        ? 'bg-white/90 border-2 border-blue-500 shadow-xl shadow-blue-500/20 scale-105 [--badge-ring:var(--card)]'
        : 'bg-muted/90 border-2 border-blue-500 shadow-xl shadow-blue-500/20 scale-105 [--badge-ring:var(--muted)]'
      : isLight
        ? 'bg-white/60 border border-gray-300/50 opacity-60 hover:opacity-80 [--badge-ring:var(--card)]'
        : 'bg-card/60 border border-input/50 opacity-60 hover:opacity-80 [--badge-ring:var(--card)]';

    return (
      <div
        key={acc.zalo_id}
        data-switcher-index={virtualIdx}
        className={`flex flex-col items-center gap-2 p-4 rounded-2xl transition-[background-color,border-color,box-shadow,opacity,transform] duration-150 min-w-40 ${cardBg}`}
      >
        {/* Avatar: the same picture and letter fallback as the rail, the channel logo on its top-left corner */}
        <div className="relative">
          <div className="size-14 overflow-hidden rounded-full ring-1 ring-foreground/10">
            <AccountAvatarImage account={acc} alt={acc.full_name} className="h-full w-full object-cover"
              fallback={<AccountFallbackAvatar account={acc} variant="letter" className="text-xl" />} />
          </div>
          <div className="pointer-events-none absolute -left-1 -top-1 z-10">
            <ChannelBadge channel={(acc.channel as any) || CHANNEL.ZALO} size="md" />
          </div>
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
