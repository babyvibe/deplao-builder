import React from 'react';
import type { LabelData } from '@/store/app/appStore';
import { MultiSelect, Select, type MultiSelectItem } from '@/components/ui';
import { tr } from '../../../../shared/i18n';

interface ZaloLabelSelectorProps {
  allLabels: LabelData[];
  selectedIds: number[];
  onChange: (ids: number[]) => void;
  /** When true, only one label can be selected at a time (Zalo keeps one label per conversation) */
  singleSelect?: boolean;
}

/** Zalo label picker: a single-choice Select, or a MultiSelect with colour dots and emoji. */
export default function ZaloLabelSelector({ allLabels, selectedIds, onChange, singleSelect = false }: ZaloLabelSelectorProps) {
  if (singleSelect) {
    return (
      <div className="w-full">
        <Select wrapperClassName="w-full" value={selectedIds[0] != null ? String(selectedIds[0]) : ''}
          onChange={e => onChange(e.target.value ? [Number(e.target.value)] : [])}>
          <option value="">{tr('Không gắn nhãn')}</option>
          {allLabels.map(label => (
            <option key={label.id} value={String(label.id)}>{label.text}</option>
          ))}
        </Select>
        <p className="mt-1 text-10 text-muted-foreground">{tr('Zalo chỉ cho 1 nhãn / hội thoại')}</p>
      </div>
    );
  }

  const items: MultiSelectItem<string>[] = allLabels.map(label => ({
    value: String(label.id),
    label: label.text,
    icon: (
      <span className="flex items-center gap-1">
        <span className="size-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: label.color || '#3b82f6' }} />
        {label.emoji && <span>{label.emoji}</span>}
      </span>
    ),
  }));

  return (
    <MultiSelect wrapperClassName="w-full" items={items} value={selectedIds.map(String)}
      onChange={values => onChange(values.map(Number))} placeholder={tr('Chọn nhãn...')}
      summary={count => tr('Đã chọn {{count}} nhãn', { count })} />
  );
}
