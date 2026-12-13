/**
 * Shared frame for every Settings page, so they look and read the same:
 * - SettingsPage: title + 1 description line + a button on the right; width `form` (editing pages, easy to read), `wide` (lists, tables)
 *   or `full`; `fill` for pages that split the scroll area themselves (Conversations, Logs…).
 * - SettingsSection: a block with a small heading above, content inside a card; the rows inside are separated by dividers.
 * - SettingsRow: name + short description on the left, control on the right; `children` = the expansion right under the row.
 * - SettingLine: a settings line under an item (account, employee…) showing the current status, click to open the inline editor.
 * - Notice: notification strip (shared with Internet & Cloud).
 * Only color tokens are used (bg-card, text-foreground, primary…), so it looks right in both light and dark mode.
 */
import React from 'react';
import { cn } from '@/lib/cn';
import { ChevronDownIcon } from '@/components/common/icons';

export { Notice, type NoticeTone } from './cloud/cloudUi';

type PageWidth = 'form' | 'wide' | 'full';

const PAGE_WIDTH: Record<PageWidth, string> = {
  form: 'max-w-3xl',
  wide: 'max-w-5xl',
  full: '',
};

export function SettingsPage({ title, description, actions, width = 'form', fill, className, children }: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  width?: PageWidth;
  /** Page that fills the frame height (the scroll area sits inside the page). */
  fill?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={cn('px-6 py-5', fill && 'flex h-full min-h-0 flex-col', className)}>
      <div className={cn('w-full', PAGE_WIDTH[width], fill && 'flex min-h-0 flex-1 flex-col')}>
        <header className="mb-5 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold leading-tight text-foreground">{title}</h2>
            {description != null && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
          </div>
          {actions != null && <div className="flex flex-shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </header>
        <div className={cn(fill ? 'flex min-h-0 flex-1 flex-col' : 'space-y-6')}>{children}</div>
      </div>
    </div>
  );
}

export function SettingsSection({ title, description, action, footer, flush, plain, className, bodyClassName, children }: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  /** Small note right under the card. */
  footer?: React.ReactNode;
  /** No automatic row split and no inner padding: the content lays itself out (lists, tables…). */
  flush?: boolean;
  /** No card wrapper: the content is itself a vertical stack of cards (e.g. the employee list). */
  plain?: boolean;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={cn('space-y-2', className)}>
      {(title != null || action != null) && (
        <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-1 px-1">
          <div className="min-w-0">
            {title != null && <h3 className="text-sm font-semibold text-foreground">{title}</h3>}
            {description != null && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
          </div>
          {action != null && <div className="flex flex-shrink-0 items-center gap-2">{action}</div>}
        </div>
      )}
      <div
        className={cn(
          plain ? 'space-y-2' : 'rounded-xl border border-border/60 bg-card',
          !plain && !flush && 'divide-y divide-border/60 px-4',
          bodyClassName,
        )}
      >
        {children}
      </div>
      {footer != null && <div className="px-1 text-xs leading-relaxed text-muted-foreground">{footer}</div>}
    </section>
  );
}

export function SettingsRow({ title, description, control, className, children }: {
  title: React.ReactNode;
  description?: React.ReactNode;
  control?: React.ReactNode;
  className?: string;
  /** Expansion right under the row (sliders, inputs…). */
  children?: React.ReactNode;
}) {
  return (
    <div className={cn('py-3', className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground">{title}</div>
          {description != null && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>}
        </div>
        {control != null && <div className="flex flex-shrink-0 items-center gap-2">{control}</div>}
      </div>
      {children != null && <div className="mt-3">{children}</div>}
    </div>
  );
}

/**
 * A settings line under an item (account, employee…): name + current status; click to open / close the editor right below
 * (not hidden behind a gear icon → dialog). `summaryTone="warning"` when the status needs the user's attention.
 */
export function SettingLine({ panelId, icon, title, summary, summaryTone, open, onToggle, children }: {
  panelId: string;
  icon: React.ReactNode;
  title: string;
  summary: React.ReactNode;
  summaryTone?: 'warning';
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div>
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={open ? panelId : undefined}
        className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted">
        <span className="flex-shrink-0 text-muted-foreground">{icon}</span>
        <span className="flex-shrink-0 text-13 text-foreground">{title}</span>
        <span className={cn('ml-auto min-w-0 truncate text-right text-xs', summaryTone === 'warning' ? 'text-warning' : 'text-muted-foreground')}>
          {summary}
        </span>
        <ChevronDownIcon className={cn('h-3.5 w-3.5 flex-shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
      </button>
      {open && <div id={panelId} className="max-w-lg px-2 pb-3 pt-1.5">{children}</div>}
    </div>
  );
}

/** Path / address shown as code, cut to one line (hover to see the full text). */
export function PathText({ value, className }: { value: string; className?: string }) {
  return (
    <code title={value} className={cn('block truncate rounded-md bg-muted px-2.5 py-1.5 font-mono text-xs text-foreground', className)}>
      {value}
    </code>
  );
}

/** Group of pill-style choice buttons (small tabs inside a page). */
export function SegmentedControl<T extends string>({ value, options, onChange, label, className }: {
  value: T;
  options: { value: NoInfer<T>; label: React.ReactNode; count?: number }[];
  onChange: (value: NoInfer<T>) => void;
  label: string;
  className?: string;
}) {
  return (
    <div role="tablist" aria-label={label} className={cn('inline-flex flex-wrap gap-1 rounded-lg bg-muted p-1', className)}>
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => { if (!active) onChange(opt.value); }}
            className={cn('press', 
              'inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              active ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {opt.label}
            {opt.count != null && opt.count > 0 && (
              <span className={cn('rounded-full px-1.5 text-10 leading-4', active ? 'bg-primary/10 text-primary' : 'bg-accent text-muted-foreground')}>
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
