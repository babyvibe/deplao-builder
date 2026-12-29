/** A Page that is not in the list: by its inbox link or its id. Facebook is asked once whether this Messenger account may open it. */
import React, { useId, useRef, useState } from 'react';
import { Button, FormField, Input } from '@/components/ui';
import { fbpIpc, type FbpPageChoice } from '@/lib/facebookPage/fbpIpc';
import { tr } from '../../../../../shared/i18n';

export default function PageByLink({ hostAccountId, autoFocus, onFound }: {
  hostAccountId: string;
  /** The person asked for this field (it also shows by itself when the list is short of Pages). */
  autoFocus?: boolean;
  onFound: (page: FbpPageChoice) => void;
}) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();

  const find = async () => {
    if (asking) return;
    const input = value.trim();
    if (!input) {
      setError(tr('Dán link hộp thư hoặc mã Page vào đây'));
      inputRef.current?.focus();
      return;
    }
    setAsking(true);
    setError('');
    const res = await fbpIpc.checkPage({ hostAccountId, input }).catch((err: any) => ({ success: false as const, error: String(err?.message || '') }));
    setAsking(false);
    if ('page' in res) {
      setValue('');
      onFound(res.page);
    } else {
      setError(res.error || tr('Không mở được Page này'));
      inputRef.current?.focus();
    }
  };

  return (
    <FormField label={tr('Link hộp thư hoặc mã Page')} htmlFor={id} error={error}
      hint={tr('Mở hộp thư của Page trên business.facebook.com rồi chép link trên thanh địa chỉ.')}>
      <div className="flex gap-2">
        <Input id={id} ref={inputRef} value={value} autoFocus={autoFocus} spellCheck={false} autoComplete="off" wrapperClassName="min-w-0 flex-1"
          placeholder="https://business.facebook.com/latest/inbox/all?asset_id=…"
          onChange={(e) => { setValue(e.target.value); setError(''); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void find(); } }} />
        <Button variant="outline" onClick={() => void find()} loading={asking}>{tr('Tìm Page')}</Button>
      </div>
    </FormField>
  );
}
