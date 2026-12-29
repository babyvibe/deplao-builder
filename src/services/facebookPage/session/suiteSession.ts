/**
 * What Deplao asks Facebook over plain HTTP before a line opens: the inbox page of a Page (all the settings of the line),
 * and the list of Pages an admin manages. Two page loads, no other request with the session.
 */
import WebSocket from 'ws';
import type { FbpManagedPage } from '../../../models/facebookPage';
import { parseFbDtsg } from '../../facebook/FacebookSession';
import type { LineSocket } from '../line/PageLine';
import { readManagedPages, readPageCard, readSuitePage, type SuiteConfig } from '../line/suitePage';
import { SessionError, loadPage, type HostSession } from './hostSession';

export interface SuiteSession {
  config: SuiteConfig;
  uploadUrl: string;
  /** The form token an upload or a question has to carry. */
  dtsg: string;
  /** Second token of the page's own questions. */
  lsd: string;
  /** The Page's own name and picture. */
  card: { name: string; picture: string } | null;
  clockOffset: number;
  loadedAt: number;
}

export async function loadSuite(host: HostSession, pageId: string): Promise<SuiteSession> {
  const page = await loadPage(host, `https://business.facebook.com/latest/inbox/all?asset_id=${encodeURIComponent(pageId)}`);
  const suite = readSuitePage(page.html);
  if ('reason' in suite) throw new SessionError(suite.reason);
  return {
    config: { ...suite.config, userAgent: host.userAgent }, uploadUrl: suite.uploadUrl, dtsg: parseFbDtsg(page.html)?.token || '', lsd: suite.lsd,
    card: readPageCard(page.html, pageId), clockOffset: page.clockOffset, loadedAt: Date.now(),
  };
}

/** `more`: Facebook has further Pages than its page shows; those are added by their inbox link. */
export async function loadManagedPages(host: HostSession): Promise<{ pages: FbpManagedPage[]; more: boolean }> {
  const list = readManagedPages((await loadPage(host, 'https://www.facebook.com/pages/?category=your_pages')).html);
  if ('reason' in list) throw new SessionError(list.reason);
  return { pages: list.pages, more: list.more };
}

/** The socket a line runs on. PageLine only asks for addresses of facebook.com. */
export function openSocket(host: HostSession, url: string): LineSocket {
  return new WebSocket(url, {
    headers: { Cookie: host.cookie, Origin: 'https://business.facebook.com', 'User-Agent': host.userAgent },
    ...(host.agent ? { agent: host.agent } : {}),
  }) as unknown as LineSocket;
}
