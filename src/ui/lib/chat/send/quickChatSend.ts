/**
 * Sends a message from "Nhắn tin nhanh" (Quick message) (Ctrl+Shift+N, the "Nhắn tin" button of the profile) for every channel. Before, the popup only called ipc.zalo:
 * picking a Telegram / Facebook account was allowed, but text, 👍, photos and files all failed silently.
 *
 * Each function returns a SendResult for MessageQueue (the temp message `temp_…` shows at once, is sent again on error, and is replaced when the real message comes back),
 * the same as the composer in the chat window.
 */
import ipc from '@/lib/ipc';
import { getAdapter } from '@/lib/channels/adapters/registry';
import { extractMsgIdFromResponse, generateTempId, messageQueue, type SendResult } from '@/lib/chat/send/MessageQueue';
import { isFacebook, isFacebookPage, isTelegramUser, isZalo } from '@/lib/channels/channelHelper';
import { fbpIpc } from '@/lib/facebookPage/fbpIpc';
import DataAccessor from '@/lib/data/DataAccessor';
import { useAppStore } from '@/store/app/appStore';
import { getMessageCacheKey, useChatStore, type MessageItem } from '@/store/chat/chatStore';
import { tr } from '../../../../shared/i18n';

export interface QuickSendTarget {
  accountId: string;
  channel: string;
  threadId: string;
  threadType: number;
  /** Zalo: cookie / imei of the sending account */
  auth?: any;
}

const failed = (res: any, fallback: string): SendResult => ({
  success: false,
  uncertain: !!res?.uncertain,
  msgId: res?.messageId ? String(res.messageId) : undefined,
  error: res?.error || fallback,
});

