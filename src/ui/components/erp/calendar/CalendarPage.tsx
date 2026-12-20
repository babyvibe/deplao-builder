import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useErpCalendarStore } from '@/store/erp/erpCalendarStore';
import { useErpUpcomingStore } from '@/store/erp/erpUpcomingStore';
import { ConfirmDialog } from '../shared/ErpDialogs';
import type { ErpCalendarEvent, CreateCalendarEventInput, ErpEventType } from '../../../../models/erp';
import { hasLinkedConversation, openLinkedConversation } from '@/lib/erp/erpLinkedConversation';
import { erpEventTitle } from '@/lib/erp/erpReminder';
import { DEFAULT_ERP_REMINDERS, erpRemindersSummary } from '../../../../shared/erp/erpReminderText';
import { tr, appLocale } from '../../../../shared/i18n';
import {
  Badge, Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, EmptyState, SegmentedControl,
} from '@/components/ui';
import { CalendarIcon, MapPinIcon } from '@/components/common/icons';
import CalendarSidebar from './CalendarSidebar';
import CalendarGrid from './CalendarGrid';
import EventFormDialog from './EventFormDialog';
import {
  buildDays, DAY_MS, eventColor, eventOverlapsDay, eventTypeLabel, fmtRange, startOfDay, startOfMonth, startOfWeek, ViewMode,
} from './calendarUtils';

interface Props {
  initialAction?: 'create';
  onActionConsumed?: () => void;
}

function eventToFormSeed(event: ErpCalendarEvent): Partial<CreateCalendarEventInput> {
  return {
    title: erpEventTitle(event.title),
    description: event.description,
    type: event.type,
    start_at: event.start_at,
    end_at: event.end_at,
    all_day: event.all_day,
    location: event.location,
    color: event.color,
    linked_task_id: event.linked_task_id,
    linked_contact_id: event.linked_contact_id,
    // Editing an event resends the whole reminder list (ErpCalendarService replaces everything; reminders already sent keep "đã nhắc")
    reminders: (event.reminders ?? []).map(r => ({ minutes_before: r.minutes_before, channel: r.channel })),
  };
}

/** New event: remind 15 minutes before (bell) + on time (popup, like Zalo appointment reminders). */
const defaultReminders = (): CreateCalendarEventInput['reminders'] =>
  DEFAULT_ERP_REMINDERS.map(minutes => ({ minutes_before: minutes, channel: 'toast' as const }));

