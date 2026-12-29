import React from 'react';
import ChannelBadge from '@/components/common/avatars/ChannelBadge';
import { Select } from '@/components/ui';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { getAvailableChannels, getChannelLabel, type Channel } from '../../../../configs/channels/channelConfig';
import { tr } from '../../../../shared/i18n';

export type ChannelFilterValue = 'all' | Channel;

/** Filter order: personal Zalo, Messenger, Facebook Page, Telegram, Telegram Bot, WhatsApp, Instagram (only the available ones). */
const FILTER_ORDER: Channel[] = [CHANNEL.ZALO, CHANNEL.FACEBOOK, CHANNEL.FACEBOOK_PAGE, CHANNEL.TELEGRAM_USER, CHANNEL.TELEGRAM_BOT, CHANNEL.WHATSAPP, CHANNEL.INSTAGRAM] as Channel[];
const filterChannels = (): Channel[] => FILTER_ORDER.filter(ch => getAvailableChannels().includes(ch));

/** Channel logo with its name for tooltip and screen readers (the logo alone tells the channels apart). */
export function ChannelMark({ channel, size = 'md' }: { channel: Channel; size?: 'xs' | 'sm' | 'md' }) {
  const label = getChannelLabel(channel);
  return (
    <span role="img" aria-label={label} title={label} className="inline-flex items-center gap-1.5 min-w-0">
      <ChannelBadge channel={channel} size={size} />
    </span>
  );
}

/** The one channel filter, shared by the workflow list and the template store. */
export function ChannelFilterSelect({ value, onChange, wrapperClassName }: {
  value: ChannelFilterValue;
  onChange: (next: ChannelFilterValue) => void;
  wrapperClassName?: string;
}) {
  return (
    <Select
      controlSize="md"
      wrapperClassName={wrapperClassName}
      aria-label={tr('Lọc theo kênh')}
      value={value}
      onChange={e => onChange(e.target.value as ChannelFilterValue)}
    >
      <option value="all">{tr('Tất cả kênh')}</option>
      {filterChannels().map(channel => (
        <option key={channel} value={channel}>
          <span className="flex items-center gap-2"><ChannelBadge channel={channel} size="sm" />{getChannelLabel(channel)}</span>
        </option>
      ))}
    </Select>
  );
}
