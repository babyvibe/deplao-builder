/**
 * LabelMultiSelect: shared label picker for filters that match Deplao labels and Zalo labels.
 * Built on the kit MultiSelect (one line, "Đã chọn N nhãn"). When both sources have labels the list has three tabs:
 * Tất cả (labels with the same name merged into one row), Deplao, Zalo. Every time the list opens it starts on Tất cả.
 * With one source only, there are no tabs. The value stays ids per source; a merged row stands for all of its ids.
 *
 * ```tsx
 * <LabelMultiSelect
 *   deplaoLabels={localLabels.map((l) => ({ id: l.id, name: l.name, color: l.color, emoji: l.emoji }))}
 *   zaloLabels={zaloLabels}
 *   value={{ deplao: localIds, zalo: zaloIds }}
 *   onChange={(next) => { setLocalIds(next.deplao); setZaloIds(next.zalo); }}
 * />
 * ```
 */
import React, { useCallback, useMemo, useState } from 'react';
import { MultiSelect, SegmentedControl, type MultiSelectItem } from '@/components/ui';
import type { ControlSize } from '@/components/ui/input';
import { groupChosenLabels, mergeLabelsByName, type LabelLike } from '../../../../shared/crm/labelGroups';
import { tr } from '../../../../shared/i18n';

export interface LabelSelection {
  deplao: number[];
  zalo: number[];
}

export interface LabelMultiSelectProps {
  deplaoLabels: LabelLike[];
  /** Empty or missing on channels without Zalo labels. */
  zaloLabels?: LabelLike[];
  value: LabelSelection;
  onChange: (next: LabelSelection) => void;
  placeholder?: string;
  controlSize?: ControlSize;
  wrapperClassName?: string;
  className?: string;
  disabled?: boolean;
  id?: string;
}

type Tab = 'all' | 'deplao' | 'zalo';

const NO_LABELS: LabelLike[] = [];

/** Colour dot + emoji before a label name. */
function LabelDot({ color, emoji }: { color?: string; emoji?: string }) {
  return (
    <span className="flex items-center gap-1">
      <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color || '#3b82f6' }} />
      {emoji ? <span className="text-11">{emoji}</span> : null}
    </span>
  );
}

interface Row {
  key: string;
  name: string;
  color?: string;
  emoji?: string;
  deplaoIds: number[];
  zaloIds: number[];
}

