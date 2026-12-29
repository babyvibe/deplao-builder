/**
 * The standard single-account picker of the app. The trigger is the kit Select trigger (same height and look) showing the account
 * picture + name. The list is drawn in the kit Popover, grouped by channel (Zalo, Facebook, Facebook Page, Telegram…); each row has the picture with a
 * channel badge, the name and one secondary line (phone, @username or UID). Over 7 accounts a search box finds by name, phone or UID.
 * Disconnected accounts stay selectable and show "Chưa kết nối" under the name; `lockDisconnected` locks them instead. The "tất cả" (all) row sits at the top
 * (`allLabel`, picking it → null). `note` is a short note after each name (e.g. "riêng" (private)).
 */
import React, { useId, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { rem } from '@/lib/app/uiScale';
import { matchAccountSearch } from '@/lib/accounts/accountSearch';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { isFacebook, isFacebookPage, isTelegram, isZalo, isWhatsApp, isInstagram } from '@/lib/channels/channelHelper';
import { CheckIcon, ChevronDownIcon, UsersIcon } from '@/components/common/icons';
import type { ControlSize } from '@/components/ui/input';
import { Popover, type PopoverPlacement } from '@/components/ui/popover';
import {
  LIST_CLASS,
  ROW_CLASS,
  TRIGGER_BASE,
  TRIGGER_CHEVRON,
  TRIGGER_SIZE,
  ListEmpty,
  ListGroupTitle,
  ListSearchBox,
  firstEnabledIndex,
  listOptionId,
  useFocusWhenOpen,
  useKeepActiveVisible,
  useListKeys,
} from '@/components/ui/select';
import { getChannelLabel, resolveAccountChannel } from '../../../../configs/channels/channelConfig';
import { fbpPageId } from '../../../../shared/facebookPage/ids';
import { AccountAvatar } from './AccountAvatar';
import { tr } from '../../../../shared/i18n';

export type SelectableAccount = Pick<AccountInfo, 'zalo_id' | 'full_name' | 'avatar_url' | 'channel' | 'phone' | 'username'> & {
  /** Live connection state; only an explicit false locks the account (lists without live state stay open). */
  isConnected?: boolean;
};

/** A list with more accounts than this gets a search box. */
export const ACCOUNT_SEARCH_MIN = 7;

/** Panel width of the account lists (18rem at the 16 px root). */
export const ACCOUNT_LIST_WIDTH = 288;

/** Secondary line under the name: channel · phone (or @username). */
export function accountSelectDetail(account: SelectableAccount): string {
  const channel = getChannelLabel(resolveAccountChannel(account));
  if (account.phone) return `${channel} · ${account.phone}`;
  if (account.username) return `${channel} · @${account.username}`;
  return channel;
}

/** Secondary line of a list row: phone, else @username, else the UID (a Facebook Page: the id Facebook shows). */
export function accountSecondaryLine(account: SelectableAccount): string {
  if (account.phone) return account.phone;
  if (account.username) return `@${account.username}`;
  return fbpPageId(account.zalo_id) || account.zalo_id;
}

/** True only when the live state says the account is disconnected (unknown counts as connected). */
export function isAccountDisconnected(account: SelectableAccount): boolean {
  return account.isConnected === false;
}

/** Why an account cannot be picked (shown under its name), or null when it can. Locks only with `lockDisconnected`. */
export function accountLockReason(account: SelectableAccount, lockDisconnected = false): string | null {
  return lockDisconnected && isAccountDisconnected(account) ? tr('Chưa kết nối') : null;
}

/** Status line under the name of a disconnected account: an amber dot and "Chưa kết nối" (Not connected). */
export function AccountStatusLine() {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" />
      <span className="truncate">{tr('Chưa kết nối')}</span>
    </span>
  );
}

