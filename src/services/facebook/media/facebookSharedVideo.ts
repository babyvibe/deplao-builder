/**
 * Shared reel / video cards (msg_type fb.template) carry only a picture and a link: Facebook does not put the video
 * file in the card (the XMA `PlayableUrl` is empty for shares). To play the video inside Deplao, the video's watch page
 * is loaded with the account's own Facebook session, as a browser does when the card is clicked, and the progressive
 * MP4 links are read from the data Facebook embeds in the page:
 *  - current pages: `videoDeliveryResponseFragment.videoDeliveryResponseResult.progressive_urls[]`
 *    (`progressive_url` + `metadata.quality` HD / SD);
 *  - older pages: `browser_native_hd_url` / `browser_native_sd_url` / `playable_url(_quality_hd)` (also under
 *    `videoDeliveryLegacyFields`), `hd_src` / `sd_src`, `og:video`.
 * Share links (share/v, share/r, fb.watch) are followed hop by hop until a link names the video. The watch page
 * (`/watch/?v=<id>&_rdr`, the page yt-dlp opens for reels) is read first, the reel / video page second.
 *
 * Only on a click; one page load at a time per account, at most two full pages per video; an answer is kept until its
 * file link expires (`oe=`), a failure for a few minutes. When no file is found the log tells which keys the page held
 * (counts only, no content). The file links are signed CDN links: the player loads them without cookies.
 */
import axios from 'axios';
import type { FBSessionData } from '../FacebookTypes';
import { fbHeaders, keepFacebookCookie } from '../FacebookSession';
import Logger from '../../../utils/Logger';
import { tr } from '../../../shared/i18n';
import { isFacebookVideoFileUrl } from '../../../shared/facebook/facebookVideoStream';

export { isFacebookVideoFileUrl };

export interface SharedVideoResult {
  success: boolean;
  /** MP4 to play (HD when Facebook has it). */
  url?: string;
  /** Lower quality file, tried when the first one does not play. */
  sdUrl?: string;
  videoId?: string;
  /** Unix ms after which the file links stop working. */
  expiresAt?: number;
  /** Facebook answered with its login page: the account has to log in again. */
  loginRequired?: boolean;
  error?: string;
}

export interface FacebookVideoLink {
  /** Numeric id when the link names the video. */
  videoId?: string;
  /** Reel link. */
  reel?: boolean;
  /** Watch link (/watch/?v=, video.php?v=). */
  watch?: boolean;
  /** fb.watch short link (followed once without the account's cookies). */
  short?: boolean;
}

export interface VideoSources {
  hd?: string;
  sd?: string;
}

const FACEBOOK_HOST = /^(?:[a-z0-9-]+\.)*facebook\.com$/i;
const SHORT_HOST = /^(?:www\.)?fb\.watch$/i;
const VIDEO_ID = /^\d{5,25}$/;

/** Keys of the file links in older page data, best first. */
const SOURCE_KEYS: ReadonlyArray<readonly [string, keyof VideoSources]> = [
  ['browser_native_hd_url', 'hd'],
  ['playable_url_quality_hd', 'hd'],
  ['hd_src_no_ratelimit', 'hd'],
  ['hd_src', 'hd'],
  ['browser_native_sd_url', 'sd'],
  ['playable_url', 'sd'],
  ['sd_src_no_ratelimit', 'sd'],
  ['sd_src', 'sd'],
];
const SOURCE_HINT = /"(?:progressive_url|browser_native_(?:hd|sd)_url|playable_url(?:_quality_hd)?|(?:hd|sd)_src(?:_no_ratelimit)?)"/;
/** Objects visited per page (the data of one page is a few hundred thousand values). */
const WALK_BUDGET = 3_000_000;
/** Ids of the nearest objects above a link that are kept to match the clicked video. */
const ANCESTOR_IDS = 8;

