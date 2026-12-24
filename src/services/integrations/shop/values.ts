/** values.ts: small readers for the loosely typed answers of sales software. Pure. */

/** First value that is text (or a number), trimmed; '' when there is none. */
export function text(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

/** First number ("199000.00" counts), or null when none is there. */
export function amount(...values: unknown[]): number | null {
  for (const value of values) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);

/**
 * epoch ms of a date as these platforms send it: epoch seconds or ms, ISO with a zone, or a date without a zone, which is then in
 * `zone` (Vietnam time for KiotViet, Casso and SePay, UTC for Pancake). null when it is not a date.
 */
export function timeOf(value: unknown, zone: '+07:00' | 'Z' = '+07:00'): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (Number.isFinite(n)) return n <= 0 ? null : n < 1e12 ? Math.round(n * 1000) : Math.round(n);
  const parts = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::(\d{2}))?(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(String(value).trim());
  if (!parts) return null;
  const [, day, minutes = '00:00', seconds = '00', given] = parts;
  const offset = given ? given.toUpperCase().replace(/^([+-]\d{2})(\d{2})$/, '$1:$2') : zone;
  const at = Date.parse(`${day}T${minutes}:${seconds}${offset}`);
  return Number.isFinite(at) ? at : null;
}

/** "2026-12-23" / "2026-12-23 14:05:00" of a moment, in Vietnam time (what Casso and SePay filter with). */
export function vnDay(at: number): string {
  return vnDateTime(at).slice(0, 10);
}

export function vnDateTime(at: number): string {
  return new Date(at + 7 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
}

/** The value when it is an https address, else ''. */
export function httpsUrl(...values: unknown[]): string {
  for (const value of values) {
    const url = text(value);
    if (/^https:\/\/[^\s]+$/i.test(url)) return url;
  }
  return '';
}

/** Last 4 digits of an account number: enough to tell two accounts apart, not enough to be the account. */
export function last4(value: unknown): string {
  const digits = text(value).replace(/\D/g, '');
  return digits.length > 4 ? digits.slice(-4) : digits;
}
