/**
 * Panel content of the ⋮ ("Bộ lọc khác") menu above the conversation list.
 * Keeps the menu compact: primary items at the top (Other, Starred), a "Lọc" group,
 * a single-row channel SegmentedControl (only when 2+ channels are present or a filter
 * is active), and a collapsed "Tự động" section for bulk actions.
 */
import React, { useMemo, useState } from 'react';
import { Button, DateInput, SegmentedControl, Tooltip } from '@/components/ui';
import {
  AdIcon, AtSignIcon, BoxIcon, CalendarIcon, ChatIcon, CheckCircleIcon, CheckIcon, ChevronDownIcon, CloseIcon, PostIcon, StarIcon,
} from '@/components/common/icons';
import ChannelBadge from '../../common/avatars/ChannelBadge';
import NotesFilterMenuItem from './NotesFilterMenuItem';
import AppointmentsFilterMenuItem from './AppointmentsFilterMenuItem';
import {
  FILTER_MENU_CAPTION, FILTER_MENU_CHECK, FILTER_MENU_COUNT, FILTER_MENU_GROUP, FILTER_MENU_ROW,
  FILTER_MENU_ROW_ON, FILTER_MENU_TITLE,
} from './filterMenuStyles';
import { cn } from '@/lib/cn';
import {
  customDateRange, toDateInputValue, type ConversationDateRange,
} from '@/lib/chat/conversations/conversationDateRange';
import type {
  ConversationAppointmentsFilter, ConversationContactTypeFilter, ConversationNotesFilter,
} from '@/lib/chat/conversations/conversationListFilters';
import { isFacebookPage } from '@/lib/channels/channelHelper';
import { getAvailableChannels, getChannelLabel, type Channel } from '@/../configs/channels/channelConfig';
import { tr, trc } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

export interface ConversationMoreMenuProps {
  filter: 'all' | 'unread' | 'unreplied' | 'others' | 'label';
  onToggleFilter: (kind: 'others' | 'unreplied') => void;
  othersCount: number;
  contactType: ConversationContactTypeFilter;
  onContactTypeChange: (next: ConversationContactTypeFilter) => void;
  mentionsOnly: boolean;
  onToggleMentionsOnly: () => void;
  adsOnly: boolean;
  onToggleAdsOnly: () => void;
  dateRange: ConversationDateRange | null;
  onDateRangeChange: (range: ConversationDateRange | null) => void;
  notesFilter: ConversationNotesFilter | null;
  onNotesFilterChange: (next: ConversationNotesFilter | null) => void;
  appointmentsFilter: ConversationAppointmentsFilter | null;
  onAppointmentsFilterChange: (next: ConversationAppointmentsFilter | null) => void;
  canViewCalendar: boolean;
  starredCount: number;
  onOpenStarred: () => void;
  autoReadProgress: string;
  onOpenAutoRead: () => void;
  onOpenBulkReplied: () => void;
  channelFilter: Channel | 'all';
  onChannelFilterChange: (next: Channel | 'all') => void;
  /** Channels of the accounts currently shown in the list (duplicates allowed). */
  accountChannels: Channel[];
  /** Posts of the Facebook Page in the list, with every comment under them. */
  onOpenPagePosts: () => void;
  onClose: () => void;
}

