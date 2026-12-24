/**
 * What a message holds when nobody typed it: a call, a contact card, a bank account card, a pin on the map, a poll, news of
 * an Official Account, a reminder, a shared link. One reading of a stored `messages` row for every channel, so the public API
 * (`card` of a message) and the MCP server say the same thing.
 *
 * Pure (no DB, no network, no DOM). Only facts found in the row are given: a bank card received on Zalo carries no account
 * number (Zalo draws it from its own server), so its card says no more than that.
 */
import { googleMapsPointUrl } from '../maps/googleMapsLink';
import { fbTemplateFromAttachments, FB_TEMPLATE_MSG_TYPE } from '../facebook/facebookTemplate';
import { igSharePreviewText, igShareTargetUrl } from '../instagram/xma';
import { CALL_RECORDING_MSG_TYPE } from '../zalo/zaloCallRecording';
import { parseZaloReminderCard, reminderCardTitle } from '../zalo/zaloReminderCard';
import { isZinstantMsgType, parseZinstantCard } from '../zalo/zaloZinstant';
import { CALL_ANSWERED_ACTION, CALL_MISSED_ACTION } from './callCard';
import { locationOfMessage, LOCATION_MSG_TYPES } from './messageLocation';

export const MESSAGE_CARD_KINDS = [
  'call', 'call_recording', 'contact', 'bank_account', 'location', 'poll', 'news', 'notice', 'reminder', 'event', 'link', 'template',
] as const;
export type MessageCardKind = typeof MESSAGE_CARD_KINDS[number];

/** How a call ended, seen from this account: `missed` = the other side called and nobody answered. */
export type CallStatus = 'answered' | 'missed' | 'not_answered' | 'cancelled' | 'declined';

export interface CardContact { name: string; phones: string[]; user_id: string }
export interface CardItem { title: string; description: string; url: string }
export interface CardOption { text: string; votes: number }
export interface CardButton { title: string; url: string; phone: string }

export interface MessageCard {
  kind: MessageCardKind;
  /** Question of a poll, title of a link, reminder, notice... */
  title?: string;
  description?: string;
  url?: string;
  /** call, call_recording */
  video?: boolean;
  /** call */
  call_status?: CallStatus;
  /** Talk time of an answered call, length of a recording. */
  duration_seconds?: number;
  /** contact: one card, several on WhatsApp. */
  contacts?: CardContact[];
  /** bank_account, only when the message itself holds them (cards sent from Deplao). */
  bank_bin?: string;
  account_number?: string;
  account_name?: string;
  /** location */
  latitude?: number;
  longitude?: number;
  live?: boolean;
  /** poll */
  options?: CardOption[];
  closed?: boolean;
  /** news: the articles. */
  items?: CardItem[];
  /** reminder, event: when it is (ms). */
  starts_at?: number;
  repeat?: 'daily' | 'weekly' | 'monthly';
  /** template (Facebook Page, business messages): what the buttons say and open. */
  buttons?: CardButton[];
}

export interface MessageCardRow {
  msg_type?: string | null;
  content?: unknown;
  /** JSON text of the column, or the list the API already parsed. */
  attachments?: unknown;
  is_sent?: number | boolean | null;
  is_self?: boolean | null;
}

/** Actions of `chat.recommended` besides calls. */
const LINK_ACTIONS = new Set(['recommened.link', 'recommended.link']);
const CONTACT_ACTIONS = new Set(['recommened.user', 'recommened.vip']);
const LINK_MSG_TYPES = new Set(['chat.recommended', 'chat.recommend', 'chat.link', 'share.link', 'link']);
const LOCATION_TYPES = new Set<string>(LOCATION_MSG_TYPES);

const MAX_ITEMS = 10;
const MAX_OPTIONS = 30;

function jsonValue(raw: unknown): any {
  if (typeof raw !== 'string') return raw;
  const text = raw.trim();
  if (text[0] !== '{' && text[0] !== '[') return null;
  try { return JSON.parse(text); } catch { return null; }
}

