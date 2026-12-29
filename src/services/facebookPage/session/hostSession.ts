/**
 * The Messenger account a Page borrows its session from. The session stays where that account keeps it: it is read when
 * it is needed, sent to facebook.com only, never copied and never logged.
 */
import axios from 'axios';
import { createProxyAgent } from '../../../utils/connection/ProxyHelper';
import { fbHeaders, keepFacebookCookie } from '../../facebook/FacebookSession';
import { storedFacebookCookie } from '../../facebook/facebookCookie';

/**
 * no_host: the Messenger account was removed from Deplao. signed_out: its session is gone. checkpoint: Facebook wants the
 * person to confirm who they are. no_access: signed in, but this Page's inbox is not shown. page_changed: Facebook
 * changed the page.
 */
export type SessionReason = 'no_host' | 'signed_out' | 'checkpoint' | 'no_access' | 'page_changed';

export class SessionError extends Error {
  readonly reason: SessionReason;
  constructor(reason: SessionReason) {
    super(reason);
    this.name = 'SessionError';
    this.reason = reason;
  }
}

export interface HostSession {
  cookie: string;
  userAgent: string;
  /** Proxy of the connection. */
  agent?: any;
}

/** What is read from DatabaseService here. */
export interface HostDb {
  getFBAccountByFacebookId(facebookId: string): any;
  getAccountProxy(accountId: string): any;
}

/** The session of a Messenger account (by its Facebook id). A Page with a proxy of its own uses that one. */
export function openHostSession(db: HostDb, hostAccountId: string, pageAccountId = ''): HostSession {
  const account = hostAccountId ? db.getFBAccountByFacebookId(hostAccountId) : null;
  if (!account) throw new SessionError('no_host');
  const cookie = storedFacebookCookie(account);
  if (!cookie) throw new SessionError('signed_out');
  const proxy = (pageAccountId && db.getAccountProxy(pageAccountId)) || db.getAccountProxy(hostAccountId);
  return { cookie, userAgent: fbHeaders('')['user-agent'], agent: createProxyAgent(proxy) };
}

export interface LoadedPage {
  html: string;
  /** Facebook's clock minus this computer's (0 while they agree within two seconds). */
  clockOffset: number;
}

/** The Date header has whole seconds, and the answer took a while to get here. */
export function clockOffset(date: unknown, sentAt: number, receivedAt: number): number {
  const server = Date.parse(String(date ?? ''));
  if (!server) return 0;
  const offset = server + 500 - (sentAt + receivedAt) / 2;
  return Math.abs(offset) < 2000 + (receivedAt - sentAt) / 2 ? 0 : Math.round(offset);
}

/** Where Facebook sends somebody it does not let in. */
export function refusalOf(address: string): SessionReason | null {
  let path = '';
  try { path = new URL(address).pathname; } catch { return null; }
  if (/^\/checkpoint(\/|$)/.test(path)) return 'checkpoint';
  return /^\/(login|business\/loginpage)(\.php|\/|$)/.test(path) ? 'signed_out' : null;
}

/** A facebook.com page as a browser that just opened it gets it. A short address (fb.me) leads there: it is not told who asks. */
export async function loadPage(host: HostSession, url: string): Promise<LoadedPage> {
  const sentAt = Date.now();
  const { hostname } = new URL(url);
  const { cookie, ...headers } = fbHeaders(host.cookie);
  const response = await axios.get(url, {
    headers: { ...headers, authority: hostname, ...(/(^|\.)facebook\.com$/.test(hostname) ? { cookie } : {}) },
    responseType: 'text',
    timeout: 60_000,
    beforeRedirect: keepFacebookCookie(host.cookie),
    ...(host.agent ? { httpsAgent: host.agent } : {}),
  });
  const refused = refusalOf(String(response.request?.res?.responseUrl || url));
  if (refused) throw new SessionError(refused);
  return { html: String(response.data ?? ''), clockOffset: clockOffset(response.headers?.date, sentAt, Date.now()) };
}
