/**
 * Phone number, birthday and gender of a customer in the info panel, edited in place and saved one at a time (lib/chat/info/personDetails).
 * Give it a key per conversation: what is being typed for one customer must never be saved for the next one opened.
 */
import React, { useEffect, useRef, useState } from 'react';
import { GiftIcon, MarsIcon, PhoneIcon, UserIcon, VenusIcon } from '@/components/common/icons';
import { DateInput, Input } from '@/components/ui';
import { todayIso } from '@/components/ui/date-input-utils';
import { birthdayFromField, birthdayToField, savePersonField } from '@/lib/chat/info/personDetails';
import { useAppStore } from '@/store/app/appStore';
import type { ContactItem } from '@/store/chat/chatStore';
import type { PersonField } from '../../../../shared/crm/personDetails';
import { tr } from '../../../../shared/i18n';

interface RowProps {
  accountId: string;
  threadId: string;
  contact?: ContactItem;
}

export default function PersonDetails(props: RowProps) {
  return (
    <div className="border-b border-border divide-y divide-border/50">
      <PhoneRow {...props} />
      <BirthdayRow {...props} />
      <GenderRow {...props} />
    </div>
  );
}

/** Saves one field and says how it went. false = not saved (or the save before is still under way): the row stays open with what was typed. */
function useSaveField({ accountId, threadId }: RowProps) {
  const showNotification = useAppStore((s) => s.showNotification);
  const saving = useRef(false);
  return async (field: PersonField, value: string | number | null, done: string): Promise<boolean> => {
    if (saving.current) return false;
    saving.current = true;
    const problem = await savePersonField(accountId, threadId, field, value);
    saving.current = false;
    showNotification(problem || done, problem ? 'error' : 'success');
    return !problem;
  };
}

