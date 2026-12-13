/**
 * Select: a custom-drawn listbox that replaces the native `<select>` with the same public API.
 * Children are plain `<option>` / `<optgroup>` elements (fragments and arrays are read too).
 *
 * ```tsx
 * <Select value={status} onChange={(e) => setStatus(e.target.value)} placeholder="Chọn trạng thái">
 *   <option value="new">Mới</option>
 *   <option value="done" disabled>Đã xong</option>
 * </Select>
 * ```
 *
 * The list is drawn in a Popover (matches the trigger width). Shared list helpers (search, keys,
 * rows) live here and are reused by SearchSelect and MultiSelect.
 */
import React, { useContext, useEffect, useId, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { CheckIcon, ChevronDownIcon, CloseIcon, SearchIcon } from '@/components/common/icons';
import { tr } from '../../../shared/i18n';
import { Button } from './button';
import { Input, type ControlSize } from './input';
import { FormFieldContext } from './label';
import { Popover } from './popover';

// ─── Shared trigger look (same classes as Input; the trigger is a <button>, so no read-only rules) ──
export const TRIGGER_BASE =
  'group relative flex w-full min-w-0 items-center gap-2 rounded-lg border border-input bg-field text-left text-sm text-foreground ' +
  'transition-[color,background-color,border-color,box-shadow] duration-150 ' +
  'hover:border-border-strong focus-visible:outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 ' +
  'aria-expanded:border-primary aria-expanded:ring-2 aria-expanded:ring-primary/20 ' +
  'disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

export const TRIGGER_INVALID =
  'border-destructive hover:border-destructive focus-visible:border-destructive focus-visible:ring-destructive/20 aria-expanded:border-destructive';

/** Same heights as Input: sm 36px, md 40px, lg 44px with 15px text. */
export const TRIGGER_SIZE: Record<ControlSize, string> = {
  sm: 'h-9 px-3.5',
  md: 'h-10 px-4',
  lg: 'h-11 px-4 text-15',
};

/** Chevron: turns 180 degrees while the list is open; no motion when opened by keyboard. */
export const TRIGGER_CHEVRON =
  'size-4 shrink-0 text-muted-foreground transition-transform duration-[180ms] ease-[var(--ease-out)] ' +
  'group-aria-expanded:rotate-180 [html[data-input=kbd]_&]:transition-none';

/** Class of the scrolling list inside a Popover. */
export const LIST_CLASS = 'flex min-h-0 max-h-[19rem] flex-col gap-0.5 overflow-y-auto outline-none';

/** Class of one list row (min 2.5rem, px-3 py-2, rounded-lg). */
export const ROW_CLASS = 'flex min-h-10 min-w-0 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm text-foreground';

// ─── Search and value helpers ─────────────────────────────────────────────────

/** Lower case, without diacritics, with đ read as d: "quận" and "quan" match the same rows. */
export function foldSearchText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

/** Items whose text contains the query (diacritics-insensitive). An empty query keeps every item. */
export function filterOptions<T extends { text: string }>(items: T[], query: string): T[] {
  const needle = foldSearchText(query.trim());
  return needle ? items.filter((item) => foldSearchText(item.text).includes(needle)) : items;
}

/** Writes a node to a forwarded ref (callback or object ref). */
export function setForwardedRef<T>(ref: React.ForwardedRef<T>, node: T | null): void {
  if (typeof ref === 'function') ref(node);
  else if (ref) ref.current = node;
}

/** Plain text of a React node, used for search. */
export function nodeText(node: React.ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (React.isValidElement(node)) return nodeText((node.props as { children?: React.ReactNode }).children);
  return '';
}

/** One row of the list. `text` is what search matches; `label` is what is drawn. */
export interface ListNavItem {
  disabled: boolean;
  text: string;
}

export interface ListOption extends ListNavItem {
  value: string;
  label: React.ReactNode;
  /** Title of the enclosing `<optgroup>`, or null. */
  group: string | null;
}

/** Reads `<option>` and `<optgroup>` elements, through fragments, arrays and wrapper elements. */
export function collectListOptions(children: React.ReactNode, group: string | null = null, out: ListOption[] = []): ListOption[] {
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    const props = child.props as { children?: React.ReactNode; value?: unknown; disabled?: boolean; label?: string };
    if (child.type === 'option') {
      const text = nodeText(props.children);
      out.push({
        value: props.value != null ? String(props.value) : text,
        label: props.children,
        text,
        disabled: !!props.disabled,
        group,
      });
    } else if (child.type === 'optgroup') {
      collectListOptions(props.children, props.label || null, out);
    } else {
      collectListOptions(props.children, group, out);
    }
  });
  return out;
}

