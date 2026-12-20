import React, { useEffect, useState } from 'react';
import { useErpNotificationStore } from '@/store/erp/erpNotificationStore';
import { useErpReminderAttention } from '@/store/erp/erpReminderAttentionStore';
import { hasLinkedConversation, openLinkedConversation } from '@/lib/erp/erpLinkedConversation';
import { erpEventTitle } from '@/lib/erp/erpReminder';
import type { ErpNotification } from '../../../../models/erp';
import { useCurrentEmployeeId, useErpPermissions } from '@/hooks/erp/useErpContext';
import { useUpdateStore } from '@/store/app/updateStore';
import { ArrowLeftIcon, DownloadIcon, MonitorIcon, RefreshIcon, SettingsIcon, SparklesIcon } from '@/components/common/icons';
import InAppNotifySettings from '@/components/settings/notifications/InAppNotifySettings';
import { SegmentedControl } from '@/components/settings/settingsUi';
import { useQuickErpAccess } from '@/hooks/erp/useQuickErpAccess';
import UpcomingEventsTab, { useUpcomingTodayCount } from './UpcomingEventsTab';
import { tr, appLocale } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Button, EmptyState, Tooltip } from '@/components/ui';

type NotificationTab = 'inbox' | 'upcoming';

interface Props {
  onClose?: () => void;
  /** Tab opened by default: when the bell is announcing an upcoming event → "Lịch sắp tới" (Upcoming). */
  initialTab?: NotificationTab;
}

/**
 * Title-bar bell: app updates, ERP notifications (if permitted), and ⚙ message notification settings in the
 * app (on / off per account or for all). Upcoming-event reminders, e.g. "15 phút nữa tới lịch hẹn" (15 minutes until the appointment): clicking = marks as read + opens the conversation
 * linked to the event (or the Calendar if none); the title-bar bell only stops ringing. If the user may view the calendar → an extra tab "Lịch sắp tới" (Upcoming) is added
 * (UpcomingEventsTab: events for the next 7 days + reminder times).
 */
export default function NotificationCenter({ onClose, initialTab = 'inbox' }: Props) {
  const [view, setView] = useState<'list' | 'settings'>('list');
  const { calendar: canSeeCalendar } = useQuickErpAccess();
  const [tab, setTab] = useState<NotificationTab>(initialTab);
  if (view === 'settings') {
    return (
      <div className="w-80 max-w-[calc(100vw-1rem)] max-h-[min(32.5rem,calc(100vh-4rem))] bg-card border border-input rounded-xl shadow-2xl overflow-hidden flex flex-col">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
          <Tooltip content={tr('Quay lại')}>
            <Button variant="ghost" size="icon-sm" onClick={() => setView('list')} aria-label={tr('Quay lại')}>
              <ArrowLeftIcon className="size-4" />
            </Button>
          </Tooltip>
          <span className="flex-1 text-sm font-semibold text-foreground">{tr('Thông báo tin nhắn trong app')}</span>
          {onClose && (
            <Tooltip content={tr('Đóng')}>
              <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={tr('Đóng')}>✕</Button>
            </Tooltip>
          )}
        </div>
        <div className="flex-1 overflow-y-auto p-1.5">
          <InAppNotifySettings />
        </div>
      </div>
    );
  }
  return (
    <NotificationList
      onClose={onClose}
      onOpenSettings={() => setView('settings')}
      tab={canSeeCalendar ? tab : 'inbox'}
      onTabChange={canSeeCalendar ? setTab : undefined}
    />
  );
}

/** payload stored as JSON (IPC / REST return a string or an object). */
function payloadOf(n: ErpNotification): Record<string, any> {
  if (n.payload && typeof n.payload === 'object') return n.payload;
  try { return JSON.parse(String(n.payload || '{}')) || {}; } catch { return {}; }
}

/** Event reminder: the event id, used to turn off the title-bar bell once it is read / deleted. */
function reminderEventIds(items: ErpNotification[]): string[] {
  return items.filter(n => n.type === 'event_reminder').map(n => String(payloadOf(n).eventId || '')).filter(Boolean);
}

