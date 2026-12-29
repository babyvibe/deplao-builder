/**
 * Everything WhatsApp ingest needs from the outside world (DB, events, bridge RPC, media folder, clock), behind one small
 * object so the tests run on an in-memory SQLite without Electron. Production defaults are resolved lazily.
 */
import Logger from '../../../utils/Logger';

/** The subset of DatabaseService ingest uses (DatabaseService satisfies it). */
export interface WaDb {
  run(sql: string, params?: any[]): void;
  runChanges(sql: string, params?: any[]): number;
  query<T>(sql: string, params?: any[]): T[];
  queryOne<T>(sql: string, params?: any[]): T | undefined | null;
  /** Opens one write transaction; the returned function commits. Must be called before the next await. */
  beginWriteBatch(): () => void;
  /** The same query in the read worker (the tests' database has none: readWaRows). */
  queryAsync?<T>(sql: string, params?: any[], lane?: 'open' | 'heavy'): Promise<T[]>;
}

export interface WaIngestDeps {
  db: () => WaDb | null;
  /** Shared main -> renderer event (EventBroadcaster.emit: before-send hooks = workflow, employee relay, API events). */
  emit: (channel: string, payload: unknown) => void;
  /** Channel event on 'wa:event' (emitWaEvent). Always carries accountId so the employee relay routes it. */
  emitWa: (type: string, accountId: string, data: unknown) => void;
  /** Request on the account's bridge (rejects when the bridge is not ready). */
  rpc: <T = any>(accountId: string, method: string, params?: Record<string, any>, timeoutMs?: number) => Promise<T>;
  /** Root media folder (media/<accountId>/... lives under it). */
  mediaBaseDir: () => string;
  now: () => number;
  /** Rest between history write batches (lets the UI breathe). */
  rest: () => Promise<void>;
}

function defaultRpc<T>(accountId: string, method: string, params: Record<string, any> = {}, timeoutMs?: number): Promise<T> {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { listSupervisors } = require('../../bridges');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const sup = (listSupervisors() as any[]).find((s) => s?.bridge === 'whatsapp');
  if (!sup) return Promise.reject(new Error('WhatsApp bridge is not running'));
  return sup.request(accountId, method, params, timeoutMs ? { timeoutMs } : undefined) as Promise<T>;
}

function defaultDeps(): WaIngestDeps {
  return {
    db: () => {
      /* eslint-disable-next-line @typescript-eslint/no-var-requires */
      const DatabaseService = require('../../database/DatabaseService').default;
      return DatabaseService.getInstance() as WaDb;
    },
    emit: (channel, payload) => {
      /* eslint-disable-next-line @typescript-eslint/no-var-requires */
      require('../../event/EventBroadcaster').default.emit(channel, payload);
    },
    emitWa: (type, accountId, data) => {
      /* eslint-disable-next-line @typescript-eslint/no-var-requires */
      require('../waEvents').emitWaEvent(type, accountId, data);
    },
    rpc: defaultRpc,
    mediaBaseDir: () => {
      /* eslint-disable-next-line @typescript-eslint/no-var-requires */
      return require('../../file/FileStorageService').default.getBaseDir();
    },
    now: () => Date.now(),
    rest: () => new Promise((resolve) => setTimeout(resolve, 15)),
  };
}

let current: WaIngestDeps | null = null;

export function waDeps(): WaIngestDeps {
  return (current ??= defaultDeps());
}

/** Tests: replace some or all dependencies (null restores the defaults). */
export function setWaIngestDepsForTests(patch: Partial<WaIngestDeps> | null): void {
  current = patch ? { ...defaultDeps(), ...patch } : null;
}

/** Rows of a query that reads many pages (every message of an account): away from the thread that draws the window. */
export async function readWaRows<T>(db: WaDb, sql: string, params: any[] = []): Promise<T[]> {
  return db.queryAsync ? db.queryAsync<T>(sql, params, 'heavy') : db.query<T>(sql, params);
}

export function readWaSetting(db: WaDb, key: string): string {
  try {
    return db.queryOne<{ value: string }>(`SELECT value FROM app_settings WHERE key = ?`, [key])?.value || '';
  } catch {
    return '';
  }
}

export function writeWaSetting(db: WaDb, key: string, value: string): void {
  try {
    db.run(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, [key, value]);
  } catch { /* no app_settings table (tests): what the setting guards simply runs again */ }
}

export function waLog(message: string): void {
  Logger.log(`[WhatsApp:ingest] ${message}`);
}

export function waWarn(message: string): void {
  Logger.warn(`[WhatsApp:ingest] ${message}`);
}

/** Emit without letting a broken listener stop ingest. */
export function safeEmit(channel: string, payload: unknown): void {
  try { waDeps().emit(channel, payload); } catch (err: any) { waWarn(`emit ${channel} failed: ${err?.message || err}`); }
}

export function safeEmitWa(type: string, accountId: string, data: unknown): void {
  try { waDeps().emitWa(type, accountId, data); } catch (err: any) { waWarn(`emit wa:${type} failed: ${err?.message || err}`); }
}
