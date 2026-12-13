/**
 * MultiSelect: choose several items from a drawn list (Popover) with a checkbox before each row.
 * The trigger is always one line at the normal control height (no chips, never wraps): nothing chosen shows the
 * placeholder, one choice shows its icon and name, two or more show `summary(count)` (default "Đã chọn N"), every item
 * chosen shows `allLabel`. While something is chosen the trigger's tooltip lists the chosen names (first 15).
 * A footer holds "Chọn tất cả", the count and "Xong". With `min`, the last choices cannot be removed and the list says why.
 *
 * ```tsx
 * <MultiSelect
 *   items={accounts.map((a) => ({ value: a.id, label: a.name, description: a.phone, icon: <AccountAvatar ... /> }))}
 *   value={selectedIds}
 *   onChange={setSelectedIds}
 *   placeholder="Chọn tài khoản"
 *   allLabel="Tất cả tài khoản"
 *   min={1}
 * />
 * ```
 */
import React, { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { CheckIcon, ChevronDownIcon } from '@/components/common/icons';
import { tr } from '../../../shared/i18n';
import { Button } from './button';
import type { ControlSize } from './input';
import { FormFieldContext } from './label';
import { Popover } from './popover';
import {
  LIST_CLASS,
  ListEmpty,
  ListGroupTitle,
  ListSearchBox,
  ROW_CLASS,
  TRIGGER_BASE,
  TRIGGER_CHEVRON,
  TRIGGER_INVALID,
  TRIGGER_SIZE,
  filterOptions,
  firstEnabledIndex,
  listOptionId,
  useFocusWhenOpen,
  useKeepActiveVisible,
  useListKeys,
} from './select';

export interface MultiSelectItem<T extends string> {
  value: T;
  label: string;
  description?: string;
  icon?: React.ReactNode;
  /** Rows with the same group are listed under one title. */
  group?: string;
  /** Locked: shown dimmed, cannot be changed. */
  disabled?: boolean;
  /** Why the row is locked, shown under its name. */
  disabledReason?: string;
  /** Only part of what the row stands for is chosen. The box shows a dash; clicking it adds the row (it is not in `value`). */
  mixed?: boolean;
  /** Small muted text at the right end of the row, before "Chỉ chọn". */
  meta?: React.ReactNode;
}

export interface MultiSelectProps<T extends string> {
  items: MultiSelectItem<T>[];
  value: T[];
  onChange: (values: T[]) => void;
  /** Shown on the trigger while nothing is chosen. */
  placeholder?: string;
  /** Shown on the trigger when every item is chosen. */
  allLabel?: string;
  /** Trigger text when two or more are chosen. Default: "Đã chọn {{count}}". */
  summary?: (count: number) => string;
  /** Drawn at the top of the open list, above the search box (for example tabs). */
  header?: React.ReactNode;
  /**
   * What the trigger and the footer count ("N đã chọn") show when the rows are not 1:1 with the chosen values.
   * Default: the chosen items.
   */
  selected?: Array<{ key: string; label: string; icon?: React.ReactNode }>;
  /** Classes appended to the list Popover (for example min-w-[18rem] when the trigger is narrow). */
  popoverClassName?: string;
  /** Called when the list opens or closes. */
  onOpenChange?: (open: boolean) => void;
  /** When set, "Chỉ chọn" calls this with the row's value instead of `onChange([value])` (for rows that stand for several ids). */
  onChooseOnly?: (value: T) => void;
  /** Fewest items that must stay chosen. Removing below it is refused. */
  min?: number;
  controlSize?: ControlSize;
  /** Classes for the trigger. */
  className?: string;
  /** Classes for the outer wrapper. */
  wrapperClassName?: string;
  /** Search box at the top of the list. Default: on when there are more than 7 items. */
  searchable?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
}

const defaultSummary = (count: number) => tr('Đã chọn {{count}}', { count });

type Row<T extends string> = MultiSelectItem<T> & { text: string; disabled: boolean };

export function MultiSelect<T extends string>({
  items,
  value,
  onChange,
  placeholder,
  allLabel,
  summary,
  header,
  selected,
  popoverClassName,
  onOpenChange,
  onChooseOnly,
  min = 0,
  controlSize = 'md',
  className,
  wrapperClassName,
  searchable,
  disabled = false,
  invalid = false,
  id,
}: MultiSelectProps<T>) {
  const field = useContext(FormFieldContext);
  const isInvalid = invalid || !!field?.invalid;
  const rows = useMemo<Row<T>[]>(
    () => items.map((item) => ({ ...item, disabled: !!item.disabled, text: `${item.label} ${item.description ?? ''}` })),
    [items],
  );
  const searchOn = searchable ?? items.length > 7;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const [notice, setNotice] = useState(false);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const visible = filterOptions(rows, query);
  const chosenSet = new Set<string>(value);
  const chosenItems = items.filter((item) => chosenSet.has(item.value));
  const shown = selected ?? chosenItems.map((item) => ({ key: item.value, label: item.label, icon: item.icon }));
  const allChosen = items.length > 0 && chosenItems.length === items.length;
  const MAX_TITLE = 15;
  const title =
    shown.length === 0
      ? undefined
      : shown.slice(0, MAX_TITLE).map((item) => item.label).join(', ') + (shown.length > MAX_TITLE ? '…' : '');
  const enabledItems = items.filter((item) => !item.disabled);
  const enabledAllChosen = enabledItems.length > 0 && enabledItems.every((item) => chosenSet.has(item.value));

  useFocusWhenOpen(open, searchOn ? searchRef : listRef);
  useKeepActiveVisible(baseId, active, open);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    onOpenChange?.(open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const openList = () => {
    if (disabled) return;
    setQuery('');
    setNotice(false);
    setActive(firstEnabledIndex(rows));
    setOpen(true);
  };

  const closeList = (refocus: boolean) => {
    setOpen(false);
    setNotice(false);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  };

  // Adds or removes one item. Removing below `min` is refused and the list says why.
  const toggle = (item: MultiSelectItem<T>) => {
    if (disabled || item.disabled) return;
    if (chosenSet.has(item.value)) {
      if (value.length <= min) {
        setNotice(true);
        return;
      }
      setNotice(false);
      onChange(value.filter((v) => v !== item.value));
    } else {
      setNotice(false);
      onChange([...value, item.value]);
    }
  };

  const chooseOnly = (item: MultiSelectItem<T>) => {
    setNotice(false);
    if (onChooseOnly) onChooseOnly(item.value);
    else onChange([item.value]);
  };

  const selectAll = () => {
    setNotice(false);
    onChange([...value, ...enabledItems.filter((item) => !chosenSet.has(item.value)).map((item) => item.value)]);
  };

  // Clears every item except the locked ones (they keep their state).
  const clearAll = () => {
    const kept = value.filter((v) => {
      const item = items.find((i) => i.value === v);
      return !item || item.disabled;
    });
    if (kept.length < min) {
      setNotice(true);
      return;
    }
    setNotice(false);
    onChange(kept);
  };

  const listKeys = useListKeys({
    items: visible,
    active,
    setActive,
    onPick: (index) => toggle(visible[index]),
    onTab: () => closeList(true),
    typeahead: !searchOn,
  });

  // Keys on the trigger itself.
  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!open) openList();
    }
  };

  return (
    <div className={cn('relative min-w-0', wrapperClassName)}>
      <div
        id={id}
        ref={triggerRef}
        role="combobox"
        tabIndex={disabled ? -1 : 0}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-disabled={disabled || undefined}
        aria-invalid={isInvalid || undefined}
        aria-describedby={field?.describedById}
        onClick={() => {
          if (disabled) return;
          if (open) closeList(false);
          else openList();
        }}
        onKeyDown={handleTriggerKeyDown}
        title={title}
        className={cn(
          TRIGGER_BASE,
          TRIGGER_SIZE[controlSize],
          'flex-nowrap overflow-hidden whitespace-nowrap',
          isInvalid && TRIGGER_INVALID,
          className,
        )}
      >
        <span className="flex min-w-0 flex-1 flex-nowrap items-center gap-2 overflow-hidden">
          {shown.length === 0 ? (
            <span className="min-w-0 truncate text-subtle-foreground">{placeholder}</span>
          ) : allChosen && allLabel ? (
            <span className="min-w-0 truncate">{allLabel}</span>
          ) : shown.length === 1 ? (
            <>
              {shown[0].icon ? <span className="flex h-4 shrink-0 items-center">{shown[0].icon}</span> : null}
              <span className="min-w-0 truncate">{shown[0].label}</span>
            </>
          ) : (
            <span className="min-w-0 truncate">{(summary ?? defaultSummary)(shown.length)}</span>
          )}
        </span>
        <ChevronDownIcon className={TRIGGER_CHEVRON} />
      </div>

      <Popover
        open={open}
        onOpenChange={(next) => {
          if (!next) closeList(false);
        }}
        anchorRef={triggerRef}
        matchWidth
        className={cn('flex flex-col', popoverClassName)}
        onKeyDown={listKeys}
      >
        {header ? <div className="shrink-0">{header}</div> : null}
        {searchOn ? (
          <ListSearchBox
            inputRef={searchRef}
            value={query}
            onChange={(next) => {
              setQuery(next);
              setActive(firstEnabledIndex(filterOptions(rows, next)));
            }}
            onClear={() => {
              setQuery('');
              setActive(firstEnabledIndex(rows));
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
          aria-multiselectable="true"
          tabIndex={-1}
          aria-activedescendant={searchOn ? undefined : active >= 0 ? listOptionId(baseId, active) : undefined}
          className={cn(LIST_CLASS, 'max-h-[14rem]')}
        >
          {visible.length === 0 ? (
            <ListEmpty
              query={query}
              onClear={() => {
                setQuery('');
                setActive(firstEnabledIndex(rows));
              }}
            />
          ) : (
            visible.map((item, index) => {
              const on = chosenSet.has(item.value);
              const showGroup = !!item.group && item.group !== visible[index - 1]?.group;
              return (
                <React.Fragment key={item.value}>
                  {showGroup ? <ListGroupTitle>{item.group}</ListGroupTitle> : null}
                  <div
                    id={listOptionId(baseId, index)}
                    role="option"
                    aria-selected={on}
                    aria-disabled={item.disabled || undefined}
                    data-index={index}
                    onMouseDown={(event) => event.preventDefault()}
                    onPointerMove={() => {
                      if (!item.disabled && active !== index) setActive(index);
                    }}
                    onClick={() => toggle(item)}
                    className={cn(
                      'group',
                      ROW_CLASS,
                      index === active && 'bg-muted',
                      item.disabled && 'cursor-not-allowed opacity-50',
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'flex size-[1.125rem] shrink-0 items-center justify-center rounded border-[1.5px] transition-[background-color,border-color] duration-150',
                        on || item.mixed ? 'border-primary bg-primary text-white' : 'border-border-strong bg-field',
                      )}
                    >
                      {on ? (
                        <CheckIcon className="size-[0.8125rem] [stroke-width:3]" />
                      ) : item.mixed ? (
                        <span className="h-0.5 w-2 rounded-full bg-white" />
                      ) : null}
                    </span>
                    {item.icon ? <span className="flex h-5 min-w-5 shrink-0 items-center justify-center">{item.icon}</span> : null}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{item.label}</span>
                      {item.disabled && item.disabledReason ? (
                        <span className="truncate text-xs text-muted-foreground">{item.disabledReason}</span>
                      ) : item.description ? (
                        <span className="truncate text-xs text-muted-foreground">{item.description}</span>
                      ) : null}
                    </span>
                    {item.meta ? <span className="shrink-0 text-xs text-muted-foreground">{item.meta}</span> : null}
                    {!item.disabled && !disabled && min <= 1 ? (
                      <span
                        role="presentation"
                        onClick={(event) => {
                          event.stopPropagation();
                          chooseOnly(item);
                        }}
                        className="invisible shrink-0 text-xs text-primary group-hover:visible"
                      >
                        {tr('Chỉ chọn')}
                      </span>
                    ) : null}
                  </div>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="mt-1.5 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-1.5 pb-1 pt-2.5">
          {notice ? (
            <p role="alert" className="w-full text-13 text-destructive">
              {tr('Cần chọn ít nhất {{count}} mục', { count: min })}
            </p>
          ) : null}
          <Button
            type="button"
            variant="link"
            size="sm"
            onMouseDown={(event) => event.preventDefault()}
            onClick={enabledAllChosen ? clearAll : selectAll}
          >
            {enabledAllChosen ? tr('Bỏ chọn hết') : tr('Chọn tất cả')}
          </Button>
          <span className="flex flex-nowrap items-center gap-2">
            <span className="text-xs tabular-nums text-muted-foreground">{tr('{{count}} đã chọn', { count: selected ? shown.length : value.length })}</span>
            <Button type="button" size="sm" onClick={() => closeList(true)}>
              {tr('Xong')}
            </Button>
          </span>
        </div>
      </Popover>
    </div>
  );
}
