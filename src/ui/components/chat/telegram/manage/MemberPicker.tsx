/**
 * Picks one member of the group: search and pages come from the people Deplao has stored (a group can have tens of thousands). An empty
 * store is filled from Telegram once.
 */
import React, { useEffect, useState } from 'react';
import { EmptyState, Input } from '@/components/ui';
import { SearchIcon } from '@/components/common/icons';
import DataAccessor, { isReadFailure, readFailureMessage } from '@/lib/data/DataAccessor';
import { GROUP_MEMBERS_PAGE_SIZE, memberFromRow } from '@/lib/chat/members/groupMembersPanel';
import { usePagedList } from '@/hooks/telegram/usePagedList';
import type { GroupMember } from '@/store/app/appStore';
import { groupOwnerRole, groupRoleKind } from '../../../../../shared/chat/groupMemberRoles';
import { tr } from '../../../../../shared/i18n';
import { ManageHint, ManageListEnd, ManagePage, ManagePerson, ManageSkeleton, type ReadyManageView } from './manageUi';
import type { ManagedPerson } from './memberActions';

export default function MemberPicker({ view, title, hint, admins = 'hide', onBack, onPick }: {
  view: ReadyManageView;
  title: string;
  hint?: string;
  /** Admins are left out when the choice makes no sense for them. */
  admins?: 'hide' | 'show';
  onBack: () => void;
  onPick: (person: ManagedPerson) => void;
}) {
  const { accountId, chatId, channel, api } = view;
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const list = usePagedList<GroupMember, number>(`${chatId}:${query}`, async (offset) => {
    const from = offset ?? 0;
    const read = async () => {
      const res: any = await DataAccessor.getGroupMembersPage({
        zaloId: accountId, groupId: chatId, query, limit: GROUP_MEMBERS_PAGE_SIZE, offset: from, ownerRole: groupOwnerRole(channel),
      });
      if (isReadFailure(res)) throw new Error(readFailureMessage(res));
      return res;
    };
    let res = await read();
    if (!from && !query && !Number(res.total)) {
      await api.getGroupMembers({ accountId, chatId }).catch(() => undefined);
      res = await read();
    }
    const rows: any[] = res.members || [];
    const seen = from + rows.length;
    return { items: rows.map(memberFromRow), total: Number(res.total) || 0, next: rows.length && seen < Number(res.total) ? seen : null };
  });

  const people = (list.items ?? []).filter((member) => {
    if (!member.userId || member.leftAt || member.userId === accountId) return false;
    const kind = groupRoleKind(member.role, channel);
    return kind === 'member' || (kind === 'admin' && admins === 'show');
  });

  return (
    <ManagePage title={title} onBack={onBack}
      toolbar={(
        <>
          <Input controlSize="sm" autoFocus value={search} onChange={(event) => setSearch(event.target.value)} leftIcon={<SearchIcon className="size-4" />}
            placeholder={tr('Tìm theo tên…')} aria-label={tr('Tìm theo tên')} />
          {hint && <ManageHint>{hint}</ManageHint>}
        </>
      )}>
      {!list.items && !list.error ? <ManageSkeleton rows={8} /> : (
        <>
          <ul className="py-1">
            {people.map((member) => {
              const person = { id: member.userId, name: member.displayName || '', username: member.username || '', avatar: member.avatar || '' };
              return (
                <ManagePerson key={member.userId} person={person} sub={person.name && person.username ? `@${person.username}` : undefined}
                  onClick={() => onPick(person)} />
              );
            })}
          </ul>
          {!people.length && !list.hasMore && !list.error && (
            <EmptyState compact title={query ? tr('Không tìm thấy ai') : tr('Chưa có ai để chọn')}
              description={query ? tr('Thử tên khác') : tr('Mở mục Thành viên và bấm tải lại để lấy danh sách từ Telegram.')} />
          )}
          <ManageListEnd hasMore={list.hasMore} loading={list.loading} error={list.error} onMore={list.loadMore} />
        </>
      )}
    </ManagePage>
  );
}
