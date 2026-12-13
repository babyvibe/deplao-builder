/**
 * Instagram's CDN (*.cdninstagram.com, instagram.*.fbcdn.net) answers with `Cross-Origin-Resource-Policy: same-origin`, so Chromium
 * blocks those pictures in the Deplao window (net::ERR_BLOCKED_BY_RESPONSE.NotSameOrigin) and Instagram avatars stay blank.
 * The header only stops other sites from embedding the file; the main window shows these links on purpose (account, conversation
 * and member avatars are kept as fresh CDN links, like the Facebook account avatar), so it is dropped for the pictures and media
 * the main window itself loads from these hosts. Other windows, frames and resource types keep the response as it is.
 */

/** The fields of details needed by session.webRequest.onHeadersReceived. */
export interface CdnResponseDetails {
  url: string;
  resourceType?: string;
  webContentsId?: number;
  responseHeaders?: Record<string, string | string[]>;
}

const META_CDN_HOST_RE = /(^|\.)(cdninstagram\.com|fbcdn\.net)$/i;
const CORP_HEADER = 'cross-origin-resource-policy';

/**
 * Response headers without the resource policy header, or null when nothing changes.
 * `headers` = headers already rewritten by an earlier step of the same listener (the CSP), else the response's own.
 */
export function relaxCdnResourcePolicy(
  details: CdnResponseDetails,
  headers: Record<string, string | string[]> | null,
  mainWebContentsId: number | null,
): Record<string, string | string[]> | null {
  if (mainWebContentsId == null || details.webContentsId !== mainWebContentsId) return null;
  if (details.resourceType !== 'image' && details.resourceType !== 'media') return null;
  let host = '';
  try { host = new URL(String(details.url || '')).hostname; } catch { return null; }
  if (!META_CDN_HOST_RE.test(host)) return null;
  const source = headers || details.responseHeaders || {};
  const keys = Object.keys(source).filter((k) => k.toLowerCase() === CORP_HEADER);
  if (!keys.length) return null;
  const out: Record<string, string | string[]> = { ...source };
  for (const k of keys) delete out[k];
  return out;
}
