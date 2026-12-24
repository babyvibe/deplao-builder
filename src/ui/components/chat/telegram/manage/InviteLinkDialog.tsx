/** Creates an invite link, or changes one: its name, approval, end date, how many people may use it. The main link only has a name. */
import React, { useRef, useState } from 'react';
import {
  Button, Checkbox, DateInput, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, FormField, Input, NumberInput, Select,
} from '@/components/ui';
import { answered } from '@/hooks/telegram/usePagedList';
import { localDateTimeSeconds, localDateTimeValue } from '@/lib/telegram/manageSettings';
import {
  TELEGRAM_INVITE_EXPIRE_OPTIONS, TELEGRAM_INVITE_TITLE_MAX, TELEGRAM_INVITE_USAGE_OPTIONS,
  telegramInviteDraftError, telegramInviteExpireLabel, telegramInviteUsageLabel,
  type TelegramInviteLink,
} from '../../../../../shared/telegram/groupManage';
import { tr } from '../../../../../shared/i18n';
import { Notice } from '../quick/TelegramUi';
import { LimitHint, type ReadyManageView } from './manageUi';
import { notify } from './memberActions';

/** Last choice of a list: the value is typed in the field under it. */
const OTHER = 'other';

export default function InviteLinkDialog({ view, link, onClose, onSaved }: {
  view: ReadyManageView;
  /** Missing = a new link. */
  link?: TelegramInviteLink;
  onClose: () => void;
  onSaved: (link: TelegramInviteLink) => void;
}) {
  const { accountId, chatId, api, manage: { facts } } = view;
  const [title, setTitle] = useState(link?.title ?? '');
  const [requestNeeded, setRequestNeeded] = useState(!!link?.requestNeeded);
  const [expire, setExpire] = useState(link?.expireDate ? OTHER : '0');
  const [date, setDate] = useState(link?.expireDate ? localDateTimeValue(link.expireDate) : '');
  const knownLimit = (TELEGRAM_INVITE_USAGE_OPTIONS as readonly number[]).includes(link?.usageLimit ?? 0);
  const [usage, setUsage] = useState(knownLimit ? String(link?.usageLimit ?? 0) : OTHER);
  const [usageDigits, setUsageDigits] = useState(knownLimit ? '' : String(link?.usageLimit ?? ''));
  const [problem, setProblem] = useState<ReturnType<typeof telegramInviteDraftError>>(null);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const titleRef = useRef<HTMLInputElement>(null);
  const onlyName = !!link?.permanent;
  const errorOf = (field: 'title' | 'expireDate' | 'usageLimit') => (problem?.field === field ? problem.error : '');
  const edit = (apply: () => void) => {
    setTouched(true);
    setProblem(null);
    apply();
  };

  const save = async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const draft = {
      title: title.trim(),
      expireDate: expire === OTHER ? localDateTimeSeconds(date) || NaN : Number(expire) ? nowS + Number(expire) : 0,
      usageLimit: usage === OTHER ? Number(usageDigits) || NaN : Number(usage),
      requestNeeded,
    };
    const checked = telegramInviteDraftError(onlyName ? { ...draft, expireDate: 0, usageLimit: 0 } : draft, nowS);
    // An empty date is not "never": that is the first choice of the list
    const noDate = !onlyName && Number.isNaN(draft.expireDate) && checked?.field !== 'title';
    const found = noDate ? { field: 'expireDate' as const, error: tr('Chọn ngày giờ') } : checked;
    setProblem(found);
    if (found) {
      if (found.field === 'title') titleRef.current?.focus();
      else document.getElementById(found.field === 'expireDate' ? 'tg-link-date' : 'tg-link-usage')?.focus();
      return;
    }
    setSaving(true);
    setError('');
    try {
      const res = answered(await api.saveInviteLink!({
        accountId, chatId, draft: { ...draft, usageLimit: requestNeeded ? 0 : draft.usageLimit }, ...(link ? { link: link.link, permanent: link.permanent } : {}),
      }));
      notify(link ? tr('Đã lưu link mời') : tr('Đã tạo link mời'));
      onSaved(res.link!);
    } catch (err: any) {
      setError(err?.message || tr('Không lưu được link mời'));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} size="md" dirty={touched && !saving}>
      <DialogHeader>
        <DialogTitle>{link ? tr('Sửa link mời') : tr('Tạo link mời')}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        <FormField label={tr('Tên link')} htmlFor="tg-link-title" error={errorOf('title')} 
          hint={<LimitHint text={tr('Không bắt buộc. Chỉ quản trị viên thấy, để biết link này gửi cho ai.')} length={title.length} limit={TELEGRAM_INVITE_TITLE_MAX} />}>
          <Input id="tg-link-title" ref={titleRef} autoFocus value={title} invalid={title.length > TELEGRAM_INVITE_TITLE_MAX} autoComplete="off" placeholder={tr('Khách sỉ miền Nam')}
            onChange={(event) => edit(() => setTitle(event.target.value))}
            onKeyDown={(event) => { if (event.key === 'Enter') void save(); }} />
        </FormField>
        {!onlyName && (
          <>
            {!facts.isPublic && (
              <Checkbox checked={requestNeeded} onCheckedChange={(on) => edit(() => setRequestNeeded(on))} label={tr('Phải chờ duyệt')}
                description={tr('Ai bấm link phải chờ quản trị viên đồng ý mới vào được')} />
            )}
            <FormField label={tr('Link hết hạn')}>
              <Select value={expire} searchable={false} aria-label={tr('Link hết hạn')} onChange={(event) => edit(() => setExpire(event.target.value))}>
                {TELEGRAM_INVITE_EXPIRE_OPTIONS.map((seconds) => (
                  <option key={seconds} value={String(seconds)}>{seconds ? tr('Sau {{time}}', { time: telegramInviteExpireLabel(seconds) }) : telegramInviteExpireLabel(0)}</option>
                ))}
                <option value={OTHER}>{tr('Chọn ngày giờ…')}</option>
              </Select>
            </FormField>
            {expire === OTHER && (
              <FormField label={tr('Hết hạn lúc')} htmlFor="tg-link-date" error={errorOf('expireDate')}>
                <DateInput id="tg-link-date" type="datetime-local" value={date} onValueChange={(value) => edit(() => setDate(value))} />
              </FormField>
            )}
            {!requestNeeded && (
              <FormField label={tr('Số người vào được')} hint={usage === '1' ? tr('Có người vào rồi thì link hết tác dụng') : undefined}>
                <Select value={usage} searchable={false} aria-label={tr('Số người vào được')} onChange={(event) => edit(() => setUsage(event.target.value))}>
                  {TELEGRAM_INVITE_USAGE_OPTIONS.map((limit) => <option key={limit} value={String(limit)}>{telegramInviteUsageLabel(limit)}</option>)}
                  <option value={OTHER}>{tr('Số khác…')}</option>
                </Select>
              </FormField>
            )}
            {!requestNeeded && usage === OTHER && (
              <FormField label={tr('Tối đa')} htmlFor="tg-link-usage" error={errorOf('usageLimit')}>
                <NumberInput id="tg-link-usage" value={usageDigits} onChange={(digits) => edit(() => setUsageDigits(digits))} maxDigits={5} suffix={tr('người')} className="pr-16" />
              </FormField>
            )}
          </>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose} disabled={saving}>{tr('Huỷ')}</Button>
        <Button loading={saving} onClick={() => void save()}>{link ? tr('Lưu') : tr('Tạo link')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
