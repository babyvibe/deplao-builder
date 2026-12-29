/**
 * What Deplao sends as a Page: text, files, voice notes, reactions. Every function takes one payload object and returns a
 * plain one; failures are BridgeErrors with a text the screen shows as it is.
 *
 * Facebook confirms a message with its id only, and the line that sent it gets no echo: it is stored here once
 * confirmed. When neither a confirmation nor a refusal comes, the chat itself is asked whether the message is there.
 * It is never sent again by itself: a customer must not get it twice.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { FbpAttachment, FbpAttachmentType, FbpReply } from '../../../models/facebookPage';
import { FBP_CHANNEL, FBP_MAX_FILE_BYTES, FBP_MAX_TEXT, isFbpCommentThread } from '../../../shared/facebookPage/ids';
import { tr } from '../../../shared/i18n';
import { BridgeError } from '../../bridges/BridgeError';
import { resolveUploadPath } from '../../file/uploadPath';
import { resolveOriginalLibraryPath } from '../../library/libraryCopy';
import { fbpDeps, fbpWarn, reasonOf, requireDb } from '../fbpDeps';
import { loadNewestFbpPage } from '../history/fbpHistory';
import { storeOwnReaction, storeSent } from '../ingest/fbpStore';
import { newClientId, type PageLine, type SendOptions, type SendResult } from '../line/PageLine';
import { paced } from './fbpPacing';

export interface FbpChatPayload { accountId: string; threadId: string }
export type FbpReplyInput = string | { msgId?: string; senderId?: string; text?: string };
interface SendBase extends FbpChatPayload { replyTo?: FbpReplyInput | null }

export interface FbpSendOutcome { messageId: string; msgId: string; otid: string; timestamp: number }
export interface FbpMediaOutcome extends FbpSendOutcome {
  messageIds?: string[];
  captionMessageId?: string;
  /** The files are out, the text after them is not. */
  captionError?: string;
}

/** `comments`: a comment conversation (`cmt_…`) will do too. */
export function chatOf(p: FbpChatPayload, { comments = false }: { comments?: boolean } = {}): FbpChatPayload {
  const accountId = String(p?.accountId ?? '').trim();
  const threadId = String(p?.threadId ?? '').trim();
  if (!accountId) throw new BridgeError('BAD_REQUEST', tr('Thiếu tài khoản Page'));
  if (!/^\d+$/.test(threadId) && !(comments && isFbpCommentThread(threadId))) throw new BridgeError('BAD_REQUEST', tr('Thiếu cuộc trò chuyện'));
  return { accountId, threadId };
}

export function checkText(text: unknown): string {
  const value = String(text ?? '');
  if (!value.trim()) throw new BridgeError('BAD_REQUEST', tr('Tin nhắn trống'));
  if (Array.from(value).length > FBP_MAX_TEXT) {
    throw new BridgeError('BAD_REQUEST', tr('Page chỉ gửi được tin nhắn tối đa {{max}} ký tự', { max: FBP_MAX_TEXT }));
  }
  return value;
}

// ─── Sending ────────────────────────────────────────────────────────────────

/** The quoted message, from Deplao's own copy when there is one. */
function quoteOf(accountId: string, reply: FbpReplyInput | null | undefined): FbpReply | undefined {
  const input = typeof reply === 'string' ? { msgId: reply } : reply;
  const messageId = String(input?.msgId ?? '').trim();
  if (!messageId) return undefined;
  const row = requireDb().queryOne<{ content: string; sender_id: string }>(
    `SELECT content, sender_id FROM messages WHERE owner_zalo_id = ? AND msg_id = ? AND channel = '${FBP_CHANNEL}'`, [accountId, messageId],
  );
  return { messageId, senderId: String(row?.sender_id || input?.senderId || ''), text: String(row?.content || input?.text || '').slice(0, 500) };
}

interface Content { text: string; attachments: FbpAttachment[]; files?: string[]; replyTo?: FbpReplyInput | null }

