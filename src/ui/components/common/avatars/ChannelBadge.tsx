/**
 * ChannelBadge.tsx - Shows the channel badge (Zalo / Facebook Messenger / Facebook Page / Telegram) on avatars, contact cards, etc.
 * The Facebook channel is Messenger chat: it shows the Messenger logo on Messenger's gradient. A Facebook Page shows the blue Facebook
 * "f", so the two are told apart at a glance.
 */

import React, { useId } from 'react';
import { Channel, getChannelColor, getChannelLabel } from '../../../../configs/channels/channelConfig';
import { isZalo, isTelegram, isFacebook, isFacebookPage } from '@/lib/channels/channelHelper';
import { BRAND_LOGOS } from '../brand/brandLogos';
import { rem } from '@/lib/app/uiScale';
import { cn } from '@/lib/cn';

/** Messenger's logo gradient, behind the white Messenger glyph (badges, account pictures without a photo). */
export const MESSENGER_GRADIENT = 'radial-gradient(circle at 20% 100%, #0099FF 0%, #A033FF 60%, #FF5280 90%, #FF7061 100%)';

/** The Messenger glyph: speech bubble with the lightning bolt cut out (Simple Icons "messenger", CC0). */
const MESSENGER_PATH = 'M.001 11.639C.001 4.949 5.241 0 12.001 0S24 4.95 24 11.639c0 6.689-5.24 11.638-12 11.638-1.21 0-2.38-.16-3.47-.46a.96.96 0 00-.64.05l-2.39 1.05a.96.96 0 01-1.35-.85l-.07-2.14a.97.97 0 00-.32-.68A11.39 11.389 0 01.002 11.64zm8.32-2.19l-3.52 5.6c-.35.53.32 1.139.82.75l3.79-2.87c.26-.2.6-.2.87 0l2.8 2.1c.84.63 2.04.4 2.6-.48l3.52-5.6c.35-.53-.32-1.13-.82-.75l-3.79 2.87c-.25.2-.6.2-.86 0l-2.8-2.1a1.8 1.8 0 00-2.61.48z';

/** Facebook's "f" as in its round logo (Simple Icons, CC0): it reaches the bottom of the disc, so it is drawn at the size of the disc. */
const FACEBOOK_F_PATH = 'M10.125 23.927v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385a12.1 12.1 0 0 1-3.749-.001z';
export const FACEBOOK_BLUE = '#1877F2';

/** WhatsApp / Instagram glyphs (Simple Icons, CC0), drawn white on the channel colour. */
const WHATSAPP_PATH = 'M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z';
const INSTAGRAM_PATH = 'M12 0C8.74 0 8.333.015 7.053.072 5.775.132 4.905.333 4.14.63c-.789.306-1.459.717-2.126 1.384S.935 3.35.63 4.14C.333 4.905.131 5.775.072 7.053.012 8.333 0 8.74 0 12s.015 3.667.072 4.947c.06 1.277.261 2.148.558 2.913.306.788.717 1.459 1.384 2.126.667.666 1.336 1.079 2.126 1.384.766.296 1.636.499 2.913.558C8.333 23.988 8.74 24 12 24s3.667-.015 4.947-.072c1.277-.06 2.148-.262 2.913-.558.788-.306 1.459-.718 2.126-1.384.666-.667 1.079-1.335 1.384-2.126.296-.765.499-1.636.558-2.913.06-1.28.072-1.687.072-4.947s-.015-3.667-.072-4.947c-.06-1.277-.262-2.149-.558-2.913-.306-.789-.718-1.459-1.384-2.126C21.319 1.347 20.651.935 19.86.63c-.765-.297-1.636-.499-2.913-.558C15.667.012 15.26 0 12 0zm0 2.16c3.203 0 3.585.016 4.85.071 1.17.055 1.805.249 2.227.415.562.217.96.477 1.382.896.419.42.679.819.896 1.381.164.422.36 1.057.413 2.227.057 1.266.07 1.646.07 4.85s-.015 3.585-.074 4.85c-.061 1.17-.256 1.805-.421 2.227-.224.562-.479.96-.899 1.382-.419.419-.824.679-1.38.896-.42.164-1.065.36-2.235.413-1.274.057-1.649.07-4.859.07-3.211 0-3.586-.015-4.859-.074-1.171-.061-1.816-.256-2.236-.421-.569-.224-.96-.479-1.379-.899-.421-.419-.69-.824-.9-1.38-.165-.42-.359-1.065-.42-2.235-.045-1.26-.061-1.649-.061-4.844 0-3.196.016-3.586.061-4.861.061-1.17.255-1.814.42-2.234.21-.57.479-.96.9-1.381.419-.419.81-.689 1.379-.898.42-.166 1.051-.361 2.221-.421 1.275-.045 1.65-.06 4.859-.06l.045.03zm0 3.678c-3.405 0-6.162 2.76-6.162 6.162 0 3.405 2.76 6.162 6.162 6.162 3.405 0 6.162-2.76 6.162-6.162 0-3.405-2.76-6.162-6.162-6.162zM12 16c-2.21 0-4-1.79-4-4s1.79-4 4-4 4 1.79 4 4-1.79 4-4 4zm7.846-10.405c0 .795-.646 1.44-1.44 1.44-.795 0-1.44-.646-1.44-1.44 0-.794.646-1.439 1.44-1.439.793-.001 1.44.645 1.44 1.439z';
/** Instagram's brand gradient, behind the white glyph. */
export const INSTAGRAM_GRADIENT = 'radial-gradient(circle at 30% 107%, #fdf497 0%, #fdf497 5%, #fd5949 45%, #d6249f 60%, #285AEB 90%)';

