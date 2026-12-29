/**
 * What the forward steps of a workflow send again ("Chuyển tiếp đa kênh", "Chuyển tiếp tin nhắn", "Gửi lại nội dung"): the kind of
 * file a stored message holds, its files on this machine and its words, for every channel. Pure: the engine reads the row and
 * looks the paths up.
 *
 * Rows differ per channel. Zalo keeps JSON in `content` and its own type names ('chat.photo', 'share.file'…); Zalo, Messenger,
 * Instagram, Facebook Pages and Telegram bots store "media/<account>/…" paths, relative to the data folder; Messenger and Telegram bots store a
 * label ("🖼️ Hình ảnh") for a file without words; a Messenger, Instagram or Page message can hold several photos (att_0, att_1…).
 */
import { messageCard, type CardContact } from '../../shared/chat/messageCard';
import { facebookMessageWords } from '../../shared/facebook/fbMediaLabel';
import { botMessageWords } from '../../shared/telegram/botMediaLabel';
import { whatsAppPlainText } from '../../shared/whatsapp/formatting';
import { tr } from '../../shared/i18n';

export type ForwardFileKind = 'image' | 'gif' | 'video' | 'voice' | 'sticker' | 'file';

/** A `messages` row, or what a trigger carries of a message that is not stored. */
export interface ForwardRow {
  channel?: string | null;
  msg_type?: string | null;
  content?: unknown;
  /** JSON text of the column, or an already parsed list / object. */
  attachments?: unknown;
  local_paths?: unknown;
}

export interface ForwardFile { path: string; kind: ForwardFileKind }

export interface ForwardFiles {
  /** Files found on this machine, in the order of the message. */
  files: ForwardFile[];
  /** True when the message has files and all of them are here. */
  complete: boolean;
}

const FILE_KIND: Record<string, ForwardFileKind> = {
  image: 'image', photo: 'image', picture: 'image', album: 'image', 'chat.photo': 'image', 'chat.doodle': 'image',
  gif: 'gif', animation: 'gif', animated_image: 'gif', 'chat.gif': 'gif',
  video: 'video', video_note: 'video', 'chat.video': 'video', 'chat.video.msg': 'video',
  voice: 'voice', audio: 'voice', 'chat.voice': 'voice',
  sticker: 'sticker',
  file: 'file', document: 'file', 'share.file': 'file',
};

/** Rows without words of their own: written by the app or the channel, unsent, or not readable here. */
const NO_WORDS = new Set(['system', 'recalled', 'chat.undo', 'call.recording', 'unsupported', 'unavailable']);
/** Cards nobody can send again: a call, a bank card, a notice, news of an Official Account. */
const NOT_FORWARDABLE_CARDS = new Set(['call', 'call_recording', 'bank_account', 'notice', 'reminder', 'news']);

const LINK_RE = /https?:\/\/\S+/i;

const typeOf = (row: ForwardRow | null | undefined): string => String(row?.msg_type || '').trim().toLowerCase();
const isZalo = (row: ForwardRow): boolean => !row.channel || row.channel === 'zalo';

function parsed(raw: unknown): any {
  if (typeof raw !== 'string') return raw;
  const text = raw.trim();
  if (text[0] !== '{' && text[0] !== '[') return null;
  try { return JSON.parse(text); } catch { return null; }
}

function listOf(raw: unknown): any[] {
  const value = parsed(raw);
  if (Array.isArray(value)) return value.filter(item => item && typeof item === 'object');
  return value && typeof value === 'object' ? [value] : [];
}

const attachmentType = (item: any): string => String(item?.type || item?.attachmentType || '').toLowerCase();

/** Kind of file the message holds; '' for text, links, cards. */
export function forwardFileKind(row: ForwardRow | null | undefined): ForwardFileKind | '' {
  return FILE_KIND[typeOf(row)] || '';
}

/** Id of a Zalo sticker (it has no file: only Zalo can send it again); 0 for anything else. */
export function zaloStickerId(row: ForwardRow | null | undefined): number {
  if (typeOf(row) !== 'chat.sticker') return 0;
  const id = Number(parsed(row?.content)?.id);
  return Number.isFinite(id) && id > 0 ? id : 0;
}

/** WhatsApp / Instagram photo or video that can be opened once: never sent on. */
export function isViewOnce(row: ForwardRow | null | undefined): boolean {
  return listOf(row?.attachments).some(item => !!item.viewOnce);
}

/** A map pin or a contact card: WhatsApp forwards the card itself, other channels get its text. */
export function isPinOrContact(row: ForwardRow | null | undefined): boolean {
  const kind = row ? messageCard(row)?.kind : undefined;
  return kind === 'location' || kind === 'contact';
}

const PATH_KEYS: Record<ForwardFileKind, string[]> = {
  image: ['main', 'hd', 'file'],
  gif: ['main', 'hd', 'file'],
  video: ['file', 'video', 'main'],
  voice: ['file', 'voice', 'main'],
  sticker: ['main', 'file'],
  file: ['file', 'main'],
};

const IMAGE_FILE_RE = /\.(jpe?g|png|webp|gif|heic|bmp)$/i;

/** Channels that keep one path per file (att_0, att_1…). */
const PATH_PER_FILE = new Set(['facebook', 'instagram', 'facebook_page']);

