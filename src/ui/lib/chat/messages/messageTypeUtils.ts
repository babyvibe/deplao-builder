/**
 * messageTypeUtils.ts - Helpers that determine the message type (message type detection)
 * Shared by ChatWindow, MessageBubbles, and other components.
 */
import { documentAttachment, isImageDocumentAttachment, isSvgDocumentAttachment } from '../../../../shared/chat/imageDocument';

/**
 * The JSON object in a message's content, or null. Plain text is skipped without JSON.parse: a failed parse throws, and
 * classifying every message of a long conversation this way was the slowest part of drawing the chat window.
 * Same result as JSON.parse + an object check (only an object can carry action / title / href…).
 */
function contentObject(content: unknown): any {
  if (typeof content !== 'string') return null;
  let i = 0;
  while (i < content.length) {
    const c = content.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) i++;
    else break;
  }
  if (content.charCodeAt(i) !== 123 /* { */) return null;
  try {
    const parsed = JSON.parse(content);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** Checks whether the message is a contact card (chat.recommended) or a Telegram shared contact */
export function isCardType(msgType: string, content: string): boolean {
  if (msgType === 'telegram.contact') return true;
  if (['chat.recommended', 'chat.recommend'].includes(msgType)) return true;
  if (isOaListType(msgType)) return true;
  const parsed = contentObject(content);
  if (parsed?.action && String(parsed.action).includes('recommened')) return true;
  return false;
}

/** Zalo Official Account news (content is an array of articles), shown with OaListBubble */
export function isOaListType(msgType: string): boolean {
  return msgType === 'chat.list.action';
}

/** Checks whether the message is an ecard (a system notice shown as a card, e.g. became a deputy group admin) */
export function isEcardType(msgType: string): boolean {
  return msgType === 'chat.ecard';
}

/** Checks whether the message is a file attachment (not a photo, not a card) */
export function isFileType(msgType: string, content: string, attachmentsStr?: string): boolean {
  if (isCardType(msgType, content)) return false;
  if (['share.file', 'share.link'].includes(msgType)) return true;
  if (msgType === 'file') {
    // If it's actually an image (by MIME/extension), it's not a file
    if (isMediaType(msgType, content, attachmentsStr)) return false;
    return true;
  }
  const parsed = contentObject(content);
  if (parsed && parsed.title && parsed.href &&
      !parsed.params?.rawUrl && !parsed.params?.hd) return true;
  return false;
}

/** Checks whether the message is a sticker */
export function isStickerType(msgType: string): boolean {
  return msgType === 'chat.sticker' || msgType === 'sticker';
}

/** Checks whether the message is a webchat message with action=rtf (a message with rich text formatting) */
export function isRtfMsg(msgType: string, content: string): boolean {
  if (msgType !== 'webchat') return false;
  return contentObject(content)?.action === 'rtf';
}

/** Checks whether the message is media (a photo), excluding files and cards */
export function isMediaType(msgType: string, content: string, attachmentsStr?: string): boolean {
  if (isCardType(msgType, content)) return false;
  if (isBankCardType(msgType, content)) return false;
  if (['share.file', 'share.link'].includes(msgType)) return false;
  if (msgType === 'chat.video.msg') return false; // video is handled separately
  if (msgType === 'chat.voice' || msgType === 'audio' || msgType === 'voice') return false; // voice is handled separately
  if (msgType === 'photo' || msgType === 'image' || msgType === 'chat.photo') return true;

  // Telegram/Facebook: a document whose file is a picture (image MIME type or extension) → treat as media
  // (shared/chat/imageDocument: the "Ảnh/Video" panel and the photo viewer use the same rule). The document is the first
  // attachment that is not Telegram presentation info: a forward header / @mention / album entry used to come first and
  // turn the picture into a file card. SVG documents are intentionally kept as files: Telegram and Zalo commonly send
  // them as attachments (icons/documents), even though their MIME is image/svg+xml; rendering those through an <img>
  // creates a broken image bubble instead of a downloadable attachment.
  if (msgType === 'file' && attachmentsStr) {
    const document = documentAttachment(attachmentsStr);
    if (isSvgDocumentAttachment(document)) return false;
    if (isImageDocumentAttachment(document)) return true;
  }

  try {
    const parsed = contentObject(content);
    if (parsed) {
      // params can be a JSON string or an object
      let paramsObj: any = parsed.params;
      if (typeof paramsObj === 'string') {
        try { paramsObj = JSON.parse(paramsObj); } catch { paramsObj = null; }
      }
      const hasHdOrRaw = !!(paramsObj?.hd || paramsObj?.rawUrl);
      if (parsed.title && parsed.href && !hasHdOrRaw) return false;
      return !!(parsed.href || parsed.thumb || paramsObj?.rawUrl || paramsObj?.hd);
    }
  } catch {}
  return false;
}

/** Checks whether the message is a video (including Telegram's video_note) */
export function isVideoType(msgType: string): boolean {
  return msgType === 'chat.video.msg' || msgType === 'video' || msgType === 'video_note';
}

/** Checks whether the message is a voice message */
export function isVoiceType(msgType: string): boolean {
  return msgType === 'chat.voice' || msgType === 'audio' || msgType === 'voice';
}

/** Checks whether the message is a location */
export function isLocationType(msgType: string): boolean {
  return msgType === 'chat.location.new';
}

/** Checks whether the message is a bank card (chat.webcontent + zinstant.bankcard) */
export function isBankCardType(msgType: string, content: string): boolean {
  // Check msgType first
  if (msgType === 'chat.webcontent' || msgType === 'webchat') {
    if (contentObject(content)?.action === 'zinstant.bankcard') return true;
  }
  // Fallback: check the content regardless of msgType (in case Zalo changes msgType)
  if (content && typeof content === 'string' && content.includes('zinstant.bankcard')) {
    if (contentObject(content)?.action === 'zinstant.bankcard') return true;
  }
  return false;
}
