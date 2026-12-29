/**
 * The first Vietnamese phone number somebody wrote in a text, as 0xxxxxxxxx ('' = none). People put spaces, dots, dashes or
 * brackets between the digits ("0900 000.000"); digits that are part of a longer number (an order, a bank account) are none.
 */
const GAP = '[\\s.()\\-]{0,2}';
/** Mobile: 0 + 9 digits. Fixed line: 02 + 9 digits. */
const PHONE = new RegExp(`(?<!\\d)(?:\\+?84|0)${GAP}(?:[35789](?:${GAP}\\d){8}|2(?:${GAP}\\d){9})(?!\\d)`);

export function phoneIn(text: unknown): string {
  const digits = PHONE.exec(String(text ?? ''))?.[0].replace(/\D/g, '') || '';
  return digits.startsWith('84') ? `0${digits.slice(2)}` : digits;
}
