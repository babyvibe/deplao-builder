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
