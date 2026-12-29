/**
 * Marks on the picture of a conversation while several accounts are listed together (merged inbox, search over several
 * accounts): the channel on the top-left corner, the account's picture on the bottom-right one. The parent is the picture's
 * `relative` box.
 */
import React from 'react';
import { ChannelBadgeOverlay } from '@/components/common/avatars/ChannelBadge';
import { AccountAvatarImage } from '@/components/common/accounts/AccountAvatarImage';
import { AccountFallbackAvatar } from '@/components/common/accounts/AccountFallbackAvatar';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { resolveAccountChannel } from '../../../../configs/channels/channelConfig';

export function ConversationAccountMarks({ account, channel }: {
  account?: Pick<AccountInfo, 'zalo_id' | 'full_name' | 'avatar_url' | 'channel'> | null;
  /** Channel saved with the conversation, used only when its account is not known (the account's own channel is the right one). */
  channel?: string;
}) {
  return (
    <>
      {account && (
        <span
          className="absolute -bottom-1.5 -right-1.5 z-10 size-5 overflow-hidden rounded-full border border-border"
          title={account.full_name || account.zalo_id}
        >
          <AccountAvatarImage account={account} className="size-full object-cover"
            fallback={<AccountFallbackAvatar account={account} variant="letter" className="text-9" />} />
        </span>
      )}
      <span className="absolute left-1 top-1 z-10">
        <ChannelBadgeOverlay channel={resolveAccountChannel({ channel: account?.channel || channel })} size="sm" />
      </span>
    </>
  );
}
