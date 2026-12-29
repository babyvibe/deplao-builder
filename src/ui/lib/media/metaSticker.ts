/**
 * WhatsApp / Instagram / Facebook Page stickers in the chat: the copy saved on this machine (local_paths main / att_0), else one
 * download through the channel (wa / ig / fbp:downloadMedia; the main process saves the path and announces event:localPath). A copy
 * that does not load is downloaded once more; a sticker that still cannot be shown offers a retry button.
 */
import React from 'react';
import { toLocalMediaUrl, appendUrlParam } from '@/lib/media/localMedia';
import { waIpc } from '@/lib/whatsapp/waIpc';
import { igIpc } from '@/lib/instagram/igIpc';
import { fbpIpc } from '@/lib/facebookPage/fbpIpc';
import { isFacebookPage, isInstagram, isWhatsApp } from '@/lib/channels/channelHelper';

export type MetaStickerState = 'loading' | 'ready' | 'failed';

/** True for the channels this hook handles. */
export function isMetaStickerChannel(channel: unknown): boolean {
  return isWhatsApp(channel as any) || isInstagram(channel as any) || isFacebookPage(channel as any);
}

/** The saved sticker file of a message of these channels ('' when it is not on this machine). */
export function metaStickerLocalPath(msg: any): string {
  let paths: Record<string, unknown> = {};
  try {
    const raw = typeof msg?.local_paths === 'string' ? JSON.parse(msg.local_paths || '{}') : msg?.local_paths;
    if (raw && typeof raw === 'object') paths = raw as Record<string, unknown>;
  } catch {
    paths = {};
  }
  const pick = (k: string) => (typeof paths[k] === 'string' ? String(paths[k]) : '');
  return pick('sticker') || pick('main') || pick('att_0') || pick('file') || '';
}

const noop = () => {};

/**
 * The sticker picture of a message of these channels (`enabled` false for other channels: the hook does nothing then).
 * `onError` is the picture's error handler, `retry` the retry button's.
 */
export function useMetaSticker(msg: any, enabled: boolean): {
  src: string | null;
  state: MetaStickerState;
  onError: () => void;
  retry: () => void;
} {
  const accountId = String(msg?.owner_zalo_id || '');
  const threadId = String(msg?.thread_id || '');
  const msgId = String(msg?.msg_id || '');
  const channel = msg?.channel;
  const key = `${accountId}:${threadId}:${msgId}`;
  const saved = enabled ? metaStickerLocalPath(msg) : '';

  const [downloaded, setDownloaded] = React.useState('');
  const [broken, setBroken] = React.useState('');
  const [phase, setPhase] = React.useState<'idle' | 'running' | 'failed'>('idle');
  const [rev, setRev] = React.useState(0);
  // Another message in the same bubble: start over
  const [shownKey, setShownKey] = React.useState(key);
  if (shownKey !== key) {
    setShownKey(key);
    setDownloaded('');
    setBroken('');
    setPhase('idle');
    setRev(0);
  }

  const aliveRef = React.useRef(true);
  const latestKeyRef = React.useRef(key);
  const requestedRef = React.useRef('');
  const reloadsRef = React.useRef(0);
  React.useEffect(() => { latestKeyRef.current = key; reloadsRef.current = 0; }, [key]);
  React.useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  /** Downloads the sticker through its channel: once per message, `force` = retry button or a broken copy. */
  const request = React.useCallback((force: boolean) => {
    if (!accountId || !threadId || !msgId) {
      setPhase('failed');
      return;
    }
    if (!force && requestedRef.current === key) return;
    requestedRef.current = key;
    setPhase('running');
    const call: Promise<any> = isWhatsApp(channel)
      ? waIpc.downloadMedia({ accountId, threadId, msgId })
      : (isFacebookPage(channel) ? fbpIpc : igIpc).downloadMedia({ accountId, threadId, msgId, index: 0 });
    call.then((res) => {
      if (!aliveRef.current || latestKeyRef.current !== key) return;
      const file = res?.success === true ? String(res.localPath || res.path || '') : '';
      if (!file) {
        setPhase('failed');
        return;
      }
      setDownloaded(file);
      setBroken('');
      setPhase('idle');
      // The new copy may sit at the same path as the broken one: make the picture read it again
      setRev((r) => r + 1);
    }, () => {
      if (aliveRef.current && latestKeyRef.current === key) setPhase('failed');
    });
  }, [accountId, threadId, msgId, channel, key]);

  // Not on this machine: download it once
  React.useEffect(() => {
    if (enabled && !saved && !downloaded) request(false);
  }, [enabled, saved, downloaded, request]);

  if (!enabled) return { src: null, state: 'loading', onError: noop, retry: noop };

  const file = downloaded || saved;
  const url = file && file !== broken ? toLocalMediaUrl(file) : '';
  const src = url ? (rev > 0 ? appendUrlParam(url, 'r', String(rev)) : url) : null;
  const state: MetaStickerState = src ? 'ready' : phase === 'failed' ? 'failed' : 'loading';

  const onError = () => {
    setBroken(file);
    // The saved copy is gone or broken: download it again once, then give up to the retry button
    if (reloadsRef.current < 1) {
      reloadsRef.current += 1;
      request(true);
    } else {
      setPhase('failed');
    }
  };
  const retry = () => {
    reloadsRef.current = 0;
    setBroken('');
    request(true);
  };
  return { src, state, onError, retry };
}
