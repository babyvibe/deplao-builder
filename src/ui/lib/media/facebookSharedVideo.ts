/**
 * Shared Facebook reel / video cards: the MP4 is asked from the main process on the first play (fb:resolveSharedVideo
 * opens the video page with the account's session) and kept here until its link expires, so a card drawn again
 * (scrolling, reopening the chat) plays at once. One request per link at a time; one card plays at a time.
 */
import React from 'react';
import ipc from '@/lib/ipc';
import { tr } from '../../../shared/i18n';
import { facebookPlayableVideoUrl } from '../../../shared/facebook/facebookVideoStream';

export interface SharedVideoAnswer {
  success: boolean;
  url?: string;
  /** Lower quality file, tried when the first one does not play. */
  sdUrl?: string;
  expiresAt?: number;
  loginRequired?: boolean;
  error?: string;
}

export type SharedVideoState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; src: string; fallback?: string }
  | { status: 'failed'; error: string };

/** A kept link is not used in its last minute (the player would stop half way). */
const KEEP_MARGIN_MS = 60_000;
/** Answers without an expiry are kept this long. */
const KEEP_DEFAULT_MS = 30 * 60_000;
const KEPT_MAX = 200;

const kept = new Map<string, { url: string; sdUrl?: string; expiresAt: number }>();
const inFlight = new Map<string, Promise<SharedVideoAnswer>>();
let playing: HTMLVideoElement | null = null;

const keyOf = (accountId: string, link: string) => `${accountId}\n${link}`;

function keep(key: string, answer: SharedVideoAnswer): void {
  if (!answer.url) return;
  kept.delete(key);
  kept.set(key, {
    url: answer.url,
    ...(answer.sdUrl ? { sdUrl: answer.sdUrl } : {}),
    expiresAt: answer.expiresAt || Date.now() + KEEP_DEFAULT_MS,
  });
  while (kept.size > KEPT_MAX) {
    const oldest = kept.keys().next().value;
    if (oldest === undefined) break;
    kept.delete(oldest);
  }
}

/** The kept MP4 of a link while its file link is still valid. */
export function keptSharedVideo(accountId: string, link: string): { url: string; sdUrl?: string; expiresAt: number } | null {
  const hit = kept.get(keyOf(accountId, link));
  return hit && hit.expiresAt - KEEP_MARGIN_MS > Date.now() ? hit : null;
}

/** The MP4 of a shared reel / video link. `force` = the kept file did not play: ask the page again. */
export function resolveSharedVideo(accountId: string, link: string, force = false): Promise<SharedVideoAnswer> {
  const key = keyOf(accountId, link);
  if (!force) {
    const hit = keptSharedVideo(accountId, link);
    if (hit) return Promise.resolve({ success: true, ...hit });
  }
  const running = inFlight.get(key);
  if (running) return running;
  if (force) kept.delete(key);
  const request: Promise<SharedVideoAnswer> = Promise.resolve()
    .then(() => ipc.fb?.resolveSharedVideo?.({ accountId, url: link, ...(force ? { force: true } : {}) }))
    .then((answer): SharedVideoAnswer => {
      if (answer?.success && answer.url) {
        keep(key, answer);
        return answer;
      }
      return {
        success: false,
        ...(answer?.loginRequired ? { loginRequired: true } : {}),
        error: answer?.error || tr('Không phát được video trong ứng dụng'),
      };
    })
    .catch((error: any): SharedVideoAnswer => ({ success: false, error: error?.message || String(error) }))
    .finally(() => { inFlight.delete(key); });
  inFlight.set(key, request);
  return request;
}

/** onPlay of the card players: the card that starts pauses the one that was playing (one sound at a time). */
export function playOnlyThis(event: React.SyntheticEvent<HTMLVideoElement>): void {
  const video = event.currentTarget;
  if (playing && playing !== video && !playing.paused) playing.pause();
  playing = video;
}

/**
 * Play state of one shared video card: idle (picture + play mark) → loading → ready (player) or failed. A file that does
 * not play falls back to the lower quality one, then the page is read again once, then the error shows.
 */
export function useFacebookSharedVideo(accountId: string, link: string) {
  const [state, setState] = React.useState<SharedVideoState>({ status: 'idle' });
  const aliveRef = React.useRef(true);
  const stateRef = React.useRef(state);
  const refreshedRef = React.useRef(false);

  React.useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  React.useEffect(() => { stateRef.current = state; }, [state]);

  const load = React.useCallback((force: boolean) => {
    if (!accountId || !link) return;
    setState({ status: 'loading' });
    void resolveSharedVideo(accountId, link, force).then((answer) => {
      if (!aliveRef.current) return;
      // The CDN plays only for facebook.com: the player loads the file through the main process
      setState(answer.success && answer.url
        ? {
          status: 'ready',
          src: facebookPlayableVideoUrl(answer.url, accountId),
          ...(answer.sdUrl ? { fallback: facebookPlayableVideoUrl(answer.sdUrl, accountId) } : {}),
        }
        : { status: 'failed', error: answer.error || tr('Không phát được video trong ứng dụng') });
    });
  }, [accountId, link]);

  const play = React.useCallback(() => load(false), [load]);
  const retry = React.useCallback(() => {
    refreshedRef.current = false;
    load(true);
  }, [load]);

  const onVideoError = React.useCallback(() => {
    const current = stateRef.current;
    if (current.status !== 'ready') return;
    if (current.fallback && current.fallback !== current.src) {
      setState({ status: 'ready', src: current.fallback });
      return;
    }
    if (!refreshedRef.current) {
      // The file link died before its time: read the page again once
      refreshedRef.current = true;
      load(true);
      return;
    }
    setState({ status: 'failed', error: tr('Không phát được video trong ứng dụng') });
  }, [load]);

  return { state, play, retry, onVideoError };
}

/** Tests: forget kept answers and running requests. */
export function __resetSharedVideo(): void {
  kept.clear();
  inFlight.clear();
  playing = null;
}
