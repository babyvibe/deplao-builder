/**
 * FacebookSession.ts
 * Ported from Python _core/_session.py
 * Initialize the Facebook session from the cookie: parse fb_dtsg, jazoest, FacebookID, etc.
 */

import axios from 'axios';
import { FBSessionData } from './FacebookTypes';
import { dataSplit, parseFBResponse } from './FacebookUtils';
import Logger from '../../utils/Logger';

const FB_HOME_URL = 'https://www.facebook.com/';
/** The endpoint the web app itself calls to renew fb_dtsg. */
const FB_DTSG_URL = 'https://www.facebook.com/ajax/dtsg/?__a=true';

/**
 * Fields that must be parseable for the session to be valid. sessionID is still read but not required: nothing uses it
 * (the MQTT listener makes its own) and newer pages no longer carry it.
 */
const REQUIRED_SESSION_FIELDS: (keyof FBSessionData)[] = [
  'fb_dtsg', 'jazoest', 'FacebookID', 'clientRevision',
];

// Parse order: [name, startDelimiter, endDelimiter]. fb_dtsg has its own parser (parseFbDtsg).
const SESSION_FIELDS: [keyof FBSessionData, string, string][] = [
  ['fb_dtsg_ag',      'async_get_token":"',              '"'],
  ['jazoest',         'jazoest=',                        '"'],
  ['hash',            'hash":"',                         '"'],
  ['sessionID',       'sessionId":"',                    '"'],
  ['FacebookID',      '"actorID":"',                     '"'],
  ['clientRevision',  'client_revision":',               ','],
];

/**
 * Where a page may carry fb_dtsg, in order. Older pages put it in DTSGInitialData; newer ones leave that define empty
 * ({}) and send the token only in DTSGInitData, next to async_get_token. Key order inside the object is not fixed.
 */
const FB_DTSG_SOURCES: [string, RegExp][] = [
  ['DTSGInitialData', /"DTSGInitialData",\[\],\{[^{}]*?"token":"([^"]+)"/],
  ['DTSGInitData', /"DTSGInitData",\[\],\{[^{}]*?"token":"([^"]+)"/],
  ['dtsg', /"dtsg":\{[^{}]*?"token":"([^"]+)"/],
  ['fb_dtsg input', /name="fb_dtsg" value="([^"]+)"/],
  ['fb_dtsg field', /"name":"fb_dtsg","value":"([^"]+)"/],
];

/** fb_dtsg from the homepage HTML and where it was found; null when the page carries none (logged out). */
export function parseFbDtsg(html: string): { token: string; source: string } | null {
  for (const [source, re] of FB_DTSG_SOURCES) {
    const match = re.exec(html);
    if (match?.[1]) return { token: match[1], source };
  }
  return null;
}

/** jazoest as the web app computes it from fb_dtsg: "2" followed by the sum of the character codes. */
export function computeJazoest(fbDtsg: string): string {
  let sum = 0;
  for (let i = 0; i < fbDtsg.length; i++) sum += fbDtsg.charCodeAt(i);
  return `2${sum}`;
}

/** Short page description for the error log: host + path and what each DTSG define holds, never a token value. */
export function describeHomepage(html: string, url?: string): string {
  let where = '?';
  try {
    const u = new URL(url || '');
    where = `${u.host}${u.pathname}`;
  } catch { /* unknown address */ }
  const define = (name: string): string => {
    const at = html.indexOf(`"${name}",[],{`);
    if (at === -1) return 'none';
    return /^"[A-Za-z]+",\[\],\{[^{}]*?"token":"[^"]+"/.test(html.slice(at, at + 400)) ? 'token' : 'empty';
  };
  return `page ${where}, DTSGInitialData ${define('DTSGInitialData')}, DTSGInitData ${define('DTSGInitData')}`;
}

/** A real account id: logged-out pages say actorID "0". */
function isLoggedInActor(id: unknown): boolean {
  const value = String(id ?? '').trim();
  return /^\d+$/.test(value) && value !== '0';
}

/** fb_dtsg places already reported in the log (once per run, not on every health check). */
const reportedDtsgSources = new Set<string>();

function hasValue(value: any): boolean {
  return value != null && String(value).trim() !== '';
}

/**
 * Full browser-like headers cho Facebook requests
 */
