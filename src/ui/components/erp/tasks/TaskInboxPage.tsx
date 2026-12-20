import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFrameRem } from '@/hooks/layout/useFrameRem';
import DataAccessor from '@/lib/data/DataAccessor';
import { useAppStore } from '@/store/app/appStore';
import { withErpDeniedNotice } from '@/store/erp/erpStoreHelpers';
import { useErpEmployeeStore } from '@/store/erp/erpEmployeeStore';
import { useErpTaskStore } from '@/store/erp/erpTaskStore';
import { useCurrentEmployeeId, useErpPermissions } from '@/hooks/erp/useErpContext';
import TaskEditorDrawer from './TaskEditorDrawer';
import { EmployeeAvatar, PriorityBadge, StatusBadge } from '../shared/ErpBadges';
import { ConfirmDialog } from '../shared/ErpDialogs';
import { ERP_DATE_FILTER_OPTIONS, getDefaultCustomRange, resolveErpDateRange, type ErpDateFilterPreset } from '../shared/erpDateFilters';
import type { CreateCalendarEventInput, ErpCalendarEvent, ErpTask } from '../../../../models/erp';
import { CalendarIcon, CheckIcon, MapPinIcon, TargetIcon } from '@/components/common/icons';
import { erpEventTitle } from '@/lib/erp/erpReminder';
import { tr, trc, appLocale } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import {
  Button, Checkbox, DateInput, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, EmptyState, FormField, Input, SegmentedControl, Select, Textarea,
} from '@/components/ui';


type InboxScope = 'open' | 'done' | 'all';

function startOfDay(ts: number) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function endOfDay(ts: number) {
  const d = new Date(ts);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

function taskFallsWithinWindow(task: ErpTask, windowStart: number, futureEnd: number) {
  if (task.status === 'cancelled') return false;
  if (task.due_date && task.due_date < Date.now() && task.status !== 'done') return true;
  const markers = [task.created_at, task.updated_at, task.start_date, task.due_date, task.completed_at].filter((value): value is number => typeof value === 'number');
  return markers.some(value => value >= windowStart && value <= futureEnd);
}

function roleLabel(role: string) {
  return role === 'owner' ? tr('Chủ hệ thống (Boss)') : role === 'admin' ? tr('Quản trị ERP') : role === 'manager' ? trc('vai trò ERP', 'Quản lý') : tr('Nhân viên');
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
  };
}

