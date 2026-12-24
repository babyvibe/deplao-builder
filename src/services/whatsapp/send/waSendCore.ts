/**
 * Shared pieces of the WhatsApp send services: bridge RPC with the right timeouts, message references built from the
 * stored row, and "save what I just sent" (server timestamp from the bridge, deduped against the bridge echo because
 * saveWaMessage dedupes on (account, thread, msg id)).
 *
 * Every service function takes ONE payload object ({ accountId, threadId, ... }) and returns a plain object; the IPC
 * layer wraps it into { success, ... }.
 */
import { tr } from '../../../shared/i18n';
import Logger from '../../../utils/Logger';
import { resolveOriginalLibraryPath } from '../../library/libraryCopy';
import { normalizeWaJid, waChatType, waPhoneJid, isWaGroupJid, isWaNewsletterJid } from '../../../shared/whatsapp/jid';
import { toWhatsAppText, type WaRichMention, type WaRichStyle } from '../../../shared/whatsapp/formatting';
import type { WaMessage, WaMessageRef, WaQuote } from '../../../models/whatsapp';
import { openWaDb } from '../contacts/waIdentity';
import { safeEmit, waDeps } from '../ingest/waIngestDeps';
import { findWaMessage, parseList, saveWaMessage } from '../ingest/waMessages';

/** Handler timeouts of the bridge are 90 s (sends) and 30 min (uploads); Node waits a little longer. */
export const SEND_TIMEOUT_MS = 95_000;
export const UPLOAD_TIMEOUT_MS = 600_000;
export const QUERY_TIMEOUT_MS = 35_000;

export interface WaAccountPayload { accountId: string }
export interface WaChatPayload extends WaAccountPayload { threadId: string }

export function requireAccount(accountId: unknown): string {
  const id = String(accountId || '').trim();
  if (!id) throw new Error(tr('Thiếu tài khoản WhatsApp'));
  return id;
}

/** Destination JID of a conversation id (a bare phone number is accepted for a new chat). */
export function chatJid(threadId: unknown): string {
  const raw = String(threadId ?? '').trim();
  const jid = normalizeWaJid(raw) || waPhoneJid(raw);
  if (!jid) throw new Error(tr('Thiếu cuộc trò chuyện'));
  return jid;
}

export function bridge<T = any>(accountId: string, method: string, params: Record<string, any> = {}, timeoutMs = QUERY_TIMEOUT_MS): Promise<T> {
  return waDeps().rpc<T>(requireAccount(accountId), method, params, timeoutMs);
}

// ─── Message references ───────────────────────────────────────────────────

/** Stored msg_type -> the type hint the bridge expects in a quoted message. */
const QUOTE_TYPE: Record<string, string> = { file: 'document', recalled: 'text' };

export interface WaMessageHint {
  /** Message id in the conversation. */
  msgId: string;
  /** Sender (groups); read from the stored row when absent. */
  senderId?: string;
  fromMe?: boolean;
  timestamp?: number;
}

function newsletterServerId(row: { attachments: string } | null): string {
  const meta = parseList(row?.attachments).find((a) => a?.type === 'wa');
  return meta?.newsletter?.serverId ? String(meta.newsletter.serverId) : '';
}

/** MessageRef of a stored message: sender / fromMe / timestamp come from the row unless the caller knows better. */
export function messageRef(accountId: string, threadId: string, hint: WaMessageHint | string): WaMessageRef {
  const h: WaMessageHint = typeof hint === 'string' ? { msgId: hint } : hint;
  const chat = chatJid(threadId);
  const db = openWaDb();
  const row = db ? findWaMessage(db, accountId, threadId, h.msgId) : null;
  const fromMe = h.fromMe ?? (row ? row.is_sent === 1 : false);
  const sender = h.senderId || (row && !fromMe ? row.sender_id : '');
  const timestamp = Number(h.timestamp || row?.timestamp || 0);
  // Newsletters address a message by its server id.
  const id = isWaNewsletterJid(chat) && newsletterServerId(row) ? newsletterServerId(row) : String(h.msgId);
  return {
    chat, id, fromMe,
    ...(isWaGroupJid(chat) && !fromMe && sender ? { sender: normalizeWaJid(sender) || sender } : {}),
    ...(timestamp ? { timestamp } : {}),
  };
}

export interface WaReplyInput extends WaMessageHint { text?: string; type?: string }

