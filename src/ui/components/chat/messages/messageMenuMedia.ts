/**
 * What the message right-click menu (MessageContextMenu) offers for a message's picture, video, file or voice message, and the text
 * its Sao chép copies. Decided by the rules the chat draws the message with (window/rows/messageKind), so the menu matches the bubble:
 * a picture Telegram sent as a file is a picture, a video of any channel is a video, a voice message is never a picture, a WhatsApp
 * view-once photo is not a picture to copy.
 */
import { getFileMetadata, getFirstAttachment, getLocalMediaPath, isEncryptedMediaUrl, usesAttachmentJson } from '@/lib/media/mediaResolver';
import { messageCopyText } from '@/lib/chat/messages/messageParser';
import { translationSource } from '@/lib/chat/translate/messageTranslation';
import { classifyMessage } from '../window/rows/messageKind';
import { IMAGE_DOCUMENT_EXTENSIONS } from '../../../../shared/chat/imageDocument';

/** What a message carries, for the menu: a picture, a video or GIF, a file, a voice message; null for everything else. */
export type MenuMediaKind = 'image' | 'video' | 'file' | 'audio' | null;

/** A Zalo link message, a link card: Sao chép link. */
export function isLinkMsg(msg: any): boolean {
  const t = msg?.msg_type || '';
  if (t === 'chat.recommended' || t === 'chat.link' || t === 'share.link') return true;
  try {
    const p = JSON.parse(msg.content || '{}');
    return p?.action === 'recommened.link' || p?.action === 'recommended.link';
  } catch { return false; }
}

export function menuMediaKind(msg: any): MenuMediaKind {
  if (!msg || isLinkMsg(msg)) return null;
  const kind = classifyMessage(msg, undefined, {});
  if (kind.isVideoMsg) return 'video';
  if (kind.isVoiceMsg) return 'audio';
  if (kind.isMediaMsg) return 'image';
  if (kind.isFileMsg) return 'file';
  return null;
}

/** Name of the file a message carries ('' when unknown): Zalo keeps it as the title of the content, the other channels in the attachment. */
function fileNameOf(msg: any): string {
  if (usesAttachmentJson(msg?.channel)) {
    const title = getFileMetadata(msg).title;
    return title === 'File' ? '' : title;
  }
  try {
    const p = JSON.parse(msg?.content || '{}');
    return typeof p?.title === 'string' ? p.title : '';
  } catch { return ''; }
}

/** A file whose name says it is a picture (a screenshot sent as a file): Copy hình ảnh works on it too. */
export function isPictureFile(msg: any): boolean {
  const name = fileNameOf(msg).toLowerCase();
  return !!name && IMAGE_DOCUMENT_EXTENSIONS.some(ext => name.endsWith(ext));
}

/** Copy hình ảnh: pictures, and files that are pictures. */
export function canCopyImage(msg: any, kind: MenuMediaKind = menuMediaKind(msg)): boolean {
  return kind === 'image' || (kind === 'file' && isPictureFile(msg));
}

/** File of the media on this machine (absolute or storage-relative), '' when not saved. */
export function menuLocalPath(msg: any, kind: MenuMediaKind): string {
  let lp: any = {};
  try {
    lp = typeof msg?.local_paths === 'string' ? JSON.parse(msg.local_paths || '{}') : (msg?.local_paths || {});
  } catch { lp = {}; }
  const stored = kind === 'video' ? lp?.file || lp?.video || lp?.main
    : kind === 'audio' ? lp?.voice || lp?.audio || lp?.main || lp?.file
      : lp?.file || lp?.main || lp?.hd || Object.values(lp || {}).find(value => typeof value === 'string');
  // Facebook / Telegram / WhatsApp / Instagram may keep the path in the attachment instead
  return String(stored || getLocalMediaPath(msg || {}) || '');
}

/** Link of the media; '' for WhatsApp's encrypted links, which download bytes no viewer can open. */
export function menuRemoteUrl(msg: any, kind: MenuMediaKind): string {
  let url: unknown = '';
  if (!usesAttachmentJson(msg?.channel)) {
    try {
      const p = JSON.parse(msg?.content || '{}');
      if (kind === 'video') url = p?.href || '';
      else {
        const params = typeof p?.params === 'string' ? JSON.parse(p.params || '{}') : (p?.params || {});
        url = params?.hd || params?.rawUrl || p?.href || p?.thumb || '';
      }
    } catch { /* plain-text content */ }
  }
  if (!url) {
    const first = getFirstAttachment(msg || {});
    url = first?.url || first?.href || '';
  }
  return typeof url === 'string' && !isEncryptedMediaUrl(url) ? url : '';
}

/** Name offered by Lưu về máy: the sender's file name; a Zalo photo's title is its caption, so pictures only use a name with an extension. */
export function menuDefaultFilename(msg: any, kind: MenuMediaKind, localPath: string): string {
  const name = kind === 'file' || kind === 'image' ? fileNameOf(msg) : '';
  if (name && (kind === 'file' || /\.[a-z0-9]{2,5}$/i.test(name))) return name;
  if (localPath) return localPath.replace(/.*[/\\]/, '');
  const id = msg?.msg_id || Date.now();
  return kind === 'video' ? `video_${id}.mp4` : kind === 'image' ? `image_${id}.jpg` : `file_${id}`;
}

/**
 * Text Sao chép copies: the text selected in the chat when the menu was opened on it; for a picture / video / file the text sent with
 * it, as the bubble shows it (album: on one of its photos, `target` = the photo right-clicked); else the text of a text / link message
 * (a location with its Google Maps link). '' = no Sao chép.
 */
export function menuCopyText(msg: any, opts: { target?: any; albumMsgs?: readonly any[] | null; selectionText?: string } = {}): string {
  if (opts.selectionText) return opts.selectionText;
  if (menuMediaKind(opts.target || msg)) return translationSource(msg, opts.albumMsgs)?.text || '';
  return messageCopyText(msg);
}
