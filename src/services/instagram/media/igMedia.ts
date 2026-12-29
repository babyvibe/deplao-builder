/**
 * Instagram media: files under media/<accountId>/instagram/<yyyy-mm>/, written by the bridge (downloadMedia /
 * fetchReel write straight to the target path), stored as messages.local_paths (main + att_<i>, share_<i>; relative
 * "media/..." paths the renderer turns into local-media:// URLs) and announced with event:localPath.
 *
 * Policy (like Telegram): new live / catch-up messages download photos, GIFs, stickers, voice notes and share previews
 * at once; view-once / replay media too while not expired (they cannot be fetched later). Videos, music and reels
 * download on request (downloadIgAttachment / fetchIgShareMedia). History imports download nothing: the bubble shows
 * the CDN link and asks for a repair when it fails (expired link -> refreshMediaUrl, then download).
 */
import * as fs from 'fs';
import * as path from 'path';
import { resolveUploadPath } from '../../file/uploadPath';
import { IG, igDeps, igLog, igWarn, requireDb, safeEmit, safeEmitIg, type IgDb } from '../ingest/igIngestDeps';
import { IG_SHARE_ATTACHMENT, mapIgAttachment } from '../ingest/igMessageMap';

const AUTO_KINDS = new Set(['image', 'gif', 'sticker', 'voice']);
const MAX_PARALLEL = 2;

const EXT: Record<string, string> = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp', 'image/heic': '.heic',
  'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm',
  'audio/mp4': '.m4a', 'audio/mpeg': '.mp3', 'audio/aac': '.aac', 'audio/ogg': '.ogg', 'audio/wav': '.wav',
};

function extOf(mime: unknown, kind: string): string {
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  if (EXT[m]) return EXT[m];
  if (kind === 'video' || kind === 'gif') return '.mp4';
  if (kind === 'voice' || kind === 'audio') return '.m4a';
  return '.jpg';
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]+/g, '_').slice(-60) || 'media';
}

/** Absolute target path of one file of a message. */
export function igMediaTarget(accountId: string, msgId: string, key: string, mime: unknown, kind: string, ts: number): string {
  const d = new Date(ts || igDeps().now());
  const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const dir = path.join(igDeps().mediaBaseDir(), accountId, 'instagram', month);
  return path.join(dir, `${safeName(msgId)}_${key}${extOf(mime, kind)}`);
}

/** Attachments that download on arrival (see policy). */
export function igAutoDownloadKeys(attachments: any[], now: number): Array<{ index: number; key: string; share: boolean }> {
  const out: Array<{ index: number; key: string; share: boolean }> = [];
  attachments.forEach((a, index) => {
    if (!a || typeof a !== 'object') return;
    if (a.type === IG_SHARE_ATTACHMENT) {
      if (a.preview?.url && !a.unavailable) out.push({ index, key: `share_${index}`, share: true });
      return;
    }
    if (!a.url) return;
    if (a.viewOnce) {
      if (!a.expired && !(Number(a.viewExpiresAt) > 0 && Number(a.viewExpiresAt) <= now)) out.push({ index, key: `att_${index}`, share: false });
      return;
    }
    if (AUTO_KINDS.has(a.type)) out.push({ index, key: `att_${index}`, share: false });
  });
  return out;
}

// ─── Queue ──────────────────────────────────────────────────────────────────

interface Job { accountId: string; threadId: string; msgId: string; index: number; share: boolean; resolve: (p: string | null) => void }
const queue: Job[] = [];
let running = 0;

function pump(): void {
  while (running < MAX_PARALLEL && queue.length) {
    const job = queue.shift()!;
    running++;
    runJob(job).then(job.resolve, () => job.resolve(null)).finally(() => { running--; pump(); });
  }
}

function enqueue(job: Omit<Job, 'resolve'>, urgent = false): Promise<string | null> {
  return new Promise((resolve) => {
    const full = { ...job, resolve };
    if (urgent) queue.unshift(full); else queue.push(full);
    pump();
  });
}

