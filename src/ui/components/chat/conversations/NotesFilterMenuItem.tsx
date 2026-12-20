/**
 * The ⋮ menu item "Có ghi chú…" (Has notes) of the conversation list. On: "Có ghi chú: 7 ngày qua" with the check mark
 * and ✕, like "Theo khoảng ngày…"; rows and text use the shared menu sizes (filterMenuStyles). Clicking it opens a small panel to choose when the notes were written: any time, a preset, or a
 * From / To range of local days. The DB does the filtering (notesFilterQuery).
 */
import React, { useState } from 'react';
import { cn } from '@/lib/cn';
import { Button, DateInput } from '@/components/ui';
import { CheckIcon, CloseIcon, FileTextIcon } from '@/components/common/icons';
import {
  customDateRange, DATE_RANGE_PRESETS, presetDateRange, toDateInputValue,
} from '@/lib/chat/conversations/conversationDateRange';
import type { ConversationNotesFilter } from '@/lib/chat/conversations/conversationListFilters';
import { tr } from '../../../../shared/i18n';
import { FILTER_MENU_CAPTION, FILTER_MENU_CHECK, FILTER_MENU_ROW, FILTER_MENU_ROW_ON } from './filterMenuStyles';

/** "Có ghi chú" / "Có ghi chú: 7 ngày qua": the menu item and the label with ✕ under the tabs. */
export function notesFilterLabel(notes: ConversationNotesFilter): string {
  return notes.range ? tr('Có ghi chú: {{label}}', { label: notes.range.label }) : tr('Có ghi chú');
}

const choiceClass = (active: boolean) => `h-7 px-2.5 rounded-md text-13 ${
  active ? 'bg-primary/10 text-primary font-medium' : 'bg-muted text-foreground/80 hover:bg-accent hover:text-foreground'
}`;

export default function NotesFilterMenuItem({ value, onChange, onDone }: {
  value: ConversationNotesFilter | null;
  onChange: (next: ConversationNotesFilter | null) => void;
  /** A choice was applied: the menu closes. */
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const apply = (next: ConversationNotesFilter) => {
    onChange(next);
    setOpen(false);
    onDone();
  };
  const toggle = () => {
    if (!open) {
      const today = toDateInputValue(Date.now());
      setFrom(value?.range ? toDateInputValue(value.range.fromTs) : today);
      setTo(value?.range ? toDateInputValue(value.range.toTs) : today);
    }
    setOpen((current) => !current);
  };

  return (
    <>
      <div className={cn('flex items-center rounded-lg', value && FILTER_MENU_ROW_ON)}>
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          title={tr('Hội thoại có ghi chú lưu trong Deplao')}
          className={cn(FILTER_MENU_ROW, 'flex-1')}
        >
          <span><FileTextIcon className="w-4 h-4" /></span>
          <span className="truncate">{value ? notesFilterLabel(value) : tr('Có ghi chú…')}</span>
          {value && <CheckIcon className={FILTER_MENU_CHECK} />}
        </button>
        {value && (
          <button
            type="button"
            onClick={() => { onChange(null); setOpen(false); }}
            title={tr('Bỏ lọc ghi chú')}
            aria-label={tr('Bỏ lọc ghi chú')}
            className="flex items-center self-stretch rounded-lg px-2 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <CloseIcon className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
      {open && (
        <div className="px-3 pb-2 pt-1 space-y-1.5">
          <div className={FILTER_MENU_CAPTION}>{tr('Ghi chú viết trong')}</div>
          <div className="flex flex-wrap gap-1">
            <button type="button" aria-pressed={!!value && !value.range} onClick={() => apply({ range: null })} className={choiceClass(!!value && !value.range)}>
              {tr('Mọi lúc')}
            </button>
            {DATE_RANGE_PRESETS.map((item) => {
              const active = value?.range?.preset === item.preset;
              return (
                <button
                  key={item.preset}
                  type="button"
                  aria-pressed={active}
                  onClick={() => apply({ range: presetDateRange(item.preset) })}
                  className={choiceClass(active)}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
          <label className={cn('flex items-center gap-2', FILTER_MENU_CAPTION)}>
            <span className="w-10 flex-shrink-0">{tr('Từ')}</span>
            <DateInput controlSize="sm" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)}
              className="flex-1 min-w-0 px-2" />
          </label>
          <label className={cn('flex items-center gap-2', FILTER_MENU_CAPTION)}>
            <span className="w-10 flex-shrink-0">{tr('Đến')}</span>
            <DateInput controlSize="sm" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)}
              className="flex-1 min-w-0 px-2" />
          </label>
          <div className="flex justify-end">
            <Button
              variant="link"
              size="sm"
              disabled={!from && !to}
              onClick={() => {
                const range = customDateRange(from, to);
                if (range) apply({ range });
              }}
            >
              {tr('Áp dụng')}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
