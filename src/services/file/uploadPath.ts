/**
 * The file a send service uploads, as an absolute path. Zalo, Messenger, Instagram and the Telegram bot keep
 * "media/<account>/..." in messages.local_paths (relative to the data folder, the parent of the media folder), so a
 * forwarded message or a workflow can hand over that form. An absolute path from an older data folder (the user moved
 * it) is looked up again under the current one, the way FileStorageService.resolveAbsolutePath does.
 */
import * as fs from 'fs';
import * as path from 'path';

export function resolveUploadPath(
  raw: unknown,
  mediaBaseDir: () => string,
  exists: (file: string) => boolean = fs.existsSync,
): string {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  if (path.isAbsolute(value) && exists(value)) return value;
  let base = '';
  try { base = mediaBaseDir() || ''; } catch { base = ''; }
  if (!base) return value;
  const dataDir = path.dirname(base);
  if (!path.isAbsolute(value)) return path.join(dataDir, value);
  const normalized = value.replace(/\\/g, '/');
  const at = normalized.lastIndexOf('/media/');
  if (at < 0) return value;
  const moved = path.join(dataDir, normalized.slice(at + 1));
  return exists(moved) ? moved : value;
}
