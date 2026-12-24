/**
 * Invite links of a group or channel: the ones in use and the revoked ones, each with who joined through it. The owner can also look at
 * the links of the other admins.
 */
import React, { useState } from 'react';
import {
  Button, DropdownMenu, DropdownMenuItem, DropdownMenuSeparator, EmptyState, SegmentedControl, Select,
} from '@/components/ui';
import {
  CopyIcon, EditIcon, LinkIcon, MoreHorizontalIcon, PlusIcon, TrashIcon, UsersIcon, XCircleIcon,
} from '@/components/common/icons';
import { showConfirm } from '@/components/common/ConfirmDialog';
import { cn } from '@/lib/cn';
import { answered, usePagedList } from '@/hooks/telegram/usePagedList';
import { inviteLinkSummary, manageTime, shortInviteLink } from '@/lib/telegram/manageSettings';
import {
  telegramInviteLinkState, type TelegramInviteLink, type TelegramLinkMember,
} from '../../../../../shared/telegram/groupManage';
import type { TelegramLinkAdminEntry, TelegramLinkPage, TelegramPersonPage } from '../../../../../shared/telegram/groupManageApi';
import { tr, trc } from '../../../../../shared/i18n';
import { CopyLinkRow } from '../quick/TelegramNewChannelDialog';
import InviteLinkDialog from './InviteLinkDialog';
import JoinRequestsPage from './JoinRequestsPage';
import {
  ManageHint, ManageListEnd, ManageNavRow, ManagePage, ManagePerson, ManageSection, ManageSkeleton, type ManagePageProps, type ReadyManageView,
} from './manageUi';
import { notify } from './memberActions';

type Tab = 'active' | 'revoked';

/** Choice "my own links" in the list of admins (an empty value would look like nothing is chosen). */
const MINE = 'me';

async function copyLink(link: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(link);
    notify(tr('Đã chép link'));
  } catch {
    notify(tr('Không sao chép được'), 'error');
  }
}

