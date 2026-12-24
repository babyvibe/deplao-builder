/**
 * How a forwarded file goes out on the target channel: the `fileType` / `kind` its send service takes. Shared by the chat window
 * (lib/chat/forward/forwardSend) and the workflow step "Chuyển tiếp đa kênh". Pure.
 */
import { tr } from '../i18n';

const extensionOf = (filePath: string): string => (String(filePath || '').match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();

const PLAIN_KINDS = new Set(['image', 'voice', 'sticker']);

/** WhatsApp and Instagram take only some formats as voice / GIF / sticker; others go as audio / image / file. */
export function forwardFileType(kind: string, filePath: string, channel?: string, msgType?: string): string {
  const ext = extensionOf(filePath);
  const isImageFile = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic'].includes(ext);
  const fileType = PLAIN_KINDS.has(kind) ? kind
    : kind === 'video' ? (msgType === 'video_note' ? 'video_note' : 'video')
      : kind === 'animation' || kind === 'gif' ? 'animation'
        : 'file';
  if (channel === 'whatsapp') {
    // WhatsApp labels a voice note as ogg / opus and a GIF as mp4 video: other formats would not play
    if (fileType === 'voice') return ext === 'ogg' || ext === 'opus' ? 'voice' : 'audio';
    if (fileType === 'animation') return ext === 'mp4' ? 'animation' : isImageFile ? 'image' : 'file';
    if (fileType === 'sticker') return ext === 'webp' ? 'sticker' : isImageFile ? 'image' : 'file';
    if (fileType === 'image' && !isImageFile) return 'file';
    return fileType;
  }
  if (channel === 'instagram') {
    if (fileType === 'voice') {
      if (ext === 'm4a') return 'voice';
      if (['mp3', 'aac', 'wav'].includes(ext)) return 'audio';
      throw new Error(tr('Instagram chỉ nhận tin thoại dạng m4a'));
    }
    if (fileType === 'animation') return ext === 'gif' ? 'gif' : ['mp4', 'mov', 'webm'].includes(ext) ? 'video' : 'image';
    if (fileType === 'sticker') return ext === 'png' || ext === 'webp' ? 'sticker' : 'image';
  }
  return fileType;
}
