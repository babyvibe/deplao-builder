/**
 * Sends a text to a conversation without going through the text box: a command picked from a bot's list, a button of a Messenger
 * Page message. Same path as the composer: a temporary "đang gửi" (sending) message shows at once, the send queue retries, and the
 * platform's copy replaces the temporary message. Not for Zalo, whose messages need the account's auth.
 * Tested in src/__tests__/chat/composer/sendTextNow.test.ts.
 */
import * as channelIpc from '@/lib/channels/channelIpc';
import { generateTempId, messageQueue } from '@/lib/chat/send/MessageQueue';
import { useChatStore } from '@/store/chat/chatStore';
import type { Channel } from '../../../../configs/channels/channelConfig';
import { tr } from '../../../../shared/i18n';

export interface TextNow {
  channel: Exclude<Channel, 'zalo'>;
  accountId: string;
  threadId: string;
  threadType?: number;
  text: string;
  /** The message being answered, as the composer builds it (JSON). */
  quote?: string | null;
}

/** false = nothing to send. */
export function sendTextNow(input: TextNow): boolean {
  const { channel, accountId, threadId, quote } = input;
  const text = String(input.text || '').trim();
  if (!text || !accountId || !threadId) return false;
  const threadType = Number(input.threadType) === 1 ? 1 : 0;
  const tempId = generateTempId();
  useChatStore.getState().addMessage(accountId, threadId, {
    msg_id: tempId, owner_zalo_id: accountId, thread_id: threadId,
    thread_type: threadType, sender_id: accountId, content: text,
    msg_type: 'text', timestamp: Date.now(), is_sent: 1, status: 'sending', channel,
    send_status: 'pending', temp_id: tempId, media_type: 'text',
    ...(quote ? { quote_data: quote } : {}),
  } as any);
  messageQueue.enqueue({
    tempId,
    zaloId: accountId,
    threadId,
    threadType,
    channel,
    sendFn: async () => {
      try {
        const res: any = await channelIpc.sendMessage(channel, { accountId, threadId, body: text, threadType, ...(quote ? { quote } : {}) });
        if (!res?.success) {
          return { success: false, uncertain: !!res?.uncertain, msgId: res?.messageId, error: res?.error || tr('Gửi tin nhắn thất bại') };
        }
        return { success: true, msgId: res?.messageId };
      } catch (err: any) {
        return { success: false, error: err?.message || String(err) };
      }
    },
    onSuccess: () => useChatStore.getState().markReplied(accountId, threadId),
  });
  return true;
}
