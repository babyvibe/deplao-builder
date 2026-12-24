/**
 * Shared pieces of the Instagram send services: bridge RPC with the right timeouts, per-account pacing, offline threading
 * ids, input checks (text length, thread id), and "save what I just sent" (server timestamp from the bridge, deduped
 * against the bridge echo: by message id when the send result carried it, else by the offline threading id kept in
 * cli_msg_id, see saveIgMessage).
 *
 * Every service function takes ONE payload object ({ accountId, threadId, ... }) and returns a plain object; the IPC layer
 * wraps it into { success, ... }. Failures are thrown as BridgeError (code + message the UI can show).
 */
import { tr } from '../../../shared/i18n';
import Logger from '../../../utils/Logger';
import { resolveOriginalLibraryPath } from '../../library/libraryCopy';
import type { IgWireMessage } from '../ingest/igMessageMap';
import { igDeps, requireDb, type IgDb } from '../ingest/igIngestDeps';
import { ensureIgTables, igSelfId } from '../ingest/igSchema';
import { saveIgMessage } from '../ingest/igMessageStore';
import { BridgeError } from '../../bridges/BridgeError';

/** Instagram refuses a text longer than this (hello.limits.maxTextLength). */
export const IG_MAX_TEXT = 1000;
export const IG_MAX_GROUP_TITLE = 100;
export const IG_EDIT_MAX_COUNT = 5;
export const IG_EDIT_WINDOW_MS = 15 * 60_000;

/** Bridge send handlers answer within 90 s; uploads can take longer. */
export const SEND_TIMEOUT_MS = 95_000;
export const UPLOAD_TIMEOUT_MS = 300_000;
export const QUERY_TIMEOUT_MS = 35_000;

export interface IgAccountPayload { accountId: string }
export interface IgChatPayload extends IgAccountPayload { threadId: string }

export function requireAccount(accountId: unknown): string {
  const id = String(accountId || '').trim();
  if (!id) throw new BridgeError('BAD_REQUEST', tr('Thiếu tài khoản Instagram'));
  return id;
}

export function requireThread(threadId: unknown): string {
  const id = String(threadId ?? '').trim();
  if (!id) throw new BridgeError('BAD_REQUEST', tr('Thiếu cuộc trò chuyện'));
  return id;
}

export function requireMessageId(messageId: unknown): string {
  const id = String(messageId ?? '').trim();
  if (!id) throw new BridgeError('BAD_REQUEST', tr('Thiếu tin nhắn'));
  return id;
}

/** Length in characters (an emoji counts as one), like the bridge check. */
export function charLength(text: string): number {
  return Array.from(text).length;
}

/** Text of a message: not empty, at most 1000 characters (a BridgeError the UI shows as it is). */
export function checkText(text: unknown): string {
  const value = String(text ?? '');
  if (!value.trim()) throw new BridgeError('BAD_REQUEST', tr('Tin nhắn trống'));
  if (charLength(value) > IG_MAX_TEXT) {
    throw new BridgeError('BAD_REQUEST', tr('Instagram chỉ nhận tin nhắn tối đa {{max}} ký tự', { max: IG_MAX_TEXT }));
  }
  return value;
}

export function bridge<T = any>(accountId: string, method: string, params: Record<string, any> = {}, timeoutMs = QUERY_TIMEOUT_MS): Promise<T> {
  return igDeps().rpc<T>(requireAccount(accountId), method, params, timeoutMs);
}

/** The shared DB with the Instagram side tables ready. */
export function igDb(): IgDb {
  const db = requireDb();
  ensureIgTables(db);
  return db;
}

// ─── Pacing ────────────────────────────────────────────────────────────────

interface PacingState { gapMs: number; jitterMs: number; sleep: (ms: number) => Promise<void> }

const pacing: PacingState = {
  gapMs: 700,
  jitterMs: 500,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

const chains = new Map<string, Promise<unknown>>();
const lastStart = new Map<string, number>();

/**
 * One send at a time per account, with a short human-like rest between two sends: a burst (album, text after media,
 * campaign) never goes out in the same instant. Errors of one send do not block the next.
 */
export function paced<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(accountId) ?? Promise.resolve();
  const run = async (): Promise<T> => {
    const gap = pacing.gapMs + (pacing.jitterMs > 0 ? Math.floor(Math.random() * pacing.jitterMs) : 0);
    const wait = gap > 0 ? (lastStart.get(accountId) ?? 0) + gap - igDeps().now() : 0;
    if (wait > 0) await pacing.sleep(wait);
    lastStart.set(accountId, igDeps().now());
    return fn();
  };
  const next = prev.then(run, run);
  chains.set(accountId, next.catch(() => undefined));
  return next;
}

/** Tests: no rest between sends (or a custom one). */
export function setIgSendPacingForTests(patch: Partial<PacingState> | null): void {
  pacing.gapMs = patch?.gapMs ?? 700;
  pacing.jitterMs = patch?.jitterMs ?? 500;
  pacing.sleep = patch?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  chains.clear();
  lastStart.clear();
}

// ─── Offline threading id ──────────────────────────────────────────────────

/** Offline threading id of a send: a 63-bit number (time << 22 | random), the shape Instagram's own apps use. */
export function newOtid(): string {
  const random = Math.floor(Math.random() * 0x3fffff);
  return String((BigInt(igDeps().now()) << 22n) | BigInt(random));
}

