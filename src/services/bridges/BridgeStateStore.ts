/**
 * BridgeStateStore: per-account bridge state, encrypted with Electron safeStorage.
 *
 * Files: userData/<bridge>/<accountId>/state.json.enc and key.enc (atomic write: tmp + rename).
 * When OS encryption is unavailable nothing secret is written: save() and getOrCreateKey() throw
 * BridgeStateEncryptionError (same policy as the Messenger E2EE state store).
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import Logger from '../../utils/Logger';
import { tr } from '../../shared/i18n';

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface BridgeStateStoreOptions {
  /** Base folder; defaults to Electron userData. */
  baseDir?: string;
  /** Defaults to electron.safeStorage. */
  safeStorage?: SafeStorageLike;
  /** Max decrypted state size (default 5 MiB). */
  maxBytes?: number;
}

export class BridgeStateEncryptionError extends Error {
  readonly code = 'ENCRYPTION_UNAVAILABLE';
  constructor() {
    super(tr('Máy chưa hỗ trợ mã hoá dữ liệu nên Deplao không lưu phiên đăng nhập. Bạn sẽ phải đăng nhập lại sau khi mở lại ứng dụng.'));
    this.name = 'BridgeStateEncryptionError';
  }
}

const STATE_FILE = 'state.json.enc';
const KEY_FILE = 'key.enc';

function loadElectron(): any {
  // Lazy so the module can be imported outside Electron (tests inject their own).
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('electron');
}

export class BridgeStateStore<T = Record<string, any>> {
  readonly bridge: string;
  private readonly opts: BridgeStateStoreOptions;

  constructor(bridge: string, opts: BridgeStateStoreOptions = {}) {
    if (!/^[a-z0-9-]+$/.test(bridge)) throw new Error(`Invalid bridge name: ${bridge}`);
    this.bridge = bridge;
    this.opts = opts;
  }

  private get safe(): SafeStorageLike {
    return this.opts.safeStorage ?? loadElectron().safeStorage;
  }

  private get baseDir(): string {
    return this.opts.baseDir ?? loadElectron().app.getPath('userData');
  }

  /** Folder of one account; rejects ids that could escape the bridge folder. */
  accountDir(accountId: string): string {
    const id = String(accountId ?? '');
    if (!/^[A-Za-z0-9_.@-]+$/.test(id) || id === '.' || id === '..') {
      throw new Error(`Invalid account id for bridge state: ${JSON.stringify(id).slice(0, 80)}`);
    }
    return path.join(this.baseDir, this.bridge, id);
  }

  isEncryptionAvailable(): boolean {
    try { return !!this.safe.isEncryptionAvailable(); } catch { return false; }
  }

  /** Decrypted state, or null when missing / unreadable / too large. */
  load(accountId: string): T | null {
    const file = path.join(this.accountDir(accountId), STATE_FILE);
    const plain = this.readEncrypted(file, accountId);
    if (plain === null) return null;
    if (plain.length > (this.opts.maxBytes ?? 5 * 1024 * 1024)) {
      Logger.warn(`[BridgeState:${this.bridge}:${accountId}] State too large (${plain.length} bytes), ignored`);
      return null;
    }
    try {
      return JSON.parse(plain) as T;
    } catch {
      Logger.warn(`[BridgeState:${this.bridge}:${accountId}] State is not valid JSON, ignored`);
      return null;
    }
  }

  /** Encrypt and write the state atomically. Throws BridgeStateEncryptionError when encryption is unavailable. */
  save(accountId: string, state: T): void {
    const json = JSON.stringify(state ?? {});
    if (json.length > (this.opts.maxBytes ?? 5 * 1024 * 1024)) {
      throw new Error(`Bridge state too large (${json.length} bytes)`);
    }
    this.writeEncrypted(path.join(this.accountDir(accountId), STATE_FILE), json, accountId);
  }

  /**
   * A random 32-byte hex key per account, created once and stored encrypted (e.g. for the
   * WhatsApp SQLite store). Throws BridgeStateEncryptionError when encryption is unavailable.
   */
  getOrCreateKey(accountId: string): string {
    const file = path.join(this.accountDir(accountId), KEY_FILE);
    const existing = this.readEncrypted(file, accountId);
    if (existing && /^[0-9a-f]{64}$/.test(existing)) return existing;
    if (existing !== null) Logger.warn(`[BridgeState:${this.bridge}:${accountId}] Stored key is malformed, creating a new one`);
    const key = crypto.randomBytes(32).toString('hex');
    this.writeEncrypted(file, key, accountId);
    return key;
  }

  /** Delete everything stored for the account (logout / remove). */
  remove(accountId: string): void {
    const dir = this.accountDir(accountId);
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      Logger.log(`[BridgeState:${this.bridge}:${accountId}] Removed`);
    } catch (err: any) {
      Logger.warn(`[BridgeState:${this.bridge}:${accountId}] Remove failed: ${err?.message || err}`);
    }
  }

  private readEncrypted(file: string, accountId: string): string | null {
    let buf: Buffer;
    try {
      buf = fs.readFileSync(file);
    } catch (err: any) {
      if (err?.code !== 'ENOENT') Logger.warn(`[BridgeState:${this.bridge}:${accountId}] Read failed: ${err?.message}`);
      return null;
    }
    if (!this.isEncryptionAvailable()) {
      Logger.warn(`[BridgeState:${this.bridge}:${accountId}] safeStorage unavailable, cannot decrypt ${path.basename(file)}`);
      return null;
    }
    try {
      return this.safe.decryptString(buf);
    } catch (err: any) {
      Logger.warn(`[BridgeState:${this.bridge}:${accountId}] Decrypt failed for ${path.basename(file)}: ${err?.message}`);
      return null;
    }
  }

  private writeEncrypted(file: string, plain: string, accountId: string): void {
    if (!this.isEncryptionAvailable()) {
      Logger.warn(`[BridgeState:${this.bridge}:${accountId}] safeStorage unavailable, refusing to persist ${path.basename(file)}`);
      throw new BridgeStateEncryptionError();
    }
    const data = this.safe.encryptString(plain);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    try {
      renameWithRetry(tmp, file);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw err;
    }
  }
}

/** rename over an existing file; Windows may report EPERM / EBUSY briefly while a scanner holds the file. */
function renameWithRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err: any) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(err?.code)) throw err;
      if (attempt >= 4) {
        // last resort: not atomic, but keeps the new state
        fs.copyFileSync(from, to);
        fs.rmSync(from, { force: true });
        return;
      }
      const until = Date.now() + 20 * (attempt + 1);
      while (Date.now() < until) { /* short sync back-off */ }
    }
  }
}
