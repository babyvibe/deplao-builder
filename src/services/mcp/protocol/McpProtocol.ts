/**
 * McpProtocol.ts: serves MCP on one web Request, for both protocol eras (docs/mcp/design.md §4).
 *
 * Built on the official SDK's createMcpHandler(): it classifies every POST by itself.
 *  - 2026-07-28 era (no sessions: server/discover, per-request _meta envelope): served by the SDK's per-request
 *    transport. A JSON response normally; the SDK upgrades to SSE only when a tool sends progress (responseMode 'auto').
 *  - 2025 era (initialize handshake): legacy: 'stateless'. The SDK answers each request with a fresh server instance over
 *    a stateless Streamable HTTP transport (no Mcp-Session-Id; replies are SSE frames, so the client must accept both
 *    application/json and text/event-stream, as the spec requires). GET / DELETE never reach it: McpPlatform allows POST only.
 *
 * Per request the factory builds a new McpServer whose tools are exactly the ones this connection may see, so a hidden
 * tool is not registered at all and answers "not found" like any unknown tool. Tools are registered with plain JSON Schema
 * and a pass-through validator: argument validation, audit and error wording live in the registry (tools/registry.ts).
 *
 * The handler does no authentication, Host or Origin checks. McpPlatform has already done them (http/guard.ts) and hands
 * the verified connection over in `authInfo.extra.deplao`.
 */
import type { McpHttpHandler, McpRequestContext, McpServer } from '@modelcontextprotocol/server';
import type {
    McpAuditEntry, McpAuditSink, McpCallContext, McpPromptDescriptor, McpPromptProvider, McpRequestAuth,
    McpToolDescriptor, McpToolProvider, McpToolResult,
} from '../contracts';
import type { McpLastClient } from '../../../shared/mcp/types';
import Logger from '../../../utils/Logger';
import { buildInstructions } from './instructions';
import { loadSdk, passthroughSchema, PASSTHROUGH_VALIDATOR, type McpSdk } from './sdk';

export const MCP_SERVER_NAME = 'deplao';
export const MCP_SERVER_TITLE = 'Deplao';
export const MCP_WEBSITE_URL = 'https://deplaoapp.com';
const SERVER_DESCRIPTION = 'Deplao desktop app: customer chats from Zalo, Telegram, Facebook, Facebook Pages, WhatsApp and Instagram, with CRM and tasks.';
/** Open `subscriptions/listen` streams (2026-07-28 era) one process will hold. Deplao has nothing to push, so this is small. */
const MAX_SUBSCRIPTIONS = 64;

/** Everything about one verified HTTP request that the factory and the tool callbacks need. */
export interface McpRequestScope {
    auth: McpRequestAuth;
    requestId: string;
    ip: string;
    client: Partial<McpLastClient>;
    /** Agent name for the call log (protocol/agentNames.ts); null when unknown. */
    agentName?: string | null;
    /** Aborted when the HTTP client goes away. */
    signal: AbortSignal;
}

export interface McpProtocolDeps {
    tools: McpToolProvider;
    prompts?: McpPromptProvider;
    audit: McpAuditSink;
    appVersion: () => string;
    /** Same bound as McpPlatform's body reader (the SDK re-checks it when it reads a body itself). */
    maxBodyBytes: number;
    now?: () => number;
}

interface RegistrationTarget {
    registerTool(name: string, config: Record<string, unknown>, cb: (args: unknown, ctx: any) => unknown): unknown;
    registerPrompt(name: string, config: Record<string, unknown>, cb: (...a: any[]) => unknown): unknown;
}

const sdkLogger = {
    debug: (...args: unknown[]) => Logger.debug('[MCP]', ...args),
    warn: (...args: unknown[]) => Logger.warn('[MCP]', ...args),
};

export class McpProtocol {
    private handler: McpHttpHandler | null = null;
    private readonly now: () => number;

    constructor(private readonly deps: McpProtocolDeps) {
        this.now = deps.now || (() => Date.now());
    }

