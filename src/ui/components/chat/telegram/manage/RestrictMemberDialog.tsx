/**
 * Limits what one member of a supergroup may do: read only, or right by right, forever or until a date. Permissions nobody in the group
 * has stay in the list, locked.
 */
import React, { useEffect, useState } from 'react';
import {
  Button, Checkbox, DateInput, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, FormField, RadioGroup, Select,
} from '@/components/ui';
import { answered } from '@/hooks/telegram/usePagedList';
import {
  allTelegramPermissions, applyTelegramPermissionChange, isTelegramPermissionPublicLocked, TELEGRAM_RESTRICT_DURATIONS,
  telegramPermissionKeys, telegramPermissionLabel, telegramRestrictDurationLabel, telegramRestrictUntilError,
  type TelegramMemberPermissions, type TelegramPermissionKey, type TelegramRestrictedEntry,
} from '../../../../../shared/telegram/groupManage';
import { tr } from '../../../../../shared/i18n';
import { Notice } from '../quick/TelegramUi';
import { localDateTimeSeconds, localDateTimeValue } from '@/lib/telegram/manageSettings';
import { ManageFailed, ManageHint, ManageSkeleton, personName, type ReadyManageView } from './manageUi';
import { liftRestriction, notify, type ManagedPerson } from './memberActions';

/** The last choice of the period list: a date typed by hand. */
const ON_DATE = 'date';

