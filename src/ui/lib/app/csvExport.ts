/**
 * Cells for CSV files people open in Excel, Google Sheets or LibreOffice.
 *
 * Names, messages and error text come from customers, employees or other apps. A cell that starts with = + - @ is run
 * as a formula when the file is opened (CSV / formula injection), so such text gets a leading apostrophe and stays
 * plain text. Real numbers are written as they are.
 */

// Same set as csv-stringify's `escape_formulas`: = + - @, tab, carriage return and their full-width forms.
const FORMULA_START = /^[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/;
// A signed decimal such as -5, +2.5 or -12,5% is a number in every spreadsheet, never a formula.
const SIGNED_NUMBER = /^[+-]?\d+(?:[.,]\d+)?%?$/;
// Long digit runs (phone numbers, chat ids) would become 4.65E+18 or lose their leading 0 or +.
const LONG_DIGITS = /^\+?\d{5,}$/;

/** One CSV cell: quoted when needed, formula-safe. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') return String(value);
  let text = String(value);
  // Constant text formula: the only formula this file ever writes, and it holds nothing but digits.
  if (LONG_DIGITS.test(text)) return `="${text}"`;
  // A lone "-" (empty placeholder) cannot carry a formula.
  if (text.length > 1 && FORMULA_START.test(text) && !SIGNED_NUMBER.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One CSV line (no line break) from raw values. */
export function csvLine(cells: readonly unknown[]): string {
  return cells.map(csvCell).join(',');
}
