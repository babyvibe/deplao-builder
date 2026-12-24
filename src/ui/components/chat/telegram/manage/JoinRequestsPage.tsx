/** People waiting to be let in: one by one or all at once. With `link`, only the ones who came through that link. */
import React, { useEffect, useState } from 'react';
import { Button, EmptyState, Input } from '@/components/ui';
import { SearchIcon } from '@/components/common/icons';
import { showConfirm } from '@/components/common/ConfirmDialog';
import { answered, usePagedList } from '@/hooks/telegram/usePagedList';
import { manageTime } from '@/lib/telegram/manageSettings';
import type { TelegramInviteLink, TelegramJoinRequest } from '../../../../../shared/telegram/groupManage';
import type { TelegramPersonPage } from '../../../../../shared/telegram/groupManageApi';
import { tr, trc } from '../../../../../shared/i18n';
import { ManageListEnd, ManagePage, ManagePerson, ManageSkeleton, personName, type ManagePageProps } from './manageUi';
import { notify } from './memberActions';

const SEARCH_FROM = 8;

export default function JoinRequestsPage({ view, hidden, onBack, link, onReviewed }: Omit<ManagePageProps, 'onOpen'> & {
  link?: TelegramInviteLink;
  onReviewed?: () => void;
}) {
  const { accountId, chatId, api, access, manage } = view;
  const channel = manage.facts.peerType === 'channel';
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const list = usePagedList<TelegramJoinRequest, TelegramPersonPage>(`${chatId}:${link?.link || ''}:${query}`, async (offset) => {
    const res = answered(await api.getJoinRequests!({ accountId, chatId, query, link: link?.link, offset }));
    return { items: res.requests ?? [], total: res.total, next: res.next ?? null };
  });

  // Someone asked to join, or another admin answered, while this page is open. Our own answers already changed the list.
  const pending = manage.requestsPending;
  const [knownPending, setKnownPending] = useState(pending);
  useEffect(() => {
    if (pending === knownPending) return;
    setKnownPending(pending);
    if (!busy && !link && !query && !list.loading && pending !== list.total) list.reload();
  }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps

  const review = async (person: TelegramJoinRequest, approve: boolean) => {
    setBusy(`${person.id}:${approve}`);
    try {
      const res = answered(await api.reviewJoinRequests!({ accountId, chatId, userIds: [person.id], approve }));
      if (res.failed?.length) throw new Error(res.failed[0].error);
      list.update((items) => items.filter((item) => item.id !== person.id), -1);
      const name = personName(person);
      notify(approve ? tr('Đã cho {{name}} vào', { name }) : tr('Đã từ chối {{name}}', { name }));
      view.refreshSoon();
      onReviewed?.();
    } catch (err: any) {
      notify(err?.message || tr('Không thực hiện được'), 'error');
    } finally {
      setBusy('');
    }
  };

  const reviewAll = async (approve: boolean) => {
    const count = list.total;
    const ok = await showConfirm(approve ? {
      title: tr('Cho cả {{count}} người vào?', { count }),
      message: channel ? tr('Tất cả người đang chờ sẽ vào kênh ngay.') : tr('Tất cả người đang chờ sẽ vào nhóm ngay.'),
      confirmText: tr('Duyệt tất cả'),
      variant: 'info',
    } : {
      title: tr('Từ chối cả {{count}} người?', { count }),
      message: tr('Ai còn muốn vào thì phải gửi yêu cầu lại.'),
      confirmText: tr('Từ chối tất cả'),
    });
    if (!ok) return;
    setBusy(approve ? 'all:true' : 'all:false');
    try {
      answered(await api.reviewJoinRequests!({ accountId, chatId, approve, link: link?.link }));
      list.update(() => [], -count);
      notify(approve ? tr('Đã duyệt tất cả') : tr('Đã từ chối tất cả'));
      list.reload();
      view.refreshSoon();
      onReviewed?.();
    } catch (err: any) {
      notify(err?.message || tr('Không thực hiện được'), 'error');
    } finally {
      setBusy('');
    }
  };

  const many = !query && list.total > 1 && !!list.items?.length;
  const searchable = !link && (!!search || !!query || list.total > SEARCH_FROM);

  return (
    <ManagePage title={trc('trang quản lý nhóm', 'Yêu cầu tham gia')} onBack={onBack} hidden={hidden}
      toolbar={(many || searchable) && (
        <>
          {searchable && (
            <Input controlSize="sm" value={search} onChange={(event) => setSearch(event.target.value)} leftIcon={<SearchIcon className="size-4" />}
              placeholder={tr('Tìm theo tên…')} aria-label={tr('Tìm theo tên')} />
          )}
          {many && (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" className="min-w-0 flex-1 px-2" loading={busy === 'all:true'} disabled={!!busy} onClick={() => void reviewAll(true)}>{tr('Duyệt tất cả…')}</Button>
              <Button size="sm" variant="ghost" className="min-w-0 flex-1 px-2" loading={busy === 'all:false'} disabled={!!busy} onClick={() => void reviewAll(false)}>{tr('Từ chối tất cả…')}</Button>
            </div>
          )}
        </>
      )}>
      {!list.items && !list.error ? <ManageSkeleton rows={4} /> : (
        <>
          <ul className="py-1">
            {(list.items ?? []).map((person) => (
              <ManagePerson key={person.id} person={person}
                sub={(
                  <>
                    {person.date ? manageTime(person.date) : ''}
                    {person.about && <span className="line-clamp-2 block text-foreground/80">{person.about}</span>}
                  </>
                )}
                actions={(
                  <>
                    <Button size="sm" className="px-4" loading={busy === `${person.id}:true`} disabled={!!busy} onClick={() => void review(person, true)}>{tr('Duyệt')}</Button>
                    <Button size="sm" variant="secondary" className="px-4" loading={busy === `${person.id}:false`} disabled={!!busy} onClick={() => void review(person, false)}>{tr('Từ chối')}</Button>
                  </>
                )} />
            ))}
          </ul>
          {!!list.items && !list.items.length && !list.loading && !list.error && (
            <EmptyState compact title={query ? tr('Không tìm thấy ai') : tr('Không có ai đang chờ')}
              description={query ? tr('Thử tên khác')
                : manage.joinRequest || !access.joinRequest.show ? tr('Có người xin vào thì tên hiện ở đây.')
                  : tr('Muốn duyệt từng người: bật "Duyệt thành viên mới", hoặc tạo link mời phải chờ duyệt.')} />
          )}
          <ManageListEnd hasMore={list.hasMore} loading={list.loading} error={list.error} onMore={list.loadMore} />
        </>
      )}
    </ManagePage>
  );
}
