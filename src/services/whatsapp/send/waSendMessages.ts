/**
 * WhatsApp message actions: send (text, media, albums, voice, sticker, location, contact, poll), vote, react, edit,
 * revoke, forward, pin, disappearing timer, typing.
 *
 * A send is saved at once with the server timestamp the bridge returns (the bridge echo is a duplicate and ignored).
 * Edits, revokes, reactions and votes are applied locally through the same ingest handlers the bridge events use,
 * so the screen changes before the echo arrives and the echo changes nothing twice.
 */
import { tr } from '../../../shared/i18n';
import { waChatType } from '../../../shared/whatsapp/jid';
import type { WaAttachment, WaMessage, WaMessageType } from '../../../models/whatsapp';
import { openWaDb } from '../contacts/waIdentity';
import { findWaMessage, handleMessageEdit, handleMessageRevoke, handlePollVote, handleReaction, parseList } from '../ingest/waMessages';
import { waDeps } from '../ingest/waIngestDeps';
import { resolveUploadPath } from '../../file/uploadPath';
import {
  SEND_TIMEOUT_MS, UPLOAD_TIMEOUT_MS, bridge, chatJid, ephemeralOf, messageRef, requireAccount, resolveReply, saveSentMessage,
  sendOutcome, whatsappText, type WaChatPayload, type WaReplyInput, type WaSendResult, type WaTextInput,
} from './waSendCore';

interface SendBase extends WaChatPayload {
  replyTo?: WaReplyInput | string | null;
  ephemeralSec?: number;
}

const fail = (message: string): never => { throw new Error(message); };

// ─── Text ─────────────────────────────────────────────────────────────────

export interface SendTextPayload extends SendBase, Partial<WaTextInput> {
  text: string;
  linkPreview?: { url: string; title?: string; description?: string; thumbnailPath?: string };
}

export async function sendText(p: SendTextPayload) {
  const accountId = requireAccount(p.accountId);
  const { text, mentions } = whatsappText({ text: p.text, styles: p.styles, mentions: p.mentions });
  if (!text.trim()) fail(tr('Tin nhắn trống'));
  const { replyTo, quote } = resolveReply(accountId, p.threadId, p.replyTo);
  const res = await bridge<WaSendResult>(accountId, 'sendText', {
    chat: chatJid(p.threadId), text,
    ...(mentions.length ? { mentions } : {}), ...(p.mentionAll ? { mentionAll: true } : {}),
    ...(replyTo ? { replyTo } : {}), ...(p.linkPreview?.url ? { linkPreview: p.linkPreview } : {}), ...ephemeralOf(p),
  }, SEND_TIMEOUT_MS);
  saveSentMessage(accountId, p.threadId, res, {
    type: 'text', text, ...(mentions.length ? { mentions } : {}), ...(p.mentionAll ? { mentionAll: true } : {}),
    ...(quote ? { quote } : {}),
    ...(p.linkPreview?.url ? { linkPreview: { url: p.linkPreview.url, title: p.linkPreview.title, description: p.linkPreview.description } } : {}),
    ...(p.ephemeralSec ? { ephemeral: true, expirationSec: p.ephemeralSec } : {}),
  });
  return sendOutcome(res);
}

// ─── Media ────────────────────────────────────────────────────────────────

export type WaSendKind = 'image' | 'video' | 'gif' | 'audio' | 'voice' | 'sticker' | 'document';

/** Accepts both vocabularies: the composer's fileType ('file', 'animation') and the bridge's kind ('document', 'gif'). */
export function waSendKind(kind: unknown): WaSendKind {
  switch (String(kind || '')) {
    case 'image': case 'photo': return 'image';
    case 'video': case 'video_note': return 'video';
    case 'gif': case 'animation': return 'gif';
    case 'audio': return 'audio';
    case 'voice': return 'voice';
    case 'sticker': return 'sticker';
    default: return 'document';
  }
}

export interface SendMediaPayload extends SendBase, Partial<WaTextInput> {
  filePath: string;
  kind?: string;
  fileType?: string;
  caption?: string;
  fileName?: string;
  mimetype?: string;
  viewOnce?: boolean;
  width?: number;
  height?: number;
  durationSec?: number;
  waveform?: string;
  animated?: boolean;
  thumbnailPath?: string;
  /** Alias of thumbnailPath: the field name the employee-mode file upload knows. */
  thumbPath?: string;
}

