/**
 * Files and process options of the WhatsApp bridge (main process).
 *
 * Layout under userData:
 *   whatsapp/<accountId>/            session store of the bridge (encrypted SQLite) + key.enc (BridgeStateStore)
 *   whatsapp/_pending/<loginId>/     store + key.enc of a login that has not paired yet; renamed to the account folder on pairSuccess
 */
import fs from 'fs';
import path from 'path';
import { BridgeStateStore, findBridgeBinary, type BridgeStateStoreOptions } from '../../bridges';
import { tr } from '../../../shared/i18n';

export const WA_BRIDGE_NAME = 'whatsapp';
export const WA_BINARY_BASENAME = 'deplao-whatsapp-bridge';
/** Same override style as Messenger (FBCHAT_E2EE_BIN). */
export const WA_BINARY_ENV = 'DEPLAO_WHATSAPP_BIN';
export const WA_PENDING_DIR = '_pending';

/** Path of the bridge executable; throws a user-facing error when it is missing. */
export function resolveWhatsAppBinary(): string {
  const found = findBridgeBinary(WA_BINARY_BASENAME, WA_BINARY_ENV, ['bridge-whatsapp']);
  if (!found) throw new Error(tr('Thiếu thành phần WhatsApp của Deplao. Cài lại hoặc cập nhật Deplao.'));
  return found;
}

/**
 * Key store of pending logins: same encryption as BridgeStateStore, folder whatsapp/_pending/<loginId>/.
 * Renaming that folder to whatsapp/<accountId>/ carries key.enc along, so the account store opens with the same key.
 */
export class PendingKeyStore extends BridgeStateStore {
  private readonly root: string;

  constructor(userDataDir: string, opts: Omit<BridgeStateStoreOptions, 'baseDir'> = {}) {
    super(WA_BRIDGE_NAME, { ...opts, baseDir: userDataDir });
    this.root = path.join(userDataDir, WA_BRIDGE_NAME, WA_PENDING_DIR);
  }

  get pendingRoot(): string { return this.root; }

  accountDir(loginId: string): string {
    const id = String(loginId ?? '');
    if (!/^[A-Za-z0-9-]+$/.test(id)) throw new Error(`Invalid pending login id: ${JSON.stringify(id).slice(0, 80)}`);
    return path.join(this.root, id);
  }
}

function sleepSync(ms: number): void {
  const until = Date.now() + ms;
  while (Date.now() < until) { /* short back-off: Windows keeps a handle for a moment after the bridge exits */ }
}

/** Remove a folder; Windows may refuse while the just-exited bridge still holds a handle, so retry a few times. */
export function removeDirWithRetry(dir: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err: any) {
      if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(err?.code)) throw err;
      sleepSync(50 * (attempt + 1));
    }
  }
}

/** Move a store folder (target must not exist). Rename first; copy + delete when rename keeps failing. */
export function moveDirWithRetry(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err: any) {
      if (!['EPERM', 'EBUSY', 'EACCES', 'EXDEV'].includes(err?.code)) throw err;
      if (attempt >= 5 || err?.code === 'EXDEV') {
        fs.cpSync(from, to, { recursive: true });
        removeDirWithRetry(from);
        return;
      }
      sleepSync(50 * (attempt + 1));
    }
  }
}

/** Delete pending login folders older than maxAgeMs (left behind by a crash during login). */
export function cleanStalePendingDirs(pendingRoot: string, maxAgeMs: number, keep: Set<string> = new Set()): void {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(pendingRoot, { withFileTypes: true }); } catch { return; }
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.isDirectory() || keep.has(entry.name)) continue;
    const dir = path.join(pendingRoot, entry.name);
    try {
      if (now - fs.statSync(dir).mtimeMs > maxAgeMs) removeDirWithRetry(dir);
    } catch { /* ignore */ }
  }
}
