/**
 * Pure helpers for `DateInput`: locale order of day / month / year, parsing typed text, the value
 * formats of native inputs (`YYYY-MM-DD`, `HH:mm`, `YYYY-MM-DDTHH:mm`, `YYYY-MM`) and the calendar grid.
 * No DOM and no React, so they can be tested in Node.
 */

type DatePart = 'day' | 'month' | 'year';

export interface DateLocaleFormat {
  /** Order of the fields in this locale, e.g. `['day', 'month', 'year']` for vi. */
  order: DatePart[];
  /** Separator printed between the fields, e.g. `/`. */
  separator: string;
  /** Hint shown in an empty field, e.g. `dd/mm/yyyy`. */
  placeholder: string;
}

const PART_PLACEHOLDER: Record<DatePart, string> = { day: 'dd', month: 'mm', year: 'yyyy' };

/** Reads the field order and separator from Intl. Falls back to day / month / year with `/`. */
export function dateLocaleFormat(locale: string): DateLocaleFormat {
  let order: DatePart[] = ['day', 'month', 'year'];
  let separator = '/';
  try {
    // 30 Nov 2026: unambiguous in every order.
    const parts = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(
      new Date(2026, 10, 30),
    );
    const found = parts
      .filter((part) => part.type === 'day' || part.type === 'month' || part.type === 'year')
      .map((part) => part.type as DatePart);
    if (found.length === 3) order = found;
    const literal = parts.find((part) => part.type === 'literal' && part.value.trim() !== '');
    if (literal) separator = literal.value.trim();
  } catch {
    // Unknown locale tag: keep the default order.
  }
  return { order, separator, placeholder: order.map((part) => PART_PLACEHOLDER[part]).join(separator) };
}

const pad = (value: number, length = 2): string => String(value).padStart(length, '0');

/** Builds `YYYY-MM-DD` from a year, a 0-based month and a day (all local). */
function isoFrom(year: number, month0: number, day: number): string {
  return `${pad(year, 4)}-${pad(month0 + 1)}-${pad(day)}`;
}

export interface IsoDateParts {
  year: number;
  /** 1-based month. */
  month: number;
  day: number;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/** Parses `YYYY-MM-DD`. Returns null for anything that is not a real calendar day. */
export function parseIsoDate(iso: string): IsoDateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const parts = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  if (parts.month < 1 || parts.month > 12) return null;
  if (parts.day < 1 || parts.day > daysInMonth(parts.year, parts.month)) return null;
  return parts;
}

/**
 * Parses text typed in a date field. Accepts the separators `/`, `.`, `-` and spaces, a 2-digit or
 * 4-digit year, and 8 digits in the locale order (`12122026`). The order follows the locale.
 * Returns `YYYY-MM-DD`, or null when the text is not a real date.
 */
export function parseDateText(text: string, locale: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const format = dateLocaleFormat(locale);

  let chunks: string[];
  if (/^\d{8}$/.test(trimmed)) {
    chunks = [];
    let cursor = 0;
    for (const part of format.order) {
      const length = part === 'year' ? 4 : 2;
      chunks.push(trimmed.slice(cursor, cursor + length));
      cursor += length;
    }
  } else {
    chunks = trimmed.split(/[/.\-\s]+/).filter(Boolean);
    if (chunks.length !== 3 || !chunks.every((chunk) => /^\d+$/.test(chunk))) return null;
  }

  const fields: Partial<Record<DatePart, string>> = {};
  format.order.forEach((part, index) => {
    fields[part] = chunks[index];
  });
  const day = Number(fields.day);
  const month = Number(fields.month);
  const yearText = fields.year ?? '';
  let year: number;
  if (yearText.length === 2) year = 2000 + Number(yearText);
  else if (yearText.length === 4) year = Number(yearText);
  else return null;

  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return isoFrom(year, month - 1, day);
}

/** Formats `YYYY-MM-DD` in the locale's field order. Returns '' for an empty or invalid value. */
export function formatDateIso(iso: string, locale: string): string {
  const parts = parseIsoDate(iso);
  if (!parts) return '';
  const format = dateLocaleFormat(locale);
  const values: Record<DatePart, string> = {
    day: pad(parts.day),
    month: pad(parts.month),
    year: pad(parts.year, 4),
  };
  return format.order.map((part) => values[part]).join(format.separator);
}

/**
 * Parses a time typed by hand: `8`, `830`, `0830`, `8:30`, `8.30`, `8h30`, `8h`, `08:30`.
 * Returns `HH:mm`, or null when the hour or minute is out of range.
 */
