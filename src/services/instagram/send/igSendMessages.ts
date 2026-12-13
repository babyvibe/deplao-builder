/**
 * Instagram message actions: send text / media / voice, react, edit, unsend, typing, pin a message.
 *
 * A send is saved at once with the server timestamp the bridge returns (the bridge echo is matched by message id or by
 * the offline threading id and changes nothing twice). Edits, unsends, reactions and pins are applied locally through
 * the same handlers the bridge events use, so the screen changes before the echo arrives.
 *
 * Instagram has no caption on media: a caption goes out as a separate text message AFTER the media, in that order.
 */
import * as path from 'path';
import { tr } from '../../../shared/i18n';
import { BridgeError } from '../../bridges/BridgeError';
import type { IgAttachment, IgMention } from '../../../models/instagram';
import { igDeps } from '../ingest/igIngestDeps';
import { resolveUploadPath } from '../../file/uploadPath';
import { igSelfId } from '../ingest/igSchema';
import { parseIgReactions } from '../ingest/igMessageMap';
import { applyIgEdit, applyIgPinMessage, applyIgReaction, applyIgUnsend } from '../ingest/igMessageUpdates';
import {
  IG_EDIT_MAX_COUNT, IG_EDIT_WINDOW_MS, SEND_TIMEOUT_MS, UPLOAD_TIMEOUT_MS, bridge, bridgeMentions, checkText, findStoredMessage,
  igDb, newOtid, paced, replyTarget, requireAccount, requireMessageId, requireThread, saveSentMessage, sendOutcome,
  type IgChatPayload, type IgMentionInput, type IgReplyInput, type IgSendResult,
} from './igSendCore';

interface SendBase extends IgChatPayload {
  replyTo?: IgReplyInput | string | null;
}

/** Quote kept with the stored message (the sender and text come from the replied row when Deplao has it). */
function quoteOf(accountId: string, threadId: string, reply: IgReplyInput | string | null | undefined) {
  const messageId = replyTarget(reply);
  if (!messageId) return undefined;
  const row = findStoredMessage(igDb(), accountId, threadId, messageId);
  const input = typeof reply === 'object' && reply ? reply : null;
  return {
    messageId,
    ...(row?.sender_id || input?.senderId ? { senderId: String(row?.sender_id || input?.senderId) } : {}),
    ...(row?.content || input?.text ? { text: String(row?.content || input?.text).slice(0, 500) } : {}),
  };
}

// ─── Text ─────────────────────────────────────────────────────────────────

export interface SendTextPayload extends SendBase {
  text: string;
  mentions?: IgMentionInput[];
}

export async function sendText(p: SendTextPayload) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const text = checkText(p.text);
  const mentions = bridgeMentions(p.mentions, text);
  const replyTo = replyTarget(p.replyTo);
  const otid = newOtid();
  const res = await paced(accountId, () => bridge<IgSendResult>(accountId, 'sendText', {
    threadId, text, otid, ...(replyTo ? { replyTo } : {}), ...(mentions.length ? { mentions } : {}),
  }, SEND_TIMEOUT_MS));
  const messageId = saveSentMessage(accountId, threadId, res, otid, {
    kind: 'text', text, mentions: mentions as IgMention[], replyTo: quoteOf(accountId, threadId, p.replyTo),
  });
  return sendOutcome(messageId, res, otid);
}

// ─── Media ────────────────────────────────────────────────────────────────

export type IgSendKind = 'image' | 'video' | 'gif' | 'audio' | 'sticker';

/** Accepts both vocabularies: the composer's fileType ('file', 'animation', 'photo') and the bridge's kind. */
export function igSendKind(kind: unknown, file: string): IgSendKind {
  switch (String(kind || '')) {
    case 'image': case 'photo': return 'image';
    case 'video': case 'video_note': return 'video';
    case 'gif': case 'animation': return 'gif';
    case 'audio': return 'audio';
    case 'sticker': return 'sticker';
  }
  const ext = path.extname(file).toLowerCase();
  if (['.jpg', '.jpeg', '.png', '.webp', '.heic'].includes(ext)) return 'image';
  if (ext === '.gif') return 'gif';
  if (['.mp4', '.mov', '.webm', '.ogv'].includes(ext)) return 'video';
  if (['.mp3', '.m4a', '.aac', '.wav'].includes(ext)) return 'audio';
  throw new BridgeError('FILE_INVALID', tr('Instagram chỉ nhận ảnh, video và âm thanh. Hãy chọn tệp khác.'));
}

export interface SendMediaPayload extends SendBase {
  filePath: string;
  kind?: string;
  fileType?: string;
  /** Sent as a separate text message after the media. */
  caption?: string;
  mimetype?: string;
  width?: number;
  height?: number;
}

