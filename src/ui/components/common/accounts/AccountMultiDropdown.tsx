/**
 * AccountMultiDropdown: picks several accounts. The trigger is always one line: one account shows picture + name, two or more show up to 3 small overlapping
 * pictures and "Đã chọn N tài khoản" (`summary` overrides the text); all chosen shows `allLabel`; the tooltip lists the names. The list is drawn in the kit Popover with the rules of the kit MultiSelect: a checkbox before each row,
 * "Chỉ chọn" (Only select) on hover, a sticky footer with "Chọn tất cả" / "Bỏ chọn hết", the count and "Xong", and a notice when
 * the minimum would be broken. Rows are grouped by channel; above 7 accounts a search box finds by name, phone or UID.
 * Disconnected accounts stay selectable and show "Chưa kết nối" under the name; `lockDisconnected` locks them instead.
 * Shared by: the analytics account filter, campaign clone, conversation settings, label and quick-message settings.
 */
import React, { useId, useRef, useState } from 'react';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { matchAccountSearch } from '@/lib/accounts/accountSearch';
import { cn } from '@/lib/cn';
import { rem } from '@/lib/app/uiScale';
import { CheckIcon, ChevronDownIcon } from '@/components/common/icons';
import { Button } from '@/components/ui/button';
import { Popover, type PopoverPlacement } from '@/components/ui/popover';
import {
  LIST_CLASS,
  ROW_CLASS,
  TRIGGER_BASE,
  TRIGGER_CHEVRON,
  ListEmpty,
  ListGroupTitle,
  ListSearchBox,
  firstEnabledIndex,
  listOptionId,
  useFocusWhenOpen,
  useKeepActiveVisible,
  useListKeys,
} from '@/components/ui/select';
import { tr } from '../../../../shared/i18n';
import { AccountAvatar } from './AccountAvatar';
import {
  ACCOUNT_LIST_WIDTH,
  ACCOUNT_SEARCH_MIN,
  AccountStatusLine,
  accountLockReason,
  accountSecondaryLine,
  groupAccountsByChannel,
  isAccountDisconnected,
} from './AccountSelect';

