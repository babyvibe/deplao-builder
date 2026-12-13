/**
 * Shared building blocks of the Ship Nhanh center: tones, chips, toolbars, tiles, page rows and the header row.
 * Every tab of the center renders with these pieces, so the popup and the full page stay visually identical.
 */
import React, { useMemo } from 'react';
import { BrandLogo } from '@/components/common/brand/BrandLogo';
import { cn } from '@/lib/cn';
import { Button, Card } from '@/components/ui';
import type { ControlSize } from '@/components/ui/input';
import { AccountAvatar } from '@/components/common/accounts/AccountAvatar';
import AccountSelect, { type SelectableAccount } from '@/components/common/accounts/AccountSelect';
import {
  AlertIcon, ArrowLeftIcon, CloseIcon, HelpCircleIcon,
} from '@/components/common/icons';
import { useAccountStore } from '@/store/accounts/accountStore';
import { tr } from '../../../../../shared/i18n';
import type { NhanhShipPage, NhanhShipStatus } from '../../../../../shared/integrations/nhanhship/types';
import { shipGroupColorClass, shipGroupLabel } from '@/lib/integrations/nhanhship/statusDisplay';
import { accountOf, pageDisplayName, shipChannelLabel } from './display';

/** Semantic colour of a chip / tile: readable on white and on the dark background. */
export type Tone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'info';

/** Text colour of a tone (pairs that keep AA contrast on the light and the dark theme). */
export const TONE_TEXT: Record<Tone, string> = {
  neutral: 'text-muted-foreground',
  primary: 'text-primary',
  success: 'text-green-700 dark:text-green-400',
  warning: 'text-amber-700 dark:text-amber-400',
  danger: 'text-red-700 dark:text-red-400',
  info: 'text-sky-700 dark:text-sky-400',
};

/** Soft background of a tone, paired with TONE_TEXT. */
export const TONE_SOFT: Record<Tone, string> = {
  neutral: 'bg-muted',
  primary: 'bg-primary/10',
  success: 'bg-green-500/15',
  warning: 'bg-amber-500/15',
  danger: 'bg-red-500/15',
  info: 'bg-sky-500/15',
};

const BADGE_BOX = 'inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 h-5 text-[0.6875rem] font-medium leading-none';

