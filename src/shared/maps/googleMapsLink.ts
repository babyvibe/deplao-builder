/**
 * Coordinates from map links and typed coordinates. Pure: shared by the main process and the renderer.
 *
 * Shops locate a warehouse or a customer for same-day (hoả tốc) delivery by pasting a Google Maps link or "lat, lng",
 * or by picking on the in-app map, which reads the same URLs. No API key and no paid geocoding: only URL text is parsed
 * here. Short links (maps.app.goo.gl) and place links without coordinates are followed in the main process
 * (services/maps/mapsLinkResolver).
 */

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

/** Vietnam with its islands: Lũng Cú 23.39 N, Cà Mau 8.56 N, Điện Biên 102.14 E, Trường Sa 117.4 E. */
const VIETNAM = { minLat: 8, maxLat: 23.5, minLng: 102, maxLng: 117.5 } as const;

const NUMBER_TEXT = /^[-+]?\d+(?:\.\d+)?$/;
const DECIMAL = '[-+]?\\d{1,3}(?:\\.\\d+)?';
/** The whole text is a pair: "21.0150, 105.8037", "21.0150 105.8037", "(21.0150;105.8037)". */
const STRICT_PAIR = new RegExp(`^\\(?\\s*(${DECIMAL})\\s*(?:[,;]\\s*|\\s+)(${DECIMAL})\\s*\\)?$`);
/**
 * A pair inside free text (chat). At least 4 decimals each (about 11 m), so prices written the Vietnamese way
 * ("150.000, 200.000") and plain numbers never match.
 */
