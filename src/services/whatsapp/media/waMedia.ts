/**
 * WhatsApp media downloads (spec 2.3, 2.6 "media retry"), with the Telegram policy:
 *  - small things are fetched right away (images, stickers, voice notes up to EAGER_MAX_BYTES; history only for the
 *    last day); videos, GIFs, audio files and documents wait for the user (downloadWaMessageMedia);
 *  - view-once media is never fetched by itself;
 *  - files go to media/<accountId>/<images|videos|voices|stickers|files>/, the path lands in messages.local_paths
 *    (keys main / video / voice / file like Telegram) and event:localPath tells the open chat window;
 *  - NOT_FOUND (media gone from the server) -> requestMediaRetry, the phone uploads again, mediaRetry brings the new
 *    directPath and the download runs once more. While the phone has not answered, the download reports a pending
 *    retry (the chat window waits for event:localPath); a request left unanswered for MEDIA_RETRY_STALE_MS (phone
 *    offline) is sent again on the next download.
 */
import fs from 'fs';
import path from 'path';
import { openWaDb } from '../contacts/waIdentity';
import { findWaMessage, parseList } from '../ingest/waMessages';
import { safeEmit, waDeps, waWarn } from '../ingest/waIngestDeps';

export const WA_EAGER_MAX_BYTES = 5 * 1024 * 1024;
/** How long a download of our own sent media waits for the send to record its local file. */
const OWN_SEND_GRACE_MS = 1500;
const HISTORY_EAGER_WINDOW_MS = 24 * 60 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
  'video/mp4': '.mp4', 'video/3gpp': '.3gp', 'audio/ogg': '.ogg', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/aac': '.aac',
  'application/pdf': '.pdf',
};

const SUBFOLDER: Record<string, string> = {
  image: 'images', video: 'videos', gif: 'videos', voice: 'voices', audio: 'voices', sticker: 'stickers', document: 'files',
};

const PATH_KEY: Record<string, string> = {
  image: 'main', sticker: 'main', video: 'video', gif: 'video', voice: 'voice', audio: 'voice', document: 'file',
};

function extensionOf(att: any): string {
  const fromName = path.extname(String(att?.fileName || att?.name || '')).toLowerCase();
  if (fromName && /^\.[a-z0-9]{1,8}$/.test(fromName)) return fromName;
  const mime = String(att?.mimetype || att?.mediaRef?.mimetype || '').split(';')[0].trim().toLowerCase();
  return EXT_BY_MIME[mime] || (att?.type === 'sticker' ? '.webp' : '.bin');
}

const safe = (s: string) => s.replace(/[^a-zA-Z0-9._-]/g, '_');

export function waMediaPath(accountId: string, threadId: string, msgId: string, att: any, index = 0): string {
  const folder = SUBFOLDER[String(att?.type)] || 'files';
  const suffix = index > 0 ? `_${index}` : '';
  return path.join(waDeps().mediaBaseDir(), accountId, folder, `${safe(threadId.split('@')[0])}_${safe(msgId)}${suffix}${extensionOf(att)}`);
}

/** Whether a media item is fetched without the user asking. */
export function isEagerMedia(att: any, ts: number, history: boolean, now: number): boolean {
  if (!att?.mediaRef) return false;
  if (history && now - ts > HISTORY_EAGER_WINDOW_MS) return false;
  const size = Number(att.size || att.mediaRef?.fileLength || 0);
  if (size > WA_EAGER_MAX_BYTES) return false;
  return att.type === 'image' || att.type === 'sticker' || att.type === 'voice';
}

// One download at a time per account (history imports can queue many small images).
const chains = new Map<string, Promise<unknown>>();
const inFlight = new Map<string, Promise<string | null>>();
/** Media asked from the phone again (requestMediaRetry): key -> when; dropped when the phone answers. */
const askedPhone = new Map<string, number>();
/** Media the phone already uploaded again: NOT_FOUND after that means the file is gone for good. */
const reuploaded = new Set<string>();
/** An unanswered "upload it again" older than this (phone offline, asleep) is sent again on the next download. */
export const MEDIA_RETRY_STALE_MS = 2 * 60_000;

