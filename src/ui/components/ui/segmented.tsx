/**
 * SegmentedControl: pick one of 2 to 5 modes that sit side by side (a view switch, a quick filter).
 * Use a Select instead when there are more options or the list will grow.
 *
 * ```tsx
 * <SegmentedControl
 *   aria-label="Xem theo"
 *   value={view}
 *   onValueChange={setView}
 *   items={[
 *     { value: 'day', label: 'Ngày' },
 *     { value: 'week', label: 'Tuần' },
 *     { value: 'month', label: 'Tháng' },
 *   ]}
 * />
 * ```
 */
import React, { useRef } from 'react';
import { cn } from '@/lib/cn';

export interface SegmentedItem<T extends string> {
  value: T;
  /** Text of the button. With `iconOnly` the text is only used as the name. */
  label: React.ReactNode;
  /** Drawn before the text (`size-4`). */
  icon?: React.ReactNode;
  /** Tooltip and name when the label is not plain text. Default: the label. */
  title?: string;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  onValueChange: (value: T) => void;
  items: SegmentedItem<T>[];
  /** md: 2.5rem tall (default). sm: 2.25rem, for filter bars. */
  size?: 'md' | 'sm';
  /** Show only the icons (narrow spaces). Each button keeps its name in `title` and `aria-label`. */
  iconOnly?: boolean;
  className?: string;
  'aria-label'?: string;
}

const FRAME: Record<'md' | 'sm', string> = {
  md: 'h-10',
  sm: 'h-9',
};

const BUTTON: Record<'md' | 'sm', string> = {
  md: 'px-4',
  sm: 'px-3',
};

/** Text of a label when it is a plain string or number, otherwise the item's `title`. */
function nameOf<T extends string>(item: SegmentedItem<T>): string | undefined {
  if (item.title) return item.title;
  if (typeof item.label === 'string' || typeof item.label === 'number') return String(item.label);
  return undefined;
}

/**
 * Buttons in a grey track; the chosen one is lifted onto a card. Only colours change on press and
 * hover (no scaling, the buttons sit next to each other). Arrow keys move focus between buttons;
 * Enter or Space chooses. Tab enters on the chosen button.
 */
export function SegmentedControl<T extends string>({
  value,
  onValueChange,
  items,
  size = 'md',
  iconOnly = false,
  className,
  'aria-label': ariaLabel,
}: SegmentedControlProps<T>) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const chosenIndex = items.findIndex((item) => item.value === value);
  // Only one button is in the Tab order: the chosen one, or the first enabled one when none matches.
  const tabStop =
    chosenIndex >= 0 && !items[chosenIndex].disabled ? chosenIndex : items.findIndex((item) => !item.disabled);

  const enabledFrom = (from: number, step: 1 | -1): number => {
    const count = items.length;
    for (let i = 1; i <= count; i++) {
      const index = (((from + step * i) % count) + count) % count;
      if (!items[index].disabled) return index;
    }
    return -1;
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = enabledFrom(index, 1);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = enabledFrom(index, -1);
    else if (event.key === 'Home') next = items.findIndex((item) => !item.disabled);
    else if (event.key === 'End') {
      for (let i = items.length - 1; i >= 0; i--) {
        if (!items[i].disabled) {
          next = i;
          break;
        }
      }
    } else return;
    event.preventDefault();
    if (next >= 0) buttons.current[next]?.focus();
  };

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        'inline-flex max-w-full gap-0.5 overflow-x-auto rounded-xl bg-muted p-1',
        FRAME[size],
        className,
      )}
    >
      {items.map((item, index) => {
        const selected = item.value === value;
        const showLabel = !iconOnly || item.icon == null;
        const name = nameOf(item);
        return (
          <button
            key={item.value}
            ref={(node) => {
              buttons.current[index] = node;
            }}
            type="button"
            aria-pressed={selected}
            title={name}
            aria-label={iconOnly ? name : undefined}
            disabled={item.disabled}
            tabIndex={index === tabStop ? 0 : -1}
            onClick={() => {
              if (!selected) onValueChange(item.value);
            }}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cn(
              'inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-lg text-sm',
              'text-muted-foreground transition-[color,background-color] duration-150 hover:text-foreground',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              'disabled:cursor-not-allowed disabled:opacity-50',
              BUTTON[size],
              item.icon != null && showLabel && 'gap-2',
              selected && 'bg-card font-medium text-foreground shadow-sm ring-1 ring-border',
            )}
          >
            {item.icon != null ? (
              <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
                {item.icon}
              </span>
            ) : null}
            {showLabel ? <span>{item.label}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
