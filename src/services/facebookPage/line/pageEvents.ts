/**
 * Turns the calls of a Lightspeed batch into plain events (message, reaction, read, delivery, conversation, contact, ad).
 * Column numbers follow the message tables of the Business Suite page (docs/facebook-page/02-giao-thuc-mqtt.md
 * section 8, all names in docs/facebook-page/ma-thu/columns.json).
 */
import type { FbpAttachment, FbpAttachmentType, FbpCardItem, FbpEvent, FbpMessage } from '../../../models/facebookPage';
import type { LineCall } from './lightspeed';
import { readExtras, readLayout, realLink } from './templates';

const BLOB_TYPES: Record<string, FbpAttachmentType> = { 2: 'image', 3: 'gif', 4: 'video', 5: 'audio', 6: 'file' };

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number => Number(v) || 0;
const opt = <T>(key: string, value: T | undefined | null | '' | 0 | false): Record<string, T> => (value ? { [key]: value as T } : {});

interface Card extends FbpAttachment { cells: Array<FbpCardItem | undefined> }

function blobType(a: any[]): FbpAttachmentType {
  const byNumber = BLOB_TYPES[str(a[29])];
  if (byNumber) return byNumber;
  const family = str(a[6] ?? a[11]).split('/')[0];
  return family === 'image' || family === 'video' || family === 'audio' ? family : 'file';
}

/** A document a customer sends arrives as a card whose only link is the file. */
const isFileLink = (url: unknown): boolean => {
  try { return /(^|\.)fbsbx\.com$/.test(new URL(str(url)).hostname); } catch { return false; }
};

/** A gallery has several cells; a card with one cell is that cell; an uploaded document is a file. */
function finishCard(card: Card): void {
  const cells = card.cells.filter(Boolean) as FbpCardItem[];
  delete (card as Partial<Card>).cells;
  if (cells.length > 1) {
    card.items = cells;
    return;
  }
  const only = cells[0];
  if (only) {
    card.title ||= only.title;
    card.subtitle ||= only.subtitle;
    card.image ||= only.image;
    card.url ||= only.url;
    card.buttons = [...(card.buttons || []), ...only.buttons];
  }
  if (!card.buttons?.length && isFileLink(card.url)) {
    card.type = 'file';
    card.name = card.title;
    card.sizeText = card.subtitle;
    for (const key of ['title', 'subtitle', 'text', 'image', 'buttons'] as const) delete card[key];
  }
}

/**
 * The labels of a chat (a JSON list). Facebook puts its own ones there when the chat came from an ad: "messenger_ads", and "ad_id.<number>" for every
 * ad. null = none of them says so.
 */
function adsInLabels(labels: unknown): string[] | null {
  if (typeof labels !== 'string' || !labels.includes('{')) return null;
  let list: any;
  try { list = JSON.parse(labels); } catch { return null; }
  if (!Array.isArray(list)) return null;
  const names = list.filter((label) => label?.is_ad_response_label === true || /^messenger_ads$|(^|\W)ad_id\./.test(str(label?.name))).map((label) => str(label.name));
  return names.length ? names.flatMap((name) => /ad_id\.(\d{5,25})/.exec(name)?.[1] ?? []) : null;
}

/** Nothing in it that a screen could show. */
export const isEmptyMessage = (m: FbpMessage): boolean => !m.text.trim() && !m.attachments.length && !m.system && !m.unsent;

/**
 * What a message Deplao can show nothing of is made of: which columns of it are filled and which calls name it. Numbers and names only (the value of a
 * short number is one of Facebook's own codes), nothing of what was written: this may stand in the log.
 */
export function shapeOfMessage(calls: LineCall[], messageId: string): string {
  const own = calls.find((c) => /^(insert|upsert)Message$/.test(c.name) && str(c.args[8]) === messageId);
  const cells = (own?.args ?? []).map((v, i) => (v === undefined || v === null || v === '' ? '' : `${i}${/^(\d{1,3}|true|false)$/.test(str(v)) ? `=${v}` : ''}`)).filter(Boolean);
  const others = new Set(calls.filter((c) => c !== own && c.args.some((v) => str(v) === messageId)).map((c) => c.name));
  return `${own?.name ?? '?'} [${cells.join(' ')}] ${[...others].join(' ')}`.trim();
}

