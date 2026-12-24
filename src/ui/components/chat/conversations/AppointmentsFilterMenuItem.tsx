/**
 * The ⋮ menu item "Có lịch hẹn…" (Has appointments) of the conversation list.
 * Matches NotesFilterMenuItem: clicking opens a small inline row of presets (Sắp tới, Hôm nay, 7 ngày tới, Mọi lúc)
 * plus From / To date inputs for a custom range. The DB filters via erp_calendar_events (appointmentsFilterQuery).
 */
import React, { useState } from 'react';
import { cn } from '@/lib/cn';
import { Button, DateInput } from '@/components/ui';
import { CalendarClockIcon, CheckIcon, CloseIcon } from '@/components/common/icons';
import { customDateRange, toDateInputValue } from '@/lib/chat/conversations/conversationDateRange';
import type { AppointmentPreset, ConversationAppointmentsFilter } from '@/lib/chat/conversations/conversationListFilters';
import { tr } from '../../../../shared/i18n';
import { FILTER_MENU_CAPTION, FILTER_MENU_CHECK, FILTER_MENU_ROW, FILTER_MENU_ROW_ON } from './filterMenuStyles';

type QuickPreset = Exclude<AppointmentPreset, 'custom'>;

const PRESET_LABEL: Record<QuickPreset, () => string> = {
  upcoming: () => tr('Sắp tới'),
  today: () => tr('Hôm nay'),
  next7d: () => tr('7 ngày tới'),
  any: () => tr('Mọi lúc'),
};

const PRESETS: readonly QuickPreset[] = ['upcoming', 'today', 'next7d', 'any'];

/** "Lịch hẹn: Sắp tới" / "Lịch hẹn: 22/12 – 31/12": used for the menu row and the chip under the tabs. */
export function appointmentsFilterLabel(filter: ConversationAppointmentsFilter): string {
  const label = filter.preset === 'custom' && filter.range
    ? filter.range.label
    : PRESET_LABEL[filter.preset === 'custom' ? 'any' : filter.preset]();
  return tr('Lịch hẹn: {{label}}', { label });
}

const choiceClass = (active: boolean) => `h-7 px-2.5 rounded-md text-13 ${
  active ? 'bg-primary/10 text-primary font-medium' : 'bg-muted text-foreground/80 hover:bg-accent hover:text-foreground'
}`;

export default function AppointmentsFilterMenuItem({ value, onChange, onDone }: {
  value: ConversationAppointmentsFilter | null;
  onChange: (next: ConversationAppointmentsFilter | null) => void;
  /** A choice was applied: the menu closes. */
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const apply = (next: ConversationAppointmentsFilter) => {
    onChange(next);
    setOpen(false);
    onDone();
  };

  const toggle = () => {
    if (!open) {
      const today = toDateInputValue(Date.now());
      setFrom(value?.preset === 'custom' && value.range ? toDateInputValue(value.range.fromTs) : today);
      setTo(value?.preset === 'custom' && value.range ? toDateInputValue(value.range.toTs) : today);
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
          title={tr('Hội thoại có lịch hẹn liên kết trong Lịch làm việc')}
          className={cn(FILTER_MENU_ROW, 'flex-1')}
        >
          <span className="shrink-0"><CalendarClockIcon className="w-4 h-4" /></span>
          <span className="min-w-0 truncate">{value ? appointmentsFilterLabel(value) : tr('Có lịch hẹn…')}</span>
          {value && <CheckIcon className={FILTER_MENU_CHECK} />}
        </button>
        {value && (
          <button
            type="button"
            onClick={() => { onChange(null); setOpen(false); }}
            title={tr('Bỏ lọc lịch hẹn')}
            aria-label={tr('Bỏ lọc lịch hẹn')}
            className="flex items-center self-stretch rounded-lg px-2 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <CloseIcon className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
      {open && (
        <div className="px-3 pb-2 pt-1 space-y-1.5">
          <div className={FILTER_MENU_CAPTION}>{tr('Lịch hẹn')}</div>
          <div className="flex flex-wrap gap-1">
            {PRESETS.map((preset) => {
              const active = value?.preset === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={active}
                  onClick={() => apply({ preset })}
                  className={choiceClass(active)}
                >
                  {PRESET_LABEL[preset]()}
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
                if (range) apply({ preset: 'custom', range });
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
