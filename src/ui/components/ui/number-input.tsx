/**
 * Digit-only input that shows the number grouped by appLocale (vi: 5000 → 5.000).
 * The state stays a plain digit string, so every parse sees the raw number.
 */
import React from 'react';
import { cn } from '@/lib/cn';
import { appLocale } from '../../../shared/i18n/runtime';
import { Input, type ControlSize } from './input';

/** Digits of a value: '5.000 đ' → '5000'. Always call this before Number() on user input. */
export function digitsOf(value: unknown): string {
  return String(value ?? '').replace(/[^\d]/g, '');
}

export interface NumberInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'inputMode'> {
  /** Digit string (no separators). */
  value: string;
  /** Called with the digit string, separators already removed. */
  onChange: (digits: string) => void;
  /** Digit cap; money fits in 15 digits. */
  maxDigits?: number;
  /** Control height, same as `Input`. Default `md` (40px). */
  controlSize?: ControlSize;
  /** Error state: destructive border and `aria-invalid`, as `Input`. */
  invalid?: boolean;
  /** Unit shown inside the field on the right (đ, %, giây). The number gets `pr-10`. */
  suffix?: string;
  /** Thousands separators by appLocale(). Default `true`; `false` shows the raw digits. */
  group?: boolean;
}

export default function NumberInput({
  value,
  onChange,
  maxDigits = 15,
  controlSize,
  invalid,
  suffix,
  group = true,
  className,
  ...rest
}: NumberInputProps) {
  const digits = digitsOf(value);
  const display = group && digits ? new Intl.NumberFormat(appLocale()).format(Number(digits)) : digits;
  return (
    <Input
      type="text"
      inputMode="numeric"
      value={display}
      onChange={(event) => onChange(digitsOf(event.target.value).slice(0, maxDigits))}
      controlSize={controlSize}
      invalid={invalid}
      className={cn('tabular-nums', className)}
      rightSlot={suffix != null ? <span className="pr-2 text-sm text-muted-foreground">{suffix}</span> : undefined}
      {...rest}
    />
  );
}
