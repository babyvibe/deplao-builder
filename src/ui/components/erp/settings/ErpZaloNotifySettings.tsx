/**
 * Task management → Settings → "Thông báo qua Zalo" (Zalo notifications): on / off, choose the Zalo account that sends, notification types, recipients
 * (phone numbers from HR profiles, edited in place, send test) and recent messages sent. All changes are saved immediately.
 * Main: ErpNotificationService (getZaloStatus / setZaloSettings / sendZaloTest); employees go over REST to the owner.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Checkbox, EmptyState, FormField, Input, Switch, type BadgeVariant } from '@/components/ui';
import AccountSelect from '@/components/common/accounts/AccountSelect';
import { SettingsRow, SettingsSection } from '@/components/settings/settingsUi';
import { RefreshIcon, SendIcon, UsersIcon } from '@/components/common/icons';
import DataAccessor from '@/lib/data/DataAccessor';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { useErpEmployeeStore } from '@/store/erp/erpEmployeeStore';
import { withErpDeniedNotice } from '@/store/erp/erpStoreHelpers';
import { resolveAccountChannel } from '../../../../configs/channels/channelConfig';
import { erpWhenText } from '../../../../shared/erp/erpNotifyText';
import {
  ERP_ZALO_NOTIFY_TYPES, ERP_ZALO_RECIPIENT_STATE_LABELS, zaloPhoneDigits,
  type ErpZaloNotifySettings, type ErpZaloNotifyStatus, type ErpZaloRecipient, type ErpZaloRecipientState,
} from '../../../../shared/erp/erpZaloNotify';
import type { ErpNotificationType } from '../../../../models/erp';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

const STATE_VARIANT: Record<ErpZaloRecipientState, BadgeVariant> = {
  ok: 'success',
  not_found: 'destructive',
  unchecked: 'default',
  no_phone: 'warning',
};

function accountBadge(account: NonNullable<ErpZaloNotifyStatus['account']>): { variant: BadgeVariant; text: string } {
  if (account.missing) return { variant: 'destructive', text: tr('Không còn trong app') };
  if (account.notZalo) return { variant: 'destructive', text: tr('Không phải Zalo') };
  return account.ready ? { variant: 'success', text: tr('Đã kết nối') } : { variant: 'warning', text: tr('Chưa kết nối') };
}

export default function ErpZaloNotifySettings() {
  const accounts = useAccountStore(s => s.accounts);
  const showNotification = useAppStore(s => s.showNotification);
  const upsertProfile = useErpEmployeeStore(s => s.upsertProfile);
  const [status, setStatus] = useState<ErpZaloNotifyStatus | null>(null);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  // "Đã lưu" (Saved) note: grey, gone after 2 seconds
  const [savedNote, setSavedNote] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (savedTimer.current) clearTimeout(savedTimer.current); }, []);

  const flashSaved = () => {
    setSavedNote(true);
    if (savedTimer.current) clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSavedNote(false), 2000);
  };

  const load = useCallback(async () => {
    const res: any = await DataAccessor.erpZaloNotifyStatus();
    if (res?.success && res.zalo) {
      setStatus(res.zalo);
      setLoadError('');
      return;
    }
    withErpDeniedNotice(res);
    setLoadError(res?.error || tr('Không tải được cài đặt'));
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Messages still waiting for their turn to send → refresh every 5 seconds until sent
  const pending = status?.pending ?? 0;
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setInterval(() => { void load(); }, 5000);
    return () => clearInterval(timer);
  }, [pending, load]);

  const save = async (patch: Partial<ErpZaloNotifySettings>) => {
    if (!status) return;
    setSaving(true);
    setStatus({ ...status, settings: { ...status.settings, ...patch } }); // show immediately; on error, reload below
    const res: any = withErpDeniedNotice(await DataAccessor.erpSetZaloNotifySettings(patch));
    setSaving(false);
    if (res?.success) flashSaved();
    else if (res?.code !== 'permission_denied') showNotification(res?.error || tr('Không lưu được'), 'error');
    await load();
  };

  const sendTest = async (recipient: ErpZaloRecipient) => {
    setTestingId(recipient.employeeId);
    const res: any = withErpDeniedNotice(await DataAccessor.erpTestZaloNotify(recipient.employeeId));
    setTestingId(null);
    if (res?.success) showNotification(tr('Đã gửi tin thử cho {{name}}', { name: recipient.name }), 'success');
    else if (res?.code !== 'permission_denied') showNotification(res?.error || tr('Gửi thử không được'), 'error');
    await load();
  };

  const savePhone = async (employeeId: string, phone: string): Promise<boolean> => {
    const res = await upsertProfile(employeeId, { phone: phone.trim() });
    if (!res.success && res.error) showNotification(res.error, 'error');
    if (res.success) { flashSaved(); await load(); }
    return res.success;
  };

  if (!status) {
    return (
      <SettingsSection title={tr('Thông báo qua Zalo')}>
        <div className="py-4">
          {loadError ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-destructive">{loadError}</p>
              <Button size="sm" variant="secondary" onClick={() => { void load(); }}>{tr('Thử lại')}</Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{tr('Đang tải...')}</p>
          )}
        </div>
      </SettingsSection>
    );
  }

  const { settings, account, recipients, recent, gapSeconds, dailyCap } = status;
  const zaloAccounts = accounts.filter(item => resolveAccountChannel(item) === 'zalo');
  // The selected account is not in the list (deleted, or not assigned to this employee) → still show its name
  const currentMissing = !!settings.accountId && !zaloAccounts.some(item => item.zalo_id === settings.accountId);
  const pickerAccounts = currentMissing
    ? [...zaloAccounts, { zalo_id: settings.accountId, full_name: account?.name || settings.accountId, avatar_url: '', channel: 'zalo', phone: '' } as any]
    : zaloAccounts;
  const badge = account ? accountBadge(account) : null;

  const pickAccount = (accountId: string | null) => {
    if (!accountId || accountId === settings.accountId) return;
    // Choosing an account the first time means you want to use it: turn it on right away
    void save(settings.accountId ? { accountId } : { accountId, enabled: true });
  };

  const toggleType = (type: ErpNotificationType, on: boolean) => {
    const types = on ? [...settings.types, type] : settings.types.filter(item => item !== type);
    void save({ types });
  };

  return (
    <div className="space-y-6">
      <SettingsSection
        title={tr('Thông báo qua Zalo')}
        description={tr('Gửi kèm thông báo công việc vào Zalo nhân viên.')}
        action={savedNote ? <span className="text-13 text-muted-foreground" role="status">{tr('Đã lưu')}</span> : undefined}
        footer={trx('Gửi lần lượt, cách nhau {{min}} - {{max}} giây. Mỗi người tối đa {{dailyCap}} tin/ngày.', { min: gapSeconds.min, max: gapSeconds.max, dailyCap })}
      >
        <SettingsRow
          title={tr('Bật thông báo qua Zalo')}
          description={settings.accountId ? undefined : tr('Chọn tài khoản để bật.')}
          control={(
            <Switch
              checked={settings.enabled}
              disabled={saving || !settings.accountId}
              onCheckedChange={(enabled) => { void save({ enabled }); }}
              aria-label={tr('Bật thông báo qua Zalo')}
            />
          )}
        />
        <SettingsRow title={tr('Tài khoản gửi')} description={!zaloAccounts.length ? tr('Chưa có tài khoản Zalo nào trong app.') : undefined}>
          <div className="flex flex-wrap items-center gap-2">
            <AccountSelect
              accounts={pickerAccounts}
              value={settings.accountId || null}
              onChange={pickAccount}
              placeholder={tr('Chọn tài khoản Zalo')}
              disabled={saving}
              triggerClassName="w-72 max-w-full"
              aria-label={tr('Tài khoản Zalo gửi')}
            />
            {badge && <Badge variant={badge.variant} size="sm" dot>{badge.text}</Badge>}
          </div>
        </SettingsRow>
        <SettingsRow title={tr('Gửi khi có')}>
          {/* By column: tasks on the left, calendar / leave / notes on the right */}
          <div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-flow-col sm:grid-cols-2 sm:grid-rows-4">
            {ERP_ZALO_NOTIFY_TYPES.map(option => (
              <Checkbox
                key={option.type}
                checked={settings.types.includes(option.type)}
                onCheckedChange={(on) => toggleType(option.type, on)}
                disabled={saving}
                label={option.label}
                description={option.hint}
              />
            ))}
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        title={trx('Người nhận <0>(SĐT trong Nhân sự)</0>', { 0: <span className="font-normal text-muted-foreground" /> })}
        action={<Button size="sm" variant="ghost" leftIcon={<RefreshIcon className="size-3.5" />} onClick={() => { void load(); }}>{tr('Làm mới')}</Button>}
        footer={tr('Nên kết bạn Zalo giữa nhân viên và tài khoản gửi để tin không bị chặn.')}
        flush
        bodyClassName="divide-y divide-border/60"
      >
        {recipients.length ? recipients.map(recipient => (
          <RecipientRow
            key={recipient.employeeId}
            recipient={recipient}
            canTest={!!settings.accountId && !testingId}
            testing={testingId === recipient.employeeId}
            onTest={() => { void sendTest(recipient); }}
            onSavePhone={(phone) => savePhone(recipient.employeeId, phone)}
          />
        )) : (
          <EmptyState compact icon={<UsersIcon className="size-6" />} title={tr('Chưa có nhân viên.')} />
        )}
      </SettingsSection>

      {(recent.length > 0 || pending > 0) && (
        <SettingsSection
          title={tr('Gửi gần đây')}
          description={pending > 0 ? trx('{{pending}} tin đang chờ', { pending }) : undefined}
          flush
        >
          {recent.length > 0 && (
            <div className="max-h-64 divide-y divide-border/60 overflow-auto">
              {recent.map((entry, index) => (
                <div key={`${entry.at}-${entry.employeeId}-${index}`} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3 text-13">
                  <span className="w-24 shrink-0 tabular-nums text-muted-foreground">{erpWhenText(entry.at, false, Date.now())}</span>
                  <span className="min-w-0 flex-1">
                    <span className="text-foreground">{entry.name}</span>
                    <span className="text-muted-foreground"> · {entry.title}</span>
                    {entry.error && <span className={`block ${entry.skipped ? 'text-muted-foreground' : 'text-destructive'}`}>{entry.error}</span>}
                  </span>
                  <Badge size="sm" variant={entry.ok ? 'success' : entry.skipped ? 'default' : 'destructive'}>
                    {entry.ok ? (entry.test ? tr('Đã gửi thử') : tr('Đã gửi')) : entry.skipped ? tr('Bỏ qua') : tr('Lỗi')}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </SettingsSection>
      )}
    </div>
  );
}

/** One recipient: name, phone number (add / edit in place), Zalo lookup status, last send time, "Gửi thử" (Send test). */
function RecipientRow({ recipient, canTest, testing, onTest, onSavePhone }: {
  recipient: ErpZaloRecipient;
  canTest: boolean;
  testing: boolean;
  onTest: () => void;
  onSavePhone: (phone: string) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [phone, setPhone] = useState(recipient.phone);
  const [error, setError] = useState('');
  const [savingPhone, setSavingPhone] = useState(false);
  const hasPhone = !!zaloPhoneDigits(recipient.phone);
  const inputId = `erp-zalo-phone-${recipient.employeeId}`;

  const startEdit = () => { setPhone(recipient.phone); setError(''); setEditing(true); };
  const validate = () => (phone.trim() && !zaloPhoneDigits(phone) ? tr('Số điện thoại chưa đúng.') : '');
  const submit = async () => {
    const message = validate();
    setError(message);
    if (message) { document.getElementById(inputId)?.focus(); return; }
    if (phone.trim() === recipient.phone) { setEditing(false); return; }
    setSavingPhone(true);
    const ok = await onSavePhone(phone);
    setSavingPhone(false);
    if (ok) setEditing(false);
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-56">
        <p className="truncate text-sm font-medium text-foreground">{recipient.name}</p>
        {editing ? (
          <div className="mt-2 flex flex-wrap items-start gap-2">
            <FormField label="" error={error} htmlFor={inputId} className="w-48 max-w-full">
              <Input
                id={inputId}
                controlSize="sm"
                invalid={!!error}
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                onBlur={() => setError(validate())}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void submit();
                  if (event.key === 'Escape') setEditing(false);
                }}
                placeholder={tr('Số điện thoại')}
                aria-label={tr('Số điện thoại')}
                inputMode="tel"
                autoFocus
              />
            </FormField>
            <Button size="sm" variant="secondary" onClick={() => setEditing(false)}>{tr('Huỷ')}</Button>
            <Button size="sm" loading={savingPhone} onClick={() => { void submit(); }}>{tr('Lưu')}</Button>
          </div>
        ) : (
          <p className="text-13 text-muted-foreground">
            {recipient.phone || tr('Chưa có SĐT')}
            {' · '}
            <button type="button" className="text-primary hover:underline" onClick={startEdit}>
              {recipient.phone ? tr('Sửa') : tr('Thêm SĐT')}
            </button>
            {recipient.last && (
              recipient.last.ok
                ? <> {trx('· Gửi lúc {{v1}}', { v1: erpWhenText(recipient.last.at, false, Date.now()) })}</>
                : <span className="text-destructive"> · {recipient.last.error || tr('Gửi lỗi')}</span>
            )}
          </p>
        )}
      </div>
      <Badge size="sm" variant={STATE_VARIANT[recipient.state]} dot>{ERP_ZALO_RECIPIENT_STATE_LABELS[recipient.state]}</Badge>
      <Button
        size="sm"
        variant="secondary"
        leftIcon={<SendIcon className="size-3.5" />}
        disabled={!hasPhone || !canTest}
        loading={testing}
        onClick={onTest}
        title={hasPhone ? undefined : tr('Thêm SĐT trước')}
      >
        {tr('Gửi thử')}
      </Button>
    </div>
  );
}