export default function InviteLinksPage({ view, hidden, onBack }: ManagePageProps) {
  const { accountId, chatId, api, patch, manage: { facts } } = view;
  const [tab, setTab] = useState<Tab>('active');
  /** '' = this account's own links. */
  const [adminId, setAdminId] = useState('');
  const [opened, setOpened] = useState<TelegramInviteLink | null>(null);
  const [form, setForm] = useState<{ link?: TelegramInviteLink } | null>(null);
  const [clearing, setClearing] = useState(false);
  const nowS = Math.floor(Date.now() / 1000);

  const list = usePagedList<TelegramInviteLink, TelegramLinkPage>(`${chatId}:${adminId}:${tab}`, async (offset) => {
    const res = answered(await api.getInviteLinks!({ accountId, chatId, revoked: tab === 'revoked', offset, ...(adminId ? { adminId } : {}) }));
    return { items: res.links ?? [], total: res.total, next: res.next ?? null };
  });
  // Telegram only shows the other admins' links to the owner
  const admins = usePagedList<TelegramLinkAdminEntry>(chatId, async () => (
    { items: facts.creator ? answered(await api.getInviteLinkAdmins!({ accountId, chatId })).admins ?? [] : [], next: null }
  ));
  const others = (admins.items ?? []).filter((admin) => !admin.isSelf && (admin.linksCount || admin.revokedCount));

  const replace = (next: TelegramInviteLink) => {
    list.update((items) => (items.some((item) => item.link === next.link) ? items.map((item) => (item.link === next.link ? next : item)) : [next, ...items]));
    if (opened?.link === next.link) setOpened(next);
  };

  const revoke = async (link: TelegramInviteLink) => {
    const ok = await showConfirm({
      title: tr('Thu hồi link mời này?'),
      message: link.permanent
        ? tr('Link chính sẽ ngừng hoạt động và có link mới thay thế. Người đã vào không bị ảnh hưởng.')
        : tr('Không ai vào được bằng link này nữa. Người đã vào không bị ảnh hưởng.'),
      confirmText: tr('Thu hồi'),
    });
    if (!ok) return;
    try {
      const { replacement } = answered(await api.stopInviteLink!({ accountId, chatId, link: link.link }));
      list.update((items) => [...(replacement ? [replacement] : []), ...items.filter((item) => item.link !== link.link)], replacement ? 0 : -1);
      // The main link of this account is the one on the first page
      if (replacement && !adminId) patch((settings) => ({ ...settings, inviteLink: replacement.link }));
      setOpened(null);
      notify(replacement ? tr('Đã thay bằng link chính mới') : tr('Đã thu hồi link'));
    } catch (err: any) {
      notify(err?.message || tr('Không thu hồi được link'), 'error');
    }
  };

  const remove = async (link: TelegramInviteLink) => {
    const ok = await showConfirm({
      title: tr('Xoá link đã thu hồi?'),
      message: tr('Link và danh sách người đã vào bằng link này biến mất khỏi đây. Thành viên không bị ảnh hưởng.'),
      confirmText: tr('Xoá'),
    });
    if (!ok) return;
    try {
      answered(await api.deleteInviteLink!({ accountId, chatId, link: link.link }));
      list.update((items) => items.filter((item) => item.link !== link.link), -1);
      setOpened(null);
      notify(tr('Đã xoá link'));
    } catch (err: any) {
      notify(err?.message || tr('Không xoá được link'), 'error');
    }
  };

  const clearRevoked = async () => {
    const ok = await showConfirm({
      title: tr('Xoá mọi link đã thu hồi?'),
      message: tr('Thành viên không bị ảnh hưởng.'),
      confirmText: tr('Xoá tất cả'),
    });
    if (!ok) return;
    setClearing(true);
    try {
      answered(await api.deleteInviteLink!({ accountId, chatId, ...(adminId ? { adminId } : {}) }));
      list.update(() => []);
      list.reload();
      notify(tr('Đã xoá các link đã thu hồi'));
    } catch (err: any) {
      notify(err?.message || tr('Không xoá được link'), 'error');
    } finally {
      setClearing(false);
    }
  };

  return (
    <>
      <ManagePage title={trc('trang quản lý nhóm', 'Link mời')} onBack={onBack} hidden={hidden || !!opened}
        toolbar={(
          <>
            <SegmentedControl<Tab> size="sm" value={tab} onValueChange={setTab} aria-label={tr('Loại link')} className="flex w-full [&>button]:flex-1"
              items={[{ value: 'active', label: tr('Đang dùng') }, { value: 'revoked', label: trc('link mời', 'Đã thu hồi') }]} />
            {!!others.length && (
              <Select controlSize="sm" value={adminId || MINE} aria-label={tr('Link của ai')}
                onChange={(event) => setAdminId(event.target.value === MINE ? '' : event.target.value)}>
                <option value={MINE}>{tr('Link của tôi')}</option>
                {others.map((admin) => <option key={admin.id} value={admin.id}>{tr('Link của {{name}}', { name: admin.name || admin.id })}</option>)}
              </Select>
            )}
            {tab === 'active' && !adminId && (
              <Button size="sm" variant="outline" className="w-full" leftIcon={<PlusIcon className="size-4" />} onClick={() => setForm({})}>{tr('Tạo link mời…')}</Button>
            )}
            {tab === 'revoked' && !!list.items?.length && (
              <Button size="sm" variant="destructive" className="w-full" loading={clearing} onClick={() => void clearRevoked()}>{tr('Xoá tất cả…')}</Button>
            )}
          </>
        )}>
        {!list.items && !list.error ? <ManageSkeleton rows={4} /> : (
          <>
            <ul className="py-1">
              {(list.items ?? []).map((link) => (
                <LinkRow key={link.link} link={link} nowS={nowS} onOpen={() => setOpened(link)}
                  menu={(
                    <LinkMenu link={link} onOpen={() => setOpened(link)} onEdit={() => setForm({ link })} onRevoke={() => void revoke(link)} onDelete={() => void remove(link)} />
                  )} />
              ))}
            </ul>
            {!!list.items && !list.items.length && !list.loading && !list.error && (
              <EmptyState compact title={tab === 'active' ? tr('Chưa có link nào') : tr('Chưa thu hồi link nào')}
                description={tab === 'active' ? tr('Tạo link riêng cho từng nơi để biết ai vào từ đâu.') : undefined} />
            )}
            <ManageListEnd hasMore={list.hasMore} loading={list.loading} error={list.error} onMore={list.loadMore} />
          </>
        )}
      </ManagePage>
      {opened && (
        <LinkPage view={view} link={opened} hidden={hidden} onBack={() => setOpened(null)}
          onEdit={() => setForm({ link: opened })} onRevoke={() => void revoke(opened)} onDelete={() => void remove(opened)} />
      )}
      {form && (
        <InviteLinkDialog view={view} link={form.link} onClose={() => setForm(null)}
          onSaved={(link) => { setForm(null); replace(link); }} />
      )}
    </>
  );
}

