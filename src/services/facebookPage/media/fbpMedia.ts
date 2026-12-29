/**
 * Files of the Page channel: media/<account>/facebook_page/<yyyy-mm>/, kept in messages.local_paths (main, att_<i>) and
 * announced with event:localPath, like the other channels.
 *
 * News (live, or missed for less than a day) brings its photos, GIFs, stickers and voice notes at once. Videos and
 * documents come when asked for. Older pages fetch nothing: the bubble shows Facebook's own link and asks for a repair
 * when it no longer works (the links run out). A repair looks the message up again, which stores the new links.
 */
import * as fs from 'fs';
import * as path from 'path';
import { FBP_CHANNEL, isFbpCommentThread } from '../../../shared/facebookPage/ids';
import { resolveUploadPath } from '../../file/uploadPath';
import { fbpDeps, fbpWarn, reasonOf, requireDb, safeEmit, safeEmitFbp } from '../fbpDeps';

const AT_ONCE = new Set(['image', 'gif', 'sticker', 'voice']);
const PARALLEL = 2;

const EXTENSION: Record<string, string> = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/quicktime': '.mov',
  'video/webm': '.webm', 'audio/mp4': '.m4a', 'audio/mpeg': '.mp3', 'audio/aac': '.aac', 'audio/ogg': '.ogg', 'audio/wav': '.wav',
  'application/pdf': '.pdf',
};
const BY_TYPE: Record<string, string> = { video: '.mp4', voice: '.m4a', file: '.bin', gif: '.gif' };

function extensionOf(a: any): string {
  // Only a plain ending of the name the customer's file had: it becomes part of a path.
  const named = a.type === 'file' ? /\.[A-Za-z0-9]{1,8}$/.exec(String(a.name || ''))?.[0] : '';
  return named || EXTENSION[String(a.mimeType || '').toLowerCase().split(';')[0].trim()] || BY_TYPE[a.type] || '.jpg';
}

