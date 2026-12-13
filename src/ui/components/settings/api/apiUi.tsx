/**
 * apiUi.tsx - shared UI pieces for the Tools → Apps, API & Webhook page (the API section and the Apps section).
 * Only uses the color tokens of the UI system (bg-card, text-foreground, primary/success/warning/destructive…).
 */
import React, { useState } from 'react';
import { CheckIcon, CopyIcon, AlertIcon } from '@/components/common/icons';
import AccountMultiDropdown from '@/components/common/accounts/AccountMultiDropdown';
import { RadioGroup, Switch } from '@/components/ui';
import { Spinner } from '@/components/common/PageLoading';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { tr, appLocale } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

export function fmtTime(ts?: number | null): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString(appLocale(), { hour12: false });
}

export function fmtAgo(ts?: number | null, now = Date.now()): string {
  if (!ts) return tr('chưa dùng');
  const sec = Math.max(0, Math.round((now - ts) / 1000));
  if (sec < 60) return tr('vừa xong');
  const min = Math.round(sec / 60);
  if (min < 60) return tr('{{min}} phút trước', { min });
  const hours = Math.round(min / 60);
  if (hours < 48) return tr('{{hours}} giờ trước', { hours });
  return tr('{{v1}} ngày trước', { v1: Math.round(hours / 24) });
}

export const btn = {
  primary: 'px-3 py-1.5 text-xs whitespace-nowrap bg-primary hover:bg-primary-hover disabled:opacity-40 text-primary-foreground rounded-lg transition-colors',
  secondary: 'px-3 py-1.5 text-xs whitespace-nowrap bg-muted hover:bg-accent disabled:opacity-40 text-foreground rounded-lg transition-colors',
  danger: 'px-3 py-1.5 text-xs whitespace-nowrap bg-destructive hover:bg-destructive/90 disabled:opacity-40 text-destructive-foreground rounded-lg transition-colors',
  link: 'text-xs text-primary hover:text-primary-hover disabled:opacity-40 transition-colors',
};

export const inputCls = 'w-full bg-muted text-foreground text-xs rounded-lg px-2.5 py-1.5 border border-input focus:border-primary outline-none disabled:opacity-50';

export function Toggle({ checked, onChange, disabled, busy, title }: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  busy?: boolean;
  title?: string;
}) {
  return (
    <span className="inline-flex flex-shrink-0 items-center gap-2">
      {busy && <Spinner size={3} />}
      <Switch
        checked={checked}
        onCheckedChange={v => onChange(v)}
        disabled={disabled || busy}
        title={title}
      />
    </span>
  );
}

export function Section({ title, icon, right, children }: {
  title: React.ReactNode;
  icon?: React.ReactNode;
  right?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="bg-card rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-foreground flex items-center gap-2">{icon}{title}</p>
        {right}
      </div>
      {children}
    </div>
  );
}

export function CopyField({ value, label, secret }: { value: string; label?: string; secret?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked */ }
  };
  return (
    <div className="bg-muted rounded-lg px-3 py-2">
      {label && <p className="text-11 text-muted-foreground mb-0.5">{label}</p>}
      <div className="flex items-center gap-2">
        <code className={`flex-1 text-xs break-all select-all font-mono ${secret ? 'text-warning' : 'text-success'}`}>{value}</code>
        <button type="button" onClick={copy} className="text-primary hover:text-primary-hover flex-shrink-0" title={tr('Copy')}>
          {copied ? <CheckIcon className="w-4 h-4" /> : <CopyIcon className="w-4 h-4" />}
        </button>
      </div>
    </div>
  );
}

type Tone = 'gray' | 'green' | 'red' | 'yellow' | 'blue';

const TONE: Record<Tone, string> = {
  gray: 'bg-muted text-muted-foreground',
  green: 'bg-success/15 text-success',
  red: 'bg-destructive/15 text-destructive',
  yellow: 'bg-warning/15 text-warning',
  blue: 'bg-primary/15 text-primary',
};

export function Badge({ tone = 'gray', children, title }: { tone?: Tone; children: React.ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center h-5 px-1.5 rounded-md text-11 font-semibold whitespace-nowrap ${TONE[tone]}`}>
      {children}
    </span>
  );
}

export function httpTone(status?: number | null): Tone {
  if (!status) return 'red';
  if (status < 300) return 'green';
  if (status < 500) return 'yellow';
  return 'red';
}

export function ErrorBox({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <div className="bg-destructive/10 border border-destructive/30 rounded-lg px-3 py-2">
      <p className="text-xs text-destructive"><AlertIcon className="w-4 h-4 inline" /> {message}</p>
    </div>
  );
}

/** Box that shows a secret (API key / webhook secret) exactly once. */
export function OneTimeSecret({ title, value, onDone }: { title: string; value: string; onDone: () => void }) {
  return (
    <div className="rounded-xl border border-warning/40 bg-warning/10 p-4 space-y-2">
      <p className="text-sm font-semibold text-warning">{title}</p>
      <p className="text-xs text-muted-foreground">{trx('Chỉ hiện <0>một lần</0>. Copy và lưu vào nơi an toàn (biến môi trường, trình quản lý mật khẩu). Mất thì tạo cái mới.', { 0: <strong /> })}</p>
      <CopyField value={value} secret />
      <div className="flex justify-end">
        <button type="button" className={`press ${btn.primary}`} onClick={onDone}>{tr('Tôi đã lưu')}</button>
      </div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-foreground/80">{label}</span>
      {children}
      {hint && <span className="block text-11 text-subtle-foreground leading-relaxed">{hint}</span>}
    </label>
  );
}

/** Account list to pick permissions for (key, webhook): all accounts, or the ones chosen in AccountMultiDropdown. */
export function AccountPicker({ accounts, value, onChange }: {
  accounts: AccountInfo[];
  /** null = all accounts */
  value: string[] | null;
  onChange: (next: string[] | null) => void;
}) {
  const all = value === null;
  return (
    <div className="space-y-2">
      <RadioGroup
        orientation="horizontal"
        value={all ? 'all' : 'selected'}
        onChange={mode => onChange(mode === 'all' ? null : value || [])}
        options={[
          { value: 'all', label: tr('Tất cả tài khoản') },
          { value: 'selected', label: tr('Chỉ tài khoản được chọn') },
        ]}
      />
      {!all && (
        <AccountMultiDropdown
          accounts={accounts}
          selectedIds={value || []}
          onChange={ids => onChange(ids)}
          fullWidth
          allLabel={tr('Tất cả tài khoản')}
        />
      )}
    </div>
  );
}