function NotificationList({ onClose, onOpenSettings, tab, onTabChange }: Pick<Props, 'onClose'> & {
  onOpenSettings: () => void;
  tab: NotificationTab;
  /** Whether the "Lịch sắp tới" (Upcoming) tab is shown (user may view the calendar) */
  onTabChange?: (tab: NotificationTab) => void;
}) {
  const eid = useCurrentEmployeeId();
  const erpPerms = useErpPermissions();
  const inbox = useErpNotificationStore(s => s.inbox);
  const loadInbox = useErpNotificationStore(s => s.loadInbox);
  const markRead = useErpNotificationStore(s => s.markRead);
  const markAllRead = useErpNotificationStore(s => s.markAllRead);
  const deleteNotifications = useErpNotificationStore(s => s.deleteNotifications);
  const deleteAllNotifications = useErpNotificationStore(s => s.deleteAllNotifications);
  const dismissReminders = (items: ErpNotification[]) => {
    const ids = reminderEventIds(items);
    if (ids.length) useErpReminderAttention.getState().dismiss(ids);
  };
  const readOne = (n: ErpNotification) => {
    dismissReminders([n]);
    if (!n.read) void markRead([n.id]);
  };
  const openOne = (n: ErpNotification) => {
    readOne(n);
    if (n.type !== 'event_reminder') return;
    const payload = payloadOf(n);
    if (hasLinkedConversation(payload)) {
      openLinkedConversation(payload);
    } else {
      window.dispatchEvent(new CustomEvent('nav:view', { detail: { view: 'erp' } }));
      window.setTimeout(() => window.dispatchEvent(new CustomEvent('nav:erp', { detail: { subView: 'calendar' } })), 80);
    }
    onClose?.();
  };
  const { status, updateInfo, progress, platform, setShowPopup, openUpdatePopup } = useUpdateStore();
  const isMac = platform === 'darwin';
  const hasUpdate = !!updateInfo && status === 'available';

  useEffect(() => {
    if (erpPerms.can('erp.access')) loadInbox(eid);
  }, [eid]);

  const groups = groupByDay(inbox);
  const hasErpNotifs = erpPerms.can('erp.access') && inbox.length > 0;
  const isEmpty = !hasUpdate && !hasErpNotifs;
  const unreadCount = inbox.filter(n => !n.read).length;
  const upcomingToday = useUpcomingTodayCount();
  const inboxActions = hasErpNotifs && (
    <>
      <Tooltip content={tr('Đánh dấu tất cả đã đọc')}>
        <Button variant="ghost" size="sm" onClick={() => { useErpReminderAttention.getState().dismiss(); void markAllRead(eid); }}>{tr('Đọc hết')}</Button>
      </Tooltip>
      <Tooltip content={tr('Xoá tất cả thông báo')}>
        <Button variant="ghost" size="sm" className="hover:text-red-500" onClick={() => { useErpReminderAttention.getState().dismiss(); void deleteAllNotifications(eid); }}>{tr('Xoá hết')}</Button>
      </Tooltip>
    </>
  );

  const updateStatusLabel = () => {
    switch (status) {
      case 'downloaded': return { text: tr('Đã tải xong – sẵn sàng cài đặt'), color: 'text-green-400' };
      case 'downloading': return { text: progress ? tr('Đang tải… {{v1}}%', { v1: progress.percent.toFixed(0) }) : tr('Đang tải…'), color: 'text-blue-300' };
      case 'error':      return { text: tr('Tải thất bại – nhấn để thử lại'), color: 'text-red-400' };
      default:           return { text: tr('Bản cập nhật mới sẵn sàng'), color: 'text-yellow-300' };
    }
  };

  const handleUpdateAction = () => {
    openUpdatePopup();
  };

  return (
    <div className="w-80 max-w-[calc(100vw-1rem)] max-h-[min(32.5rem,calc(100vh-4rem))] bg-card border border-input rounded-xl shadow-2xl overflow-hidden flex flex-col">
      {/* Header: Notifications / Upcoming tabs (when allowed to view the calendar), ⚙, close */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border">
        {onTabChange ? (
          <SegmentedControl
            label={tr('Thông báo')}
            value={tab}
            onChange={onTabChange}
            options={[
              { value: 'inbox', label: tr('Thông báo'), count: unreadCount },
              { value: 'upcoming', label: tr('Lịch sắp tới'), count: upcomingToday },
            ]}
          />
        ) : (
          <span className="text-sm font-semibold text-foreground">{tr('Thông báo')}</span>
        )}
        <div className="flex items-center gap-2">
          {!onTabChange && inboxActions}
          <Tooltip content={tr('Cài đặt thông báo tin nhắn trong app')}>
            <Button variant="ghost" size="icon-sm" onClick={onOpenSettings} aria-label={tr('Cài đặt thông báo')}>
              <SettingsIcon className="size-4" />
            </Button>
          </Tooltip>
          {onClose && (
            <Tooltip content={tr('Đóng')}>
              <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={tr('Đóng')}>✕</Button>
            </Tooltip>
          )}
        </div>
      </div>

      {onTabChange && tab === 'inbox' && hasErpNotifs && (
        <div className="flex items-center justify-end gap-1 px-3 py-1 border-b border-border/60">{inboxActions}</div>
      )}

      {tab === 'upcoming' ? <UpcomingEventsTab onClose={onClose} /> : (
      <div className="flex-1 overflow-y-auto">
        {/* ── App update item ── */}
        {hasUpdate && updateInfo && (
          <div className="border-b border-border p-3">
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 w-8 h-8 flex-shrink-0 rounded-full bg-muted text-orange-500 flex items-center justify-center text-base"><SparklesIcon className="size-4" /></div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-foreground">{trx('Phiên bản {{version}}', { version: updateInfo.version })}</span>
                </div>
                <div className={`text-11 mt-0.5 ${updateStatusLabel().color}`}>
                  {updateStatusLabel().text}
                </div>
                <div className="mt-2">
                  <Button size="sm" className="w-full" onClick={handleUpdateAction} leftIcon={<DownloadIcon className="size-4" />}>
                    {tr('Xem cập nhật')}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── ERP notifications ── */}
        {erpPerms.can('erp.access') && (
          <>
            {groups.length === 0 && !hasUpdate && (
              <EmptyState compact title={tr('Chưa có thông báo')} />
            )}
            {groups.length === 0 && hasUpdate && (
              <div className="p-3 text-center text-muted-foreground text-11">{tr('Không có thông báo ERP')}</div>
            )}
            {groups.map(g => (
              <div key={g.label}>
                <div className="sticky top-0 px-3 py-1 text-10 uppercase tracking-wide text-muted-foreground bg-card/95">
                  {g.label}
                </div>
                {g.items.map(n => (
                  <button
                    key={n.id}
                    onClick={() => openOne(n)}
                    className={`w-full text-left px-3 py-2 border-b border-border/40 hover:bg-muted/60 flex items-start gap-2 group ${n.read ? 'opacity-60' : ''}`}
                  >
                    {!n.read && <span className={`mt-1 w-1.5 h-1.5 rounded-full flex-shrink-0 ${n.type === 'event_reminder' ? 'bg-amber-400' : 'bg-blue-400'}`} />}
                    {!!n.read && <span className="mt-1 w-1.5 h-1.5 flex-shrink-0" />}
                    <div className="flex-1 min-w-0">
                      <div className={`text-xs font-medium truncate ${n.type === 'event_reminder' && !n.read ? 'text-amber-500' : 'text-foreground'}`}>
                        {n.title}
                      </div>
                      {n.body && <div className="text-11 text-muted-foreground truncate">{n.type === 'event_reminder' ? erpEventTitle(n.body) : n.body}</div>}
                      <div className="text-10 text-muted-foreground mt-0.5">{formatTime(n.created_at)}</div>
                    </div>
                    <div className="flex items-center gap-0.5 flex-shrink-0">
                      {!n.read && (
                        <Tooltip content={tr('Đánh dấu đã đọc')}>
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => { e.stopPropagation(); readOne(n); }}
                          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); readOne(n); } }}
                          className="size-5 rounded flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-muted text-muted-foreground hover:text-foreground transition-[color,background-color,border-color,opacity] press-sm"
                          aria-label={tr('Đánh dấu đã đọc')}
                        >
                          <svg width="0.5rem" height="0.5rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="20 6 9 17 4 12"/>
                          </svg>
                        </span>
                        </Tooltip>
                      )}
                      <Tooltip content={tr('Xoá thông báo này')}>
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => { e.stopPropagation(); dismissReminders([n]); void deleteNotifications([n.id]); }}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); dismissReminders([n]); void deleteNotifications([n.id]); } }}
                        className="size-5 rounded flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-muted text-muted-foreground hover:text-red-500 transition-[color,background-color,border-color,opacity] press-sm"
                        aria-label={tr('Xoá thông báo này')}
                      >
                        <svg width="0.5rem" height="0.5rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                          <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                        </svg>
                      </span>
                      </Tooltip>
                    </div>
                  </button>
                ))}
              </div>
            ))}
          </>
        )}

        {!erpPerms.can('erp.access') && isEmpty && (
          <EmptyState compact title={tr('Chưa có thông báo')} />
        )}
      </div>
      )}
    </div>
  );
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const diffMs = now.getTime() - ts;
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return tr('Vừa xong');
  if (diffMin < 60) return tr('{{diffMin}} phút trước', { diffMin });
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return tr('{{diffH}} giờ trước', { diffH });
  const today = new Date(); today.setHours(0,0,0,0);
  const dDay = new Date(d); dDay.setHours(0,0,0,0);
  if (dDay.getTime() === today.getTime()) return tr('Hôm nay {{v1}}', { v1: d.toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit' }) });
  const yest = new Date(today); yest.setDate(yest.getDate() - 1);
  if (dDay.getTime() === yest.getTime()) return tr('Hôm qua {{v1}}', { v1: d.toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit' }) });
  return d.toLocaleDateString(appLocale(), { day: '2-digit', month: '2-digit' }) + ' ' + d.toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit' });
}

function groupByDay(items: any[]) {
  const out: { label: string; items: any[] }[] = [];
  const today = new Date(); today.setHours(0,0,0,0);
  const yest = new Date(today); yest.setDate(yest.getDate() - 1);
  for (const n of items) {
    const d = new Date(n.created_at); d.setHours(0,0,0,0);
    let label: string;
    if (d.getTime() === today.getTime()) label = tr('Hôm nay');
    else if (d.getTime() === yest.getTime()) label = tr('Hôm qua');
    else label = d.toLocaleDateString(appLocale());
    let grp = out.find(g => g.label === label);
    if (!grp) { grp = { label, items: [] }; out.push(grp); }
    grp.items.push(n);
  }
  return out;
}
