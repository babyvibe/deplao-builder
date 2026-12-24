/** People with limits: members who may do less than the others, or people blocked, who cannot come back until an admin allows it. */
import React, { useEffect, useState } from 'react';
import { Button, EmptyState, Input } from '@/components/ui';
import { PlusIcon, SearchIcon } from '@/components/common/icons';
import { answered, usePagedList } from '@/hooks/telegram/usePagedList';
import { manageTime, restrictionSummary } from '@/lib/telegram/manageSettings';
import type { TelegramRestrictedEntry } from '../../../../../shared/telegram/groupManage';
import { tr } from '../../../../../shared/i18n';
import MemberPicker from './MemberPicker';
import RestrictMemberDialog from './RestrictMemberDialog';
import { ManageHint, ManageListEnd, ManagePage, ManagePerson, ManageSkeleton, type ManagePageProps } from './manageUi';
import { allowBack, type ManagedPerson } from './memberActions';

/** Below this many people everybody fits on the screen: no search box. */
const SEARCH_FROM = 8;

export default function RestrictedPage({ kind, view, hidden, onBack }: ManagePageProps & { kind: 'restricted' | 'removed' }) {
  const { accountId, chatId, api, access, manage: { facts } } = view;
  const removed = kind === 'removed';
  const channel = facts.peerType === 'channel';
  const canInvite = facts.creator || !!facts.adminRights?.inviteUsers;
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<{ person: ManagedPerson; entry?: TelegramRestrictedEntry } | null>(null);
  const [busyId, setBusyId] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const list = usePagedList<TelegramRestrictedEntry, number>(`${chatId}:${kind}:${query}`, async (offset) => {
    const res = answered(await api.getRestrictedMembers!({ accountId, chatId, kind, query, offset: offset ?? 0 }));
    return { items: res.members ?? [], total: res.total, next: res.next ?? null };
  });
  const searchable = !!query || !!search || list.total > SEARCH_FROM;
  const canPick = !removed && access.restrictMembers.edit;

  const changed = () => {
    setPicking(false);
    setEditing(null);
    list.reload();
    view.refreshSoon();
  };

  const letBack = async (person: TelegramRestrictedEntry, addBack: boolean) => {
    setBusyId(`${person.id}:${addBack}`);
    const done = await allowBack(view, person, addBack);
    setBusyId('');
    if (!done) return;
    list.update((items) => items.filter((item) => item.id !== person.id), -1);
    view.refreshSoon();
  };

  const about = (entry: TelegramRestrictedEntry): string => {
    if (removed) {
      if (!entry.by) return entry.date ? manageTime(entry.date) : '';
      return entry.date ? tr('{{name}} chặn lúc {{time}}', { name: entry.by, time: manageTime(entry.date) }) : tr('Do {{name}} chặn', { name: entry.by });
    }
    return [
      restrictionSummary(entry.permissions, facts.permissions, facts.peerType),
      entry.untilDate ? tr('đến {{time}}', { time: manageTime(entry.untilDate) }) : '',
      entry.left ? tr('đã rời nhóm') : '',
    ].filter(Boolean).join(' · ');
  };

  return (
    <>
      <ManagePage title={removed ? tr('Người bị chặn') : tr('Người bị hạn chế')} onBack={onBack} hidden={hidden || picking}
        toolbar={(removed || canPick || searchable) && (
          <>
            {removed && (
              <ManageHint>{channel
                ? tr('Những người này không vào lại kênh được, kể cả bằng link mời, cho tới khi bạn bỏ chặn.')
                : tr('Những người này không vào lại nhóm được, kể cả bằng link mời, cho tới khi bạn bỏ chặn.')}</ManageHint>
            )}
            {canPick && (
              <Button size="sm" variant="outline" className="w-full" leftIcon={<PlusIcon className="size-4" />} onClick={() => setPicking(true)}>
                {tr('Hạn chế thành viên…')}
              </Button>
            )}
            {searchable && (
              <Input controlSize="sm" value={search} onChange={(event) => setSearch(event.target.value)} leftIcon={<SearchIcon className="size-4" />}
                placeholder={tr('Tìm theo tên…')} aria-label={tr('Tìm theo tên')} />
            )}
          </>
        )}>
        {!list.items && !list.error ? <ManageSkeleton rows={4} /> : (
          <>
            <ul className="py-1">
              {(list.items ?? []).map((entry) => (
                <ManagePerson key={entry.id} person={entry} sub={about(entry)}
                  onClick={removed || !access.restrictMembers.edit ? undefined : () => setEditing({ person: entry, entry })} title={tr('Sửa hạn chế')}
                  actions={removed ? (
                    <>
                      <Button size="sm" variant="outline" className="px-3" loading={busyId === `${entry.id}:false`} disabled={!!busyId} onClick={() => void letBack(entry, false)}>
                        {tr('Bỏ chặn')}
                      </Button>
                      {canInvite && !entry.isBot && (
                        <Button size="sm" variant="ghost" className="px-3" loading={busyId === `${entry.id}:true`} disabled={!!busyId} onClick={() => void letBack(entry, true)}>
                          {tr('Thêm lại')}
                        </Button>
                      )}
                    </>
                  ) : undefined} />
              ))}
            </ul>
            {!!list.items && !list.items.length && !list.loading && !list.error && (
              <EmptyState compact
                title={query ? tr('Không tìm thấy ai') : removed ? tr('Chưa chặn ai') : tr('Không ai bị hạn chế')}
                description={query ? tr('Thử tên khác') : removed ? tr('Người bị chặn sẽ hiện ở đây để bạn bỏ chặn khi cần.') : tr('Mọi thành viên đang có quyền như nhau.')} />
            )}
            <ManageListEnd hasMore={list.hasMore} loading={list.loading} error={list.error} onMore={list.loadMore} />
          </>
        )}
      </ManagePage>
      {picking && !hidden && (
        <MemberPicker view={view} title={tr('Hạn chế ai?')} onBack={() => setPicking(false)} onPick={(person) => setEditing({ person })} />
      )}
      {editing && (
        <RestrictMemberDialog view={view} person={editing.person} entry={editing.entry} onClose={() => setEditing(null)} onSaved={changed} />
      )}
    </>
  );
}
