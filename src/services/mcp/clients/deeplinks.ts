/**
 * deeplinks.ts: which install links the app hands to the operating system (docs/mcp/plan.md C2).
 *
 * The page builds an install link with the real token (src/shared/mcp/clientCatalog.ts, `deeplink(ctx)`) and asks the main
 * process to open it (mcp:clients:openLink). Opening a link runs whatever program the operating system has for its scheme, so
 * the main process opens nothing but the install links of the agents below: each agent has its own fixed beginning (scheme and
 * path), anything else is refused. The link carries the token: callers never log it and never put it in an error.
 */

/** The longest link accepted. A real one is a few hundred characters. */
export const MCP_DEEPLINK_MAX_LENGTH = 8 * 1024;

/**
 * Agent id (the catalog id) to the fixed beginning of its install links: scheme, path and the "?" that starts the query.
 * The Insiders build of VS Code has its own scheme and the same path (the catalog builds both).
 */
const PREFIXES: ReadonlyMap<string, readonly string[]> = new Map([
    ['cursor', ['cursor://anysphere.cursor-deeplink/mcp/install?']],
    ['vscode', ['vscode:mcp/install?', 'vscode-insiders:mcp/install?']],
    ['lm-studio', ['lmstudio://add_mcp?']],
]);

/**
 * What may follow the beginning: what encodeURIComponent leaves alone (letters, digits, - _ . ! ~ * ' ( )), its %XX escapes
 * and the & = + that separate query values. No space, no control character, no double quote or backtick, no raw / : @ ? #
 * (those come as %XX in a link the catalog built), so nothing can end the quoting of a program's command line or smuggle in a
 * second address.
 */
const TAIL = /^[A-Za-z0-9\-._~!*'()%&=+]+$/;
const BAD_ESCAPE = /%(?![0-9A-Fa-f]{2})/;

/** Agent ids that have install links (the ones isAllowedMcpDeeplink can say yes for). */
export function mcpDeeplinkAgentIds(): string[] {
    return [...PREFIXES.keys()];
}

/** true when `link` is an install link of the agent `agentId`: its own scheme and fixed beginning, a clean query after it. */
export function isAllowedMcpDeeplink(agentId: string, link: string): boolean {
    if (typeof agentId !== 'string' || typeof link !== 'string') return false;
    if (link.length === 0 || link.length > MCP_DEEPLINK_MAX_LENGTH) return false;
    const prefixes = PREFIXES.get(agentId);
    if (!prefixes) return false;
    const prefix = prefixes.find(p => link.startsWith(p));
    if (!prefix) return false;
    const tail = link.slice(prefix.length);
    return TAIL.test(tail) && !BAD_ESCAPE.test(tail);
}
