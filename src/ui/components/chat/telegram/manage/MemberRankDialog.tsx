/** The short label next to a person's name in a group (an admin's title is the same field on Telegram). */
import React, { useEffect, useRef, useState } from 'react';
import {
  Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, FormField, Input,
} from '@/components/ui';
import { answered } from '@/hooks/telegram/usePagedList';
import type { TelegramManageView } from '@/hooks/telegram/useTelegramManage';
import { TELEGRAM_RANK_MAX, telegramRankError } from '../../../../../shared/telegram/groupManage';
import { tr, trc } from '../../../../../shared/i18n';
import { Notice } from '../quick/TelegramUi';
import { LimitHint, personName } from './manageUi';
import { notify, type ManagedPerson } from './memberActions';

export default function MemberRankDialog({ view, person, rank: knownRank, onClose, onSaved }: {
  view: TelegramManageView;
  person: ManagedPerson;
  /** Missing = Telegram is asked for the label the person has now. */
  rank?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { accountId, chatId, api } = view;
  const [rank, setRank] = useState(knownRank ?? '');
  const [rankError, setRankError] = useState('');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const touchedRef = useRef(false);
  const name = personName(person);

  useEffect(() => {
    if (knownRank !== undefined) return;
    void api.getGroupMemberStatus({ accountId, chatId, userId: person.id }).then((res) => {
      const status = res?.status;
      const now = status?.kind === 'member' ? status.rank : status?.kind === 'admin' || status?.kind === 'creator' ? status.admin.rank : '';
      // Typed something meanwhile: that stays
      if (now && !touchedRef.current) setRank(now);
    }).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    const problem = telegramRankError(rank);
    setRankError(problem);
    if (problem) {
      inputRef.current?.focus();
      return;
    }
    setSaving(true);
    setError('');
    try {
      answered(await api.setMemberRank({ accountId, chatId, userId: person.id, rank: rank.trim() }));
      notify(rank.trim() ? tr('Đã đặt nhãn cho {{name}}', { name }) : tr('Đã bỏ nhãn của {{name}}', { name }));
      onSaved();
    } catch (err: any) {
      setError(err?.message || tr('Không lưu được nhãn'));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} size="sm" dirty={touched && !saving}>
      <DialogHeader>
        <DialogTitle className="min-w-0 break-words">{tr('Nhãn của {{name}}', { name })}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        <FormField label={trc('thành viên nhóm', 'Nhãn')} htmlFor="tg-member-rank" error={rankError}
          hint={<LimitHint text={tr('Hiện cạnh tên trong nhóm, ví dụ "Khách VIP". Để trống để bỏ nhãn.')} length={rank.length} limit={TELEGRAM_RANK_MAX} />}>
          <Input id="tg-member-rank" ref={inputRef} autoFocus value={rank} invalid={rank.length > TELEGRAM_RANK_MAX} autoComplete="off"
            onChange={(event) => { touchedRef.current = true; setTouched(true); setRank(event.target.value); setRankError(''); }}
            onBlur={() => setRankError(telegramRankError(rank))}
            onKeyDown={(event) => { if (event.key === 'Enter') void save(); }} />
        </FormField>
        {error && <Notice tone="error">{error}</Notice>}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose} disabled={saving}>{tr('Huỷ')}</Button>
        <Button loading={saving} onClick={() => void save()}>{tr('Lưu')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
