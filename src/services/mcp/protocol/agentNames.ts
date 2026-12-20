/**
 * agentNames.ts: which agent made one call, for its row in the call log.
 *
 * A 2025-era agent says its name only in `initialize`; its later calls carry just the User-Agent header. So the name is
 * learned per (connection, User-Agent) when a request carries it, and looked up for the calls that do not. After a restart
 * the book is empty: the connection's last recorded agent still names a call whose User-Agent matches it.
 * Two agents with the same User-Agent on one connection cannot be told apart; the one that named itself last wins.
 */
import type { McpLastClient } from '../../../shared/mcp/types';

const MAX_CONNECTIONS = 200;
const MAX_AGENTS_PER_CONNECTION = 8;

export class AgentNameBook {
    /** connection id → (User-Agent or '' → agent name), oldest first in both maps. */
    private readonly book = new Map<string, Map<string, string>>();

    /** Agent name for this call, or null when nobody can tell. */
    resolve(connectionId: string, client: Partial<McpLastClient> | undefined, lastClient?: McpLastClient | null): string | null {
        const ua = client?.userAgent || '';
        const named = client?.name;
        if (named) {
            this.learn(connectionId, ua, named);
            return named;
        }
        const learned = this.book.get(connectionId)?.get(ua);
        if (learned) return learned;
        if (lastClient?.name && (!lastClient.userAgent || !ua || lastClient.userAgent === ua)) return lastClient.name;
        return null;
    }

    private learn(connectionId: string, ua: string, name: string): void {
        let agents = this.book.get(connectionId);
        if (agents) {
            this.book.delete(connectionId);
        } else {
            agents = new Map();
        }
        this.book.set(connectionId, agents);
        agents.delete(ua);
        agents.set(ua, name);
        while (agents.size > MAX_AGENTS_PER_CONNECTION) agents.delete(agents.keys().next().value as string);
        while (this.book.size > MAX_CONNECTIONS) this.book.delete(this.book.keys().next().value as string);
    }
}
