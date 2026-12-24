/**
 * Tells the UI when the page of a Telegram Mini App did not open. Chromium leaves the frame blank and the UI gets the same `load`
 * event as for a page that works, so only main knows that the frame holds an error page:
 *  - the page refuses to be shown inside another app (X-Frame-Options, CSP frame-ancestors), which many shop websites do;
 *  - it did not load: no network, unknown host, bad certificate, the server failed without an answer.
 */
import { webFrameMain, type WebContents } from 'electron';
import {
  MINI_APP_FRAME_PREFIX, MINI_APP_PAGE_FAILED_CHANNEL, miniAppPublicUrl, type MiniAppPageFailure,
} from '../../src/shared/telegram/telegramMiniApp';

/** net::ERR_BLOCKED_BY_RESPONSE (the page's headers), net::ERR_BLOCKED_BY_CSP (frame-src of the installed app: http pages). */
const REFUSED_CODES = [-27, -30];

export function watchMiniAppFrame(contents: WebContents): void {
  /** The Mini App's frame and the address it was last asked to open: after a redirect, the failed address may only work in this session. */
  let current: { id: number; name: string; url: string } | null = null;

  contents.on('did-start-navigation', ({ url, isMainFrame, isSameDocument, frame }) => {
    if (isMainFrame || isSameDocument || !frame) return;
    if (frame.frameTreeNodeId === current?.id) current.url = url; // by id: a page can rename its own frame (window.name)
    else if (frame.name.startsWith(MINI_APP_FRAME_PREFIX)) current = { id: frame.frameTreeNodeId, name: frame.name, url };
  });

  // Not did-fail-load: that one also reports a page that is on screen and only stopped loading halfway
  contents.on('did-fail-provisional-load', (_event, errorCode, _description, _url, isMainFrame, processId, routingId) => {
    if (isMainFrame || !current || webFrameMain.fromId(processId, routingId)?.frameTreeNodeId !== current.id) return;
    const failure: MiniAppPageFailure = {
      frame: current.name,
      reason: REFUSED_CODES.includes(errorCode) ? 'refused' : 'failed',
      url: miniAppPublicUrl(current.url),
    };
    contents.send(MINI_APP_PAGE_FAILED_CHANNEL, failure);
  });
}