/** Queues the automatic downloads of a just-received message (not awaited by ingest). */
export function queueIgAutoDownloads(accountId: string, threadId: string, msgId: string, attachments: any[]): void {
  for (const item of igAutoDownloadKeys(attachments, igDeps().now())) {
    enqueue({ accountId, threadId, msgId, index: item.index, share: item.share }).catch(() => undefined);
  }
}

interface StoredRow { attachments: string; local_paths: string; timestamp: number }

function readRow(db: IgDb, accountId: string, threadId: string, msgId: string): StoredRow | null {
  return db.queryOne<StoredRow>(
    `SELECT attachments, local_paths, timestamp FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = '${IG}'`,
    [accountId, threadId, msgId],
  ) ?? null;
}

function parse<T>(raw: unknown, fallback: T): T {
  try { return JSON.parse(String(raw || '')) as T; } catch { return fallback; }
}

function savePaths(db: IgDb, accountId: string, threadId: string, msgId: string, add: Record<string, string>): Record<string, string> {
  const row = readRow(db, accountId, threadId, msgId);
  const merged = { ...parse<Record<string, string>>(row?.local_paths, {}), ...add };
  db.run(
    `UPDATE messages SET local_paths = ? WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = '${IG}'`,
    [JSON.stringify(merged), accountId, threadId, msgId],
  );
  safeEmit('event:localPath', { zaloId: accountId, msgId, threadId, localPaths: merged });
  return merged;
}

function markExpired(db: IgDb, accountId: string, threadId: string, msgId: string): void {
  db.run(
    `UPDATE messages SET media_expired = 1 WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = '${IG}'`,
    [accountId, threadId, msgId],
  );
  safeEmitIg('mediaExpired', accountId, { threadId, msgId });
}

async function runJob(job: Omit<Job, 'resolve'>): Promise<string | null> {
  const db = requireDb();
  const row = readRow(db, job.accountId, job.threadId, job.msgId);
  if (!row) return null;
  const list = parse<any[]>(row.attachments, []);
  const att = list[job.index];
  if (!att) return null;
  const media = job.share ? att.preview : att;
  if (!media?.ref && !media?.url) return null;
  const key = job.share ? `share_${job.index}` : `att_${job.index}`;
  const existing = parse<Record<string, string>>(row.local_paths, {})[key];
  // A copy somebody deleted is fetched again
  if (existing && fs.existsSync(resolveUploadPath(existing, () => igDeps().mediaBaseDir()))) return existing;
  const target = igMediaTarget(job.accountId, job.msgId, key, media.mimeType, media.type || 'image', Number(row.timestamp));
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const res: any = await igDeps().rpc(job.accountId, 'downloadMedia', {
      ref: media.ref || { threadId: job.threadId, messageId: job.msgId, index: job.index },
      path: target,
      ...(media.url ? { url: media.url } : {}),
      kind: media.type || 'image',
    }, 180_000);
    const rel = igDeps().toRelativePath(String(res?.path || target));
    const add: Record<string, string> = { [key]: rel };
    if (!job.share && !parse<Record<string, string>>(row.local_paths, {}).main && job.index === firstMediaIndex(list)) add.main = rel;
    savePaths(db, job.accountId, job.threadId, job.msgId, add);
    return rel;
  } catch (err: any) {
    const code = err?.code || '';
    if (code === 'NOT_FOUND') markExpired(db, job.accountId, job.threadId, job.msgId);
    else igWarn(`download ${job.msgId}#${job.index} failed: ${code || err?.message || err}`);
    return null;
  }
}

function firstMediaIndex(list: any[]): number {
  return list.findIndex((a) => a && a.type !== IG_SHARE_ATTACHMENT && a.url);
}

// ─── On request (chat layer) ────────────────────────────────────────────────

/** Downloads one attachment of a stored message now (video, audio, a repair). Returns the relative path or null. */
export function downloadIgAttachment(accountId: string, threadId: string, msgId: string, index = 0): Promise<string | null> {
  const db = requireDb();
  const row = readRow(db, accountId, threadId, msgId);
  const att = parse<any[]>(row?.attachments, [])[index];
  return enqueue({ accountId, threadId, msgId, index, share: att?.type === IG_SHARE_ATTACHMENT }, true);
}