export function parseTimeText(text: string): string | null {
  const trimmed = text.trim().toLowerCase();
  let hour: number;
  let minute: number;
  let match = /^(\d{1,2})(?:\s*[:h.]\s*(\d{0,2}))?$/.exec(trimmed);
  if (match) {
    hour = Number(match[1]);
    minute = match[2] ? Number(match[2]) : 0;
  } else {
    match = /^(\d{3,4})$/.exec(trimmed);
    if (!match) return null;
    const digits = match[1].padStart(4, '0');
    hour = Number(digits.slice(0, 2));
    minute = Number(digits.slice(2));
  }
  if (hour > 23 || minute > 59) return null;
  return `${pad(hour)}:${pad(minute)}`;
}

/** Splits `YYYY-MM-DDTHH:mm` into its date and time. A value with no `T` is all date. */
export function splitDateTime(value: string): { date: string; time: string } {
  const at = value.indexOf('T');
  if (at < 0) return { date: value, time: '' };
  return { date: value.slice(0, at), time: value.slice(at + 1, at + 6) };
}

/** Joins a date and a time into `YYYY-MM-DDTHH:mm`. An empty date gives ''; an empty time gives 00:00. */
export function joinDateTime(date: string, time: string): string {
  return date ? `${date}T${time || '00:00'}` : '';
}

/**
 * True when `value` is inside `[min, max]`. All formats the native inputs use (`YYYY-MM-DD`, `HH:mm`,
 * `YYYY-MM-DDTHH:mm`, `YYYY-MM`) are zero-padded, so a plain string compare gives the right order.
 * An empty value or an empty bound is always inside.
 */
export function inRange(value: string, min?: string, max?: string): boolean {
  if (!value) return true;
  if (min && value < min) return false;
  if (max && value > max) return false;
  return true;
}

/** Local `YYYY-MM-DD` of a date (default: now). */
export function todayIso(now: Date = new Date()): string {
  return isoFrom(now.getFullYear(), now.getMonth(), now.getDate());
}

/**
 * Moves `YYYY-MM-DD` by whole months, then by days. A day past the end of the target month is clamped
 * (31 Jan + 1 month = 28 Feb). Returns the input unchanged when it is not a valid date.
 */
export function shiftIsoDate(iso: string, days = 0, months = 0): string {
  const parts = parseIsoDate(iso);
  if (!parts) return iso;
  const monthIndex = parts.month - 1 + months;
  const year = parts.year + Math.floor(monthIndex / 12);
  const month0 = ((monthIndex % 12) + 12) % 12;
  const day = Math.min(parts.day, daysInMonth(year, month0 + 1));
  const moved = new Date(year, month0, day + days);
  return isoFrom(moved.getFullYear(), moved.getMonth(), moved.getDate());
}

/** 42 days (6 weeks) for the month, starting on the Monday on or before the 1st. */
export function buildMonthGrid(year: number, month1: number): string[] {
  const first = new Date(year, month1 - 1, 1);
  const offset = (first.getDay() + 6) % 7; // Monday = 0
  const start = new Date(year, month1 - 1, 1 - offset);
  return Array.from({ length: 42 }, (_, index) => {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
    return isoFrom(day.getFullYear(), day.getMonth(), day.getDate());
  });
}

/** Seven short weekday names, Monday first, in the locale. */
export function weekdayLabels(locale: string): string[] {
  const format = new Intl.DateTimeFormat(locale, { weekday: 'short' });
  // 1 Jan 2024 was a Monday.
  return Array.from({ length: 7 }, (_, index) => format.format(new Date(2024, 0, 1 + index)));
}

function capitalise(text: string): string {
  return text.charAt(0).toLocaleUpperCase(undefined) + text.slice(1);
}

/** Title of the calendar header, e.g. `Tháng 12 2026`. */
export function formatMonthTitle(year: number, month1: number, locale: string): string {
  return capitalise(new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(new Date(year, month1 - 1, 1)));
}

/** Short month name, e.g. `thg 1` (vi) or `Jan` (en). */
export function formatMonthShort(month1: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'short' }).format(new Date(2024, month1 - 1, 1));
}

/** Parses `YYYY-MM`. Returns null for anything else. */
export function parseMonthIso(value: string): { year: number; month: number } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) return null;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return { year: Number(match[1]), month };
}

/** `YYYY-MM` for a year and a 1-based month. */
export function monthIso(year: number, month1: number): string {
  return `${pad(year, 4)}-${pad(month1)}`;
}

/** Long month and year for the field, e.g. `Tháng 12 2026`. Returns '' for an empty or invalid value. */
export function formatMonthIso(value: string, locale: string): string {
  const parts = parseMonthIso(value);
  return parts ? formatMonthTitle(parts.year, parts.month, locale) : '';
}