const LOOSE_PAIR = /(?<![\d.])([-+]?\d{1,3}\.\d{4,})(?:\s*[,;]\s*|\s+)([-+]?\d{1,3}\.\d{4,})(?![\d.])/g;
/** 21°00'48.5"N 105°48'25.2"E (Google Maps place titles); B / Đ are the Vietnamese letters for north / east. */
const DMS = /(\d{1,3})\s*°\s*(\d{1,2})\s*['′’]\s*(\d{1,2}(?:[.,]\d+)?)\s*(?:["″”]|'')?\s*([NSB])\s*[,;]?\s*(\d{1,3})\s*°\s*(\d{1,2})\s*['′’]\s*(\d{1,2}(?:[.,]\d+)?)\s*(?:["″”]|'')?\s*([EWĐDT])/i;
/** Google place pin inside the `data=` segment; a URL can hold several, the last one is the selected place. */
const PLACE_PIN = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g;
const VIEWPORT = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/;
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/gi;

/** Query keys that hold the point the link is about. */
const PIN_PARAMS = ['q', 'query', 'destination', 'daddr', 'coordinate', 'cbll'] as const;
/** Query keys that hold the map center on Google (the point on Apple Maps / Waze links). */
const VIEW_PARAMS = ['ll', 'sll', 'center', 'viewpoint'] as const;

const GOOGLE_HOST = /^(?:www\.|maps\.)?google\.(?:com(?:\.[a-z]{2})?|co\.[a-z]{2}|[a-z]{2})$/i;
const APPLE_HOSTS = new Set(['maps.apple.com', 'maps.apple', 'beta.maps.apple.com']);
const WAZE_HOSTS = new Set(['waze.com', 'www.waze.com', 'ul.waze.com']);
const OSM_HOSTS = new Set(['openstreetmap.org', 'www.openstreetmap.org', 'osm.org']);

export function isValidPoint(point: unknown): point is GeoPoint {
  if (!point || typeof point !== 'object') return false;
  const { latitude, longitude } = point as Partial<GeoPoint>;
  return typeof latitude === 'number' && typeof longitude === 'number'
    && Number.isFinite(latitude) && Number.isFinite(longitude)
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    // 0 / 0 is what an empty field becomes (Nhanh lists a warehouse without coordinates as 0, 0).
    && !(latitude === 0 && longitude === 0);
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return NUMBER_TEXT.test(text) ? Number(text) : null;
}

/** Point from loose values (numbers or numeric strings, as Nhanh and chat payloads send them); null when invalid. */
export function pointOf(latitude: unknown, longitude: unknown): GeoPoint | null {
  const lat = toNumber(latitude);
  const lng = toNumber(longitude);
  if (lat === null || lng === null) return null;
  const point = { latitude: lat, longitude: lng };
  return isValidPoint(point) ? point : null;
}

export function roundPoint(point: GeoPoint, digits = 6): GeoPoint {
  const factor = 10 ** digits;
  return {
    latitude: Math.round(point.latitude * factor) / factor,
    longitude: Math.round(point.longitude * factor) / factor,
  };
}

export function inVietnam(point: GeoPoint): boolean {
  return point.latitude >= VIETNAM.minLat && point.latitude <= VIETNAM.maxLat
    && point.longitude >= VIETNAM.minLng && point.longitude <= VIETNAM.maxLng;
}

/** "21.015021, 105.803693" (6 decimals, about 0.1 m): the form Google Maps shows and accepts. */
export function formatPoint(point: GeoPoint, digits = 6): string {
  const rounded = roundPoint(point, digits);
  return `${rounded.latitude}, ${rounded.longitude}`;
}

/** Same spot within about a meter. */
export function samePoint(a: GeoPoint | null | undefined, b: GeoPoint | null | undefined): boolean {
  if (!a || !b) return false;
  const ra = roundPoint(a, 5);
  const rb = roundPoint(b, 5);
  return ra.latitude === rb.latitude && ra.longitude === rb.longitude;
}

/** A typed pair, swapped when only the reverse order lands in Vietnam ("105.80, 21.01" from a careless copy). */
function pointFromPair(first: string, second: string): GeoPoint | null {
  const direct = pointOf(first, second);
  if (direct && inVietnam(direct)) return direct;
  const swapped = pointOf(second, first);
  if (swapped && inVietnam(swapped)) return swapped;
  return direct ?? swapped;
}

function dmsPart(deg: string, min: string, sec: string): number | null {
  const d = Number(deg);
  const m = Number(min);
  const s = Number(sec.replace(',', '.'));
  if (![d, m, s].every(Number.isFinite) || m >= 60 || s >= 60) return null;
  return d + m / 60 + s / 3600;
}

function pointFromDms(match: RegExpMatchArray): GeoPoint | null {
  const lat = dmsPart(match[1], match[2], match[3]);
  const lng = dmsPart(match[5], match[6], match[7]);
  if (lat === null || lng === null) return null;
  const north = /[NB]/i.test(match[4]);
  const east = /[EĐD]/i.test(match[8]);
  return pointOf(north ? lat : -lat, east ? lng : -lng);
}

/**
 * Coordinates typed or pasted as text.
 * - default: the whole text is a pair ("21.0150, 105.8037", `geo:` / `loc:` prefix allowed) or a DMS pair;
 * - `loose`: the first pair inside free text, 4+ decimals each and inside Vietnam (chat messages).
 */
export function parseCoordinateText(text: string, opts: { loose?: boolean } = {}): GeoPoint | null {
  const raw = String(text || '').trim();
  if (!raw) return null;
  if (opts.loose) {
    for (const match of raw.matchAll(LOOSE_PAIR)) {
      const point = pointFromPair(match[1], match[2]);
      if (point && inVietnam(point)) return point;
    }
    const dms = raw.match(DMS);
    const point = dms ? pointFromDms(dms) : null;
    return point && inVietnam(point) ? point : null;
  }
  // geo:21.01,105.80?q=… / geo:21.01,105.80;u=35 (Android share): only the pair before the parameters.
  const body = /^geo:/i.test(raw) ? raw.slice(4).split(/[?;]/)[0] : raw.replace(/^loc:/i, '');
  const pair = body.trim().match(STRICT_PAIR);
  if (pair) return pointFromPair(pair[1], pair[2]);
  const dms = body.match(DMS);
  if (dms && body.replace(dms[0], '').trim() === '') return pointFromDms(dms);
  return null;
}

function parseUrl(text: string): URL | null {
  try {
    const url = new URL(text);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Path segments with `+` read as a space (Google writes place names that way). */
function pathSegments(url: URL): string[] {
  return url.pathname.split('/').filter(Boolean).map((segment) => safeDecode(segment.replace(/\+/g, ' ')));
}

export function isGoogleMapsUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (!GOOGLE_HOST.test(host)) return false;
  return host.startsWith('maps.') || /^\/maps(?:\/|$)/.test(url.pathname);
}

/** Links that only tell their coordinates after a redirect (the share button of the Google Maps app). */
export function isMapsShortLink(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (host === 'maps.app.goo.gl' || host === 'g.page' || host === 'share.google') return true;
  return host === 'goo.gl' && /^\/maps(?:\/|$)/.test(url.pathname);
}

export function isMapsUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return isGoogleMapsUrl(url) || isMapsShortLink(url)
    || APPLE_HOSTS.has(host) || WAZE_HOSTS.has(host) || OSM_HOSTS.has(host);
}

/** A query value holding coordinates: "21.01,105.80", "loc:21.01,105.80", "21.01,105.80 (Shop A)". */
function pointFromParam(value: string | null): GeoPoint | null {
  if (!value) return null;
  const text = value.replace(/^loc:/i, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
  return text ? parseCoordinateText(text) : null;
}

/**
 * Coordinates of a map link, best source first: the Google place pin (`!3d…!4d…`), a query key, the path
 * (`/maps/search/<lat,lng>`, `/maps/place/<DMS>`, the destination of `/maps/dir/`), then the map center
 * (`@lat,lng` and center keys) only with `allowViewport` - the in-app picker never takes the center, a pasted link does.
 */
export function pointFromMapsUrl(href: string, opts: { allowViewport?: boolean } = {}): GeoPoint | null {
  const url = parseUrl(String(href || '').trim());
  if (!url) return null;
  const host = url.hostname.toLowerCase();

  const pins = [...safeDecode(url.pathname + url.search).matchAll(PLACE_PIN)];
  for (let i = pins.length - 1; i >= 0; i--) {
    const point = pointOf(pins[i][1], pins[i][2]);
    if (point) return point;
  }

  for (const key of PIN_PARAMS) {
    const point = pointFromParam(url.searchParams.get(key));
    if (point) return point;
  }
  if (OSM_HOSTS.has(host)) {
    const point = pointOf(url.searchParams.get('mlat'), url.searchParams.get('mlon'));
    if (point) return point;
  }
  if (APPLE_HOSTS.has(host) || WAZE_HOSTS.has(host)) {
    const point = pointFromParam(url.searchParams.get('ll'));
    if (point) return point;
  }

  const segments = pathSegments(url);
  const marker = segments.findIndex((segment) => segment === 'search' || segment === 'place' || segment === 'dir');
  if (marker >= 0) {
    const tail = segments.slice(marker + 1).filter((segment) => !segment.startsWith('@') && !segment.startsWith('data='));
    const candidates = segments[marker] === 'dir' ? [...tail].reverse() : tail.slice(0, 1);
    for (const segment of candidates) {
      const point = parseCoordinateText(segment);
      if (point) return point;
    }
  }

  if (!opts.allowViewport) return null;
  for (const key of VIEW_PARAMS) {
    const point = pointFromParam(url.searchParams.get(key));
    if (point) return point;
  }
  const at = safeDecode(url.pathname).match(VIEWPORT);
  return at ? pointOf(at[1], at[2]) : null;
}

/** Place name of a map link ("Kho Cầu Giấy"), used as a label and as the search text of the picker. */
export function placeNameFromMapsUrl(href: string): string | null {
  const url = parseUrl(String(href || '').trim());
  if (!url) return null;
  const segments = pathSegments(url);
  const place = segments.indexOf('place');
  const candidate = place >= 0
    ? segments[place + 1]
    : url.searchParams.get('q') || url.searchParams.get('query') || url.searchParams.get('name');
  const text = String(candidate || '').replace(/\s+/g, ' ').trim();
  if (!text || text.startsWith('@') || parseCoordinateText(text.replace(/^loc:/i, ''))) return null;
  return text.slice(0, 200);
}

/** JSON-escaped links as stored in message content ("https:\/\/maps.app.goo.gl\/x", "&"). */
function unescapeJsonText(text: string): string {
  return text
    .replace(/\\\//g, '/')
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

function trimUrlTail(href: string): string {
  return href.replace(/[)\].,;:!?'"]+$/, '');
}

export type MapsTextResult =
  /** `approximate`: a link with only a map center (no pin), worth a look on the map. */
  | { kind: 'point'; point: GeoPoint; via: 'link' | 'coordinates'; url?: string; name?: string; approximate?: boolean }
  /** A map link whose coordinates need the main process (short link, place link without coordinates). */
  | { kind: 'link'; url: string; name?: string }
  | { kind: 'none' };

/**
 * What a pasted text or a chat message says about a location: the first map link (with its coordinates when the URL
 * has them), else coordinates. `loose` (chat): coordinates only as a 4+ decimal pair inside Vietnam.
 */
export function readMapsText(text: string, opts: { loose?: boolean; links?: boolean; coordinates?: boolean } = {}): MapsTextResult {
  const cleaned = unescapeJsonText(String(text || ''));
  if (!cleaned.trim()) return { kind: 'none' };
  if (opts.links !== false) {
    for (const match of cleaned.matchAll(URL_IN_TEXT)) {
      const url = parseUrl(trimUrlTail(match[0]));
      if (!url || !isMapsUrl(url)) continue;
      const name = placeNameFromMapsUrl(url.href) || undefined;
      const exact = pointFromMapsUrl(url.href);
      const point = exact ?? pointFromMapsUrl(url.href, { allowViewport: true });
      if (point) return { kind: 'point', point, via: 'link', url: url.href, name, ...(exact ? {} : { approximate: true }) };
      return { kind: 'link', url: url.href, name };
    }
  }
  if (opts.coordinates === false) return { kind: 'none' };
  const point = opts.loose
    ? parseCoordinateText(cleaned, { loose: true })
    : parseCoordinateText(cleaned) ?? parseCoordinateText(cleaned, { loose: true });
  return point ? { kind: 'point', point, via: 'coordinates' } : { kind: 'none' };
}

/** Google Maps searching `query` (an address, or "lat,lng" to drop a pin), in the app language when given. */
export function googleMapsSearchUrl(query: string, lang?: string): string {
  const params = new URLSearchParams({ api: '1', query: String(query || '').trim() });
  if (lang) params.set('hl', lang);
  return `https://www.google.com/maps/search/?${params.toString()}`;
}

export function googleMapsPointUrl(point: GeoPoint, lang?: string): string {
  const rounded = roundPoint(point);
  return googleMapsSearchUrl(`${rounded.latitude},${rounded.longitude}`, lang);
}
