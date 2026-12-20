/**
 * "Mở hội thoại ↗" on an approval card: opens the conversation the message would go to, the same way a click in the
 * conversation list does (lib/chat/conversations/openConversation: switches account and page, loads the messages, marks it
 * as read). The card stays on screen, so the person can read the conversation and then press Gửi.
 */
import { useAccountStore } from '@/store/accounts/accountStore';
import { openConversation } from '@/lib/chat/conversations/openConversation';
import type { McpApprovalView } from '../../../../shared/mcp/types';
import { threadTypeOf } from './approvalModel';

export function openApprovalThread(view: McpApprovalView): void {
  // Facebook accounts may be named by their facebook_id; the chat view keys everything by the account's own id.
  const account = useAccountStore.getState().accounts.find((a) => a.zalo_id === view.accountId || a.facebook_id === view.accountId);
  openConversation({
    accountId: account?.zalo_id || view.accountId,
    threadId: view.threadId,
    threadType: threadTypeOf(view),
    info: {
      display_name: view.threadName || undefined,
      avatar_url: view.threadAvatar || undefined,
      channel: view.channel || undefined,
    },
  });
}