export function firstEnabledIndex(items: ListNavItem[]): number {
  return items.findIndex((item) => !item.disabled);
}

export function lastEnabledIndex(items: ListNavItem[]): number {
  for (let i = items.length - 1; i >= 0; i--) if (!items[i].disabled) return i;
  return -1;
}

/** Next enabled index from `from` in direction `step`, wrapping. -1 when no row is enabled. */
export function nextEnabledIndex(items: ListNavItem[], from: number, step: 1 | -1): number {
  const count = items.length;
  for (let i = 1; i <= count; i++) {
    const index = (((from + step * i) % count) + count) % count;
    if (!items[index].disabled) return index;
  }
  return -1;
}

export const listOptionId = (base: string, index: number): string => `${base}-opt-${index}`;

interface ListKeysOptions {
  items: ListNavItem[];
  active: number;
  setActive: (index: number) => void;
  /** Enter or Space on the active row. */
  onPick: (index: number) => void;
  /** Tab leaves the list (the caller closes it). */
  onTab?: () => void;
  /** Letters jump to the next match. Only when there is no search box. */
  typeahead: boolean;
}

/**
 * Keys for a list: ↑ ↓ move (skipping disabled rows), Home / End jump, Enter and Space pick,
 * Tab leaves. Escape is handled by the Popover (it closes and refocuses the anchor).
 */
export function useListKeys({ items, active, setActive, onPick, onTab, typeahead }: ListKeysOptions) {
  const typed = useRef({ text: '', at: 0 });

  return (event: React.KeyboardEvent<Element>) => {
    const inInput = (event.target as HTMLElement).tagName === 'INPUT';
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const next =
          active < 0
            ? step === 1
              ? firstEnabledIndex(items)
              : lastEnabledIndex(items)
            : nextEnabledIndex(items, active, step);
        if (next >= 0) setActive(next);
        return;
      }
      case 'Home':
      case 'End': {
        if (inInput) return;
        event.preventDefault();
        const next = event.key === 'Home' ? firstEnabledIndex(items) : lastEnabledIndex(items);
        if (next >= 0) setActive(next);
        return;
      }
      case 'Enter':
      case ' ': {
        if (inInput && event.key === ' ') return; // typing a space in the search box
        event.preventDefault();
        if (active >= 0 && items[active] && !items[active].disabled) onPick(active);
        return;
      }
      case 'Tab':
        onTab?.();
        return;
      default: {
        if (!typeahead || inInput || event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
        const now = Date.now();
        const prev = typed.current;
        // A pause of 600 ms starts a new word.
        const text = (now - prev.at > 600 ? '' : prev.text) + foldSearchText(event.key);
        typed.current = { text, at: now };
        const start = text.length === 1 ? active + 1 : Math.max(active, 0);
        for (let i = 0; i < items.length; i++) {
          const index = (((start + i) % items.length) + items.length) % items.length;
          if (!items[index].disabled && foldSearchText(items[index].text).startsWith(text)) {
            setActive(index);
            return;
          }
        }
      }
    }
  };
}

/** Keeps the active row inside the scrolling list. */
export function useKeepActiveVisible(base: string, active: number, open: boolean): void {
  useEffect(() => {
    if (!open || active < 0) return;
    document.getElementById(listOptionId(base, active))?.scrollIntoView({ block: 'nearest' });
  }, [base, active, open]);
}

/** Moves focus into the open list. Waits a frame: the panel is hidden until its position is measured. */
export function useFocusWhenOpen(open: boolean, target: { current: HTMLElement | null }): void {
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => target.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [open, target]);
}

// ─── Shared list pieces ───────────────────────────────────────────────────────

export interface ListSearchBoxProps {
  inputRef: React.Ref<HTMLInputElement>;
  value: string;
  onChange: (value: string) => void;
  onClear: () => void;
  placeholder: string;
  activeDescendant?: string;
}

