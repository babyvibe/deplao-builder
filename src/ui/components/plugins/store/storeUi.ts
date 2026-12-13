/** Small helpers shared by the app store components. */
import type { StoreApp, StoreProgress } from '@/lib/ipc';
import { appLocale, getLanguage, tr } from '../../../../shared/i18n';

/** Name of the app in the UI language (catalog entries may carry translations; the source text is Vietnamese). */
export function storeAppName(app: StoreApp): string {
  return (app.i18n?.[getLanguage()] ?? app.i18n?.[appLocale()])?.name || tr(app.name);
}

export function storeAppSummary(app: StoreApp): string {
  return (app.i18n?.[getLanguage()] ?? app.i18n?.[appLocale()])?.summary || tr(app.summary);
}

/** Download percent 0-100, or null while the total size is unknown. */
export function progressPercent(p: StoreProgress | undefined): number | null {
  if (!p || !(p.total > 0)) return null;
  return Math.min(100, Math.max(0, Math.round((p.received / p.total) * 100)));
}

export function formatSize(bytes: number): string {
  if (!(bytes > 0)) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString(appLocale(), { maximumFractionDigits: 1 })} MB`;
}

export function formatPublished(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(appLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** Display name of a catalog category code. Built per call so a language change shows right away; unknown codes are shown as they are. */
export function storeCategoryLabel(cat: string): string {
  const labels: Record<string, string> = {
    ai: tr('AI'), finance: tr('Tài chính'), sales: tr('Bán hàng'), tools: tr('Công cụ'), fun: tr('Giải trí'),
  };
  return labels[cat] ?? cat;
}
