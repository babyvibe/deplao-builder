/**
 * Everything the Facebook Page services need from the outside world (DB, events, the open line, uploads, media folder,
 * clock), behind one small object, so the tests run on an in-memory SQLite and a stand-in server. The real ones are
 * loaded on first use.
 */
import Logger from '../../utils/Logger';
import type { GraphQuestion } from './comments/commentDocs';
import type { FbpEventType } from './fbpEvents';
import type { PageLine } from './line/PageLine';
import type { GraphAnswer, PhotoAnswer } from './session/suiteGraph';

/** The part of DatabaseService this channel uses. */
export interface FbpDb {
  run(sql: string, params?: any[]): void;
  runChanges(sql: string, params?: any[]): number;
  query<T>(sql: string, params?: any[]): T[];
  queryOne<T>(sql: string, params?: any[]): T | undefined | null;
  /** All or nothing: a throw inside rolls everything back. */
  transaction<T>(fn: () => T): T;
}

export interface FbpDeps {
  db: () => FbpDb | null;
  /** Shared main → renderer event (workflow, employee relay and API events hook in here). */
  emit: (channel: string, payload: unknown) => void;
  emitFbp: (type: FbpEventType, accountId: string, data: unknown) => void;
  /** The open line of a Page; throws NOT_CONNECTED when there is none. */
  line: (accountId: string) => PageLine;
  /** Sends a file up and returns the id a message carries it with. */
  upload: (accountId: string, file: string, options?: { voice?: boolean }) => Promise<string>;
  /** Fetches a file from Facebook's own servers. */
  download: (accountId: string, url: string, target: string) => Promise<void>;
  /** A question about posts and comments, asked as the Page. */
  graph: (accountId: string, question: GraphQuestion, timeoutMs?: number) => Promise<GraphAnswer>;
  /** The page behind an address of Facebook, as the admin's browser gets it. */
  openLink: (accountId: string, url: string) => Promise<string>;
  /** Sends a photo up that a comment then carries. */
  uploadPhoto: (accountId: string, profileId: string, placeId: string, file: string) => Promise<PhotoAnswer>;
  mediaBaseDir: () => string;
  /** Absolute file path → the "media/<account>/..." form of messages.local_paths. */
  toRelativePath: (absPath: string) => string;
  now: () => number;
  /** The time on Facebook's side: the clock of this computer may be off. */
  serverNow: (accountId: string) => number;
  pause: (ms: number) => Promise<void>;
  /** Resolves once the app has finished starting: slow background work waits for it. */
  settled: () => Promise<void>;
  /** Nobody sits at this computer right now. */
  idle: () => boolean;
}

const IDLE_MS = 5 * 60_000;

/* eslint-disable @typescript-eslint/no-var-requires */
function defaultDeps(): FbpDeps {
  const service = () => (require('./FacebookPageService') as typeof import('./FacebookPageService')).getFacebookPageService();
  return {
    db: () => require('../database/DatabaseService').default.getInstance() as FbpDb,
    emit: (channel, payload) => require('../event/EventBroadcaster').default.emit(channel, payload),
    emitFbp: (type, accountId, data) => (require('./fbpEvents') as typeof import('./fbpEvents')).emitFbpEvent(type, accountId, data),
    line: (accountId) => service().line(accountId),
    upload: (accountId, file, options) => service().upload(accountId, file, options),
    download: (accountId, url, target) => service().download(accountId, url, target),
    graph: (accountId, question, timeoutMs) => service().graph(accountId, question, timeoutMs),
    openLink: (accountId, url) => service().openLink(accountId, url),
    uploadPhoto: (accountId, profileId, placeId, file) => service().uploadPhoto(accountId, profileId, placeId, file),
    mediaBaseDir: () => require('../file/FileStorageService').default.getBaseDir(),
    toRelativePath: (absPath) => require('../file/FileStorageService').default.toRelativePath(absPath),
    now: () => Date.now(),
    serverNow: (accountId) => service().serverNow(accountId),
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),
    settled: () => new Promise((resolve) => {
      (require('../../utils/startup/startupSettle') as typeof import('../../utils/startup/startupSettle')).whenStartupSettled(() => resolve());
    }),
    idle: () => ((require('../../utils/startup/systemIdle') as typeof import('../../utils/startup/systemIdle')).systemIdleInfo()?.idleMs ?? 0) > IDLE_MS,
  };
}
/* eslint-enable @typescript-eslint/no-var-requires */

let current: FbpDeps | null = null;

export function fbpDeps(): FbpDeps {
  return (current ??= defaultDeps());
}

/** Tests: replaces some or all of them (null restores the real ones). */
export function setFbpDepsForTests(patch: Partial<FbpDeps> | null): void {
  current = patch ? { ...defaultDeps(), ...patch } : null;
}

export const fbpLog = (message: string): void => { Logger.log(`[FacebookPage] ${message}`); };
export const fbpWarn = (message: string): void => { Logger.warn(`[FacebookPage] ${message}`); };

/** What an error may put into the log: its code or message, never content. */
export const reasonOf = (err: any): string => String(err?.code || err?.message || err);

/** An event for the others; a broken listener must not stop the channel. */
export function safeEmit(channel: string, payload: unknown): void {
  try { fbpDeps().emit(channel, payload); } catch (err) { fbpWarn(`emit ${channel} failed: ${reasonOf(err)}`); }
}

export function safeEmitFbp(type: FbpEventType, accountId: string, data: unknown): void {
  try { fbpDeps().emitFbp(type, accountId, data); } catch (err) { fbpWarn(`emit fbp:${type} failed: ${reasonOf(err)}`); }
}

export function requireDb(): FbpDb {
  const db = fbpDeps().db();
  if (!db) throw new Error('Facebook Page: database not ready');
  return db;
}