/** Instagram said for good that it no longer has a file of this message. */
export function isIgMediaExpired(accountId: string, threadId: string, msgId: string): boolean {
  return !!requireDb().queryOne(
    `SELECT 1 AS x FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = '${IG}' AND media_expired = 1`,
    [accountId, threadId, msgId]);
}

/**
 * New signed link of an attachment (the stored one expired): saved into the attachments JSON and announced with
 * ig:event mediaRefreshed. NOT_FOUND = gone for good (media_expired). Returns the new URL or null.
 */
export async function refreshIgAttachmentUrl(accountId: string, threadId: string, msgId: string, index = 0): Promise<string | null> {
  const db = requireDb();
  const row = readRow(db, accountId, threadId, msgId);
  if (!row) return null;
  const list = parse<any[]>(row.attachments, []);
  const att = list[index];
  const media = att?.type === IG_SHARE_ATTACHMENT ? att.preview : att;
  if (!media) return null;
  try {
    const res: any = await igDeps().rpc(accountId, 'refreshMediaUrl', {
      ref: media.ref || { threadId, messageId: msgId, index },
    });
    const fresh = res?.attachment;
    if (!fresh?.url) return null;
    media.url = fresh.url;
    if (fresh.previewUrl) media.previewUrl = fresh.previewUrl;
    if (fresh.urlExpiresAt) media.urlExpiresAt = Number(fresh.urlExpiresAt);
    if (att.type === IG_SHARE_ATTACHMENT) att.url = fresh.url;
    db.run(
      `UPDATE messages SET attachments = ?, media_expired = 0 WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = '${IG}'`,
      [JSON.stringify(list), accountId, threadId, msgId],
    );
    safeEmitIg('mediaRefreshed', accountId, { threadId, msgId, index, url: fresh.url, attachments: list });
    return fresh.url;
  } catch (err: any) {
    if (err?.code === 'NOT_FOUND') markExpired(db, accountId, threadId, msgId);
    else igWarn(`refreshMediaUrl ${msgId}#${index} failed: ${err?.code || err?.message || err}`);
    return null;
  }
}

/**
 * Media of a shared post / reel / story (fetchReel; plays with the instagram.com Referer, so the first item is
 * downloaded and played from the local file). Saves share.media + local_paths reel_0. Returns the relative path or null.
 */
export async function fetchIgShareMedia(accountId: string, threadId: string, msgId: string, index = 0): Promise<string | null> {
  const db = requireDb();
  const row = readRow(db, accountId, threadId, msgId);
  if (!row) return null;
  const list = parse<any[]>(row.attachments, []);
  const share = list[index];
  if (!share || share.type !== IG_SHARE_ATTACHMENT || share.unavailable) return null;
  const ref = share.preview?.ref;
  const first = share.media?.[0];
  const target = igMediaTarget(accountId, msgId, `reel_${index}`, first?.mimeType || 'video/mp4', first?.type || 'video', Number(row.timestamp));
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const res: any = await igDeps().rpc(accountId, 'fetchReel', {
      ...(ref ? { ref } : {}),
      ...(share.targetId ? { mediaId: ref?.mediaId || share.targetId } : {}),
      ...(share.targetUrl ? { url: share.targetUrl } : {}),
      path: target,
      index: 0,
    }, 300_000);
    if (Array.isArray(res?.media) && res.media.length) {
      share.media = res.media.map((m: any) => mapIgAttachment(m, msgId));
      db.run(
        `UPDATE messages SET attachments = ? WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = '${IG}'`,
        [JSON.stringify(list), accountId, threadId, msgId],
      );
    }
    if (!res?.path) return null;
    const rel = igDeps().toRelativePath(String(res.path));
    savePaths(db, accountId, threadId, msgId, { [`reel_${index}`]: rel });
    igLog(`reel saved for ${msgId}`);
    return rel;
  } catch (err: any) {
    if (err?.code === 'NOT_FOUND') markExpired(db, accountId, threadId, msgId);
    else igWarn(`fetchReel ${msgId} failed: ${err?.code || err?.message || err}`);
    return null;
  }
}

/** Tests: wait until the download queue is empty. */
export async function drainIgMediaForTests(): Promise<void> {
  while (queue.length || running) await new Promise((r) => setTimeout(r, 5));
}