/** Facebook page link (facebook.com, fb.watch) the resolver may open, with the video id when the link names it. */
export function parseFacebookVideoLink(raw: unknown): FacebookVideoLink | null {
  let url: URL;
  try { url = new URL(String(raw ?? '').trim()); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  if (SHORT_HOST.test(host)) return { short: true };
  if (!FACEBOOK_HOST.test(host)) return null;
  const path = url.pathname;
  const reel = /^\/reels?\/(\d{5,25})(?:\/|$)/i.exec(path)?.[1];
  if (reel) return { videoId: reel, reel: true };
  if (/^\/(?:watch\/?|video\.php)$/i.test(path)) {
    const v = url.searchParams.get('v') || '';
    if (VIDEO_ID.test(v)) return { videoId: v, watch: true };
  }
  const pageVideo = /\/videos\/(?:[^/]+\/)*?(\d{5,25})(?:\/|$)/i.exec(path)?.[1];
  if (pageVideo) return { videoId: pageVideo };
  // share/v, share/r, posts, story.php…: the redirects or the page tell the video
  return {};
}

/** A Facebook link on https://www.facebook.com (m. / web. pages answer differently). */
export function wwwFacebookUrl(raw: string): string {
  const url = new URL(raw);
  url.protocol = 'https:';
  if (FACEBOOK_HOST.test(url.hostname)) url.hostname = 'www.facebook.com';
  return url.toString();
}

/** Pages read for a known video: its watch page, then the page the link named (reel / Page video), if different. */
export function videoPagesFor(videoId: string, link: FacebookVideoLink, linkUrl?: string): string[] {
  const pages = [`https://www.facebook.com/watch/?v=${videoId}&_rdr`];
  if (link.reel) pages.push(`https://www.facebook.com/reel/${videoId}/`);
  else if (!link.watch && linkUrl) pages.push(wwwFacebookUrl(linkUrl));
  return pages;
}

/** Same page whatever the tracking parameters: path, plus the video of a watch page. */
function pageKey(raw: string): string {
  try {
    const url = new URL(raw);
    const path = url.pathname.replace(/\/+$/, '').toLowerCase();
    return /^\/(?:watch|video\.php)$/.test(path) ? `${path}?v=${url.searchParams.get('v') || ''}` : path;
  } catch {
    return raw;
  }
}

/** Expiry of a signed Facebook CDN link (`oe` = Unix seconds in hex). */
export function fbcdnLinkExpiry(raw: string): number | undefined {
  try {
    const oe = new URL(raw).searchParams.get('oe') || '';
    return /^[0-9a-f]{6,10}$/i.test(oe) ? parseInt(oe, 16) * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/** Facebook login / checkpoint page (the session is no longer accepted). */
export function isFacebookLoginPage(raw: string): boolean {
  try {
    const url = new URL(raw);
    return FACEBOOK_HOST.test(url.hostname) && /^\/(?:login|checkpoint)(?:[/.?]|$)/i.test(url.pathname);
  } catch {
    return false;
  }
}

function qualityOf(item: any): keyof VideoSources {
  return String(item?.metadata?.quality || '').toLowerCase() === 'hd' ? 'hd' : 'sd';
}

function sourcesOf(node: Record<string, unknown>): VideoSources | null {
  const out: VideoSources = {};
  for (const [key, quality] of SOURCE_KEYS) {
    const value = node[key];
    if (!out[quality] && typeof value === 'string' && isFacebookVideoFileUrl(value)) out[quality] = value;
  }
  // Current pages: videoDeliveryResponseResult.progressive_urls[] = { progressive_url, failure_reason, metadata.quality }
  const progressive = node.progressive_urls;
  if (Array.isArray(progressive)) {
    for (const item of progressive) {
      const url = (item as any)?.progressive_url;
      const quality = qualityOf(item);
      if (!out[quality] && typeof url === 'string' && isFacebookVideoFileUrl(url)) out[quality] = url;
    }
  }
  return out.hd || out.sd ? out : null;
}

function idsOf(node: Record<string, unknown>): string[] {
  return [node.id, node.videoId, node.video_id]
    .map(value => (typeof value === 'string' || typeof value === 'number' ? String(value) : ''))
    .filter(value => VIDEO_ID.test(value));
}

interface Candidate extends VideoSources {
  /** Ids of the object holding the links, then of the objects above it (nearest first). */
  ids: string[];
}

/** Objects of the page data that hold file links, in page order. */
function collectCandidates(root: unknown, out: Candidate[], budget: { left: number }): void {
  const stack: Array<{ node: unknown; inherited: string[] }> = [{ node: root, inherited: [] }];
  while (stack.length && budget.left > 0) {
    budget.left -= 1;
    const { node, inherited } = stack.pop()!;
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push({ node: node[i], inherited });
      continue;
    }
    const obj = node as Record<string, unknown>;
    const own = idsOf(obj);
    const ids = own.length ? [...own, ...inherited].slice(0, ANCESTOR_IDS) : inherited;
    const sources = sourcesOf(obj);
    if (sources) out.push({ ...sources, ids });
    const values = Object.values(obj);
    for (let i = values.length - 1; i >= 0; i--) {
      if (values[i] && typeof values[i] === 'object') stack.push({ node: values[i], inherited: ids });
    }
  }
}

/** The clicked video's links: the objects nearest to its id (legacy fields + delivery result merged). */
function pickCandidate(candidates: Candidate[], videoId?: string): VideoSources | null {
  if (!candidates.length) return null;
  let group: Candidate[] = [];
  if (videoId) {
    let best = Infinity;
    for (const c of candidates) {
      const at = c.ids.indexOf(videoId);
      if (at >= 0 && at < best) best = at;
    }
    if (best !== Infinity) group = candidates.filter(c => c.ids.indexOf(videoId) === best);
  }
  if (!group.length) {
    const first = candidates[0];
    group = first.ids.length ? candidates.filter(c => c.ids[0] === first.ids[0]) : [first];
  }
  const hd = group.find(c => c.hd)?.hd;
  const sd = group.find(c => c.sd)?.sd;
  return hd || sd ? { ...(hd ? { hd } : {}), ...(sd ? { sd } : {}) } : null;
}

function decodeJsonString(raw: string): string {
  try { return String(JSON.parse(`"${raw}"`)); } catch { return ''; }
}

function decodeHtml(value: string): string {
  return value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x2F;/gi, '/').replace(/&#0?39;/g, "'");
}

function tagAttr(tag: string, name: string): string {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return decodeHtml(match?.[1] ?? match?.[2] ?? '');
}

/** `<meta property=… content=…>` / `<link rel=… href=…>` values of the page head. */
function headValues(html: string, attr: 'property' | 'rel', names: readonly string[], valueAttr: 'content' | 'href'): string[] {
  const head = html.slice(0, 400_000);
  const out: string[] = [];
  for (const tag of head.match(/<(?:meta|link)\b[^>]*>/gi) || []) {
    if (names.includes(tagAttr(tag, attr).toLowerCase())) {
      const value = tagAttr(tag, valueAttr);
      if (value) out.push(value);
    }
  }
  return out;
}

/** Pages whose data is not JSON (older layouts): the first links after the video's id, else the first on the page. */
function scanCandidates(html: string, videoId?: string): Candidate[] {
  const starts: number[] = [];
  if (videoId) {
    const at = html.search(new RegExp(`"(?:id|videoId|video_id)"\\s*:\\s*"?${videoId}(?!\\d)`));
    if (at >= 0) starts.push(at);
  }
  starts.push(0);
  for (const start of starts) {
    const part = start ? html.slice(start, start + 200_000) : html;
    const found: VideoSources = {};
    for (const [key, quality] of SOURCE_KEYS) {
      if (found[quality]) continue;
      const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(part);
      const url = match ? decodeHtml(decodeJsonString(match[1])) : '';
      if (isFacebookVideoFileUrl(url)) found[quality] = url;
    }
    const progressive = /"progressive_url"\s*:\s*"((?:[^"\\]|\\.)*)"[^{}]*?"metadata"\s*:\s*\{\s*"quality"\s*:\s*"(\w+)"/g;
    for (const match of part.matchAll(progressive)) {
      const url = decodeHtml(decodeJsonString(match[1]));
      const quality = match[2].toLowerCase() === 'hd' ? 'hd' : 'sd';
      if (!found[quality] && isFacebookVideoFileUrl(url)) found[quality] = url;
    }
    if (found.hd || found.sd) return [{ ...found, ids: [] }];
  }
  const ogVideo = headValues(html, 'property', ['og:video:secure_url', 'og:video:url', 'og:video'], 'content')
    .find(isFacebookVideoFileUrl);
  return ogVideo ? [{ sd: ogVideo, ids: [] }] : [];
}

