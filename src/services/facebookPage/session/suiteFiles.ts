/**
 * Files between this computer and Facebook. Up: to the address the inbox page names, with the borrowed session; the id
 * that comes back is what a message carries. Down: from Facebook's file servers, without any session.
 */
import axios from 'axios';
import * as fs from 'fs';
import * as mime from 'mime-types';
import * as path from 'path';
import { pipeline } from 'stream/promises';
import { tr } from '../../../shared/i18n';
import { BridgeError } from '../../bridges/BridgeError';
import { computeJazoest } from '../../facebook/FacebookSession';
import type { HostSession } from './hostSession';
import type { SuiteSession } from './suiteSession';

const DEFAULT_UPLOAD_URL = 'https://upload-business.facebook.com/ajax/mercury/upload.php';

const isFacebook = (url: URL): boolean => url.protocol === 'https:' && /(^|\.)facebook\.com$/i.test(url.hostname);
const isFileServer = (url: URL): boolean => url.protocol === 'https:' && /(^|\.)(fbcdn\.net|fbsbx\.com|facebook\.com)$/i.test(url.hostname);

// ─── Up ─────────────────────────────────────────────────────────────────────

let requests = 0;

/** Sound recorded in the app is a .webm / .ogg file: by its name alone it would go up as a video. */
export function mimeOf(file: string, voice: boolean): string {
  const type = String(mime.lookup(file) || 'application/octet-stream');
  return voice ? type.replace(/^video\/(webm|ogg|mp4)$/, 'audio/$1') : type;
}

/** multipart/form-data written by hand: Facebook's reader takes a file with extra headers for an empty one. */
export function uploadForm(
  fields: Record<string, string>, file: { name: string; type: string; data: Buffer }, part = 'upload_0',
): { type: string; body: Buffer } {
  const edge = `----WebKitFormBoundary${Math.random().toString(36).slice(2, 14).padEnd(12, '0')}`;
  const name = file.name.replace(/[\r\n"]/g, '_');
  const parts = Object.entries(fields).map(([key, value]) => Buffer.from(`--${edge}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`));
  return {
    type: `multipart/form-data; boundary=${edge}`,
    body: Buffer.concat([
      ...parts,
      Buffer.from(`--${edge}\r\nContent-Disposition: form-data; name="${part}"; filename="${name}"\r\nContent-Type: ${file.type}\r\n\r\n`),
      file.data, Buffer.from(`\r\n--${edge}--\r\n`),
    ]),
  };
}

/** The answer of an upload: an id, or what went wrong. `signIn`: the form token or the session is not taken any more. */
export type UploadAnswer = { id: string } | { error: string; signIn: boolean };

export function readUpload(answer: unknown): UploadAnswer {
  let data: any = answer;
  if (typeof answer === 'string') {
    try { data = JSON.parse(answer.replace(/^\s*for\s*\(;;\);/, '')); } catch { return { error: 'unreadable answer', signIn: false }; }
  }
  const list = data?.payload?.metadata;
  const first = Array.isArray(list) ? list[0] : list && typeof list === 'object' ? Object.values(list)[0] : null;
  const id = ['image_id', 'gif_id', 'video_id', 'audio_id', 'file_id'].map((key) => (first as any)?.[key]).find(Boolean);
  if (id) return { id: String(id) };
  const code = Number(data?.error) || 0;
  return { error: String(data?.errorSummary || code || 'no file id'), signIn: code === 1357001 || code === 1357004 };
}

/** Sends one file up. A caller that gets `signIn` loads the inbox page again and tries once more. */
export async function uploadFile(host: HostSession, suite: SuiteSession, pageId: string, file: string, voice: boolean): Promise<UploadAnswer> {
  const address = new URL(suite.uploadUrl || DEFAULT_UPLOAD_URL);
  // The session goes wherever this address points, so never trust it blindly.
  if (!isFacebook(address)) throw new BridgeError('INTERNAL', `refusing to upload to ${address.host}`);
  address.searchParams.set('request_user_id', pageId);
  const form = uploadForm({
    voice_clip: String(voice), __user: suite.config.accountId, __a: '1', __req: (++requests).toString(36), fb_dtsg: suite.dtsg, jazoest: computeJazoest(suite.dtsg),
  }, { name: path.basename(file), type: mimeOf(file, voice), data: await fs.promises.readFile(file) });
  try {
    const response = await axios.post(address.toString(), form.body, {
      headers: {
        'Content-Type': form.type, 'Content-Length': String(form.body.length), Accept: '*/*', Origin: 'https://business.facebook.com',
        Referer: 'https://business.facebook.com/', 'User-Agent': host.userAgent, Cookie: host.cookie,
      },
      responseType: 'text', timeout: 180_000, maxRedirects: 0, maxBodyLength: Infinity,
      ...(host.agent ? { httpsAgent: host.agent } : {}),
    });
    return readUpload(response.data);
  } catch (err: any) {
    const status = Number(err?.response?.status) || 0;
    // Sent elsewhere: Facebook wants a sign-in first.
    if (status >= 300 && status < 400) return { error: `HTTP ${status}`, signIn: true };
    // The address already said no: 4xx with a body Facebook wrote.
    if (err?.response?.data) return readUpload(err.response.data);
    throw new BridgeError('NETWORK', tr('Chưa tải được tệp lên Facebook, bạn thử lại nhé'));
  }
}

// ─── Down ───────────────────────────────────────────────────────────────────

const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

/** Saves a file of Facebook's to `target`. Throws with `.status` when the server answers that it is gone. */
export async function downloadFile(url: string, target: string, agent?: any): Promise<void> {
  if (!isFileServer(new URL(url))) throw new Error('not a file of Facebook');
  const part = `${target}.part`;
  try {
    const response = await axios.get(url, {
      responseType: 'stream', timeout: 120_000, maxContentLength: MAX_DOWNLOAD_BYTES,
      beforeRedirect: (next: any) => {
        if (!isFileServer(new URL(next.href || `${next.protocol}//${next.hostname}${next.path || ''}`))) throw new Error('not a file of Facebook');
      },
      ...(agent ? { httpsAgent: agent } : {}),
    });
    await pipeline(response.data, fs.createWriteStream(part));
    if (!(await fs.promises.stat(part)).size) throw new Error('empty file');
    await fs.promises.rename(part, target);
  } catch (err: any) {
    await fs.promises.unlink(part).catch(() => undefined);
    throw err?.response?.status ? Object.assign(new Error(`HTTP ${err.response.status}`), { status: Number(err.response.status) }) : err;
  }
}
