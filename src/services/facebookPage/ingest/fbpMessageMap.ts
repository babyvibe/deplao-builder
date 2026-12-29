/**
 * Pure mapping of a message of the Page line onto a row of the shared messages table: msg_type, content, attachments
 * (the shape the bubbles of the Messenger / Instagram channels already read), conversation preview, quote, reactions.
 *
 * msg_type: text | image (photos and GIFs, or several photos and videos together) | video | gif (kept by Facebook as a video) |
 * voice | file | sticker | fb.template (card: text with buttons, gallery, shared link, drawn by the Messenger card) | system | recalled.
 */
import type { FbpAttachment, FbpMessage } from '../../../models/facebookPage';
import { FBP_ENTRY } from '../../../shared/facebookPage/ids';
import { sourceKindOf, type FbpSourceEntry } from '../../../shared/facebookPage/messageSource';
import { FB_TEMPLATE_MSG_TYPE, fbTemplatePreview, fbTemplateText, templateFromBridgeAttachment, withTemplateText } from '../../../shared/facebook/facebookTemplate';
import { tr } from '../../../shared/i18n';

export interface FbpRow {
  msgType: string;
  content: string;
  /** Conversation list text. */
  preview: string;
  attachments: any[];
  replyToId: string | null;
  quoteData: string | null;
}

/** The stored message a reply points to, when Deplao has it. */
export interface QuotedRow { content?: string; msg_type?: string; sender_id?: string }

const LABEL: Record<string, () => string> = {
  image: () => tr('[Hình ảnh]'),
  album: () => tr('[Album]'),
  video: () => tr('[Video]'),
  gif: () => tr('[GIF]'),
  voice: () => tr('[Tin nhắn thoại]'),
  file: () => tr('[Tệp]'),
  sticker: () => tr('[Sticker]'),
};

export const UNAVAILABLE_TEXT = () => tr('Facebook không cho Page xem nội dung này');

/** "53 B", "1,2 MB" → bytes (documents carry only Facebook's own text). */
export function bytesOf(text: string | undefined): number {
  const found = /([\d.,]+)\s*([KMG]?)B/i.exec(text || '');
  const unit = { '': 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3 }[(found?.[2] || '').toUpperCase()] ?? 1;
  return found ? Math.round((Number(found[1].replace(',', '.')) || 0) * unit) : 0;
}

function mediaEntry(a: FbpAttachment, fallbackId: string): Record<string, any> {
  return {
    type: a.type === 'audio' ? 'voice' : a.type,
    url: a.url || '',
    id: a.id || fallbackId,
    ...(a.previewUrl ? { previewUrl: a.previewUrl } : {}),
    ...(a.width ? { width: a.width } : {}),
    ...(a.height ? { height: a.height } : {}),
    ...(a.durationMs ? { durationMs: a.durationMs, duration: Math.round(a.durationMs / 1000) } : {}),
    ...(a.mime ? { mimeType: a.mime } : {}),
    ...(a.name ? { name: a.name } : {}),
    ...(a.size || a.sizeText ? { fileSize: a.size || bytesOf(a.sizeText) } : {}),
    ...(a.expiresAt ? { urlExpiresAt: a.expiresAt } : {}),
  };
}

function cardEntry(a: FbpAttachment, messageText: string) {
  return withTemplateText(templateFromBridgeAttachment({
    title: a.title, subtitle: a.subtitle, body: a.text, imageUrl: a.image, url: a.url, buttons: a.buttons,
    items: a.items?.map((i) => ({ title: i.title, subtitle: i.subtitle, imageUrl: i.image, url: i.url, buttons: i.buttons })),
  }), messageText);
}

/**
 * A GIF that is a picture file, and several photos / videos of one message (drawn together as one album) are a photo message for
 * every list, gallery and query of the app. Anything else is drawn as its first entry.
 */
function mediaType(list: Array<Record<string, any>>): string {
  if (list.length > 1) return list.every((a) => ['image', 'gif', 'video'].includes(a.type)) ? 'image' : list[0].type;
  const [only] = list;
  return only.type === 'gif' && !/^video\//i.test(only.mimeType || '') ? 'image' : only.type;
}

/** What the conversation list calls the files: photos with videos are an album. */
const mediaLabel = (list: Array<Record<string, any>>): string =>
  LABEL[new Set(list.map((a) => a.type)).size > 1 ? 'album' : list[0].type]?.() ?? '';

