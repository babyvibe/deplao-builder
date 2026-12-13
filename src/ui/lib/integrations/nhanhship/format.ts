/** Money / date formatting of the Ship Nhanh screens, following the UI language (appLocale). */
import { appLocale } from '../../../../shared/i18n/runtime';

export { formatVnd } from '../../../../shared/integrations/nhanhship/format';

export interface ShipDateFormatOptions {
  /** Date + time by default; `date` only = day/month/year. */
  dateOnly?: boolean;
}

/** ISO string / epoch / Date → localized date (and time), '' when missing or invalid. */
export function formatShipDate(
  value: string | number | Date | null | undefined,
  options: ShipDateFormatOptions = {},
): string {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  if (options.dateOnly) {
    return new Intl.DateTimeFormat(appLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
  }
  return new Intl.DateTimeFormat(appLocale(), {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}