export function fbHeaders(cookie: string): Record<string, string> {
  return {
    'authority': 'www.facebook.com',
    'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
    'accept-language': 'vi-VN,vi;q=0.9,en-US;q=0.6,en;q=0.5',
    'cache-control': 'max-age=0',
    'cookie': cookie,
    'sec-ch-ua': '"Chromium";v="140", "Not=A?Brand";v="24", "Google Chrome";v="140"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'sec-fetch-dest': 'document',
    'sec-fetch-mode': 'navigate',
    'sec-fetch-site': 'same-origin',
    'upgrade-insecure-requests': '1',
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  };
}

/** Hosts that get the account cookie, as a browser sends .facebook.com cookies (www, web, m, mbasic, ...). */
const FACEBOOK_COOKIE_HOST = /(^|\.)facebook\.com$/i;

function cookieJar(cookie: string): Map<string, string> {
  const jar = new Map<string, string>();
  for (const part of String(cookie || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (name) jar.set(name, part.slice(eq + 1).trim());
  }
  return jar;
}

/**
 * axios `beforeRedirect` that keeps the account cookie on redirects between facebook.com hosts. In some regions Facebook
 * sends page loads from www.facebook.com to web.facebook.com, and follow-redirects drops the Cookie header on every
 * redirect to another host, so those pages came back logged out (no fb_dtsg, actorID "0"). Cookies the redirect sets
 * are added, the account's own are never replaced; a redirect off facebook.com (CDN) or to http never gets the cookie.
 */
export function keepFacebookCookie(
  cookie: string,
): (options: Record<string, any>, response?: { headers?: Record<string, unknown> }) => void {
  const jar = cookieJar(cookie);
  return (options, response) => {
    const setCookie = response?.headers?.['set-cookie'];
    for (const raw of Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []) {
      const first = String(raw).split(';')[0];
      const eq = first.indexOf('=');
      const name = eq > 0 ? first.slice(0, eq).trim() : '';
      const value = eq > 0 ? first.slice(eq + 1).trim() : '';
      if (name && value && value !== 'deleted' && !jar.has(name)) jar.set(name, value);
    }
    const headers: Record<string, any> = options.headers || (options.headers = {});
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'cookie') delete headers[key];
    }
    if (options.protocol === 'https:' && FACEBOOK_COOKIE_HOST.test(String(options.hostname || '')) && jar.size > 0) {
      headers.cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
    }
  };
}

/**
 * Fetch the Facebook homepage HTML with all required headers
 * @throws Error if the HTTP request fails
 */
export async function fetchFBHomepage(cookie: string, httpsAgent?: any): Promise<string> {
  return (await fetchHomepage(cookie, httpsAgent)).html;
}

/** Homepage HTML and the address it ended on after redirects (www → web.facebook.com, checkpoint, login …). */
async function fetchHomepage(cookie: string, httpsAgent?: any): Promise<{ html: string; url: string }> {
  try {
    const response = await axios.get(FB_HOME_URL, {
      headers: fbHeaders(cookie),
      withCredentials: false,
      timeout: 60000,
      beforeRedirect: keepFacebookCookie(cookie),
      ...(httpsAgent ? { httpsAgent } : {}),
    });
    return { html: response.data as string, url: String(response.request?.res?.responseUrl || FB_HOME_URL) };
  } catch (err: any) {
    const status = err.response?.status ?? '?';
    const msg = err.message || 'Unknown error';
    throw new Error(`[FacebookSession] Cannot fetch Facebook homepage (HTTP ${status}): ${msg}`);
  }
}