/**
 * File links of a video page: the object of the page data that holds them (the one of `videoId` when the page holds
 * several, e.g. the next reels), else a plain scan of the page.
 */
export function extractVideoSources(html: string, videoId?: string): VideoSources | null {
  const text = String(html || '');
  if (!text) return null;
  const candidates: Candidate[] = [];
  const budget = { left: WALK_BUDGET };
  for (const match of text.matchAll(/<script\b[^>]*\btype=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = match[1];
    if (!body || !SOURCE_HINT.test(body)) continue;
    try {
      collectCandidates(JSON.parse(body), candidates, budget);
    } catch {
      // Not JSON: the scan below still reads it
    }
  }
  return pickCandidate(candidates, videoId) || pickCandidate(scanCandidates(text, videoId), videoId);
}

/** Video id named by the page itself (canonical link, og:url, then its data), for share links that did not redirect. */
export function videoIdFromPage(html: string): string | undefined {
  for (const value of [
    ...headValues(html, 'rel', ['canonical'], 'href'),
    ...headValues(html, 'property', ['og:url'], 'content'),
  ]) {
    const id = parseFacebookVideoLink(value)?.videoId;
    if (id) return id;
  }
  return /\\?\/reels?\\?\/(\d{5,25})(?!\d)/.exec(html)?.[1]
    || /"(?:videoId|video_id)"\s*:\s*"?(\d{5,25})(?!\d)/.exec(html)?.[1];
}

/** What a page held, for the log when no file was found: size, path and key counts (no content, no ids). */
export function describeVideoPage(html: string, finalUrl: string): string {
  const count = (re: RegExp) => (html.match(re) || []).length;
  let path = '?';
  try { path = new URL(finalUrl).pathname.replace(/\d{5,}/g, 'N'); } catch { /* keep ? */ }
  return [
    `${Math.round(html.length / 1024)} KB`,
    `path ${path}`,
    `json ${count(/<script\b[^>]*application\/json/gi)}`,
    `progressive_url ${count(/"progressive_url"/g)}`,
    `browser_native ${count(/"browser_native_(?:hd|sd)_url"/g)}`,
    `playable_url ${count(/"playable_url(?:_quality_hd)?"/g)}`,
    `hd_src ${count(/"(?:hd|sd)_src"/g)}`,
    `dash ${count(/"dash_manifest(?:s|_urls?)?"|"manifest_xml"/g)}`,
    `hls ${count(/"hls_playlist_urls?"/g)}`,
    `videoId ${count(/"(?:videoId|video_id)"/g)}`,
    `login ${count(/id="login_form"|"is_logged_out"\s*:\s*true/g)}`,
  ].join(', ');
}

export interface SharedVideoContext {
  accountId: string;
  /** The account's web session (cookies), null when it is not connected. */
  session(): FBSessionData | null;
  /** The account's proxy agent, if any. */
  httpsAgent(): any;
}

export interface SharedVideoOptions {
  now?: () => number;
  /** Pause between two page loads of the account. */
  gapMs?: number;
}

const TTL_MAX_MS = 6 * 3_600_000;
const TTL_DEFAULT_MS = 3_600_000;
const EXPIRY_MARGIN_MS = 2 * 60_000;
const FAILURE_TTL_MS = 3 * 60_000;
const CACHE_MAX = 200;
const PAGE_GAP_MS = 800;
const PAGE_TIMEOUT_MS = 20_000;
const PAGE_MAX_BYTES = 15 * 1024 * 1024;
const MAX_HOPS = 5;
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

interface LoadedPage {
  html?: string;
  finalUrl: string;
  loginRequired?: boolean;
  error?: string;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** One per Facebook account (FacebookService.resolveSharedVideo). */
export class FacebookSharedVideoResolver {
  private readonly cache = new Map<string, { result: SharedVideoResult; until: number }>();
  private readonly inFlight = new Map<string, Promise<SharedVideoResult>>();
  private queue: Promise<unknown> = Promise.resolve();
  private lastPageAt = 0;
  private readonly now: () => number;
  private readonly gapMs: number;

  constructor(private readonly ctx: SharedVideoContext, options: SharedVideoOptions = {}) {
    this.now = options.now || Date.now;
    this.gapMs = options.gapMs ?? PAGE_GAP_MS;
  }

  /** The MP4 of a shared reel / video link. `force` skips the kept answer (its file did not play). */
  resolve(rawUrl: string, force = false): Promise<SharedVideoResult> {
    const url = String(rawUrl || '').trim();
    const link = parseFacebookVideoLink(url);
    if (!link) return Promise.resolve({ success: false, error: tr('Đây không phải link video Facebook') });
    const key = link.videoId ? `v:${link.videoId}` : `u:${url}`;
    const kept = this.cache.get(key);
    if (!force && kept && kept.until > this.now()) return Promise.resolve(kept.result);
    const running = this.inFlight.get(key);
    if (running) return running;
    const task = this.enqueue(() => this.load(url, link))
      .catch((err: any): SharedVideoResult => {
        Logger.warn(`[FacebookSharedVideo:${this.ctx.accountId}] resolve failed: ${err?.message || err}`);
        return { success: false, error: tr('Không lấy được video từ Facebook') };
      })
      .then((result) => {
        this.remember(key, result);
        return result;
      })
      .finally(() => { this.inFlight.delete(key); });
    this.inFlight.set(key, task);
    return task;
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      const wait = this.lastPageAt + this.gapMs - this.now();
      if (wait > 0) await sleep(wait);
      try {
        return await run();
      } finally {
        this.lastPageAt = this.now();
      }
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private remember(key: string, result: SharedVideoResult): void {
    const now = this.now();
    const until = result.success ? (result.expiresAt || now) - EXPIRY_MARGIN_MS : now + FAILURE_TTL_MS;
    this.cache.delete(key);
    if (until <= now) return;
    this.cache.set(key, { result, until });
    while (this.cache.size > CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  private loginRequired(): SharedVideoResult {
    return { success: false, loginRequired: true, error: tr('Facebook yêu cầu đăng nhập lại tài khoản này') };
  }

  private async load(url: string, first: FacebookVideoLink): Promise<SharedVideoResult> {
    const cookie = this.ctx.session()?.cookieFacebook;
    if (!cookie) return { success: false, error: tr('Tài khoản Facebook chưa kết nối') };
    const notFound = tr('Không lấy được video (video riêng tư hoặc đã bị xoá)');
    let link = first;
    let linkUrl = url;
    if (link.short) {
      const target = await this.followShortLink(url);
      const next = target ? parseFacebookVideoLink(target) : null;
      if (!target || !next || next.short) return { success: false, error: tr('Không mở được link video này') };
      link = next;
      linkUrl = target;
    }
    const read = new Set<string>();
    let lastError = '';
    let videoId = link.videoId;
    if (!videoId) {
      // share/v, share/r, posts…: the redirects name the video; a page that does not redirect is searched itself
      const landing = await this.followRedirects(wwwFacebookUrl(linkUrl), cookie);
      if (landing.loginRequired) return this.loginRequired();
      const named = parseFacebookVideoLink(landing.finalUrl);
      videoId = named?.videoId || (landing.html ? videoIdFromPage(landing.html) : undefined);
      if (named?.videoId) {
        link = named;
        linkUrl = landing.finalUrl;
      }
      if (landing.html) {
        read.add(pageKey(landing.finalUrl));
        const sources = extractVideoSources(landing.html, videoId);
        if (sources) return this.answer(sources, videoId);
        if (!videoId) {
          Logger.warn(`[FacebookSharedVideo:${this.ctx.accountId}] the page names no video: ${describeVideoPage(landing.html, landing.finalUrl)}`);
        }
      } else if (landing.error) {
        lastError = landing.error;
      }
      if (!videoId) return { success: false, error: lastError || notFound };
    }
    for (const pageUrl of videoPagesFor(videoId, link, linkUrl)) {
      if (read.has(pageKey(pageUrl))) continue;
      const page = await this.fetchPage(pageUrl, cookie);
      if (page.loginRequired) return this.loginRequired();
      if (!page.html) {
        lastError = page.error || lastError;
        continue;
      }
      read.add(pageKey(page.finalUrl));
      const sources = extractVideoSources(page.html, videoId);
      if (sources) return this.answer(sources, videoId);
      Logger.warn(`[FacebookSharedVideo:${this.ctx.accountId}] no file on the page: ${describeVideoPage(page.html, page.finalUrl)}`);
    }
    return { success: false, videoId, error: lastError || notFound };
  }

  private answer(sources: VideoSources, videoId?: string): SharedVideoResult {
    const url = (sources.hd || sources.sd)!;
    const now = this.now();
    const expiries = [sources.hd, sources.sd]
      .map(link => (link ? fbcdnLinkExpiry(link) : undefined))
      .filter((value): value is number => !!value);
    const expiresAt = Math.min(expiries.length ? Math.min(...expiries) : now + TTL_DEFAULT_MS, now + TTL_MAX_MS);
    Logger.log(`[FacebookSharedVideo:${this.ctx.accountId}] video ${videoId || '?'} → ${sources.hd ? 'HD' : 'SD'}`);
    return {
      success: true,
      url,
      ...(sources.sd && sources.sd !== url ? { sdUrl: sources.sd } : {}),
      ...(videoId ? { videoId } : {}),
      expiresAt,
    };
  }

  private request(url: string, headers: Record<string, string>, maxRedirects: number) {
    const agent = this.ctx.httpsAgent();
    return axios.get(url, {
      headers,
      maxRedirects,
      timeout: PAGE_TIMEOUT_MS,
      maxContentLength: PAGE_MAX_BYTES,
      responseType: 'text',
      transformResponse: [(data: any) => data],
      validateStatus: (status: number) => status >= 200 && status < 400,
      // www.facebook.com pages may redirect to web.facebook.com: keep the account cookie there
      ...(headers.cookie ? { beforeRedirect: keepFacebookCookie(headers.cookie) } : {}),
      ...(agent ? { httpsAgent: agent } : {}),
    });
  }

  private failedLoad(pageUrl: string, err: any): LoadedPage {
    const status = err?.response?.status;
    Logger.warn(`[FacebookSharedVideo:${this.ctx.accountId}] page load failed (${status || err?.code || err?.message})`);
    return {
      finalUrl: pageUrl,
      error: status === 404 || status === 410 ? tr('Video không còn trên Facebook') : tr('Không tải được trang video Facebook'),
    };
  }

  /** fb.watch → facebook.com: one hop without the account's cookies (they belong to facebook.com only). */
  private async followShortLink(url: string): Promise<string | null> {
    try {
      const response = await this.request(url, { 'user-agent': BROWSER_UA, accept: 'text/html' }, 0);
      const location = response.headers?.location;
      return location ? new URL(String(location), url).toString() : null;
    } catch (err: any) {
      Logger.warn(`[FacebookSharedVideo:${this.ctx.accountId}] short link failed (${err?.response?.status || err?.code || err?.message})`);
      return null;
    }
  }

  /**
   * Share link → the link that names the video, one redirect at a time (the page it names is not downloaded here).
   * A hop that does not redirect returns its page, which is searched itself.
   */
  private async followRedirects(start: string, cookie: string): Promise<LoadedPage> {
    let current = start;
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      let response: any;
      try {
        response = await this.request(current, fbHeaders(cookie), 0);
      } catch (err) {
        return this.failedLoad(current, err);
      }
      const location = response.status >= 300 ? response.headers?.location : undefined;
      if (!location) {
        if (isFacebookLoginPage(current)) return { finalUrl: current, loginRequired: true };
        return { html: typeof response.data === 'string' ? response.data : '', finalUrl: current };
      }
      const next = new URL(String(location), current).toString();
      if (isFacebookLoginPage(next)) return { finalUrl: next, loginRequired: true };
      const link = parseFacebookVideoLink(next);
      if (!link || link.short) return { finalUrl: next, error: tr('Không mở được link video này') };
      if (link.videoId) return { finalUrl: next };
      current = next;
    }
    return { finalUrl: current, error: tr('Không mở được link video này') };
  }

  private async fetchPage(pageUrl: string, cookie: string): Promise<LoadedPage> {
    try {
      const response = await this.request(pageUrl, fbHeaders(cookie), MAX_HOPS);
      const finalUrl = String(response.request?.res?.responseUrl || response.request?.responseURL || pageUrl);
      if (isFacebookLoginPage(finalUrl)) return { finalUrl, loginRequired: true };
      return { html: typeof response.data === 'string' ? response.data : '', finalUrl };
    } catch (err) {
      return this.failedLoad(pageUrl, err);
    }
  }
}