export default function LabelMultiSelect({
  deplaoLabels,
  zaloLabels = NO_LABELS,
  value,
  onChange,
  placeholder,
  controlSize,
  wrapperClassName,
  className,
  disabled,
  id,
}: LabelMultiSelectProps) {
  const [tab, setTab] = useState<Tab>('all');
  const hasBoth = deplaoLabels.length > 0 && zaloLabels.length > 0;
  const activeTab: Tab = hasBoth ? tab : zaloLabels.length > 0 ? 'zalo' : 'deplao';

  const merged = useMemo(() => mergeLabelsByName(deplaoLabels, zaloLabels), [deplaoLabels, zaloLabels]);

  const rows = useMemo<Row[]>(() => {
    if (activeTab === 'all') return merged.map((m) => ({ ...m, key: `n:${m.key}` }));
    if (activeTab === 'deplao') {
      return deplaoLabels.map((l) => ({ key: `l:${l.id}`, name: l.name, color: l.color, emoji: l.emoji, deplaoIds: [l.id], zaloIds: [] }));
    }
    return zaloLabels.map((l) => ({ key: `z:${l.id}`, name: l.name, color: l.color, emoji: l.emoji, deplaoIds: [], zaloIds: [l.id] }));
  }, [activeTab, merged, deplaoLabels, zaloLabels]);

  const deplaoSet = useMemo(() => new Set(value.deplao), [value.deplao]);
  const zaloSet = useMemo(() => new Set(value.zalo), [value.zalo]);

  const rowState = useCallback((row: Row): 'full' | 'some' | 'none' => {
    const total = row.deplaoIds.length + row.zaloIds.length;
    const chosen = row.deplaoIds.filter((x) => deplaoSet.has(x)).length + row.zaloIds.filter((x) => zaloSet.has(x)).length;
    return total > 0 && chosen === total ? 'full' : chosen > 0 ? 'some' : 'none';
  }, [deplaoSet, zaloSet]);

  const items = useMemo<MultiSelectItem<string>[]>(() => rows.map((row) => {
    const state = rowState(row);
    let meta: string | undefined;
    if (activeTab === 'all' && hasBoth) {
      meta = row.deplaoIds.length > 0 && row.zaloIds.length > 0 ? `${tr('Deplao')} + ${tr('Zalo')}` : row.deplaoIds.length > 0 ? tr('Deplao') : tr('Zalo');
    }
    return {
      value: row.key,
      label: row.name || tr('Nhãn không tên'),
      icon: <LabelDot color={row.color} emoji={row.emoji} />,
      mixed: state === 'some',
      meta,
    };
  }), [rows, rowState, activeTab, hasBoth]);

  const fullKeys = useMemo(() => rows.filter((row) => rowState(row) === 'full').map((row) => row.key), [rows, rowState]);

  const selected = useMemo(() => {
    const byName = new Map(merged.map((m) => [m.key, m]));
    return groupChosenLabels(value, deplaoLabels, zaloLabels).map((group) => {
      const info = byName.get(group.key);
      return {
        key: group.key,
        label: group.name || tr('Nhãn không tên'),
        icon: <LabelDot color={info?.color} emoji={info?.emoji} />,
      };
    });
  }, [value, deplaoLabels, zaloLabels, merged]);

  // MultiSelect reports the new list of fully chosen rows: diff it to find the rows added / removed.
  const handleChange = (keys: string[]) => {
    const before = new Set(fullKeys);
    const after = new Set(keys);
    const nextDeplao = new Set(value.deplao);
    const nextZalo = new Set(value.zalo);
    for (const row of rows) {
      if (after.has(row.key) && !before.has(row.key)) {
        row.deplaoIds.forEach((x) => nextDeplao.add(x));
        row.zaloIds.forEach((x) => nextZalo.add(x));
      } else if (!after.has(row.key) && before.has(row.key)) {
        row.deplaoIds.forEach((x) => nextDeplao.delete(x));
        row.zaloIds.forEach((x) => nextZalo.delete(x));
      }
    }
    onChange({ deplao: Array.from(nextDeplao), zalo: Array.from(nextZalo) });
  };

  const header = hasBoth ? (
    // Keep the focus where it is (search box) when a tab is clicked.
    <div className="px-1.5 pb-1.5 pt-0.5" onMouseDown={(event) => event.preventDefault()}>
      <SegmentedControl<Tab>
        size="sm"
        className="w-full [&>button]:flex-1"
        aria-label={tr('Nguồn nhãn')}
        value={tab}
        onValueChange={setTab}
        items={[
          { value: 'all', label: tr('Tất cả') },
          { value: 'deplao', label: tr('Deplao') },
          { value: 'zalo', label: tr('Zalo') },
        ]}
      />
    </div>
  ) : undefined;

  return (
    <MultiSelect
      id={id}
      items={items}
      value={fullKeys}
      onChange={handleChange}
      placeholder={placeholder ?? tr('Nhãn')}
      summary={(count) => tr('Đã chọn {{count}} nhãn', { count })}
      selected={selected}
      header={header}
      popoverClassName="min-w-[18rem]"
      onOpenChange={(open) => { if (open) setTab('all'); }}
      onChooseOnly={(key) => {
        const row = rows.find((r) => r.key === key);
        if (row) onChange({ deplao: [...row.deplaoIds], zalo: [...row.zaloIds] });
      }}
      searchable={merged.length > 7}
      controlSize={controlSize}
      wrapperClassName={wrapperClassName}
      className={className}
      disabled={disabled}
    />
  );
}