/** Last resort when the page shows a logged-in account but carries no fb_dtsg. */
async function fetchDtsgFromAjax(cookie: string, httpsAgent?: any): Promise<string | null> {
  try {
    const response = await axios.get(FB_DTSG_URL, {
      headers: { ...fbHeaders(cookie), accept: '*/*', 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors' },
      timeout: 30000,
      responseType: 'text',
      beforeRedirect: keepFacebookCookie(cookie),
      ...(httpsAgent ? { httpsAgent } : {}),
    });
    const token = parseFBResponse(String(response.data ?? ''))?.payload?.token;
    return typeof token === 'string' && token ? token : null;
  } catch (err: any) {
    Logger.warn(`[FacebookSession] fb_dtsg from /ajax/dtsg failed: ${err.message}`);
    return null;
  }
}

/**
 * Initialize the session from a cookie string
 * Returns FBSessionData with all the information needed for every request.
 *
 * Ported from Python _core/_session.py dataGetHome(), including:
 * - Parse all session fields from the homepage HTML
 * - Validate REQUIRED_SESSION_FIELDS
 * - Throw an error if a required field is missing or the HTTP request fails
 *
 * @throws Error if the homepage cannot be fetched or required session fields are missing
 */
export async function initSession(cookie: string, httpsAgent?: any): Promise<FBSessionData> {
  let page: { html: string; url: string };
  try {
    page = await fetchHomepage(cookie, httpsAgent);
  } catch (err: any) {
    Logger.error(err.message);
    throw err;
  }
  const html = typeof page.html === 'string' ? page.html : String(page.html ?? '');

  const result: Partial<FBSessionData> = {};
  const parseErrors: string[] = [];

  for (const [name, start, end] of SESSION_FIELDS) {
    try {
      result[name] = dataSplit(html, start, end);
    } catch {
      parseErrors.push(name);
      result[name] = null as any;
    }
  }

  const loggedIn = isLoggedInActor(result.FacebookID);
  const fromPage = parseFbDtsg(html);
  let dtsgSource = fromPage?.source ?? '';
  result.fb_dtsg = fromPage?.token ?? (null as any);
  if (!fromPage && loggedIn) {
    const token = await fetchDtsgFromAjax(cookie, httpsAgent);
    if (token) {
      result.fb_dtsg = token;
      dtsgSource = '/ajax/dtsg';
    }
  }
  if (!hasValue(result.fb_dtsg)) {
    parseErrors.unshift('fb_dtsg');
  } else if (dtsgSource !== 'DTSGInitialData' && !reportedDtsgSources.has(dtsgSource)) {
    reportedDtsgSources.add(dtsgSource);
    Logger.info(`[FacebookSession] fb_dtsg read from ${dtsgSource}`);
  }
  // jazoest is derived from fb_dtsg: compute it when the page does not carry it
  if (!hasValue(result.jazoest) && hasValue(result.fb_dtsg)) result.jazoest = computeJazoest(String(result.fb_dtsg));

  result.cookieFacebook = cookie;

  // Validate required fields (ported from Python REQUIRED_SESSION_FIELDS)
  const missing = REQUIRED_SESSION_FIELDS.filter((f) => !hasValue(result[f]));
  if (missing.length > 0) {
    const errMsg = `[FacebookSession] Missing required session fields: ${missing.join(', ')}`
      + (parseErrors.length > 0 ? ` (parse errors: ${parseErrors.join(', ')})` : '')
      + ` [${describeHomepage(html, page.url)}, ${loggedIn ? 'logged in' : 'logged out'}]`;
    Logger.error(errMsg);
    const error = new Error(errMsg) as Error & { loggedInPage?: boolean };
    // The page still shows a logged-in account: the cookie is alive, only the page is not understood
    error.loggedInPage = loggedIn;
    throw error;
  }

  // Validate that FacebookID is numeric (ported from Python)
  const fbId = String(result.FacebookID || '').trim();
  if (fbId && !fbId.match(/^\d+$/)) {
    throw new Error(`[FacebookSession] FacebookID is not numeric: ${fbId}`);
  }

  return result as FBSessionData;
}

/**
 * Check whether the cookie is still alive
 * Cookie alive = a FacebookID can be parsed from the homepage
 */
export async function checkCookieAlive(cookie: string, httpsAgent?: any): Promise<boolean> {
  try {
    await initSession(cookie, httpsAgent);
    // initSession() has already validated the required fields + FacebookID; if it does not throw, it is OK
    return true;
  } catch (err: any) {
    Logger.warn(`[FacebookSession] checkCookieAlive error: ${err.message}`);
    return false;
  }
}

/**
 * Log in with username/password (mobile/Android via b-graph or Messenger Lite).
 * Only returns the minimal session cookies (c_user, xs, datr, fr). When www.facebook.com is opened
 * in a browser it sets more web cookies (sb, wd, presence, ...) via Set-Cookie; without them the
 * /api/graphql/ endpoint (used for data scanning) may reject the session. This function opens the
 * homepage once, collects the new cookies from Set-Cookie and merges them into the original cookie string:
 * it does NOT overwrite existing cookies (keeps c_user/xs/datr/fr).
 * Errors are not thrown: it returns the original cookies if no extra cookies can be fetched.
 */
export async function augmentWebCookies(cookie: string, httpsAgent?: any): Promise<string> {
  const merged = new Map<string, string>();
  for (const part of cookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      const key = part.slice(0, eq).trim();
      if (key) merged.set(key, part.slice(eq + 1).trim());
    }
  }

  try {
    const response = await axios.get(FB_HOME_URL, {
      headers: fbHeaders(cookie),
      maxRedirects: 5,
      timeout: 60000,
      beforeRedirect: keepFacebookCookie(cookie),
      ...(httpsAgent ? { httpsAgent } : {}),
    });

    const setCookies = response.headers?.['set-cookie'];
    if (Array.isArray(setCookies)) {
      // Only skip cookie attributes (expires/domain/path/...), not cookie names.
      const attributeRe = /^(expires|domain|path|max-age|samesite|secure|httponly|priority|version|comment)$/i;
      for (const raw of setCookies) {
        const first = String(raw).split(';')[0];
        const eq = first.indexOf('=');
        if (eq <= 0) continue;
        const key = first.slice(0, eq).trim();
        const value = first.slice(eq + 1).trim();
        if (!key || !value || attributeRe.test(key)) continue;
        // Only add missing cookies; do not overwrite the existing auth cookies.
        if (!merged.has(key)) merged.set(key, value);
      }
    }
  } catch (err: any) {
    Logger.warn(`[FacebookSession] augmentWebCookies: ${err.message}`);
  }

  return [...merged.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

/**
 * Decode HTML entities and Unicode escapes
 */
function decodeHtmlEntities(text: string): string {
  if (!text) return text;
  return text
    .replace(/&#039;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\\u([0-9a-fA-F]{4})/g, (_: string, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Get the name and avatar from the Facebook homepage HTML
 * - Avatar: parsed from the <image xlink:href="..."> tag in the homepage
 * - Name: parsed from "NAME":"..." in the homepage HTML
 * @param html  HTML returned by the facebook.com homepage (requires the correct Accept header)
 */
export async function fetchBasicProfileFromHome(html: string): Promise<{ name: string; avatarUrl: string }> {
  let name = '';
  let avatarUrl = '';

  // ── Avatar: parsed from the <image xlink:href="..."> tag in the homepage ──────
  try {
    const imgMatch = html.match(/xlink:href="(https:\/\/scontent[^"]+)"/);
    if (imgMatch?.[1]) {
      avatarUrl = decodeHtmlEntities(imgMatch[1]);
    }
  } catch {}

  // Fallback: profile_pic_uri trong JSON
  if (!avatarUrl) {
    try {
      const picMatch = html.match(/"profile_pic_uri":"([^"]+)"/);
      if (picMatch?.[1]) {
        avatarUrl = picMatch[1].replace(/\\\//g, '/');
      }
    } catch {}
  }

  // ── Name: "NAME":"<display name>" from the homepage HTML ─────────────────────
  try {
    const nameMatch = html.match(/"NAME":"(.*?)"/);
    if (nameMatch?.[1] && !nameMatch[1].match(/^\d+$/) && nameMatch[1].length < 100) {
      name = decodeHtmlEntities(nameMatch[1]);
    }
  } catch {}

  // Fallback: "SHORT_NAME"
  if (!name) {
    try {
      const shortMatch = html.match(/"SHORT_NAME":"(.*?)"/);
      if (shortMatch?.[1] && !shortMatch[1].match(/^\d+$/) && shortMatch[1].length < 100) {
        name = decodeHtmlEntities(shortMatch[1]);
      }
    } catch {}
  }

  return { name, avatarUrl };
}

/**
 * Legacy HTML scraper. It is not identity-safe because Facebook profile pages
 * may redirect or hydrate a different person. Do not persist a contact name
 * from this function; use FacebookUserInfo.getFacebookUserInfo instead.
 *
 * Strategy:
 *   1. www.facebook.com/profile.php?id={userId} - parse xlink:href or profile_pic_uri
 *   2. Fallback: mbasic.facebook.com/{userId} - lightweight HTML, parse <img src>
 */
export async function fetchUserAvatarFromProfile(cookie: string, userId: string, httpsAgent?: any): Promise<string | null> {
  // The /picture route is bound to the requested numeric ID, unlike a
  // hydrated profile document which can describe the currently acting Page.
  return getFacebookAvatarById(cookie, userId, httpsAgent);
}

/**
 * Resolve an avatar through Facebook's ID-bound `/picture` route.
 *
 * This works for both people and Pages and only accepts a CDN redirect.  It is
 * deliberately separate from the legacy profile-HTML parser: an HTML page can
 * be hydrated for the logged-in/acting account, while this route is addressed
 * to the requested entity ID.
 */
export async function getFacebookAvatarById(cookie: string, userId: string, httpsAgent?: any): Promise<string | null> {
  if (!/^\d+$/.test(String(userId).trim())) return null;
  return tryFetchCdnRedirect(cookie, String(userId).trim(), httpsAgent);
}

/**
 * Legacy HTML profile fetch. Do not use for contact identity.
 * - Avatar: parse <image style="height:168px;width:168px"> xlink:href
 * - Name: parse <h1> → <div role="button"> → text content
 */
export async function getUserInfoFacebookHtml(cookie: string, userId: string, httpsAgent?: any): Promise<{ name: string; avatarUrl: string } | null> {
  try {
    const response = await axios.get(`https://www.facebook.com/${userId}`, {
      headers: { ...fbHeaders(cookie), 'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
      timeout: 30000,
      maxRedirects: 5,
      beforeRedirect: keepFacebookCookie(cookie),
      ...(httpsAgent ? { httpsAgent } : {}),
    });
    const html = response.data as string;

    let name = '';
    let avatarUrl = '';

    // ── Avatar: <image style="height:168px;width:168px"> xlink:href ────────
    const imgTagRe = /<image[^>]*style="[^"]*height:\s*168px[^"]*width:\s*168px[^"]*"[^>]*>/i;
    const imgTagMatch = html.match(imgTagRe);
    if (imgTagMatch) {
      const hrefMatch = imgTagMatch[0].match(/xlink:href="(https:\/\/[^"]+)"/);
      if (hrefMatch?.[1]) avatarUrl = decodeHtmlEntities(hrefMatch[1]);
    }

    // Fallback avatar: collect all xlink:href → last
    if (!avatarUrl) {
      const allXlink: string[] = [];
      const xlinkRe = /xlink:href="(https:\/\/[^"]*scontent[^"]+)"/g;
      let m: RegExpExecArray | null;
      while ((m = xlinkRe.exec(html)) !== null) {
        allXlink.push(m[1]);
      }
      if (allXlink.length > 0) avatarUrl = decodeHtmlEntities(allXlink[allXlink.length - 1]);
    }

    // Fallback avatar: profile_pic_uri
    if (!avatarUrl) {
      const picMatch = html.match(/"profile_pic_uri":"([^"]+)"/);
      if (picMatch?.[1]) avatarUrl = picMatch[1].replace(/\\\//g, '/');
    }

    // ── Name: <h1> → <div role="button" tabindex="0"> text content ─────
    const h1Match = html.match(/<h1[^>]*>[\s\S]*?<div[^>]*role="button"[^>]*>([^<&]+)/);
    if (h1Match?.[1]) {
      name = h1Match[1].trim();
    }

    // Name fallback: "NAME":"..." in the JSON
    if (!name) {
      const nameMatch = html.match(/"NAME":"(.*?)"/);
      if (nameMatch?.[1] && !nameMatch[1].match(/^\d+$/) && nameMatch[1].length < 100) {
        name = decodeHtmlEntities(nameMatch[1]);
      }
    }

    // ── CDN + mbasic fallback for the avatar if www has none ────────
    if (!avatarUrl) {
      const cdnUrl = await tryFetchCdnRedirect(cookie, userId, httpsAgent);
      if (cdnUrl) avatarUrl = cdnUrl;
    }
    if (!avatarUrl) {
      const mbasicUrl = await tryFetchMbasic(cookie, userId, httpsAgent);
      if (mbasicUrl) avatarUrl = mbasicUrl;
    }

    if (!name && !avatarUrl) return null;
    return { name, avatarUrl: avatarUrl || '' };
  } catch (err: any) {
    Logger.debug(`[FacebookSession] getUserInfoFacebookHtml failed for ${userId}: ${err.message}`);
  }
  return null;
}

/**
 * The Facebook /picture endpoint redirects directly to the CDN URL.
 * Use a HEAD request to follow the redirects without downloading the image body.
 * NEVER mistake the avatar: Facebook itself determines the correct image.
 */
async function tryFetchCdnRedirect(cookie: string, userId: string, httpsAgent?: any): Promise<string | null> {
  // Use maxRedirects:0 to catch the redirect and read the Location header
  // HEAD request → do not download the image body
  try {
    const response = await axios.head(`https://www.facebook.com/${userId}/picture?type=large`, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
        'cookie': cookie,
      },
      timeout: 15000,
      maxRedirects: 0,
      validateStatus: (status) => status >= 200 && status < 400,
      ...(httpsAgent ? { httpsAgent } : {}),
    });
    // If there is no redirect (200 OK), try requesting the URL
    const reqUrl = response.request?.res?.responseUrl || (response.request as any)?.responseUrl || '';
    if (reqUrl.includes('fbcdn') || reqUrl.includes('scontent')) return reqUrl;
    // redirect URL trong Location header
    if (response.headers?.location) return response.headers.location;
  } catch (err: any) {
    // With maxRedirects=0, axios throws an error that carries the redirect info
    if (err.response?.headers?.location) {
      return err.response.headers.location;
    }
    // Some E2EE accounts/objects do not expose the /picture endpoint publicly.
    // A 404 is not a UID resolution error; calling the same endpoint again with HEAD only will
    // make another request and log a duplicate error.
    if (err.response?.status === 404) {
      Logger.debug(`[FacebookSession] CDN avatar unavailable for ${userId} (404)`);
      return null;
    }
    Logger.debug(`[FacebookSession] tryFetchCdnRedirect failed for ${userId}: ${err.message}`);
  }

  // Fallback: HEAD request with maxRedirects=5 so axios follows the redirects itself
  try {
    const response = await axios.head(`https://www.facebook.com/${userId}/picture?type=large`, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
        'cookie': cookie,
      },
      timeout: 15000,
      maxRedirects: 5,
      beforeRedirect: keepFacebookCookie(cookie),
      ...(httpsAgent ? { httpsAgent } : {}),
    });
    const finalUrl = response.request?.res?.responseUrl || (response.request as any)?.responseUrl || '';
    if (finalUrl.includes('fbcdn') || finalUrl.includes('scontent')) return finalUrl;
  } catch (err: any) {
    Logger.debug(`[FacebookSession] tryFetchCdnRedirect fallback failed for ${userId}: ${err.message}`);
  }
  return null;
}