// ─── Replies and mentions ──────────────────────────────────────────────────

export interface IgReplyInput { msgId: string; senderId?: string; text?: string }

/** `replyTo` of the payload: a message id, or { msgId } (the adapter passes the quote). */
export function replyTarget(reply: IgReplyInput | string | null | undefined): string {
  if (!reply) return '';
  return String(typeof reply === 'string' ? reply : reply.msgId || '').trim();
}

export interface IgMentionInput { uid?: string; pos?: number; len?: number; userId?: string; offset?: number; length?: number }

/** Mentions in the bridge shape; accepts the composer's { uid, pos, len } as well. Offsets are UTF-16 units. */
export function bridgeMentions(list: IgMentionInput[] | null | undefined, text: string): Array<{ userId: string; offset: number; length: number }> {
  const out: Array<{ userId: string; offset: number; length: number }> = [];
  for (const m of list || []) {
    const userId = String(m?.userId ?? m?.uid ?? '').trim();
    const offset = Number(m?.offset ?? m?.pos);
    const length = Number(m?.length ?? m?.len);
    if (!userId || !Number.isFinite(offset) || !Number.isFinite(length) || length <= 0 || offset < 0 || offset + length > text.length) continue;
    out.push({ userId, offset, length });
  }
  return out;
}

// ─── Saving what was sent ──────────────────────────────────────────────────

export interface IgSendResult { messageId?: string; otid?: string; timestamp?: number }

export interface IgSentSpec {
  kind: IgWireMessage['kind'];
  text?: string;
  attachments?: IgWireMessage['attachments'];
  mentions?: IgWireMessage['mentions'];
  replyTo?: IgWireMessage['replyTo'];
  /** File the user picked: the local copy of the sent media (the bubble shows it at once). */
  localPath?: string;
}

/** Id of the stored row while the real message id is unknown (the echo repairs it by otid). */
export const pendingMessageId = (otid: string): string => `ig_pending_${otid}`;

/**
 * Stores a message the user just sent, at the server time the bridge returned. Never throws: the send itself worked.
 * The row carries cli_msg_id = otid, so the echo from the bridge matches it (same message id: duplicate; no id yet:
 * repaired by otid).
 */
export function saveSentMessage(accountId: string, threadId: string, res: IgSendResult, otid: string, spec: IgSentSpec): string {
  const messageId = String(res?.messageId || '').trim() || pendingMessageId(otid);
  try {
    const db = igDb();
    const timestamp = Number(res?.timestamp) || igDeps().now();
    const self = igSelfId(db, accountId);
    const wire: IgWireMessage = {
      id: messageId, threadId, senderId: self, isSelf: true, timestamp, otid: String(res?.otid || otid),
      kind: spec.kind, ...(spec.text ? { text: spec.text } : {}),
      ...(spec.attachments?.length ? { attachments: spec.attachments } : {}),
      ...(spec.mentions?.length ? { mentions: spec.mentions } : {}),
      ...(spec.replyTo ? { replyTo: spec.replyTo } : {}),
    };
    saveIgMessage(db, accountId, wire, 'live');
    if (spec.localPath) rememberLocalFile(db, accountId, threadId, messageId, spec.localPath);
  } catch (err: any) {
    // The bridge echo saves it anyway.
    Logger.warn(`[Instagram:send] save sent message failed: ${err?.message || err}`);
  }
  return messageId;
}

function rememberLocalFile(db: IgDb, accountId: string, threadId: string, msgId: string, file: string): void {
  const rel = igDeps().toRelativePath(resolveOriginalLibraryPath(file));
  db.run(
    `UPDATE messages SET local_paths = ? WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'instagram'`,
    [JSON.stringify({ main: rel, att_0: rel }), accountId, threadId, msgId],
  );
  try {
    igDeps().emit('event:localPath', { zaloId: accountId, msgId, threadId, localPaths: { main: rel, att_0: rel } });
  } catch { /* the bubble reads the row on the next load */ }
}

/** Common result of a send for the callers (UI adapter, API, workflow): msgId = messageId = the Instagram message id. */
export function sendOutcome(messageId: string, res: IgSendResult, otid: string): { messageId: string; msgId: string; otid: string; timestamp: number } {
  return { messageId, msgId: messageId, otid: String(res?.otid || otid), timestamp: Number(res?.timestamp) || 0 };
}

/** The stored message (own row guard for edit / unsend). */
export interface IgStoredMessage {
  id: number;
  msg_id: string;
  sender_id: string;
  is_sent: number;
  timestamp: number;
  content: string;
  msg_type: string;
  is_recalled: number;
  edit_history: string | null;
  reactions: string;
}

export function findStoredMessage(db: IgDb, accountId: string, threadId: string, msgId: string): IgStoredMessage | null {
  return db.queryOne<IgStoredMessage>(
    `SELECT id, msg_id, sender_id, is_sent, timestamp, content, msg_type, is_recalled, edit_history, reactions FROM messages
     WHERE owner_zalo_id = ? AND msg_id = ? AND channel = 'instagram' AND CAST(thread_id AS TEXT) = ?`,
    [accountId, msgId, threadId],
  ) ?? null;
}
