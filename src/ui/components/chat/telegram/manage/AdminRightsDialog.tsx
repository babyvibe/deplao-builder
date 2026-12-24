/**
 * Rights and title of one admin of a supergroup or channel; for a member, making them one. Rights this account does not have itself, or
 * that every member already has, stay in the list, locked.
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  Button, Checkbox, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, FormField, Input,
} from '@/components/ui';
import { answered } from '@/hooks/telegram/usePagedList';
import {
  defaultTelegramAdminRights, grantableTelegramAdminRights, isTelegramRightForEveryone, TELEGRAM_RANK_MAX,
  telegramAdminRightKeys, telegramAdminRightLabel, telegramAdminRightLockReason, telegramRankError,
  type TelegramAdminEntry, type TelegramAdminRightKey, type TelegramAdminRights,
} from '../../../../../shared/telegram/groupManage';
import { tr } from '../../../../../shared/i18n';
import { Notice } from '../quick/TelegramUi';
import { LimitHint, ManageFailed, ManageHint, ManageSkeleton, personName, type ReadyManageView } from './manageUi';
import { demoteAdmin, notify, type ManagedPerson } from './memberActions';

export default function AdminRightsDialog({ view, person, admin, onClose, onSaved }: {
  view: ReadyManageView;
  person: ManagedPerson;
  /** Known from the list of admins; missing = Telegram is asked what the person is now. */
  admin?: TelegramAdminEntry;
  onClose: () => void;
  /** `isAdmin` false = no longer one. */
  onSaved: (isAdmin: boolean) => void;
}) {
  const { accountId, chatId, api, manage: { facts } } = view;
  const { peerType } = facts;
  const channel = peerType === 'channel';
  const [current, setCurrent] = useState<TelegramAdminEntry | null>(admin ?? null);
  const [rights, setRights] = useState<TelegramAdminRights>(() => (
    admin?.rights ?? grantableTelegramAdminRights(defaultTelegramAdminRights(peerType), peerType, facts)
  ));
  const [rank, setRank] = useState(admin?.rank ?? '');
  const [loading, setLoading] = useState(!admin);
  const [loadError, setLoadError] = useState('');
  const [touched, setTouched] = useState(false);
  const [rankError, setRankError] = useState('');
  const [busy, setBusy] = useState<'' | 'save' | 'remove'>('');
  const [error, setError] = useState('');
  const rankRef = useRef<HTMLInputElement>(null);
  const name = personName(person);

  const load = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const { status } = answered(await api.getGroupMemberStatus({ accountId, chatId, userId: person.id }));
      if (status?.kind === 'admin' || status?.kind === 'creator') {
        setCurrent(status.admin);
        setRights(status.admin.rights);
        setRank(status.admin.rank);
      } else if (status?.kind === 'member') setRank(status.rank);
    } catch (err: any) {
      setLoadError(err?.message || tr('Không tải được quyền'));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { if (!admin) void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const readOnly = !!current && !current.canEdit;

  const save = async () => {
    const problem = channel ? '' : telegramRankError(rank);
    setRankError(problem);
    if (problem) {
      rankRef.current?.focus();
      return;
    }
    setBusy('save');
    setError('');
    try {
      answered(await api.setAdminRights({ accountId, chatId, userId: person.id, rights, ...(channel ? {} : { rank: rank.trim() }) }));
      notify(current ? tr('Đã lưu quyền của {{name}}', { name }) : tr('{{name}} đã là quản trị viên', { name }));
      onSaved(true);
    } catch (err: any) {
      setError(err?.message || tr('Không lưu được quyền'));
      setBusy('');
    }
  };

  const remove = async () => {
    setBusy('remove');
    const done = await demoteAdmin(view, person);
    setBusy('');
    if (done) onSaved(false);
  };

  const keys = telegramAdminRightKeys(peerType);
  const forEveryone = (key: TelegramAdminRightKey) => isTelegramRightForEveryone(key, facts);
  /** Rights this account does not have itself: said once above the list, not on every row. */
  const notMine = readOnly ? undefined : keys.find((key) => !forEveryone(key) && telegramAdminRightLockReason(key, facts));

  const rightRow = (key: TelegramAdminRightKey) => {
    const reason = readOnly ? '' : telegramAdminRightLockReason(key, facts);
    return (
      <Checkbox key={key} label={telegramAdminRightLabel(key, peerType)}
        checked={rights[key] || forEveryone(key)}
        disabled={readOnly || !!reason}
        description={reason ? (forEveryone(key) ? reason : undefined) : key === 'addAdmins' ? tr('Chỉ cấp được những quyền mà người đó có') : undefined}
        onCheckedChange={(on) => { setTouched(true); setRights({ ...rights, [key]: on }); }} />
    );
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} size="md" dirty={touched && !busy}>
      <DialogHeader>
        <DialogTitle className="min-w-0 break-words">
          {current ? tr('Quyền quản trị của {{name}}', { name }) : tr('Đặt {{name}} làm quản trị viên', { name })}
        </DialogTitle>
        <DialogClose />
      </DialogHeader>
      {loading ? <DialogBody><ManageSkeleton rows={6} /></DialogBody>
        : loadError ? <DialogBody><ManageFailed error={loadError} onRetry={() => void load()} /></DialogBody>
          : (
            <>
              <DialogBody>
                {readOnly && (
                  <Notice>{current?.promotedBy
                    ? tr('Do {{name}} đặt. Chỉ người đó và người tạo sửa được.', { name: current.promotedBy })
                    : tr('Bạn chỉ xem được, không sửa được quyền của người này.')}</Notice>
                )}
                <div role="group" aria-label={tr('Được phép')} className="flex flex-col">
                  <p className="mb-1 text-sm font-medium text-foreground">{tr('Được phép')}</p>
                  {notMine && (
                    <ManageHint className="mb-1">{facts.bot ? tr('Mục mờ là quyền bot không có nên không cấp được.') : tr('Mục mờ là quyền bạn không có nên không cấp được.')}</ManageHint>
                  )}
                  {keys.map(rightRow)}
                </div>
                {!channel && (
                  <FormField label={tr('Chức danh')} htmlFor="tg-admin-rank" error={rankError}
                    hint={readOnly ? undefined
                      : <LimitHint text={tr('Hiện cạnh tên trong nhóm, ví dụ "Hỗ trợ". Để trống cũng được.')} length={rank.length} limit={TELEGRAM_RANK_MAX} />}>
                    <Input id="tg-admin-rank" ref={rankRef} value={rank} invalid={rank.length > TELEGRAM_RANK_MAX} disabled={readOnly} autoComplete="off"
                      onChange={(event) => { setTouched(true); setRank(event.target.value); setRankError(''); }}
                      onBlur={() => setRankError(telegramRankError(rank))}
                      onKeyDown={(event) => { if (event.key === 'Enter' && !readOnly) void save(); }} />
                  </FormField>
                )}
                {error && <Notice tone="error">{error}</Notice>}
              </DialogBody>
              <DialogFooter>
                {current && !readOnly && (
                  <Button variant="destructive" className="mr-auto" loading={busy === 'remove'} disabled={!!busy} onClick={() => void remove()}>
                    {tr('Gỡ quyền quản trị…')}
                  </Button>
                )}
                <Button variant="secondary" onClick={onClose} disabled={busy === 'save'}>{readOnly ? tr('Đóng') : tr('Huỷ')}</Button>
                {!readOnly && (
                  <Button loading={busy === 'save'} disabled={!!busy} onClick={() => void save()}>
                    {current ? tr('Lưu') : tr('Đặt làm quản trị viên')}
                  </Button>
                )}
              </DialogFooter>
            </>
          )}
    </Dialog>
  );
}
