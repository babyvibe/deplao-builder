/**
 * defineTool.ts: the one way to declare an MCP tool (docs/mcp/tools.md §1).
 *
 * A tool is a thin layer over API v1 operations: it validates its arguments (zod), calls `ctx.api`, and returns a short
 * text for the model plus optional structured data. Visibility (toolset, send mode, write switches, scopes) and error
 * mapping are done by the registry, not by the tool.
 */
import { z } from 'zod';
import type { ApiScope } from '../../api/types';
import type {
    ApiCaller, McpCallContext, McpContentBlock, McpRequestAuth, McpToolAccess, McpToolAnnotations, McpToolResultAudit,
} from '../contracts';
import type { McpLastClient, McpToolsetId } from '../../../shared/mcp/types';

/** What a tool run gets besides its arguments. */
export interface McpToolContext {
    /** Bound to the principal of the calling connection: account scope and scopes are enforced by the API router. */
    api: ApiCaller;
    auth: McpRequestAuth;
    /** Aborted when the agent drops the request, and when the registry's safety timeout fires. */
    signal: AbortSignal;
    /** No-op when the client sent no progressToken. */
    progress: McpCallContext['progress'];
    now(): number;
    requestId: string;
    client?: Partial<McpLastClient>;
}

/** What `run` returns. A failure is not returned: throw McpToolError / let the API error propagate. */
export interface McpToolReturn<O = Record<string, unknown>> {
    /** content[0]: short text for the model, one line per item, ids included so it can call the next tool. */
    text: string;
    /** structuredContent: the full JSON. Validated against `output` when the tool declares one. */
    data?: O;
    /** Extra content blocks after the text (images). */
    extra?: McpContentBlock[];
    /** Audit facts beyond the account_id / thread_id arguments (an 'ask' send that waits for approval sets outcome: 'pending'). */
    audit?: McpToolResultAudit;
}

export interface McpToolSpec<I extends z.ZodObject<any> = z.ZodObject<any>, O extends z.ZodObject<any> = z.ZodObject<any>> {
    /** a-z 0-9 _, at most 32 characters, unique. */
    name: string;
    /** Vietnamese, shown to people (permission prompts, tool lists). A function so tr() runs when the list is built. */
    title: string | (() => string);
    /** English, for the model: when to use it, when not, what comes back. Not wrapped in tr(). */
    description: string;
    /** 'general' tools are listed for every connection; the others need their toolset switched on. */
    toolset: 'general' | McpToolsetId;
    access: McpToolAccess;
    /** API scopes the tool needs. The tool is hidden when the connection's principal lacks any of them. */
    scopes: ApiScope[];
    /** All four hints, always written out (docs/mcp/tools.md §1). */
    annotations: McpToolAnnotations;
    /** Arguments. Describe every field with .describe(): it becomes the parameter documentation the model reads. */
    input: I;
    /** Shape of `data`. Declared for the main read tools. */
    output?: O;
    run(args: z.infer<I>, ctx: McpToolContext): Promise<McpToolReturn<z.infer<O>>>;
}

/** A declared tool, type-erased so the registry can hold tools of different argument types in one list. */
export interface McpTool {
    readonly name: string;
    readonly toolset: 'general' | McpToolsetId;
    readonly access: McpToolAccess;
    readonly scopes: readonly ApiScope[];
    readonly annotations: McpToolAnnotations;
    readonly description: string;
    readonly input: z.ZodObject<any>;
    readonly output?: z.ZodObject<any>;
    /** Evaluated on every call so a language change shows without a restart. */
    title(): string;
    /** Draft 2020-12, as the agent sees it. Cached. */
    inputJsonSchema(): Record<string, unknown>;
    outputJsonSchema(): Record<string, unknown> | undefined;
    run(args: any, ctx: McpToolContext): Promise<McpToolReturn<any>>;
}

function toJsonSchema(schema: z.ZodObject<any>, io: 'input' | 'output'): Record<string, unknown> {
    const json = z.toJSONSchema(schema, { target: 'draft-2020-12', io }) as Record<string, unknown>;
    // draft 2020-12 is the MCP default dialect, so the marker only adds bytes (and some clients choke on it).
    delete json.$schema;
    return json;
}

export function defineTool<I extends z.ZodObject<any>, O extends z.ZodObject<any> = z.ZodObject<any>>(
    spec: McpToolSpec<I, O>,
): McpTool {
    let inputSchema: Record<string, unknown> | null = null;
    let outputSchema: Record<string, unknown> | undefined;
    let outputBuilt = false;
    return {
        name: spec.name,
        toolset: spec.toolset,
        access: spec.access,
        scopes: spec.scopes,
        annotations: spec.annotations,
        description: spec.description,
        input: spec.input,
        output: spec.output,
        title: () => (typeof spec.title === 'function' ? spec.title() : spec.title),
        inputJsonSchema: () => (inputSchema ??= toJsonSchema(spec.input, 'input')),
        outputJsonSchema: () => {
            if (!outputBuilt) {
                outputSchema = spec.output ? toJsonSchema(spec.output, 'output') : undefined;
                outputBuilt = true;
            }
            return outputSchema;
        },
        run: (args, ctx) => spec.run(args, ctx),
    };
}