function jsonObject(raw: unknown): Record<string, any> {
  const value = jsonValue(raw);
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function attachmentsOf(raw: unknown): any[] {
  const value = jsonValue(raw);
  return Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [];
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const webUrl = (value: unknown): string => {
  const url = textOf(value);
  return /^https?:\/\//i.test(url) ? url : '';
};

const seconds = (value: unknown): number => Math.max(0, Math.round(Number(value) || 0));

/** Times come in seconds or milliseconds depending on the channel. */
const epochMs = (value: unknown): number => {
  const n = Number(value) || 0;
  if (n <= 0) return 0;
  return n > 1e11 ? n : n * 1000;
};

/** Leaves out what is empty, so a card only holds what the message says. */
function compact(card: MessageCard): MessageCard {
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(card)) {
    if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) continue;
    out[key] = value;
  }
  return out as MessageCard;
}

/** Phone numbers of a vCard ("TEL;type=CELL;waid=84901234567:+84 90 123 4567", also "item1.TEL:..."). */
export function vcardPhones(vcard: unknown): string[] {
  const phones = [...String(vcard || '').matchAll(/^(?:item\d+\.)?TEL[^:\r\n]*:(.+)$/gim)].map(match => match[1].trim());
  return [...new Set(phones.filter(Boolean))];
}

/** Zalo contact card: `params` = the person's user id (19 digits, as text), `description` = JSON with the phone. */
export function zaloContactOf(content: unknown): { userId: string; phone: string; name: string } {
  const card = jsonObject(content);
  const description = jsonObject(card.description);
  // A number past 2^53 would come out of JSON.parse rounded: only ids kept as text count.
  const id = [card.params, description.uid, description.userId, description.id]
    .find(value => typeof value === 'string' && /^\d+$/.test(value.trim()) && value.trim() !== '0');
  return { userId: String(id || '').trim(), phone: textOf(description.phone), name: textOf(card.title) };
}

function callCard(content: Record<string, any>, isSelf: boolean): MessageCard {
  const params = jsonObject(content.params);
  const answered = content.action === CALL_ANSWERED_ACTION;
  const outgoing = params.isCaller === undefined ? isSelf : Number(params.isCaller) === 1;
  const reason = Number(params.reason) || 0;
  let status: CallStatus;
  if (answered) status = 'answered';
  else if (reason === 2) status = 'declined';
  else if (outgoing) status = reason === 4 ? 'cancelled' : 'not_answered';
  else status = 'missed';
  return compact({
    kind: 'call',
    video: Number(params.calltype) === 1,
    call_status: status,
    // A call nobody answered keeps its ringing time in `duration`: not a talk time.
    duration_seconds: answered ? seconds(params.duration) : undefined,
  });
}

function bankCard(content: Record<string, any>): MessageCard {
  const params = jsonObject(content.params);
  const holder = [params.item, params.bubbleItem, params, content._bankData]
    .find(part => part && typeof part === 'object' && part.binBank && part.numAccBank);
  return compact({
    kind: 'bank_account',
    bank_bin: holder ? String(holder.binBank) : undefined,
    account_number: holder ? String(holder.numAccBank) : undefined,
    account_name: textOf(holder?.nameAccBank),
  });
}

function linkCard(url: unknown, title: unknown, description: unknown): MessageCard | null {
  const card = compact({ kind: 'link', url: webUrl(url), title: textOf(title), description: textOf(description) });
  return card.url || card.title ? card : null;
}

function recommendedCard(type: string, content: Record<string, any>, isSelf: boolean): MessageCard | null {
  const action = String(content.action || '');
  if (action === CALL_ANSWERED_ACTION || action === CALL_MISSED_ACTION) return callCard(content, isSelf);
  if (CONTACT_ACTIONS.has(action)) {
    const { userId, phone, name } = zaloContactOf(content);
    return { kind: 'contact', contacts: [{ name, phones: phone ? [phone] : [], user_id: userId }] };
  }
  if (LINK_ACTIONS.has(action) || LINK_MSG_TYPES.has(type)) {
    const params = jsonObject(content.params);
    // `title` is what the sender typed (usually with the link inside); the page's own title is in the params.
    const typed = textOf(content.title);
    return linkCard(content.href || typed.match(/https?:\/\/\S+/i)?.[0], params.mediaTitle, content.description);
  }
  return null;
}

