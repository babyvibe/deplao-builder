/** Locale-aware number / date formatting for new code (follows the UI language, see runtime.ts appLocale). */
import { appLocale } from './runtime';

const DATE_FIELDS = ['weekday', 'era', 'year', 'month', 'day', 'dateStyle'] as const;
const TIME_FIELDS = ['dayPeriod', 'hour', 'minute', 'second', 'fractionalSecondDigits', 'timeStyle'] as const;

const dateTimeFormats = new Map<string, Intl.DateTimeFormat>();

/**
 * Cached Intl.DateTimeFormat for the UI language. Creating one (what Date#toLocaleTimeString does on every call) costs
 * ~0.1 ms or more; lists format a time per row on every render. The UI language only changes with a reload.
 * Same output as Date#toLocale…String when `options` names the fields to show.
 */
export function dateTimeFormat(options: Intl.DateTimeFormatOptions, locale: string = appLocale()): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = dateTimeFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, options);
    dateTimeFormats.set(key, format);
  }
  return format;
}

function names(options: Intl.DateTimeFormatOptions | undefined, fields: readonly string[]): boolean {
  return !!options && fields.some((field) => (options as Record<string, unknown>)[field] !== undefined);
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(appLocale(), options).format(value);
}

export function formatDate(value: Date | number | string, options?: Intl.DateTimeFormatOptions): string {
  const date = value instanceof Date ? value : new Date(value);
  // Without a date field toLocaleDateString adds year / month / day (a cached format would not)
  if (!names(options, DATE_FIELDS) || Number.isNaN(date.getTime())) return date.toLocaleDateString(appLocale(), options);
  return dateTimeFormat(options!).format(date);
}

export function formatTime(value: Date | number | string, options?: Intl.DateTimeFormatOptions): string {
  const date = value instanceof Date ? value : new Date(value);
  const opts = options ?? { hour: '2-digit', minute: '2-digit' };
  if (!names(opts, TIME_FIELDS) || Number.isNaN(date.getTime())) return date.toLocaleTimeString(appLocale(), opts);
  return dateTimeFormat(opts).format(date);
}

export function formatDateTime(value: Date | number | string, options?: Intl.DateTimeFormatOptions): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!names(options, [...DATE_FIELDS, ...TIME_FIELDS]) || Number.isNaN(date.getTime())) return date.toLocaleString(appLocale(), options);
  return dateTimeFormat(options!).format(date);
}