/** The file as an absolute path: a forwarded message may hand over the "media/<acc>/..." form other channels store. */
function requireFile(filePath: unknown): string {
  const f = resolveUploadPath(filePath, () => waDeps().mediaBaseDir());
  return f || fail(tr('Thiếu tệp cần gửi'));
}

export async function sendVoice(p: SendMediaPayload) {
  const accountId = requireAccount(p.accountId);
  const filePath = requireFile(p.filePath);
  const { replyTo, quote } = resolveReply(accountId, p.threadId, p.replyTo);
  const res = await bridge<WaSendResult>(accountId, 'sendVoice', {
    chat: chatJid(p.threadId), path: filePath, durationSec: Math.max(1, Math.round(Number(p.durationSec) || 1)),
    ...(p.waveform ? { waveform: p.waveform } : {}), ...(p.viewOnce ? { viewOnce: true } : {}),
    ...(replyTo ? { replyTo } : {}), ...ephemeralOf(p),
  }, UPLOAD_TIMEOUT_MS);
  saveSentMessage(accountId, p.threadId, res, {
    type: 'voice', ...(quote ? { quote } : {}), ...(p.viewOnce ? { viewOnce: true } : {}),
    ...(p.ephemeralSec ? { ephemeral: true, expirationSec: p.ephemeralSec } : {}),
  }, filePath);
  return sendOutcome(res);
}

export async function sendSticker(p: SendMediaPayload) {
  const accountId = requireAccount(p.accountId);
  const filePath = requireFile(p.filePath);
  const { replyTo, quote } = resolveReply(accountId, p.threadId, p.replyTo);
  const res = await bridge<WaSendResult>(accountId, 'sendSticker', {
    chat: chatJid(p.threadId), path: filePath, ...(p.animated ? { animated: true } : {}),
    ...(replyTo ? { replyTo } : {}), ...ephemeralOf(p),
  }, UPLOAD_TIMEOUT_MS);
  saveSentMessage(accountId, p.threadId, res, { type: 'sticker', ...(quote ? { quote } : {}) }, filePath);
  return sendOutcome(res);
}

/** One media message (image, video, GIF, audio, document); voice and sticker go to their own methods. */
export async function sendMedia(p: SendMediaPayload) {
  const kind = waSendKind(p.kind ?? p.fileType);
  if (kind === 'voice') return sendVoice(p);
  if (kind === 'sticker') return sendSticker(p);
  const accountId = requireAccount(p.accountId);
  const filePath = requireFile(p.filePath);
  const { text: caption, mentions } = p.caption
    ? whatsappText({ text: p.caption, styles: p.styles, mentions: p.mentions })
    : { text: '', mentions: [] as string[] };
  const { replyTo, quote } = resolveReply(accountId, p.threadId, p.replyTo);
  const thumbnailPath = resolveUploadPath(p.thumbnailPath ?? p.thumbPath, () => waDeps().mediaBaseDir());
  const res = await bridge<WaSendResult>(accountId, 'sendMedia', {
    chat: chatJid(p.threadId), path: filePath, kind,
    ...(caption ? { caption } : {}), ...(p.fileName ? { fileName: p.fileName } : {}), ...(p.mimetype ? { mimetype: p.mimetype } : {}),
    ...(p.viewOnce ? { viewOnce: true } : {}), ...(p.width ? { width: p.width } : {}), ...(p.height ? { height: p.height } : {}),
    ...(p.durationSec ? { durationSec: p.durationSec } : {}), ...(thumbnailPath ? { thumbnailPath } : {}),
    ...(mentions.length ? { mentions } : {}), ...(replyTo ? { replyTo } : {}), ...ephemeralOf(p),
  }, UPLOAD_TIMEOUT_MS);
  const type: WaMessageType = kind === 'document' ? 'document' : kind;
  saveSentMessage(accountId, p.threadId, res, {
    type, ...(caption ? { text: caption } : {}), ...(mentions.length ? { mentions } : {}), ...(quote ? { quote } : {}),
    ...(p.viewOnce ? { viewOnce: true } : {}), ...(p.ephemeralSec ? { ephemeral: true, expirationSec: p.ephemeralSec } : {}),
  }, filePath);
  return sendOutcome(res);
}

export interface SendAlbumPayload extends SendBase, Partial<WaTextInput> {
  /** Files in order; each may carry its own caption / kind. */
  items?: Array<Omit<SendMediaPayload, 'accountId' | 'threadId'>>;
  filePaths?: string[];
  kind?: string;
  fileType?: string;
  /** Caption of the first item that has none of its own. */
  caption?: string;
}