async function deliver(
  { accountId, threadId }: FbpChatPayload, content: Content, send: (line: PageLine, options: SendOptions) => Promise<SendResult>,
): Promise<FbpSendOutcome> {
  const clientId = newClientId(fbpDeps().now());
  const replyTo = quoteOf(accountId, content.replyTo);
  const result = await paced(accountId, () => send(fbpDeps().line(accountId), { clientId, ...(replyTo ? { replyTo: replyTo.messageId } : {}) }));
  let messageId = '';
  if ('messageId' in result) messageId = result.messageId;
  else if (result.uncertain) messageId = await findSent(accountId, threadId, clientId);
  else throw new BridgeError('BAD_REQUEST', tr('Facebook không nhận tin này: {{reason}}', { reason: result.reason }));
  let timestamp = fbpDeps().serverNow(accountId);
  try {
    timestamp = storeSent(accountId, { threadId, messageId, clientId, text: content.text, attachments: content.attachments, replyTo }, content.files);
  } catch (err) {
    // The customer has it: a problem of the database here must not look like a failed send.
    fbpWarn(`a sent message could not be stored: ${reasonOf(err)}`);
  }
  return { messageId, msgId: messageId, otid: clientId, timestamp };
}

/** The answer to a send stayed out. The chat tells whether the message is there: its number came back with it. */
async function findSent(accountId: string, threadId: string, clientId: string): Promise<string> {
  const { line, pause } = fbpDeps();
  const isOpen = () => { try { return line(accountId).isOpen; } catch { return false; } };
  for (let i = 0; i < 20 && !isOpen(); i++) await pause(1000);
  let asked = false;
  try {
    await loadNewestFbpPage(accountId, threadId);
    asked = true;
  } catch (err) {
    fbpWarn(`cannot tell whether a message was sent: ${reasonOf(err)}`);
  }
  const row = requireDb().queryOne<{ msg_id: string }>(
    `SELECT msg_id FROM messages WHERE owner_zalo_id = ? AND cli_msg_id = ? AND CAST(thread_id AS TEXT) = ? LIMIT 1`, [accountId, clientId, threadId],
  );
  if (row?.msg_id) return String(row.msg_id);
  if (asked) throw new BridgeError('NETWORK', tr('Tin chưa gửi được, bạn gửi lại nhé'));
  throw new BridgeError('TIMEOUT', tr('Facebook chưa xác nhận tin này. Xem lại cuộc trò chuyện trước khi gửi lại.'));
}

export interface SendTextPayload extends SendBase { text: string }

export async function sendText(p: SendTextPayload): Promise<FbpSendOutcome> {
  const chat = chatOf(p);
  const text = checkText(p.text);
  return deliver(chat, { text, attachments: [], replyTo: p.replyTo }, (line, options) => line.sendText(chat.threadId, text, options));
}

// ─── Files ──────────────────────────────────────────────────────────────────

const KINDS: Array<[FbpAttachmentType, RegExp]> = [
  ['image', /\.(jpe?g|png|webp|heic|bmp)$/i], ['gif', /\.gif$/i], ['video', /\.(mp4|mov|webm|m4v|avi|mkv)$/i], ['audio', /\.(mp3|m4a|aac|wav|ogg|opus)$/i],
];
const kindOf = (file: string): FbpAttachmentType => KINDS.find(([, ending]) => ending.test(file))?.[0] ?? 'file';

export interface UploadFile { path: string; kind: FbpAttachmentType; size: number }

export function fileOf(raw: unknown): UploadFile {
  const file = resolveUploadPath(raw, () => fbpDeps().mediaBaseDir());
  let size = 0;
  try { size = file ? fs.statSync(file).size : 0; } catch { size = 0; }
  if (!size) throw new BridgeError('FILE_INVALID', tr('Không đọc được tệp cần gửi'));
  if (size > FBP_MAX_FILE_BYTES) throw new BridgeError('FILE_TOO_LARGE', tr('Page chỉ gửi được tệp tối đa {{max}} MB', { max: FBP_MAX_FILE_BYTES / 1024 / 1024 }));
  return { path: file, kind: kindOf(file), size };
}

const describe = (file: UploadFile, more: Partial<FbpAttachment> = {}): FbpAttachment =>
  ({ type: file.kind, name: path.basename(file.path), size: file.size, ...more });

