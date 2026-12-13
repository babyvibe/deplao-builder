import React, { useId, useRef } from 'react';
import { cn } from '@/lib/cn';

export interface RadioOption {
  /** Value sent to `onChange`. */
  value: string;
  /** Main text of the row. */
  label: React.ReactNode;
  /** Smaller text under the label. */
  description?: React.ReactNode;
  /** Locked option: shown dimmed, cannot be picked or focused. */
  disabled?: boolean;
}

export interface RadioGroupProps {
  /** Selected option value. */
  value: string;
  /** Called with the picked option's value (click or arrow keys). */
  onChange: (value: string) => void;
  options: RadioOption[];
  /** Form name, set on every option button. Default: a generated id. */
  name?: string;
  /** `vertical` stacks the rows (default); `horizontal` puts them on one line that wraps. */
  orientation?: 'horizontal' | 'vertical';
  className?: string;
}

/**
 * Single choice as a list of radio rows. Each row is one `<button role="radio">`, so the
 * whole row is clickable. Arrow keys move and select (wrapping, skipping disabled rows);
 * Tab enters the group on the selected row.
 */
export function RadioGroup({ value, onChange, options, name, orientation = 'vertical', className }: RadioGroupProps) {
  const autoName = useId();
  const groupName = name ?? autoName;
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const selectedIndex = options.findIndex((option) => option.value === value);
  // Only one row is in the Tab order: the selected one, or the first enabled row if none is selected.
  const tabStop =
    selectedIndex >= 0 && !options[selectedIndex].disabled ? selectedIndex : options.findIndex((option) => !option.disabled);

  /** Next enabled index from `from` in direction `step`, wrapping around. Returns `from` if none. */
  const nextEnabled = (from: number, step: 1 | -1): number => {
    const count = options.length;
    for (let i = 1; i <= count; i++) {
      const index = (((from + step * i) % count) + count) % count;
      if (!options[index].disabled) return index;
    }
    return from;
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let step: 1 | -1 | undefined;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') step = 1;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') step = -1;
    if (step === undefined) return;

    event.preventDefault();
    const next = nextEnabled(index, step);
    if (next === index) return;
    onChange(options[next].value);
    buttons.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      className={cn(
        orientation === 'horizontal' ? 'flex flex-wrap items-center gap-x-6 gap-y-1' : 'flex flex-col gap-1',
        className,
      )}
    >
      {options.map((option, index) => {
        const checked = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              buttons.current[index] = node;
            }}
            type="button"
            role="radio"
            name={groupName}
            aria-checked={checked}
            tabIndex={index === tabStop ? 0 : -1}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cn(
              // -mx-3 + px-3: the circle lines up with the text column of the form, the hover fill reaches past it.
              'group -mx-3 flex items-start gap-3 rounded-lg px-3 py-[0.5625rem] text-left transition-[background-color] duration-150',
              'focus-visible:outline-none',
              orientation === 'vertical' && 'w-full',
              option.disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-muted',
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'mt-px flex size-[1.125rem] shrink-0 items-center justify-center rounded-full transition-[border-color] duration-150',
                'group-focus-visible:ring-2 group-focus-visible:ring-primary group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-card',
                checked ? 'border-[0.3125rem] border-primary bg-field' : 'border-[1.5px] border-border-strong bg-field',
              )}
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-medium leading-5 text-foreground">{option.label}</span>
              {option.description != null && <span className="text-13 text-muted-foreground">{option.description}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