/** Grouped by channel, in the order Zalo → Facebook → Facebook Page → Telegram (personal + bot) → other channels; keeps the account order within a group. */
export function groupAccountsByChannel<T extends SelectableAccount>(accounts: readonly T[]): Array<{ label: string; accounts: T[] }> {
  const groups: Array<{ label: string; test: (channel?: string) => boolean; accounts: T[] }> = [
    { label: getChannelLabel('zalo'), test: (channel) => isZalo(channel as any), accounts: [] },
    { label: getChannelLabel('facebook'), test: (channel) => isFacebook(channel as any), accounts: [] },
    { label: getChannelLabel('facebook_page'), test: (channel) => isFacebookPage(channel as any), accounts: [] },
    { label: getChannelLabel('telegram_user'), test: (channel) => isTelegram(channel as any), accounts: [] },
    { label: getChannelLabel('whatsapp'), test: (channel) => isWhatsApp(channel as any), accounts: [] },
    { label: getChannelLabel('instagram'), test: (channel) => isInstagram(channel as any), accounts: [] },
  ];
  const other: T[] = [];
  for (const account of accounts) {
    const channel = resolveAccountChannel(account);
    const group = groups.find((item) => item.test(channel));
    if (group) group.accounts.push(account); else other.push(account);
  }
  const result = groups.filter((group) => group.accounts.length > 0).map(({ label, accounts: list }) => ({ label, accounts: list }));
  if (other.length) result.push({ label: tr('Khác'), accounts: other });
  return result;
}

export interface AccountSelectProps<T extends SelectableAccount = SelectableAccount> {
  accounts: readonly T[];
  /** The selected zalo_id; null = the "tất cả" (all) row (when `allLabel` is set) or nothing selected yet */
  value: string | null;
  onChange: (accountId: string | null) => void;
  /** First "all" row, e.g. "Tất cả tài khoản (mặc định)" (All accounts (default)); picking it → onChange(null) */
  allLabel?: string;
  /** Secondary line of the "all" row */
  allDetail?: string;
  placeholder?: string;
  /** Small note text after the name (e.g. "riêng" (private)) */
  note?: (account: T) => string | null | undefined;
  /** sm: smaller trigger (36px); md: the kit input height (40px). Kept for existing callers; `controlSize` wins when set. */
  size?: 'sm' | 'md';
  /** Trigger height: sm 36px, md 40px, lg 44px (the kit Select sizes) */
  controlSize?: ControlSize;
  /** Search box above the list. Default: on when there are more than 7 accounts. */
  searchable?: boolean;
  align?: 'start' | 'end';
  side?: 'bottom' | 'top';
  disabled?: boolean;
  /** Lock the accounts that are known to be disconnected (they show the reason and cannot be picked). Default: they stay selectable. */
  lockDisconnected?: boolean;
  /** Class for the wrapper (width, e.g. w-64 / w-full) */
  triggerClassName?: string;
  'aria-label'?: string;
}

interface PickerRow<T> {
  key: string;
  /** The account's zalo_id, or null for the "all" row */
  value: string | null;
  text: string;
  disabled: boolean;
  /** Channel title shown above the row, or null */
  group: string | null;
  account?: T;
}

