/**
 * Renderer side of the in-app Google Maps picker and map link resolution (`maps:*`, local to this machine).
 * Used to locate warehouses and customers for same-day (hoả tốc) Ship Nhanh orders.
 */
import { ipc } from '@/lib/ipc';
import { uiScale } from '@/lib/app/uiScale';
import { getLanguage } from '../../../shared/i18n';
import { pointOf, type GeoPoint } from '../../../shared/maps/googleMapsLink';

export interface PickedLocation {
  point: GeoPoint;
  /** Place name of the Google pin, when the shop picked a searched place. */
  name?: string;
}

export type ResolvedMapsLink =
  | { ok: true; point: GeoPoint; url?: string; name?: string; approximate: boolean }
  | { ok: false; code: 'NOT_MAPS_LINK' | 'NO_COORDINATES' | 'NETWORK' | 'UNAVAILABLE'; url?: string; name?: string };

/** The picker window only exists in the desktop app (not in a remote / web UI). */
export function canPickOnMap(): boolean {
  return typeof ipc.maps?.pickLocation === 'function';
}

function currentTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/**
 * Opens the Google Maps picker window over the app: on `point` (pin shown), else on `url` (a map link without
 * coordinates), else on a search for `query`. Resolves null when the shop closes it without choosing.
 */
export async function pickLocationOnMap(opts: {
  query?: string;
  point?: GeoPoint | null;
  url?: string | null;
  title?: string;
}): Promise<PickedLocation | null> {
  const api = ipc.maps;
  if (!api?.pickLocation) return null;
  const res = await api.pickLocation({
    query: opts.query?.trim() || undefined,
    point: opts.point ?? null,
    url: opts.url ?? null,
    title: opts.title,
    lang: getLanguage(),
    uiScale: uiScale(),
    theme: currentTheme(),
  });
  if (!res?.success) throw new Error(res?.error || 'maps:pickLocation failed');
  const point = res.point ? pointOf(res.point.latitude, res.point.longitude) : null;
  if (!point) return null;
  return { point, ...(res.name ? { name: res.name } : {}) };
}

/** A map link to coordinates (short links are followed in the main process). */
export async function resolveMapsLinkLocal(url: string): Promise<ResolvedMapsLink> {
  const api = ipc.maps;
  if (!api?.resolveLink) return { ok: false, code: 'UNAVAILABLE' };
  try {
    const res = await api.resolveLink(url);
    const point = res?.point ? pointOf(res.point.latitude, res.point.longitude) : null;
    if (res?.success && point) {
      return { ok: true, point, url: res.url, name: res.name, approximate: !!res.approximate };
    }
    return { ok: false, code: res?.code || 'NO_COORDINATES', url: res?.url, name: res?.name };
  } catch {
    return { ok: false, code: 'NETWORK' };
  }
}