function targetOf(accountId: string, msgId: string, index: number, a: any, at: number): string {
  const day = new Date(at || fbpDeps().now());
  const month = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}`;
  const name = msgId.replace(/[^A-Za-z0-9_-]+/g, '_').slice(-60) || 'media';
  return path.join(fbpDeps().mediaBaseDir(), accountId, FBP_CHANNEL, month, `${name}_att_${index}${extensionOf(a)}`);
}

interface Row { attachments: any[]; paths: Record<string, string>; at: number; threadId: string }

function parse<T>(raw: unknown, fallback: T): T {
  try { return (JSON.parse(String(raw || '')) as T) ?? fallback; } catch { return fallback; }
}

function readRow(accountId: string, msgId: string): Row | null {
  const r = requireDb().queryOne<any>(
    `SELECT attachments, local_paths, timestamp, thread_id FROM messages WHERE owner_zalo_id = ? AND msg_id = ? AND channel = '${FBP_CHANNEL}'`,
    [accountId, msgId],
  );
  return r ? { attachments: parse<any[]>(r.attachments, []), paths: parse(r.local_paths, {}), at: Number(r.timestamp) || 0, threadId: String(r.thread_id) } : null;
}

/** The file itself: any entry with an address. */
const isFile = (a: any): boolean => !!a?.url && !String(a.type || '').startsWith('fb');

// ─── Queue ──────────────────────────────────────────────────────────────────

const waiting: Array<{ key: string; run: () => Promise<void> }> = [];
/** Files waiting or on their way: a second click, or a click on a file that is coming anyway, shares the one download. */
const underWay = new Map<string, Promise<string | null>>();
let running = 0;

function next(): void {
  while (running < PARALLEL && waiting.length) {
    running++;
    void waiting.shift()!.run().finally(() => { running--; next(); });
  }
}

/** One file, in turn; `first` = somebody is waiting for it. */
function inTurn(accountId: string, msgId: string, index: number, first: boolean): Promise<string | null> {
  const key = `${accountId}:${msgId}:${index}`;
  const known = underWay.get(key);
  if (known) {
    const place = first ? waiting.findIndex((job) => job.key === key) : -1;
    if (place > 0) waiting.unshift(...waiting.splice(place, 1));
    return known;
  }
  const file = new Promise<string | null>((resolve) => {
    const run = () => fetchFile(accountId, msgId, index)
      .then(resolve, (err) => { fbpWarn(`media: ${reasonOf(err)}`); resolve(null); })
      .finally(() => { underWay.delete(key); });
    if (first) waiting.unshift({ key, run }); else waiting.push({ key, run });
  });
  underWay.set(key, file);
  next();
  return file;
}

/** The files a new message brings along (not awaited: the message is shown first). */
export function queueFbpDownloads(accountId: string, _threadId: string, msgId: string, attachments: any[]): void {
  attachments.forEach((a, index) => {
    if (isFile(a) && AT_ONCE.has(a.type)) void inTurn(accountId, msgId, index, false);
  });
}

/** Gone from Facebook's servers, or the link ran out. */
const isGone = (err: any): boolean => [403, 404, 410].includes(Number(err?.status));

async function fetchFile(accountId: string, msgId: string, index: number): Promise<string | null> {
  const row = readRow(accountId, msgId);
  const a = row?.attachments[index];
  if (!row || !isFile(a)) return null;
  const key = `att_${index}`;
  const kept = row.paths[key];
  // A copy somebody deleted is fetched again.
  if (kept && fs.existsSync(resolveUploadPath(kept, () => fbpDeps().mediaBaseDir()))) return kept;
  const target = targetOf(accountId, msgId, index, a, row.at);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const stale = Number(a.urlExpiresAt) > 0 && Number(a.urlExpiresAt) <= fbpDeps().serverNow(accountId);
  try {
    if (stale) throw Object.assign(new Error('the link ran out'), { status: 403 });
    await fbpDeps().download(accountId, a.url, target);
  } catch (err) {
    if (!isGone(err)) throw err;
    const fresh = (await repairFbpMedia(accountId, msgId))?.[index];
    if (!fresh?.url) return null;
    await fbpDeps().download(accountId, fresh.url, target);
  }
  return keepPath(accountId, msgId, key, fbpDeps().toRelativePath(target));
}

function keepPath(accountId: string, msgId: string, key: string, file: string): string {
  const row = readRow(accountId, msgId);
  if (!row) return file; // deleted meanwhile
  const localPaths = { ...row.paths, [key]: file };
  if (!localPaths.main && key === `att_${row.attachments.findIndex(isFile)}`) localPaths.main = file;
  // The file is here: a message Facebook did not give a while ago is fine again.
  requireDb().run(`UPDATE messages SET local_paths = ?, media_expired = 0 WHERE owner_zalo_id = ? AND msg_id = ? AND channel = '${FBP_CHANNEL}'`, [JSON.stringify(localPaths), accountId, msgId]);
  safeEmit('event:localPath', { zaloId: accountId, msgId, threadId: row.threadId, localPaths });
  return file;
}

// ─── On request ─────────────────────────────────────────────────────────────

/** Downloads one attachment now. Returns its "media/..." path, null when it cannot be had. */
export function downloadFbpAttachment(accountId: string, msgId: string, index = 0): Promise<string | null> {
  return inTurn(accountId, msgId, index, true);
}

/**
 * New links for a message whose old ones ran out: looks it up again (the ingest stores what comes) and returns its
 * attachments. null = Facebook does not give it any more; the bubble then says so.
 */
export async function repairFbpMedia(accountId: string, msgId: string): Promise<any[] | null> {
  const row = readRow(accountId, msgId);
  if (!row) return null;
  const linkEnd = (list: any[]) => Math.max(0, ...list.map((a) => Number(a?.urlExpiresAt) || 0));
  if (isFbpCommentThread(row.threadId)) await (await import('../comments/commentRead')).rereadComment(accountId, msgId);
  // The time asked for is left out: one step behind it brings the message itself.
  else await fbpDeps().line(accountId).loadMessages(row.threadId, { at: row.at + 1 });
  const now = readRow(accountId, msgId);
  if (now && linkEnd(now.attachments) > linkEnd(row.attachments)) return now.attachments;
  requireDb().run(`UPDATE messages SET media_expired = 1 WHERE owner_zalo_id = ? AND msg_id = ? AND channel = '${FBP_CHANNEL}'`, [accountId, msgId]);
  safeEmitFbp('mediaExpired', accountId, { threadId: row.threadId, msgId });
  return null;
}

/** Tests: waits until nothing is being fetched. */
export async function drainFbpMediaForTests(): Promise<void> {
  while (running || waiting.length) await new Promise((r) => setTimeout(r, 5));
}
