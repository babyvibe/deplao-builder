/**
 * WhatsApp media in the chat window: messages keep only a media key, so the main process downloads the file on request
 * (old history media is never fetched by itself). When WhatsApp's server no longer has the file, main asks the phone to
 * upload it again and answers MEDIA_RETRY_PENDING: the file arrives later through event:localPath, which updates the store.
 */
import { waIpc } from '@/lib/whatsapp/waIpc';
import { useChatStore } from '@/store/chat/chatStore';

/** local_paths key of a WhatsApp media message (the keys the main-process download writes). */
export function waLocalPathKey(msgType: unknown): string {
  const t = String(msgType || '');
  if (t === 'video' || t === 'gif') return 'video';
  if (t === 'voice' || t === 'audio') return 'voice';
  if (t === 'image' || t === 'sticker') return 'main';
  return 'file';
}

export type WaMediaDownload =
  | { localPaths: Record<string, string> }
  /** The phone was asked to upload the file again: wait for event:localPath. */
  | { pending: true }
  | null;

/**
 * Downloads the media of a stored WhatsApp message and puts the path into the chat store. Media marked expired asks the phone
 * once more (`retry`). null = failed (no file, no phone request running).
 */
export async function downloadWaMessageFile(msg: any): Promise<WaMediaDownload> {
  const accountId = String(msg?.owner_zalo_id || '');
  const threadId = String(msg?.thread_id || '');
  const msgId = String(msg?.msg_id || '');
  if (!accountId || !threadId || !msgId) return null;
  const expired = Number(msg?.media_expired) === 1;
  try {
    const res: any = await waIpc.downloadMedia({ accountId, threadId, msgId, ...(expired ? { retry: true } : {}) });
    const file = res?.success ? String(res.localPath || res.path || '') : '';
    if (file) {
      const localPaths = { [waLocalPathKey(msg?.msg_type)]: file };
      useChatStore.getState().updateMessageLocalPath(accountId, threadId, msgId, localPaths);
      return { localPaths };
    }
    return res?.code === 'MEDIA_RETRY_PENDING' ? { pending: true } : null;
  } catch {
    return null;
  }
}