/** WhatsApp has no album message: the files go out as separate media messages, in order, the first one replying and captioned. */
export async function sendAlbum(p: SendAlbumPayload) {
  const given: Array<Omit<SendMediaPayload, 'accountId' | 'threadId'>> = p.items?.length
    ? p.items
    : (p.filePaths || []).map((filePath) => ({ filePath, kind: p.kind ?? p.fileType }));
  const items = given.filter((i) => i?.filePath);
  if (!items.length) fail(tr('Không có tệp để gửi'));
  const messageIds: string[] = [];
  let first: ReturnType<typeof sendOutcome> | null = null;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const out = await sendMedia({
      ...item, accountId: p.accountId, threadId: p.threadId,
      kind: item.kind ?? item.fileType ?? p.kind ?? p.fileType ?? 'image',
      caption: item.caption ?? (i === 0 ? p.caption : undefined),
      ...(i === 0 ? { replyTo: p.replyTo, styles: p.styles, mentions: p.mentions } : {}),
      ephemeralSec: p.ephemeralSec,
    });
    first ??= out;
    messageIds.push(out.messageId);
  }
  return { ...first!, messageIds };
}

// ─── Location, contact, poll ──────────────────────────────────────────────

export interface SendLocationPayload extends SendBase {
  latitude: number;
  longitude: number;
  name?: string;
  address?: string;
  url?: string;
}

export async function sendLocation(p: SendLocationPayload) {
  const accountId = requireAccount(p.accountId);
  const latitude = Number(p.latitude);
  const longitude = Number(p.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) fail(tr('Toạ độ không hợp lệ'));
  const { replyTo, quote } = resolveReply(accountId, p.threadId, p.replyTo);
  const extra = { ...(p.name ? { name: p.name } : {}), ...(p.address ? { address: p.address } : {}), ...(p.url ? { url: p.url } : {}) };
  const res = await bridge<WaSendResult>(accountId, 'sendLocation', {
    chat: chatJid(p.threadId), latitude, longitude, ...extra, ...(replyTo ? { replyTo } : {}), ...ephemeralOf(p),
  }, SEND_TIMEOUT_MS);
  saveSentMessage(accountId, p.threadId, res, { type: 'location', location: { latitude, longitude, ...extra }, ...(quote ? { quote } : {}) });
  return sendOutcome(res);
}

export interface SendContactPayload extends SendBase {
  contacts: Array<{ displayName: string; vcard: string }>;
}

export async function sendContact(p: SendContactPayload) {
  const accountId = requireAccount(p.accountId);
  const contacts = (p.contacts || []).filter((c) => c?.vcard);
  if (!contacts.length) fail(tr('Thiếu danh thiếp'));
  const { replyTo, quote } = resolveReply(accountId, p.threadId, p.replyTo);
  const res = await bridge<WaSendResult>(accountId, 'sendContact', {
    chat: chatJid(p.threadId), contacts, ...(replyTo ? { replyTo } : {}), ...ephemeralOf(p),
  }, SEND_TIMEOUT_MS);
  saveSentMessage(accountId, p.threadId, res, { type: 'contact', contacts, ...(quote ? { quote } : {}) });
  return sendOutcome(res);
}

export interface SendPollPayload extends SendBase {
  question: string;
  options: string[];
  /** 0 = any number of options. */
  selectableCount?: number;
}

export async function sendPoll(p: SendPollPayload) {
  const accountId = requireAccount(p.accountId);
  const options = (p.options || []).map((o) => String(o).trim()).filter(Boolean);
  const name = String(p.question || '').trim();
  if (!name) fail(tr('Thiếu câu hỏi bình chọn'));
  if (options.length < 2 || options.length > 12) fail(tr('Bình chọn cần từ 2 đến 12 lựa chọn'));
  const selectableCount = Math.max(0, Math.floor(Number(p.selectableCount) || 0));
  const { replyTo, quote } = resolveReply(accountId, p.threadId, p.replyTo);
  const res = await bridge<WaSendResult>(accountId, 'sendPoll', {
    chat: chatJid(p.threadId), name, options, selectableCount, ...(replyTo ? { replyTo } : {}), ...ephemeralOf(p),
  }, SEND_TIMEOUT_MS);
  saveSentMessage(accountId, p.threadId, res, { type: 'poll', text: name, poll: { name, options, selectableCount }, ...(quote ? { quote } : {}) });
  return sendOutcome(res);
}

