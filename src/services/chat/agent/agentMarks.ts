/**
 * agentMarks.ts: which messages an AI agent sent through the MCP server ("AI gửi" next to the send time). The name of the agent's
 * connection is kept on the message itself (messages.sent_by_agent), so the chat, the employees' machines and the API read it with
 * the message.
 *
 * Most channels have stored the message by the time the send answers. A Zalo message is stored when it comes back over the socket,
 * a moment before or after that answer: an id with no stored message yet waits here, and EventBroadcaster applies its mark right
 * after saving the message.
 */
import DatabaseService from '../../database/DatabaseService';
import EventBroadcaster from '../../event/EventBroadcaster';

/** A message that has not come back after this long is not coming (Zalo answers within a few seconds). */
const WAIT_MS = 2 * 60_000;
const MAX_WAITING = 200;
const MAX_NAME_CHARS = 100;

export interface AgentMessages {
    accountId: string;
    threadId: string;
    msgIds: string[];
    /** Name of the agent's connection. */
    agent: string;
}

const waiting = new Map<string, { agent: string; until: number }>();

const keyOf = (accountId: string, msgId: string): string => `${accountId}:${msgId}`;

function forgetOld(now: number): void {
    for (const [key, entry] of waiting) if (entry.until <= now) waiting.delete(key);
    // A Map keeps insertion order: the oldest go first
    for (const key of waiting.keys()) {
        if (waiting.size <= MAX_WAITING) break;
        waiting.delete(key);
    }
}

/** Marks what an agent just sent and tells every window (Boss UI, employees through the relay). Returns the ids it marked. */
export function markAgentMessages(input: AgentMessages, now: number = Date.now()): string[] {
    const accountId = String(input.accountId || '').trim();
    const threadId = String(input.threadId || '').trim();
    const agent = String(input.agent || '').trim().slice(0, MAX_NAME_CHARS);
    const msgIds = [...new Set((input.msgIds || []).map(id => String(id ?? '').trim()).filter(Boolean))];
    if (!accountId || !threadId || !agent || msgIds.length === 0) return [];

    const missing = DatabaseService.getInstance().markMessagesSentByAgent(accountId, threadId, msgIds, agent);
    for (const msgId of missing) waiting.set(keyOf(accountId, msgId), { agent, until: now + WAIT_MS });
    forgetOld(now);
    EventBroadcaster.emit('event:messageSentByAgent', { zaloId: accountId, threadId, msgIds, agent });
    return msgIds;
}

/** One of my own messages was just stored: an id that was waiting gets its mark now. The windows already know it (the event above). */
export function applyWaitingAgentMark(accountId: string, threadId: string, msgId: string, now: number = Date.now()): boolean {
    if (waiting.size === 0) return false;
    const key = keyOf(String(accountId || ''), String(msgId || ''));
    const entry = waiting.get(key);
    if (!entry) return false;
    waiting.delete(key);
    if (entry.until <= now) return false;
    return DatabaseService.getInstance().markMessagesSentByAgent(accountId, threadId, [String(msgId)], entry.agent).length === 0;
}

/** Test: forget everything that waits. */
export function resetAgentMarksForTests(): void {
    waiting.clear();
}