export default function ConversationMoreMenu({
  filter,
  onToggleFilter,
  othersCount,
  contactType,
  onContactTypeChange,
  mentionsOnly,
  onToggleMentionsOnly,
  adsOnly,
  onToggleAdsOnly,
  dateRange,
  onDateRangeChange,
  notesFilter,
  onNotesFilterChange,
  appointmentsFilter,
  onAppointmentsFilterChange,
  canViewCalendar,
  starredCount,
  onOpenStarred,
  autoReadProgress,
  onOpenAutoRead,
  onOpenBulkReplied,
  channelFilter,
  onChannelFilterChange,
  accountChannels,
  onOpenPagePosts,
  onClose,
}: ConversationMoreMenuProps) {
  const [customRangeOpen, setCustomRangeOpen] = useState(false);
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [autoOpen, setAutoOpen] = useState(false);
  const hasPage = accountChannels.some((channel) => isFacebookPage(channel));

  const channelOptions = useMemo(() => {
    const present = new Set<Channel>(accountChannels);
    const show = present.size >= 2 || channelFilter !== 'all';
    if (!show) return null;

    const visible = new Set<Channel>(present);
    if (channelFilter !== 'all') visible.add(channelFilter);
    const ordered = getAvailableChannels().filter((ch) => visible.has(ch));
    if (channelFilter !== 'all' && !ordered.includes(channelFilter)) {
      ordered.push(channelFilter);
    }
    return ordered;
  }, [accountChannels, channelFilter]);

  return (
    <>
      {/* Other (archived): click again while viewing = back to the main list */}
      <Tooltip
        side="right"
        wrapperClassName="w-full"
        content={
          <span>
            {trx('Nơi <0>lưu trữ</0> hội thoại không quan trọng: có tin mới vẫn nhận nhưng <1>không phát âm thanh</1>, <2>không hiện thông báo</2> và không tính vào số chưa đọc. Hội thoại Telegram đã lưu trữ (Archived) cũng nằm ở đây.', {
              0: <span className="font-semibold" />,
              1: <span className="font-semibold" />,
              2: <span className="font-semibold" />,
            })}
          </span>
        }
      >
        <button
          type="button"
          onClick={() => {
            onToggleFilter('others');
            onClose();
          }}
          title={filter === 'others' ? tr('Bấm để về danh sách chính') : undefined}
          className={cn(FILTER_MENU_ROW, filter === 'others' && FILTER_MENU_ROW_ON)}
        >
          <span className="shrink-0"><BoxIcon className="w-4 h-4" /></span>
          <span className="min-w-0 truncate">{tr('Khác (lưu trữ)')}</span>
          {othersCount > 0 && <span className={FILTER_MENU_COUNT}>{othersCount}</span>}
          {filter === 'others' && <CheckIcon className={cn(FILTER_MENU_CHECK, othersCount > 0 && 'ml-0')} />}
        </button>
      </Tooltip>

      {/* Marked messages (like Zalo) */}
      <button
        type="button"
        onClick={() => {
          onOpenStarred();
          onClose();
        }}
        className={FILTER_MENU_ROW}
      >
        <span className="shrink-0 text-yellow-500"><StarIcon className="w-4 h-4" /></span>
        <span className="min-w-0 truncate">{tr('Tin đánh dấu')}</span>
        {starredCount > 0 && <span className={FILTER_MENU_COUNT}>{starredCount}</span>}
      </button>

      {hasPage && (
        <button
          type="button"
          onClick={() => {
            onOpenPagePosts();
            onClose();
          }}
          className={FILTER_MENU_ROW}
        >
          <span className="shrink-0"><PostIcon className="w-4 h-4" /></span>
          <span className="min-w-0 truncate">{tr('Bài viết của Page')}</span>
        </button>
      )}

      {/* Filters */}
      <div className={FILTER_MENU_GROUP}>
        <div role="presentation" className={FILTER_MENU_TITLE}>{tr('Lọc')}</div>

        {/* Conversation type: All | 1:1 | Group, and comments when a Facebook Page is in the list */}
        <div className="px-1.5 pb-1">
          <SegmentedControl
            size="sm"
            aria-label={tr('Loại hội thoại')}
            value={contactType}
            onValueChange={(value) => {
              onContactTypeChange(value as ConversationContactTypeFilter);
              onClose();
            }}
            className="flex w-full [&>button]:flex-1 [&>button]:min-w-0 [&>button]:px-2"
            items={[
              { value: 'all', label: tr('Tất cả') },
              { value: 'user', label: tr('Cá nhân') },
              { value: 'group', label: trc('tên mục', 'Nhóm') },
              ...(hasPage || contactType === 'comment' ? [{ value: 'comment', label: tr('Bình luận') }] : []),
            ]}
          />
        </div>

        {/* Unreplied: a 1:1 conversation whose latest real message is from the other person (both read and unread count) */}
        <button
          type="button"
          onClick={() => {
            onToggleFilter('unreplied');
            onClose();
          }}
          className={cn(FILTER_MENU_ROW, filter === 'unreplied' && FILTER_MENU_ROW_ON)}
          title={hasPage
            ? tr('Hội thoại 1:1 hoặc bình luận mà lời cuối là của khách, đã đọc hay chưa đều tính')
            : tr('Hội thoại 1:1 mà tin nhắn cuối là của khách, đã đọc hay chưa đều tính')}
        >
          <span className="shrink-0"><ChatIcon className="w-4 h-4" /></span>
          <span className="min-w-0 truncate">{tr('Chưa trả lời')}</span>
          {filter === 'unreplied' && <CheckIcon className={FILTER_MENU_CHECK} />}
        </button>

        {/* Mentions me: unread conversations with an @mention */}
        <button
          type="button"
          onClick={() => {
            onToggleMentionsOnly();
            onClose();
          }}
          className={cn(FILTER_MENU_ROW, mentionsOnly && FILTER_MENU_ROW_ON)}
          title={tr('Hội thoại chưa đọc có nhắc đến bạn (@)')}
        >
          <span className="shrink-0"><AtSignIcon className="w-4 h-4" /></span>
          <span className="min-w-0 truncate">{tr('Nhắc đến tôi')}</span>
          {mentionsOnly && <CheckIcon className={FILTER_MENU_CHECK} />}
        </button>

        {/* From an ad: only a Facebook Page knows it (stays while on, so it can be turned off) */}
        {(hasPage || adsOnly) && (
          <button
            type="button"
            onClick={() => {
              onToggleAdsOnly();
              onClose();
            }}
            className={cn(FILTER_MENU_ROW, adsOnly && FILTER_MENU_ROW_ON)}
            title={tr('Khách của Facebook Page nhắn đến từ quảng cáo')}
          >
            <span className="shrink-0"><AdIcon className="w-4 h-4" /></span>
            <span className="min-w-0 truncate">{tr('Từ quảng cáo')}</span>
            {adsOnly && <CheckIcon className={FILTER_MENU_CHECK} />}
          </button>
        )}

        {/* By the date range of the last message: one item, opens the From / To boxes */}
        <div className={cn('flex items-center rounded-lg', dateRange && FILTER_MENU_ROW_ON)}>
          <button
            type="button"
            onClick={() => {
              if (!customRangeOpen) {
                const today = toDateInputValue(Date.now());
                setCustomFrom(dateRange ? toDateInputValue(dateRange.fromTs) : today);
                setCustomTo(dateRange ? toDateInputValue(dateRange.toTs) : today);
              }
              setCustomRangeOpen((open) => !open);
            }}
            aria-expanded={customRangeOpen}
            className={cn(FILTER_MENU_ROW, 'flex-1')}
          >
            <span className="shrink-0"><CalendarIcon className="w-4 h-4" /></span>
            <span className="min-w-0 truncate">{dateRange ? tr('Khoảng ngày: {{label}}', { label: dateRange.label }) : tr('Theo khoảng ngày…')}</span>
            {dateRange && <CheckIcon className={FILTER_MENU_CHECK} />}
          </button>
          {dateRange && (
            <button
              type="button"
              onClick={() => {
                onDateRangeChange(null);
                setCustomRangeOpen(false);
              }}
              title={tr('Bỏ lọc ngày')}
              aria-label={tr('Bỏ lọc ngày')}
              className="flex items-center self-stretch rounded-lg px-2 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <CloseIcon className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        {customRangeOpen && (
          <div className="px-3 pb-2 pt-1 space-y-1.5">
            <label className={cn('flex items-center gap-2', FILTER_MENU_CAPTION)}>
              <span className="w-10 flex-shrink-0">{tr('Từ')}</span>
              <DateInput controlSize="sm" value={customFrom} max={customTo || undefined} onChange={(e) => setCustomFrom(e.target.value)}
                className="flex-1 min-w-0 px-2" />
            </label>
            <label className={cn('flex items-center gap-2', FILTER_MENU_CAPTION)}>
              <span className="w-10 flex-shrink-0">{tr('Đến')}</span>
              <DateInput controlSize="sm" value={customTo} min={customFrom || undefined} onChange={(e) => setCustomTo(e.target.value)}
                className="flex-1 min-w-0 px-2" />
            </label>
            <div className="flex justify-end">
              <Button
                variant="link"
                size="sm"
                disabled={!customFrom && !customTo}
                onClick={() => {
                  const range = customDateRange(customFrom, customTo);
                  if (!range) return;
                  onDateRangeChange(range);
                  setCustomRangeOpen(false);
                  onClose();
                }}
              >
                {tr('Áp dụng')}
              </Button>
            </div>
          </div>
        )}

        {/* Has notes: conversations with a note saved in Deplao, optionally by when the notes were written */}
        <NotesFilterMenuItem value={notesFilter} onChange={onNotesFilterChange} onDone={onClose} />

        {/* Has appointments: conversations linked to an ERP calendar event */}
        {canViewCalendar && (
          <AppointmentsFilterMenuItem value={appointmentsFilter} onChange={onAppointmentsFilterChange} onDone={onClose} />
        )}
      </div>

      {/* Channel filter: one row of icon buttons, only when 2+ channels are present or a filter is active */}
      {channelOptions && (
        <div className={FILTER_MENU_GROUP}>
          <div role="presentation" className={FILTER_MENU_TITLE}>{tr('Kênh')}</div>
          <div className="px-1.5 pb-1">
            <SegmentedControl
              size="sm"
              iconOnly
              aria-label={tr('Kênh')}
              value={channelFilter}
              onValueChange={(value) => {
                onChannelFilterChange(value as Channel | 'all');
                onClose();
              }}
              className="flex w-full [&>button]:flex-1 [&>button]:min-w-0 [&>button]:px-1 [&>button:first-child]:flex-none [&>button:first-child]:px-2.5"
              items={[
                { value: 'all', label: tr('Tất cả') },
                ...channelOptions.map((ch) => {
                  const label = getChannelLabel(ch);
                  return {
                    value: ch,
                    label,
                    title: label,
                    icon: <ChannelBadge channel={ch} size="sm" />,
                  };
                }),
              ]}
            />
          </div>
        </div>
      )}

      {/* Auto: collapsed by default */}
      <div className={FILTER_MENU_GROUP}>
        <button
          type="button"
          aria-expanded={autoOpen}
          onClick={() => setAutoOpen((open) => !open)}
          className={FILTER_MENU_ROW}
        >
          <span className="min-w-0 truncate font-medium">{tr('Tự động')}</span>
          {autoReadProgress && !autoOpen && (
            <span className="ml-auto shrink-0 text-xs tabular-nums text-primary" title={tr('Đang chạy')}>{autoReadProgress}</span>
          )}
          <ChevronDownIcon className={cn('size-4 shrink-0 text-muted-foreground', !(autoReadProgress && !autoOpen) && 'ml-auto', !autoOpen && '-rotate-90')} />
        </button>
        {autoOpen && (
          <div className="pl-3">
            <button
              type="button"
              onClick={() => {
                onOpenAutoRead();
                onClose();
              }}
              className={FILTER_MENU_ROW}
            >
              <span className="shrink-0"><CheckCircleIcon className="w-4 h-4" /></span>
              <span className="min-w-0 truncate">{tr('Tự động đánh dấu đã đọc')}</span>
              {autoReadProgress && (
                <span className="ml-auto shrink-0 text-xs tabular-nums text-primary" title={tr('Đang chạy')}>{autoReadProgress}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                onOpenBulkReplied();
                onClose();
              }}
              className={FILTER_MENU_ROW}
            >
              <span className="shrink-0"><ChatIcon className="w-4 h-4" /></span>
              <span className="min-w-0 truncate">{tr('Đánh dấu đã trả lời hàng loạt')}</span>
            </button>
          </div>
        )}
      </div>
    </>
  );
}