interface Props {
  channel: Channel;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

const SIZE_MAP = {
  xs: 'w-3.5 h-3.5',
  sm: 'w-4 h-4',
  md: 'w-5 h-5',
};

const ICON_SIZE = {
  xs: 8,
  sm: 10,
  md: 12,
};

/**
 * Colour the badge sits on, used for the ring around the Telegram Bot robot. A container whose surface is not the card
 * colour sets `--badge-ring` (an `r g b` token, e.g. `[--badge-ring:var(--sidebar)]`); the default is the card.
 */
export const BADGE_RING_COLOR = 'rgb(var(--badge-ring, var(--card)))';

/**
 * Telegram Bot badge = the Telegram badge plus a robot mark on its bottom-right corner (rem at the 16 px root): mark size,
 * how far it sticks out of the badge box, and the width of the ring around it. The Telegram circle keeps the size and
 * place of the plain Telegram badge, so both line up in lists.
 */
const BOT_MARK = {
  xs: { size: 0.5, out: 0.125, ring: 0.09375 },
  sm: { size: 0.5625, out: 0.125, ring: 0.125 },
  md: { size: 0.6875, out: 0.125, ring: 0.125 },
};

export function ZaloIcon({ size = 10 }: { size?: number }) {
  return (
    <svg width={rem(size)} height={rem(size)} viewBox="0 0 80 80" fill="none">
      <path d="M80,18v44c0,5-2,9.5-5.3,12.8C71.4,78,66.9,80,62,80H18C8.1,80,0,71.9,0,62V18C0,8.1,8.1,0,18,0h44C71.9,0,80,8.1,80,18z" fill="#2B6AFF"/>
      <path d="M80,18v44c0,5-2,9.5-5.3,12.8H33c-9.9,0-18-8.1-18-18V13.9C15,8.3,17.6,3.3,21.6,0H62C71.9,0,80,8.1,80,18z" fill="#FFFFFF"/>
      <path d="M37.5,58l23.1-33.3v-0.3h-21v-9.1h35.2v6.3L52.2,54.5v0.3h23v9.1H37.5V58z" fill="#2B6AFF"/>
    </svg>
  );
}

/** Icon of the Facebook Messenger channel: the white Messenger glyph, drawn on MESSENGER_GRADIENT. */
export function FacebookIcon({ size = 10 }: { size?: number }) {
  return (
    <svg width={rem(size)} height={rem(size)} viewBox="0 0 24 24">
      <path fill="#FFFFFF" fillRule="evenodd" d={MESSENGER_PATH} />
    </svg>
  );
}

/** The Messenger logo in its colours (gradient bubble, white bolt), for big channel cards on a plain background. */
export function MessengerLogo({ size = 32 }: { size?: number }) {
  const gradientId = `messenger-logo-${useId().replace(/:/g, '')}`;
  return (
    <svg width={rem(size)} height={rem(size)} viewBox="0 0 24 24">
      <defs>
        <radialGradient id={gradientId} cx="0.2" cy="1" r="1.2">
          <stop offset="0" stopColor="#0099FF" />
          <stop offset="0.6" stopColor="#A033FF" />
          <stop offset="0.9" stopColor="#FF5280" />
          <stop offset="1" stopColor="#FF7061" />
        </radialGradient>
      </defs>
      <path fill={`url(#${gradientId})`} fillRule="evenodd" d={MESSENGER_PATH} />
    </svg>
  );
}

/** The white "f" of a Facebook Page. `size` is the size of the blue disc around it. */
export function FacebookPageIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={rem(size)} height={rem(size)} viewBox="0 0 24 24">
      <path fill="#FFFFFF" d={FACEBOOK_F_PATH} />
    </svg>
  );
}