export default function AccountSelect<T extends SelectableAccount>({
  accounts, value, onChange, allLabel, allDetail, placeholder = tr('Chọn tài khoản'), note, size = 'md', controlSize,
  searchable, align = 'start', side = 'bottom', disabled = false, lockDisconnected = false, triggerClassName, 'aria-label': ariaLabel,
}: AccountSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const selected = value ? accounts.find((account) => account.zalo_id === value) : undefined;
  const groups = groupAccountsByChannel(accounts);
  const showGroupLabels = groups.length > 1;
  const searchOn = searchable ?? accounts.length > ACCOUNT_SEARCH_MIN;
  const triggerSize: ControlSize = controlSize ?? (size === 'sm' ? 'sm' : 'md');
  const selectedNote = selected ? note?.(selected) : null;

  // Rows in list order: the "all" row (only without a search), then the accounts by channel group, filtered by the search.
  const buildRows = (text: string): PickerRow<T>[] => {
    const q = text.trim();
    const rows: PickerRow<T>[] = [];
    if (allLabel && !q) rows.push({ key: '__all__', value: null, text: allLabel, disabled: false, group: null });
    for (const group of groups) {
      for (const account of group.accounts) {
        if (q && !matchAccountSearch(account, text)) continue;
        rows.push({
          key: account.zalo_id,
          value: account.zalo_id,
          text: account.full_name || account.zalo_id,
          disabled: accountLockReason(account, lockDisconnected) !== null,
          group: showGroupLabels ? group.label : null,
          account,
        });
      }
    }
    return rows;
  };

  const rows = buildRows(query);
  useFocusWhenOpen(open, searchOn ? searchRef : listRef);
  useKeepActiveVisible(baseId, active, open);

  const openList = () => {
    if (disabled) return;
    const initial = buildRows('');
    const index = initial.findIndex((row) => row.value === (value || null));
    setQuery('');
    setActive(index >= 0 && !initial[index].disabled ? index : firstEnabledIndex(initial));
    setOpen(true);
  };

  const closeList = (refocus: boolean) => {
    setOpen(false);
    setQuery('');
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  };

  const pick = (row: PickerRow<T>) => {
    if (row.disabled) return;
    if (row.value !== (value || null)) onChange(row.value);
    closeList(true);
  };

  const changeQuery = (next: string) => {
    setQuery(next);
    setActive(firstEnabledIndex(buildRows(next)));
  };

  const listKeys = useListKeys({
    items: rows,
    active,
    setActive,
    onPick: (index) => pick(rows[index]),
    onTab: () => closeList(true),
    typeahead: !searchOn,
  });

  const muted = !selected && !allLabel;

  return (
    <div className={cn('relative min-w-0', triggerClassName)}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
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
        className={cn(TRIGGER_BASE, TRIGGER_SIZE[triggerSize])}
      >
        {selected ? (
          <AccountAvatar account={selected} size={24} />
        ) : allLabel ? (
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <UsersIcon className="size-3" />
          </span>
        ) : null}
        <span className={cn('min-w-0 flex-1 truncate', muted && 'text-subtle-foreground')}>
          {selected ? selected.full_name || selected.zalo_id : allLabel || placeholder}
        </span>
        {selectedNote && <span className="shrink-0 text-11 text-muted-foreground">{selectedNote}</span>}
        <ChevronDownIcon className={TRIGGER_CHEVRON} />
      </button>

      <Popover
        open={open}
        onOpenChange={(next) => {
          if (!next) closeList(false);
        }}
        anchorRef={triggerRef}
        placement={`${side === 'top' ? 'top' : 'bottom'}-${align}` as PopoverPlacement}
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
          tabIndex={-1}
          aria-activedescendant={searchOn ? undefined : active >= 0 ? listOptionId(baseId, active) : undefined}
          className={LIST_CLASS}
        >
          {rows.length === 0 ? (
            query ? (
              <ListEmpty query={query} onClear={() => changeQuery('')} />
            ) : (
              <p className="px-3 py-3 text-sm text-muted-foreground">{tr('Chưa có tài khoản nào')}</p>
            )
          ) : (
            rows.map((row, index) => {
              const isSelected = row.value === (value || null);
              const showGroup = !!row.group && row.group !== rows[index - 1]?.group;
              const account = row.account;
              const accountNote = account ? note?.(account) : null;
              const offline = account ? isAccountDisconnected(account) : false;
              const detail = account ? accountSecondaryLine(account) : allDetail;
              return (
                <React.Fragment key={row.key}>
                  {showGroup ? <ListGroupTitle>{row.group}</ListGroupTitle> : null}
                  <div
                    id={listOptionId(baseId, index)}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={row.disabled || undefined}
                    data-index={index}
                    onMouseDown={(event) => event.preventDefault()}
                    onPointerMove={() => {
                      if (!row.disabled && active !== index) setActive(index);
                    }}
                    onClick={() => pick(row)}
                    className={cn(
                      ROW_CLASS,
                      index === active && 'bg-muted',
                      isSelected && 'font-medium',
                      row.disabled && 'cursor-not-allowed opacity-50',
                    )}
                  >
                    {account ? (
                      <AccountAvatar account={account} size={32} ringed />
                    ) : (
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                        <UsersIcon className="size-4" />
                      </span>
                    )}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm">
                        {row.text}
                        {accountNote && <span className="ml-1.5 text-11 font-normal text-muted-foreground">{accountNote}</span>}
                      </span>
                      {offline ? <AccountStatusLine /> : detail ? <span className="truncate text-xs text-muted-foreground">{detail}</span> : null}
                    </span>
                    <span aria-hidden="true" className="flex shrink-0">
                      <CheckIcon className={cn('size-4 text-primary', !isSelected && 'invisible')} />
                    </span>
                  </div>
                  {row.key === '__all__' && rows.length > 1 ? <div role="separator" className="my-1 h-px bg-border/60" /> : null}
                </React.Fragment>
              );
            })
          )}
        </div>
      </Popover>
    </div>
  );
}
