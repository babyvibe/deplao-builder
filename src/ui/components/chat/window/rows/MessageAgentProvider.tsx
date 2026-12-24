/**
 * Gives the send times drawn inside one message the AI agent (MCP connection) that sent it: "AI gửi" before the time (MessageTime).
 * The name is on the message row; for a message sent a moment ago it comes with an event after the row was drawn, so this reads
 * the live marks itself (rows are memoized, MessageRowItem).
 */
import React from 'react';
import { agentMarkKey, useAgentMarkStore } from '@/store/chat/agentMarkStore';
import { MessageAgentContext } from '../../messages/MessageTime';

export function MessageAgentProvider({ msg, isSent, accountId, children }: {
  msg: { msg_id?: unknown; owner_zalo_id?: unknown; thread_id?: unknown; sent_by_agent?: string | null };
  isSent: boolean;
  /** The open account, for a row without its own account id. */
  accountId: string;
  children: React.ReactNode;
}) {
  const key = isSent ? agentMarkKey(String(msg.owner_zalo_id || accountId), String(msg.thread_id || ''), String(msg.msg_id || '')) : '';
  const live = useAgentMarkStore((s) => (key ? s.marks[key] : undefined));
  return <MessageAgentContext.Provider value={(isSent && (msg.sent_by_agent || live)) || ''}>{children}</MessageAgentContext.Provider>;
}
