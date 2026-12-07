/**
 * Chat wallpaper picture (Cài đặt → Hội thoại → Hình nền): the picture chosen on this machine is copied into
 * <userData>/chat-wallpapers, so moving or deleting the original does not lose it, and the renderer shows the copy through
 * local-media://. Only the latest picture is kept; "Bỏ ảnh" deletes it.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { encodedLocalMediaUrl } from '../../../shared/media/localMediaUrl';

export const WALLPAPER_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'];
export const WALLPAPER_MAX_BYTES = 20 * 1024 * 1024;

/** ok: url / path of the copy; otherwise the reason (the electron tsconfig does not narrow unions on `ok`). */
export interface SaveWallpaperResult {
  ok: boolean;
  url?: string;
  path?: string;
  reason?: 'unsupported' | 'too_large' | 'not_found';
}

/** Copies the picture into `dir` (named by its content) and removes the pictures chosen before. */
export async function saveChatWallpaper(srcPath: string, dir: string): Promise<SaveWallpaperResult> {
  const ext = path.extname(String(srcPath || '')).slice(1).toLowerCase();
  if (!WALLPAPER_EXTS.includes(ext)) return { ok: false, reason: 'unsupported' };
  const stat = await fs.promises.stat(srcPath).catch(() => null);
  if (!stat || !stat.isFile()) return { ok: false, reason: 'not_found' };
  if (stat.size > WALLPAPER_MAX_BYTES) return { ok: false, reason: 'too_large' };
  const data = await fs.promises.readFile(srcPath);
  const name = `${crypto.createHash('sha1').update(data).digest('hex').slice(0, 16)}.${ext === 'jpeg' ? 'jpg' : ext}`;
  await fs.promises.mkdir(dir, { recursive: true });
  const dest = path.join(dir, name);
  await fs.promises.writeFile(dest, data);
  await clearChatWallpapers(dir, name);
  return { ok: true, url: encodedLocalMediaUrl(dest), path: dest };
}

/** Deletes the copied pictures (all, or all but `keep`). */
export async function clearChatWallpapers(dir: string, keep?: string): Promise<void> {
  const files = await fs.promises.readdir(dir).catch(() => [] as string[]);
  await Promise.all(files.filter(f => f !== keep).map(f => fs.promises.rm(path.join(dir, f), { force: true }).catch(() => {})));
}
