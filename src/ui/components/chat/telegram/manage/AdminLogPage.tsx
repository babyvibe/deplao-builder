/** What the admins did in the last 48 hours, as Telegram remembers it. */
import React, { useEffect, useState } from 'react';
import { EmptyState, Input, Select } from '@/components/ui';
import { SearchIcon } from '@/components/common/icons';
import { answered, usePagedList } from '@/hooks/telegram/usePagedList';
import { manageTime } from '@/lib/telegram/manageSettings';
import {
  telegramAdminLogFilterLabel, telegramAdminLogFilters, telegramAdminLogLine, type TelegramAdminLogEvent, type TelegramAdminLogFilter,
} from '../../../../../shared/telegram/adminLog';
import type { TelegramAdminEntry } from '../../../../../shared/telegram/groupManage';
import { tr } from '../../../../../shared/i18n';
import { displayReactionEmoji } from '../../messages/reactions/ReactionComponents';
import { TelegramAvatar } from '../quick/TelegramUi';
import { ManageHint, ManageListEnd, ManagePage, ManageSkeleton, personName, type ManagePageProps } from './manageUi';

export default function AdminLogPage({ view, hidden, onBack }: ManagePageProps) {
  const { accountId, chatId, api, manage: { facts } } = view;
  const channel = facts.peerType === 'channel';
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<TelegramAdminLogFilter | ''>('');
  const [adminId, setAdminId] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 400);
    return () => clearTimeout(timer);
  }, [search]);

  const list = usePagedList<TelegramAdminLogEvent, string>(`${chatId}:${filter}:${adminId}:${query}`, async (beforeId) => {
    const res = answered(await api.getAdminLog!({
      accountId, chatId, query,
      ...(filter ? { filters: [filter] } : {}),
      ...(adminId ? { adminIds: [adminId] } : {}),
      ...(beforeId ? { beforeId } : {}),
    }));
    return { items: res.events ?? [], next: res.next ?? null };
  });
  const admins = usePagedList<TelegramAdminEntry>(chatId, async () => (
    { items: answered(await api.getGroupAdminDetails({ accountId, chatId })).admins ?? [], next: null }
  ));

  return (
    <ManagePage title={tr('Nhật ký quản trị')} onBack={onBack} hidden={hidden}
      toolbar={(
        <>
          <Input controlSize="sm" value={search} onChange={(event) => setSearch(event.target.value)} leftIcon={<SearchIcon className="size-4" />}
            placeholder={tr('Tìm trong nhật ký…')} aria-label={tr('Tìm trong nhật ký')} />
          <Select controlSize="sm" value={filter} onChange={(event) => setFilter(event.target.value as TelegramAdminLogFilter | '')} aria-label={tr('Loại việc')}>
            <option value="">{tr('Mọi việc')}</option>
            {telegramAdminLogFilters(facts.peerType).map((key) => <option key={key} value={key}>{telegramAdminLogFilterLabel(key, channel)}</option>)}
          </Select>
          <Select controlSize="sm" value={adminId} onChange={(event) => setAdminId(event.target.value)} aria-label={tr('Người làm')}>
            <option value="">{tr('Mọi quản trị viên')}</option>
            {(admins.items ?? []).map((admin) => <option key={admin.id} value={admin.id}>{personName(admin)}</option>)}
          </Select>
        </>
      )}>
      {!list.items && !list.error ? <ManageSkeleton rows={6} /> : (
        <>
          <ul className="py-1">{(list.items ?? []).map((event) => <LogRow key={event.id} event={event} peerType={facts.peerType} />)}</ul>
          {!!list.items && !list.items.length && !list.loading && !list.error && (
            <EmptyState compact title={query || filter || adminId ? tr('Không có việc nào khớp') : tr('Chưa có việc nào')}
              description={tr('Telegram chỉ giữ nhật ký 48 giờ gần nhất.')} />
          )}
          <ManageListEnd hasMore={list.hasMore} loading={list.loading} error={list.error} onMore={list.loadMore} />
          {!!list.items?.length && !list.hasMore && !list.loading && !list.error && (
            <ManageHint className="px-4 py-2 text-center">{tr('Telegram chỉ giữ nhật ký 48 giờ gần nhất.')}</ManageHint>
          )}
        </>
      )}
    </ManagePage>
  );
}

const LogRow = React.memo(function LogRow({ event, peerType }: { event: TelegramAdminLogEvent; peerType: string }) {
  const line = telegramAdminLogLine(event.action, peerType);
  // Telegram sends "❤" without the mark that makes it a colour emoji
  const detail = line.detail && event.action.type === 'reactions' ? event.action.emoticons.map(displayReactionEmoji).join(' ') : line.detail;
  const name = personName(event.actor);
  return (
    <li className="flex items-start gap-2.5 px-4 py-2">
      <span className="pv-avatar shrink-0"><TelegramAvatar id={event.actor.id} name={name} src={event.actor.avatar} size={36} /></span>
      <span className="min-w-0 flex-1">
        <span className="pv-name block truncate text-sm text-foreground">{name}</span>
        <span className="block break-words text-13 leading-5 text-foreground/90">{line.text}</span>
        {detail && <span className="line-clamp-4 block whitespace-pre-wrap break-words text-13 leading-5 text-muted-foreground">{detail}</span>}
        <span className="block text-xs leading-5 text-subtle-foreground">{manageTime(Math.floor(event.date / 1000))}</span>
      </span>
    </li>
  );
});