function PhoneRow(props: RowProps) {
  const phone = props.contact?.phone || '';
  const save = useSaveField(props);
  /** null = not being edited */
  const [typed, setTyped] = useState<string | null>(null);
  const submit = async () => {
    if (await save('phone', (typed || '').trim(), tr('Đã cập nhật số điện thoại'))) setTyped(null);
  };
  const cancel = () => setTyped(null);

  return (
    <DetailRow
      icon={<PhoneIcon className="w-4 h-4" />}
      label={tr('Số điện thoại')}
      value={phone}
      placeholder={tr('Thêm số điện thoại')}
      onEdit={() => setTyped(phone)}
      onSave={submit}
      onCancel={cancel}
      editor={typed !== null && (
        <Input controlSize="sm" value={typed} onChange={(e) => setTyped(e.target.value)} className="flex-1 w-24"
          placeholder={tr('Thêm số điện thoại')} aria-label={tr('Số điện thoại')} autoFocus
          onKeyDown={(e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') cancel(); }} />
      )}
    />
  );
}

function BirthdayRow(props: RowProps) {
  const showNotification = useAppStore((s) => s.showNotification);
  const save = useSaveField(props);
  /** YYYY-MM-DD, as the date field wants it; null = not being edited */
  const [picked, setPicked] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const submit = async () => {
    if (!field.current) return;
    // What the field shows is saved: a typed date only reaches `picked` when the field is left
    const birthday = birthdayFromField(field.current.value);
    if (birthday === undefined) {
      showNotification(tr('Ngày sinh không hợp lệ'), 'error');
      return;
    }
    if (await save('birthday', birthday, tr('Đã cập nhật ngày sinh'))) setPicked(null);
  };
  const cancel = () => setPicked(null);

  return (
    <DetailRow
      icon={<GiftIcon className="w-4 h-4" />}
      label={tr('Sinh nhật')}
      value={props.contact?.birthday || ''}
      placeholder={tr('Chọn ngày')}
      onEdit={() => setPicked(birthdayToField(props.contact?.birthday))}
      onSave={submit}
      onCancel={cancel}
      editor={picked !== null && (
        <DateInput ref={field} controlSize="sm" value={picked} onValueChange={setPicked} max={todayIso()} className="flex-1 w-28 px-2"
          aria-label={tr('Sinh nhật')} autoFocus
          // The field takes Enter first: it may be choosing a day in the open calendar
          onKeyDown={(e) => { if (e.key === 'Enter') setTimeout(submit); if (e.key === 'Escape') cancel(); }} />
      )}
    />
  );
}

function GenderRow(props: RowProps) {
  const gender = props.contact?.gender ?? null;
  const save = useSaveField(props);
  const [choosing, setChoosing] = useState(false);
  const choose = (next: number | null) => {
    setChoosing(false);
    const label = next === 0 ? tr('Nam') : next === 1 ? tr('Nữ') : tr('chưa xác định');
    save('gender', next, tr('Đã đặt giới tính: {{label}}', { label }));
  };

  return (
    <div className="relative">
      <DetailRow
        icon={<UserIcon className="w-4 h-4" />}
        label={tr('Giới tính')}
        value={gender === 0 ? tr('Nam') : gender === 1 ? tr('Nữ') : ''}
        valueIcon={gender === 0 ? <MarsIcon className={GENDER_ICON} /> : gender === 1 ? <VenusIcon className={GENDER_ICON} /> : null}
        placeholder={tr('Chọn giới tính')}
        onEdit={() => setChoosing(true)}
        choice
      />
      {choosing && <GenderPickerPopup current={gender} onSelect={choose} onClose={() => setChoosing(false)} />}
    </div>
  );
}

const GENDER_ICON = 'size-3.5 inline-block align-[-0.125em] mr-1';

function DetailRow({ icon, label, value, valueIcon, placeholder, editor, choice, onEdit, onSave, onCancel }: {
  icon: React.ReactNode; label: string; value: string; valueIcon?: React.ReactNode; placeholder: string;
  /** The field, while the row is being edited. */
  editor?: React.ReactNode;
  /** Chosen from a small menu instead of being typed. */
  choice?: boolean;
  onEdit: () => void; onSave?: () => void; onCancel?: () => void;
}) {
  return (
    <div className="flex items-center justify-between px-4 py-2.5 hover:bg-muted/20 transition-colors min-h-11">
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <span className="text-base flex-shrink-0 leading-none">{icon}</span>
        <div className="min-w-0 flex-1">
          <p className="text-10 text-muted-foreground font-medium uppercase tracking-[0.08em]">{label}</p>
          {editor ? (
            <div className="flex items-center gap-1 mt-1">
              {editor}
              <button onClick={onSave}
                className="px-2 py-1 text-xs font-medium text-green-400 hover:text-green-300 bg-muted/50 hover:bg-muted rounded-lg transition-colors flex-shrink-0 press">
                {tr('Lưu')}
              </button>
              <button onClick={onCancel} aria-label={tr('Huỷ')}
                className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground bg-muted/50 hover:bg-muted rounded-lg transition-colors flex-shrink-0 press">
                ✕
              </button>
            </div>
          ) : (
            <button onClick={onEdit} className="text-left mt-0.5 block w-full" title={choice ? tr('Nhấn để chọn') : tr('Nhấn để sửa')}>
              {value ? (
                <span className={`pv-name text-sm ${choice ? 'text-blue-400 hover:text-blue-300 cursor-pointer' : 'text-foreground'}`}>
                  {valueIcon}
                  {value}
                </span>
              ) : (
                <span className="text-sm text-muted-foreground italic">{placeholder}</span>
              )}
            </button>
          )}
        </div>
      </div>
      {!editor && !choice && (
        <button onClick={onEdit} className="text-muted-foreground hover:text-foreground/80 transition-colors flex-shrink-0 ml-2" title={tr('Sửa')}>
          <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
          </svg>
        </button>
      )}
    </div>
  );
}

function GenderPickerPopup({ current, onSelect, onClose }: {
  current: number | null;
  onSelect: (g: number | null) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', h);
      document.addEventListener('keydown', k);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', h);
      document.removeEventListener('keydown', k);
    };
  }, [onClose]);

  const OPTIONS = [
    { value: null, label: tr('Không xác định') },
    { value: 0, label: tr('Nam') },
    { value: 1, label: tr('Nữ') },
  ];

  return (
    <div ref={ref}
      className="absolute left-12 bottom-0 bg-card border border-border rounded-xl shadow-2xl z-50 w-44 py-1"
    >
      {OPTIONS.map(opt => (
        <button key={String(opt.value)} onClick={() => onSelect(opt.value)}
          className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted ${
            current === opt.value ? 'bg-blue-600/20 text-blue-400' : 'text-foreground'
          }`}
        >
          <span className="text-sm flex-1">{opt.label}</span>
          {current === opt.value && <span className="text-blue-400 text-xs">✓</span>}
        </button>
      ))}
    </div>
  );
}