export default function CalendarPage({ initialAction, onActionConsumed }: Props = {}) {
  const { events, loadEvents, createEvent, updateEvent, deleteEvent } = useErpCalendarStore();
  const upcomingStore = useErpUpcomingStore();
  const [viewMode, setViewMode] = useState<ViewMode>('month');
  const [currentDate, setCurrentDate] = useState(Date.now());
  const [selectedDay, setSelectedDay] = useState(() => startOfDay(Date.now()));
  const [hiddenTypes, setHiddenTypes] = useState<Set<ErpEventType>>(new Set());
  const [formOpen, setFormOpen] = useState(false);
  const [formSeed, setFormSeed] = useState<Partial<CreateCalendarEventInput>>({});
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<ErpCalendarEvent | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ErpCalendarEvent | null>(null);

  // Narrow window (below 60rem): side panes stack under the grid instead of squeezing it.
  const rootRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = rootRef.current; if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setNarrow(entry.contentRect.width / rootPx < 60);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { gridStart, gridDays, rangeFrom, rangeTo } = useMemo(() => {
    if (viewMode === 'week' || viewMode === 'list') {
      const gs = startOfWeek(currentDate);
      const n = viewMode === 'week' ? 7 : 14;
      return { gridStart: gs, gridDays: n, rangeFrom: gs, rangeTo: gs + n * DAY_MS };
    }
    // Month view: always a 6-week grid beginning on the Monday on/before day 1.
    const gs = startOfWeek(startOfMonth(currentDate));
    return { gridStart: gs, gridDays: 42, rangeFrom: gs, rangeTo: gs + 42 * DAY_MS };
  }, [viewMode, currentDate]);

  const loadForCurrent = useCallback(() => { loadEvents(rangeFrom, rangeTo); }, [rangeFrom, rangeTo]);
  useEffect(() => { loadForCurrent(); }, [loadForCurrent]);
  useEffect(() => { upcomingStore.load(); }, []);

  const days = useMemo(() => buildDays(gridStart, gridDays), [gridStart, gridDays]);
  const visibleEvents = useMemo(() => events.filter(e => !hiddenTypes.has(e.type)), [events, hiddenTypes]);
  const eventsOnDay = useCallback(
    (dayTs: number) => visibleEvents.filter(e => eventOverlapsDay(e, dayTs)).sort((a, b) => a.start_at - b.start_at),
    [visibleEvents],
  );
  const daysWithEvents = useMemo(() => {
    const set = new Set<number>();
    for (const d of buildDays(startOfWeek(startOfMonth(currentDate)), 42)) {
      if (visibleEvents.some(e => eventOverlapsDay(e, d))) set.add(d);
    }
    return set;
  }, [visibleEvents, currentDate]);
  const listEvents = useMemo(() => [...visibleEvents].sort((a, b) => a.start_at - b.start_at), [visibleEvents]);
  const dayEvents = useMemo(() => eventsOnDay(selectedDay), [eventsOnDay, selectedDay]);
  const upcoming = useMemo(() => {
    const now = Date.now();
    return upcomingStore.events
      .filter(e => !hiddenTypes.has(e.type) && (e.end_at ?? e.start_at) >= now)
      .sort((a, b) => a.start_at - b.start_at)
      .slice(0, 6);
  }, [upcomingStore.events, hiddenTypes]);

  const openCreate = useCallback((seed: Partial<CreateCalendarEventInput> = {}) => {
    setEditingEventId(null);
    setFormSeed({ reminders: defaultReminders(), ...seed });
    setFormOpen(true);
  }, []);
  const openEdit = (event: ErpCalendarEvent) => {
    setEditingEventId(event.id);
    setFormSeed(eventToFormSeed(event));
    setFormOpen(true);
    setSelectedEvent(null);
  };
  const closeForm = () => { setFormOpen(false); setEditingEventId(null); };

  /** Create button: default to the selected day at the next full hour (09:00 if that day is not today). */
  const quickCreate = useCallback((dayTs: number) => {
    const start = new Date(dayTs);
    if (startOfDay(Date.now()) === dayTs) { start.setTime(Date.now()); start.setMinutes(0, 0, 0); start.setHours(start.getHours() + 1); }
    else start.setHours(9, 0, 0, 0);
    openCreate({ start_at: start.getTime(), end_at: start.getTime() + 3600_000 });
  }, [openCreate]);

  useEffect(() => {
    if (initialAction === 'create') {
      quickCreate(selectedDay);
      onActionConsumed?.();
    }
  }, [initialAction]);

  const shiftMonth = (delta: number) => {
    const d = new Date(currentDate); d.setDate(1); d.setMonth(d.getMonth() + delta); setCurrentDate(d.getTime());
  };
  const goPrev = () => { if (viewMode === 'month') shiftMonth(-1); else setCurrentDate(d => d - 7 * DAY_MS); };
  const goNext = () => { if (viewMode === 'month') shiftMonth(1); else setCurrentDate(d => d + 7 * DAY_MS); };
  const goToday = () => { setCurrentDate(Date.now()); setSelectedDay(startOfDay(Date.now())); };
  const pickDay = (dayTs: number) => {
    setSelectedDay(dayTs);
    // Jump the main calendar when the day belongs to another month / week.
    if (viewMode === 'month' && new Date(dayTs).getMonth() !== new Date(currentDate).getMonth()) setCurrentDate(dayTs);
    else if (viewMode !== 'month' && !days.includes(dayTs)) setCurrentDate(dayTs);
  };
  const toggleType = (t: ErpEventType) => setHiddenTypes(prev => {
    const next = new Set(prev); if (next.has(t)) next.delete(t); else next.add(t); return next;
  });

  const heading = new Date(currentDate).toLocaleDateString(appLocale(), { month: 'long', year: 'numeric' });

  const submit = async (payload: CreateCalendarEventInput) => {
    if (editingEventId) await updateEvent(editingEventId, payload);
    else await createEvent(payload);
    closeForm();
    upcomingStore.load();
  };

  return (
    <div ref={rootRef} className={narrow ? 'flex h-full flex-col overflow-auto' : 'flex h-full overflow-hidden'}>
      <CalendarSidebar
        narrow={narrow}
        currentDate={currentDate}
        selectedDay={selectedDay}
        daysWithEvents={daysWithEvents}
        hiddenTypes={hiddenTypes}
        onToggleType={toggleType}
        onPickDay={pickDay}
        onMonthShift={shiftMonth}
        onCreate={() => quickCreate(selectedDay)}
        upcoming={upcoming}
        onOpenEvent={openEdit}
        onViewAll={() => { setViewMode('list'); setCurrentDate(Date.now()); }}
      />

      <div className={narrow ? 'flex flex-shrink-0 flex-col' : 'flex min-w-0 flex-1 flex-col overflow-hidden'}>
        <div className="flex flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
          <div className="flex items-center gap-1">
            <Button size="icon-sm" variant="ghost" aria-label={tr('Trước')} onClick={goPrev}>
              <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6" /></svg>
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={tr('Sau')} onClick={goNext}>
              <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18l6-6-6-6" /></svg>
            </Button>
          </div>
          <h2 className="min-w-0 whitespace-nowrap text-15 font-semibold capitalize text-foreground">{heading}</h2>
          <div className="ml-auto flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={goToday}>{tr('Hôm nay')}</Button>
            <SegmentedControl
              size="sm"
              aria-label={tr('Chế độ xem')}
              value={viewMode}
              onValueChange={v => setViewMode(v as ViewMode)}
              items={[
                { value: 'month', label: tr('Tháng') },
                { value: 'week', label: tr('Tuần') },
                { value: 'list', label: tr('Danh sách') },
              ]}
            />
          </div>
        </div>

        {viewMode === 'list' ? (
          <div className={narrow ? 'px-4 pb-4' : 'min-h-0 flex-1 overflow-auto px-4 pb-4'}>
            {listEvents.length === 0 ? (
              <EmptyState
                icon={<CalendarIcon className="size-6" />}
                title={tr('Chưa có sự kiện trong phạm vi đang chọn')}
                action={<Button onClick={() => quickCreate(selectedDay)}>{tr('Tạo lịch nhanh')}</Button>}
              />
            ) : (
              <div className="flex flex-col gap-2">
                {listEvents.map(ev => (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => setSelectedEvent(ev)}
                    className="flex items-start justify-between gap-3 rounded-xl border border-border/60 border-l-[3px] bg-card px-4 py-3 text-left transition-colors hover:border-border-strong"
                    style={{ borderLeftColor: eventColor(ev) }}
                  >
                    <span className="min-w-0">
                      <span className="block text-13 capitalize text-muted-foreground">
                        {new Date(ev.start_at).toLocaleDateString(appLocale(), { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })}
                      </span>
                      <span className="mt-0.5 block truncate text-sm font-medium text-foreground">{erpEventTitle(ev.title)}</span>
                      <span className="mt-1 block text-13 text-muted-foreground">{fmtRange(ev)}</span>
                      {ev.location && (
                        <span className="mt-1 flex items-center gap-1 text-13 text-muted-foreground">
                          <MapPinIcon className="size-3.5" />{ev.location}
                        </span>
                      )}
                    </span>
                    <Badge size="sm">{eventTypeLabel(ev.type)}</Badge>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <CalendarGrid
            mode={viewMode}
            narrow={narrow}
            days={days}
            month={new Date(currentDate).getMonth()}
            selectedDay={selectedDay}
            eventsOnDay={eventsOnDay}
            onSelectDay={setSelectedDay}
            onOpenEvent={setSelectedEvent}
            onEdit={openEdit}
            onDelete={setDeleteTarget}
            onQuickCreate={quickCreate}
          />
        )}
      </div>

      <EventFormDialog open={formOpen} editing={!!editingEventId} seed={formSeed} onClose={closeForm} onSubmit={submit} />

      {/* Event details */}
      {selectedEvent && (
        <Dialog open onOpenChange={open => { if (!open) setSelectedEvent(null); }} size="sm">
          <DialogHeader>
            <DialogTitle>{erpEventTitle(selectedEvent.title)}</DialogTitle>
            <DialogClose />
          </DialogHeader>
          <DialogBody className="space-y-2">
            <div className="flex items-center gap-2 text-13 text-muted-foreground">
              <span className="size-2.5 rounded-full" style={{ background: eventColor(selectedEvent) }} />
              {eventTypeLabel(selectedEvent.type)}
            </div>
            <p className="text-13 text-muted-foreground">
              {new Date(selectedEvent.start_at).toLocaleString(appLocale())}
              {selectedEvent.end_at && selectedEvent.end_at > selectedEvent.start_at
                ? ` → ${new Date(selectedEvent.end_at).toLocaleString(appLocale())}`
                : ''}
            </p>
            {selectedEvent.location && (
              <p className="flex items-center gap-1 text-13 text-muted-foreground"><MapPinIcon className="size-3.5" />{selectedEvent.location}</p>
            )}
            {!!selectedEvent.reminders?.length && (
              <p className="text-13 text-muted-foreground">{tr('Nhắc trước')}: {erpRemindersSummary(selectedEvent.reminders.map(r => r.minutes_before))}</p>
            )}
            {selectedEvent.description && <p className="pt-2 text-13 text-foreground/80 whitespace-pre-wrap">{selectedEvent.description}</p>}
          </DialogBody>
          <DialogFooter>
            {/* Event added from a message: opens the right conversation and jumps to the message */}
            {hasLinkedConversation(selectedEvent) && (
              <Button
                variant="ghost"
                size="sm"
                className="mr-auto"
                onClick={() => { const event = selectedEvent; setSelectedEvent(null); openLinkedConversation(event); }}
              >{tr('Mở hội thoại')}</Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => setSelectedEvent(null)}>{tr('Đóng')}</Button>
            <Button variant="destructive" size="sm" onClick={() => { setDeleteTarget(selectedEvent); setSelectedEvent(null); }}>{tr('Xoá')}</Button>
            <Button size="sm" onClick={() => openEdit(selectedEvent)}>{tr('Sửa')}</Button>
          </DialogFooter>
        </Dialog>
      )}

      {deleteTarget && (
        <ConfirmDialog
          message={tr('Xoá sự kiện "{{title}}"?', { title: erpEventTitle(deleteTarget.title) })}
          onConfirm={() => { deleteEvent(deleteTarget.id); setDeleteTarget(null); upcomingStore.load(); }}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
