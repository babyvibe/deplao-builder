/**
 * FilterChip: a pill that switches one filter on or off. Use a row of them when several filters
 * can be on at once (for a single choice of 2 to 4 modes, use a segmented control or RadioGroup).
 *
 * ```tsx
 * <FilterChip selected={unreplied} onClick={() => setUnreplied((v) => !v)} count={12}>
 *   Chưa trả lời
 * </FilterChip>
 * ```
 */
import React from 'react';
import { CloseIcon } from '@/components/common/icons';
import { cn } from '@/lib/cn';

export interface FilterChipProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'onClick'> {
  selected: boolean;
  onClick: React.MouseEventHandler<HTMLButtonElement>;
  children: React.ReactNode;
  /** Number shown after the label, e.g. how many rows the filter keeps. */
  count?: number;
  /** Drawn before the label (`size-4`). */
  icon?: React.ReactNode;
}

export const FilterChip = React.forwardRef<HTMLButtonElement, FilterChipProps>(function FilterChip(
  { selected, onClick, children, count, icon, className, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        'press inline-flex h-[2.125rem] items-center gap-2 whitespace-nowrap rounded-full border px-[0.9375rem] text-sm',
        'transition-[background-color,border-color,color] duration-150',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        selected
          ? 'border-primary bg-primary/10 font-medium text-primary'
          : 'border-input bg-field text-foreground hover:border-border-strong',
        className,
      )}
      {...props}
    >
      {icon != null ? <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">{icon}</span> : null}
      <span>{children}</span>
      {count != null ? <span className="text-xs tabular-nums opacity-70">{count}</span> : null}
    </button>
  );
});
FilterChip.displayName = 'FilterChip';

export interface ActiveFilterChipProps {
  /** Name of the filter. */
  children: React.ReactNode;
  /** Removes this filter (the ✕). */
  onRemove: () => void;
  /** Tooltip and accessible name of the ✕, e.g. "Bỏ lọc Chưa trả lời". */
  removeLabel: string;
  /** Drawn before the name (`size-3.5`). */
  icon?: React.ReactNode;
  title?: string;
  /** `destructive`: a protected view rather than a filter (hidden conversations). Default `primary`. */
  tone?: 'primary' | 'destructive';
  className?: string;
}

/**
 * ActiveFilterChip: a filter that is on and was chosen somewhere else (a menu), with a ✕ that removes it. Made for a narrow
 * bar above a list. The name keeps the text colour, so it reads on both themes; the tint and the border say it is a filter.
 *
 * ```tsx
 * <ActiveFilterChip onRemove={() => setUnreplied(false)} removeLabel="Bỏ lọc Chưa trả lời">Chưa trả lời</ActiveFilterChip>
 * ```
 */
export function ActiveFilterChip({ children, onRemove, removeLabel, icon, title, tone = 'primary', className }: ActiveFilterChipProps) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex h-7 min-w-0 max-w-full items-center gap-1 rounded-full border pl-2 pr-0.5 text-13 font-medium text-foreground',
        tone === 'destructive' ? 'border-destructive/40 bg-destructive/15' : 'border-primary/40 bg-primary/15',
        className,
      )}
    >
      {icon != null ? (
        <span
          aria-hidden="true"
          className={cn('flex size-3.5 shrink-0 items-center justify-center', tone === 'destructive' ? 'text-destructive' : 'text-primary')}
        >
          {icon}
        </span>
      ) : null}
      <span className="min-w-0 truncate">{children}</span>
      <button
        type="button"
        onClick={onRemove}
        title={removeLabel}
        aria-label={removeLabel}
        className="press-sm flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <CloseIcon className="size-3.5" />
      </button>
    </span>
  );
}