/** One message with files that are up already. */
const deliverFiles = (chat: FbpChatPayload, files: UploadFile[], ids: string[], p: Pick<SendBase, 'replyTo'>, more: Partial<FbpAttachment> = {}) =>
  deliver(chat, {
    text: '', attachments: files.map((f) => describe(f, more)), replyTo: p.replyTo,
    files: files.map((f) => fbpDeps().toRelativePath(resolveOriginalLibraryPath(f.path))),
  }, (line, options) => line.sendFiles(chat.threadId, ids, options));

/** A message holds files or text, never both: the text follows. */
async function captionAfter(chat: FbpChatPayload, caption: string): Promise<Pick<FbpMediaOutcome, 'captionMessageId' | 'captionError'>> {
  if (!caption) return {};
  try {
    return { captionMessageId: (await sendText({ ...chat, text: caption })).messageId };
  } catch (err: any) {
    return { captionError: err?.message || String(err) };
  }
}

/** Checked before anything goes out: a text that is too long must not leave the files alone in the chat. */
const captionOf = (caption: unknown): string => (String(caption ?? '').trim() ? checkText(caption) : '');

export interface SendMediaPayload extends SendBase { filePath: string; caption?: string; width?: number; height?: number }

export async function sendMedia(p: SendMediaPayload): Promise<FbpMediaOutcome> {
  const chat = chatOf(p);
  const file = fileOf(p.filePath);
  const caption = captionOf(p.caption);
  const id = await fbpDeps().upload(chat.accountId, file.path);
  const out = await deliverFiles(chat, [file], [id], p, { ...(p.width ? { width: p.width } : {}), ...(p.height ? { height: p.height } : {}) });
  return { ...out, ...(await captionAfter(chat, caption)) };
}

export interface SendAlbumPayload extends SendBase { filePaths: string[]; caption?: string }

/** Photos go out as one message; anything else, or photos Facebook does not take together, one after the other. */
export async function sendAlbum(p: SendAlbumPayload): Promise<FbpMediaOutcome> {
  const chat = chatOf(p);
  const files = (p.filePaths || []).filter(Boolean).map(fileOf);
  if (!files.length) throw new BridgeError('BAD_REQUEST', tr('Không có tệp để gửi'));
  const caption = captionOf(p.caption);
  const ids: string[] = [];
  for (const file of files) ids.push(await fbpDeps().upload(chat.accountId, file.path));
  let sent: FbpSendOutcome[] = [];
  if (files.length > 1 && files.every((f) => f.kind === 'image')) {
    try {
      sent = [await deliverFiles(chat, files, ids, p)];
    } catch (err: any) {
      if (err?.code !== 'BAD_REQUEST') throw err; // only a plain refusal leaves nothing behind
      fbpWarn('photos not taken as one message, sending them one by one');
    }
  }
  if (!sent.length) {
    for (const [i, file] of files.entries()) sent.push(await deliverFiles(chat, [file], [ids[i]], { replyTo: i ? null : p.replyTo }));
  }
  return { ...sent[0], messageIds: sent.map((s) => s.messageId), ...(await captionAfter(chat, caption)) };
}

export interface SendVoicePayload extends SendBase { filePath: string; durationMs?: number; durationSec?: number }

export async function sendVoice(p: SendVoicePayload): Promise<FbpSendOutcome> {
  const chat = chatOf(p);
  const file: UploadFile = { ...fileOf(p.filePath), kind: 'audio' };
  const durationMs = Math.round(Number(p.durationMs) || (Number(p.durationSec) || 0) * 1000);
  const id = await fbpDeps().upload(chat.accountId, file.path, { voice: true });
  return deliverFiles(chat, [file], [id], p, durationMs ? { durationMs } : {});
}

// ─── Reactions ──────────────────────────────────────────────────────────────

/** One reaction per message for the whole Page; without an emoji it is taken back. */
export async function react(p: FbpChatPayload & { msgId: string; emoji?: string }): Promise<Record<string, never>> {
  const chat = chatOf(p);
  const msgId = String(p.msgId ?? '').trim();
  if (!msgId) throw new BridgeError('BAD_REQUEST', tr('Thiếu tin nhắn'));
  const emoji = String(p.emoji ?? '');
  await paced(chat.accountId, () => fbpDeps().line(chat.accountId).react(chat.threadId, msgId, emoji));
  storeOwnReaction(chat.accountId, msgId, emoji);
  return {};
}