/** The round Facebook logo in its colours, for big channel cards and tiles. */
function FacebookLogo({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={rem(size)} height={rem(size)} viewBox="0 0 24 24" className={`shrink-0 ${className ?? ''}`} aria-hidden>
      <circle cx="12" cy="12" r="12" fill={FACEBOOK_BLUE} />
      <path fill="#FFFFFF" d={FACEBOOK_F_PATH} />
    </svg>
  );
}

export function WhatsAppIcon({ size = 10 }: { size?: number }) {
  return (
    <svg width={rem(size)} height={rem(size)} viewBox="0 0 24 24">
      <path fill="#FFFFFF" d={WHATSAPP_PATH} />
    </svg>
  );
}

export function InstagramIcon({ size = 10 }: { size?: number }) {
  return (
    <svg width={rem(size)} height={rem(size)} viewBox="0 0 24 24">
      <path fill="#FFFFFF" d={INSTAGRAM_PATH} />
    </svg>
  );
}

/** Neutral glyph for a channel this build does not know: a plain chat bubble, never another channel's mark. */
function GenericChannelIcon({ size = 10 }: { size?: number }) {
  return (
    <svg width={rem(size)} height={rem(size)} viewBox="0 0 24 24" fill="#FFFFFF">
      <path d="M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
    </svg>
  );
}

export function TelegramIcon({ size = 10 }: { size?: number }) {
  return (
      <svg width={rem(size)} height={rem(size)} viewBox="0 0 24 24" fill="#ffffff">
        <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/>
      </svg>
  );
}

/**
 * Robot head on a round mark in the channel colour (24 × 24): the corner of the Telegram Bot badge. A ring in the surface
 * colour (BADGE_RING_COLOR) sets it off from the Telegram circle and from a picture of the same blue behind it.
 */
function BotCornerMark({ color, ring, style }: { color: string; ring: number; style: React.CSSProperties }) {
  return (
    <span
      aria-hidden
      className="absolute rounded-full"
      style={{ ...style, boxShadow: `0 0 0 ${ring}rem ${BADGE_RING_COLOR}` }}
    >
      <svg viewBox="0 0 24 24" className="block size-full">
        <circle cx="12" cy="12" r="12" fill={color} />
        <g transform="translate(12 12) scale(0.68) translate(-12 -11.5)">
          <circle cx="12" cy="3.75" r="2.25" fill="#fff" />
          <rect x="10.9" y="5" width="2.2" height="4" fill="#fff" />
          <rect x="3" y="8.5" width="18" height="13" rx="3.5" fill="#fff" />
          <circle cx="8.5" cy="15" r="2" fill={color} />
          <circle cx="15.5" cy="15" r="2" fill={color} />
        </g>
      </svg>
    </span>
  );
}

