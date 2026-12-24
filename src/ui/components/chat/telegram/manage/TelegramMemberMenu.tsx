/**
 * "…" of a person in the member list of a Telegram group: only what this account may do with that person. The questions and forms live
 * next to the list (useTelegramMemberActions), so a row that is drawn again or disappears does not take them along.
 */
import React, { useState } from 'react';
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui';
import {
  LockIcon, MoreHorizontalIcon, ShieldIcon, TagIcon, TrashIcon, UserIcon, UsersIcon, XCircleIcon,
} from '@/components/common/icons';
import { cn } from '@/lib/cn';
import type { TelegramManageView } from '@/hooks/telegram/useTelegramManage';
import { telegramMemberActions, type TelegramMemberAction } from '@/lib/telegram/manageSettings';
import type { GroupMember } from '@/store/app/appStore';
import { groupAdminRole, groupRoleKind } from '../../../../../shared/chat/groupMemberRoles';
import { tr } from '../../../../../shared/i18n';
import AdminRightsDialog from './AdminRightsDialog';
import MemberRankDialog from './MemberRankDialog';
import RestrictMemberDialog from './RestrictMemberDialog';
import type { ReadyManageView } from './manageUi';
import {
  deletePersonMessages, demoteAdmin, promoteInBasicGroup, removePerson, type ManagedPerson,
} from './memberActions';

/** What happened to the person: their row changes without reading the whole group again. */
export type TelegramMemberChange = { removed: true } | { role: number };

/** These take something away from the person: under a line, in red. */
const REMOVING: readonly TelegramMemberAction[] = ['remove', 'block', 'deleteMessages'];

function actionItem(action: TelegramMemberAction, channel: boolean): { icon: React.ReactNode; label: string } {
  switch (action) {
    case 'promote': return { icon: <ShieldIcon />, label: tr('Đặt làm quản trị viên…') };
    case 'rights': return { icon: <ShieldIcon />, label: tr('Quyền quản trị…') };
    case 'demote': return { icon: <UsersIcon />, label: tr('Gỡ quyền quản trị…') };
    case 'rank': return { icon: <TagIcon />, label: tr('Đặt nhãn…') };
    case 'restrict': return { icon: <LockIcon />, label: tr('Hạn chế…') };
    case 'remove': return { icon: <TrashIcon />, label: channel ? tr('Xoá khỏi kênh…') : tr('Xoá khỏi nhóm…') };
    case 'block': return { icon: <XCircleIcon />, label: channel ? tr('Chặn khỏi kênh…') : tr('Chặn khỏi nhóm…') };
    default: return { icon: <TrashIcon />, label: tr('Xoá mọi tin nhắn…') };
  }
}

export function TelegramMemberMenu({ view, member, onProfile, onAction }: {
  view: TelegramManageView;
  member: GroupMember;
  onProfile: (x: number, y: number) => void;
  onAction: (action: TelegramMemberAction, member: GroupMember) => void;
}) {
  const [open, setOpen] = useState(false);
  const { access, manage } = view;
  if (!access || !manage) return null;
  const actions = telegramMemberActions(access, manage.facts, groupRoleKind(member.role, view.channel));
  if (!actions.length) return null;
  const channel = manage.facts.peerType === 'channel';
  const item = (action: TelegramMemberAction) => {
    const { icon, label } = actionItem(action, channel);
    return <DropdownMenuItem key={action} icon={icon} destructive={REMOVING.includes(action)} onSelect={() => onAction(action, member)}>{label}</DropdownMenuItem>;
  };
  const managing = actions.filter((action) => !REMOVING.includes(action));
  const removing = actions.filter((action) => REMOVING.includes(action));
  let button: HTMLButtonElement | null = null;
  return (
    <DropdownMenu align="end" open={open} onOpenChange={setOpen} className="min-w-[13rem]" trigger={(
      <button ref={(element) => { button = element; }} type="button" title={tr('Thêm')}
        aria-label={tr('Thao tác với {{name}}', { name: member.displayName || member.userId })}
        className={cn(
          'flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:opacity-100 press-sm',
          open ? 'bg-accent opacity-100' : 'opacity-0 group-hover:opacity-100',
        )}>
        <MoreHorizontalIcon className="size-4" />
      </button>
    )}>
      <DropdownMenuItem icon={<UserIcon />} onSelect={() => {
        const rect = button?.getBoundingClientRect();
        onProfile(rect?.left ?? 0, rect?.top ?? 0);
      }}>{tr('Xem thông tin')}</DropdownMenuItem>
      {managing.map(item)}
      {!!removing.length && <DropdownMenuSeparator />}
      {removing.map(item)}
    </DropdownMenu>
  );
}

const toPerson = (member: GroupMember): ManagedPerson => ({ id: member.userId, name: member.displayName || '', username: member.username || '' });

/** Runs a choice of the menu; `forms` is drawn once, next to the list. */
export function useTelegramMemberActions(
  view: TelegramManageView,
  onChanged: (member: GroupMember, change: TelegramMemberChange) => void,
): { run: (action: TelegramMemberAction, member: GroupMember) => void; forms: React.ReactNode } {
  const [form, setForm] = useState<{ kind: 'rights' | 'rank' | 'restrict'; member: GroupMember } | null>(null);
  const close = () => setForm(null);
  const adminRole = groupAdminRole(view.channel);

  const run = async (action: TelegramMemberAction, member: GroupMember) => {
    const person = toPerson(member);
    switch (action) {
      case 'promote':
        if (view.settings?.peerType !== 'basic_group') setForm({ kind: 'rights', member });
        else if (await promoteInBasicGroup(view, person)) onChanged(member, { role: adminRole });
        break;
      case 'rights':
      case 'rank':
      case 'restrict':
        setForm({ kind: action, member });
        break;
      case 'demote':
        if (await demoteAdmin(view, person)) onChanged(member, { role: 0 });
        break;
      case 'remove':
      case 'block':
        if (await removePerson(view, person, action === 'block')) onChanged(member, { removed: true });
        break;
      default:
        await deletePersonMessages(view, person);
    }
  };

  let forms: React.ReactNode = null;
  if (form && view.manage && view.access) {
    const ready = view as ReadyManageView;
    const person = toPerson(form.member);
    if (form.kind === 'rights') {
      forms = (
        <AdminRightsDialog view={ready} person={person} onClose={close}
          onSaved={(isAdmin) => { close(); onChanged(form.member, { role: isAdmin ? adminRole : 0 }); }} />
      );
    } else if (form.kind === 'rank') forms = <MemberRankDialog view={ready} person={person} onClose={close} onSaved={close} />;
    else forms = <RestrictMemberDialog view={ready} person={person} onClose={close} onSaved={close} />;
  }
  return { run: (action, member) => void run(action, member), forms };
}
