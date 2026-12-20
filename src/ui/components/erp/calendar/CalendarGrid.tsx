import React, { useRef, useState } from 'react';
import type { ErpCalendarEvent } from '../../../../models/erp';
import { tr, appLocale } from '../../../../shared/i18n';
import { cn } from '@/lib/cn';
import { Button, DropdownMenu, DropdownMenuItem } from '@/components/ui';
import { Popover } from '@/components/ui/popover';
import { EditIcon, TrashIcon, MoreHorizontalIcon } from '@/components/common/icons';
import { erpEventTitle } from '@/lib/erp/erpReminder';
import { eventColor, fmtRange, fmtTime, startOfDay, weekdayLabels } from './calendarUtils';

interface Props {
  mode: 'month' | 'week';
  narrow?: boolean;
  days: number[];
  /** Month (0-11) of the main calendar, used to dim other-month days. */
  month: number;
  selectedDay: number;
  eventsOnDay: (dayTs: number) => ErpCalendarEvent[];
  onSelectDay: (dayTs: number) => void;
  onOpenEvent: (ev: ErpCalendarEvent) => void;
  onEdit: (ev: ErpCalendarEvent) => void;
  onDelete: (ev: ErpCalendarEvent) => void;
  onQuickCreate: (dayTs: number) => void;
}

export default function CalendarGrid({ mode, narrow, days, month, selectedDay, eventsOnDay, onSelectDay, onOpenEvent, onEdit, onDelete, onQuickCreate }: Props) {
  // Day whose full event list is open in the "+n" popover.
  const [moreDay, setMoreDay] = useState<number | null>(null);
  const moreAnchor = useRef<HTMLElement | null>(null);
  const today = startOfDay(Date.now());
  const labels = weekdayLabels();
  const maxVisible = mode === 'month' ? (narrow ? 1 : 3) : 8;
  return (
    <div className={'flex flex-col px-4 pb-4 ' + (narrow ? '' : 'min-h-0 flex-1 overflow-auto')}>
      <div className="grid grid-cols-7 gap-1 pb-2 pt-1">
        {labels.map((l, i) => (
          <div key={l + i} className={cn('text-center text-13 font-medium', i === 6 ? 'text-destructive' : 'text-muted-foreground')}>{l}</div>
        ))}
      </div>
      <div className={cn('grid flex-1 grid-cols-7 gap-1', mode === 'month' ? (narrow ? 'auto-rows-[6rem]' : 'auto-rows-[minmax(7.5rem,1fr)]') : 'auto-rows-[minmax(14rem,1fr)]')}>
        {days.map(dayTs => {
          const isToday = dayTs === today;
          const isSel = dayTs === selectedDay;
          const other = mode === 'month' && new Date(dayTs).getMonth() !== month;
          const evs = eventsOnDay(dayTs);
          const shown = evs.slice(0, maxVisible);
          const hidden = evs.length - shown.length;
          const isSunday = new Date(dayTs).getDay() === 0;
          return (
            <div
              key={dayTs}
              onClick={() => onSelectDay(dayTs)}
              onDoubleClick={() => onQuickCreate(dayTs)}
              className={cn(
                'flex min-w-0 cursor-pointer flex-col gap-1 overflow-hidden rounded-xl border bg-card p-2 transition-colors hover:border-border-strong',
                isToday ? 'border-primary' : isSel ? 'border-border-strong' : 'border-border/60',
                other && 'opacity-50',
              )}
            >
              <span className={cn('text-13 font-semibold', isToday ? 'text-primary' : isSunday ? 'text-destructive' : 'text-muted-foreground')}>
                {new Date(dayTs).getDate()}
              </span>
              {shown.map(ev => (
                <button
                  key={ev.id}
                  type="button"
                  title={erpEventTitle(ev.title)}
                  onClick={e => { e.stopPropagation(); onSelectDay(dayTs); onOpenEvent(ev); }}
                  className="flex min-w-0 items-center gap-1.5 rounded-md border-l-2 bg-muted px-1.5 py-1 text-left text-xs transition-colors hover:bg-accent"
                  style={{ borderLeftColor: eventColor(ev) }}
                >
                  <span className="truncate font-medium text-foreground">{erpEventTitle(ev.title)}</span>
                  {!ev.all_day && <span className="ml-auto flex-shrink-0 text-subtle-foreground">{fmtTime(ev.start_at)}</span>}
                </button>
              ))}
              {hidden > 0 && (
                <button
                  type="button"
                  onClick={e => { e.stopPropagation(); onSelectDay(dayTs); moreAnchor.current = e.currentTarget; setMoreDay(dayTs); }}
                  className="self-start rounded px-1 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                >{tr('+{{n}} sự kiện', { n: hidden })}</button>
              )}
            </div>
          );
        })}
      </div>
      <Popover
        open={moreDay !== null}
        onOpenChange={o => { if (!o) setMoreDay(null); }}
        anchorRef={moreAnchor as React.RefObject<HTMLElement>}
        placement="bottom-start"
        className="w-72 rounded-xl border border-border bg-popover p-3 shadow-lg"
      >
        {moreDay !== null && (
          <>
            <div className="mb-2 text-sm font-semibold capitalize text-foreground">
              {new Date(moreDay).toLocaleDateString(appLocale(), { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })}
            </div>
            <div className="flex max-h-72 flex-col gap-2 overflow-auto">
              {eventsOnDay(moreDay).map(ev => (
                <div key={ev.id} className="flex items-start gap-1 rounded-lg border border-border/60 border-l-[3px] bg-card py-2 pl-3 pr-1" style={{ borderLeftColor: eventColor(ev) }}>
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { setMoreDay(null); onEdit(ev); }}>
                    <div className="truncate text-sm font-medium text-foreground">{erpEventTitle(ev.title)}</div>
                    <div className="text-13 text-muted-foreground">{fmtRange(ev)}</div>
                  </button>
                  <DropdownMenu
                    align="end"
                    trigger={<Button size="icon-sm" variant="ghost" aria-label={tr('Thao tác')}><MoreHorizontalIcon className="size-4" /></Button>}
                  >
                    <DropdownMenuItem icon={<EditIcon className="size-4" />} onSelect={() => { setMoreDay(null); onEdit(ev); }}>{tr('Sửa')}</DropdownMenuItem>
                    <DropdownMenuItem destructive icon={<TrashIcon className="size-4" />} onSelect={() => { setMoreDay(null); onDelete(ev); }}>{tr('Xoá')}</DropdownMenuItem>
                  </DropdownMenu>
                </div>
              ))}
            </div>
          </>
        )}
      </Popover>
    </div>
  );
}