export function mapFbpMessage(m: FbpMessage, quoted?: QuotedRow | null): FbpRow {
  const media = m.attachments.filter((a) => a.type !== 'card').map((a, i) => mediaEntry(a, `${m.messageId}_${i}`));
  const cards = m.attachments.filter((a) => a.type === 'card');
  const card = cards.map((a) => (a.unavailable ? null : cardEntry(a, m.text))).find(Boolean) ?? null;
  const attachments: any[] = [...media];
  let msgType = 'text';
  let content = m.text;
  let preview = m.text;

  if (m.system) {
    msgType = 'system';
    if (m.link) {
      const { url, title } = m.link;
      attachments.push({ type: FBP_ENTRY.source, kind: sourceKindOf(m.text, m.link), url, ...(title ? { title } : {}) } satisfies FbpSourceEntry);
    }
  } else if (media.length) {
    msgType = mediaType(media);
    preview = [mediaLabel(media), m.text || (msgType === 'file' ? media[0].name : '')].filter(Boolean).join(' ');
  } else if (card) {
    msgType = FB_TEMPLATE_MSG_TYPE;
    attachments.push(card);
    content = m.text || fbTemplateText(card);
    preview = m.text || fbTemplatePreview(card) || tr('[Tin có nút]');
  } else if (cards.length && !m.text) {
    // Facebook hides it from the Page (a customer's phone number request, some shares): say so instead of an empty bubble.
    attachments.push({ type: FBP_ENTRY.unavailable });
    content = UNAVAILABLE_TEXT();
    preview = content;
  }
  if (m.pressed) attachments.push({ type: FBP_ENTRY.pressed, pressType: m.pressed.type, ...(m.pressed.payload ? { payload: m.pressed.payload } : {}), ...(m.pressed.messageId ? { messageId: m.pressed.messageId } : {}) });
  if (m.choices?.length) attachments.push({ type: FBP_ENTRY.choices, choices: m.choices });
  if (!m.system && m.fromPage && (m.sentBy || m.appId)) attachments.push({ type: FBP_ENTRY.by, ...(m.sentBy ? { name: m.sentBy } : {}), ...(m.appId ? { appId: m.appId } : {}) });
  if (m.forwarded) attachments.push({ type: FBP_ENTRY.forwarded });

  const reply = m.replyTo;
  return {
    msgType, content, attachments,
    preview: (preview || tr('[Tin nhắn]')).replace(/\s+/g, ' ').trim().slice(0, 200),
    replyToId: reply?.messageId || null,
    quoteData: reply?.messageId ? JSON.stringify({
      msgId: reply.messageId,
      msg: quoted?.content || reply.text || '',
      senderId: String(quoted?.sender_id || reply.senderId || ''),
      msgType: quoted?.msg_type || (reply.imageUrl ? 'image' : 'text'),
    }) : null,
  };
}

// ─── Reactions: { total, lastReact, emoji: { "❤": { total, users } } }, one per person ───────────────────────────────

export interface FbpReactions {
  total: number;
  lastReact: string;
  lastByUser?: Record<string, string>;
  emoji: Record<string, { total: number; users: Record<string, number> }>;
}

export const NO_REACTIONS = JSON.stringify({ total: 0, lastReact: '', emoji: {} });

export function readReactions(raw: unknown): FbpReactions {
  try {
    const value = JSON.parse(String(raw || '{}'));
    if (value && typeof value.emoji === 'object' && value.emoji) return { total: 0, lastReact: '', ...value };
  } catch { /* broken row: start over */ }
  return { total: 0, lastReact: '', emoji: {} };
}

/** Sets the one reaction of a person; an empty emoji takes it back. */
export function setReaction(r: FbpReactions, userId: string, emoji: string): FbpReactions {
  for (const [key, slot] of Object.entries(r.emoji)) {
    const had = slot.users[userId] || 0;
    if (!had) continue;
    slot.total -= had;
    r.total -= had;
    delete slot.users[userId];
    if (slot.total <= 0) delete r.emoji[key];
  }
  const { [userId]: _old, ...others } = r.lastByUser || {};
  r.lastByUser = others;
  if (!emoji) {
    if (!r.total) r.lastReact = '';
    return r;
  }
  const slot = (r.emoji[emoji] ||= { total: 0, users: {} });
  slot.total += 1;
  slot.users[userId] = 1;
  r.total += 1;
  r.lastReact = emoji;
  r.lastByUser[userId] = emoji;
  return r;
}
