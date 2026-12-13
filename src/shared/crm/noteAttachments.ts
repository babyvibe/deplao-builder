/**
 * Attachments of a conversation note (crm_notes.attachments, a JSON array): images saved for the note and quoted messages
 * ("Thêm vào ghi chú hội thoại"). Pure, shared by main (checked again before every save, public API) and the renderer (display).
 *
 * An image path is relative to the data folder: "media/<account>/notes/<file>" for a file the note owns, or another file
 * under media/ (an employee upload on the Boss machine). Never a path outside media/, never "..", and the public API never
 * returns it (publicNoteAttachments).
 */

export interface NoteImageAttachment {
  type: 'image';
  /** Relative to the data folder, "/" separators: "media/<account>/notes/<file>". */
  path: string;
  /** Original file name (pasted images have none). */
  name?: string;
  width?: number;
  height?: number;
  size?: number;
  mime?: string;
}

export interface NoteMessageQuote {
  type: 'message';
  /** Sender name as the chat showed it when the message was added. */
  sender: string;
  /** Time of the (first) quoted message, ms. */
  time: number;
  /** Text of the quoted messages ('' for a photo without caption). */
  text: string;
  /** First quoted message, to jump back to it; absent for a message that was still sending. */
  msgId?: string;
  /** Photos the quoted messages had (saved as images of the note). */
  images?: number;
}

export type NoteAttachment = NoteImageAttachment | NoteMessageQuote;

export const NOTE_MAX_IMAGES = 20;
export const NOTE_MAX_QUOTES = 30;
export const NOTE_QUOTE_MAX_TEXT = 4000;
const NAME_MAX = 200;
const PATH_MAX = 500;

/** A relative path under media/ with "/" separators; anything else → ''. */
export function normalizeNoteImagePath(value: unknown): string {
  if (typeof value !== 'string') return '';
  const path = value.trim().replace(/\\/g, '/');
  if (!path || path.length > PATH_MAX) return '';
  if (!/^media\/[^/]+\/./.test(path)) return '';
  if (path.split('/').some(segment => segment === '' || segment === '.' || segment === '..')) return '';
  if (/[\0:*?"<>|]/.test(path)) return '';
  return path;
}

function positiveInt(value: unknown, max: number): number | undefined {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n > 0 && n <= max ? n : undefined;
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function parseImage(item: Record<string, unknown>): NoteImageAttachment | null {
  const path = normalizeNoteImagePath(item.path);
  if (!path) return null;
  const image: NoteImageAttachment = { type: 'image', path };
  const name = cleanText(item.name, NAME_MAX).trim();
  if (name) image.name = name;
  const width = positiveInt(item.width, 100_000);
  const height = positiveInt(item.height, 100_000);
  if (width && height) {
    image.width = width;
    image.height = height;
  }
  const size = positiveInt(item.size, 2 ** 31);
  if (size) image.size = size;
  if (typeof item.mime === 'string' && /^image\/[a-z0-9.+-]+$/i.test(item.mime)) image.mime = item.mime.toLowerCase();
  return image;
}

function parseQuote(item: Record<string, unknown>): NoteMessageQuote | null {
  const time = Number(item.time);
  const quote: NoteMessageQuote = {
    type: 'message',
    sender: cleanText(item.sender, NAME_MAX).trim(),
    time: Number.isFinite(time) && time > 0 ? Math.round(time) : 0,
    text: cleanText(item.text, NOTE_QUOTE_MAX_TEXT),
  };
  const msgId = typeof item.msgId === 'string' || typeof item.msgId === 'number' ? String(item.msgId).trim().slice(0, 100) : '';
  if (msgId) quote.msgId = msgId;
  const images = positiveInt(item.images, 1000);
  if (images) quote.images = images;
  return quote.sender || quote.text.trim() || quote.images ? quote : null;
}

/** Stored JSON (or an array) → valid attachments in their order; invalid items are dropped. Never throws. */
export function parseNoteAttachments(raw: unknown): NoteAttachment[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return [];
    try { list = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(list)) return [];
  const out: NoteAttachment[] = [];
  let images = 0;
  let quotes = 0;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const value = item as Record<string, unknown>;
    if (value.type === 'image' && images < NOTE_MAX_IMAGES) {
      const image = parseImage(value);
      if (image) { out.push(image); images++; }
    } else if (value.type === 'message' && quotes < NOTE_MAX_QUOTES) {
      const quote = parseQuote(value);
      if (quote) { out.push(quote); quotes++; }
    }
  }
  return out;
}

export function noteImages(list: readonly NoteAttachment[]): NoteImageAttachment[] {
  return list.filter((item): item is NoteImageAttachment => item.type === 'image');
}

export function noteQuotes(list: readonly NoteAttachment[]): NoteMessageQuote[] {
  return list.filter((item): item is NoteMessageQuote => item.type === 'message');
}

/** Value of the crm_notes.attachments column: JSON, or null when there is nothing. */
export function serializeNoteAttachments(list: readonly NoteAttachment[]): string | null {
  return list.length ? JSON.stringify(list) : null;
}

/** Attachments for the public API and plugins: no file path (paths on the machine never leave the app). */
export function publicNoteAttachments(raw: unknown): Array<Record<string, unknown>> {
  return parseNoteAttachments(raw).map(item => (item.type === 'image'
    ? { type: 'image', name: item.name ?? null, width: item.width ?? null, height: item.height ?? null, size: item.size ?? null, mime: item.mime ?? null }
    : { type: 'message', sender: item.sender, time: item.time, text: item.text, msg_id: item.msgId ?? null, images: item.images ?? 0 }));
}

/** A note row for the public API: the stored attachments JSON becomes the path-free list. */
export function publicNote<T extends { attachments?: unknown }>(note: T): Omit<T, 'attachments'> & { attachments: Array<Record<string, unknown>> } {
  return { ...note, attachments: publicNoteAttachments(note?.attachments) };
}