/** Search box at the top of a list: kit Input at sm height, search icon, clear button while typing. */
export function ListSearchBox({ inputRef, value, onChange, onClear, placeholder, activeDescendant }: ListSearchBoxProps) {
  return (
    <Input
      ref={inputRef}
      type="text"
      controlSize="sm"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      aria-label={placeholder}
      aria-activedescendant={activeDescendant}
      autoComplete="off"
      spellCheck={false}
      leftIcon={<SearchIcon className="size-4" />}
      rightSlot={
        value ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={tr('Xoá tìm')}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onClear}
            className="flex size-6 items-center justify-center rounded-md text-subtle-foreground hover:bg-accent hover:text-foreground"
          >
            <CloseIcon className="size-3.5" />
          </button>
        ) : undefined
      }
      wrapperClassName="mx-0.5 mt-0.5 mb-1.5 shrink-0"
    />
  );
}

/** Empty result: a line of text, and "Xoá tìm" when a search is typed. */
export function ListEmpty({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-7 text-center text-sm text-muted-foreground">
      <span>{tr('Không tìm thấy')}</span>
      {query ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClear}
        >
          {tr('Xoá tìm')}
        </Button>
      ) : null}
    </div>
  );
}

/** Group title inside a list (optgroup). */
export function ListGroupTitle({ children }: { children: React.ReactNode }) {
  return (
    <div role="presentation" className="px-3 pb-1.5 pt-3 text-xs font-medium text-subtle-foreground">
      {children}
    </div>
  );
}

/** Keeps only the data-* and aria-* props, for spreading onto the trigger. */
export function pickDataAria(props: object): React.ButtonHTMLAttributes<HTMLButtonElement> {
  const source = props as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    if (key.startsWith('aria-') || key.startsWith('data-')) out[key] = source[key];
  }
  return out as React.ButtonHTMLAttributes<HTMLButtonElement>;
}

// ─── Select ───────────────────────────────────────────────────────────────────

export interface SelectProps extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'size' | 'multiple'> {
  /** Error state: destructive border and focus ring; also sets `aria-invalid`. */
  invalid?: boolean;
  /** Classes for the outer `relative` wrapper (use it for width / margins). */
  wrapperClassName?: string;
  /** Trigger height: sm 36px, md 40px (default), lg 44px. */
  controlSize?: ControlSize;
  /** Shown on the trigger while no option is chosen. */
  placeholder?: string;
  /** Search box at the top of the list. Default: on when there are more than 7 options. */
  searchable?: boolean;
}

/** Reads a select value (string, number or array) as a string. */
function valueString(value: unknown): string {
  if (Array.isArray(value)) return value.length ? String(value[0]) : '';
  return value == null ? '' : String(value);
}

