/**
 * Facebook stickers in the chat: the copy saved on this machine, else the Messenger link while the main process downloads the file
 * (lib/media/facebookMediaRepair). History pages (the catch-up of missed messages, Đồng bộ tin nhắn Facebook) are saved without their
 * files, and the bubble used to show "[Sticker]" for them. An encrypted sticker (directPath + mediaKey) has no link that can be shown:
 * it waits for the bridge download. A sticker that still cannot be shown offers a retry button.
 */
import React from 'react';
import { extractAttachments } from '@/lib/media/mediaResolver';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { repairFacebookMessageMedia } from './facebookMediaRepair';

export interface FacebookStickerSource {
  /** Saved copy (local_paths), '' when it is not on this machine. */
  localPath: string;
  /** Messenger link that can be shown as it is ('' for an encrypted sticker: its link is the encrypted file). */
  remoteUrl: string;
  /** The main process can fetch the file: a link, or the encrypted file's directPath + mediaKey. */
  downloadable: boolean;
}

export type FacebookStickerState = 'loading' | 'ready' | 'failed' | 'unsupported';
/** idle = not asked yet, done = the download answered (the store has the result). */
export type FacebookStickerRepair = 'idle' | 'running' | 'done' | 'failed';

export interface FacebookStickerView {
  from: 'local' | 'remote' | null;
  state: FacebookStickerState;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function facebookStickerSource(msg: any): FacebookStickerSource {
  let paths: Record<string, unknown> = {};
  try {
    const raw = typeof msg?.local_paths === 'string' ? JSON.parse(msg.local_paths || '{}') : msg?.local_paths;
    if (raw && typeof raw === 'object') paths = raw;
  } catch {
    paths = {};
  }
  const localPath = text(paths.att_0) || text(paths.main) || Object.values(paths).map(text).find(Boolean) || '';
  const attachments: any[] = extractAttachments(msg);
  const sticker = attachments.find((a) => a?.type === 'sticker') || attachments[0] || null;
  const encrypted = !!sticker?.directPath;
  const url = text(sticker?.url);
  const remoteUrl = !encrypted && /^https?:\/\//i.test(url) ? url : '';
  return { localPath, remoteUrl, downloadable: !!remoteUrl || (encrypted && !!sticker?.mediaKey) };
}

/**
 * What the bubble shows: the saved copy, else the link, else a waiting box while the download runs (or is about to be asked), else
 * the retry button. `localBroken` / `remoteBroken` are the path / link that failed to load (a new one is tried again).
 */
export function facebookStickerView(
  source: FacebookStickerSource,
  flags: { expired: boolean; localBroken: string; remoteBroken: string; repair: FacebookStickerRepair },
): FacebookStickerView {
  if (source.localPath && flags.localBroken !== source.localPath) return { from: 'local', state: 'ready' };
  if (source.remoteUrl && flags.remoteBroken !== source.remoteUrl && !flags.expired) return { from: 'remote', state: 'ready' };
  if (!source.downloadable) return { from: null, state: source.localPath ? 'failed' : 'unsupported' };
  if (flags.repair === 'running' || (flags.repair === 'idle' && !flags.expired)) return { from: null, state: 'loading' };
  return { from: null, state: 'failed' };
}

const EMPTY_SOURCE: FacebookStickerSource = { localPath: '', remoteUrl: '', downloadable: false };
const noop = () => {};

/**
 * The sticker bubble's picture for a Facebook message (`enabled` false for other channels: the hook does nothing then). Asks the main
 * process for the file once when it is not on this machine, and once more when the saved copy does not load. `onError` is the
 * picture's error handler, `retry` the retry button's.
 */
export function useFacebookSticker(msg: any, enabled: boolean): {
  src: string | null;
  state: FacebookStickerState;
  onError: () => void;
  retry: () => void;
} {
  const source = enabled ? facebookStickerSource(msg) : EMPTY_SOURCE;
  const accountId = String(msg?.owner_zalo_id || msg?.zaloId || '');
  const threadId = String(msg?.thread_id || msg?.threadId || '');
  const messageId = String(msg?.msg_id || msg?.id || '');
  const expired = Number(msg?.media_expired) === 1;
  const messageKey = `${accountId}:${threadId}:${messageId}`;

  const [localBroken, setLocalBroken] = React.useState('');
  const [remoteBroken, setRemoteBroken] = React.useState('');
  const [repair, setRepair] = React.useState<FacebookStickerRepair>('idle');
  // Another message in the same bubble: start over
  const [shownKey, setShownKey] = React.useState(messageKey);
  if (shownKey !== messageKey) {
    setShownKey(messageKey);
    setLocalBroken('');
    setRemoteBroken('');
    setRepair('idle');
  }

  const requestedRef = React.useRef('');
  const aliveRef = React.useRef(true);
  const latestKeyRef = React.useRef(messageKey);
  React.useEffect(() => {
    latestKeyRef.current = messageKey;
  }, [messageKey]);
  React.useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const localPath = source.localPath;
  /** Ask the main process for the file: once per saved path (`force` = the retry button). */
  const request = React.useCallback((force: boolean): boolean => {
    if (!accountId || !messageId) return false;
    const requestKey = `${messageKey}|${localPath}`;
    if (!force && requestedRef.current === requestKey) return false;
    requestedRef.current = requestKey;
    setRepair('running');
    void repairFacebookMessageMedia(accountId, threadId, messageId).then((result) => {
      if (aliveRef.current && latestKeyRef.current === messageKey) setRepair(result?.success ? 'done' : 'failed');
    });
    return true;
  }, [accountId, threadId, messageId, messageKey, localPath]);

  // Not on this machine: download it once
  React.useEffect(() => {
    if (enabled && !source.localPath && source.downloadable && !expired) request(false);
  }, [enabled, source.localPath, source.downloadable, expired, request]);

  if (!enabled) return { src: null, state: 'loading', onError: noop, retry: noop };

  const view = facebookStickerView(source, { expired, localBroken, remoteBroken, repair });
  const src = view.from === 'local' ? (toLocalMediaUrl(source.localPath) || null)
    : view.from === 'remote' ? source.remoteUrl
      : null;
  const onError = () => {
    if (view.from === 'local') {
      setLocalBroken(source.localPath);
      // The saved copy is gone: download it again (once for this path)
      if (source.downloadable) request(false);
    } else if (view.from === 'remote') {
      setRemoteBroken(source.remoteUrl);
    }
  };
  const retry = () => {
    setLocalBroken('');
    setRemoteBroken('');
    if (!request(true)) setRepair('failed');
  };
  return { src, state: view.state, onError, retry };
}
