/** The group where the subscribers of a channel comment: see it, take it off, or choose one. */
import React, { useState } from 'react';
import { Button, EmptyState } from '@/components/ui';
import { showConfirm } from '@/components/common/ConfirmDialog';
import ipc from '@/lib/ipc';
import { answered, usePagedList } from '@/hooks/telegram/usePagedList';
import { tr } from '../../../../../shared/i18n';
import {
  ManageHint, ManageListEnd, ManagePage, ManagePerson, ManageSection, ManageSkeleton, type ManagePageProps,
} from './manageUi';
import { notify } from './memberActions';

interface DiscussionGroup { id: string; title: string; membersCount: number; basicGroup: boolean }

export default function DiscussionPage({ view, hidden, onBack }: ManagePageProps) {
  const { accountId, chatId, api, settings: { linkedChat }, patch } = view;
  const [busyId, setBusyId] = useState('');
  const list = usePagedList<DiscussionGroup>(accountId, async () => (
    { items: answered(await ipc.telegramUser!.getDiscussionGroups({ accountId })).groups ?? [], next: null }
  ));

  const link = async (group: { id: string; title: string } | null, showHistory = false): Promise<void> => {
    const res = await ipc.telegramUser!.setDiscussionGroup({ accountId, chatId, groupId: group?.id || null, showHistory });
    if (res?.needsHistory && group) {
      const ok = await showConfirm({
        title: tr('Cho thành viên mới xem tin cũ?'),
        message: tr('Nhóm "{{title}}" đang ẩn tin cũ với thành viên mới. Nhóm thảo luận phải cho xem, Deplao sẽ bật rồi gắn nhóm vào kênh.', { title: group.title }),
        confirmText: tr('Bật và gắn nhóm'),
        variant: 'info',
      });
      if (ok) await link(group, true);
      return;
    }
    answered(res);
    patch((current) => ({ ...current, linkedChat: group }));
    view.refreshSoon();
    notify(group ? tr('Bình luận sẽ vào nhóm "{{title}}"', { title: group.title }) : tr('Đã gỡ nhóm thảo luận'));
  };

  const run = async (id: string, task: () => Promise<void>) => {
    setBusyId(id);
    try {
      await task();
    } catch (err: any) {
      notify(err?.message || tr('Không gắn được nhóm thảo luận'), 'error');
    } finally {
      setBusyId('');
    }
  };

  const choose = (group: DiscussionGroup) => run(group.id, async () => {
    if (!group.basicGroup) return link({ id: group.id, title: group.title });
    const ok = await showConfirm({
      title: tr('Nâng cấp "{{title}}" lên siêu nhóm?', { title: group.title }),
      message: tr('Nhóm thường phải lên siêu nhóm mới gắn vào kênh được, và không đổi lại được. Thành viên mới sẽ xem được tin cũ.'),
      confirmText: tr('Nâng cấp và gắn nhóm'),
      variant: 'info',
    });
    if (!ok) return undefined;
    const upgraded = answered(await api.upgradeGroup!({ accountId, chatId: group.id }));
    list.reload();
    return link({ id: upgraded.chatId || group.id, title: group.title }, true);
  });

  const remove = async () => {
    const ok = await showConfirm({
      title: tr('Gỡ nhóm thảo luận?'),
      message: tr('Người theo dõi không bình luận dưới bài mới được nữa. Nhóm và tin nhắn trong nhóm vẫn còn.'),
      confirmText: tr('Gỡ nhóm'),
      variant: 'warning',
    });
    if (ok) await run('current', () => link(null));
  };

  return (
    <ManagePage title={tr('Nhóm thảo luận')} onBack={onBack} hidden={hidden}>
      <ManageSection>
        {linkedChat ? (
          <>
            <p className="text-sm text-foreground">{tr('Bình luận đang vào nhóm "{{title}}".', { title: linkedChat.title || linkedChat.id })}</p>
            <Button size="sm" variant="outline" className="w-full" loading={busyId === 'current'} disabled={!!busyId} onClick={() => void remove()}>{tr('Gỡ nhóm…')}</Button>
          </>
        ) : <ManageHint>{tr('Gắn một nhóm để người theo dõi bình luận dưới bài đăng.')}</ManageHint>}
      </ManageSection>
      {!linkedChat && (!list.items && !list.error ? <ManageSkeleton rows={4} /> : (
        <>
          <ul>
            {(list.items ?? []).map((group) => (
              <ManagePerson key={group.id} person={{ id: group.id, name: group.title, username: '', avatar: '' }}
                sub={group.basicGroup ? tr('Nhóm thường, phải nâng cấp trước') : group.membersCount ? tr('{{count}} thành viên', { count: group.membersCount }) : undefined}
                actions={(
                  <Button size="sm" variant="outline" loading={busyId === group.id} disabled={!!busyId} onClick={() => void choose(group)}>
                    {group.basicGroup ? tr('Nâng cấp và gắn…') : tr('Gắn vào kênh')}
                  </Button>
                )} />
            ))}
          </ul>
          {!!list.items && !list.items.length && !list.loading && !list.error && (
            <EmptyState compact title={tr('Chưa có nhóm nào gắn được')} description={tr('Bạn phải là quản trị viên của nhóm và nhóm chưa gắn với kênh khác.')} />
          )}
          <ManageListEnd hasMore={false} loading={list.loading && !list.items} error={list.error} onMore={list.reload} />
        </>
      ))}
    </ManagePage>
  );
}