export const Select = React.forwardRef<HTMLButtonElement, SelectProps>(function Select(
  {
    id,
    name,
    disabled = false,
    title,
    autoFocus,
    onClick,
    onFocus,
    onBlur,
    onKeyDown,
    style,
    tabIndex,
    value,
    defaultValue,
    onChange,
    children,
    className,
    wrapperClassName,
    invalid = false,
    controlSize = 'md',
    placeholder,
    searchable,
    required,
    'aria-invalid': ariaInvalid,
    'aria-describedby': ariaDescribedBy,
    ...rest
  },
  forwardedRef,
) {
  const options = collectListOptions(children);
  const field = useContext(FormFieldContext);
  const isControlled = value !== undefined;
  const [internal, setInternal] = useState<string>(() =>
    defaultValue !== undefined ? valueString(defaultValue) : placeholder !== undefined ? '' : (options[0]?.value ?? ''),
  );
  const current = isControlled ? valueString(value) : internal;
  const selected = options.find((option) => option.value === current);
  const searchOn = searchable ?? options.length > 7;
  const isInvalid = invalid || !!field?.invalid;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const visible = filterOptions(options, query);
  useFocusWhenOpen(open, searchOn ? searchRef : listRef);
  useKeepActiveVisible(baseId, active, open);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const openList = () => {
    if (disabled) return;
    setQuery('');
    const index = options.findIndex((option) => option.value === current);
    setActive(index >= 0 && !options[index].disabled ? index : firstEnabledIndex(options));
    setOpen(true);
  };

  const closeList = (refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  };

  // Calls onChange with an object shaped like a native change event. Handlers from native selects
  // may call preventDefault, stopPropagation, persist or read id / type, so every one of them exists here.
  const pick = (option: ListOption) => {
    if (option.disabled) return;
    if (option.value !== current) {
      if (!isControlled) setInternal(option.value);
      const target = { value: option.value, name: name ?? '', id: id ?? '' };
      const event = {
        target,
        currentTarget: target,
        type: 'change',
        bubbles: true,
        defaultPrevented: false,
        nativeEvent: undefined,
        preventDefault() {},
        stopPropagation() {},
        persist() {},
        isDefaultPrevented: () => false,
        isPropagationStopped: () => false,
      };
      onChange?.(event as unknown as React.ChangeEvent<HTMLSelectElement>);
    }
    closeList(true);
  };

  const changeQuery = (next: string) => {
    setQuery(next);
    setActive(firstEnabledIndex(filterOptions(options, next)));
  };

  const listKeys = useListKeys({
    items: visible,
    active,
    setActive,
    onPick: (index) => pick(visible[index]),
    onTab: () => closeList(true),
    typeahead: !searchOn,
  });

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    onClick?.(event as unknown as React.MouseEvent<HTMLSelectElement>);
    if (open) closeList(false);
    else openList();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(event as unknown as React.KeyboardEvent<HTMLSelectElement>);
    if (event.defaultPrevented) return;
    // Enter and Space open through the native click on the button.
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !open) {
      event.preventDefault();
      openList();
    }
  };

  const setTrigger = (node: HTMLButtonElement | null) => {
    triggerRef.current = node;
    setForwardedRef(forwardedRef, node);
  };

  const muted = !selected || selected.value === '';
  const shownLabel = selected ? selected.label : placeholder;

  return (
    <div className={cn('relative min-w-0', wrapperClassName)}>
      <button
        {...pickDataAria(rest)}
        ref={setTrigger}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-invalid={isInvalid ? true : ariaInvalid}
        aria-required={required || undefined}
        aria-describedby={ariaDescribedBy ?? field?.describedById}
        disabled={disabled}
        title={title}
        autoFocus={autoFocus}
        tabIndex={tabIndex}
        style={style}
        onFocus={onFocus as unknown as React.FocusEventHandler<HTMLButtonElement>}
        onBlur={onBlur as unknown as React.FocusEventHandler<HTMLButtonElement>}
        onKeyDown={handleKeyDown}
        onClick={handleClick}
        className={cn(TRIGGER_BASE, TRIGGER_SIZE[controlSize], isInvalid && TRIGGER_INVALID, className)}
      >
        <span className={cn('min-w-0 flex-1 truncate', muted && 'text-subtle-foreground')}>{shownLabel}</span>
        <ChevronDownIcon className={TRIGGER_CHEVRON} />
      </button>
      {name ? <input type="hidden" name={name} value={current} disabled={disabled} readOnly /> : null}

      <Popover
        open={open}
        onOpenChange={(next) => {
          if (!next) setOpen(false);
        }}
        anchorRef={triggerRef}
        matchWidth
        className="flex flex-col"
        onKeyDown={listKeys}
      >
        {searchOn ? (
          <ListSearchBox
            inputRef={searchRef}
            value={query}
            onChange={changeQuery}
            onClear={() => {
              changeQuery('');
              searchRef.current?.focus({ preventScroll: true });
            }}
            placeholder={tr('Tìm')}
            activeDescendant={active >= 0 ? listOptionId(baseId, active) : undefined}
          />
        ) : null}
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-activedescendant={searchOn ? undefined : active >= 0 ? listOptionId(baseId, active) : undefined}
          className={LIST_CLASS}
        >
          {visible.length === 0 ? (
            <ListEmpty query={query} onClear={() => changeQuery('')} />
          ) : (
            visible.map((option, index) => {
              const isSelected = option.value === current;
              const showGroup = !!option.group && option.group !== visible[index - 1]?.group;
              return (
                <React.Fragment key={index}>
                  {showGroup ? <ListGroupTitle>{option.group}</ListGroupTitle> : null}
                  <div
                    id={listOptionId(baseId, index)}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={option.disabled || undefined}
                    data-index={index}
                    onMouseDown={(event) => event.preventDefault()}
                    onPointerMove={() => {
                      if (!option.disabled && active !== index) setActive(index);
                    }}
                    onClick={() => pick(option)}
                    className={cn(
                      ROW_CLASS,
                      index === active && 'bg-muted',
                      isSelected && 'font-medium',
                      option.disabled && 'cursor-not-allowed opacity-50',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    <span aria-hidden="true" className="flex shrink-0">
                      <CheckIcon className={cn('size-4 text-primary', !isSelected && 'invisible')} />
                    </span>
                  </div>
                </React.Fragment>
              );
            })
          )}
        </div>
      </Popover>
    </div>
  );
});
Select.displayName = 'Select';
