/** Money formatting shared by the Ship Nhanh screens and the automatic customer notice (main), following appLocale. */
import { appLocale } from '../../i18n/runtime';

/** `1234567` → `1.234.567 đ` (vi-VN) / `1,234,567 đ` (en-US). Missing / invalid → `0 đ`. */
export function formatVnd(value: number | string | null | undefined): string {
  const numeric = Number(value);
  const safe = Number.isFinite(numeric) ? numeric : 0;
  return `${new Intl.NumberFormat(appLocale()).format(safe)} đ`;
}