function LinkRow({ link, nowS, onOpen, menu }: { link: TelegramInviteLink; nowS: number; onOpen: () => void; menu: React.ReactNode }) {
  const active = telegramInviteLinkState(link, nowS) === 'active';
  return (
    <li className="relative px-2">
      <button type="button" onClick={onOpen} title={tr('Xem người đã vào')}
        className="flex w-full items-start gap-2.5 rounded-lg py-2 pl-2 pr-11 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
        <span aria-hidden className={cn('flex size-9 shrink-0 items-center justify-center rounded-full', active ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}>
          <LinkIcon className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="min-w-0 truncate text-sm text-foreground">{link.title || shortInviteLink(link.link)}</span>
            {link.permanent && <span className="shrink-0 rounded bg-primary/10 px-1.5 text-xs leading-5 text-primary">{tr('Link chính')}</span>}
          </span>
          <span className="line-clamp-2 block text-13 leading-5 text-muted-foreground">{inviteLinkSummary(link, nowS)}</span>
        </span>
      </button>
      <span className="absolute right-3 top-2.5">{menu}</span>
    </li>
  );
}

function LinkMenu({ link, onOpen, onEdit, onRevoke, onDelete }: {
  link: TelegramInviteLink;
  onOpen: () => void;
  onEdit: () => void;
  onRevoke: () => void;
  onDelete: () => void;
}) {
  return (
    <DropdownMenu align="end" className="min-w-[13rem]" trigger={(
      <button type="button" aria-label={tr('Thêm thao tác với link')} title={tr('Thêm')}
        className="flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground press-sm">
        <MoreHorizontalIcon className="size-4" />
      </button>
    )}>
      {!link.revoked && <DropdownMenuItem icon={<CopyIcon />} onSelect={() => void copyLink(link.link)}>{tr('Sao chép link')}</DropdownMenuItem>}
      <DropdownMenuItem icon={<UsersIcon />} onSelect={onOpen}>{tr('Người đã vào')}</DropdownMenuItem>
      {!link.revoked && <DropdownMenuItem icon={<EditIcon />} onSelect={onEdit}>{tr('Sửa…')}</DropdownMenuItem>}
      <DropdownMenuSeparator />
      {link.revoked
        ? <DropdownMenuItem destructive icon={<TrashIcon />} onSelect={onDelete}>{tr('Xoá…')}</DropdownMenuItem>
        : <DropdownMenuItem destructive icon={<XCircleIcon />} onSelect={onRevoke}>{tr('Thu hồi…')}</DropdownMenuItem>}
    </DropdownMenu>
  );
}

/** One link: copy it, change it, who joined through it, who waits for approval. */
function LinkPage({ view, link, hidden, onBack, onEdit, onRevoke, onDelete }: {
  view: ReadyManageView;
  link: TelegramInviteLink;
  hidden: boolean;
  onBack: () => void;
  onEdit: () => void;
  onRevoke: () => void;
  onDelete: () => void;
}) {
  const { accountId, chatId, api } = view;
  const [requests, setRequests] = useState(false);
  const [waiting, setWaiting] = useState(link.requested);
  const list = usePagedList<TelegramLinkMember, TelegramPersonPage>(link.link, async (offset) => {
    const res = answered(await api.getInviteLinkMembers!({ accountId, chatId, link: link.link, offset }));
    return { items: res.members ?? [], total: res.total, next: res.next ?? null };
  });
  const madeBy = link.adminName ? tr('{{name}} tạo lúc {{time}}', { name: link.adminName, time: manageTime(link.date) }) : manageTime(link.date);

  return (
    <>
      <ManagePage title={link.title || tr('Link mời')} onBack={onBack} hidden={hidden || requests}>
        <ManageSection>
          {link.revoked ? <p className="break-all text-sm text-muted-foreground">{shortInviteLink(link.link)}</p>
            : <CopyLinkRow link={link.link} label={tr('Link mời')} compact />}
          <ManageHint>{inviteLinkSummary(link, Math.floor(Date.now() / 1000))}<br />{madeBy}</ManageHint>
          <div className="flex gap-2">
            {link.revoked
              ? <Button size="sm" variant="destructive" className="flex-1" onClick={onDelete}>{tr('Xoá…')}</Button>
              : (
                <>
                  <Button size="sm" variant="outline" className="flex-1" onClick={onEdit}>{tr('Sửa…')}</Button>
                  <Button size="sm" variant="destructive" className="flex-1" onClick={onRevoke}>{tr('Thu hồi…')}</Button>
                </>
              )}
          </div>
          {waiting > 0 && !link.revoked && <ManageNavRow label={tr('Đang chờ duyệt')} badge={waiting} onClick={() => setRequests(true)} />}
        </ManageSection>
        <div className="border-t border-border px-4 pb-1 pt-3">
          <h4 className="text-xs font-medium text-muted-foreground">{list.total ? tr('Đã vào bằng link này ({{count}})', { count: list.total }) : tr('Đã vào bằng link này')}</h4>
        </div>
        {!list.items && !list.error ? <ManageSkeleton rows={3} /> : (
          <>
            <ul>
              {(list.items ?? []).map((person) => (
                <ManagePerson key={person.id} person={person}
                  sub={person.approvedBy ? tr('{{time}}, {{name}} duyệt', { time: manageTime(person.date), name: person.approvedBy }) : manageTime(person.date)} />
              ))}
            </ul>
            {!!list.items && !list.items.length && !list.loading && !list.error && <ManageHint className="px-4 py-2">{tr('Chưa có ai vào bằng link này.')}</ManageHint>}
            <ManageListEnd hasMore={list.hasMore} loading={list.loading} error={list.error} onMore={list.loadMore} />
          </>
        )}
      </ManagePage>
      {requests && (
        <JoinRequestsPage view={view} link={link} hidden={hidden} onBack={() => setRequests(false)}
          onReviewed={() => { setWaiting((count) => Math.max(0, count - 1)); list.reload(); }} />
      )}
    </>
  );
}
