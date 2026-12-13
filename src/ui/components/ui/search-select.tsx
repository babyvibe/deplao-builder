/**
 * Select with its own search box: the trigger shows the current choice, the popup holds the search input
 * and the filtered list. Used where the form keeps no search box of its own (e.g. address levels).
 * Same trigger, list and keys as `Select`.
 */
import React, { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { CheckIcon, ChevronDownIcon } from '@/components/common/icons';
import { tr } from '../../../shared/i18n';
import { FormFieldContext } from './label';
import { Popover } from './popover';
import {
  LIST_CLASS,
  ROW_CLASS,
  TRIGGER_BASE,
  TRIGGER_CHEVRON,
  TRIGGER_INVALID,
  TRIGGER_SIZE,
  ListEmpty,
  ListSearchBox,
  foldSearchText,
  listOptionId,
  useFocusWhenOpen,
  useKeepActiveVisible,
  useListKeys,
} from './select';

/** Smallest shape a SearchSelect option needs; any object with an id and a name works. */
export interface SearchSelectItem {
  id: string | number;
  name: string;
  otherName?: string;
}

export interface SearchSelectProps<T extends SearchSelectItem> {
  value: T['id'] | null;
  items: T[];
  onChange: (id: T['id']) => void;
  /** Shown on the trigger while nothing is picked. */
  placeholder: string;
  /** Placeholder of the search box inside the popup. */
  searchPlaceholder?: string;
  disabled?: boolean;
  /** Smaller trigger (36px) instead of 40px. */
  compact?: boolean;
  className?: string;
}

/** Items matching the query by name or otherName (diacritics-insensitive), plus the selected one (a search never hides the current choice). */
export function filterItems<T extends SearchSelectItem>(items: T[], query: string, selectedId: T['id'] | null): T[] {
  const needle = foldSearchText(query.trim());
  const matches = needle
    ? items.filter(
        (item) => foldSearchText(item.name).includes(needle) || foldSearchText(item.otherName || '').includes(needle),
      )
    : items;
  if (selectedId != null && !matches.some((item) => item.id === selectedId)) {
    const selected = items.find((item) => item.id === selectedId);
    if (selected) return [selected, ...matches];
  }
  return matches;
}

export default function SearchSelect<T extends SearchSelectItem>({
  value,
  items,
  onChange,
  placeholder,
  searchPlaceholder,
  disabled = false,
  compact = false,
  className,
}: SearchSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const field = useContext(FormFieldContext);

  const selected = useMemo(() => items.find((item) => item.id === value) || null, [items, value]);
  const options = useMemo(() => filterItems(items, query, value), [items, query, value]);
  const navItems = useMemo(() => options.map((option) => ({ disabled: false, text: option.name })), [options]);

  useFocusWhenOpen(open, searchRef);
  useKeepActiveVisible(baseId, active, open);
  // The parent disables a level while its list loads (or the form is busy): close the popup then.
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const openList = () => {
    if (disabled) return;
    setQuery('');
    const index = items.findIndex((item) => item.id === value);
    setActive(index >= 0 ? index : items.length > 0 ? 0 : -1);
    setOpen(true);
  };

  const closeList = (refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  };

  const pick = (item: T) => {
    onChange(item.id);
    closeList(true);
  };

  const changeQuery = (next: string) => {
    setQuery(next);
    setActive(filterItems(items, next, value).length > 0 ? 0 : -1);
  };

  const listKeys = useListKeys({
    items: navItems,
    active,
    setActive,
    onPick: (index) => pick(options[index]),
    onTab: () => closeList(true),
    typeahead: false,
  });

  return (
    <div className={cn('relative min-w-0', className)}>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-invalid={field?.invalid || undefined}
        aria-describedby={field?.describedById}
        disabled={disabled}
        onClick={() => (open ? closeList(false) : openList())}
        onKeyDown={(event) => {
          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !open) {
            event.preventDefault();
            openList();
          }
        }}
        className={cn(
          TRIGGER_BASE,
          compact ? TRIGGER_SIZE.sm : TRIGGER_SIZE.md,
          field?.invalid && TRIGGER_INVALID,
        )}
      >
        <span className={cn('min-w-0 flex-1 truncate', !selected && 'text-subtle-foreground')}>
          {selected?.name || placeholder}
        </span>
        <ChevronDownIcon className={TRIGGER_CHEVRON} />
      </button>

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
        <ListSearchBox
          inputRef={searchRef}
          value={query}
          onChange={changeQuery}
          onClear={() => {
            changeQuery('');
            searchRef.current?.focus({ preventScroll: true });
          }}
          placeholder={searchPlaceholder || tr('Tìm kiếm')}
          activeDescendant={active >= 0 ? listOptionId(baseId, active) : undefined}
        />
        <div ref={listRef} id={listId} role="listbox" tabIndex={-1} className={LIST_CLASS}>
          {options.length === 0 ? (
            <ListEmpty query={query} onClear={() => changeQuery('')} />
          ) : (
            options.map((item, index) => {
              const isSelected = item.id === value;
              return (
                <div
                  key={String(item.id)}
                  id={listOptionId(baseId, index)}
                  role="option"
                  aria-selected={isSelected}
                  data-index={index}
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerMove={() => {
                    if (active !== index) setActive(index);
                  }}
                  onClick={() => pick(item)}
                  className={cn(ROW_CLASS, index === active && 'bg-muted', isSelected && 'font-medium')}
                >
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  <span aria-hidden="true" className="flex shrink-0">
                    <CheckIcon className={cn('size-4 text-primary', !isSelected && 'invisible')} />
                  </span>
                </div>
              );
            })
          )}
        </div>
      </Popover>
    </div>
  );
}
