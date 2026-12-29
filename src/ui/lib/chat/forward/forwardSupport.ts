/**
 * Message forwarding: classifies messages by how they must be re-sent.
 *
 * zca-js `forwardMessage` only forwards text (msgType "1"; empty message → "Missing message content"),
 * so each Zalo message type must be re-sent with its own API: formatted text → sendMessage + styles, link → sendLink,
 * contact card → sendCard, sticker → sendSticker, voice message → sendVoice, video → sendVideo, photo / GIF → sendImage,
 * file → sendFile. Types Zalo does not allow to be forwarded (calls, polls, notification cards, OA news, interactive content /
 * bank cards, system messages...) → `unsupported` to hide the "Chuyển tiếp" (Forward) button.
 *
 * WhatsApp / Instagram: view-once media, WhatsApp polls / events and messages Deplao cannot show stay unsupported; a WhatsApp
 * location / contact card and an Instagram shared post go out as text on other channels; WhatsApp text loses its *bold* markers
 * outside WhatsApp (Zalo keeps the bold / italic / strike as styles). Facebook Page: a card with buttons goes out as its words.
 */
import { isFacebook, isFacebookPage, isInstagram, isTelegramBot, isWhatsApp, isZalo } from '../../channels/channelHelper';
import { extractMsgText } from '../messages/messageParser';
import { isFileType, isMediaType, isStickerType, isVideoType, isVoiceType } from '../messages/messageTypeUtils';
import { vcardPhones, zaloContactOf } from '../../../../shared/chat/messageCard';
import { botMessageWords } from '../../../../shared/telegram/botMediaLabel';
import { facebookMessageWords } from '../../../../shared/facebook/fbMediaLabel';
import { tr } from '../../../../shared/i18n';
import { fromWhatsAppText } from '../../../../shared/whatsapp/formatting';
import { igSharePreviewText, igShareTargetUrl } from '../../../../shared/instagram/xma';
import { FBP_ENTRY } from '../../../../shared/facebookPage/ids';

export { vcardPhones };

export type ForwardKind =
  | 'text' | 'rtf' | 'location' | 'link' | 'card' | 'sticker'
  | 'image' | 'gif' | 'video' | 'voice' | 'file' | 'animation'
  /** Instagram message with photos and videos together */
  | 'album'
  | 'unsupported';

export interface ForwardPlan {
  kind: ForwardKind;
  /** Message type that cannot be forwarded (kind = 'unsupported'), used in notifications */
  reason?: string;
}

/** Zalo message type that cannot be forwarded (Zalo does not allow it either) */
const UNSUPPORTED_MSG_TYPES: Record<string, string> = {
  'chat.ecard': tr('Thẻ thông báo'),
  'group.poll': tr('Bình chọn'),
  'chat.poll': tr('Bình chọn'),
  'chat.todo': tr('Công việc'),
  'chat.list.action': tr('Bản tin Official Account'),
  'chat.webcontent': tr('Nội dung tương tác của Zalo'),
  'chat.webcontent.v2': tr('Nội dung tương tác của Zalo'),
  'chat.undo': tr('Tin đã thu hồi'),
  recalled: tr('Tin đã thu hồi'),
  system: 'Tin hệ thống',
  'call.recording': tr('Ghi âm cuộc gọi'),
};

const ANIMATION_MSG_TYPES = ['animation', 'gif', 'animated_image'];