/** Waits for the media, then sends the caption (when there is one): the order the receiver sees. */
async function captionAfter(accountId: string, threadId: string, caption: string): Promise<{ captionMessageId?: string; captionError?: string }> {
  if (!caption) return {};
  try {
    const out = await sendText({ accountId, threadId, text: caption });
    return { captionMessageId: out.messageId };
  } catch (err: any) {
    // The media is out: report the caption failure next to the media result instead of failing the send.
    return { captionError: err?.message || String(err) };
  }
}

export async function sendMedia(p: SendMediaPayload) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const file = resolveUploadPath(p.filePath, () => igDeps().mediaBaseDir());
  if (!file) throw new BridgeError('FILE_INVALID', tr('Thiếu tệp cần gửi'));
  const caption = String(p.caption || '').trim();
  // Checked before anything goes out: a caption too long must not leave the media sent alone.
  if (caption) checkText(caption);
  const kind = igSendKind(p.kind ?? p.fileType, file);
  const replyTo = replyTarget(p.replyTo);
  const otid = newOtid();
  const res = await paced(accountId, () => bridge<IgSendResult>(accountId, 'sendMedia', {
    threadId, path: file, kind, otid, ...(p.mimetype ? { mime: p.mimetype } : {}), ...(replyTo ? { replyTo } : {}),
  }, UPLOAD_TIMEOUT_MS));
  const attachment: IgAttachment = {
    kind: kind === 'audio' ? 'audio' : kind,
    ref: { threadId, messageId: '', index: 0 },
    ...(p.mimetype ? { mime: p.mimetype } : {}),
    ...(p.width ? { width: p.width } : {}),
    ...(p.height ? { height: p.height } : {}),
    fileName: path.basename(file),
  };
  const messageId = saveSentMessage(accountId, threadId, res, otid, {
    kind, attachments: [attachment], replyTo: quoteOf(accountId, threadId, p.replyTo), localPath: file,
  });
  return { ...sendOutcome(messageId, res, otid), ...(await captionAfter(accountId, threadId, caption)) };
}

export interface SendAlbumPayload extends SendBase {
  filePaths: string[];
  kind?: string;
  caption?: string;
}

/** Instagram has no album send: the files go out one after another (the first one replying), then the caption. */
export async function sendAlbum(p: SendAlbumPayload) {
  const files = (p.filePaths || []).map((f) => String(f || '').trim()).filter(Boolean);
  if (!files.length) throw new BridgeError('BAD_REQUEST', tr('Không có tệp để gửi'));
  const caption = String(p.caption || '').trim();
  if (caption) checkText(caption);
  const messageIds: string[] = [];
  for (let i = 0; i < files.length; i += 1) {
    const out = await sendMedia({
      accountId: p.accountId, threadId: p.threadId, filePath: files[i], kind: p.kind,
      ...(i === 0 && p.replyTo ? { replyTo: p.replyTo } : {}),
    });
    messageIds.push(out.messageId);
  }
  return { messageId: messageIds[0], msgId: messageIds[0], messageIds, ...(await captionAfter(p.accountId, p.threadId, caption)) };
}

export interface SendVoicePayload extends SendBase {
  filePath: string;
  durationMs?: number;
  durationSec?: number;
  /** 0..1 (or 0..255) bar heights. */
  waveform?: number[];
}

/** Voice note: audio/mp4 (.m4a) only, the bridge refuses anything else with FILE_INVALID. */
export async function sendVoice(p: SendVoicePayload) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const file = resolveUploadPath(p.filePath, () => igDeps().mediaBaseDir());
  if (!file) throw new BridgeError('FILE_INVALID', tr('Thiếu tệp cần gửi'));
  const durationMs = Math.round(Number(p.durationMs) || (Number(p.durationSec) || 0) * 1000);
  const waveform = Array.isArray(p.waveform) && p.waveform.length ? p.waveform.map(Number).filter((n) => Number.isFinite(n)) : undefined;
  const replyTo = replyTarget(p.replyTo);
  const otid = newOtid();
  const res = await paced(accountId, () => bridge<IgSendResult>(accountId, 'sendVoice', {
    threadId, path: file, otid, ...(durationMs > 0 ? { durationMs } : {}), ...(waveform ? { waveform } : {}), ...(replyTo ? { replyTo } : {}),
  }, UPLOAD_TIMEOUT_MS));
  const messageId = saveSentMessage(accountId, threadId, res, otid, {
    kind: 'voice',
    attachments: [{
      kind: 'voice', ref: { threadId, messageId: '', index: 0 }, mime: 'audio/mp4',
      ...(durationMs > 0 ? { durationMs } : {}), ...(waveform ? { waveform } : {}),
    }],
    replyTo: quoteOf(accountId, threadId, p.replyTo), localPath: file,
  });
  return sendOutcome(messageId, res, otid);
}

