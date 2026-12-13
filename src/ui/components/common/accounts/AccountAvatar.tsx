/**
 * Shared chat account avatar (Settings, account picker, Employees, Proxy…): the account picture; without a picture, the
 * first letter on a neutral background (no gradient), with the channel badge in the bottom corner. Size 20 (stacked, picker button) has no
 * badge; `className` sets the border when stacked. A picture that fails to load is fetched again (AccountAvatarImage).
 * Size 24 is the trigger of the pickers (smaller badge); `ringed` draws the badge with a ring in the popover colour for the list rows.
 */
import React from 'react';
import { cn } from '@/lib/cn';
import ChannelBadge, { ChannelBadgeOverlay } from '@/components/common/avatars/ChannelBadge';
import { AccountAvatarImage } from '@/components/common/accounts/AccountAvatarImage';
import { AccountFallbackAvatar } from '@/components/common/accounts/AccountFallbackAvatar';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { resolveAccountChannel } from '../../../../configs/channels/channelConfig';

export type AccountAvatarSize = 20 | 24 | 32 | 40;

const BOX: Record<AccountAvatarSize, string> = {
  20: 'h-5 w-5',
  24: 'h-6 w-6',
  32: 'h-8 w-8',
  40: 'h-10 w-10',
};

/** Ring of the badge in the popover colour, so it cuts out of the row it sits on (the Telegram Bot robot ring follows it). */
const BADGE_RING = 'shadow-[0_0_0_1.5px_rgb(var(--popover))] [--badge-ring:var(--popover)]';

export function AccountAvatar({ account, size = 32, className, ringed = false }: {
  account: Pick<AccountInfo, 'zalo_id' | 'full_name' | 'avatar_url' | 'channel'>;
  size?: AccountAvatarSize;
  className?: string;
  /** Badge ringed in the popover colour (picker rows) */
  ringed?: boolean;
}) {
  const box = BOX[size];
  const channel = resolveAccountChannel(account);
  const customBadge = size === 24 || ringed;
  return (
    <span className={`relative ${box} flex-shrink-0 rounded-full${className ? ` ${className}` : ''}`}>
      <AccountAvatarImage account={account} className={`${box} rounded-full object-cover`}
        fallback={
          // First letter on a neutral background; a phone number / id as name gets a person silhouette instead
          <AccountFallbackAvatar account={account} variant="neutral" className={cn(box, 'rounded-full', size === 20 && 'text-9')} />
        } />
      {size !== 20 && (customBadge ? (
        // Badge at the demo offset (-0.1875rem); the 24 size uses a 0.75rem badge.
        <span className={cn(
          'absolute -bottom-[0.1875rem] -right-[0.1875rem] flex rounded-full',
          size === 24 && '[&>span]:size-3',
          ringed && BADGE_RING,
        )}>
          <ChannelBadge channel={channel} size="xs" />
        </span>
      ) : (
        <ChannelBadgeOverlay channel={channel} size="xs" />
      ))}
    </span>
  );
}