    /** Serves one POST. `parsedBody` is the JSON McpPlatform already parsed (saves the SDK a second parse of a big body). */
    async handle(request: Request, scope: McpRequestScope, parsedBody?: unknown): Promise<Response> {
        const handler = this.getHandler();
        return handler.fetch(request, {
            // The SDK only passes this through. The token itself never goes in: it was verified and dropped by the guard.
            authInfo: { token: 'verified', clientId: scope.auth.connection.id, scopes: [], extra: { deplao: scope } },
            ...(parsedBody !== undefined ? { parsedBody } : {}),
        });
    }

    /** Aborts exchanges still in flight (listener shutdown). */
    async close(): Promise<void> {
        const handler = this.handler;
        this.handler = null;
        if (handler) await handler.close().catch(() => undefined);
    }

    private getHandler(): McpHttpHandler {
        if (this.handler) return this.handler;
        const sdk = loadSdk();
        this.handler = sdk.createMcpHandler(ctx => this.createServer(sdk, ctx), {
            legacy: 'stateless',
            responseMode: 'auto',
            maxRequestBodySize: this.deps.maxBodyBytes,
            maxSubscriptions: MAX_SUBSCRIPTIONS,
            onerror: error => Logger.warn(`[MCP] ${error.message}`),
            logger: sdkLogger,
        });
        return this.handler;
    }

    private createServer(sdk: McpSdk, ctx: McpRequestContext): McpServer {
        const scope = ctx.authInfo?.extra?.deplao as McpRequestScope | undefined;
        if (!scope) throw new Error('MCP request without a verified connection');

        const tools = this.deps.tools.list(scope.auth);
        const prompts = this.deps.prompts ? this.deps.prompts.list(scope.auth) : [];
        // Declared up front so the SDK answers tools/list even with no tool, and never advertises list_changed (stateless).
        const capabilities: Record<string, unknown> = { tools: { listChanged: false } };
        if (prompts.length > 0) capabilities.prompts = { listChanged: false };

        const server = new sdk.McpServer(
            {
                name: MCP_SERVER_NAME,
                title: MCP_SERVER_TITLE,
                version: this.deps.appVersion(),
                websiteUrl: MCP_WEBSITE_URL,
                description: SERVER_DESCRIPTION,
            },
            {
                instructions: buildInstructions(scope.auth, tools.map(t => t.name)),
                capabilities: capabilities as any,
                jsonSchemaValidator: PASSTHROUGH_VALIDATOR as any,
                logger: sdkLogger,
            },
        );
        const target = server as unknown as RegistrationTarget;
        for (const tool of tools) this.registerTool(sdk, target, tool, scope);
        for (const prompt of prompts) this.registerPrompt(sdk, target, prompt, scope);
        return server;
    }

    private registerTool(sdk: McpSdk, target: RegistrationTarget, tool: McpToolDescriptor, scope: McpRequestScope): void {
        target.registerTool(tool.name, {
            title: tool.title,
            description: tool.description,
            inputSchema: passthroughSchema(sdk, tool.inputSchema),
            ...(tool.outputSchema ? { outputSchema: passthroughSchema(sdk, tool.outputSchema) } : {}),
            annotations: tool.annotations,
        }, (args, sdkCtx) => this.runTool(tool.name, args, sdkCtx, scope));
    }

    private async runTool(name: string, args: unknown, sdkCtx: any, scope: McpRequestScope): Promise<Record<string, unknown>> {
        const started = this.now();
        const signals: AbortSignal[] = [scope.signal];
        if (sdkCtx?.mcpReq?.signal) signals.push(sdkCtx.mcpReq.signal);
        const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];

        const progressToken = sdkCtx?.mcpReq?._meta?.progressToken;
        const progress: McpCallContext['progress'] = (value, total, message) => {
            // No progressToken = the client did not ask for progress. A failed notification never fails the tool.
            if (progressToken === undefined || progressToken === null || typeof sdkCtx?.mcpReq?.notify !== 'function') return;
            try {
                Promise.resolve(sdkCtx.mcpReq.notify({
                    method: 'notifications/progress',
                    params: {
                        progressToken, progress: value,
                        ...(total !== undefined ? { total } : {}),
                        ...(message ? { message } : {}),
                    },
                })).catch(() => undefined);
            } catch { /* ignore */ }
        };