export async function sendQuickText(target: QuickSendTarget, text: string): Promise<SendResult> {
  try {
    if (isZalo(target.channel)) {
      const res = await ipc.zalo?.sendMessage({ auth: target.auth, threadId: target.threadId, type: target.threadType, message: text });
      return { success: true, ...extractMsgIdFromResponse(res, 'zalo') };
    }
    const res: any = await getAdapter(target.channel as any).sendMessage({
      accountId: target.accountId, threadId: target.threadId, body: text, threadType: target.threadType,
    });
    if (!res?.success) return failed(res, tr('Gửi tin thất bại'));
    return { success: true, msgId: res.messageId || res.msgId ? String(res.messageId || res.msgId) : undefined };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

/** Several photos: Zalo / Facebook send them in one go (album), Telegram sends each photo one by one, as in the chat window. */
export async function sendQuickImages(target: QuickSendTarget, filePaths: string[]): Promise<SendResult> {
  try {
    if (isZalo(target.channel)) {
      const res = await ipc.zalo?.sendImages({ auth: target.auth, threadId: target.threadId, type: target.threadType, filePaths });
      return { success: true, ...extractMsgIdFromResponse(res, 'zalo') };
    }
    if (isFacebook(target.channel)) {
      const res: any = await ipc.fb?.sendAttachments({
        accountId: target.accountId, threadId: target.threadId, filePaths,
        typeChat: target.threadType === 0 ? 'user' : null,
      });
      if (!res?.success) return failed(res, tr('Gửi ảnh Facebook thất bại'));
      return { success: true, msgId: res.messageId ? String(res.messageId) : undefined };
    }
    // Telegram: ONE album for the whole batch (not a photo per message); other channels use their own batch or loop
    const batch: any = await getAdapter(target.channel as any).sendAttachments?.({
      accountId: target.accountId, threadId: target.threadId, threadType: target.threadType,
      filePaths, fileType: 'image',
    });
    if (batch) {
      if (!batch.success) return failed(batch, tr('Gửi ảnh thất bại'));
      return { success: true, msgId: batch.messageId ? String(batch.messageId) : undefined, msgIds: batch.messageIds };
    }
    const msgIds: string[] = [];
    for (const filePath of filePaths) {
      const res: any = await getAdapter(target.channel as any).sendAttachment({
        accountId: target.accountId, threadId: target.threadId, threadType: target.threadType, filePath, fileType: 'image',
      });
      if (!res?.success) return failed(res, tr('Gửi ảnh thất bại'));
      if (res.messageId) msgIds.push(String(res.messageId));
    }
    return { success: true, msgId: msgIds[msgIds.length - 1], msgIds };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

export async function sendQuickFile(target: QuickSendTarget, filePath: string): Promise<SendResult> {
  try {
    if (isZalo(target.channel)) {
      const res = await ipc.zalo?.sendFile({ auth: target.auth, threadId: target.threadId, type: target.threadType, filePath });
      return { success: true, ...extractMsgIdFromResponse(res, 'zalo') };
    }
    const res: any = await getAdapter(target.channel as any).sendAttachment({
      accountId: target.accountId, threadId: target.threadId, threadType: target.threadType, filePath, fileType: 'file',
    });
    if (!res?.success) return failed(res, tr('Gửi tệp thất bại'));
    return { success: true, msgId: res.messageId ? String(res.messageId) : undefined };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

/** Video (media of a quick message): Zalo uploads the cover photo + the video and then sends, other channels send the video file. */
export async function sendQuickVideo(target: QuickSendTarget, filePath: string): Promise<SendResult> {
  try {
    const meta: any = await ipc.file?.getVideoMeta?.({ filePath }).catch(() => null);
    const res: any = await getAdapter(target.channel as any).sendVideo({
      accountId: target.accountId, threadId: target.threadId, threadType: target.threadType, filePath,
      thumbPath: meta?.thumbPath || undefined, duration: meta?.duration || undefined,
      width: meta?.width || undefined, height: meta?.height || undefined,
      ...(isZalo(target.channel) ? { auth: target.auth } : {}),
    });
    if (!res?.success) return failed(res, tr('Gửi video thất bại'));
    return { success: true, msgId: res.messageId || res.msgId ? String(res.messageId || res.msgId) : undefined };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

export interface QuickChatMessage {
  to: QuickSendTarget;
  /** Who it is for, in words. */
  name: string;
  /** What is shown of it until the real message comes back. */
  shown: Partial<MessageItem>;
  send: () => Promise<SendResult>;
  /** Number of photos: the ones shown stay until the real ones arrive. */
  photos?: number;
}

/** What did not go out yet, by temp id: it can be sent again, also after the window was closed and opened again. */
const unsent = new Map<string, QuickChatMessage>();

/**
 * As in the composer of the chat window: the temp message `temp_…` shows at once (there too), MessageQueue sends it, and the real message
 * takes its place when it comes back. One that did not go out says so on the bubble (chat/quick/QuickChatMessages), or in a notice when the
 * small window shows it no longer.
 */
export function queueQuickChatMessage(message: QuickChatMessage): void {
  const { to, name, shown, send, photos = 0 } = message;
  const { accountId, threadId, threadType } = to;
  const tempId = generateTempId();
  useChatStore.getState().addMessage(accountId, threadId, {
    msg_id: tempId, temp_id: tempId, owner_zalo_id: accountId, thread_id: threadId, thread_type: threadType, sender_id: accountId, content: '',
    msg_type: 'text', timestamp: Date.now(), is_sent: 1, status: 'sending', send_status: 'pending', channel: to.channel as any, ...shown,
  });
  unsent.set(tempId, message);
  messageQueue.enqueue({
    tempId, zaloId: accountId, threadId, threadType, channel: to.channel as any, sendFn: send,
    onSuccess: () => {
      unsent.delete(tempId);
      useChatStore.getState().markReplied(accountId, threadId);
      if (photos > 0) {
        messageQueue.registerImageBatch(tempId, accountId, threadId, photos, () => useChatStore.getState().removeMessage(accountId, threadId, tempId));
      }
    },
    onFailed: (reason) => {
      const open = useAppStore.getState().quickChatThread;
      if (open?.zaloId === accountId && open.threadId === threadId) return;
      const failedOne = useChatStore.getState().messages[getMessageCacheKey(accountId, threadId)]?.find((msg) => msg.msg_id === tempId);
      useAppStore.getState().showNotification(failedOne?.send_status === 'timeout'
        ? tr('Chưa rõ tin nhắn cho {{name}} đã đến nơi chưa, kiểm tra trước khi gửi lại.', { name })
        : tr('Chưa gửi được tin nhắn cho {{name}}: {{reason}}', { name, reason }), 'error');
    },
  });
}

/** What is wrong with a message of ours; '' = nothing. */
export function sendProblem(msg: Pick<MessageItem, 'send_status' | 'send_error'>): string {
  if (msg.send_status === 'timeout') return tr('Chưa rõ tin này đã đến nơi chưa, kiểm tra trước khi gửi lại.');
  if (msg.send_status === 'failed') return tr('Chưa gửi được: {{reason}}', { reason: msg.send_error || tr('Lỗi không xác định') });
  return '';
}

export const canSendAgain = (tempId: string): boolean => unsent.has(tempId);

/** The one that did not go out gives way to a new one at the end of the conversation. */
export function sendQuickChatMessageAgain(tempId: string): void {
  const message = unsent.get(tempId);
  if (!message) return;
  unsent.delete(tempId);
  useChatStore.getState().removeMessage(message.to.accountId, message.to.threadId, tempId);
  queueQuickChatMessage(message);
}

/**
 * The newest messages of a conversation for the small window, new → old: those on this machine, else those of the channel. A Page is always
 * asked: in the background Deplao stores only what came in since it read the list, so there may be just the last few. What it adds shows
 * when it comes; for a chat that was read once Facebook is not asked again.
 */
export async function loadQuickChatMessages(accountId: string, threadId: string, channel: string, limit: number): Promise<any[]> {
  // Merged into the memory, not put in its place: the chat window may have this conversation open with more messages
  const show = (rows: any[]): any[] => {
    if (rows.length) useChatStore.getState().prependMessages(accountId, threadId, [...rows].reverse());
    return rows;
  };
  const res: any = await DataAccessor.getMessages({ zaloId: accountId, threadId, limit, offset: 0 });
  const stored = show(res?.messages || res?.items || []);
  const something = stored.length > 0 || !!useChatStore.getState().messages[getMessageCacheKey(accountId, threadId)]?.length;
  if (something && !isFacebookPage(channel)) return stored;
  const asked = fetchQuickChatHistory(accountId, threadId, channel, limit).then(show);
  return something ? stored : asked;
}

/**
 * History when the machine has no messages of the conversation yet (the person was just opened from a profile / found by @username): Telegram fetches it from the server, Facebook
 * through the bridge and then reads the DB again, as when a conversation is tapped in the list; a Facebook Page the same way over its
 * own line. Returns messages new → old.
 */
export async function fetchQuickChatHistory(accountId: string, threadId: string, channel: string, limit: number): Promise<any[]> {
  try {
    if (isTelegramUser(channel)) {
      const res: any = await ipc.telegramUser?.getMessages({ accountId, chatId: threadId, limit });
      return res?.success && Array.isArray(res.messages) ? res.messages : [];
    }
    if (isFacebook(channel)) {
      const bridgeRes: any = await ipc.fb?.fetchOlderMessages({ accountId, threadId });
      const fbRes: any = bridgeRes?.success || bridgeRes?.code === 'E2EE' || bridgeRes?.source === 'graphql'
        ? bridgeRes
        : await ipc.fb?.fetchThreadMessages({ accountId, threadId, limit });
      if (!fbRes?.success) return [];
      const again: any = await DataAccessor.getMessages({ zaloId: accountId, threadId, limit });
      return again?.messages || again?.items || [];
    }
    if (isFacebookPage(channel)) {
      const page = await fbpIpc.openThread({ accountId, threadId });
      if (!('inserted' in page) || !page.inserted) return [];
      const again: any = await DataAccessor.getMessages({ zaloId: accountId, threadId, limit });
      return again?.messages || again?.items || [];
    }
  } catch {
    // If it cannot be fetched, leave it empty: sending the first message still works
  }
  return [];
}

/** The "Đến:" (To:) box searches the platform further: Zalo by phone number, Telegram by @username. */
export function recipientLookupKind(channel: string, query: string): 'zalo_phone' | 'telegram_username' | null {
  const value = query.trim().replace(/\s/g, '');
  if (isZalo(channel) && /^(\+84|0)\d{8,10}$/.test(value)) return 'zalo_phone';
  if (isTelegramUser(channel) && /^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(value)) return 'telegram_username';
  return null;
}
