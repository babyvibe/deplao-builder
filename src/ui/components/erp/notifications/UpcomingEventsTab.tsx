/**
 * The "Lịch sắp tới" (Upcoming) tab of the bell: the user's own task-management events from now until the end of the next 7 days (ongoing ones at the
 * top), grouped by day. Each row shows that event's "Nhắc trước" (Remind before) times (early and on-time alerts follow these times; edit them on the Calendar page).
 * Click an event: opens the conversation linked to it (jumps to the message); if there is none, opens the Calendar page.
 */
import React, { useEffect, useState } from 'react';
import { useChatStore } from '@/store/chat/chatStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useErpUpcomingStore } from '@/store/erp/erpUpcomingStore';
import { hasLinkedConversation, openLinkedConversation } from '@/lib/erp/erpLinkedConversation';
import { erpEventTitle } from '@/lib/erp/erpReminder';
import {
  groupUpcomingByDay, myUpcomingEvents, upcomingReminderText, upcomingStatus, upcomingTimeText, type UpcomingTone,
} from '@/lib/erp/upcomingEvents';
import { BellIcon, CalendarIcon, ChatIcon, CheckSquareIcon, SunIcon, UsersIcon } from '@/components/common/icons';
import type { ErpCalendarEvent, ErpEventType } from '../../../../models/erp';
import { tr } from '../../../../shared/i18n';
import { Button, EmptyState } from '@/components/ui';

const TONE_CLASS: Record<UpcomingTone, string> = {
  live: 'text-green-500',
  soon: 'text-amber-500',
  later: 'text-muted-foreground',
};

/** Line icon per event type, in the slot in front of each row. */
const EVENT_TYPE_ICON: Record<ErpEventType, (props: { className?: string }) => React.ReactElement> = {
  appointment: CalendarIcon,
  meeting: UsersIcon,
  reminder: BellIcon,
  task: CheckSquareIcon,
  leave: SunIcon,
};

export function openErpCalendarPage(): void {
  window.dispatchEvent(new CustomEvent('nav:view', { detail: { view: 'erp' } }));
  window.setTimeout(() => window.dispatchEvent(new CustomEvent('nav:erp', { detail: { subView: 'calendar' } })), 80);
}

/** Name of the conversation linked to the event (from the loaded contacts). */
function linkedConversationName(event: ErpCalendarEvent): string {
  if (!hasLinkedConversation(event)) return '';
  const contacts = useChatStore.getState().contacts[String(event.linked_account_id)] || [];
  const contact = contacts.find(c => c.contact_id === String(event.linked_contact_id));
  return String(contact?.alias || contact?.display_name || '');
}

/** Number of events left today (shown on the tab). */
export function useUpcomingTodayCount(): number {
  const events = useErpUpcomingStore(s => s.events);
  const myId = useEmployeeStore(s => (s.mode === 'employee' ? String(s.currentEmployee?.employee_id || '') : 'boss'));
  const now = Date.now();
  const endToday = new Date(now);
  endToday.setHours(23, 59, 59, 999);
  return myUpcomingEvents(events, myId, now).filter(event => Number(event.start_at) <= endToday.getTime()).length;
}

export default function UpcomingEventsTab({ onClose }: { onClose?: () => void }) {
  const events = useErpUpcomingStore(s => s.events);
  const loaded = useErpUpcomingStore(s => s.loaded);
  const loading = useErpUpcomingStore(s => s.loading);
  const error = useErpUpcomingStore(s => s.error);
  const myId = useEmployeeStore(s => (s.mode === 'employee' ? String(s.currentEmployee?.employee_id || '') : 'boss'));
  // Countdown "còn 25 phút" (25 minutes left) updates itself while the panel is open
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => { void useErpUpcomingStore.getState().load(); }, []);

  const mine = myUpcomingEvents(events, myId, now);
  const groups = groupUpcomingByDay(mine, now);

  const openEvent = (event: ErpCalendarEvent) => {
    if (hasLinkedConversation(event)) openLinkedConversation(event);
    else openErpCalendarPage();
    onClose?.();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!loaded && loading && <EmptyState compact title={tr('Đang tải lịch…')} />}
        {!loaded && !loading && error && (
          <EmptyState
            compact
            title={tr('Không tải được lịch. ')}
            action={<Button variant="outline" size="sm" onClick={() => void useErpUpcomingStore.getState().load()}>{tr('Thử lại')}</Button>}
          />
        )}
        {loaded && groups.length === 0 && (
          <EmptyState compact title={tr('Không có lịch trong 7 ngày tới')} />
        )}
        {groups.map(group => (
          <div key={group.label}>
            <div className="sticky top-0 bg-card/95 px-3 py-1 text-10 uppercase tracking-wide text-muted-foreground">{group.label}</div>
            {group.items.map(event => {
              const status = upcomingStatus(event, now);
              const conversation = linkedConversationName(event);
              const details = [upcomingTimeText(event), event.location].filter(Boolean).join(' · ');
              const TypeIcon = EVENT_TYPE_ICON[event.type] || CalendarIcon;
              return (
                <button
                  key={event.id}
                  type="button"
                  onClick={() => openEvent(event)}
                  title={hasLinkedConversation(event) ? tr('Mở hội thoại gắn với lịch') : tr('Mở trang Lịch')}
                  className="flex w-full items-start gap-2.5 border-b border-border/40 px-3 py-2 text-left hover:bg-muted/60"
                >
                  <span className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden><TypeIcon className="size-4" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{erpEventTitle(event.title)}</span>
                      {status.text && <span className={`shrink-0 text-10 font-semibold ${TONE_CLASS[status.tone]}`}>{status.text}</span>}
                    </div>
                    <div className="truncate text-11 text-muted-foreground">{details}</div>
                    {conversation && (
                      <div className="flex min-w-0 items-center gap-1 text-11 text-muted-foreground">
                        <ChatIcon className="size-3 shrink-0" />
                        <span className="truncate">{conversation}</span>
                      </div>
                    )}
                    <div className="truncate text-10 text-subtle-foreground">{upcomingReminderText(event)}</div>
                  </div>
                </button>
              );
            })}
          </div>
        ))}
      </div>

      <div className="border-t border-border px-3 py-1.5 text-right">
        <Button variant="ghost" size="sm" onClick={() => { openErpCalendarPage(); onClose?.(); }}>{tr('Mở Lịch')}</Button>
      </div>
    </div>
  );
}