/** Positions of the files in the attachment list (the download index of Instagram and Facebook Pages), for those channels. */
export function forwardFileIndexes(row: ForwardRow | null | undefined): number[] {
  if (!row || !PATH_PER_FILE.has(String(row.channel))) return [];
  return listOf(row.attachments)
    .map((item, index) => (FILE_KIND[attachmentType(item)] ? index : -1))
    .filter(index => index >= 0);
}

/** `locate` = the absolute path of a stored one when the file exists, '' otherwise. */
export function forwardFiles(row: ForwardRow | null | undefined, locate: (stored: string) => string): ForwardFiles {
  const kind = forwardFileKind(row);
  if (!row || !kind) return { files: [], complete: false };
  const value = parsed(row.local_paths);
  const paths: Record<string, unknown> = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const find = (stored: unknown): string => (typeof stored === 'string' && stored ? locate(stored) : '');

  const indexes = forwardFileIndexes(row);
  if (indexes.length) {
    const attachments = listOf(row.attachments);
    const files: ForwardFile[] = [];
    indexes.forEach((index, n) => {
      const file = find(paths[`att_${index}`]) || (n === 0 ? find(paths.main) : '');
      if (file) files.push({ path: file, kind: FILE_KIND[attachmentType(attachments[index])] || kind });
    });
    return { files, complete: files.length === indexes.length };
  }

  for (const key of PATH_KEYS[kind]) {
    const stored = paths[key];
    // The poster of a video that is not downloaded yet: not the video
    if (kind === 'video' && key === 'main' && IMAGE_FILE_RE.test(String(stored || ''))) continue;
    const file = find(stored);
    if (file) return { files: [{ path: file, kind }], complete: true };
  }
  return { files: [], complete: false };
}

function contactWords(contacts: CardContact[] | undefined): string {
  return (contacts || [])
    .map(contact => [contact.name && `👤 ${contact.name}`, ...contact.phones].filter(Boolean).join('\n'))
    .filter(Boolean)
    .join('\n\n');
}

const firstText = (...values: unknown[]): string => {
  const found = values.find(value => typeof value === 'string' && value.trim());
  return typeof found === 'string' ? found.trim() : '';
};

/** Zalo: plain text, or the readable part of a JSON content (formatted text, photo caption, link). Never the JSON itself. */
function zaloWords(row: ForwardRow, raw: string): string {
  const content = parsed(row.content);
  if (!content || typeof content !== 'object') return raw;
  if (Array.isArray(content)) return '';
  const typed = firstText(content.msg, content.message, content.text);
  if (typed) return typed;
  const type = typeOf(row);
  const action = String(content.action || '').toLowerCase();
  // Formatted text keeps its words in `title`; any other JSON of a text message was typed by a person
  if (type === 'webchat') return action === 'rtf' ? firstText(content.title) : raw;
  const title = firstText(content.title);
  const kind = forwardFileKind(row);
  // Caption of a photo or video. The title of a file is its name.
  if (kind === 'image' || kind === 'gif' || kind === 'video') return /^https?:\/\//i.test(title) ? '' : title;
  if (kind) return '';
  if (action === 'recommened.link' || action === 'recommended.link' || type === 'chat.link' || type === 'share.link') {
    // `title` is what the sender typed, usually with the link inside
    const url = firstText(content.href, title.match(LINK_RE)?.[0]);
    return title.includes(url) ? title : [title, url].filter(Boolean).join('\n');
  }
  return '';
}

/**
 * The words sent along: the text of a message, the caption of a file. '' when there is nothing a person wrote.
 * `targetChannel`: WhatsApp keeps its *bold* markers, the other channels get plain text.
 */
export function forwardWords(row: ForwardRow | null | undefined, targetChannel = ''): string {
  if (!row || NO_WORDS.has(typeOf(row))) return '';
  const attachments = listOf(row.attachments);
  if (attachments.some(item => item.type === 'ig.unsupported' || item.type === 'fbp.unavailable')) return '';
  const card = messageCard(row);
  if (card && NOT_FORWARDABLE_CARDS.has(card.kind)) return '';
  if (card?.kind === 'location') return [`📍 ${card.title || tr('Vị trí')}`, card.url].filter(Boolean).join('\n');
  if (card?.kind === 'contact') return contactWords(card.contacts);

  const raw = row.content === null || row.content === undefined ? ''
    : typeof row.content === 'string' ? row.content.trim() : JSON.stringify(row.content);
  if (raw === 'null') return '';
  if (isZalo(row)) return zaloWords(row, raw);
  if (row.channel === 'facebook') return facebookMessageWords(typeOf(row), raw);
  if (row.channel === 'telegram_bot') return botMessageWords(typeOf(row), raw);
  if (row.channel === 'whatsapp' && targetChannel !== 'whatsapp') {
    return whatsAppPlainText(raw, { mentions: attachments.find(item => item.type === 'wa')?.mentions }).trim();
  }
  // Shared post, reel, story: what the sender wrote, then the link
  if (row.channel === 'instagram' && typeOf(row) === 'ig.share' && card) {
    return [...new Set([raw, card.title, raw.includes(card.url || '') ? '' : card.url].filter(Boolean))].join('\n');
  }
  return raw;
}
