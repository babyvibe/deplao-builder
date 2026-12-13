/**
 * "Quản lý nhóm" of an Instagram group chat (GroupInfoPanel renders it instead of the Zalo / Telegram panels): title, photo,
 * members (promote / demote admin, remove) and leave. Members come from the DB (the ingest keeps page_group_member, role 1 = admin);
 * every change goes through igIpc and the service writes the result back, so the list is reloaded after each action.
 */
import React from 'react';
import { tr } from '../../../../shared/i18n';
import { Button, Input } from '@/components/ui';
import { Spinner } from '@/components/common/PageLoading';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import { showConfirm } from '../../common/ConfirmDialog';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore } from '@/store/chat/chatStore';
import DataAccessor from '@/lib/data/DataAccessor';
import ipc from '@/lib/ipc';
import { igIpc } from '@/lib/instagram/igIpc';
import { igFailure } from './igFailure';

interface Member { id: string; name: string; avatar: string; isAdmin: boolean }

const notify = (message: string, type: 'success' | 'error' | 'info' = 'info') => useAppStore.getState().showNotification(message, type);

function Section({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <div className="border-t border-border px-4 py-3 space-y-3">
      {title && <p className="text-xs font-medium text-muted-foreground">{title}</p>}
      {children}
    </div>
  );
}