async function tryFetchWww(cookie: string, userId: string, httpsAgent?: any): Promise<string | null> {
  try {
    const response = await axios.get(`https://www.facebook.com/${userId}`, {
      headers: { ...fbHeaders(cookie), 'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
      timeout: 30000,
      maxRedirects: 5,
      beforeRedirect: keepFacebookCookie(cookie),
      ...(httpsAgent ? { httpsAgent } : {}),
    });
    const html = response.data as string;

    // Priority 1: <image style="height:168px;width:168px"> - profile picture circle
    // Facebook uses 168px as the fixed size of the profile picture thumbnail
    // Match any <image> tag with a 168px style, then extract xlink:href
    const imgTagRe = /<image[^>]*style="[^"]*height:\s*168px[^"]*width:\s*168px[^"]*"[^>]*>/i;
    const imgTagMatch = html.match(imgTagRe);
    if (imgTagMatch) {
      const hrefMatch = imgTagMatch[0].match(/xlink:href="(https:\/\/[^"]+)"/);
      if (hrefMatch?.[1]) return decodeHtmlEntities(hrefMatch[1]);
    }

    // Priority 2: Collect ALL xlink:href → return LAST one
    const allXlink: string[] = [];
    const xlinkRe = /xlink:href="(https:\/\/[^"]*scontent[^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = xlinkRe.exec(html)) !== null) {
      allXlink.push(m[1]);
    }
    if (allXlink.length > 0) {
      return decodeHtmlEntities(allXlink[allXlink.length - 1]);
    }

    // Priority 3: profile_pic_uri trong JSON inline
    const picMatch = html.match(/"profile_pic_uri":"([^"]+)"/);
    if (picMatch?.[1]) {
      return picMatch[1].replace(/\\\//g, '/');
    }
  } catch (err: any) {
    Logger.debug(`[FacebookSession] tryFetchWww failed for ${userId}: ${err.message}`);
  }
  return null;
}

async function tryFetchMbasic(cookie: string, userId: string, httpsAgent?: any): Promise<string | null> {
  try {
    const response = await axios.get(`https://mbasic.facebook.com/${userId}`, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
        'cookie': cookie,
        'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      timeout: 30000,
      beforeRedirect: keepFacebookCookie(cookie),
      ...(httpsAgent ? { httpsAgent } : {}),
    });
    const html = response.data as string;

    const imgMatch = html.match(/<img[^>]*src="([^"]*scontent[^"]+)"[^>]*>/);
    if (imgMatch?.[1]) return decodeHtmlEntities(imgMatch[1]);

    const xlinkMatch = html.match(/xlink:href="(https:\/\/[^"]*scontent[^"]+)"/);
    if (xlinkMatch?.[1]) return decodeHtmlEntities(xlinkMatch[1]);
  } catch (err: any) {
    Logger.debug(`[FacebookSession] tryFetchMbasic failed for ${userId}: ${err.message}`);
  }
  return null;
}