/** Large Zalo mark: blue rounded square, white speech bubble inset on every side, blue Z inside (ZaloIcon is for small badges). */
function ZaloLogo({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={rem(size)} height={rem(size)} viewBox="0 0 48 48" className={`shrink-0 ${className ?? ''}`} aria-hidden>
      <rect width="48" height="48" rx="10.5" fill="#0068FF" />
      <path fill="#FFFFFF" d="M18 10h12a9 9 0 0 1 9 9v6a9 9 0 0 1-9 9H19l-8 5.5 2.2-7.6Q9.3 29.4 9 25v-6a9 9 0 0 1 9-9z" />
      <path d="M18.5 18.5h11l-11 9.5h11" fill="none" stroke="#0068FF" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Neutral round logo for an unknown channel. */
function GenericChannelLogo({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-muted-foreground ${className ?? ''}`}
      style={{ width: rem(size), height: rem(size) }}
    >
      <GenericChannelIcon size={size * 0.55} />
    </span>
  );
}

/** Big full-colour channel logo (no badge circle), for cards and tiles. `size` is px at the 16 px root. */
export function ChannelLogo({ channel, size = 24, className }: { channel: Channel; size?: number; className?: string }) {
  if (channel === 'zalo') return <ZaloLogo size={size} className={className} />;
  if (channel === 'facebook') return <MessengerLogo size={size} />;
  if (channel === 'facebook_page') return <FacebookLogo size={size} className={className} />;
  const logoKey = channel === 'whatsapp' ? 'whatsapp'
    : channel === 'instagram' ? 'instagram'
    : channel === 'telegram_bot' ? 'telegram-bot'
    : channel === 'telegram_user' ? 'telegram'
    : undefined;
  if (!logoKey) return <GenericChannelLogo size={size} className={className} />;
  const logo = BRAND_LOGOS[logoKey];
  return (
    <img
      src={logo.src}
      alt=""
      aria-hidden
      draggable={false}
      className={`inline-block shrink-0 ${className ?? ''}`}
      style={{ width: rem(size), height: rem(size) }}
    />
  );
}

/** Colour of a channel, tolerating a value outside the union (stale data). */
function CHANNEL_COLOR_SAFE(channel: Channel): string {
  try { return getChannelColor(channel) ?? '#888888'; } catch { return '#888888'; }
}

export default function ChannelBadge({ channel, size = 'md', className = '' }: Props) {
  const color = CHANNEL_COLOR_SAFE(channel);
  const sizeClass = SIZE_MAP[size];
  const iconSize = ICON_SIZE[size];

  // Telegram Bot: the Telegram badge as is (full size), with the robot mark on its corner inside its own ring (the mark
  // overhangs the box a little, outside the layout, so nothing moves).
  if (channel === 'telegram_bot') {
    const mark = BOT_MARK[size];
    return (
      <span className={cn('relative inline-flex shrink-0', sizeClass, className)} title={getChannelLabel(channel)}>
        <span
          className="flex size-full items-center justify-center rounded-full border border-border"
          style={{ backgroundColor: color }}
        >
          <TelegramIcon size={iconSize} />
        </span>
        <BotCornerMark
          color={color}
          ring={mark.ring}
          style={{ width: `${mark.size}rem`, height: `${mark.size}rem`, right: `-${mark.out}rem`, bottom: `-${mark.out}rem` }}
        />
      </span>
    );
  }

  const renderIcon = () => {
    if (isZalo(channel)) return <ZaloIcon size={iconSize} />;
    if (isTelegram(channel)) return <TelegramIcon size={iconSize} />;
    if (isFacebook(channel)) return <FacebookIcon size={iconSize} />;
    if (isFacebookPage(channel)) return <svg viewBox="0 0 24 24" className="size-full"><path fill="#FFFFFF" d={FACEBOOK_F_PATH} /></svg>;
    if (channel === 'whatsapp') return <WhatsAppIcon size={iconSize} />;
    if (channel === 'instagram') return <InstagramIcon size={iconSize} />;
    return <GenericChannelIcon size={iconSize} />;
  };
  const known = channel === 'zalo' || channel === 'facebook' || channel === 'facebook_page' || channel === 'telegram_user' || channel === 'whatsapp' || channel === 'instagram';
  const background = isFacebook(channel) ? { background: MESSENGER_GRADIENT }
    : channel === 'instagram' ? { background: INSTAGRAM_GRADIENT }
    : known ? { backgroundColor: color }
    : undefined;

  return (
    <span
      className={`inline-flex items-center justify-center rounded-full border border-border ${known ? '' : 'bg-muted-foreground'} ${sizeClass} ${className}`}
      style={background}
      title={getChannelLabel(channel as Channel)}
    >
      {renderIcon()}
    </span>
  );
}

/** Positioned badge for avatars - absolute bottom-right */
export function ChannelBadgeOverlay({ channel, size = 'xs' }: Props) {
  return (
    <ChannelBadge
      channel={channel}
      size={size}
      className="absolute -bottom-0.5 -right-0.5"
    />
  );
}