export interface VotePollPayload extends WaChatPayload {
  /** Message id of the poll. */
  msgId: string;
  /** Option names exactly as in the poll; [] retracts the vote. */
  options: string[];
}

export async function votePoll(p: VotePollPayload) {
  const accountId = requireAccount(p.accountId);
  const options = (p.options || []).map(String);
  const poll = messageRef(accountId, p.threadId, p.msgId);
  const res = await bridge<{ timestamp?: number }>(accountId, 'votePoll', { poll, options }, SEND_TIMEOUT_MS);
  handlePollVote(accountId, { chat: poll.chat, poll, fromMe: true, options, timestamp: Number(res?.timestamp) || waDeps().now() });
  return {};
}

// ─── Actions on an existing message ───────────────────────────────────────

export interface MessageActionPayload extends WaChatPayload {
  msgId: string;
  senderId?: string;
  fromMe?: boolean;
  timestamp?: number;
}

export async function react(p: MessageActionPayload & { emoji?: string }) {
  const accountId = requireAccount(p.accountId);
  const emoji = String(p.emoji || '');
  const target = messageRef(accountId, p.threadId, p);
  await bridge(accountId, 'react', { target, emoji }, SEND_TIMEOUT_MS);
  handleReaction(accountId, { chat: target.chat, target: { chat: target.chat, id: String(p.msgId) }, fromMe: true, emoji });
  return {};
}

/** Stored msg_type -> bridge message type. */
const BRIDGE_TYPE: Record<string, WaMessageType> = { file: 'document' };
const bridgeType = (t: string): WaMessageType => BRIDGE_TYPE[t] || (t as WaMessageType);
const EDITABLE_CAPTION_TYPES = new Set(['image', 'video', 'gif', 'document']);

export async function editMessage(p: MessageActionPayload & Partial<WaTextInput>) {
  const accountId = requireAccount(p.accountId);
  const { text, mentions } = whatsappText({ text: String(p.text ?? ''), styles: p.styles, mentions: p.mentions });
  if (!text.trim()) fail(tr('Tin nhắn trống'));
  const db = openWaDb();
  const row = db ? findWaMessage(db, accountId, p.threadId, String(p.msgId)) : null;
  if (row && row.is_sent !== 1) fail(tr('Chỉ sửa được tin nhắn của bạn'));
  const target = messageRef(accountId, p.threadId, { ...p, fromMe: true });
  const type = row ? bridgeType(row.msg_type) : 'text';
  await bridge(accountId, 'editMessage', {
    target, text, ...(EDITABLE_CAPTION_TYPES.has(type) ? { type } : {}), ...(mentions.length ? { mentions } : {}),
  }, SEND_TIMEOUT_MS);
  handleMessageEdit(accountId, {
    chat: target.chat, id: String(p.msgId),
    message: {
      id: String(p.msgId), chat: target.chat, chatType: waChatType(target.chat) || 'user', sender: '', fromMe: true,
      timestamp: row?.timestamp || waDeps().now(), type, text, ...(mentions.length ? { mentions } : {}), edited: true,
    } satisfies WaMessage,
  });
  return {};
}

/** Revokes for everyone (own message within 48 h, or another member's message when admin). */
export async function revokeMessage(p: MessageActionPayload) {
  const accountId = requireAccount(p.accountId);
  const target = messageRef(accountId, p.threadId, p);
  await bridge(accountId, 'revokeMessage', { target }, SEND_TIMEOUT_MS);
  handleMessageRevoke(accountId, { chat: target.chat, id: String(p.msgId) });
  return {};
}

export async function pinMessage(p: MessageActionPayload & { pin?: boolean; durationSec?: number }) {
  const accountId = requireAccount(p.accountId);
  const target = messageRef(accountId, p.threadId, p);
  await bridge(accountId, 'pinMessage', {
    target, pin: p.pin !== false, ...(p.durationSec ? { durationSec: p.durationSec } : {}),
  }, SEND_TIMEOUT_MS);
  return {}; // the pinned list changes when the bridge reports the pin notice
}

// ─── Forward ──────────────────────────────────────────────────────────────

const NOT_FORWARDABLE = new Set(['system', 'unavailable', 'unsupported', 'recalled', 'poll', 'event']);

