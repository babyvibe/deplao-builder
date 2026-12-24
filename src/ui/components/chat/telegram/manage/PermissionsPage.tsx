/** What every member of a group may do, and how often they may write. Each switch saves at once. */
import React from 'react';
import { Select, Switch } from '@/components/ui';
import {
  allTelegramPermissions, countTelegramPermissions, isTelegramPermissionPublicLocked, TELEGRAM_MEDIA_PERMISSION_KEYS,
  TELEGRAM_SLOW_MODE_OPTIONS, telegramPermissionKeys, telegramPermissionLabel, telegramPermissionLockReason, telegramSlowModeLabel,
  type TelegramMemberPermissions, type TelegramPermissionKey,
} from '../../../../../shared/telegram/groupManage';
import { tr } from '../../../../../shared/i18n';
import {
  ManageHint, ManageNavRow, ManagePage, ManageSection, ManageToggle, SavedNote, SaveFailed, type ManagePageProps,
} from './manageUi';

const MEDIA_KEYS: readonly TelegramPermissionKey[] = TELEGRAM_MEDIA_PERMISSION_KEYS;

export default function PermissionsPage({ view, hidden, onBack, onOpen }: ManagePageProps) {
  const { access, saves, change, manage: { facts, slowMode, restrictedCount } } = view;
  const permissions = facts.permissions ?? allTelegramPermissions(true);
  const set = (permissionsOff: Partial<TelegramMemberPermissions>) => change({ setting: 'permissions', permissions: permissionsOff });
  const mediaOn = countTelegramPermissions(permissions, MEDIA_KEYS);

  const row = (key: TelegramPermissionKey) => {
    const reason = telegramPermissionLockReason(key, facts);
    return (
      <ManageToggle key={key} label={telegramPermissionLabel(key)}
        checked={permissions[key] && !isTelegramPermissionPublicLocked(key, facts)}
        rule={{ show: true, edit: !reason, reason }}
        onChange={(on) => set({ [key]: on })} />
    );
  };

  return (
    <ManagePage title={tr('Quyền của thành viên')} onBack={onBack} hidden={hidden}>
      <ManageSection title={tr('Thành viên được')} note={<SavedNote saves={saves} settings={['permissions']} />}>
        <SaveFailed save={saves.permissions} onRetry={change} />
        {row('sendPlain')}
        <Switch checked={mediaOn > 0} className="w-full flex-row-reverse justify-between gap-3"
          label={<>{tr('Gửi ảnh, video, tệp…')} <span className="font-normal tabular-nums text-muted-foreground">{mediaOn}/{MEDIA_KEYS.length}</span></>}
          onCheckedChange={(on) => set(Object.fromEntries(MEDIA_KEYS.map((key) => [key, on])))} />
        <div className="space-y-3 border-l border-border pl-3">{MEDIA_KEYS.map(row)}</div>
        {telegramPermissionKeys(facts.peerType).filter((key) => key !== 'sendPlain' && !MEDIA_KEYS.includes(key)).map(row)}
        <ManageHint>{tr('Áp dụng cho mọi thành viên, trừ quản trị viên.')}</ManageHint>
      </ManageSection>

      {access.slowMode.show && (
        <ManageSection title={tr('Chế độ chậm')} note={<SavedNote saves={saves} settings={['slowMode']} />}>
          <Select value={String(slowMode)} searchable={false} aria-label={tr('Chế độ chậm')}
            onChange={(event) => change({ setting: 'slowMode', seconds: Number(event.target.value) })}>
            {TELEGRAM_SLOW_MODE_OPTIONS.map((seconds) => <option key={seconds} value={String(seconds)}>{telegramSlowModeLabel(seconds)}</option>)}
          </Select>
          <SaveFailed save={saves.slowMode} onRetry={change} />
          <ManageHint>{tr('Mỗi thành viên phải chờ chừng này mới gửi được tin tiếp theo. Quản trị viên không phải chờ.')}</ManageHint>
        </ManageSection>
      )}

      {access.restrictMembers.show && (
        <ManageSection title={tr('Ngoại lệ')}>
          {access.restrictedList.edit
            ? <ManageNavRow label={tr('Người bị hạn chế')} value={restrictedCount || ''} onClick={() => onOpen('restricted')} />
            : null}
          <ManageHint>{tr('Muốn hạn chế riêng một người: mở danh sách thành viên, bấm "…" cạnh tên rồi chọn "Hạn chế".')}</ManageHint>
        </ManageSection>
      )}
    </ManagePage>
  );
}