/** News of an Official Account: `chat.list.action` = a list of articles, `chat.webcontent` = one post or notification. */
function newsCard(type: string, content: unknown): MessageCard {
  if (type === 'chat.list.action') {
    const parsed = jsonValue(content);
    const list: any[] = Array.isArray(parsed) ? parsed : [parsed];
    const items = list
      .filter(item => item && typeof item === 'object')
      .map(item => ({ title: textOf(item.title), description: textOf(item.description), url: webUrl(item.href) }))
      .filter(item => item.title || item.url)
      .slice(0, MAX_ITEMS);
    return { kind: 'news', items };
  }
  const post = parseZinstantCard(content, type);
  const title = post?.title || post?.text || '';
  const lines = [post?.title ? post.text : '', post?.description || '', ...(post?.paragraphs || [])];
  const description = [...new Set(lines.map(line => line.trim()).filter(line => line && line !== title))].join('\n');
  return { kind: 'news', items: title || description || post?.url ? [{ title, description, url: post?.url || '' }] : [] };
}

/** `chat.ecard`: a reminder of the conversation, or a notice Zalo writes (birthday, "just became your friend"). */
function noticeCard(content: unknown): MessageCard {
  const reminder = parseZaloReminderCard(content);
  if (reminder) {
    return compact({
      kind: 'reminder',
      title: reminderCardTitle(reminder),
      description: textOf(reminder.description),
      starts_at: epochMs(reminder.startTime) || undefined,
      repeat: ({ 1: 'daily', 2: 'weekly', 3: 'monthly' } as const)[reminder.repeat as 1 | 2 | 3],
    });
  }
  const card = jsonObject(content);
  const title = textOf(card.title) || textOf(jsonObject(card.params).notifyTxt);
  const description = textOf(card.description);
  return compact({ kind: 'notice', title: title || description, description: title && description !== title ? description : undefined });
}

/** Zalo `group.poll`: a line about a poll ("%1$s tham gia cuộc bình chọn: %2$s"), not the poll with its options. */
function zaloPollCard(content: unknown): MessageCard {
  const card = jsonObject(content);
  const params = jsonObject(card.params);
  const question = textOf(params.question);
  const template = textOf(jsonObject(params.msg).vi) || textOf(params.msg?.en);
  const line = template.replace(/%1\$s/g, textOf(params.dName)).replace(/%2\$s/g, question).trim();
  return compact({
    kind: 'poll',
    title: question || textOf(card.title),
    description: line !== question ? line : undefined,
    closed: card.action === 'close' ? true : undefined,
  });
}

/** Telegram and WhatsApp keep `answers`, Facebook keeps `options`. */
function pollCard(attachment: any): MessageCard {
  const answers: any[] = Array.isArray(attachment.answers) ? attachment.answers : Array.isArray(attachment.options) ? attachment.options : [];
  return compact({
    kind: 'poll',
    title: textOf(attachment.question),
    options: answers.slice(0, MAX_OPTIONS).map(answer => ({ text: textOf(answer?.text), votes: seconds(answer?.voters) })).filter(answer => answer.text),
    closed: attachment.closed === true ? true : undefined,
  });
}

function templateCard(attachments: any[]): MessageCard | null {
  const template = fbTemplateFromAttachments(attachments);
  if (!template) return null;
  const items = (template.items || []).map(item => ({ title: item.title || '', description: item.subtitle || '', url: item.url || '' }));
  const buttons = [...(template.buttons || []), ...(template.items || []).flatMap(item => item.buttons || [])]
    .map(button => ({ title: button.title, url: button.url || '', phone: button.phone || '' }));
  const url = template.url || template.videoUrl || '';
  const base = { title: template.title || template.header, description: template.subtitle || template.body, url };
  if (buttons.length === 0 && items.length === 0) return url ? compact({ kind: 'link', ...base }) : null;
  return compact({ kind: 'template', ...base, items: items.slice(0, MAX_ITEMS), buttons: buttons.slice(0, MAX_ITEMS) });
}

