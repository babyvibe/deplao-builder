/**
 * Content of the "Nhãn" filter (conversation list tabs): a segmented switch Local / Zalo, the match mode as radio
 * rows, then one checkbox row per label (colour dot + name). The first row "Tất cả ..." clears the filter and carries
 * the check mark while no label is picked. Rows, group titles and text share the sizes of the ⋮ menu next to it
 * (filterMenuStyles), so both menus read the same. The footer closes the list; only the label list scrolls (the root
 * shrinks inside the popover's max height), so the footer stays visible.
 * The parent owns the state and the Popover; this component only draws and reports.
 */
import React from 'react';
import { cn } from '@/lib/cn';
import { Button, SegmentedControl } from '@/components/ui';
import { LIST_CLASS } from '@/components/ui/select';
import ChannelBadge from '@/components/common/avatars/ChannelBadge';
import { CheckIcon, HardDriveIcon, TagIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import { FILTER_MENU_CHECK, FILTER_MENU_GROUP, FILTER_MENU_ROW, FILTER_MENU_TITLE } from './filterMenuStyles';

export type LabelFilterSource = 'local' | 'zalo';
export type LabelFilterMode = 'all' | 'any';

export interface LabelFilterItem {
  id: number;
  name: string;
  color?: string;
}

export interface LabelFilterMenuProps {
  source: LabelFilterSource;
  /** Zalo labels exist for this list (a Zalo account or the merged inbox). */
  canUseZalo: boolean;
  onSourceChange: (source: LabelFilterSource) => void;
  mode: LabelFilterMode;
  onModeChange: (mode: LabelFilterMode) => void;
  /** Labels of the current source. */
  labels: readonly LabelFilterItem[];
  selectedIds: readonly number[];
  onToggle: (id: number) => void;
  /** "Tất cả ...": clear the filter (the parent also closes the list). */
  onShowAll: () => void;
  onDone: () => void;
  /** Local labels could not be loaded (employee mode, Boss offline). */
  localLoadFailed?: boolean;
  onRetryLocal?: () => void;
  zaloSyncing?: boolean;
  onSyncZalo?: () => void;
  onEditZalo?: () => void;
}

const FALLBACK_COLOR = '#3b82f6';

/** Arrow keys move between the rows (match mode and labels); Tab still leaves the list. */
function moveRowFocus(event: React.KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-filter-row]'));
  if (!rows.length) return;
  event.preventDefault();
  const at = rows.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'ArrowDown'
    ? (at < 0 ? 0 : Math.min(rows.length - 1, at + 1))
    : (at < 0 ? rows.length - 1 : Math.max(0, at - 1));
  rows[next]?.focus();
}