// ─── Actions on a message ─────────────────────────────────────────────────

export interface MessagePayload extends IgChatPayload { msgId: string }

/** react with an empty emoji removes the reaction. One reaction per person: a new one replaces the old. */
export async function react(p: MessagePayload & { emoji?: string }) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const msgId = requireMessageId(p.msgId);
  const emoji = String(p.emoji ?? '');
  const db = igDb();
  const self = igSelfId(db, accountId);
  const row = findStoredMessage(db, accountId, threadId, msgId);
  // Mine is stored under the account id; rows saved before keep it under my Instagram id
  const own = row ? parseIgReactions(row.reactions).lastByUser : undefined;
  const previous = own?.[accountId] || (self ? own?.[self] : '') || '';
  const res = await paced(accountId, () => bridge<{ timestamp?: number }>(accountId, 'react', {
    threadId, messageId: msgId, emoji, ...(!emoji && previous ? { previous } : {}),
  }));
  if (row) applyIgReaction(db, accountId, !emoji, { threadId, messageId: msgId, senderId: accountId, emoji });
  return { timestamp: Number(res?.timestamp) || 0 };
}

/** Own text message, at most 5 edits within 15 minutes of sending (the bridge checks too; this gives the UI a clear message). */
export async function editMessage(p: MessagePayload & { text: string }) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const msgId = requireMessageId(p.msgId);
  const text = checkText(p.text);
  const db = igDb();
  const row = findStoredMessage(db, accountId, threadId, msgId);
  let editCount = 0;
  let sentAt = 0;
  if (row) {
    if (Number(row.is_sent) !== 1) throw new BridgeError('BAD_REQUEST', tr('Chỉ sửa được tin nhắn của chính bạn'));
    if (row.msg_type !== 'text') throw new BridgeError('BAD_REQUEST', tr('Chỉ sửa được tin nhắn văn bản'));
    sentAt = Number(row.timestamp) || 0;
    try { editCount = (JSON.parse(row.edit_history || '[]') as unknown[]).length; } catch { editCount = 0; }
    if (sentAt && igDeps().now() - sentAt > IG_EDIT_WINDOW_MS) {
      throw new BridgeError('BAD_REQUEST', tr('Chỉ sửa được tin nhắn trong 15 phút sau khi gửi'));
    }
    if (editCount >= IG_EDIT_MAX_COUNT) {
      throw new BridgeError('BAD_REQUEST', tr('Mỗi tin nhắn chỉ sửa được tối đa {{max}} lần', { max: IG_EDIT_MAX_COUNT }));
    }
  }
  await paced(accountId, () => bridge(accountId, 'editMessage', {
    threadId, messageId: msgId, text, ...(sentAt ? { sentAt } : {}), ...(editCount ? { editCount } : {}),
  }, SEND_TIMEOUT_MS));
  applyIgEdit(db, accountId, { threadId, messageId: msgId, text, editCount: editCount + 1, timestamp: igDeps().now() });
  return { editCount: editCount + 1 };
}

/** Unsend (own messages only: the other person's copy disappears too). */
export async function unsendMessage(p: MessagePayload) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const msgId = requireMessageId(p.msgId);
  const db = igDb();
  const row = findStoredMessage(db, accountId, threadId, msgId);
  if (row && Number(row.is_sent) !== 1) throw new BridgeError('BAD_REQUEST', tr('Chỉ thu hồi được tin nhắn của chính bạn'));
  await paced(accountId, () => bridge(accountId, 'unsendMessage', {
    threadId, messageId: msgId, ...(row ? { isSelf: true } : {}), ...(row?.sender_id && row.sender_id !== 'system' ? { senderId: row.sender_id } : {}),
  }));
  applyIgUnsend(db, accountId, { threadId, messageId: msgId });
  return {};
}

export async function sendTyping(p: IgChatPayload & { typing?: boolean; isTyping?: boolean }) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const typing = (p.typing ?? p.isTyping) !== false;
  await bridge(accountId, 'sendTyping', { threadId, typing });
  return {};
}

export async function pinMessage(p: MessagePayload & { pin?: boolean; replaceOldest?: boolean }) {
  const accountId = requireAccount(p.accountId);
  const threadId = requireThread(p.threadId);
  const msgId = requireMessageId(p.msgId);
  const pin = p.pin !== false;
  await paced(accountId, () => bridge(accountId, pin ? 'pinMessage' : 'unpinMessage', {
    threadId, messageId: msgId, ...(pin && p.replaceOldest ? { replaceOldest: true } : {}),
  }));
  applyIgPinMessage(igDb(), accountId, { threadId, messageId: msgId, pinned: pin });
  return {};
}

export function unpinMessage(p: MessagePayload) {
  return pinMessage({ ...p, pin: false });
}