export default function RestrictMemberDialog({ view, person, entry, onClose, onSaved }: {
  view: ReadyManageView;
  person: ManagedPerson;
  /** Known from the list of restricted members; missing = Telegram is asked what the person is now. */
  entry?: TelegramRestrictedEntry;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { accountId, chatId, api, manage: { facts } } = view;
  const keys = telegramPermissionKeys(facts.peerType);
  const [current, setCurrent] = useState<TelegramRestrictedEntry | null>(null);
  const [mode, setMode] = useState<'read' | 'custom'>('read');
  const [permissions, setPermissions] = useState<TelegramMemberPermissions>(() => allTelegramPermissions(true));
  const [period, setPeriod] = useState('0');
  const [date, setDate] = useState('');
  const [dateError, setDateError] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState<'' | 'save' | 'lift'>('');
  const [error, setError] = useState('');
  const name = personName(person);

  /** Off for everybody in the group: a restriction cannot give it back. */
  const offForAll = (key: TelegramPermissionKey) => (
    (!!facts.permissions && !facts.permissions[key]) || isTelegramPermissionPublicLocked(key, facts)
  );

  const show = (restricted: TelegramRestrictedEntry) => {
    setCurrent(restricted);
    setPermissions(restricted.permissions);
    setMode(keys.some((key) => restricted.permissions[key] && !offForAll(key)) ? 'custom' : 'read');
    setPeriod(restricted.untilDate ? ON_DATE : '0');
    setDate(restricted.untilDate ? localDateTimeValue(restricted.untilDate) : '');
  };

  const load = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const { status } = answered(await api.getGroupMemberStatus({ accountId, chatId, userId: person.id }));
      if (status?.kind === 'restricted') show(status.restricted);
    } catch (err: any) {
      setLoadError(err?.message || tr('Không tải được quyền'));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (entry) {
      show(entry);
      setLoading(false);
    } else void load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** 0 = forever, null = the date is wrong (the message is under the field). */
  const readUntil = (): number | null => {
    const nowS = Math.floor(Date.now() / 1000);
    if (period !== ON_DATE) return Number(period) ? nowS + Number(period) : 0;
    const seconds = localDateTimeSeconds(date);
    const problem = seconds ? telegramRestrictUntilError(seconds, nowS) : tr('Chọn ngày giờ');
    setDateError(problem);
    return problem ? null : seconds;
  };

  const save = async () => {
    setError('');
    const chosen = mode === 'read' ? allTelegramPermissions(false) : permissions;
    if (keys.every((key) => chosen[key] || offForAll(key))) {
      setError(current ? tr('Người này không còn bị hạn chế gì. Bấm "Gỡ hạn chế" để bỏ.') : tr('Bỏ chọn ít nhất 1 quyền để hạn chế.'));
      return;
    }
    const untilDate = readUntil();
    if (untilDate === null) {
      document.getElementById('tg-restrict-date')?.focus();
      return;
    }
    setBusy('save');
    try {
      answered(await api.restrictMember({ accountId, chatId, userId: person.id, permissions: chosen, untilDate }));
      notify(current ? tr('Đã lưu hạn chế của {{name}}', { name }) : tr('Đã hạn chế {{name}}', { name }));
      onSaved();
    } catch (err: any) {
      setError(err?.message || tr('Không hạn chế được'));
      setBusy('');
    }
  };

  const lift = async () => {
    setBusy('lift');
    const done = await liftRestriction(view, person);
    setBusy('');
    if (done) onSaved();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} size="md" dirty={touched && !busy}>
      <DialogHeader>
        <DialogTitle className="min-w-0 break-words">{tr('Hạn chế {{name}}', { name })}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      {loading ? <DialogBody><ManageSkeleton rows={4} /></DialogBody>
        : loadError ? <DialogBody><ManageFailed error={loadError} onRetry={() => void load()} /></DialogBody>
          : (
            <>
              <DialogBody>
                <RadioGroup value={mode} onChange={(value) => { setTouched(true); setMode(value as 'read' | 'custom'); }}
                  options={[
                    { value: 'read', label: tr('Chỉ được đọc tin'), description: tr('Không gửi được gì vào nhóm') },
                    { value: 'custom', label: tr('Chọn từng quyền') },
                  ]} />
                {mode === 'custom' && (
                  <div role="group" aria-label={tr('Vẫn được phép')} className="flex flex-col">
                    <p className="mb-1 text-sm font-medium text-foreground">{tr('Vẫn được phép')}</p>
                    {keys.some(offForAll) && <ManageHint className="mb-1">{tr('Mục mờ đang tắt với mọi thành viên.')}</ManageHint>}
                    {keys.map((key) => (
                      <Checkbox key={key} label={telegramPermissionLabel(key)} checked={permissions[key] && !offForAll(key)} disabled={offForAll(key)}
                        onCheckedChange={(on) => {
                          setTouched(true);
                          setError('');
                          setPermissions(applyTelegramPermissionChange(permissions, { [key]: on }));
                        }} />
                    ))}
                  </div>
                )}
                <FormField label={tr('Trong bao lâu')}>
                  <Select value={period} searchable={false} aria-label={tr('Trong bao lâu')}
                    onChange={(event) => { setTouched(true); setPeriod(event.target.value); setDateError(''); }}>
                    {TELEGRAM_RESTRICT_DURATIONS.map((seconds) => <option key={seconds} value={String(seconds)}>{telegramRestrictDurationLabel(seconds)}</option>)}
                    <option value={ON_DATE}>{tr('Đến ngày giờ khác…')}</option>
                  </Select>
                </FormField>
                {period === ON_DATE && (
                  <FormField label={tr('Hạn chế đến')} htmlFor="tg-restrict-date" error={dateError}>
                    <DateInput id="tg-restrict-date" type="datetime-local" value={date}
                      onValueChange={(value) => { setTouched(true); setDate(value); setDateError(''); }} />
                  </FormField>
                )}
                {error && <Notice tone="error">{error}</Notice>}
              </DialogBody>
              <DialogFooter>
                {current && (
                  <Button variant="secondary" className="mr-auto" loading={busy === 'lift'} disabled={!!busy} onClick={() => void lift()}>
                    {tr('Gỡ hạn chế')}
                  </Button>
                )}
                <Button variant="secondary" onClick={onClose} disabled={busy === 'save'}>{tr('Huỷ')}</Button>
                <Button loading={busy === 'save'} disabled={!!busy} onClick={() => void save()}>{current ? tr('Lưu') : tr('Hạn chế')}</Button>
              </DialogFooter>
            </>
          )}
    </Dialog>
  );
}