const retryKey = (accountId: string, threadId: string, msgId: string) => `${accountId}|${threadId}|${msgId}`;

/** True while the phone was asked to upload this media again and has not answered yet. */
export function isWaMediaRetryPending(accountId: string, threadId: string, msgId: string): boolean {
  const at = askedPhone.get(retryKey(accountId, threadId, msgId));
  return at !== undefined && waDeps().now() - at < MEDIA_RETRY_STALE_MS;
}

/** "Thử tải lại" on media marked expired: forget the earlier answer so the phone is asked once more. */
export function forgetWaMediaRetry(accountId: string, threadId: string, msgId: string): void {
  const key = retryKey(accountId, threadId, msgId);
  askedPhone.delete(key);
  reuploaded.delete(key);
}

function enqueue<T>(accountId: string, job: () => Promise<T>): Promise<T> {
  const prev = chains.get(accountId) || Promise.resolve();
  const next = prev.then(job, job);
  chains.set(accountId, next.catch(() => undefined));
  return next;
}

/** Called by ingest for every new / repaired message with media. */
export function scheduleAutoDownload(accountId: string, threadId: string, msgId: string, attachments: any[], ts: number, history: boolean): void {
  const meta = attachments.find((a) => a?.type === 'wa');
  if (meta?.viewOnce) return;
  const now = waDeps().now();
  attachments.forEach((att, index) => {
    if (!isEagerMedia(att, ts, history, now)) return;
    void downloadWaMessageMedia(accountId, threadId, msgId, index).catch(() => undefined);
  });
}

function mediaIndexes(atts: any[]): number[] {
  return atts.map((a, i) => (a?.mediaRef ? i : -1)).filter((i) => i >= 0);
}

/**
 * Downloads one media item of a stored message (`index` into its attachments; default = the first media item).
 * Returns the local file path, or null when it failed. Used by the chat window ("Tải về", opening a video / document).
 */
export function downloadWaMessageMedia(accountId: string, threadId: string, msgId: string, index?: number): Promise<string | null> {
  const key = `${accountId}|${threadId}|${msgId}|${index ?? '-'}`;
  const running = inFlight.get(key);
  if (running) return running;
  const job = enqueue(accountId, () => downloadNow(accountId, threadId, msgId, index)).finally(() => inFlight.delete(key));
  inFlight.set(key, job);
  return job;
}

async function downloadNow(accountId: string, threadId: string, msgId: string, index?: number): Promise<string | null> {
  const db = openWaDb();
  if (!db) return null;
  const row = findWaMessage(db, accountId, threadId, msgId);
  if (!row || row.is_recalled) return null;
  const atts = parseList(row.attachments);
  const i = index ?? mediaIndexes(atts)[0];
  const att = i !== undefined ? atts[i] : undefined;
  if (!att?.mediaRef) return null;
  const target = waMediaPath(accountId, threadId, msgId, att, mediaIndexes(atts).indexOf(i));
  // Already on this machine (a file we sent ourselves, or an earlier download): nothing to fetch.
  let known = localFileOf(db, accountId, threadId, msgId, String(att.type));
  if (!known && row.is_sent === 1) {
    // Our own send: its bridge echo can land before the send call returns and records the file we uploaded.
    await new Promise((resolve) => setTimeout(resolve, OWN_SEND_GRACE_MS));
    known = localFileOf(db, accountId, threadId, msgId, String(att.type));
  }
  if (known) return known;
  const key = retryKey(accountId, threadId, msgId);
  try {
    const res: any = await waDeps().rpc(accountId, 'downloadMedia', { mediaRef: att.mediaRef, path: target }, DOWNLOAD_TIMEOUT_MS);
    const file = String(res?.path || target);
    askedPhone.delete(key);
    reuploaded.delete(key);
    storeLocalPath(accountId, threadId, msgId, String(att.type), file);
    return file;
  } catch (err: any) {
    if (err?.code !== 'NOT_FOUND') {
      waWarn(`download failed (${err?.code || err?.message || err})`);
      return null;
    }
    if (reuploaded.has(key)) {
      // The phone uploaded it again and the server still has nothing: gone for good
      markMediaExpired(accountId, threadId, msgId);
      return null;
    }
    // Already asked and the phone has not answered yet: keep waiting
    if (isWaMediaRetryPending(accountId, threadId, msgId)) return null;
    askedPhone.set(key, waDeps().now());
    const ref = { chat: threadId, id: msgId, fromMe: row.is_sent === 1, ...(row.is_sent !== 1 && threadId.endsWith('@g.us') ? { sender: row.sender_id } : {}), timestamp: row.timestamp };
    waDeps().rpc(accountId, 'requestMediaRetry', { target: ref, mediaRef: att.mediaRef })
      .catch((e: any) => {
        askedPhone.delete(key);
        waWarn(`requestMediaRetry failed: ${e?.code || e?.message || e}`);
      });
    return null;
  }
}

