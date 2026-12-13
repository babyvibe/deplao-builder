/**
 * ChoiceCard: one large option with a title and an explanation, for 2 to 4 choices that need
 * explaining. Wrap them in ChoiceCardGroup (radio group, or a group of checkboxes with `multiple`).
 *
 * ```tsx
 * <ChoiceCardGroup aria-label="Cách đồng bộ">
 *   <ChoiceCard selected={mode === 'fast'} onSelect={() => setMode('fast')} title="Đồng bộ nhanh"
 *     description="30 ngày gần nhất, xong trong vài phút." badge="Nên dùng" />
 *   <ChoiceCard selected={mode === 'full'} onSelect={() => setMode('full')} title="Đồng bộ đầy đủ"
 *     description="Toàn bộ lịch sử, có thể mất vài giờ." />
 * </ChoiceCardGroup>
 * ```
 */
import React, { createContext, useContext, useRef } from 'react';
import { cn } from '@/lib/cn';
import { CheckIcon } from '@/components/common/icons';

interface ChoiceGroupContextValue {
  /** True when one card in the group is selected: only that card (or none) takes the Tab stop. */
  anySelected: boolean;
  /** Checkbox cards instead of radio cards. */
  multiple: boolean;
}

const ChoiceGroupContext = createContext<ChoiceGroupContextValue>({ anySelected: false, multiple: false });

export interface ChoiceCardProps {
  selected: boolean;
  onSelect: () => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Short label after the title, e.g. "Nên dùng". */
  badge?: string;
  /** Drawn before the text. */
  icon?: React.ReactNode;
  disabled?: boolean;
  /** Checkbox card (role checkbox). Default: the group's mode, or radio. */
  multiple?: boolean;
  className?: string;
}

export const ChoiceCard = React.forwardRef<HTMLButtonElement, ChoiceCardProps>(function ChoiceCard(
  { selected, onSelect, title, description, badge, icon, disabled = false, multiple, className },
  ref,
) {
  const group = useContext(ChoiceGroupContext);
  const isMulti = multiple ?? group.multiple;
  const tabbable = selected || !group.anySelected;

  return (
    <button
      ref={ref}
      type="button"
      role={isMulti ? 'checkbox' : 'radio'}
      aria-checked={selected}
      disabled={disabled}
      tabIndex={tabbable ? 0 : -1}
      onClick={() => {
        if (!disabled) onSelect();
      }}
      className={cn(
        'press-lg flex w-full min-w-0 cursor-pointer items-start gap-3.5 rounded-xl border border-input bg-field px-5 py-[1.125rem] text-left',
        'transition-[border-color,box-shadow] duration-150',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-card',
        selected ? 'border-primary ring-2 ring-primary/20' : !disabled && 'hover:border-border-strong',
        disabled && 'cursor-not-allowed opacity-[0.55]',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'mt-px flex size-[1.125rem] shrink-0 items-center justify-center border-[1.5px] transition-[border-color,background-color] duration-150',
          isMulti ? 'rounded' : 'rounded-full',
          isMulti && selected ? 'border-primary bg-primary text-white' : '',
          !isMulti && selected ? 'border-[0.3125rem] border-primary bg-field' : '',
          !selected && 'border-border-strong bg-field',
        )}
      >
        {isMulti && selected ? <CheckIcon className="size-[0.8125rem] [stroke-width:3]" /> : null}
      </span>
      {icon != null ? (
        <span aria-hidden="true" className="mt-px flex size-6 shrink-0 items-center justify-center text-muted-foreground">
          {icon}
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium leading-5 text-foreground">{title}</span>
          {badge ? (
            <span className="inline-flex items-center rounded-md bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary">
              {badge}
            </span>
          ) : null}
        </span>
        {description != null ? <span className="text-13 text-muted-foreground">{description}</span> : null}
      </span>
    </button>
  );
});
ChoiceCard.displayName = 'ChoiceCard';

export interface ChoiceCardGroupProps {
  children: React.ReactNode;
  /** Name of the group for screen readers. */
  'aria-label'?: string;
  /** Checkbox cards: any number can be selected. Default: radio cards. */
  multiple?: boolean;
  className?: string;
}

/**
 * Lays out the cards in a grid. Arrow keys move between the cards (wrapping, skipping disabled ones);
 * in radio mode they also select. Home and End jump to the first and last card.
 */
export function ChoiceCardGroup({ children, 'aria-label': ariaLabel, multiple = false, className }: ChoiceCardGroupProps) {
  const groupRef = useRef<HTMLDivElement | null>(null);
  const anySelected = React.Children.toArray(children).some(
    (child) => React.isValidElement<{ selected?: boolean }>(child) && !!child.props.selected,
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    const cards = Array.from(groupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"],[role="checkbox"]') ?? []).filter(
      (card) => !card.disabled,
    );
    const current = cards.indexOf(event.target as HTMLButtonElement);
    if (cards.length === 0) return;

    let next: number;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = cards.length - 1;
    else {
      const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1;
      next = current < 0 ? (step === 1 ? 0 : cards.length - 1) : (current + step + cards.length) % cards.length;
    }
    event.preventDefault();
    const card = cards[next];
    card.focus();
    // Radio mode: moving onto a card selects it, as a native radio group does.
    if (!multiple) card.click();
  };

  return (
    <ChoiceGroupContext.Provider value={{ anySelected, multiple }}>
      <div
        ref={groupRef}
        role={multiple ? 'group' : 'radiogroup'}
        aria-label={ariaLabel}
        onKeyDown={handleKeyDown}
        className={cn('grid grid-cols-[repeat(auto-fit,minmax(16rem,1fr))] gap-3', className)}
      >
        {children}
      </div>
    </ChoiceGroupContext.Provider>
  );
}
