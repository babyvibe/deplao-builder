/** What a Telegram group / channel shows to others: description, public or private, the links people join with. */
import React, { useEffect, useRef, useState } from 'react';
import { Button, FormField, SegmentedControl, Textarea } from '@/components/ui';
import { showConfirm } from '@/components/common/ConfirmDialog';
import { GlobeIcon, LinkIcon, LockIcon, RefreshIcon, UserPlusIcon } from '@/components/common/icons';
import ipc from '@/lib/ipc';
import { cn } from '@/lib/cn';
import { answered } from '@/hooks/telegram/usePagedList';
import type { TelegramManageView } from '@/hooks/telegram/useTelegramManage';
import { isTelegramChannelLike, type TelegramManageAccess } from '../../../../../shared/telegram/groupManage';
import type { TelegramChatSettings } from '../../../../../shared/telegram/telegramQuickModel';
import { tr, trc } from '../../../../../shared/i18n';
import { CopyLinkRow, UsernameInput, useUsernameCheck } from '../quick/TelegramNewChannelDialog';
import { ManageHint, ManageNavRow, ManageSection, type TelegramManagePageName } from './manageUi';
import { notify } from './memberActions';

export interface ManageSectionProps {
  view: TelegramManageView;
  settings: TelegramChatSettings;
  access: TelegramManageAccess;
}

const ABOUT_MAX = 255;

export function AboutSection({ view, settings, access }: ManageSectionProps) {
  const { accountId, chatId, api, patch } = view;
  /** null = not being edited. */
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const label = settings.peerType === 'channel' ? tr('Mô tả kênh') : tr('Mô tả nhóm');

  const save = async () => {
    const about = (draft ?? '').trim();
    if (about.length > ABOUT_MAX) {
      setError(tr('Tối đa {{max}} ký tự', { max: ABOUT_MAX }));
      field.current?.focus();
      return;
    }
    if (about === settings.about) {
      setDraft(null);
      return;
    }
    setSaving(true);
    try {
      answered(await api.editChatAbout({ accountId, chatId, about }));
      patch((current) => ({ ...current, about }));
      setDraft(null);
      notify(tr('Đã lưu mô tả'));
    } catch (err: any) {
      setError(err?.message || tr('Không lưu được'));
    } finally {
      setSaving(false);
    }
  };

  if (draft === null) {
    return (
      <ManageSection title={label}
        note={access.info.edit && (
          <button type="button" onClick={() => { setDraft(settings.about); setError(''); }}
            className="shrink-0 text-13 text-primary hover:underline focus-visible:outline-none focus-visible:underline">
            {settings.about ? tr('Sửa') : tr('Thêm')}
          </button>
        )}>
        <p className={cn('whitespace-pre-wrap break-words text-sm', settings.about ? 'text-foreground' : 'text-muted-foreground')}>
          {settings.about || tr('Chưa có mô tả')}
        </p>
      </ManageSection>
    );
  }
  return (
    <ManageSection>
      <FormField label={label} error={error} htmlFor="tg-manage-about">
        <Textarea ref={field} id="tg-manage-about" autoFocus autoResize value={draft} limit={ABOUT_MAX} disabled={saving} className="min-h-24"
          onChange={(event) => { setDraft(event.target.value); setError(''); }} />
      </FormField>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="secondary" disabled={saving} onClick={() => setDraft(null)}>{tr('Huỷ')}</Button>
        <Button size="sm" loading={saving} onClick={() => void save()}>{tr('Lưu')}</Button>
      </div>
    </ManageSection>
  );
}

