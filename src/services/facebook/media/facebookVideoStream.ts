/**
 * local-media://fb-video/?u=<Facebook CDN file>&a=<account>: plays a Facebook video in the app's own player.
 *
 * The CDN serves the file only with `Referer: https://www.facebook.com/`, as the Facebook player sends it. Without it
 * the answer is a redirect marked `Cross-Origin-Resource-Policy: same-origin`, which Chromium refuses to play
 * (ERR_BLOCKED_BY_RESPONSE.NotSameOrigin). The file is fetched here with that Referer (through the account's proxy
 * when it has one) and streamed to the player; its Range requests are forwarded so seeking works. Only https
 * *.fbcdn.net links are fetched, redirects included, and no cookies are sent.
 */
import axios from 'axios';
import { Readable } from 'stream';
import Logger from '../../../utils/Logger';
import { isFacebookVideoFileUrl, parseFacebookVideoStreamUrl } from '../../../shared/facebook/facebookVideoStream';

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const MAX_HOPS = 3;
/** Wait for the CDN's answer (the body then streams as fast as the player reads it). */
const RESPONSE_TIMEOUT_MS = 20_000;
const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range',
  'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
};
/** CDN answers passed on to the player as they are (the others become 502). */
const PASSED_STATUSES = new Set([403, 404, 410, 416]);

/** The parts of the protocol request used here. */
export interface VideoStreamRequest {
  url: string;
  method?: string;
  headers: { get(name: string): string | null };
}

export interface FacebookVideoStreamOptions {
  /** Proxy agent of the account (undefined = direct connection). */
  agentFor?: (accountId: string) => unknown;
}

function cdnHeaders(range: string | null): Record<string, string> {
  return {
    'user-agent': BROWSER_UA,
    accept: '*/*',
    // The player asks byte ranges: a compressed answer would not match them
    'accept-encoding': 'identity',
    referer: 'https://www.facebook.com/',
    'sec-fetch-dest': 'video',
    'sec-fetch-mode': 'no-cors',
    'sec-fetch-site': 'cross-site',
    ...(range ? { range } : {}),
  };
}

function discard(body: unknown): void {
  try { (body as { destroy?: () => void } | undefined)?.destroy?.(); } catch { /* already closed */ }
}

function failure(status: number, extra: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { ...CORS_HEADERS, ...extra } });
}

/** Answer of a local-media://fb-video/ request: the CDN file streamed with the Range the player asked for. */
export async function streamFacebookVideo(request: VideoStreamRequest, options: FacebookVideoStreamOptions = {}): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  const target = parseFacebookVideoStreamUrl(request.url);
  if (!target) return failure(400);
  let agent: unknown;
  try {
    agent = target.accountId ? options.agentFor?.(target.accountId) : undefined;
  } catch {
    agent = undefined;
  }
  const range = request.headers.get('range');
  let url = target.fileUrl;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    let upstream: any;
    try {
      upstream = await axios.get(url, {
        headers: cdnHeaders(range),
        responseType: 'stream',
        decompress: false,
        maxRedirects: 0,
        timeout: RESPONSE_TIMEOUT_MS,
        validateStatus: () => true,
        ...(agent ? { httpsAgent: agent } : {}),
      });
    } catch (err: any) {
      Logger.warn(`[FacebookVideoStream] CDN request failed (${err?.code || err?.message || err})`);
      return failure(502);
    }
    const status = Number(upstream?.status) || 0;
    const headers: Record<string, unknown> = upstream?.headers || {};
    if (status >= 300 && status < 400) {
      discard(upstream.data);
      let next = '';
      try { next = headers.location ? new URL(String(headers.location), url).toString() : ''; } catch { next = ''; }
      if (!isFacebookVideoFileUrl(next)) {
        Logger.warn(`[FacebookVideoStream] CDN redirect ${status} leads outside the CDN`);
        return failure(502);
      }
      url = next;
      continue;
    }
    const type = String(headers['content-type'] || '');
    if ((status !== 200 && status !== 206) || /^text\//i.test(type)) {
      discard(upstream.data);
      Logger.warn(`[FacebookVideoStream] CDN answered ${status} ${type || '-'}`);
      const contentRange = status === 416 && headers['content-range'] ? { 'Content-Range': String(headers['content-range']) } : {};
      return failure(PASSED_STATUSES.has(status) ? status : 502, contentRange);
    }
    const out: Record<string, string> = { 'Content-Type': type || 'video/mp4', 'Accept-Ranges': 'bytes', ...CORS_HEADERS };
    if (headers['content-length'] !== undefined) out['Content-Length'] = String(headers['content-length']);
    if (headers['content-range']) out['Content-Range'] = String(headers['content-range']);
    return new Response(Readable.toWeb(upstream.data) as unknown as ReadableStream, { status, headers: out });
  }
  Logger.warn('[FacebookVideoStream] too many CDN redirects');
  return failure(502);
}

/** Proxy agent of a connected Facebook account (internal id or Facebook UID); undefined when it has none. */
export function facebookAccountAgent(accountId: string): unknown {
  // Required lazily: the connection manager pulls the whole Facebook service in
  const FacebookConnectionManager = require('../../../utils/connection/FacebookConnectionManager').default;
  let service = FacebookConnectionManager.get(accountId);
  if (!service && /^\d+$/.test(accountId)) {
    const DatabaseService = require('../../database/DatabaseService').default;
    const internalId = DatabaseService.getInstance().getFBAccountByFacebookId(accountId)?.id;
    if (internalId) service = FacebookConnectionManager.get(internalId);
  }
  return service?.videoStreamAgent?.();
}
