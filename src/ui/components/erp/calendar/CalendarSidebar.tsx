import React, { useMemo, useState } from 'react';
import type { ErpCalendarEvent, ErpEventType } from '../../../../models/erp';
import { tr, appLocale } from '../../../../shared/i18n';
import { Button, Checkbox } from '@/components/ui';
import { PlusIcon, ChevronDownIcon } from '@/components/common/icons';
import { erpEventTitle } from '@/lib/erp/erpReminder';
import { cn } from '@/lib/cn';
import { buildDays, EVENT_TYPES, EVENT_TYPE_COLORS, eventColor, eventTypeLabel, fmtTime, startOfDay, startOfMonth, startOfWeek, weekdayLabels } from './calendarUtils';

interface Props {
  narrow?: boolean;
  /** Month shown in the mini calendar (follows the main calendar). */
  currentDate: number;
  selectedDay: number;
  /** Day timestamps (local midnight) that have at least one visible event. */
  daysWithEvents: Set<number>;
  hiddenTypes: Set<ErpEventType>;
  onToggleType: (t: ErpEventType) => void;
  onPickDay: (dayTs: number) => void;
  onMonthShift: (delta: number) => void;
  onCreate: () => void;
  upcoming: ErpCalendarEvent[];
  onOpenEvent: (ev: ErpCalendarEvent) => void;
  onViewAll: () => void;
}

const Chevron = ({ dir }: { dir: 'left' | 'right' }) => (
  <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d={dir === 'left' ? 'M15 18l-6-6 6-6' : 'M9 18l6-6-6-6'} />
  </svg>
);

export default function CalendarSidebar({
  narrow,  currentDate, selectedDay, daysWithEvents, hiddenTypes, onToggleType, onPickDay, onMonthShift, onCreate, upcoming, onOpenEvent, onViewAll,
}: Props) {
  const [typesOpen, setTypesOpen] = useState(true);
  const monthStart = startOfMonth(currentDate);
  const month = new Date(currentDate).getMonth();
  const days = useMemo(() => buildDays(startOfWeek(monthStart), 42), [monthStart]);
  const today = startOfDay(Date.now());
  const labels = useMemo(() => weekdayLabels(), []);

  return (
    <aside className={cn('flex-shrink-0 gap-6 p-4', !narrow && 'flex', narrow ? 'grid grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] items-start border-b border-border/60' : 'w-64 flex-col overflow-auto border-r border-border/60')}>
      <Button leftIcon={<PlusIcon className="size-4" />} onClick={onCreate} className={narrow ? 'w-full sm:col-span-full' : 'w-full'}>
        {tr('Tạo lịch nhanh')}
      </Button>

      <div className="min-w-0">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-sm font-semibold capitalize text-foreground">
            {new Date(currentDate).toLocaleDateString(appLocale(), { month: 'long', year: 'numeric' })}
          </span>
          <div className="flex items-center">
            <Button size="icon-sm" variant="ghost" aria-label={tr('Tháng trước')} onClick={() => onMonthShift(-1)}><Chevron dir="left" /></Button>
            <Button size="icon-sm" variant="ghost" aria-label={tr('Tháng sau')} onClick={() => onMonthShift(1)}><Chevron dir="right" /></Button>
          </div>
        </div>
        <div className="grid grid-cols-7 text-center">
          {labels.map((l, i) => (
            <span key={l + i} className={cn('py-1 text-xs', i === 6 ? 'text-destructive' : 'text-subtle-foreground')}>{l}</span>
          ))}
          {days.map(d => {
            const isToday = d === today;
            const isSel = d === selectedDay;
            const other = new Date(d).getMonth() !== month;
            return (
              <button
                key={d}
                type="button"
                onClick={() => onPickDay(d)}
                className={cn(
                  'relative mx-auto flex size-8 items-center justify-center rounded-full text-13 transition-colors hover:bg-muted',
                  other ? 'text-subtle-foreground/60' : 'text-foreground',
                  isToday && 'border border-primary font-semibold text-primary',
                  isSel && !isToday && 'bg-accent font-semibold',
                )}
              >
                {new Date(d).getDate()}
                {daysWithEvents.has(d) && <span className="absolute bottom-0.5 size-1 rounded-full bg-primary" />}
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-w-0">
        <button
          type="button"
          onClick={() => setTypesOpen(o => !o)}
          aria-expanded={typesOpen}
          className="mb-2 flex w-full items-center justify-between text-sm font-semibold text-foreground"
        >
          {tr('Lịch của tôi')}
          <ChevronDownIcon className={cn('size-4 text-muted-foreground transition-transform', !typesOpen && '-rotate-90')} />
        </button>
        {typesOpen && (
          <div className="flex flex-col gap-1">
            {EVENT_TYPES.map(t => (
              <Checkbox
                key={t}
                checked={!hiddenTypes.has(t)}
                onCheckedChange={() => onToggleType(t)}
                label={
                  <span className="inline-flex items-center gap-2">
                    <span className="size-2.5 rounded-full" style={{ background: EVENT_TYPE_COLORS[t] }} />
                    {eventTypeLabel(t)}
                  </span>
                }
                className="py-1"
              />
            ))}
          </div>
        )}
      </div>

      <div className="min-w-0">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-sm font-semibold text-foreground">{tr('Sắp tới')}</span>
          <Button size="sm" variant="link" onClick={onViewAll}>{tr('Xem tất cả')}</Button>
        </div>
        {upcoming.length === 0 ? (
          <p className="text-13 text-muted-foreground">{tr('Chưa có sự kiện sắp tới')}</p>
        ) : (
          <div className="flex flex-col">
            {upcoming.map(ev => {
              const d = new Date(ev.start_at);
              const when = ev.all_day
                ? d.toLocaleDateString(appLocale(), { day: '2-digit', month: '2-digit' })
                : `${d.toLocaleDateString(appLocale(), { day: '2-digit', month: '2-digit' })} ${fmtTime(ev.start_at)}`;
              return (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => onOpenEvent(ev)}
                  className="flex items-center gap-2 rounded-lg px-1 py-1.5 text-left transition-colors hover:bg-muted"
                >
                  <span className="size-2 flex-shrink-0 rounded-full" style={{ background: eventColor(ev) }} />
                  <span className="min-w-0 flex-1 truncate text-13 text-foreground">{erpEventTitle(ev.title)}</span>
                  <span className="flex-shrink-0 text-xs text-muted-foreground">{when}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
