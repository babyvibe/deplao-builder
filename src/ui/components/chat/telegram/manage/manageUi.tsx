/**
 * Building blocks of the Telegram group management screen (an 18rem wide panel): page with a back button, sections, rows that open a
 * page, switches that save at once, people, and what a list shows while it loads, fails or is empty.
 */
import React, { useEffect, useRef } from 'react';
import { cn } from '@/lib/cn';
import { Button, LimitCounter, Switch } from '@/components/ui';
import { Spinner } from '@/components/common/PageLoading';
import { RefreshIcon } from '@/components/common/icons';
import type { TelegramSettingSave } from '@/store/telegram/telegramManageStore';
import type { TelegramManageView } from '@/hooks/telegram/useTelegramManage';
import type {
  TelegramGroupPerson, TelegramManageAccess, TelegramManageRule, TelegramManageState, TelegramSettingName,
} from '../../../../../shared/telegram/groupManage';
import type { TelegramChatSettings } from '../../../../../shared/telegram/telegramQuickModel';
import { tr } from '../../../../../shared/i18n';
import { TelegramAvatar } from '../quick/TelegramUi';

/** The settings are here: pages open only then. */
export type ReadyManageView = TelegramManageView & {
  settings: TelegramChatSettings;
  manage: TelegramManageState;
  access: TelegramManageAccess;
};

export type TelegramManagePageName =
  | 'permissions' | 'admins' | 'restricted' | 'removed' | 'links' | 'requests' | 'reactions' | 'discussion' | 'log';

export interface ManagePageProps {
  view: ReadyManageView;
  /** Another page is open on top of this one. */
  hidden: boolean;
  onBack: () => void;
  onOpen: (page: TelegramManagePageName) => void;
}

export function personName(person: Pick<TelegramGroupPerson, 'id' | 'name' | 'username'>): string {
  return person.name || (person.username ? `@${person.username}` : person.id);
}

export function BackIcon({ className = 'size-4' }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><polyline points="15 18 9 12 15 6" /></svg>;
}

function ChevronRightIcon() {
  return <svg className="size-3.5 shrink-0 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><polyline points="9 18 15 12 9 6" /></svg>;
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export function ManagePage({ title, onBack, action, toolbar, hidden, children }: {
  title: string;
  onBack: () => void;
  /** Right end of the header, one small button. */
  action?: React.ReactNode;
  /** Stays above the scrolling part: search, filters, the button that adds something. */
  toolbar?: React.ReactNode;
  /** Kept with its scroll position while a page opened from it is shown. */
  hidden?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={cn('flex h-full min-h-0 w-full flex-col', hidden && 'hidden')}>
      <div className="relative flex flex-shrink-0 items-center gap-2 border-b border-border px-3 py-3">
        <button type="button" onClick={onBack} aria-label={tr('Quay lại')} title={tr('Quay lại')}
          className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground press-sm">
          <BackIcon />
        </button>
        <span className="min-w-0 flex-1 truncate pr-8 text-center text-sm font-semibold text-foreground">{title}</span>
        {action && <span className="absolute right-3">{action}</span>}
      </div>
      {toolbar && <div className="flex-shrink-0 space-y-2 border-b border-border px-4 py-3">{toolbar}</div>}
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">{children}</div>
    </div>
  );
}

export function ManageSection({ title, note, children, className }: {
  title?: React.ReactNode;
  /** Right of the title: "Đã lưu". */
  note?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('space-y-3 border-t border-border px-4 py-3 first:border-t-0', className)}>
      {(title || note) && (
        <div className="flex min-h-4 items-baseline justify-between gap-2">
          <h4 className="min-w-0 truncate text-xs font-medium text-muted-foreground">{title}</h4>
          {note}
        </div>
      )}
      {children}
    </section>
  );
}

/** Small grey text under a control. */
export function ManageHint({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={cn('text-13 leading-5 text-muted-foreground', className)}>{children}</p>;
}

/** Hint of a short text field with its character counter on the same line (the field itself gets no `limit`). */
export function LimitHint({ text, length, limit }: { text: string; length: number; limit: number }) {
  return (
    <span className="flex items-start justify-between gap-3">
      <span className="min-w-0">{text}</span>
      <LimitCounter length={length} limit={limit} className="shrink-0 self-start" />
    </span>
  );
}

// ─── Saving ───────────────────────────────────────────────────────────────────

/** "Đang lưu…" / "Đã lưu" for the settings of one section. */
export function SavedNote({ saves, settings }: { saves: TelegramManageView['saves']; settings: readonly TelegramSettingName[] }) {
  const states = settings.map((name) => saves[name]?.state);
  const text = states.includes('saving') ? tr('Đang lưu…') : states.includes('saved') ? tr('Đã lưu') : '';
  return text ? <span role="status" className="shrink-0 text-xs text-muted-foreground">{text}</span> : null;
}

/** Why a change was refused (the control is back at the old value), with a way to send it again. */
export function SaveFailed({ save, onRetry }: { save: TelegramSettingSave | undefined; onRetry: TelegramManageView['change'] }) {
  if (save?.state !== 'failed') return null;
  return (
    <p role="alert" className="text-13 leading-5 text-destructive">
      {tr('Chưa lưu được: {{error}}', { error: save.error })}
      {' · '}
      <button type="button" className="underline underline-offset-2 hover:no-underline" onClick={() => onRetry(save.change)}>{tr('Thử lại')}</button>
    </p>
  );
}

// ─── Rows ─────────────────────────────────────────────────────────────────────

/** Opens a page (or a dialog); `value` = the setting now, or how many. */
export function ManageNavRow({ icon, label, value, badge, onClick, tone, disabled }: {
  icon?: React.ReactNode;
  label: string;
  value?: React.ReactNode;
  /** Something waits for the user: shown as a filled pill. */
  badge?: number;
  onClick: () => void;
  tone?: 'danger';
  disabled?: boolean;
}) {
  const hasValue = value != null && value !== '';
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className={cn(
        '-mx-2 flex min-h-10 w-[calc(100%+1rem)] items-center gap-2.5 rounded-lg px-2 text-left text-sm hover:bg-muted',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50',
        tone === 'danger' ? 'text-destructive' : 'text-foreground',
      )}>
      {icon && <span aria-hidden className={cn('shrink-0', tone === 'danger' ? '' : 'text-muted-foreground')}>{icon}</span>}
      <span className={cn('min-w-0 truncate', hasValue ? 'max-w-[75%] shrink-0' : 'flex-1')} title={label}>{label}</span>
      {/* The name of the setting stays whole: a long value (the title of a group) is the one that gets cut */}
      {hasValue && (
        <span className="min-w-0 flex-1 truncate text-right text-13 tabular-nums text-muted-foreground" title={typeof value === 'string' ? value : undefined}>{value}</span>
      )}
      {!!badge && <span className="shrink-0 rounded-full bg-primary px-1.5 text-xs font-medium leading-5 tabular-nums text-primary-foreground">{badge}</span>}
      {tone !== 'danger' && <ChevronRightIcon />}
    </button>
  );
}