export function readEvents(pageId: string, calls: LineCall[]): FbpEvent[] {
  const out: FbpEvent[] = [];
  const messages = new Map<string, FbpMessage>();
  const cards = new Map<string, Card>();
  const who = (id: unknown) => ({ senderId: str(id), fromPage: str(id) === String(pageId) });

  for (const { name, args: a } of calls) {
    switch (name) {
      case 'insertMessage':
      case 'upsertMessage': {
        const fresh = name === 'insertMessage';
        // The "upsert" twin has one more column (70, hidden state): everything behind it is one place further.
        const sentBy = a[fresh ? 70 : 71];
        const event: FbpMessage = {
          kind: 'message', threadId: str(a[3]), at: num(a[5]), messageId: str(a[8]), ...who(a[10]), text: str(a[0]), attachments: [], fresh,
          ...opt('clientId', str(a[9])),
          ...(a[23] ? {
            replyTo: { messageId: str(a[23]), ...opt('text', str(a[28])), ...opt('senderId', str(a[29])), ...opt('imageUrl', str(a[31])) },
          } : {}),
          ...opt('system', a[12] === true),
          ...opt('unsent', a[17] === true),
          ...opt('forwarded', a[43] === true),
          ...opt('sentBy', str(sentBy)),
          ...readExtras(a[57]),
        };
        if (!event.threadId || !event.messageId) break;
        messages.set(event.messageId, event);
        out.push(event);
        break;
      }
      case 'insertBlobAttachment': {
        const type = blobType(a);
        messages.get(str(a[32]))?.attachments.push({
          type,
          ...opt('url', str(a[3] ?? a[8])), ...opt('previewUrl', str(a[8])), ...opt('expiresAt', num(a[3] ? a[5] : a[10])),
          ...opt('name', str(a[0])), ...opt('mime', str(a[6] ?? a[11])), ...opt('size', num(a[1])),
          ...opt('width', num(a[14])), ...opt('height', num(a[15])), ...opt('durationMs', num(a[22])), ...opt('id', str(a[34])),
        });
        break;
      }
      case 'insertStickerAttachment':
        messages.get(str(a[18]))?.attachments.push({
          type: 'sticker', ...opt('url', str(a[0] ?? a[4] ?? a[20])), ...opt('mime', str(a[3] ?? a[7])),
          ...opt('width', num(a[9])), ...opt('height', num(a[10])), ...opt('id', str(a[27] ?? a[19])),
        });
        break;
      case 'insertXmaAttachment': {
        const card: Card = {
          type: 'card', cells: [], buttons: [],
          ...opt('title', str(a[58])), ...opt('subtitle', str(a[59])), ...opt('text', str(a[63])), ...opt('image', str(a[8])),
        };
        const layout = readLayout(a[127]);
        if (layout) {
          if (layout.text) card.text = layout.text;
          if (layout.buttons) card.buttons = layout.buttons;
          if (layout.items) card.cells = layout.items;
        }
        if (a[1] === 'unavailable') {
          // Facebook's stand-in for something it will not show here: its title and text are an excuse, not the message.
          delete card.title;
          delete card.subtitle;
          delete card.text;
          card.unavailable = true;
        }
        cards.set(str(a[32]), card);
        messages.get(str(a[30]))?.attachments.push(card);
        break;
      }
      case 'insertAttachmentItem': {
        const card = cards.get(str(a[0]));
        if (card) {
          card.cells[num(a[1])] = {
            ...opt('title', str(a[8])), ...opt('subtitle', str(a[9])), ...opt('image', str(a[18] ?? a[24])), ...opt('url', realLink(a[30])), buttons: [],
          };
        }
        break;
      }
      case 'insertAttachmentCta': {
        const card = cards.get(str(a[1]));
        const place = card?.cells[num(a[2])] ?? card;
        if (!place) break;
        const url = realLink(a[9]);
        // No title: a tap on the card itself. A title: a button ("postback" ones have no link).
        if (a[6]) (place.buttons ||= []).push({ title: str(a[6]), type: str(a[7]).replace('xma_', ''), ...opt('url', url) });
        else if (url) place.url ||= url;
        break;
      }
      case 'applyAdminMessageCTAV2': {
        // The link of a line of Facebook ("Xem quảng cáo", "Xem bình luận."): it comes beside the line, not in it.
        const line = messages.get(str(a[2]));
        const url = realLink(a[9]);
        if (line && url) line.link = { url, ...opt('title', str(a[3]).trim()), ...opt('type', str(a[4])) };
        break;
      }
      case 'deleteMessage':
        out.push({ kind: 'unsend', threadId: str(a[0]), at: 0, messageId: str(a[1]) });
        break;
      case 'upsertReaction':
        out.push({ kind: 'reaction', threadId: str(a[0]), at: num(a[1]), messageId: str(a[2]), ...who(a[3]), reaction: str(a[4]) });
        break;
      case 'deleteReaction':
        out.push({ kind: 'reaction', threadId: str(a[0]), at: 0, messageId: str(a[1]), ...who(a[2]), reaction: '' });
        break;
      case 'updateReadReceipt':
        out.push({ kind: 'read', threadId: str(a[1]), at: num(a[3]), ...who(a[2]), upTo: num(a[0]) });
        break;
      case 'updateDeliveryReceipt':
        out.push({ kind: 'delivery', threadId: str(a[1]), at: 0, ...who(a[2]), upTo: num(a[0]) });
        break;
      case 'deleteThenInsertThread':
        if (!a[7]) break;
        out.push({
          kind: 'thread', threadId: str(a[7]), at: num(a[0]), readAt: num(a[1]), snippet: str(a[2]), lastSenderId: str(a[18]),
          folder: str(a[10]), picture: str(a[4]), cannotReply: num(a[30]) > 0 || a[44] === true,
        });
        break;
      case 'upsertCTMAdID':
        // 1 = the ad object, 2 = the number shops know from the ads manager ("ad group" in Facebook's older words)
        if (a[0]) out.push({ kind: 'ad', threadId: str(a[0]), at: 0, adIds: [str(a[2]) || str(a[1])].filter((id) => num(id) > 0) });
        break;
      case 'setBusinessThreadInfo': {
        const adIds = adsInLabels(a[4]);
        if (a[0] && adIds) out.push({ kind: 'ad', threadId: str(a[0]), at: 0, adIds });
        break;
      }
      case 'verifyContactRowExists':
        if (a[0]) out.push({ kind: 'contact', threadId: str(a[0]), at: 0, name: str(a[3]), picture: str(a[2]) });
        break;
      case 'deleteThenInsertContact':
        if (a[0]) out.push({ kind: 'contact', threadId: str(a[0]), at: 0, name: str(a[9]), picture: str(a[5] ?? a[2]) });
        break;
    }
  }
  for (const card of cards.values()) finishCard(card);
  return out;
}
