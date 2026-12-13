/**
 * Google Geocoding API (address → coordinates) with the shop's own key, chosen in Ship Nhanh settings
 * ("Định vị cho giao hoả tốc"). Deplao holds no Google key and pays nothing: the shop's Google Cloud billing account does.
 *
 * Pricing when written (12-2026): 10,000 free requests a month, then 5 USD per 1,000.
 * Terms: results may be cached for 30 days at most and only used with Google maps, so they stay in memory (6 h) and are
 * never written to disk; the order keeps its coordinates only on Nhanh, where the carrier needs them.
 */
import { inVietnam, pointOf, type GeoPoint } from '../../shared/maps/googleMapsLink';
import { looksLikeGoogleApiKey } from '../../shared/maps/googleApiKey';

const ENDPOINT = 'https://maps.googleapis.com/maps/api/geocode/json';
const TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX = 300;
/** Address used to check a key: a well-known place that always geocodes. */
export const GEOCODE_TEST_ADDRESS = 'Hồ Hoàn Kiếm, Hà Nội, Việt Nam';

export type GeocodeErrorCode = 'NOT_FOUND' | 'DENIED' | 'QUOTA' | 'INVALID' | 'NETWORK' | 'FAILED';

export type GeocodeResult =
  /** `approximate`: Google matched a street / ward center or only part of the address. */
  | { ok: true; point: GeoPoint; approximate: boolean; formattedAddress?: string }
  /** `detail`: Google's own error text (English), for the settings screen. */
  | { ok: false; code: GeocodeErrorCode; detail?: string };

type GeocodeFetch = (url: string, init: { method: 'GET'; signal: AbortSignal; headers: Record<string, string> }) => Promise<{
  status: number;
  json: () => Promise<any>;
}>;

const cache = new Map<string, { at: number; result: Extract<GeocodeResult, { ok: true }> }>();

function cacheKey(address: string, language: string): string {
  return `${language}|${address.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()}`;
}

function remember(key: string, result: Extract<GeocodeResult, { ok: true }>): void {
  cache.delete(key);
  cache.set(key, { at: Date.now(), result });
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function clearGeocodeCache(): void {
  cache.clear();
}

export { looksLikeGoogleApiKey };

export async function geocodeWithGoogle(
  address: string,
  key: string,
  opts: { language?: string; fetch?: GeocodeFetch; noCache?: boolean } = {},
): Promise<GeocodeResult> {
  const text = String(address || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  const apiKey = String(key || '').trim();
  if (!text) return { ok: false, code: 'INVALID' };
  if (!apiKey) return { ok: false, code: 'DENIED' };
  const language = opts.language || 'vi';
  const ck = cacheKey(text, language);
  if (!opts.noCache) {
    const hit = cache.get(ck);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.result;
  }

  const fetchImpl: GeocodeFetch | undefined = opts.fetch ?? (globalThis as any).fetch;
  if (typeof fetchImpl !== 'function') return { ok: false, code: 'NETWORK' };
  const params = new URLSearchParams({
    address: text,
    key: apiKey,
    language,
    region: 'vn',
    components: 'country:VN',
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let body: any;
  try {
    const res = await fetchImpl(`${ENDPOINT}?${params.toString()}`, {
      method: 'GET',
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    body = await res.json();
  } catch {
    return { ok: false, code: 'NETWORK' };
  } finally {
    clearTimeout(timer);
  }

  const status = String(body?.status || '');
  const detail = typeof body?.error_message === 'string' ? body.error_message.slice(0, 300) : undefined;
  if (status === 'ZERO_RESULTS') return { ok: false, code: 'NOT_FOUND' };
  if (status === 'REQUEST_DENIED') return { ok: false, code: 'DENIED', detail };
  if (status === 'OVER_QUERY_LIMIT' || status === 'OVER_DAILY_LIMIT') return { ok: false, code: 'QUOTA', detail };
  if (status === 'INVALID_REQUEST') return { ok: false, code: 'INVALID', detail };
  if (status !== 'OK') return { ok: false, code: 'FAILED', detail: detail || status || undefined };

  const first = Array.isArray(body.results) ? body.results[0] : null;
  const location = first?.geometry?.location;
  const point = pointOf(location?.lat, location?.lng);
  if (!point || !inVietnam(point)) return { ok: false, code: 'NOT_FOUND' };
  const locationType = String(first?.geometry?.location_type || '');
  const approximate = !!first?.partial_match || (locationType !== 'ROOFTOP' && locationType !== 'RANGE_INTERPOLATED');
  const result: Extract<GeocodeResult, { ok: true }> = {
    ok: true,
    point,
    approximate,
    ...(typeof first?.formatted_address === 'string' ? { formattedAddress: first.formatted_address.slice(0, 300) } : {}),
  };
  remember(ck, result);
  return result;
}
