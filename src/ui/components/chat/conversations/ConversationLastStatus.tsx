/**
 * Bottom-right status indicator for a conversation row: ✓/✓✓ receipt ticks on channels with live
 * read receipts, or the replied arrow fallback on other channels / My Documents.
 */
import React from 'react';
import { useChatStore } from '@/store/chat/chatStore';
import { StatusTicks } from '@/components/chat/messages/MessageTime';
import { conversationListStatus } from '@/lib/chat/messages/messageStatus';

export interface ConversationLastStatusProps {
  accountId: string;
  contactId: string;
  channel?: string | null;
  peerType?: string | null;
  isReplied?: number | null;
  lastOutgoing?: string | null;
  peerDeliveredTs?: number | null;
  peerReadTs?: number | null;
  peerReadMaxId?: number | null;
}

const ConversationLastStatus = React.memo(function ConversationLastStatus({
  accountId,
  contactId,
  channel,
  peerType,
  isReplied,
  lastOutgoing,
  peerDeliveredTs,
  peerReadTs,
  peerReadMaxId,
}: ConversationLastStatusProps) {
  const live = useChatStore((s) => s.peerReceipts[`${accountId}_${contactId}`]);
  const status = conversationListStatus(
    {
      channel,
      telegram_peer_type: peerType,
      is_replied: isReplied,
      last_outgoing: lastOutgoing,
      peer_delivered_ts: peerDeliveredTs,
      peer_read_ts: peerReadTs,
      peer_read_max_id: peerReadMaxId,
    },
    live,
  );

  if (status) {
    return <StatusTicks status={status} className="text-muted-foreground" />;
  }
  if (isReplied === 1) {
    return (
      <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-blue-400">
        <polyline points="9 17 4 12 9 7"></polyline>
        <path d="M20 18v-2a4 4 0 0 0-4-4H4"></path>
      </svg>
    );
  }
  return null;
});

export default ConversationLastStatus;