export default function TaskInboxPage() {
  const { showNotification } = useAppStore();
  const currentEmployeeId = useCurrentEmployeeId();
  const perms = useErpPermissions();
  const { inboxTasks, loadInbox, updateTaskStatus } = useErpTaskStore();
  const [frameRef, frameRem] = useFrameRem<HTMLDivElement>();
  const kpiCols = frameRem >= 58 ? 5 : frameRem >= 33 ? 3 : 2;
  const twoColumns = frameRem >= 62;
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState<InboxScope>('open');
  const loadProfiles = useErpEmployeeStore(s => s.loadProfiles);
  const [dateFilter, setDateFilter] = useState<ErpDateFilterPreset>('last30');
  const [customDateRange, setCustomDateRange] = useState(() => getDefaultCustomRange());
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [events, setEvents] = useState<ErpCalendarEvent[]>([]);
  const [showEventModal, setShowEventModal] = useState(false);
  const [eventDraft, setEventDraft] = useState<Partial<CreateCalendarEventInput>>({});
  const [selectedEvent, setSelectedEvent] = useState<ErpCalendarEvent | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ErpCalendarEvent | null>(null);
  const [hasEndTime, setHasEndTime] = useState(false);
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [savingEvent, setSavingEvent] = useState(false);
  const [eventErrors, setEventErrors] = useState<{ title?: string; start?: string }>({});

  const activeRange = useMemo(() => resolveErpDateRange(dateFilter, customDateRange), [customDateRange, dateFilter]);
  const windowStart = activeRange?.from ?? startOfDay(Date.now() - 29 * 86400_000);
  const windowEnd = activeRange?.to ?? endOfDay(Date.now());

  useEffect(() => {
    loadInbox('all');
    loadProfiles();
  }, []);

  const loadOwnEvents = useCallback(async () => {
    // Employee: events come from the owner (REST; the owner takes the viewer from the token). On read error → keep the events currently shown
    const res: any = await DataAccessor.erpCalendarEvents({ from: windowStart, to: windowEnd, organizerId: currentEmployeeId });
    if (res?.success) {
      const next = (res.events || [])
        .filter((event: ErpCalendarEvent) => (event.end_at ?? event.start_at) >= windowStart && event.start_at <= windowEnd)
        .sort((a: ErpCalendarEvent, b: ErpCalendarEvent) => a.start_at - b.start_at);
      setEvents(next);
      return;
    }
    if (res?.error) showNotification(res.error, 'error');
  }, [currentEmployeeId, showNotification, windowEnd, windowStart]);

  useEffect(() => {
    if (!activeRange) return;
    loadOwnEvents();
  }, [activeRange, loadOwnEvents]);

  const resetEventForm = useCallback((seed: Partial<CreateCalendarEventInput> = {}) => {
    setEventDraft({ ...seed, description: seed.description ?? '' });
    setHasEndTime(!!seed.end_at && seed.end_at > (seed.start_at ?? 0));
  }, []);

  const closeEventModal = useCallback(() => {
    setShowEventModal(false);
    setEditingEventId(null);
    setSavingEvent(false);
    setEventErrors({});
  }, []);

  const openCreateEventModal = useCallback(() => {
    const baseStart = new Date();
    baseStart.setMinutes(0, 0, 0);
    const startAt = Math.max(windowStart, baseStart.getTime());
    const endAt = startAt + 60 * 60 * 1000;
    setEditingEventId(null);
    resetEventForm({ start_at: startAt, end_at: endAt });
    setShowEventModal(true);
  }, [resetEventForm, windowStart]);

  const openEditEventModal = useCallback((event: ErpCalendarEvent) => {
    setEditingEventId(event.id);
    resetEventForm(eventToFormSeed(event));
    setSelectedEvent(null);
    setShowEventModal(true);
  }, [resetEventForm]);

  const handleSaveEvent = useCallback(async () => {
    const errors = {
      title: eventDraft.title?.trim() ? undefined : tr('Nhập tiêu đề sự kiện'),
      start: eventDraft.start_at ? undefined : tr('Chọn thời gian bắt đầu'),
    };
    setEventErrors(errors);
    if (errors.title || errors.start) {
      document.getElementById(errors.title ? 'erp-inbox-event-title' : 'erp-inbox-event-start')?.focus();
      return;
    }
    if (!eventDraft.start_at) return;
    const payload: CreateCalendarEventInput = {
      ...(eventDraft as CreateCalendarEventInput),
      description: eventDraft.description?.trim() || undefined,
      end_at: hasEndTime ? eventDraft.end_at : undefined,
    };
    if (payload.end_at !== undefined && payload.end_at < payload.start_at) {
      showNotification(tr('Thời gian kết thúc phải lớn hơn hoặc bằng thời gian bắt đầu'), 'warning');
      return;
    }

    setSavingEvent(true);
    try {
      const res: any = withErpDeniedNotice(editingEventId
        ? await DataAccessor.erpCalendarUpdate(editingEventId, payload)
        : await DataAccessor.erpCalendarCreate(payload));

      if (!res?.success) {
        showNotification(res?.error || tr('Không thể lưu sự kiện'), 'error');
        return;
      }

      closeEventModal();
      resetEventForm({});
      await loadOwnEvents();
      showNotification(editingEventId ? tr('Đã cập nhật sự kiện') : tr('Đã tạo sự kiện mới'), 'success');
    } finally {
      setSavingEvent(false);
    }
  }, [closeEventModal, editingEventId, eventDraft, hasEndTime, loadOwnEvents, resetEventForm, showNotification]);

  const handleDeleteEvent = useCallback(async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const res: any = withErpDeniedNotice(await DataAccessor.erpCalendarDelete(target.id));
    if (!res?.success) {
      showNotification(res?.error || tr('Không thể xóa sự kiện'), 'error');
      return;
    }
    setDeleteTarget(null);
    setSelectedEvent(current => current?.id === target.id ? null : current);
    await loadOwnEvents();
    showNotification(tr('Đã xóa sự kiện'), 'success');
  }, [deleteTarget, loadOwnEvents, showNotification]);

  const relevantTasks = useMemo(() => {
    if (!activeRange) return [];
    return inboxTasks.filter(task => taskFallsWithinWindow(task, windowStart, windowEnd));
  }, [activeRange, inboxTasks, windowEnd, windowStart]);

  const summaryCards = useMemo(() => {
    const overdue = relevantTasks.filter(task => !!task.due_date && task.due_date < Date.now() && !['done', 'cancelled'].includes(task.status));
    const todo = relevantTasks.filter(task => task.status === 'todo');
    const doing = relevantTasks.filter(task => task.status === 'doing');
    const done = relevantTasks.filter(task => task.status === 'done' && (task.completed_at ?? task.updated_at) >= windowStart && (task.completed_at ?? task.updated_at) <= windowEnd);
    const review = relevantTasks.filter(task => task.status === 'review');

    const cards = [
      { label: tr('Cần làm'), value: todo.length, dot: 'bg-blue-500' },
      { label: tr('Đang làm'), value: doing.length, dot: 'bg-sky-500' },
      { label: tr('Đã hoàn thành'), value: done.length, dot: 'bg-green-500' },
      { label: tr('Quá hạn'), value: overdue.length, dot: 'bg-red-500' },
    ];

    if (perms.role === 'owner' || perms.role === 'admin' || perms.role === 'manager') {
      cards.push({ label: tr('Chờ xem xét'), value: review.length, dot: 'bg-yellow-500' });
    } else {
      cards.push({ label: tr('Sự kiện trong kỳ'), value: events.length, dot: 'bg-violet-500' });
    }

    return { cards, overdue };
  }, [events.length, perms.role, relevantTasks, windowEnd, windowStart]);

  const taskList = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...relevantTasks]
      .filter(task => task.status !== 'done' || (task.completed_at ?? task.updated_at) >= windowStart)
      .filter(task => scope === 'all' || (scope === 'done' ? task.status === 'done' : task.status !== 'done'))
      .filter(task => !q || task.title.toLowerCase().includes(q))
      .sort((a, b) => (a.due_date ?? a.updated_at) - (b.due_date ?? b.updated_at))
      .slice(0, 60);
  }, [relevantTasks, scope, search, windowStart]);

  // Flat groups with counts: overdue, today, upcoming, no due date, done
  const taskGroups = useMemo(() => {
    const now = Date.now();
    const todayEnd = endOfDay(now);
    const defs = [
      { key: 'overdue', label: tr('Quá hạn'), dot: 'bg-red-500', match: (t: ErpTask) => t.status !== 'done' && !!t.due_date && t.due_date < now },
      { key: 'today', label: tr('Hôm nay'), dot: 'bg-amber-500', match: (t: ErpTask) => t.status !== 'done' && !!t.due_date && t.due_date >= now && t.due_date <= todayEnd },
      { key: 'upcoming', label: tr('Sắp tới'), dot: 'bg-blue-500', match: (t: ErpTask) => t.status !== 'done' && !!t.due_date && t.due_date > todayEnd },
      { key: 'nodue', label: tr('Không có hạn'), dot: 'bg-muted-foreground', match: (t: ErpTask) => t.status !== 'done' && !t.due_date },
      { key: 'done', label: tr('Hoàn thành'), dot: 'bg-green-500', match: (t: ErpTask) => t.status === 'done' },
    ];
    return defs
      .map(def => ({ key: def.key, label: def.label, dot: def.dot, items: taskList.filter(def.match) }))
      .filter(group => group.items.length > 0);
  }, [taskList]);

  const toggleDone = useCallback(async (task: ErpTask, checked: boolean) => {
    await updateTaskStatus(task.id, checked ? 'done' : 'todo');
    await loadInbox('all');
  }, [loadInbox, updateTaskStatus]);

  return (
    <div ref={frameRef} className="flex flex-col h-full overflow-hidden">
      <div className="px-6 py-4 border-b border-border/60 flex-shrink-0 space-y-4 min-w-0">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3 min-w-0">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-blue-500"><TargetIcon className="size-4" /></span>
            <div className="min-w-0">
              <h3 className="text-15 font-semibold text-foreground">{tr('Tổng quan công việc của tôi')}</h3>
              <p className="text-13 text-muted-foreground">{trx('Vai trò hiện tại: <0>{{v1}}</0>', { 0: <span className="text-foreground/80" />, v1: roleLabel(perms.role) })}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select controlSize="sm"
              aria-label={tr('Thời gian')}
              value={dateFilter}
              onChange={e => setDateFilter(e.target.value as ErpDateFilterPreset)}
            >
              {ERP_DATE_FILTER_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
            </Select>
            {dateFilter === 'custom' && (
              <>
                <DateInput
                  type="date"
                  controlSize="sm"
                  wrapperClassName="w-auto"
                  className="w-auto"
                  value={customDateRange.from}
                  onChange={e => setCustomDateRange(current => ({ ...current, from: e.target.value }))}
                />
                <DateInput
                  type="date"
                  controlSize="sm"
                  wrapperClassName="w-auto"
                  className="w-auto"
                  value={customDateRange.to}
                  onChange={e => setCustomDateRange(current => ({ ...current, to: e.target.value }))}
                />
              </>
            )}
          </div>
        </div>

        <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${kpiCols}, minmax(0, 1fr))` }}>
          {summaryCards.cards.map((card, index) => (
            <div
              key={card.label}
              className={`rounded-xl border border-border bg-card px-5 py-4 ${kpiCols === 2 && index === summaryCards.cards.length - 1 && summaryCards.cards.length % 2 === 1 ? 'col-span-2' : ''}`}
            >
              <div className="flex items-center gap-2 text-13 text-muted-foreground">
                <span className={`size-2 rounded-full ${card.dot}`} />
                {card.label}
              </div>
              <div className="mt-2 text-2xl leading-none font-semibold tracking-tight text-foreground">{card.value}</div>
            </div>
          ))}
        </div>
      </div>

      <div
        className="flex-1 overflow-y-auto p-6 grid gap-6 content-start"
        style={{ gridTemplateColumns: twoColumns ? 'minmax(0, 1.2fr) minmax(20rem, 0.8fr)' : 'minmax(0, 1fr)' }}
      >
        <div className="space-y-4 min-w-0">
          <div className="flex items-center gap-3 flex-wrap">
            <div className="min-w-0 flex-1 basis-48">
              <Input
                controlSize="sm"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder={tr('Tìm task…')}
                aria-label={tr('Tìm task')}
              />
            </div>
            <SegmentedControl<InboxScope>
              size="sm"
              aria-label={tr('Lọc task')}
              value={scope}
              onValueChange={setScope}
              items={[
                { value: 'open', label: tr('Đang mở') },
                { value: 'done', label: tr('Hoàn thành') },
                { value: 'all', label: tr('Tất cả') },
              ]}
            />
          </div>

          {taskGroups.length === 0 ? (
            <div className="rounded-xl border border-border bg-card">
              <EmptyState
                icon={<CheckIcon className="size-6" />}
                title={tr('Không có task nào trong giai đoạn này')}
                description={search.trim() || scope !== 'open' ? tr('Thử đổi từ khoá hoặc bộ lọc.') : undefined}
              />
            </div>
          ) : (
            taskGroups.map(group => (
              <section key={group.key} className="rounded-xl border border-border bg-card overflow-hidden">
                <div className="flex items-center gap-2 px-5 py-3 border-b border-border/60">
                  <span className={`size-2 rounded-full ${group.dot}`} />
                  <h4 className="text-13 font-semibold text-foreground">{group.label}</h4>
                  <span className="text-13 text-muted-foreground">{group.items.length}</span>
                </div>
                <ul>
                  {group.items.map(task => {
                    const done = task.status === 'done';
                    return (
                      <li
                        key={task.id}
                        onClick={() => setSelectedTaskId(task.id)}
                        className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3 border-b border-border/40 last:border-b-0 cursor-pointer hover:bg-muted/50"
                      >
                        <span onClick={e => e.stopPropagation()} className="flex shrink-0">
                          <Checkbox
                            checked={done}
                            onCheckedChange={checked => void toggleDone(task, checked)}
                            aria-label={tr('Đánh dấu hoàn thành')}
                          />
                        </span>
                        <div className="min-w-0 flex-1 basis-40">
                          <p className={`text-sm font-medium truncate ${done ? 'text-muted-foreground line-through' : 'text-foreground'}`}>{task.title}</p>
                          {!!task.assignees?.length && (
                            <div className="mt-1 flex items-center gap-1.5 text-13 text-muted-foreground">
                              {task.assignees.slice(0, 2).map(employeeId => (
                                <EmployeeAvatar key={`${task.id}-${employeeId}`} employeeId={employeeId} size={18} showName />
                              ))}
                              {task.assignees.length > 2 && <span>+{task.assignees.length - 2}</span>}
                            </div>
                          )}
                        </div>
                        {task.due_date && (
                          <span className={`inline-flex items-center gap-1 text-13 shrink-0 whitespace-nowrap ${group.key === 'overdue' ? 'text-red-500' : 'text-muted-foreground'}`}>
                            <CalendarIcon className="size-3.5" />{new Date(task.due_date).toLocaleDateString(appLocale())}
                          </span>
                        )}
                        <span className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap">
                          <PriorityBadge value={task.priority} compact />
                          <StatusBadge value={task.status} compact />
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}
          {relevantTasks.length > taskList.length && (
            <p className="text-13 text-muted-foreground">{trx('{{count}} / {{count1}} task hiển thị', { count: taskList.length, count1: relevantTasks.length })}</p>
          )}
        </div>

        <section className="min-w-0 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-13 font-semibold text-foreground">{tr('Lịch của tôi')}</h4>
            <Button variant="outline" size="sm" onClick={openCreateEventModal}>{tr('Thêm sự kiện…')}</Button>
          </div>
          <div className="rounded-xl border border-border bg-card overflow-hidden">
            {events.length === 0 ? (
              <EmptyState compact icon={<CalendarIcon className="size-6" />} title={tr('Không có sự kiện trong khoảng thời gian hiện tại')} />
            ) : (
              events.slice(0, 12).map(event => (
                <button
                  key={event.id}
                  type="button"
                  onClick={() => setSelectedEvent(event)}
                  className="w-full flex items-start gap-3 px-5 py-3 border-b border-border/40 last:border-b-0 text-left hover:bg-muted/50"
                >
                  <span className="mt-1.5 size-2 rounded-full shrink-0" style={{ background: event.color || '#3b82f6' }} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground truncate">{erpEventTitle(event.title)}</span>
                    <span className="block text-13 text-muted-foreground mt-0.5">{new Date(event.start_at).toLocaleString(appLocale())}</span>
                    {event.location && <span className="block text-13 text-muted-foreground truncate">{event.location}</span>}
                  </span>
                </button>
              ))
            )}
          </div>
        </section>
      </div>

      {selectedTaskId && (
        <TaskEditorDrawer taskId={selectedTaskId} onClose={() => setSelectedTaskId(null)} />
      )}

      <Dialog
        open={showEventModal}
        onOpenChange={open => { if (!open) closeEventModal(); }}
        size="md"
        dirty={!!(eventDraft.title?.trim() || eventDraft.location?.trim() || eventDraft.description?.trim())}
      >
        <DialogHeader>
          <DialogTitle>{editingEventId ? tr('Chỉnh sửa sự kiện') : tr('Tạo sự kiện mới')}</DialogTitle>
          <DialogClose />
        </DialogHeader>
        <DialogBody className="space-y-[1.375rem]">
          <FormField label={tr('Tiêu đề')} required error={eventErrors.title} htmlFor="erp-inbox-event-title">
            <Input
              id="erp-inbox-event-title"
              placeholder={tr('Tiêu đề sự kiện')}
              value={eventDraft.title ?? ''}
              onChange={e => setEventDraft(v => ({ ...v, title: e.target.value }))}
              onBlur={() => setEventErrors(v => ({ ...v, title: eventDraft.title?.trim() ? undefined : tr('Nhập tiêu đề sự kiện') }))}
            />
          </FormField>
          <FormField label={tr('Bắt đầu')} required error={eventErrors.start} htmlFor="erp-inbox-event-start">
            <DateInput
              id="erp-inbox-event-start"
              type="datetime-local"
              value={eventDraft.start_at ? new Date(eventDraft.start_at - new Date(eventDraft.start_at).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''}
              onChange={e => setEventDraft(v => ({ ...v, start_at: e.target.value ? new Date(e.target.value).getTime() : undefined }))}
            />
          </FormField>
          <Checkbox
            checked={hasEndTime}
            onCheckedChange={checked => {
              setHasEndTime(checked);
              if (!checked) setEventDraft(v => ({ ...v, end_at: undefined }));
            }}
            label={tr('Có thời gian / ngày kết thúc')}
          />
          {hasEndTime && (
            <FormField label={tr('Kết thúc')} htmlFor="erp-inbox-event-end">
              <DateInput
                id="erp-inbox-event-end"
                type="datetime-local"
                value={eventDraft.end_at ? new Date(eventDraft.end_at - new Date(eventDraft.end_at).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''}
                onChange={e => setEventDraft(v => ({ ...v, end_at: e.target.value ? new Date(e.target.value).getTime() : undefined }))}
              />
            </FormField>
          )}
          <Input
            placeholder={tr('Địa điểm (tùy chọn)')}
            value={eventDraft.location ?? ''}
            onChange={e => setEventDraft(v => ({ ...v, location: e.target.value }))}
          />
          <Textarea
            placeholder={tr('Ghi chú / note thông tin thêm (tùy chọn)')}
            value={eventDraft.description ?? ''}
            onChange={e => setEventDraft(v => ({ ...v, description: e.target.value }))}
            rows={3}
          />
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={closeEventModal}>{tr('Huỷ')}</Button>
          <Button
            onClick={handleSaveEvent}
            loading={savingEvent}
          >{editingEventId ? tr('Lưu') : tr('Tạo')}</Button>
        </DialogFooter>
      </Dialog>

      <Dialog open={selectedEvent !== null} onOpenChange={open => { if (!open) setSelectedEvent(null); }} size="sm">
        {selectedEvent && (
          <>
            <DialogHeader>
              <DialogTitle>{erpEventTitle(selectedEvent.title)}</DialogTitle>
              <DialogClose />
            </DialogHeader>
            <DialogBody className="space-y-1">
              <p className="text-xs text-muted-foreground">
                {new Date(selectedEvent.start_at).toLocaleString(appLocale())}
                {selectedEvent.end_at && selectedEvent.end_at > selectedEvent.start_at
                  ? ` → ${new Date(selectedEvent.end_at).toLocaleString(appLocale())}`
                  : ''}
              </p>
              {selectedEvent.location && <p className="flex items-center gap-1 text-xs text-muted-foreground"><MapPinIcon className="size-3.5 shrink-0" />{selectedEvent.location}</p>}
              {selectedEvent.description && <p className="pt-2 text-xs text-foreground/80 whitespace-pre-wrap">{selectedEvent.description}</p>}
            </DialogBody>
            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => openEditEventModal(selectedEvent)}>{tr('Sửa')}</Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={() => {
                  setDeleteTarget(selectedEvent);
                  setSelectedEvent(null);
                }}
              >{tr('Xoá')}</Button>
              <Button variant="secondary" size="sm" onClick={() => setSelectedEvent(null)}>{tr('Đóng')}</Button>
            </DialogFooter>
          </>
        )}
      </Dialog>

      {deleteTarget && (
        <ConfirmDialog
          message={tr('Xoá sự kiện "{{title}}"?', { title: erpEventTitle(deleteTarget.title) })}
          onConfirm={handleDeleteEvent}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}