export default function IgGroupManagePanel({ accountId, groupId, onBack, asModal }: {
  accountId: string;
  groupId: string;
  onBack: () => void;
  asModal?: boolean;
  isAdminHint?: boolean;
}) {
  const contact = useChatStore((s) => (s.contacts[accountId] || []).find((c) => c.contact_id === groupId));
  const [members, setMembers] = React.useState<Member[] | null>(null);
  const [title, setTitle] = React.useState(contact?.display_name || '');
  const [busy, setBusy] = React.useState('');

  const loadMembers = React.useCallback(async () => {
    const res: any = await DataAccessor.getGroupMembers({ zaloId: accountId, groupId });
    const rows: any[] = (res?.members ?? []).filter((m: any) => String(m?.member_id ?? '').trim() && !m.left_at);
    setMembers(rows.map((m) => ({
      id: String(m.member_id).trim(),
      name: String(m.display_name || m.username || m.member_id),
      avatar: String(m.avatar || ''),
      isAdmin: Number(m.role) === 1,
    })));
  }, [accountId, groupId]);
  React.useEffect(() => { void loadMembers(); }, [loadMembers]);
  React.useEffect(() => { setTitle(contact?.display_name || ''); }, [contact?.display_name]);

  const run = async (key: string, action: () => Promise<any>, failure: string, success?: string): Promise<boolean> => {
    setBusy(key);
    try {
      const error = igFailure(await action());
      if (error) { notify(`${failure}: ${error}`, 'error'); return false; }
      if (success) notify(success, 'success');
      return true;
    } catch (e: any) {
      notify(`${failure}: ${e?.message || e}`, 'error');
      return false;
    } finally {
      setBusy('');
    }
  };

  const saveTitle = async () => {
    const name = title.trim();
    if (!name || name === contact?.display_name) return;
    if (await run('title', () => igIpc.updateGroupTitle({ accountId, threadId: groupId, name }), tr('Không đổi được tên nhóm'), tr('Đã đổi tên nhóm'))) {
      useChatStore.getState().updateContact(accountId, { contact_id: groupId, display_name: name } as any);
    }
  };

  const changeAvatar = async () => {
    // Newer Electron drops File.path: pick the image with the machine's file dialog
    const picked: any = await ipc.file?.openDialog({ filters: [{ name: tr('Ảnh'), extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
    const filePath = picked?.filePaths?.[0] || '';
    if (!filePath) return;
    await run('avatar', () => igIpc.updateGroupAvatar({ accountId, threadId: groupId, filePath }), tr('Không đổi được ảnh nhóm'), tr('Đã đổi ảnh nhóm'));
  };

  const toggleAdmin = async (m: Member) => {
    if (await run(`admin:${m.id}`, () => igIpc.updateAdmins({ accountId, threadId: groupId, userIds: [m.id], admin: !m.isAdmin }),
      tr('Không đổi được quyền quản trị'), m.isAdmin ? tr('Đã gỡ quyền quản trị') : tr('Đã thêm quản trị viên'))) {
      setMembers((list) => (list || []).map((x) => (x.id === m.id ? { ...x, isAdmin: !m.isAdmin } : x)));
    }
  };

  const removeMember = async (m: Member) => {
    const ok = await showConfirm({
      title: tr('Xóa thành viên này?'),
      message: tr('{{name}} sẽ bị xóa khỏi nhóm.', { name: m.name }),
      confirmText: tr('Xóa'),
      variant: 'danger',
    });
    if (!ok) return;
    if (await run(`remove:${m.id}`, () => igIpc.removeMember({ accountId, threadId: groupId, userId: m.id }), tr('Không xóa được thành viên'), tr('Đã xóa thành viên'))) {
      setMembers((list) => (list || []).filter((x) => x.id !== m.id));
    }
  };

  const leave = async () => {
    const ok = await showConfirm({
      title: tr('Rời nhóm này?'),
      message: tr('Bạn sẽ không nhận tin nhắn của nhóm nữa. Tin nhắn cũ vẫn còn trong Deplao.'),
      confirmText: tr('Rời nhóm'),
      variant: 'danger',
    });
    if (!ok) return;
    if (await run('leave', () => igIpc.leaveGroup({ accountId, threadId: groupId }), tr('Không rời được nhóm'), tr('Đã rời nhóm'))) onBack();
  };

  const shell = asModal ? 'flex flex-col w-full h-full overflow-y-auto' : 'w-72 h-full flex-shrink-0 bg-card border-l border-border flex flex-col overflow-y-auto';
  return (
    <div className={shell}>
      <div className="flex items-center gap-2 px-3 py-3 border-b border-border">
        <button onClick={onBack} aria-label={tr('Quay lại')} className="p-1 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground press-sm">
          <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="15 18 9 12 15 6" /></svg>
        </button>
        <span className="text-sm font-semibold text-foreground flex-1 text-center pr-6">{tr('Quản lý nhóm')}</span>
      </div>

      <Section title={tr('Tên và ảnh nhóm')}>
        <div className="flex items-center gap-3">
          {contact?.avatar_url
            ? <img src={contact.avatar_url} alt="" referrerPolicy="no-referrer" className="size-12 shrink-0 rounded-full object-cover" />
            : <PeerInitials id={groupId} name={contact?.display_name} className="size-12 text-sm" />}
          <Button size="sm" variant="secondary" disabled={busy === 'avatar'} onClick={() => void changeAvatar()}>{tr('Đổi ảnh')}</Button>
        </div>
        <div className="flex items-center gap-2">
          <Input controlSize="sm" value={title} onChange={(e) => setTitle(e.target.value)} className="min-w-0 flex-1"
            onKeyDown={(e) => { if (e.key === 'Enter') void saveTitle(); }} />
          <Button size="sm" disabled={busy === 'title' || !title.trim() || title.trim() === contact?.display_name} onClick={() => void saveTitle()}>{tr('Lưu')}</Button>
        </div>
      </Section>

      <Section title={members ? tr('Thành viên ({{count}})', { count: members.length }) : tr('Thành viên')}>
        {!members ? <div className="flex justify-center py-4"><Spinner size={5} /></div> : members.map((m) => (
          <div key={m.id} className="flex items-center gap-2">
            {m.avatar
              ? <img src={m.avatar} alt="" referrerPolicy="no-referrer" className="size-8 shrink-0 rounded-full object-cover" />
              : <PeerInitials id={m.id} name={m.name} className="size-8 text-xs" />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{m.name}</span>
              {m.isAdmin && <span className="block text-11 text-muted-foreground">{tr('Quản trị viên')}</span>}
            </span>
            <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void toggleAdmin(m)}>{m.isAdmin ? tr('Gỡ quản trị') : tr('Làm quản trị')}</Button>
            <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void removeMember(m)}>{tr('Xóa')}</Button>
          </div>
        ))}
      </Section>

      <Section>
        <Button variant="outline" className="w-full text-red-400" disabled={busy === 'leave'} onClick={() => void leave()}>{tr('Rời nhóm')}</Button>
      </Section>
    </div>
  );
}
