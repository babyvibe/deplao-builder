/** Admins of a group or channel: who they are, who made them one, what they may do. Adding one goes through the member picker. */
import React, { useState } from 'react';
import { Button } from '@/components/ui';
import { PlusIcon } from '@/components/common/icons';
import { answered, usePagedList } from '@/hooks/telegram/usePagedList';
import type { TelegramAdminEntry } from '../../../../../shared/telegram/groupManage';
import { tr, trc } from '../../../../../shared/i18n';
import AdminRightsDialog from './AdminRightsDialog';
import MemberPicker from './MemberPicker';
import MemberRankDialog from './MemberRankDialog';
import { ManageHint, ManageListEnd, ManagePage, ManagePerson, ManageSkeleton, type ManagePageProps } from './manageUi';
import { demoteAdmin, promoteInBasicGroup, type ManagedPerson } from './memberActions';

export default function AdminsPage({ view, hidden, onBack }: ManagePageProps) {
  const { accountId, chatId, api, access, manage: { facts } } = view;
  const channel = facts.peerType === 'channel';
  const basic = facts.peerType === 'basic_group';
  const canAdd = access.addAdmins.edit;
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<{ person: ManagedPerson; admin?: TelegramAdminEntry } | null>(null);
  const [ranking, setRanking] = useState<TelegramAdminEntry | null>(null);
  const list = usePagedList<TelegramAdminEntry>(chatId, async () => (
    { items: answered(await api.getGroupAdminDetails({ accountId, chatId })).admins ?? [], next: null }
  ));

  const changed = () => {
    setPicking(false);
    setEditing(null);
    setRanking(null);
    list.reload();
    view.refreshSoon();
  };

  const pick = async (person: ManagedPerson) => {
    if (!basic) setEditing({ person });
    else if (await promoteInBasicGroup(view, person)) changed();
  };

  const open = (admin: TelegramAdminEntry): (() => void) | undefined => {
    if (basic) return admin.canEdit && canAdd ? () => void demoteAdmin(view, admin).then((done) => { if (done) changed(); }) : undefined;
    // The owner has every right; only the title next to their own name can change
    if (admin.creator) return admin.isSelf && access.editRanks.edit ? () => setRanking(admin) : undefined;
    return () => setEditing({ person: admin, admin });
  };

  const about = (admin: TelegramAdminEntry): string => {
    if (admin.creator) return channel ? tr('Chủ kênh') : tr('Chủ nhóm');
    return admin.promotedBy ? tr('Do {{name}} đặt', { name: admin.promotedBy }) : tr('Quản trị viên');
  };

  return (
    <>
      <ManagePage title={trc('trang quản lý nhóm', 'Quản trị viên')} onBack={onBack} hidden={hidden || picking}
        toolbar={canAdd && (
          <Button size="sm" variant="outline" className="w-full" leftIcon={<PlusIcon className="size-4" />} onClick={() => setPicking(true)}>
            {tr('Thêm quản trị viên…')}
          </Button>
        )}>
        {!list.items && !list.error ? <ManageSkeleton rows={4} /> : (
          <>
            <ul className="py-1">
              {(list.items ?? []).map((admin) => (
                <ManagePerson key={admin.id} person={admin} sub={about(admin)} badge={admin.rank || undefined} onClick={open(admin)}
                  title={basic ? tr('Gỡ quyền quản trị') : tr('Xem quyền')} />
              ))}
            </ul>
            <ManageListEnd hasMore={false} loading={list.loading && !list.items} error={list.error} onMore={list.reload} />
            {basic && canAdd && !!list.items?.length && (
              <ManageHint className="px-4">{tr('Bấm vào một quản trị viên để gỡ quyền. Muốn chọn từng quyền thì nâng cấp lên siêu nhóm.')}</ManageHint>
            )}
          </>
        )}
      </ManagePage>
      {picking && !hidden && (
        <MemberPicker view={view} title={tr('Thêm quản trị viên')} onBack={() => setPicking(false)} onPick={(person) => void pick(person)} />
      )}
      {editing && (
        <AdminRightsDialog view={view} person={editing.person} admin={editing.admin} onClose={() => setEditing(null)} onSaved={changed} />
      )}
      {ranking && <MemberRankDialog view={view} person={ranking} rank={ranking.rank} onClose={() => setRanking(null)} onSaved={changed} />}
    </>
  );
}