/** The `{ type: 'wa' }` part of a WhatsApp message: contacts, an event, a business template, a link preview. */
function whatsappCard(meta: any): MessageCard | null {
  if (Array.isArray(meta.contacts) && meta.contacts.length > 0) {
    return {
      kind: 'contact',
      contacts: meta.contacts.slice(0, MAX_ITEMS).map((c: any) => ({ name: textOf(c?.displayName), phones: vcardPhones(c?.vcard), user_id: '' })),
    };
  }
  if (meta.event && typeof meta.event === 'object') {
    return compact({
      kind: 'event',
      title: textOf(meta.event.name),
      description: [textOf(meta.event.description), textOf(meta.event.location?.name)].filter(Boolean).join('\n'),
      starts_at: epochMs(meta.event.startTime || meta.event.start) || undefined,
    });
  }
  if (meta.template && typeof meta.template === 'object') {
    const buttons: any[] = Array.isArray(meta.template.buttons) ? meta.template.buttons : [];
    const rows: any[] = Array.isArray(meta.template.rows) ? meta.template.rows : [];
    if (buttons.length === 0 && rows.length === 0) return null;
    return compact({
      kind: 'template',
      title: textOf(meta.template.title),
      buttons: buttons.slice(0, MAX_ITEMS).map(b => ({ title: textOf(b?.text), url: webUrl(b?.url), phone: textOf(b?.phone) })).filter(b => b.title),
      items: rows.slice(0, MAX_ITEMS).map(r => ({ title: textOf(r?.title), description: textOf(r?.description), url: '' })).filter(r => r.title),
    });
  }
  if (meta.linkPreview?.url) return linkCard(meta.linkPreview.url, meta.linkPreview.title, meta.linkPreview.description);
  return null;
}

function attachmentCard(attachments: any[]): MessageCard | null {
  for (const item of attachments) {
    switch (item.type) {
      case 'contact':
        return {
          kind: 'contact',
          contacts: [{ name: textOf(item.name), phones: textOf(item.phone) ? [textOf(item.phone)] : vcardPhones(item.vcard), user_id: textOf(item.user_id) }],
        };
      case 'poll':
        return pollCard(item);
      case 'webpage':
        return linkCard(item.url || item.display_url, item.title || item.site_name, item.description);
      case 'ig.share': {
        const share = { ...item, type: item.shareType };
        return linkCard(igShareTargetUrl(share), igSharePreviewText(share, 200), '');
      }
      case 'wa': {
        const card = whatsappCard(item);
        if (card) return card;
        break;
      }
      default:
    }
  }
  return null;
}

/** The card of a message, null for what people type and for pictures, files, voice messages and stickers. */
export function messageCard(row: MessageCardRow | null | undefined): MessageCard | null {
  if (!row) return null;
  const type = String(row.msg_type || '');
  const isSelf = row.is_self !== undefined && row.is_self !== null ? !!row.is_self : Number(row.is_sent) === 1;

  if (LOCATION_TYPES.has(type)) {
    const attachments = typeof row.attachments === 'string' ? row.attachments : JSON.stringify(row.attachments ?? []);
    const found = locationOfMessage({ msg_type: type, content: typeof row.content === 'string' ? row.content : JSON.stringify(row.content ?? ''), attachments });
    if (found?.kind !== 'point') return { kind: 'location' };
    return compact({
      kind: 'location', title: found.label, url: googleMapsPointUrl(found.point),
      latitude: found.point.latitude, longitude: found.point.longitude, live: found.live ? true : undefined,
    });
  }
  if (type === CALL_RECORDING_MSG_TYPE) {
    const content = jsonObject(row.content);
    return { kind: 'call_recording', video: content.video === true, duration_seconds: seconds(content.durationSec) };
  }
  if (type === 'chat.ecard') return noticeCard(row.content);
  if (type === 'chat.list.action' || isZinstantMsgType(type, row.content)) return newsCard(type, row.content);
  if (type === 'group.poll') return zaloPollCard(row.content);

  const content = jsonObject(row.content);
  if (content.action === 'zinstant.bankcard') return bankCard(content);
  if (LINK_MSG_TYPES.has(type)) return recommendedCard(type, content, isSelf);

  const attachments = attachmentsOf(row.attachments);
  if (attachments.length === 0) return null;
  if (type === FB_TEMPLATE_MSG_TYPE) return templateCard(attachments);
  return attachmentCard(attachments);
}
