/**
 * WaPairPanel: pairing code step. Phone number (international, default +84) → 8-character code to type on the phone.
 */
import { useRef, useState } from 'react';
import { Button, FormField, Input } from '@/components/ui';
import { tr } from '../../../../../shared/i18n';
import WaSteps from './WaSteps';
import type { WaLoginState } from './useWaLogin';

/** "+84" + "090 123 4567" → "+84901234567"; a number typed with its own "+" wins over the country code field. */
export function buildInternationalPhone(country: string, local: string): string {
  const localTrim = local.trim();
  if (localTrim.startsWith('+')) return `+${localTrim.replace(/\D/g, '')}`;
  const cc = country.replace(/\D/g, '');
  const digits = localTrim.replace(/\D/g, '').replace(/^0+/, '');
  return `+${cc}${digits}`;
}

export function isValidInternationalPhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

/** "ABCD1234" → "ABCD-1234" (a code that already has a dash stays as is). */
export function formatPairCode(code: string): string {
  return /^[A-Za-z0-9]{8}$/.test(code) ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

export default function WaPairPanel({ state, onSubmit }: { state: WaLoginState; onSubmit: (phone: string) => void }) {
  const [country, setCountry] = useState('+84');
  const [local, setLocal] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const localRef = useRef<HTMLInputElement>(null);
  const starting = state.phase === 'starting';
  const hasCode = state.phase === 'code' && !!state.pairCode;

  const submit = () => {
    const phone = buildInternationalPhone(country, local);
    if (!isValidInternationalPhone(phone)) {
      setError(tr('Số điện thoại không hợp lệ'));
      localRef.current?.focus();
      return;
    }
    setError('');
    onSubmit(phone);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(state.pairCode.replace(/-/g, ''));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard blocked: the code stays visible */ }
  };

  if (hasCode) {
    return (
      <div className="flex flex-col items-center gap-5">
        <p className="text-sm text-muted-foreground">{tr('Nhập mã này trên điện thoại')}</p>
        <div className="flex items-center gap-3">
          <span className="text-3xl font-mono font-semibold tracking-widest tabular-nums select-all" data-testid="wa-pair-code">
            {formatPairCode(state.pairCode)}
          </span>
          <Button variant="secondary" size="sm" onClick={copy}>{copied ? tr('Đã chép') : tr('Chép')}</Button>
        </div>
        <WaSteps steps={[
          tr('Mở WhatsApp trên điện thoại'),
          tr('Vào Cài đặt → Thiết bị liên kết'),
          tr('Chọn Liên kết thiết bị, rồi Liên kết bằng số điện thoại'),
          tr('Nhập mã 8 ký tự ở trên'),
        ]} />
      </div>
    );
  }

  return (
    <form className="flex flex-col gap-[1.375rem]" onSubmit={(e) => { e.preventDefault(); submit(); }} noValidate>
      <FormField label={tr('Số điện thoại WhatsApp')} htmlFor="wa-login-phone" error={error || undefined} hint={tr('Số đang dùng WhatsApp, kèm mã quốc gia')}>
        <div className="flex gap-2">
          <Input
            aria-label={tr('Mã quốc gia')}
            name="wa-country"
            inputMode="tel"
            autoComplete="off"
            spellCheck={false}
            value={country}
            onChange={(e) => setCountry(e.target.value)}
            className="w-24 shrink-0"
          />
          <Input
            id="wa-login-phone"
            ref={localRef}
            name="wa-phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            spellCheck={false}
            placeholder="901 234 567"
            value={local}
            onChange={(e) => { setLocal(e.target.value); if (error) setError(''); }}
            className="min-w-0 flex-1"
          />
        </div>
      </FormField>
      <Button type="submit" loading={starting}>{tr('Lấy mã ghép nối')}</Button>
    </form>
  );
}