export function TypeSection({ view, settings, access }: ManageSectionProps) {
  const { accountId, chatId, patch } = view;
  const channel = settings.peerType === 'channel';
  const [publicMode, setPublicMode] = useState(!!settings.username);
  const [username, setUsername] = useState(settings.username);
  const [saving, setSaving] = useState(false);
  // Saved here, or changed on another device
  useEffect(() => {
    setPublicMode(!!settings.username);
    setUsername(settings.username);
  }, [settings.username]);
  const changed = publicMode && username !== settings.username;
  const check = useUsernameCheck(accountId, chatId, username, access.type.edit && changed);
  const title = channel ? tr('Loại kênh') : tr('Loại nhóm');

  if (!access.type.edit) {
    if (!isTelegramChannelLike(settings.peerType)) {
      return (
        <ManageSection title={title}>
          <ManageHint>{tr('Nhóm thường, chỉ vào được bằng link mời. Muốn có link công khai t.me/tên thì nâng cấp lên siêu nhóm.')}</ManageHint>
        </ManageSection>
      );
    }
    return (
      <ManageSection title={title}>
        <p className="flex items-center gap-2 text-sm text-foreground">
          {settings.username ? <GlobeIcon className="size-4 text-muted-foreground" /> : <LockIcon className="size-4 text-muted-foreground" />}
          {settings.username ? tr('Công khai') : tr('Riêng tư')}
        </p>
      </ManageSection>
    );
  }

  const save = async (next: string) => {
    setSaving(true);
    try {
      const { username: saved = '', link = '' } = answered(await ipc.telegramUser!.setChatUsername({ accountId, chatId, username: next }));
      patch((current) => ({ ...current, username: saved, inviteLink: saved ? current.inviteLink : link || current.inviteLink }));
      notify(saved ? tr('Link công khai: t.me/{{username}}', { username: saved }) : channel ? tr('Kênh đã chuyển sang riêng tư') : tr('Nhóm đã chuyển sang riêng tư'));
      // Some settings exist only in public groups, some only in private ones
      void view.reload();
    } catch (err: any) {
      notify(err?.message || tr('Không đổi được link'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const choose = async (mode: 'private' | 'public') => {
    if (mode === 'public' || !settings.username) {
      setPublicMode(mode === 'public');
      return;
    }
    const ok = await showConfirm({
      title: channel ? tr('Chuyển kênh sang riêng tư?') : tr('Chuyển nhóm sang riêng tư?'),
      message: tr('Link t.me/{{username}} ngừng hoạt động, người khác chỉ vào được bằng link mời.', { username: settings.username }),
      confirmText: tr('Chuyển sang riêng tư'),
      variant: 'warning',
    });
    if (ok) await save('');
  };

  return (
    <ManageSection title={title}>
      <SegmentedControl<'private' | 'public'> value={publicMode ? 'public' : 'private'} onValueChange={(mode) => void choose(mode)}
        aria-label={title} className="flex w-full [&>button]:flex-1"
        items={[
          { value: 'private', label: tr('Riêng tư'), icon: <LockIcon className="size-4" />, disabled: saving },
          { value: 'public', label: tr('Công khai'), icon: <GlobeIcon className="size-4" />, disabled: saving },
        ]} />
      {!publicMode && <ManageHint>{tr('Chỉ vào được bằng link mời.')}</ManageHint>}
      {publicMode && (
        <>
          <UsernameInput id={`tg-manage-username-${chatId}`} value={username} onChange={setUsername} disabled={saving}
            placeholder={channel ? 'ten_kenh' : 'ten_nhom'}
            state={changed ? check : { status: 'idle', message: tr('Ai cũng tìm thấy và vào được bằng link này.'), checked: '' }} />
          {changed && (
            <Button size="sm" className="w-full" loading={saving} disabled={check.status !== 'available'} onClick={() => void save(check.checked)}>
              {tr('Lưu link công khai')}
            </Button>
          )}
        </>
      )}
    </ManageSection>
  );
}

export function LinksSection({ view, settings, access, onOpen }: ManageSectionProps & { onOpen: (page: TelegramManagePageName) => void }) {
  const { accountId, chatId, api, manage, patch } = view;
  const [busy, setBusy] = useState(false);
  // A bot, or an older Boss: the full list of links is not there, but the main link is
  const canManage = access.inviteLinks.edit || ((view.bot || !manage) && settings.canInviteUsers);

  const run = async (call: () => Promise<{ success: boolean; error?: string; link?: string }>, done?: string) => {
    setBusy(true);
    try {
      const { link = '' } = answered(await call());
      patch((current) => ({ ...current, inviteLink: link }));
      if (done) notify(done);
    } catch (err: any) {
      notify(err?.message || tr('Không lấy được link mời'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const replaceLink = async () => {
    const ok = await showConfirm({
      title: tr('Thay link mời?'),
      message: tr('Link hiện tại ngừng hoạt động ngay và có link mới thay thế. Người đã vào không bị ảnh hưởng.'),
      confirmText: tr('Thay link'),
      variant: 'warning',
    });
    if (ok) await run(() => api.revokeInviteLink({ accountId, chatId }), tr('Đã có link mời mới'));
  };

  const rows = [
    canManage && !!settings.inviteLink && (
      <ManageNavRow key="replace" icon={<RefreshIcon className="size-4" />} label={tr('Thay link mời…')} disabled={busy} onClick={() => void replaceLink()} />
    ),
    access.inviteLinks.show && (
      <ManageNavRow key="links" icon={<LinkIcon className="size-4" />} label={tr('Link mời khác')} onClick={() => onOpen('links')} />
    ),
    access.joinRequests.show && (
      <ManageNavRow key="requests" icon={<UserPlusIcon className="size-4" />} label={trc('trang quản lý nhóm', 'Yêu cầu tham gia')} badge={manage?.requestsPending} onClick={() => onOpen('requests')} />
    ),
  ].filter(Boolean);

  return (
    <ManageSection title={tr('Link tham gia')}>
      {settings.username && <CopyLinkRow link={`https://t.me/${settings.username}`} label={tr('Link công khai')} compact />}
      {settings.inviteLink && <CopyLinkRow link={settings.inviteLink} label={tr('Link mời')} compact />}
      {canManage && !settings.inviteLink && (
        <Button size="sm" variant="outline" className="w-full" loading={busy} onClick={() => void run(() => api.exportChatInvite({ accountId, chatId }))}>{tr('Lấy link mời')}</Button>
      )}
      {!canManage && !settings.inviteLink && !settings.username && (
        <ManageHint>{tr('Chỉ quản trị viên có quyền mời mới xem được link mời.')}</ManageHint>
      )}
      {!!rows.length && <div>{rows}</div>}
    </ManageSection>
  );
}