/** The stored local file of this kind of media, when it still exists on disk. */
function localFileOf(db: NonNullable<ReturnType<typeof openWaDb>>, accountId: string, threadId: string, msgId: string, kind: string): string | null {
  const row = db.queryOne<{ local_paths: string | null }>(
    `SELECT local_paths FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`,
    [accountId, threadId, msgId]);
  try {
    const file = String(JSON.parse(row?.local_paths || '{}')?.[PATH_KEY[kind] || 'file'] || '');
    return file && fs.existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

function storeLocalPath(accountId: string, threadId: string, msgId: string, kind: string, file: string): void {
  const db = openWaDb();
  if (!db) return;
  const row = db.queryOne<{ local_paths: string | null }>(
    `SELECT local_paths FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`,
    [accountId, threadId, msgId]);
  let paths: Record<string, string> = {};
  try { paths = JSON.parse(row?.local_paths || '{}') || {}; } catch { paths = {}; }
  const key = PATH_KEY[kind] || 'file';
  paths[key] = file;
  db.run(`UPDATE messages SET local_paths = ?, media_expired = 0 WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`,
    [JSON.stringify(paths), accountId, threadId, msgId]);
  safeEmit('event:localPath', { zaloId: accountId, msgId, threadId, localPaths: { [key]: file } });
}

function markMediaExpired(accountId: string, threadId: string, msgId: string): void {
  openWaDb()?.run(`UPDATE messages SET media_expired = 1 WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`,
    [accountId, threadId, msgId]);
  safeEmit('event:messagesRepaired', { zaloId: accountId, threadId, items: [{ msgId, mediaExpired: true }] });
}

/** WhatsApp no longer has this file, and neither does the phone. */
export function isWaMediaExpired(accountId: string, threadId: string, msgId: string): boolean {
  return !!openWaDb()?.queryOne(
    `SELECT 1 AS x FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp' AND media_expired = 1`,
    [accountId, threadId, msgId]);
}

/** mediaRetry { target, ok, directPath? }: store the new directPath and download again (once). */
export function handleMediaRetry(accountId: string, data: any): void {
  const target = data?.target;
  const db = openWaDb();
  if (!db || !target?.id) return;
  // The retry target is the chat as Deplao sent it in requestMediaRetry (already the conversation id).
  const threadId = String(target.chat || '');
  const msgId = String(target.id);
  const key = retryKey(accountId, threadId, msgId);
  askedPhone.delete(key);
  if (!data.ok || !data.directPath) {
    markMediaExpired(accountId, threadId, msgId);
    return;
  }
  reuploaded.add(key);
  const row = findWaMessage(db, accountId, threadId, msgId);
  if (!row) return;
  const atts = parseList(row.attachments);
  for (const att of atts) if (att?.mediaRef) att.mediaRef = { ...att.mediaRef, directPath: String(data.directPath) };
  db.run(`UPDATE messages SET attachments = ? WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`,
    [JSON.stringify(atts), accountId, threadId, msgId]);
  void downloadWaMessageMedia(accountId, threadId, msgId).catch(() => undefined);
}

/** Wait for every queued download of an account (tests). */
export function waMediaIdle(accountId: string): Promise<unknown> {
  return chains.get(accountId) || Promise.resolve();
}

export function resetWaMediaForTests(): void {
  chains.clear();
  inFlight.clear();
  askedPhone.clear();
  reuploaded.clear();
}
