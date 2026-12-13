import React, { useEffect, useState } from 'react';
import type { CreateCalendarEventInput, ErpEventType } from '../../../../models/erp';
import { tr } from '../../../../shared/i18n';
import ReminderChips from '../shared/ReminderChips';
import {
  Button, Checkbox, DateInput, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, FormField, Input, Select, Textarea,
} from '@/components/ui';
import { EVENT_TYPES, eventTypeLabel, toLocalInput } from './calendarUtils';

interface Props {
  open: boolean;
  editing: boolean;
  seed: Partial<CreateCalendarEventInput>;
  onClose: () => void;
  onSubmit: (payload: CreateCalendarEventInput) => Promise<void> | void;
}

type Errors = { title?: string; start?: string; end?: string };

/** Create / edit event dialog. Validates on blur and on save; Save is never pre-disabled. */
export default function EventFormDialog({ open, editing, seed, onClose, onSubmit }: Props) {
  const [form, setForm] = useState<Partial<CreateCalendarEventInput>>({});
  const [hasEnd, setHasEnd] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm({ ...seed, description: seed.description ?? '', type: seed.type ?? 'meeting' });
    setHasEnd(!!seed.end_at && seed.end_at > (seed.start_at ?? 0));
    setErrors({});
    setSaving(false);
  }, [open, seed]);

  const validate = (f: Partial<CreateCalendarEventInput>, end: boolean): Errors => {
    const e: Errors = {};
    if (!f.title?.trim()) e.title = tr('Nhập tiêu đề sự kiện.');
    if (!f.start_at) e.start = tr('Chọn thời gian bắt đầu.');
    if (end) {
      if (!f.end_at) e.end = tr('Chọn thời gian kết thúc.');
      else if (f.start_at && f.end_at < f.start_at) e.end = tr('Kết thúc phải sau thời gian bắt đầu.');
    }
    return e;
  };

  const blurCheck = (key: keyof Errors) => {
    const next = validate(form, hasEnd);
    setErrors(prev => ({ ...prev, [key]: next[key] }));
  };

  const save = async () => {
    const next = validate(form, hasEnd);
    setErrors(next);
    const firstId = next.title ? 'erp-event-title' : next.start ? 'erp-event-start' : next.end ? 'erp-event-end' : '';
    if (firstId) { document.getElementById(firstId)?.focus(); return; }
    setSaving(true);
    try {
      await onSubmit({
        ...(form as CreateCalendarEventInput),
        title: form.title!.trim(),
        description: form.description?.trim() || undefined,
        location: form.location?.trim() || undefined,
        end_at: hasEnd ? form.end_at : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={o => { if (!o) onClose(); }}
      size="md"
      dirty={!!(form.title?.trim() || form.location?.trim() || form.description?.trim())}
    >
      <DialogHeader>
        <DialogTitle>{editing ? tr('Chỉnh sửa sự kiện') : tr('Tạo sự kiện mới')}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody className="space-y-[1.375rem]">
        <FormField label={tr('Tiêu đề')} htmlFor="erp-event-title" required error={errors.title}>
          <Input
            id="erp-event-title"
            invalid={!!errors.title}
            placeholder={tr('Tiêu đề sự kiện')}
            value={form.title ?? ''}
            onChange={e => setForm(v => ({ ...v, title: e.target.value }))}
            onBlur={() => blurCheck('title')}
          />
        </FormField>
        <FormField label={tr('Loại')} htmlFor="erp-event-type">
          <Select
            id="erp-event-type"
            value={form.type ?? 'meeting'}
            onChange={e => setForm(v => ({ ...v, type: e.target.value as ErpEventType }))}
          >
            {EVENT_TYPES.map(t => <option key={t} value={t}>{eventTypeLabel(t)}</option>)}
          </Select>
        </FormField>
        <FormField label={tr('Bắt đầu')} htmlFor="erp-event-start" required error={errors.start}>
          <DateInput
            id="erp-event-start"
            type="datetime-local"
            invalid={!!errors.start}
            value={toLocalInput(form.start_at)}
            onChange={e => setForm(v => ({ ...v, start_at: e.target.value ? new Date(e.target.value).getTime() : undefined }))}
            onBlur={() => blurCheck('start')}
          />
        </FormField>
        <Checkbox
          checked={hasEnd}
          onCheckedChange={checked => {
            setHasEnd(checked);
            if (!checked) { setForm(v => ({ ...v, end_at: undefined })); setErrors(p => ({ ...p, end: undefined })); }
          }}
          label={tr('Có thời gian / ngày kết thúc')}
        />
        {hasEnd && (
          <FormField label={tr('Kết thúc')} htmlFor="erp-event-end" error={errors.end}>
            <DateInput
              id="erp-event-end"
              type="datetime-local"
              invalid={!!errors.end}
              value={toLocalInput(form.end_at)}
              onChange={e => setForm(v => ({ ...v, end_at: e.target.value ? new Date(e.target.value).getTime() : undefined }))}
              onBlur={() => blurCheck('end')}
            />
          </FormField>
        )}
        <FormField label={tr('Địa điểm')} htmlFor="erp-event-location">
          <Input
            id="erp-event-location"
            placeholder={tr('Địa điểm (tuỳ chọn)')}
            value={form.location ?? ''}
            onChange={e => setForm(v => ({ ...v, location: e.target.value }))}
          />
        </FormField>
        <FormField label={tr('Ghi chú')} htmlFor="erp-event-desc">
          <Textarea
            id="erp-event-desc"
            placeholder={tr('Ghi chú thêm (tuỳ chọn)')}
            value={form.description ?? ''}
            onChange={e => setForm(v => ({ ...v, description: e.target.value }))}
            rows={3}
          />
        </FormField>
        <div>
          <label id="erp-event-reminders" className="mb-2 block text-13 text-muted-foreground">{tr('Nhắc trước')}</label>
          <ReminderChips
            labelledBy="erp-event-reminders"
            value={(form.reminders ?? []).map(r => r.minutes_before)}
            onChange={minutes => setForm(v => ({
              ...v,
              reminders: minutes.map(m => ({ minutes_before: m, channel: v.reminders?.find(r => r.minutes_before === m)?.channel ?? 'toast' })),
            }))}
          />
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>{tr('Huỷ')}</Button>
        <Button onClick={save} loading={saving}>{editing ? tr('Lưu') : tr('Tạo')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
