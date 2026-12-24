/**
 * agentMarkStore - messages an AI agent (MCP) sent a moment ago. The main process writes the name of the agent's connection on the
 * message (messages.sent_by_agent) once the send has answered, when the message itself may already be on screen: the row learns
 * it from `event:messageSentByAgent`, kept here. A message read from the DB later carries the name itself, so only the newest
 * marks stay.
 */
import { create } from 'zustand';

/** More than what an agent sends while a conversation stays loaded; older messages get their mark from the DB. */
export const MAX_AGENT_MARKS = 500;

export interface AgentMarkEvent {
  zaloId: string;
  threadId: string;
  msgIds: readonly string[];
  /** Name of the agent's connection. */
  agent: string;
}

interface AgentMarkState {
  /** agentMarkKey → name of the agent's connection, oldest first. */
  marks: Record<string, string>;
  apply: (event: AgentMarkEvent | null | undefined) => void;
}

/** Telegram message ids repeat from one conversation to the next: the conversation is part of the key. */
export const agentMarkKey = (accountId: string, threadId: string, msgId: string): string => `${accountId}|${threadId}|${msgId}`;

export const useAgentMarkStore = create<AgentMarkState>((set) => ({
  marks: {},
  apply: (event) => {
    if (!event?.zaloId || !event.threadId || !event.agent || !event.msgIds?.length) return;
    set((state) => {
      const entries = Object.entries({
        ...state.marks,
        ...Object.fromEntries(event.msgIds.map((id) => [agentMarkKey(event.zaloId, event.threadId, String(id)), event.agent])),
      });
      return { marks: entries.length > MAX_AGENT_MARKS ? Object.fromEntries(entries.slice(-MAX_AGENT_MARKS)) : Object.fromEntries(entries) };
    });
  },
}));
