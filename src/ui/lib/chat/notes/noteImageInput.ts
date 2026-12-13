/**
 * Images going into a conversation note: from the clipboard (Ctrl+V), a drop (files, a picture dragged from a web page or
 * from the chat), the file picker, or a chat message. They stay Blobs in the draft and are written when the note is saved.
 */
import ipc from '@/lib/ipc';
import { fetchDroppedImages, isImageFile, readDropPayload, sniffImageMime } from '@/lib/chat/media/dropFiles';
import { isLocalMediaUrl, localMediaUrlToPath } from '../../../../shared/media/localMediaUrl';
import { NOTE_MAX_IMAGES } from '../../../../shared/crm/noteAttachments';
import type { PendingNoteImage } from '@/store/chat/notesPanelStore';
import { tr } from '../../../../shared/i18n';

/** Same limit as main (crm/noteImages). */
export const NOTE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

const EXT_OF: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/avif': 'avif',
};

export function extForMime(mime: string | undefined): string {
  return EXT_OF[String(mime || '').toLowerCase()] || 'png';
}

/** Image files of a paste (clipboard items first: a copied picture comes as an item, not always in `files`). */
export function imageFilesFromClipboard(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const out: File[] = [];
  for (const item of Array.from(data.items || [])) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file && isImageFile(file)) out.push(file);
  }
  if (out.length) return out;
  return Array.from(data.files || []).filter(isImageFile);
}

/** What a drop onto the notes panel carries; read right inside the drop event (the drag data is locked afterwards). */
export interface NoteDropPayload {
  files: File[];
  /** http(s) / data: image links (a picture dragged from a web page; on an employee machine, a chat picture). */
  imageUrls: string[];
  /** Pictures dragged from the chat on this machine (local-media://), as file paths. */
  localPaths: string[];
}

const isWindows = () => typeof navigator !== 'undefined' && /win/i.test(navigator.platform || navigator.userAgent || '');

export function readNoteDrop(dataTransfer: DataTransfer | null | undefined): NoteDropPayload {
  const payload = readDropPayload(dataTransfer);
  const files = payload.files.filter(isImageFile);
  const localPaths: string[] = [];
  if (!files.length && !payload.imageUrls.length && dataTransfer) {
    const read = (type: string) => { try { return dataTransfer.getData(type); } catch { return ''; } };
    const candidates = [
      ...Array.from(read('text/html').matchAll(/<img\b[^>]*?\bsrc\s*=\s*"([^"]+)"/gi), match => match[1]),
      ...read('text/uri-list').split(/\r?\n/),
      read('text/plain'),
    ];
    for (const raw of candidates) {
      const url = (raw || '').trim().replace(/&amp;/g, '&');
      if (!isLocalMediaUrl(url)) continue;
      const filePath = localMediaUrlToPath(url, { windows: isWindows() });
      if (filePath && !localPaths.includes(filePath)) localPaths.push(filePath);
    }
  }
  return { files, imageUrls: payload.imageUrls, localPaths: localPaths.slice(0, NOTE_MAX_IMAGES) };
}

function base64ToBlob(base64: string): Blob | null {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const mime = sniffImageMime(bytes);
  return mime ? new Blob([bytes], { type: mime }) : null;
}

/** The images of a drop as Blobs (links and chat pictures are read through main: no CORS). */
export async function noteDropImages(payload: NoteDropPayload): Promise<Array<{ blob: Blob; name?: string }>> {
  if (payload.files.length) return payload.files.map(file => ({ blob: file, name: file.name || undefined }));
  if (payload.imageUrls.length) return (await fetchDroppedImages(payload.imageUrls)).map(file => ({ blob: file, name: file.name }));
  const out: Array<{ blob: Blob; name?: string }> = [];
  for (const localPath of payload.localPaths) {
    try {
      const res: any = await ipc.file?.readImageAsBase64?.({ localPath });
      const blob = res?.success && res.base64 ? base64ToBlob(res.base64) : null;
      if (blob) out.push({ blob, name: localPath.split(/[\\/]/).pop() || undefined });
    } catch { /* skip that picture */ }
  }
  return out;
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
  const comma = dataUrl.indexOf(',');
  if (!/^data:image\//i.test(dataUrl) || comma < 0) return null;
  try { return base64ToBlob(dataUrl.slice(comma + 1)); } catch { return null; }
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error || new Error('read'));
    reader.readAsDataURL(blob);
  });
}

/** Displayed size of an image (EXIF rotation applied); null when the browser cannot decode it. */
export async function measureImage(blob: Blob): Promise<{ width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close?.();
    return size.width && size.height ? size : null;
  } catch {
    return null;
  }
}

let pendingSeq = 0;

/** A Blob → an image of the draft (preview URL + size). */
export async function toPendingNoteImage(blob: Blob, name?: string): Promise<PendingNoteImage> {
  const size = await measureImage(blob);
  pendingSeq += 1;
  return {
    key: `img_${Date.now().toString(36)}_${pendingSeq}`,
    blob,
    url: URL.createObjectURL(blob),
    ...(name ? { name } : {}),
    ...(size ? size : {}),
  };
}

/**
 * Splits new images into those that fit the note (size and count limits) and the reason the others were left out
 * (for one notification).
 */
export function acceptNoteImages<T extends { blob: Blob }>(incoming: readonly T[], alreadyInNote: number): { accepted: T[]; skipped: string | null } {
  const accepted: T[] = [];
  let tooLarge = 0;
  let overLimit = 0;
  for (const item of incoming) {
    if (item.blob.size > NOTE_IMAGE_MAX_BYTES) { tooLarge++; continue; }
    if (alreadyInNote + accepted.length >= NOTE_MAX_IMAGES) { overLimit++; continue; }
    accepted.push(item);
  }
  const skipped = overLimit
    ? tr('Mỗi ghi chú có tối đa {{max}} ảnh', { max: NOTE_MAX_IMAGES })
    : tooLarge
      ? tr('Ảnh lớn hơn 20 MB không thêm được')
      : null;
  return { accepted, skipped };
}

/** Readable reason a note image could not be saved (codes from crm/noteImages). */
export function noteImageErrorText(error: string | undefined): string {
  if (error === 'IMAGE_TOO_LARGE') return tr('Ảnh lớn hơn 20 MB không thêm được');
  if (error === 'NOT_AN_IMAGE') return tr('Tệp này không phải ảnh');
  return error ? tr('Không lưu được ảnh: {{v1}}', { v1: error }) : tr('Không lưu được ảnh');
}