interface Props {
  accounts: AccountInfo[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  /** Opens below (default) or above */
  dropPosition?: 'down' | 'up';
  /** takes the full width of the container */
  fullWidth?: boolean;
  /** placeholder text when nothing is selected yet */
  placeholder?: string;
  /** Trigger label when every account is chosen (default "Tất cả tài khoản") */
  allLabel?: string;
  /** Footer label while not everything shown is chosen (default "Chọn tất cả") */
  selectAllLabel?: string;
  /** Fewest accounts that must stay selected (default 0). Removing below it is refused and the list says why. */
  minSelected?: number;
  /** "Chỉ chọn" (Only select) on hover; hidden when minSelected is above 1 */
  showOnlyAction?: boolean;
  /** Search box (name, @username, UID, phone) from 7 accounts; false turns it off */
  searchable?: boolean;
  /** Extra classes for the trigger button (e.g. the taller field of a form) */
  triggerClassName?: string;
  /** Lock the accounts that are known to be disconnected (they show the reason and cannot be picked). Default: they stay selectable. */
  lockDisconnected?: boolean;
  /** Trigger text when two or more are chosen. Default: "Đã chọn {{count}} tài khoản". */
  summary?: (count: number) => string;
}

interface Row {
  key: string;
  account: AccountInfo;
  /** Channel title shown above the row, or null */
  group: string | null;
  disabled: boolean;
  text: string;
}

export default function AccountMultiDropdown({
  accounts,
  selectedIds,
  onChange,
  dropPosition = 'down',
  fullWidth = false,
  placeholder = tr('Chọn tài khoản...'),
  allLabel = tr('Tất cả tài khoản'),
  selectAllLabel = tr('Chọn tất cả'),
  minSelected = 0,
  showOnlyAction = true,
  searchable,
  triggerClassName,
  lockDisconnected = false,
  summary = (count: number) => tr('Đã chọn {{count}} tài khoản', { count }),
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const [notice, setNotice] = useState(false);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const groups = groupAccountsByChannel(accounts);
  const showGroupLabels = groups.length > 1;
  const searchOn = searchable ?? accounts.length > ACCOUNT_SEARCH_MIN;
  const chosenSet = new Set(selectedIds);
  const chosenAccounts = accounts.filter((account) => chosenSet.has(account.zalo_id));
  const allChosen = accounts.length > 0 && chosenAccounts.length === accounts.length;

  // Rows in list order (grouped by channel), filtered by the search.
  const buildRows = (text: string): Row[] => {
    const q = text.trim();
    const out: Row[] = [];
    for (const group of groups) {
      for (const account of group.accounts) {
        if (q && !matchAccountSearch(account, text)) continue;
        out.push({
          key: account.zalo_id,
          account,
          group: showGroupLabels ? group.label : null,
          disabled: accountLockReason(account, lockDisconnected) !== null,
          text: account.full_name || account.zalo_id,
        });
      }
    }
    return out;
  };

  const rows = buildRows(query);
  // Select all / clear all act on the rows shown: the search matches, or every enabled account.
  const scope = rows.filter((row) => !row.disabled);
  const scopeChosen = scope.length > 0 && scope.every((row) => chosenSet.has(row.key));

  useFocusWhenOpen(open, searchOn ? searchRef : listRef);
  useKeepActiveVisible(baseId, active, open);

  const openList = () => {
    setQuery('');
    setNotice(false);
    setActive(firstEnabledIndex(buildRows('')));
    setOpen(true);
  };

  const closeList = (refocus: boolean) => {
    setOpen(false);
    setQuery('');
    setNotice(false);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  };

  // Adds or removes one account. Removing below `minSelected` is refused and the list says why.
  const toggleOne = (id: string) => {
    if (chosenSet.has(id)) {
      if (selectedIds.length <= minSelected) {
        setNotice(true);
        return;
      }
      setNotice(false);
      onChange(selectedIds.filter((value) => value !== id));
    } else {
      setNotice(false);
      onChange([...selectedIds, id]);
    }
  };

  const pickRow = (row: Row) => {
    if (!row.disabled) toggleOne(row.key);
  };

  const chooseOnly = (id: string) => {
    setNotice(false);
    onChange([id]);
  };

  // Clears the rows shown; the locked accounts and the ones outside the search stay as they are.
  const clearScope = () => {
    const shown = new Set(scope.map((row) => row.key));
    const rest = selectedIds.filter((id) => !shown.has(id));
    if (rest.length < minSelected) {
      setNotice(true);
      return;
    }
    setNotice(false);
    onChange(rest);
  };

  const fillScope = () => {
    setNotice(false);
    const next = new Set(selectedIds);
    scope.forEach((row) => next.add(row.key));
    onChange(Array.from(next));
  };

  const changeQuery = (next: string) => {
    setQuery(next);
    setActive(firstEnabledIndex(buildRows(next)));
  };

  const listKeys = useListKeys({
    items: rows,
    active,
    setActive,
    onPick: (index) => pickRow(rows[index]),
    onTab: () => closeList(true),
    typeahead: !searchOn,
  });

  if (accounts.length === 0) return null;

  const placement: PopoverPlacement = dropPosition === 'up' ? 'top-start' : 'bottom-start';

  return (
    <div className={cn('relative min-w-0', fullWidth && 'w-full')}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => (open ? closeList(false) : openList())}
        onKeyDown={(event) => {
          // Enter and Space open through the native click on the button.
          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !open) {
            event.preventDefault();
            openList();
          }
        }}
        title={chosenAccounts.length > 0 ? chosenAccounts.slice(0, 15).map((a) => a.full_name || a.zalo_id).join(', ') + (chosenAccounts.length > 15 ? '…' : '') : undefined}
        className={cn(
          TRIGGER_BASE,
          'h-10 px-3 flex-nowrap overflow-hidden whitespace-nowrap',
          fullWidth ? 'w-full' : 'w-auto min-w-40 max-w-full',
          triggerClassName,
        )}
      >
        <span className="flex min-w-0 flex-1 flex-nowrap items-center gap-2 overflow-hidden">
          {chosenAccounts.length === 0 ? (
            <span className="min-w-0 truncate text-subtle-foreground">{placeholder}</span>
          ) : allChosen ? (
            <span className="min-w-0 truncate">{allLabel}</span>
          ) : chosenAccounts.length === 1 ? (
            <>
              <AccountAvatar account={chosenAccounts[0]} size={24} />
              <span className="min-w-0 truncate">{chosenAccounts[0].full_name || chosenAccounts[0].zalo_id}</span>
            </>
          ) : (
            <>
              <span className="flex shrink-0 items-center">
                {chosenAccounts.slice(0, 3).map((account, index) => (
                  <AccountAvatar key={account.zalo_id} account={account} size={20} className={cn('ring-2 ring-field', index > 0 && '-ml-1.5')} />
                ))}
              </span>
              <span className="min-w-0 truncate">{summary(chosenAccounts.length)}</span>
            </>
          )}
        </span>
        <ChevronDownIcon className={TRIGGER_CHEVRON} />
      </button>

      <Popover
        open={open}
        onOpenChange={(next) => {
          if (!next) closeList(false);
        }}
        anchorRef={triggerRef}
        placement={placement}
        matchWidth
        className="flex flex-col"
        style={{ width: rem(ACCOUNT_LIST_WIDTH) }}
        onKeyDown={listKeys}
      >
        {searchOn ? (
          <div className="shrink-0">
            <ListSearchBox
              inputRef={searchRef}
              value={query}
              onChange={changeQuery}
              onClear={() => {
                changeQuery('');
                searchRef.current?.focus({ preventScroll: true });
              }}
              placeholder={tr('Tìm tên, SĐT, UID...')}
              activeDescendant={active >= 0 ? listOptionId(baseId, active) : undefined}
            />
          </div>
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
          {rows.length === 0 ? (
            <ListEmpty query={query} onClear={() => changeQuery('')} />
          ) : (
            rows.map((row, index) => {
              const on = chosenSet.has(row.key);
              const showGroup = !!row.group && row.group !== rows[index - 1]?.group;
              const offline = isAccountDisconnected(row.account);
              const showOnly = showOnlyAction && !row.disabled && minSelected <= 1;
              return (
                <React.Fragment key={row.key}>
                  {showGroup ? <ListGroupTitle>{row.group}</ListGroupTitle> : null}
                  <div
                    id={listOptionId(baseId, index)}
                    role="option"
                    aria-selected={on}
                    aria-disabled={row.disabled || undefined}
                    data-index={index}
                    onMouseDown={(event) => event.preventDefault()}
                    onPointerMove={() => {
                      if (!row.disabled && active !== index) setActive(index);
                    }}
                    onClick={() => pickRow(row)}
                    className={cn(
                      'group',
                      ROW_CLASS,
                      index === active && 'bg-muted',
                      row.disabled && 'cursor-not-allowed opacity-50',
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'flex size-[1.125rem] shrink-0 items-center justify-center rounded border-[1.5px] transition-[background-color,border-color] duration-150',
                        on ? 'border-primary bg-primary text-white' : 'border-border-strong bg-field',
                      )}
                    >
                      {on ? <CheckIcon className="size-[0.8125rem] [stroke-width:3]" /> : null}
                    </span>
                    <AccountAvatar account={row.account} size={32} ringed />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm">{row.text}</span>
                      {offline ? <AccountStatusLine /> : <span className="truncate text-xs text-muted-foreground">{accountSecondaryLine(row.account)}</span>}
                    </span>
                    {showOnly ? (
                      <span
                        role="presentation"
                        onClick={(event) => {
                          event.stopPropagation();
                          chooseOnly(row.key);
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

        <div className="sticky bottom-0 shrink-0 mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-border bg-popover px-1.5 pb-1 pt-2.5">
          {notice ? (
            <p role="alert" className="w-full text-13 text-destructive">
              {tr('Cần chọn ít nhất {{count}} tài khoản', { count: minSelected })}
            </p>
          ) : null}
          <Button
            type="button"
            variant="link"
            size="sm"
            disabled={scope.length === 0}
            onMouseDown={(event) => event.preventDefault()}
            onClick={scopeChosen ? clearScope : fillScope}
          >
            {scopeChosen ? tr('Bỏ chọn hết') : selectAllLabel}
          </Button>
          <span className="flex flex-nowrap items-center gap-2">
            <span className="text-xs tabular-nums text-muted-foreground">{tr('{{count}} đã chọn', { count: selectedIds.length })}</span>
            <Button type="button" size="sm" onClick={() => closeList(true)}>
              {tr('Xong')}
            </Button>
          </span>
        </div>
      </Popover>
    </div>
  );
}
