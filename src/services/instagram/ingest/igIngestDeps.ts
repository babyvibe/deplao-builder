/**
 * Everything Instagram ingest needs from the outside world (DB, events, bridge RPC, media folder, clock), behind one
 * small object so the tests run on an in-memory SQLite without Electron. Production defaults are resolved lazily.
 */
import Logger from '../../../utils/Logger';

/** The subset of DatabaseService ingest uses (DatabaseService satisfies it). */
export interface IgDb {
  run(sql: string, params?: any[]): void;
  runChanges(sql: string, params?: any[]): number;
  query<T>(sql: string, params?: any[]): T[];
  queryOne<T>(sql: string, params?: any[]): T | undefined | null;
  /** Opens one write transaction; the returned function commits. Must be called before the next await. */
  beginWriteBatch(): () => void;
}

export interface IgIngestDeps {
  db: () => IgDb | null;
  /** Shared main -> renderer event (EventBroadcaster.emit: before-send hooks = workflow, employee relay, API events). */
  emit: (channel: string, payload: unknown) => void;
  /** Channel event on 'ig:event' (emitIgEvent). Always carries accountId so the employee relay routes it. */
  emitIg: (type: string, accountId: string, data: unknown) => void;
  /** Request on the account's bridge (InstagramService.request: rejects when the bridge is not running). */
  rpc: <T = any>(accountId: string, method: string, params?: Record<string, any>, timeoutMs?: number) => Promise<T>;
  /** Root media folder (media/<accountId>/... lives under it). */
  mediaBaseDir: () => string;
  /** Absolute file path -> the "media/<acc>/..." form stored in messages.local_paths. */
  toRelativePath: (absPath: string) => string;
  now: () => number;
  /** Rest between history write batches (lets the UI breathe). */
  rest: () => Promise<void>;
  /** Wait between two history requests of one catch-up (gentle on Instagram). */
  pause: (ms: number) => Promise<void>;
}

function defaultDeps(): IgIngestDeps {
  return {
    db: () => {
      /* eslint-disable-next-line @typescript-eslint/no-var-requires */
      const DatabaseService = require('../../database/DatabaseService').default;
      return DatabaseService.getInstance() as IgDb;
    },
    emit: (channel, payload) => {
      /* eslint-disable-next-line @typescript-eslint/no-var-requires */
      require('../../event/EventBroadcaster').default.emit(channel, payload);
    },
    emitIg: (type, accountId, data) => {
      /* eslint-disable-next-line @typescript-eslint/no-var-requires */
      require('../igEvents').emitIgEvent(type, accountId, data);
    },
    rpc: (accountId, method, params = {}, timeoutMs) => {
      /* eslint-disable-next-line @typescript-eslint/no-var-requires */
      const { getInstagramService } = require('../InstagramService') as typeof import('../InstagramService');
      return getInstagramService().request(accountId, method, params, timeoutMs ? { timeoutMs } : undefined);
    },
    mediaBaseDir: () => {
      /* eslint-disable-next-line @typescript-eslint/no-var-requires */
      return require('../../file/FileStorageService').default.getBaseDir();
    },
    toRelativePath: (absPath) => {
      /* eslint-disable-next-line @typescript-eslint/no-var-requires */
      return require('../../file/FileStorageService').default.toRelativePath(absPath);
    },
    now: () => Date.now(),
    rest: () => new Promise((resolve) => setTimeout(resolve, 15)),
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),
  };
}

let current: IgIngestDeps | null = null;

export function igDeps(): IgIngestDeps {
  return (current ??= defaultDeps());
}

/** Tests: replace some or all dependencies (null restores the defaults). */
export function setIgIngestDepsForTests(patch: Partial<IgIngestDeps> | null): void {
  current = patch ? { ...defaultDeps(), ...patch } : null;
}

export function igLog(message: string): void {
  Logger.log(`[Instagram:ingest] ${message}`);
}

export function igWarn(message: string): void {
  Logger.warn(`[Instagram:ingest] ${message}`);
}

/** Emit without letting a broken listener stop ingest. */
export function safeEmit(channel: string, payload: unknown): void {
  try { igDeps().emit(channel, payload); } catch (err: any) { igWarn(`emit ${channel} failed: ${err?.message || err}`); }
}

export function safeEmitIg(type: string, accountId: string, data: unknown): void {
  try { igDeps().emitIg(type, accountId, data); } catch (err: any) { igWarn(`emit ig:${type} failed: ${err?.message || err}`); }
}

/** The ingest DB or a thrown error (an event must not be marked handled when nothing could be stored). */
export function requireDb(): IgDb {
  const db = igDeps().db();
  if (!db) throw new Error('Instagram ingest: database not ready');
  return db;
}

export const IG = 'instagram';
