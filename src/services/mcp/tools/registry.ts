/**
 * registry.ts: the list of MCP tools, who sees which one, and how one call runs (docs/mcp/design.md §3, tools.md §1-2).
 *
 * Visibility is decided here and nowhere else:
 *  - toolset: 'general' always, any other toolset only when the connection switched it on;
 *  - access: read always, draft with sendMode draft | ask | direct, send with ask | direct, chat_manage with the
 *    write.chat_manage switch, write with the write switch of the tool's own toolset (contacts | erp | workflow),
 *    run (workflow toolset only) with the workflow write switch in any send mode (every mode but "Gửi ngay" shows an
 *    approval card first), create with the drafts switch of its toolset (workflow_drafts, campaign_drafts);
 *  - scopes: the connection's principal must hold every scope the tool declares (or 'admin').
 * A hidden tool answers exactly like a tool that does not exist (call() returns null), so an agent cannot probe for them.
 *
 * call() never throws: bad arguments, API errors, timeouts and crashes all come back as `isError: true` results with one
 * line of guidance (tools/errors.ts). The registry also reports the facts the audit log needs (account, thread, outcome).
 */
import { isApiScope, type Principal } from '../../api/types';
import { MCP_TOOLSETS } from '../../../shared/mcp/types';
import Logger from '../../../utils/Logger';
import type {
    ApiCaller, McpCallContext, McpRequestAuth, McpToolAccess, McpToolDescriptor, McpToolProvider, McpToolResult,
} from '../contracts';
import { InProcessApiCaller } from './apiCaller';
import type { McpTool, McpToolContext } from './defineTool';
import { McpToolError, describeValidationIssues, errorResult, explainError } from './errors';

export const MCP_TOOL_NAME_RE = /^[a-z0-9_]{1,32}$/;
const ACCESS_LEVELS: readonly McpToolAccess[] = ['read', 'draft', 'send', 'chat_manage', 'write', 'run', 'create'];
const WRITE_TOOLSETS: readonly string[] = ['contacts', 'erp', 'workflow'];
/** The switch behind access "create", by toolset: what such a tool creates stays off until the person turns it on. */
function createSwitchOf(toolset: string): 'workflow_drafts' | 'campaign_drafts' | null {
    if (toolset === 'workflow') return 'workflow_drafts';
    if (toolset === 'contacts') return 'campaign_drafts';
    return null;
}
const DEFAULT_TIMEOUT_MS = 120_000;

export interface McpToolRegistryOptions {
    /** Safety net for a tool that never finishes. Default 120 s. */
    timeoutMs?: number;
    now?: () => number;
    /** Builds the API caller handed to tools. Default: in-process ApiPlatform. */
    apiCaller?: (principal: Principal, requestId: string) => ApiCaller;
}

/** Does this connection see this tool? Pure, so tests and the UI can ask the same question. */
export function isToolVisible(tool: Pick<McpTool, 'toolset' | 'access' | 'scopes'>, auth: McpRequestAuth): boolean {
    const { connection, principal } = auth;
    if (tool.toolset !== 'general' && !(connection.toolsets || []).includes(tool.toolset)) return false;

    const sendMode = connection.sendMode;
    switch (tool.access) {
        case 'read':
            break;
        case 'draft':
            if (sendMode !== 'draft' && sendMode !== 'ask' && sendMode !== 'direct') return false;
            break;
        case 'send':
            if (sendMode !== 'ask' && sendMode !== 'direct') return false;
            break;
        case 'chat_manage':
            if (connection.write?.chat_manage !== true) return false;
            break;
        case 'write': {
            const toolset = tool.toolset;
            if (toolset !== 'contacts' && toolset !== 'erp' && toolset !== 'workflow') return false;
            if (connection.write?.[toolset] !== true) return false;
            break;
        }
        case 'run':
            // Running a workflow: the write switch of the workflow toolset. The send mode only decides whether a person
            // approves each run first (every mode but "send now") or the run starts at once.
            if (tool.toolset !== 'workflow') return false;
            if (connection.write?.workflow !== true) return false;
            break;
        case 'create': {
            const key = createSwitchOf(tool.toolset);
            if (!key || connection.write?.[key] !== true) return false;
            break;
        }
        default:
            return false;
    }

    const scopes = principal?.scopes;
    if (!scopes) return false;
    if (scopes.has('admin')) return true;
    return tool.scopes.every(scope => scopes.has(scope));
}

