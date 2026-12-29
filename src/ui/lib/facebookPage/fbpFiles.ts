/**
 * Files of a Facebook Page message as the chat window needs them: the copy on this machine, Facebook's link (it runs out), the
 * cover of a video, size and length. One message can hold several; `index` = the place in the attachments list, which is also
 * the download index.
 */
import { extractAttachments } from '@/lib/media/mediaResolver';
import { toLocalMediaUrl, withCloudWaitHint } from '@/lib/media/localMedia';
import { isFacebookPage } from '@/lib/channels/channelHelper';
import { useChatStore } from '@/store/chat/chatStore';
import { fbpIpc } from './fbpIpc';

export type FbpFileType = 'image' | 'gif' | 'video' | 'voice' | 'file' | 'sticker';

export interface FbpFile {
  index: number;
  type: FbpFileType;
  /** Played, not drawn as a picture: a video, or a GIF Facebook keeps as one. */
  moving: boolean;
  url: string;
  previewUrl: string;
  /** '' = not on this machine yet. */
  localPath: string;
  width: number;
  height: number;
  durationSec: number;
  size: number;
  name: string;
}

const FILE_TYPES = new Set<string>(['image', 'gif', 'video', 'voice', 'file', 'sticker']);

export function localPathsOf(msg: any): Record<string, string> {
  try {
    const paths = typeof msg?.local_paths === 'string' ? JSON.parse(msg.local_paths || '{}') : msg?.local_paths;
    return paths && typeof paths === 'object' ? paths : {};
  } catch {
    return {};
  }
}

export function fbpFiles(msg: any): FbpFile[] {
  if (!isFacebookPage(msg?.channel)) return [];
  const paths = localPathsOf(msg);
  const files: FbpFile[] = [];
  (extractAttachments(msg) as any[]).forEach((a, index) => {
    if (!FILE_TYPES.has(a?.type)) return;
    files.push({
      index,
      type: a.type,
      moving: a.type === 'video' || (a.type === 'gif' && /^video\//i.test(a.mimeType || '')),
      url: a.url || '',
      previewUrl: a.previewUrl || '',
      // The attachment itself carries the path while Deplao is still sending the file
      localPath: paths[`att_${index}`] || (files.length ? '' : paths.main) || a.localPath || '',
      width: Number(a.width) || 0,
      height: Number(a.height) || 0,
      durationSec: Number(a.duration) || 0,
      size: Number(a.fileSize) || 0,
      name: a.name || '',
    });
  });
  return files;
}

/** Photos, GIFs and videos of a message that holds several: drawn together as one album. */
export function fbpAlbum(msg: any): FbpFile[] {
  const files = fbpFiles(msg);
  return files.length > 1 && files.every((f) => f.type === 'image' || f.type === 'gif' || f.type === 'video') ? files : [];
}

/** Where the picture of a file can be read, best first: the copy here, then Facebook's links. A video has only its cover. */
export function pictureSources(file: FbpFile): string[] {
  const links = file.moving ? [file.previewUrl] : [file.url, file.previewUrl];
  const remote = links.filter(Boolean);
  const local = file.localPath && !file.moving ? toLocalMediaUrl(file.localPath) : '';
  return [local && !remote.length ? withCloudWaitHint(local) : local, ...remote].filter(Boolean);
}

/** The photos of a message as items of the picture viewer, one per file. `msg` may be one file of a message (oneFileOf). */
export function fbpPhotos(msg: any) {
  return fbpFiles(msg).filter((f) => !f.moving && f.type !== 'voice' && f.type !== 'file').map((f) => {
    const fileIndex = Number(msg.fbp_file_index ?? f.index);
    return {
      src: f.url || pictureSources(f)[0] || '',
      displaySrc: pictureSources(f)[0] || '',
      fallbackSrc: f.url || undefined,
      localPath: f.localPath,
      defaultName: f.localPath.replace(/.*[/\\]/, '') || f.name || `image_${msg.msg_id}${fileIndex ? `_${fileIndex + 1}` : ''}.jpg`,
      msgId: String(msg.msg_id || '') || undefined,
      fileIndex,
      threadId: String(msg.thread_id || '') || undefined,
      timestamp: Number(msg.timestamp) || undefined,
    };
  });
}

/**
 * Brings a file to this machine (the main process asks Facebook for a new link when the old one ran out) and puts it into the open
 * chat. `error` is Facebook's or the connection's reason, for the user.
 */
export async function downloadFbpFile(msg: any, index: number): Promise<{ path: string } | { error: string }> {
  const at = { accountId: String(msg?.owner_zalo_id || ''), threadId: String(msg?.thread_id || ''), msgId: String(msg?.msg_id || '') };
  if (at.msgId.startsWith('temp_')) {
    // Still being sent: Facebook has no copy yet, the file is the one on this machine
    const path = fbpFiles(msg).find((f) => f.index === index)?.localPath;
    return path ? { path } : { error: '' };
  }
  const res = await fbpIpc.downloadMedia({ ...at, index }).catch((err: any) => ({ success: false as const, error: String(err?.message || err) }));
  if (!('localPath' in res) || !res.localPath) return { error: 'error' in res ? res.error : '' };
  const isFirst = fbpFiles(msg)[0]?.index === index;
  const store = useChatStore.getState();
  store.updateMessageLocalPath(at.accountId, at.threadId, at.msgId, { [`att_${index}`]: res.localPath, ...(isFirst ? { main: res.localPath } : {}) });
  if (Number(msg.media_expired) === 1) store.setMessageMediaExpired(at.accountId, at.threadId, at.msgId, false);
  return { path: res.localPath };
}

/**
 * The message as if it held only this file: what the video player, "Sao chép ảnh" and "Lưu về máy" read. `path` = the copy that
 * was just brought here, when the message object does not know it yet; `fbp_file_index` = its place in the real message.
 */
export function oneFileOf(msg: any, file: FbpFile, path = file.localPath): any {
  return {
    ...msg,
    msg_type: file.moving ? 'video' : 'image',
    fbp_file_index: file.index,
    attachments: JSON.stringify([(extractAttachments(msg) as any[])[file.index]]),
    local_paths: JSON.stringify(path ? { main: path, att_0: path } : {}),
  };
}