/** Small pill with a soft background: connection state, channel name, ticket answer state. */
export function ToneBadge({ tone = 'neutral', dot, className, children }: {
  tone?: Tone;
  /** Small dot in the current text colour, before the label. */
  dot?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span className={cn(BADGE_BOX, TONE_SOFT[tone], TONE_TEXT[tone], className)}>
      {dot ? <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-current" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

/** Order status chip: same box as ToneBadge, colours from the shared ship status table. */
export function StatusBadge({ group, className }: { group: string | null | undefined; className?: string }) {
  return (
    <span className={cn(BADGE_BOX, shipGroupColorClass(group), className)}>
      {shipGroupLabel(group)}
    </span>
  );
}

/** Count bubble used by the center tabs and chips; on the active tab it inverts to the primary foreground. */
export function CountPill({ value, tone = 'neutral', active, className }: {
  value: number;
  tone?: Tone;
  /** The tab is selected: white-ish bubble on the primary background. */
  active?: boolean;
  className?: string;
}) {
  return (
    <span className={cn(
      'inline-flex h-[1.125rem] min-w-[1.125rem] items-center justify-center rounded-full px-1 text-[0.625rem] font-semibold leading-none tabular-nums',
      active ? 'bg-primary-foreground/20 text-primary-foreground' : cn(TONE_SOFT[tone], TONE_TEXT[tone]),
      className,
    )}>
      {value}
    </span>
  );
}

/** First row of every center tab: a title, one short description line and the actions on the right. */
export function SectionToolbar({ title, description, actions, className }: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('mb-4 flex flex-wrap items-center gap-3', className)}>
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {description != null && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </div>
      {actions != null && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

type TileIconProp = React.ComponentType<{ className?: string }> | React.ReactNode;

function renderTileIcon(icon: TileIconProp) {
  if (typeof icon === 'function') {
    const IconComponent = icon as React.ComponentType<{ className?: string }>;
    return <IconComponent className="h-4 w-4" />;
  }
  return <span className="inline-flex [&>svg]:h-4 [&>svg]:w-4">{icon as React.ReactNode}</span>;
}

/**
 * One number with a label and a short hint. `icon` takes an icon component (e.g. PackageIcon) or an element;
 * with `onClick` the whole tile is a button (Overview "Cần xử lý" opens the orders tab).
 */
export function StatTile({ icon, label, value, hint, tone = 'neutral', onClick, title, className }: {
  icon?: TileIconProp;
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: Tone;
  onClick?: () => void;
  title?: string;
  className?: string;
}) {
  const body = (
    <>
      <div className="flex min-w-0 items-center gap-2">
        {icon != null ? (
          <span className={cn('flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg', TONE_SOFT[tone], TONE_TEXT[tone])}>
            {renderTileIcon(icon)}
          </span>
        ) : null}
        <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">{label}</span>
      </div>
      <div className="mt-3 text-2xl font-semibold tabular-nums text-foreground">{value}</div>
      {hint != null ? <div className="mt-1 text-[0.6875rem] text-muted-foreground">{hint}</div> : null}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={title}
        className={cn(
          'block w-full rounded-xl border border-border bg-card p-4 text-left transition-colors press-lg',
          'hover:border-border-strong hover:bg-muted/40',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          className,
        )}
      >
        {body}
      </button>
    );
  }
  return <Card className={cn('p-4', className)} title={title}>{body}</Card>;
}

/**
 * A chat page (account) as a row: real avatar + name, optional channel pill and an optional muted sub line.
 * The channel pill shows when `channel` is given; pass `showChannel={false}` to keep the row narrow.
 */
export function PageLabel({ accountId, size = 20, channel, showChannel = true, sub, className }: {
  accountId: string | null | undefined;
  size?: 20 | 32;
  channel?: string | null;
  showChannel?: boolean;
  sub?: React.ReactNode;
  className?: string;
}) {
  const accounts = useAccountStore((s) => s.accounts);
  const account = accountOf(accounts, accountId);
  const name = pageDisplayName(accounts, accountId) || String(accountId || '');

  return (
    <span className={cn('flex min-w-0 items-center gap-2', className)}>
      {account ? (
        <AccountAvatar account={account} size={size} />
      ) : (
        <span className={cn(
          'flex flex-shrink-0 items-center justify-center rounded-full bg-muted font-semibold text-foreground',
          size === 32 ? 'h-8 w-8 text-xs' : 'h-5 w-5 text-[0.625rem]',
        )}>
          {(name.trim()[0] || '?').toUpperCase()}
        </span>
      )}
      <span className="min-w-0">
        <span className="block truncate text-[0.8125rem] font-medium text-foreground">{name || '?'}</span>
        {sub != null ? <span className="block truncate text-xs text-muted-foreground">{sub}</span> : null}
      </span>
      {showChannel && channel ? <ToneBadge tone="neutral" className="ml-auto flex-shrink-0">{shipChannelLabel(channel)}</ToneBadge> : null}
    </span>
  );
}

/**
 * Page picker of Ship Nhanh: the shared AccountSelect over the attached pages (picture with the channel badge, grouped by
 * channel, a search box over 7 pages). Values are page account ids; '' means nothing picked, or the "all" row with `allLabel`.
 */
export function ShipPageSelect({
  pages, value, onChange, allLabel, placeholder, controlSize, align, disabled, className, 'aria-label': ariaLabel,
}: {
  pages: readonly NhanhShipPage[];
  value: string | null | undefined;
  onChange: (accountId: string) => void;
  allLabel?: string;
  placeholder?: string;
  controlSize?: ControlSize;
  align?: 'start' | 'end';
  disabled?: boolean;
  /** Wrapper class (width). */
  className?: string;
  'aria-label'?: string;
}) {
  const accounts = useAccountStore((s) => s.accounts);
  const options = useMemo<SelectableAccount[]>(() => pages.map((page) => {
    const account = accountOf(accounts, page.accountId);
    return {
      zalo_id: page.accountId,
      full_name: account?.full_name || account?.display_name || page.accountId,
      avatar_url: account?.avatar_url || '',
      channel: account?.channel,
      phone: account?.phone,
      username: account?.username,
      isConnected: account?.isConnected,
    };
  }), [accounts, pages]);

  return (
    <AccountSelect
      accounts={options}
      value={value || null}
      onChange={(accountId) => onChange(accountId || '')}
      allLabel={allLabel}
      placeholder={placeholder ?? tr('Chọn page')}
      controlSize={controlSize}
      align={align}
      disabled={disabled}
      triggerClassName={className}
      aria-label={ariaLabel}
    />
  );
}

/** Centered loading line used while a tab reads its list from this machine. */
export function CenterLoading({ text, className }: { text?: React.ReactNode; className?: string }) {
  return (
    <div role="status" className={cn('flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground', className)}>
      <svg className="h-4 w-4 animate-spin text-primary" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4z" />
      </svg>
      {text != null ? <span>{text}</span> : null}
    </div>
  );
}

const SHIP_STATUS_LABELS: Record<NhanhShipStatus, string> = {
  not_connected: tr('Chưa kết nối'),
  connecting: tr('Đang chờ xác nhận'),
  connected: tr('Đã kết nối'),
  needs_reconnect: tr('Cần kết nối lại'),
  revoked: tr('Bị thu hồi'),
  locked: tr('Bị khoá'),
};

const SHIP_STATUS_TONES: Record<NhanhShipStatus, Tone> = {
  not_connected: 'neutral',
  connecting: 'info',
  connected: 'success',
  needs_reconnect: 'warning',
  revoked: 'danger',
  locked: 'danger',
};

export interface ShipCenterHeaderProps {
  mode?: 'popup' | 'page';
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Connection state next to the title (a ToneBadge with a dot). */
  status?: NhanhShipStatus;
  /** "N việc cần xử lý" chip; hidden when the count is 0. */
  attention?: { count: number; onClick: () => void };
  /** Page filter on the right (pageId, '' = all pages); hidden with fewer than two pages. */
  pageFilter?: {
    pages: readonly NhanhShipPage[];
    value: string;
    onChange: (pageId: string) => void;
  } | null;
  onGuide?: () => void;
  /** Page mode: back to the integrations list. */
  onBack?: () => void;
  /** Popup mode: close button. */
  onClose?: () => void;
  className?: string;
}

/** Header row shared by the center (popup + page) and the not-connected / locked page. */
export function ShipCenterHeader({
  mode = 'popup', title, subtitle, status, attention, pageFilter, onGuide, onBack, onClose, className,
}: ShipCenterHeaderProps) {
  return (
    <div className={cn('flex flex-shrink-0 items-center gap-3 border-b border-border px-5 py-3', className)}>
      {mode === 'page' && onBack ? (
        <Button variant="ghost" size="icon" aria-label={tr('Quay lại')} title={tr('Quay lại')} onClick={onBack} className="flex-shrink-0">
          <ArrowLeftIcon className="h-4 w-4" />
        </Button>
      ) : null}
      <BrandLogo brand="ship-nhanh" size={40} className="rounded-xl flex-shrink-0" />
      <div className="min-w-0">
        <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold text-foreground">
          {title}
          {status ? <ToneBadge tone={SHIP_STATUS_TONES[status]} dot>{SHIP_STATUS_LABELS[status]}</ToneBadge> : null}
        </h2>
        {subtitle != null ? <p className="truncate text-xs text-muted-foreground">{subtitle}</p> : null}
      </div>
      <div className="ml-auto flex flex-shrink-0 items-center gap-2">
        {attention && attention.count > 0 ? (
          <button
            type="button"
            onClick={attention.onClick}
            className="inline-flex h-7 items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 text-xs font-medium text-amber-700 transition-colors hover:bg-amber-500/25 dark:text-amber-400 press"
          >
            <AlertIcon className="h-3.5 w-3.5" />
            {tr('{{count}} việc cần xử lý', { count: attention.count })}
          </button>
        ) : null}
        {pageFilter && pageFilter.pages.length > 1 ? (
          <ShipPageSelect
            pages={pageFilter.pages}
            value={pageFilter.pages.find((page) => page.pageId === pageFilter.value)?.accountId ?? ''}
            onChange={(accountId) => pageFilter.onChange(pageFilter.pages.find((page) => page.accountId === accountId)?.pageId ?? '')}
            allLabel={tr('Tất cả page')}
            controlSize="sm"
            align="end"
            className="w-56 flex-shrink-0"
            aria-label={tr('Lọc theo page')}
          />
        ) : null}
        {onGuide ? (
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<HelpCircleIcon className="h-4 w-4" />}
            onClick={onGuide}
            className="flex-shrink-0"
          >
            {tr('Hướng dẫn')}
          </Button>
        ) : null}
        {mode === 'popup' && onClose ? (
          <Button variant="ghost" size="icon" aria-label={tr('Đóng')} title={tr('Đóng')} onClick={onClose} className="flex-shrink-0">
            <CloseIcon className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}