/** Bridge `replyTo` + the quote stored with the sent message. */
export function resolveReply(accountId: string, threadId: string, reply?: WaReplyInput | string | null): { replyTo?: Record<string, any>; quote?: WaQuote } {
  if (!reply) return {};
  const input: WaReplyInput = typeof reply === 'string' ? { msgId: reply } : reply;
  if (!input.msgId) return {};
  const db = openWaDb();
  const row = db ? findWaMessage(db, accountId, threadId, String(input.msgId)) : null;
  const ref = messageRef(accountId, threadId, input);
  const type = input.type || (row ? QUOTE_TYPE[row.msg_type] || row.msg_type : '');
  const text = String(input.text ?? (row && row.msg_type !== 'recalled' ? row.content : '') ?? '').slice(0, 500);
  return {
    replyTo: { ...ref, ...(text ? { text } : {}), ...(type ? { type } : {}) },
    quote: { id: ref.id, ...(ref.sender ? { sender: ref.sender } : {}), chat: ref.chat, ...(type ? { type } : {}), ...(text ? { text } : {}) },
  };
}

// ─── Text with styles and mentions ────────────────────────────────────────

export interface WaTextInput {
  text: string;
  styles?: WaRichStyle[] | null;
  mentions?: WaRichMention[] | null;
  mentionAll?: boolean;
}

/** Deplao rich text -> WhatsApp text + MentionedJID list. */
export function whatsappText(input: WaTextInput): { text: string; mentions: string[] } {
  return toWhatsAppText({ text: String(input.text ?? ''), styles: input.styles, mentions: input.mentions });
}

// ─── Saving what was sent ─────────────────────────────────────────────────

export interface WaSendResult { id: string; timestamp: number; serverId?: string; attachment?: any }

export type WaSentSpec = Partial<Omit<WaMessage, 'id' | 'chat' | 'timestamp' | 'fromMe'>> & Pick<WaMessage, 'type'>;

/** Stores a message the user just sent, at the server time the bridge returned. Never throws: the send itself succeeded. */
export function saveSentMessage(accountId: string, threadId: string, res: WaSendResult, spec: WaSentSpec, localPath?: string): void {
  try {
    const chat = chatJid(threadId);
    const ts = Number(res.timestamp) || waDeps().now();
    const attachments = spec.attachments?.length ? spec.attachments : (res.attachment ? [res.attachment] : undefined);
    saveWaMessage(accountId, {
      chatType: waChatType(chat) || 'user',
      sender: '',
      isGroup: isWaGroupJid(chat),
      ...spec,
      ...(attachments ? { attachments } : {}),
      id: String(res.id), chat, timestamp: ts, fromMe: true,
    } as WaMessage);
    if (localPath && attachments?.length) rememberLocalFile(accountId, threadId, String(res.id), attachments[0]?.kind, localPath);
  } catch (err: any) {
    // The bridge echo saves it anyway.
    Logger.warn(`[WhatsApp:send] save sent message failed: ${err?.message || err}`);
  }
}

const PATH_KEY: Record<string, string> = { image: 'main', sticker: 'main', video: 'video', gif: 'video', voice: 'voice', audio: 'voice', document: 'file' };

/** The file the user picked is the local copy of the sent media (the bubble shows it at once). */
function rememberLocalFile(accountId: string, threadId: string, msgId: string, kind: string, file: string): void {
  const db = openWaDb();
  if (!db) return;
  const storedFile = resolveOriginalLibraryPath(file);
  const key = PATH_KEY[kind] || 'file';
  db.run(
    `UPDATE messages SET local_paths = ? WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`,
    [JSON.stringify({ [key]: storedFile }), accountId, threadId, msgId],
  );
  // The bubble was announced before the path was known: tell the open chat window.
  safeEmit('event:localPath', { zaloId: accountId, msgId, threadId, localPaths: { [key]: storedFile } });
}

/** Common result of a send for the callers (UI adapter, API, workflow): msgId = messageId = the WhatsApp message id. */
export function sendOutcome(res: WaSendResult): { messageId: string; msgId: string; timestamp: number; serverId?: string } {
  return { messageId: String(res.id), msgId: String(res.id), timestamp: Number(res.timestamp) || 0, ...(res.serverId ? { serverId: res.serverId } : {}) };
}

/** Disappearing timer to apply to a send (`ephemeralSec`), from the payload. */
export function ephemeralOf(payload: { ephemeralSec?: number }): { ephemeralSec?: number } {
  const n = Math.floor(Number(payload.ephemeralSec) || 0);
  return n > 0 ? { ephemeralSec: n } : {};
}
