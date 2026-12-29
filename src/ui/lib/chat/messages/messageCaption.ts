/**
 * Text the sender typed with a photo, video, file, album or Zalo link, and the text of a Zalo formatted (RTF) message: one rule per
 * kind for every channel. The bubbles (components/chat/messages/ChatWindowBubbles, window/rows/VideoMessageBody) draw this text and
 * message translation (lib/chat/translate/messageTranslation) translates the same text.
 */
import { isFacebook, isFacebookPage, isTelegram, isTelegramUser } from '@/lib/channels/channelHelper';

/** Labels Telegram / Facebook rows keep as the content of a photo without text: not a caption. */
const PHOTO_LABELS = ['🖼️', '🎬', '🎞️', '🎨', '📎'];

/** Labels Facebook rows keep as the content of a video / file / photo / audio message: not a caption. */
const FACEBOOK_MEDIA_LABEL = /^(🎬|📎|🖼️|🎵|🎨)/u;

/** Label a Telegram album photo without text keeps as its content. */
const ALBUM_PHOTO_LABEL = /^(?:🖼️\s*)?(?:Hình ảnh|Image)$/i;

function contentString(msg: any): string {
  const content = msg?.content;
  return typeof content === 'string' ? content : '';
}

/**
 * Facebook Page: the content is only what was typed. The row shown while Deplao sends a file is the exception, it carries a label
 * ("📎 name", "🎬 Video").
 */
function pageCaption(msg: any): string {
  const text = contentString(msg).trim();
  return String(msg?.msg_id || '').startsWith('temp_') && FACEBOOK_MEDIA_LABEL.test(text) ? '' : text;
}

/** Plain-text photo caption: '' for a media label such as "🖼️ Hình ảnh". */
function plainPhotoCaption(raw: string): string {
  const text = raw.trim();
  return text && !PHOTO_LABELS.some(label => text.startsWith(label)) ? text : '';
}

/**
 * Photo caption. Zalo: `title` of the JSON content (unless it is a link). Telegram / Facebook: the plain-text content, unless it is a
 * media label such as "🖼️ Hình ảnh".
 *
 * Telegram stores the sender's text as typed, so it is never read as Zalo's JSON, even when the text is JSON itself (a pasted
 * webhook payload) or a bare number: parsed, such a text has no `title` and the caption vanished. Deplao's optimistic rows for
 * photos being sent carry no channel and Zalo-shaped JSON, so they still read as JSON. A Facebook Page keeps only what was typed
 * (no media label), so its content is the caption as it is.
 */
export function photoCaption(msg: any): string {
  const raw = contentString(msg);
  if (isTelegram(msg?.channel)) return plainPhotoCaption(raw);
  if (isFacebookPage(msg?.channel)) return pageCaption(msg);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || '{}');
  } catch {
    return plainPhotoCaption(raw);
  }
  const title = parsed && typeof parsed === 'object' ? (parsed as { title?: unknown }).title : undefined;
  if (typeof title !== 'string') return '';
  const text = title.trim();
  return text && !text.startsWith('http') ? text : '';
}

/**
 * Video / GIF caption: `title` / `text` / `caption` of a JSON content, else the plain-text content (not a Facebook media label).
 * Telegram and Facebook Page: the text as typed, JSON included (see photoCaption).
 */
export function videoCaption(msg: any): string {
  const raw = contentString(msg);
  if (isFacebookPage(msg?.channel)) return pageCaption(msg);
  if (isTelegram(msg?.channel)) return raw.trim() === 'null' ? '' : raw;
  let caption: unknown = '';
  try {
    const parsed = JSON.parse(raw || '{}');
    caption = typeof parsed === 'string' ? parsed : (parsed.title || parsed.text || parsed.caption || '');
  } catch {
    caption = '';
  }
  if (!caption && raw && !raw.startsWith('{') && raw.trim() !== 'null') caption = raw;
  const text = typeof caption === 'string' ? caption : '';
  return isFacebook(msg?.channel) && FACEBOOK_MEDIA_LABEL.test(text.trim()) ? '' : text;
}

/** Name of a Telegram file from its attachment ('' when unknown). */
function telegramFileName(msg: any): string {
  try {
    const raw = msg?.attachments;
    const atts = typeof raw === 'string' ? JSON.parse(raw || '[]') : (raw || []);
    const file = Array.isArray(atts) ? atts.find((a: any) => a?.type === 'file') : null;
    return String(file?.file_name || file?.name || '');
  } catch {
    return '';
  }
}

/**
 * Caption of a Telegram or Facebook Page file (the text sent with it is stored as the content, as typed: a JSON text is a caption
 * too). Other channels keep file details in the content, never a caption. `fileTitle`: the name the file card shows, when known (a
 * content equal to it is not a caption).
 */
export function fileCaption(msg: any, fileTitle?: string): string {
  if (isFacebookPage(msg?.channel)) return pageCaption(msg);
  if (!isTelegramUser(msg?.channel)) return '';
  const raw = contentString(msg).trim();
  if (!raw) return '';
  return raw === (fileTitle ?? telegramFileName(msg)) ? '' : raw;
}

/**
 * Caption of an album and the message that carries it: Telegram puts it on one photo of the album, the first (by time, then id)
 * with text. Zalo / Facebook albums have none.
 */
export function albumCaption(msgs: readonly any[] | null | undefined): { msg: any; text: string } | null {
  const telegram = (msgs || []).filter(m => isTelegram(m?.channel));
  telegram.sort((a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0) || Number(a.msg_id || 0) - Number(b.msg_id || 0));
  for (const m of telegram) {
    const text = String(m.content || '').trim();
    if (text && !ALBUM_PHOTO_LABEL.test(text)) return { msg: m, text };
  }
  return null;
}

/**
 * What the sender typed with a Zalo link (chat.recommended, action recommened.link): the title without the links in it;
 * '' when the message is only the link. `parsed` = the JSON content.
 */
export function zaloLinkText(parsed: any): string {
  const href = String(parsed?.href || parsed?.title || '');
  let params: any = {};
  try {
    const p = parsed?.params;
    params = typeof p === 'string' ? JSON.parse(p) : (p || {});
  } catch {
    params = {};
  }
  const mediaTitle = String(params?.mediaTitle || '').trim();
  let out = String(parsed?.title || '').trim();
  if (href) out = out.split(href).join(' ');
  if (mediaTitle) out = out.split(mediaTitle).join(' ');
  out = out.replace(/https?:\/\/\S+/gi, ' ');
  return out.replace(/\s+/g, ' ').trim();
}

/** Text of a Zalo formatted message (webchat, action rtf): its `title`. */
export function rtfText(msg: any): string {
  try {
    const parsed = JSON.parse(contentString(msg) || '{}');
    return parsed && typeof parsed.title === 'string' ? parsed.title : '';
  } catch {
    return '';
  }
}