        const callContext: McpCallContext = {
            auth: scope.auth, requestId: scope.requestId, signal, progress, client: scope.client,
        };

        let result: McpToolResult | null;
        try {
            result = await this.deps.tools.call(name, args, callContext);
        } catch (err) {
            // McpToolProvider promises never to throw; a provider that does is a bug, and still must not leak internals.
            Logger.error(`[MCP] tool provider threw for ${name}: ${err instanceof Error ? err.message : String(err)}`);
            result = {
                content: [{ type: 'text', text: 'Error INTERNAL_ERROR: Unexpected error inside Deplao. Do not retry more than once, and tell the user.' }],
                isError: true,
                audit: { outcome: 'error', errorCode: 'INTERNAL_ERROR' },
            };
        }

        if (!result) {
            // Hidden or removed between tools/list and tools/call: the same words the SDK uses for an unknown tool.
            return { content: [{ type: 'text', text: `Tool ${name} not found` }], isError: true };
        }

        const failed = result.isError === true;
        const entry: McpAuditEntry = {
            at: started,
            connectionId: scope.auth.connection.id,
            tool: name,
            accountId: result.audit?.accountId ?? null,
            threadId: result.audit?.threadId ?? null,
            outcome: result.audit?.outcome ?? (failed ? 'error' : 'ok'),
            errorCode: result.audit?.errorCode ?? (failed ? 'ERROR' : null),
            tookMs: Math.max(0, this.now() - started),
            clientName: scope.agentName ?? null,
            messageId: result.audit?.messageId ?? null,
            approvalId: result.audit?.approvalId ?? null,
        };
        try { this.deps.audit.record(entry); } catch { /* the sink must not throw; a log problem never breaks a call */ }

        // `audit` is internal.
        const { audit: _audit, ...wire } = result;
        return wire as Record<string, unknown>;
    }

    private registerPrompt(sdk: McpSdk, target: RegistrationTarget, prompt: McpPromptDescriptor, scope: McpRequestScope): void {
        const provider = this.deps.prompts;
        if (!provider) return;
        const properties: Record<string, unknown> = {};
        const required: string[] = [];
        for (const arg of prompt.arguments) {
            properties[arg.name] = { type: 'string', ...(arg.description ? { description: arg.description } : {}) };
            if (arg.required) required.push(arg.name);
        }
        const run = async (rawArgs: unknown, sdkCtx: any) => {
            const args: Record<string, string> = {};
            const given = rawArgs && typeof rawArgs === 'object' ? rawArgs as Record<string, unknown> : {};
            for (const arg of prompt.arguments) {
                const value = given[arg.name];
                if (typeof value === 'string') args[arg.name] = value;
                else if (value !== undefined && value !== null) args[arg.name] = String(value);
                if (arg.required && !args[arg.name]) {
                    throw new (loadSdk().ProtocolError)(loadSdk().ProtocolErrorCode.InvalidParams, `Missing required argument: ${arg.name}`);
                }
            }
            const signal = sdkCtx?.mcpReq?.signal ? AbortSignal.any([scope.signal, sdkCtx.mcpReq.signal]) : scope.signal;
            const callContext: McpCallContext = {
                auth: scope.auth, requestId: scope.requestId, signal, progress: () => undefined, client: scope.client,
            };
            const result = await provider.get(prompt.name, args, callContext);
            if (!result) {
                throw new (loadSdk().ProtocolError)(loadSdk().ProtocolErrorCode.InvalidParams, `Prompt ${prompt.name} not found`);
            }
            return { ...(result.description ? { description: result.description } : {}), messages: result.messages };
        };
        const config: Record<string, unknown> = { title: prompt.title, description: prompt.description };
        if (prompt.arguments.length > 0) {
            config.argsSchema = passthroughSchema(sdk, { type: 'object', properties, ...(required.length > 0 ? { required } : {}) });
            target.registerPrompt(prompt.name, config, (args: unknown, sdkCtx: any) => run(args, sdkCtx));
        } else {
            target.registerPrompt(prompt.name, config, (sdkCtx: any) => run({}, sdkCtx));
        }
    }
}