export default function LabelFilterMenu({
  source, canUseZalo, onSourceChange, mode, onModeChange, labels, selectedIds, onToggle, onShowAll, onDone,
  localLoadFailed = false, onRetryLocal, zaloSyncing = false, onSyncZalo, onEditZalo,
}: LabelFilterMenuProps) {
  const picked = new Set(selectedIds);
  const isZalo = source === 'zalo';
  const modes: Array<{ value: LabelFilterMode; label: string }> = [
    { value: 'all', label: tr('Tất cả nhãn đã chọn') },
    { value: 'any', label: tr('Có chứa 1 trong số nhãn') },
  ];

  return (
    <div className="flex min-h-0 w-[18rem] max-w-full flex-col">
      {canUseZalo ? (
        <div className="px-1.5 pb-1 pt-1.5">
          <SegmentedControl<LabelFilterSource>
            size="sm"
            aria-label={tr('Nguồn nhãn')}
            value={source}
            onValueChange={onSourceChange}
            items={[
              { value: 'local', label: tr('Nhãn Local'), icon: <HardDriveIcon className="size-4" /> },
              { value: 'zalo', label: tr('Nhãn Zalo'), icon: <ChannelBadge channel="zalo" size="sm" /> },
            ]}
          />
        </div>
      ) : null}

      <div className="flex min-h-0 flex-col" onKeyDown={moveRowFocus}>
        <div role="presentation" className={FILTER_MENU_TITLE}>{tr('Cách lọc')}</div>
        <div role="group" aria-label={tr('Cách lọc')}>
          {modes.map((item) => {
            const on = mode === item.value;
            return (
              <button
                key={item.value}
                type="button"
                data-filter-row
                role="menuitemradio"
                aria-checked={on}
                onClick={() => onModeChange(item.value)}
                className={FILTER_MENU_ROW}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-4 shrink-0 rounded-full bg-field transition-[border-color] duration-150',
                    on ? 'border-[0.3125rem] border-primary' : 'border-[1.5px] border-border-strong',
                  )}
                />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className={cn(FILTER_MENU_GROUP, 'flex min-h-0 flex-col')}>
          <div role="presentation" className={cn(FILTER_MENU_TITLE, 'flex items-center justify-between gap-2')}>
            <span>{isZalo ? tr('Nhãn Zalo') : tr('Nhãn Local')}</span>
            {isZalo && onSyncZalo ? (
              <Button variant="link" size="sm" loading={zaloSyncing} onClick={onSyncZalo}>
                {tr('Cập nhật')}
              </Button>
            ) : null}
          </div>

          <div className={cn(LIST_CLASS, 'gap-0')}>
            <button type="button" data-filter-row role="menuitemradio" aria-checked={picked.size === 0} onClick={onShowAll} className={FILTER_MENU_ROW}>
              <TagIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{isZalo ? tr('Tất cả nhãn Zalo') : tr('Tất cả Nhãn Local')}</span>
              {picked.size === 0 ? <CheckIcon className={FILTER_MENU_CHECK} /> : null}
            </button>

            {labels.length === 0 ? (
              !isZalo && localLoadFailed ? (
                <div role="status" className="flex items-center justify-center gap-2 px-3 py-3 text-13 text-muted-foreground">
                  <span>{tr('Không tải được Nhãn Local')}</span>
                  {onRetryLocal ? <Button variant="link" size="sm" onClick={onRetryLocal}>{tr('Thử lại')}</Button> : null}
                </div>
              ) : (
                <p className="px-3 py-3 text-13 text-muted-foreground">{isZalo ? tr('Chưa có nhãn Zalo') : tr('Chưa có Nhãn Local')}</p>
              )
            ) : labels.map((label) => {
              const on = picked.has(label.id);
              return (
                <button
                  key={label.id}
                  type="button"
                  data-filter-row
                  role="menuitemcheckbox"
                  aria-checked={on}
                  onClick={() => onToggle(label.id)}
                  className={FILTER_MENU_ROW}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'flex size-4 shrink-0 items-center justify-center rounded border-[1.5px] transition-[background-color,border-color] duration-150',
                      on ? 'border-primary bg-primary text-white' : 'border-border-strong bg-field',
                    )}
                  >
                    {on ? <CheckIcon className="size-3 [stroke-width:3]" /> : null}
                  </span>
                  <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: label.color || FALLBACK_COLOR }} />
                  <span className="min-w-0 flex-1 truncate">{label.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="mt-1.5 flex shrink-0 items-center justify-between gap-2 border-t border-border px-1.5 pb-1 pt-2.5">
        {isZalo && onEditZalo ? (
          <Button variant="link" size="sm" onClick={onEditZalo}>{tr('Chỉnh sửa nhãn…')}</Button>
        ) : <span />}
        <span className="flex flex-nowrap items-center gap-2">
          {picked.size > 0 ? (
            <span className="text-13 tabular-nums text-muted-foreground">{tr('{{count}} đã chọn', { count: picked.size })}</span>
          ) : null}
          <Button size="sm" onClick={onDone}>{tr('Xong')}</Button>
        </span>
      </div>
    </div>
  );
}