function idFrom(value: unknown): string | null {
    if (typeof value === 'string' && value) return value.slice(0, 100);
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return null;
}

/** account_id / thread_id of the call, for the audit log (never message text). */
function auditIds(args: unknown): { accountId: string | null; threadId: string | null } {
    const a = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
    return { accountId: idFrom(a.account_id), threadId: idFrom(a.thread_id) };
}

function failure(code: string, text: string, ids: { accountId: string | null; threadId: string | null }): McpToolResult {
    const result = errorResult(code, text);
    result.audit = { outcome: 'error', errorCode: code, accountId: ids.accountId, threadId: ids.threadId };
    return result;
}

export class McpToolRegistry implements McpToolProvider {
    private readonly tools = new Map<string, McpTool>();
    private readonly timeoutMs: number;
    private readonly now: () => number;
    private readonly apiCaller: (principal: Principal, requestId: string) => ApiCaller;

    constructor(tools: readonly McpTool[] = [], options: McpToolRegistryOptions = {}) {
        this.timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
        this.now = options.now || (() => Date.now());
        this.apiCaller = options.apiCaller || ((principal, requestId) => new InProcessApiCaller(principal, requestId));
        for (const tool of tools) this.register(tool);
    }

    /** Throws on a bad declaration: a mistake in a tool is a bug to fix at startup and in tests, not at the first call. */
    register(tool: McpTool): void {
        if (!tool || typeof tool.name !== 'string' || !MCP_TOOL_NAME_RE.test(tool.name)) {
            throw new Error(`MCP tool name ${JSON.stringify(tool && tool.name)} must match ${MCP_TOOL_NAME_RE}`);
        }
        if (this.tools.has(tool.name)) throw new Error(`MCP tool "${tool.name}" is registered twice`);
        if (tool.toolset !== 'general' && !(MCP_TOOLSETS as readonly string[]).includes(tool.toolset)) {
            throw new Error(`MCP tool "${tool.name}": unknown toolset "${tool.toolset}"`);
        }
        if (!ACCESS_LEVELS.includes(tool.access)) throw new Error(`MCP tool "${tool.name}": unknown access "${tool.access}"`);
        if (tool.access === 'write' && !WRITE_TOOLSETS.includes(tool.toolset)) {
            throw new Error(`MCP tool "${tool.name}": access "write" needs the contacts, erp or workflow toolset`);
        }
        if (tool.access === 'chat_manage' && tool.toolset !== 'chat') {
            throw new Error(`MCP tool "${tool.name}": access "chat_manage" needs the chat toolset`);
        }
        if (tool.access === 'run' && tool.toolset !== 'workflow') {
            throw new Error(`MCP tool "${tool.name}": access "run" needs the workflow toolset`);
        }
        if (tool.access === 'create' && !createSwitchOf(tool.toolset)) {
            throw new Error(`MCP tool "${tool.name}": access "create" needs the workflow or contacts toolset`);
        }
        if (!Array.isArray(tool.scopes) || tool.scopes.length === 0) {
            throw new Error(`MCP tool "${tool.name}": declare the API scopes it needs`);
        }
        for (const scope of tool.scopes) {
            if (!isApiScope(scope)) throw new Error(`MCP tool "${tool.name}": unknown API scope "${scope}"`);
        }
        const a = tool.annotations;
        for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const) {
            if (!a || typeof a[hint] !== 'boolean') throw new Error(`MCP tool "${tool.name}": annotation ${hint} must be written out`);
        }
        if (!tool.description || !tool.description.trim()) throw new Error(`MCP tool "${tool.name}": description is empty`);
        // Build the JSON schemas now: a schema zod cannot express fails here instead of at the first tools/list.
        tool.inputJsonSchema();
        tool.outputJsonSchema();
        this.tools.set(tool.name, tool);
    }

    has(name: string): boolean {
        return this.tools.has(name);
    }

    names(): string[] {
        return Array.from(this.tools.keys());
    }

    get size(): number {
        return this.tools.size;
    }

    list(auth: McpRequestAuth): McpToolDescriptor[] {
        const out: McpToolDescriptor[] = [];
        for (const tool of this.tools.values()) {
            if (!isToolVisible(tool, auth)) continue;
            let title = tool.name;
            try { title = tool.title() || tool.name; } catch { /* a failing tr() must not hide the tool */ }
            const outputSchema = tool.outputJsonSchema();
            out.push({
                name: tool.name,
                title,
                description: tool.description,
                annotations: { ...tool.annotations },
                inputSchema: tool.inputJsonSchema(),
                ...(outputSchema ? { outputSchema } : {}),
            });
        }
        return out;
    }

    async call(name: string, args: unknown, ctx: McpCallContext): Promise<McpToolResult | null> {
        const tool = this.tools.get(name);
        if (!tool || !isToolVisible(tool, ctx.auth)) return null;

        const ids = auditIds(args);
        const parsed = tool.input.safeParse(args === undefined || args === null ? {} : args);
        if (!parsed.success) {
            return failure('VALIDATION_ERROR', describeValidationIssues(parsed.error.issues), ids);
        }

        // The agent already went away (for example a batch that was cancelled): do not start work nobody will read.
        if (ctx.signal.aborted) return failure('CANCELLED', explainError(new McpToolError('CANCELLED', '')).text, ids);

        const started = this.now();
        const controller = new AbortController();
        const signal = AbortSignal.any([ctx.signal, controller.signal]);
        const toolCtx: McpToolContext = {
            api: this.apiCaller(ctx.auth.principal, ctx.requestId),
            auth: ctx.auth,
            signal,
            progress: ctx.progress,
            now: this.now,
            requestId: ctx.requestId,
            client: ctx.client,
        };

        let timer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        try {
            const guards = new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                    controller.abort();
                    reject(new McpToolError('TIMEOUT', 'The tool ran past the safety timeout.'));
                }, this.timeoutMs);
                if (typeof timer.unref === 'function') timer.unref();
                onAbort = () => reject(new McpToolError('CANCELLED', 'The request was cancelled.'));
                if (ctx.signal.aborted) onAbort();
                else ctx.signal.addEventListener('abort', onAbort, { once: true });
            });
            // Whichever settles first wins. The guard promise never resolves, so it only ever contributes a rejection.
            const returned = await Promise.race([tool.run(parsed.data, toolCtx), guards]);

            let structured: Record<string, unknown> | undefined;
            if (tool.output) {
                const checked = returned.data === undefined ? null : tool.output.safeParse(returned.data);
                if (!checked || !checked.success) {
                    Logger.warn(`[MCP] tool ${tool.name} returned data that does not match its output schema`);
                    return failure('OUTPUT_INVALID', explainError(new McpToolError('OUTPUT_INVALID', '')).text, ids);
                }
                structured = checked.data as Record<string, unknown>;
            } else if (returned.data !== undefined) {
                structured = returned.data as Record<string, unknown>;
            }

            const result: McpToolResult = {
                content: [{ type: 'text', text: String(returned.text ?? '') }, ...(returned.extra || [])],
                ...(structured ? { structuredContent: structured } : {}),
                audit: {
                    outcome: returned.audit?.outcome ?? 'ok',
                    errorCode: returned.audit?.errorCode ?? null,
                    accountId: returned.audit?.accountId ?? ids.accountId,
                    threadId: returned.audit?.threadId ?? ids.threadId,
                    ...(returned.audit?.messageId ? { messageId: returned.audit.messageId } : {}),
                    ...(returned.audit?.approvalId ? { approvalId: returned.audit.approvalId } : {}),
                },
            };
            return result;
        } catch (err) {
            const explained = explainError(err, ctx.auth);
            if (explained.code === 'INTERNAL_ERROR') {
                // Unexpected: log what failed (the message only, never the arguments: they can hold chat text).
                Logger.error(`[MCP] tool ${tool.name} failed after ${this.now() - started} ms: ${err instanceof Error ? err.message : String(err)}`);
            }
            return failure(explained.code, explained.text, ids);
        } finally {
            if (timer) clearTimeout(timer);
            if (onAbort) ctx.signal.removeEventListener('abort', onAbort);
        }
    }
}
