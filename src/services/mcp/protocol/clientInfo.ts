/**
 * clientInfo.ts: which AI agent is calling (docs/mcp/design.md §5.1, "last client" shown in the UI).
 *
 * Stateless serving sees the agent's name once per conversation, so it has to be read from the body of the request:
 *  - 2025 era: the `initialize` request carries params.clientInfo and params.protocolVersion;
 *  - 2026-07-28 era: every request carries them in params._meta under the io.modelcontextprotocol/* envelope keys.
 * Any other call only has the User-Agent header. Nothing here executes or trusts the values: they are labels for people.
 */
import type { McpLastClient } from '../../../shared/mcp/types';

/** Same strings as CLIENT_INFO_META_KEY / PROTOCOL_VERSION_META_KEY of the SDK (asserted equal in sdk.test.ts). */
export const CLIENT_INFO_META_KEY = 'io.modelcontextprotocol/clientInfo';
export const PROTOCOL_VERSION_META_KEY = 'io.modelcontextprotocol/protocolVersion';

const NAME_MAX = 80;
const VERSION_MAX = 40;
const USER_AGENT_MAX = 200;
const PROTOCOL_MAX = 20;

function clean(value: unknown, max: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    // Control characters out (log lines, UI), then trim and cut.
    const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, max) : undefined;
}

function isObject(value: unknown): value is Record<string, any> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function fromMessage(message: unknown): Partial<McpLastClient> | null {
    if (!isObject(message) || !isObject(message.params)) return null;
    const params = message.params;
    if (message.method === 'initialize') {
        const info = isObject(params.clientInfo) ? params.clientInfo : {};
        return pick(info.name, info.version, params.protocolVersion);
    }
    const meta = params._meta;
    if (isObject(meta) && isObject(meta[CLIENT_INFO_META_KEY])) {
        const info = meta[CLIENT_INFO_META_KEY];
        return pick(info.name, info.version, meta[PROTOCOL_VERSION_META_KEY]);
    }
    return null;
}

function pick(name: unknown, version: unknown, protocolVersion: unknown): Partial<McpLastClient> {
    const out: Partial<McpLastClient> = {};
    const n = clean(name, NAME_MAX);
    const v = clean(version, VERSION_MAX);
    const p = clean(protocolVersion, PROTOCOL_MAX);
    if (n) out.name = n;
    if (v) out.version = v;
    if (p) out.protocolVersion = p;
    return out;
}

/** Client identity from a parsed JSON-RPC body (one message or a batch) plus the User-Agent header. */
export function peekClient(body: unknown, userAgent: unknown): Partial<McpLastClient> {
    let found: Partial<McpLastClient> | null = null;
    const messages = Array.isArray(body) ? body : [body];
    for (const message of messages) {
        found = fromMessage(message);
        if (found && (found.name || found.version)) break;
    }
    const ua = clean(userAgent, USER_AGENT_MAX);
    return { ...(found || {}), ...(ua ? { userAgent: ua } : {}) };
}
