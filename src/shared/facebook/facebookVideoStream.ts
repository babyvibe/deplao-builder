/**
 * Facebook CDN videos (shared reels / videos) are played through the main process. The CDN serves a file only to
 * requests that come from facebook.com (`Referer: https://www.facebook.com/`); any other request gets a redirect marked
 * `Cross-Origin-Resource-Policy: same-origin`, which Chromium refuses to play
 * (net::ERR_BLOCKED_BY_RESPONSE.NotSameOrigin). So the player loads `local-media://fb-video/?u=<file link>&a=<account>`
 * and the local-media handler fetches the file with that Referer and streams it
 * (main: services/facebook/media/facebookVideoStream).
 */

/** local-media host of the Facebook video stream (neither a drive letter nor a media folder name). */
export const FACEBOOK_VIDEO_STREAM_HOST = 'fb-video';

export interface FacebookVideoStreamTarget {
  /** The signed CDN file link. */
  fileUrl: string;
  /** Account whose proxy is used, if any. */
  accountId?: string;
}

/** Signed Facebook CDN file link (https, *.fbcdn.net): the only links the stream fetches. */
export function isFacebookVideoFileUrl(raw: unknown): boolean {
  try {
    const url = new URL(String(raw ?? ''));
    return url.protocol === 'https:' && /(?:^|\.)fbcdn\.net$/i.test(url.hostname);
  } catch {
    return false;
  }
}

/** Player source of a video: Facebook CDN files go through the stream, other links are returned unchanged. */
export function facebookPlayableVideoUrl(fileUrl: string, accountId?: string): string {
  if (!isFacebookVideoFileUrl(fileUrl)) return fileUrl;
  const params = new URLSearchParams({ u: fileUrl });
  if (accountId) params.set('a', accountId);
  return `local-media://${FACEBOOK_VIDEO_STREAM_HOST}/?${params.toString()}`;
}

/** A local-media URL addressed to the Facebook video stream (whatever its parameters). */
export function isFacebookVideoStreamUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'local-media:' && url.hostname.toLowerCase() === FACEBOOK_VIDEO_STREAM_HOST;
  } catch {
    return false;
  }
}

/** File link and account of a stream URL, null when it is not one or its file is not a Facebook CDN link. */
export function parseFacebookVideoStreamUrl(raw: string): FacebookVideoStreamTarget | null {
  if (!isFacebookVideoStreamUrl(raw)) return null;
  const params = new URL(raw).searchParams;
  const fileUrl = params.get('u') || '';
  if (!isFacebookVideoFileUrl(fileUrl)) return null;
  const accountId = params.get('a') || '';
  return { fileUrl, ...(accountId ? { accountId } : {}) };
}
