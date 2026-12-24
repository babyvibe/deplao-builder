/**
 * The conversation behind a row of the AI agents' log: what the agent said there (one line) and the click that opens it. The text
 * comes with the row from the chat itself (services/mcp/audit/logChats), the log does not keep it.
 */
import { openConversation } from '@/lib/chat/conversations/openConversation';
import { jumpToMessage } from '@/lib/chat/messages/jumpToMessage';
import { messageRowPreview } from '@/lib/chat/messages/starredMessages';
import type { McpToolCallLog } from '../../../shared/mcp/types';
import { tr } from '../../../shared/i18n';

/** The message on one line; a picture or a file starts with its kind mark, which PreviewText draws as a line icon. */
export function sentPreview(log: McpToolCallLog): string {
  const message = log.chat?.message;
  if (!message) return '';
  const { kind, text } = messageRowPreview(message);
  if (kind === 'image') return text === '[Hình ảnh]' ? tr('🖼️ Hình ảnh') : `🖼️ ${text}`;
  if (kind === 'video') return '🎬 Video';
  if (kind === 'file') return `📎 ${text}`;
  return text;
}

/** Opens the conversation like a click in the conversation list, then jumps to the message the agent sent. */
export function openLogChat(log: McpToolCallLog, accountId: string): void {
  if (!log.threadId) return;
  openConversation({
    accountId,
    threadId: log.threadId,
    threadType: log.chat?.isGroup ? 1 : 0,
    info: { display_name: log.chat?.name || undefined },
  });
  if (log.messageId) jumpToMessage({ accountId, threadId: log.threadId, messageId: log.messageId });
}
