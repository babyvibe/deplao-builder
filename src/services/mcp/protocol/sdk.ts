/**
 * sdk.ts: lazy loader of the official MCP SDK (@modelcontextprotocol/server 2.x), docs/mcp/design.md §4 and §9.
 *
 * The SDK costs ~230 ms and ~19 MB the first time it loads, so nothing imports it at startup: McpProtocol calls
 * loadSdk() when the first /mcp request arrives (and never when MCP is switched off). Everything else in
 * src/services/mcp only uses `import type` from the package, which compiles to nothing.
 */
export type McpSdk = typeof import('@modelcontextprotocol/server');

let cached: McpSdk | null = null;

export function loadSdk(): McpSdk {
    if (!cached) cached = require('@modelcontextprotocol/server') as McpSdk;
    return cached;
}

/** True once the SDK has been required (tests assert that startup and rejected requests never load it). */
export function isSdkLoaded(): boolean {
    return cached !== null;
}

/**
 * A "validator" that accepts everything. Deplao validates tool arguments itself (zod, in McpToolRegistry) so that a bad
 * call still reaches the registry, is audited, and comes back as `isError: true` with the list of bad fields. The SDK
 * would otherwise answer a bad call with its own text before our code runs. Also used for elicitation, which Deplao
 * never does.
 */
export const PASSTHROUGH_VALIDATOR = {
    getValidator: () => (input: unknown) => ({ valid: true as const, data: input, errorMessage: undefined }),
};

/** A standard schema the SDK can advertise (tools/list, prompts/list) from plain JSON Schema, without validating. */
export function passthroughSchema(sdk: McpSdk, jsonSchema: Record<string, unknown>): any {
    return sdk.fromJsonSchema(jsonSchema as any, PASSTHROUGH_VALIDATOR as any);
}