/** The stored row as the bridge's Message (media travels by its mediaRef: no re-upload). */
export function storedToBridgeMessage(accountId: string, threadId: string, msgId: string): WaMessage {
  const db = openWaDb();
  const row = db ? findWaMessage(db, accountId, threadId, msgId) : null;
  if (!row) fail(tr('Không tìm thấy tin nhắn'));
  if (NOT_FORWARDABLE.has(row!.msg_type) || row!.is_recalled) fail(tr('Loại tin này chưa chuyển tiếp được'));
  const list = parseList(row!.attachments);
  const meta = list.find((a) => a?.type === 'wa') || {};
  const attachments: WaAttachment[] = list.filter((a) => a?.mediaRef).map((a) => ({
    kind: a.type, mimetype: a.mimetype, fileName: a.fileName || a.name, size: a.size, width: a.width, height: a.height,
    durationSec: a.duration, pageCount: a.pageCount, waveform: a.waveform, thumbnail: a.thumbnail, animated: a.animated, mediaRef: a.mediaRef,
  }));
  const chat = chatJid(threadId);
  return {
    id: String(msgId), chat, chatType: waChatType(chat) || 'user', sender: '', fromMe: row!.is_sent === 1, timestamp: row!.timestamp,
    type: bridgeType(row!.msg_type), text: row!.content || '',
    ...(attachments.length ? { attachments } : {}),
    ...(meta.location ? { location: meta.location } : {}), ...(meta.contacts ? { contacts: meta.contacts } : {}),
    ...(meta.linkPreview ? { linkPreview: meta.linkPreview } : {}),
  };
}

export interface ForwardPayload extends WaChatPayload {
  msgId: string;
  /** Destination conversations. */
  targetThreadIds?: string[];
  targetThreadId?: string;
}

export async function forwardMessage(p: ForwardPayload) {
  const accountId = requireAccount(p.accountId);
  const targets = [...new Set([...(p.targetThreadIds || []), ...(p.targetThreadId ? [p.targetThreadId] : [])].filter(Boolean))];
  if (!targets.length) fail(tr('Chưa chọn nơi nhận'));
  const message = storedToBridgeMessage(accountId, p.threadId, String(p.msgId));
  const results: Array<{ threadId: string; messageId?: string; error?: string }> = [];
  for (const target of targets) {
    try {
      const res = await bridge<WaSendResult>(accountId, 'forwardMessage', { chat: chatJid(target), message }, UPLOAD_TIMEOUT_MS);
      saveSentMessage(accountId, target, res, {
        type: message.type, ...(message.text ? { text: message.text } : {}), ...(message.attachments ? { attachments: message.attachments } : {}),
        ...(message.location ? { location: message.location } : {}), ...(message.contacts ? { contacts: message.contacts } : {}),
        forwarded: true,
      });
      results.push({ threadId: target, messageId: String(res.id) });
    } catch (err: any) {
      results.push({ threadId: target, error: err?.message || String(err) });
    }
  }
  const ok = results.filter((r) => r.messageId);
  if (!ok.length) throw new Error(results[0]?.error || tr('Chuyển tiếp thất bại'));
  return { messageId: ok[0].messageId!, msgId: ok[0].messageId!, results };
}

// ─── Chat-level send options ──────────────────────────────────────────────

/** Disappearing messages timer of a chat (or the account default with `default: true`). 0 turns it off. */
export async function setDisappearing(p: { accountId: string; threadId?: string; seconds?: number; timerSec?: number; default?: boolean }) {
  const accountId = requireAccount(p.accountId);
  const timerSec = Math.max(0, Math.floor(Number(p.seconds ?? p.timerSec) || 0));
  if (p.default) await bridge(accountId, 'setDisappearing', { timerSec, default: true }, SEND_TIMEOUT_MS);
  else await bridge(accountId, 'setDisappearing', { chat: chatJid(p.threadId), timerSec }, SEND_TIMEOUT_MS);
  return { timerSec };
}

/** composing / recording / paused. Fire and forget on the caller's side: a failure here is never worth an error. */
export async function sendTyping(p: WaChatPayload & { state?: 'composing' | 'recording' | 'paused' }) {
  const accountId = requireAccount(p.accountId);
  await bridge(accountId, 'sendTyping', { chat: chatJid(p.threadId), state: p.state || 'composing' });
  return {};
}

/** Presence updates of the open chat arrive as 'presence' events. */
export async function subscribePresence(p: WaChatPayload) {
  const accountId = requireAccount(p.accountId);
  await bridge(accountId, 'subscribePresence', { jid: chatJid(p.threadId) });
  return {};
}