/** Switch that saves at once. A locked one stays visible with its reason. */
export function ManageToggle({ label, hint, checked, rule, save, disabled, onChange, onRetry, children }: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  checked: boolean;
  rule?: TelegramManageRule;
  save?: TelegramSettingSave;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  onRetry?: TelegramManageView['change'];
  /** Options that belong to this switch, right under it. */
  children?: React.ReactNode;
}) {
  const locked = !!disabled || (!!rule && !rule.edit);
  return (
    <div className="space-y-1.5">
      <Switch checked={checked} onCheckedChange={onChange} disabled={locked} label={label} description={locked && rule?.reason ? undefined : hint}
        className="w-full flex-row-reverse justify-between gap-3" />
      {locked && rule?.reason && <ManageHint>{rule.reason}</ManageHint>}
      {onRetry && <SaveFailed save={save} onRetry={onRetry} />}
      {children}
    </div>
  );
}

// ─── People ───────────────────────────────────────────────────────────────────

export function ManagePerson({ person, sub, badge, onClick, actions, title }: {
  person: Pick<TelegramGroupPerson, 'id' | 'name' | 'username' | 'avatar'>;
  sub?: React.ReactNode;
  badge?: React.ReactNode;
  onClick?: () => void;
  /** Buttons under the text. */
  actions?: React.ReactNode;
  title?: string;
}) {
  const name = personName(person);
  // A name on its own sits in the middle of the photo
  const align = sub ? 'items-start' : 'items-center';
  const body = (
    <>
      <span className="pv-avatar shrink-0"><TelegramAvatar id={person.id} name={name} src={person.avatar} size={36} /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="pv-name min-w-0 truncate text-sm text-foreground">{name}</span>
          {badge && <span className="max-w-[50%] shrink-0 truncate rounded bg-primary/10 px-1.5 text-xs leading-5 text-primary">{badge}</span>}
        </span>
        {sub && <span className="line-clamp-2 block break-words text-13 leading-5 text-muted-foreground">{sub}</span>}
      </span>
    </>
  );
  return (
    <li className="px-2">
      {onClick ? (
        <button type="button" onClick={onClick} title={title}
          className={cn('flex w-full gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary', align)}>
          {body}
        </button>
      ) : <div className={cn('flex gap-2.5 px-2 py-2', align)}>{body}</div>}
      {actions && <div className="flex flex-wrap gap-2 pb-2 pl-[3.375rem] pr-2">{actions}</div>}
    </li>
  );
}

// ─── Lists ────────────────────────────────────────────────────────────────────

/** Grey rows while the first page loads. */
export function ManageSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div aria-hidden className="animate-pulse space-y-1 px-4 py-3">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-2.5 py-2">
          <span className="size-9 shrink-0 rounded-full bg-muted" />
          <span className="flex-1 space-y-2">
            <span className="block h-3 w-3/5 rounded bg-muted" />
            <span className="block h-2.5 w-2/5 rounded bg-muted" />
          </span>
        </div>
      ))}
    </div>
  );
}

export function ManageFailed({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div role="alert" className="space-y-2 px-4 py-6 text-center">
      <p className="break-words text-13 leading-5 text-destructive">{error}</p>
      <Button size="sm" variant="outline" onClick={onRetry} leftIcon={<RefreshIcon className="size-3.5" />}>{tr('Thử lại')}</Button>
    </div>
  );
}

/** End of a list: asks for the next page when it comes into view, shows a spinner or the reason the page did not come. */
export function ManageListEnd({ hasMore, loading, error, onMore }: {
  hasMore: boolean;
  loading: boolean;
  error: string;
  onMore: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const more = useRef(onMore);
  more.current = onMore;
  const waiting = hasMore && !loading && !error;
  useEffect(() => {
    const element = ref.current;
    if (!waiting || !element) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) more.current();
    }, { rootMargin: '25%' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [waiting]);
  if (error) return <ManageFailed error={error} onRetry={onMore} />;
  if (!hasMore && !loading) return null;
  return <div ref={ref} className="flex h-12 items-center justify-center">{loading && <Spinner size={4} />}</div>;
}