export function parseContentObject(content: unknown): Record<string, any> | null {
  if (content && typeof content === 'object' && !Array.isArray(content)) return content as Record<string, any>;
  if (typeof content !== 'string' || !content.trimStart().startsWith('{')) return null;
  try {
    const parsed = JSON.parse(content);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseParams(obj: Record<string, any> | null): Record<string, any> {
  const params = obj?.params;
  if (params && typeof params === 'object') return params;
  if (typeof params === 'string' && params.trimStart().startsWith('{')) {
    try { return JSON.parse(params) || {}; } catch { return {}; }
  }
  return {};
}

const firstText = (...values: unknown[]): string => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
};

const isHttpUrl = (value: unknown): value is string => typeof value === 'string' && /^https?:\/\//i.test(value);

/** messages.attachments as a list (JSON text or already parsed). */
export function parseAttachmentList(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trimStart().startsWith('[')) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** WhatsApp row types that cannot be re-sent (Vietnamese reason keys, translated when shown). */
const WA_UNSUPPORTED_MSG_TYPES: Record<string, () => string> = {
  poll: () => tr('Bình chọn'),
  event: () => tr('Sự kiện'),
  unsupported: () => tr('Tin chưa hỗ trợ'),
  unavailable: () => tr('Tin chưa hỗ trợ'),
};

const IG_SHARE = 'ig.share';
const MEDIA_TYPES = new Set(['image', 'video', 'gif', 'sticker', 'voice', 'audio']);

/** Channels where one message may hold several files: Instagram, Facebook Page. */
export const holdsSeveralFiles = (channel?: string): boolean => isInstagram(channel) || isFacebookPage(channel);

/** Files of a message on such a channel, with their index in the attachments list (the download index). */
export function messageFileAttachments(msg: any): Array<{ index: number; type: string }> {
  if (!holdsSeveralFiles(msg?.channel)) return [];
  return parseAttachmentList(msg?.attachments)
    .map((att, index) => ({ index, type: String(att?.type || '') }))
    .filter((att) => MEDIA_TYPES.has(att.type) || (att.type === 'file' && isFacebookPage(msg.channel)));
}

/** WhatsApp / Instagram / Facebook Page rules; null = the generic classification below applies. */
function bridgeForwardPlan(msg: any, msgType: string): ForwardPlan | null {
  const attachments = parseAttachmentList(msg?.attachments);
  if (isFacebookPage(msg?.channel)) {
    // Photos with videos are a photo message there: every file goes out as its own kind (forwardSend)
    return attachments.some((att) => att?.type === FBP_ENTRY.unavailable) ? { kind: 'unsupported', reason: tr('Tin Facebook không cho Page xem') } : null;
  }
  // View-once photo / video (WhatsApp keeps the flag on its meta item, Instagram on the attachment)
  if (attachments.some((att) => att?.viewOnce)) return { kind: 'unsupported', reason: tr('Ảnh / video xem một lần') };
  if (isWhatsApp(msg?.channel)) {
    const blocked = WA_UNSUPPORTED_MSG_TYPES[msgType];
    if (blocked) return { kind: 'unsupported', reason: blocked() };
    if (msgType === 'location') return { kind: 'location' };
    if (msgType === 'contact') return { kind: 'card' };
    return null;
  }
  if (attachments.some((att) => att?.type === 'ig.unsupported')) return { kind: 'unsupported', reason: tr('Tin chưa hỗ trợ') };
  if (msgType === IG_SHARE) return { kind: 'link' };
  if (msgType === 'album') return { kind: 'album' };
  return null;
}

export function getForwardPlan(msg: any): ForwardPlan {
  const msgType = String(msg?.msg_type || '');
  if (msg?.is_recalled === 1 || msg?.status === 'recalled') return { kind: 'unsupported', reason: tr('Tin đã thu hồi') };
  if (isWhatsApp(msg?.channel) || isInstagram(msg?.channel) || isFacebookPage(msg?.channel)) {
    const plan = bridgeForwardPlan(msg, msgType);
    if (plan) return plan;
  }
  const obj = parseContentObject(msg?.content);
  const action = String(obj?.action || '');
  if (action === 'zinstant.bankcard') return { kind: 'unsupported', reason: tr('Thẻ ngân hàng') };
  const blocked = UNSUPPORTED_MSG_TYPES[msgType];
  if (blocked) return { kind: 'unsupported', reason: blocked };

  // Old-format messages (imported from an old-style phone backup): zalo_<number>, call logs, voice messages "[Voice]",
  // "video" without JSON content (really a zinstant news message, the link in attachments is an icon)
  if (isZalo(msg?.channel) && (/^zalo_\d+$/.test(msgType) || msgType === 'call' || msgType === 'emoji'
    || (msgType === 'video' && !obj))) {
    return { kind: 'unsupported', reason: tr('Tin nhắn định dạng cũ') };
  }

  if (msgType === 'chat.recommended' || msgType === 'chat.recommend' || action.startsWith('recommened.')) {
    if (action === 'recommened.link' || action === 'recommended.link') return { kind: 'link' };
    if (action === 'recommened.user' || action === 'recommened.vip') return { kind: 'card' };
    if (action === 'recommened.calltime' || action === 'recommened.misscall') return { kind: 'unsupported', reason: tr('Cuộc gọi') };
    return { kind: 'unsupported', reason: tr('Thẻ Zalo') };
  }
  if (msgType === 'webchat' && action === 'rtf') return { kind: 'rtf' };
  if (msgType === 'chat.location.new') return { kind: 'location' };
  if (msgType === 'chat.gif') return { kind: 'gif' };
  if (msgType === 'chat.doodle') return { kind: 'image' };
  if (isStickerType(msgType)) return { kind: 'sticker' };
  if (isVideoType(msgType)) return { kind: 'video' };
  if (isVoiceType(msgType)) return { kind: 'voice' };
  if (ANIMATION_MSG_TYPES.includes(msgType)) return { kind: 'animation' };
  const content = typeof msg?.content === 'string' ? msg.content : JSON.stringify(msg?.content ?? '');
  if (isFileType(msgType, content, msg?.attachments)) return { kind: 'file' };
  if (isMediaType(msgType, content, msg?.attachments)) return { kind: 'image' };
  return { kind: 'text' };
}

/** null = can be forwarded; otherwise the name of the message type that cannot be forwarded */
export function getForwardBlockReason(msg: any): string | null {
  const plan = getForwardPlan(msg);
  return plan.kind === 'unsupported' ? plan.reason || tr('Loại tin nhắn này') : null;
}

/** Old way (kept for Facebook / Telegram): content is the text / caption, drop the "[Tin nhắn]" placeholder and the label of a Messenger or bot file. */
function legacyForwardText(msg: any): string {
  const content = msg?.content;
  if (!content || content === 'null') return '';
  if (isTelegramBot(msg?.channel) && !botMessageWords(String(msg?.msg_type || ''), String(content))) return '';
  if (isFacebook(msg?.channel) && !facebookMessageWords(String(msg?.msg_type || ''), String(content))) return '';
  const text = extractMsgText(msg).trim();
  return text === '[Tin nhắn]' ? '' : text;
}

export interface ForwardTextOptions {
  /** Channel of the account sending the forward: WhatsApp keeps its own *bold* markers, other channels get plain text. */
  targetChannel?: string;
  /** Name of a mentioned WhatsApp user (JID), for the "@<number>" tokens of the text. */
  nameOf?: (jid: string) => string | undefined | null;
}

const waMeta = (msg: any): Record<string, any> | null =>
  parseAttachmentList(msg?.attachments).find((att) => att?.type === 'wa') || null;

const mapsLink = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;

/** WhatsApp text as Deplao rich text: markers removed, bold / italic / strike as styles, mentions by name. */
export function getWhatsAppRichText(msg: any, nameOf?: ForwardTextOptions['nameOf']): { text: string; styles: ZaloTextStyle[] } {
  const raw = typeof msg?.content === 'string' ? msg.content : '';
  if (!raw.trim()) return { text: '', styles: [] };
  const rich = fromWhatsAppText(raw, { mentions: waMeta(msg)?.mentions, nameOf });
  // Trim the ends and move the styles with the text (a style may not reach past the end)
  const lead = rich.text.length - rich.text.trimStart().length;
  const text = rich.text.trim();
  const styles: ZaloTextStyle[] = [];
  for (const style of rich.styles) {
    const start = Math.max(0, style.start - lead);
    const len = Math.min(style.start + style.len - lead, text.length) - start;
    if (len > 0) styles.push({ start, len, st: style.st });
  }
  return { text, styles };
}

function whatsAppForwardText(msg: any, kind: ForwardKind, opts: ForwardTextOptions): string {
  const meta = waMeta(msg);
  if (kind === 'location') {
    const loc = meta?.location;
    const lat = Number(loc?.latitude);
    const lng = Number(loc?.longitude);
    const lines = [loc?.name, loc?.address].map((v) => String(v || '').trim()).filter(Boolean);
    if (loc && Number.isFinite(lat) && Number.isFinite(lng)) lines.push(mapsLink(lat, lng));
    return [...new Set(lines)].join('\n') || String(msg?.content || '').trim();
  }
  if (kind === 'card') {
    const cards = (Array.isArray(meta?.contacts) ? meta.contacts : [])
      .map((c: any) => [c?.displayName && `👤 ${String(c.displayName).trim()}`, ...vcardPhones(c?.vcard)].filter(Boolean).join('\n'))
      .filter(Boolean);
    return cards.join('\n\n') || String(msg?.content || '').trim();
  }
  if (isWhatsApp(opts.targetChannel)) return String(msg?.content || '').trim();
  return getWhatsAppRichText(msg, opts.nameOf).text;
}

/** Instagram shared post / reel / story / profile: the message text, the card line, then the link. */
function instagramForwardText(msg: any, kind: ForwardKind): string {
  const text = String(msg?.content || '').trim();
  if (kind !== 'link') return text;
  const share = parseAttachmentList(msg?.attachments).find((att) => att?.type === IG_SHARE);
  if (!share) return text;
  const card = { ...share, type: share.shareType };
  const url = igShareTargetUrl(card);
  const lines = [text, igSharePreviewText(card, 200)];
  if (url && !text.includes(url)) lines.push(url);
  return [...new Set(lines.filter(Boolean))].join('\n');
}

/**
 * Text sent along when forwarding: the text of a text message, or the caption of a photo / video (sent as a separate message after the media).
 * Zalo: the `title` of a file is the file name, of a link / contact card it is the card's content → nothing extra is sent
 * (it used to wrongly send "File: <title>").
 */
export function getForwardCaption(msg: any, kind: ForwardKind = getForwardPlan(msg).kind, opts: ForwardTextOptions = {}): string {
  if (isWhatsApp(msg?.channel)) return whatsAppForwardText(msg, kind, opts);
  if (isInstagram(msg?.channel)) return instagramForwardText(msg, kind);
  // Only what the person typed, or the words of a card: a file without words has an empty content
  if (isFacebookPage(msg?.channel)) return String(msg?.content || '').trim();
  if (!isZalo(msg?.channel)) return legacyForwardText(msg);
  const obj = parseContentObject(msg?.content);
  switch (kind) {
    case 'text':
      return obj ? firstText(obj.msg, obj.message, obj.content, obj.title) : legacyForwardText(msg);
    case 'rtf':
      return firstText(obj?.title);
    case 'location':
      return extractMsgText(msg).trim();
    case 'image':
    case 'gif':
    case 'video':
      return firstText(obj?.title);
    default:
      return '';
  }
}

export type ZaloTextStyle = { start: number; len: number; st: string; indentSize?: number };

/** Formatted text message (webchat action "rtf"): content + styles, styles are trimmed to the text length (Zalo rejects styles that go beyond it). */
export function getZaloRichText(msg: any): { text: string; styles: ZaloTextStyle[] } {
  const obj = parseContentObject(msg?.content);
  const text = typeof obj?.title === 'string' ? obj.title : '';
  const raw = parseParams(obj).styles;
  const styles: ZaloTextStyle[] = [];
  for (const style of Array.isArray(raw) ? raw : []) {
    if (!style || typeof style.st !== 'string' || !style.st) continue;
    const start = Math.max(0, Math.min(Number(style.start) || 0, text.length));
    const len = Math.min(Number(style.len) || 0, text.length - start);
    if (len <= 0) continue;
    styles.push({ start, len, st: style.st, ...(Number(style.indentSize) > 0 ? { indentSize: Number(style.indentSize) } : {}) });
  }
  return { text, styles };
}

/** Link message (recommened.link): `title` is the sender's text (usually containing the link), `href` is the link. */
export function getZaloLinkInfo(msg: any): { url: string; text: string } {
  const obj = parseContentObject(msg?.content);
  const text = firstText(obj?.title).trim();
  const url = String(obj?.href || text.match(/https?:\/\/\S+/i)?.[0] || '').trim();
  return { url: isHttpUrl(url) ? url : '', text };
}

/** Contact card (recommened.user / .vip): `params` = web UID (19-digit string), `description` is JSON containing the phone. */
export function getZaloCardInfo(msg: any): { userId: string; phone: string; name: string } {
  return zaloContactOf(msg?.content);
}

/** Sticker Zalo: content { id, catId, type } */
export function getZaloStickerId(msg: any): number {
  const id = Number(parseContentObject(msg?.content)?.id);
  return Number.isFinite(id) && id > 0 ? id : 0;
}

/** Zalo voice message: m4a link (params.m4a, or href) */
export function getZaloVoiceUrl(msg: any): string {
  const obj = parseContentObject(msg?.content);
  const params = parseParams(obj);
  return [params.m4a, obj?.href].find(isHttpUrl) || '';
}

/** CDN link + parameters of a Zalo video message (content: href, thumb, params.duration in ms, video_width, video_height). */
export function getZaloVideoInfo(msg: any): { videoUrl: string; thumbUrl: string; duration?: number; width?: number; height?: number } | null {
  if (!isZalo(msg?.channel)) return null;
  const obj = parseContentObject(msg?.content);
  if (!obj || !isHttpUrl(obj.href)) return null;
  const params = parseParams(obj);
  const positive = (value: any) => (Number(value) > 0 ? Number(value) : undefined);
  return {
    videoUrl: obj.href,
    thumbUrl: isHttpUrl(obj.thumb) ? obj.thumb : '',
    duration: positive(params.duration),
    width: positive(params.video_width ?? params.width),
    height: positive(params.video_height ?? params.height),
  };
}
