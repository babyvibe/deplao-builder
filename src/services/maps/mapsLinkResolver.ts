/**
 * Follows a map link to its coordinates (main process): Google Maps share links (maps.app.goo.gl, goo.gl/maps, g.page)
 * and place links without coordinates in the URL.
 *
 * Only a plain GET with a browser user agent: no cookies, no key, nothing about the shop. Redirects are followed by hand
 * and only to map hosts (a link from a chat message cannot make Deplao call another server), the body read is capped
 * and the whole lookup has a timeout.
 */
import {
  isMapsUrl, placeNameFromMapsUrl, pointFromMapsUrl, type GeoPoint,
} from '../../shared/maps/googleMapsLink';

const MAX_HOPS = 6;
const TIMEOUT_MS = 8000;
const MAX_BODY_BYTES = 512 * 1024;

const FOLLOWABLE_HOST = new RegExp([
  '(^|\\.)google\\.(com|com\\.[a-z]{2}|co\\.[a-z]{2}|[a-z]{2})$',
  '^(maps\\.app\\.)?goo\\.gl$',
  '^g\\.page$',
  '^share\\.google$',
  '^(beta\\.)?maps\\.apple(\\.com)?$',
  '^(www\\.|ul\\.)?waze\\.com$',
  '^(www\\.)?openstreetmap\\.org$',
  '^osm\\.org$',
].join('|'), 'i');

export type ResolveMapsLinkResult =
  /** `approximate`: only the map center of a link the user pasted (no pin), worth a look on the map. */
  | { ok: true; point: GeoPoint; url: string; name?: string; approximate?: boolean }
  /** `url` / `name`: the last map link reached, for opening it on the in-app map (a browser resolves the place). */
  | { ok: false; code: 'NOT_MAPS_LINK' | 'NO_COORDINATES' | 'NETWORK'; url?: string; name?: string };

interface FetchResponseLike {
  status: number;
  headers: { get(name: string): string | null };
  body?: unknown;
  text?: () => Promise<string>;
}

export type MapsFetch = (url: string, init: {
  method: 'GET';
  redirect: 'manual';
  headers: Record<string, string>;
  signal: AbortSignal;
}) => Promise<FetchResponseLike>;

export function isFollowableMapsHost(host: string): boolean {
  return FOLLOWABLE_HOST.test(String(host || '').toLowerCase());
}

function userAgent(): string {
  const chrome = process.versions.chrome || '140.0.0.0';
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

function htmlUnescape(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/\\u0026/g, '&')
    .replace(/\\u003d/gi, '=')
    .replace(/\\\//g, '/');
}

/**
 * Coordinates a Google Maps page states for itself (og:url / canonical link with a pin).
 * Never the static map preview or the initial map view: for a link Google does not resolve on its server, both are the
 * requester's IP area (probe 12-13: a Hồ Hoàn Kiếm link answered Cầu Giấy), which would send a driver to the wrong place.
 * Other map links of the page (nearby places) are never read either.
 */
export function pointFromMapsHtml(html: string): GeoPoint | null {
  const text = htmlUnescape(String(html || ''));
  const linkTags = [
    /<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:url["']/i,
    /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i,
  ];
  for (const pattern of linkTags) {
    const match = text.match(pattern);
    const point = match ? pointFromMapsUrl(match[1]) : null;
    if (point) return point;
  }
  return null;
}

async function readCapped(res: FetchResponseLike, max: number): Promise<string> {
  const body = res.body as { getReader?: () => any } | undefined;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      while (size < max) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        const chunk = Buffer.from(value);
        chunks.push(chunk);
        size += chunk.byteLength;
      }
    } finally {
      try { await reader.cancel(); } catch { /* stream already closed */ }
    }
    return Buffer.concat(chunks).subarray(0, max).toString('utf8');
  }
  if (typeof res.text === 'function') return (await res.text()).slice(0, max);
  return '';
}

function found(point: GeoPoint, url: string, name?: string | null, approximate = false): ResolveMapsLinkResult {
  return { ok: true, point, url, ...(name ? { name } : {}), ...(approximate ? { approximate } : {}) };
}

function notFound(code: 'NO_COORDINATES' | 'NETWORK', url: string, name?: string | null): ResolveMapsLinkResult {
  return { ok: false, code, url, ...(name ? { name } : {}) };
}

/**
 * Coordinates of a map link: read from the URL when it has them, else by following its redirects (≤ 6 hops, 8 s).
 * A page reached without a pin in its URL is not guessed from (see pointFromMapsHtml): the caller offers the in-app map.
 */
export async function resolveMapsLink(href: string, deps: { fetch?: MapsFetch } = {}): Promise<ResolveMapsLinkResult> {
  let start: URL;
  try {
    start = new URL(String(href || '').trim());
  } catch {
    return { ok: false, code: 'NOT_MAPS_LINK' };
  }
  if (!/^https?:$/.test(start.protocol) || !isMapsUrl(start)) return { ok: false, code: 'NOT_MAPS_LINK' };

  let name = placeNameFromMapsUrl(start.href);
  const exact = pointFromMapsUrl(start.href);
  if (exact) return found(exact, start.href, name);
  const center = pointFromMapsUrl(start.href, { allowViewport: true });
  if (center) return found(center, start.href, name, true);

  const fetchImpl: MapsFetch | undefined = deps.fetch ?? (globalThis as any).fetch;
  if (typeof fetchImpl !== 'function') return notFound('NETWORK', start.href, name);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const headers = {
    'user-agent': userAgent(),
    accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
    'accept-language': 'vi,en;q=0.8',
  };
  let current = start;
  try {
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const res = await fetchImpl(current.href, { method: 'GET', redirect: 'manual', headers, signal: controller.signal });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) break;
        const next = new URL(location, current);
        if (!/^https?:$/.test(next.protocol) || !isFollowableMapsHost(next.hostname)) break;
        // Consent wall (some regions): the place link waits in `continue`.
        const consent = /^consent\./i.test(next.hostname) ? next.searchParams.get('continue') : null;
        const target = consent || next.href;
        name = placeNameFromMapsUrl(target) || name;
        const point = pointFromMapsUrl(target);
        if (point) return found(point, target, name);
        if (consent) {
          if (isMapsTarget(consent)) current = new URL(consent);
          break;
        }
        current = next;
        continue;
      }
      if (res.status >= 200 && res.status < 300) {
        const point = pointFromMapsHtml(await readCapped(res, MAX_BODY_BYTES));
        if (point) return found(point, current.href, name);
      }
      break;
    }
    return notFound('NO_COORDINATES', current.href, name);
  } catch {
    return notFound('NETWORK', current.href, name);
  } finally {
    clearTimeout(timer);
  }
}

function isMapsTarget(href: string): boolean {
  try {
    const url = new URL(href);
    return /^https?:$/.test(url.protocol) && isMapsUrl(url);
  } catch {
    return false;
  }
}
