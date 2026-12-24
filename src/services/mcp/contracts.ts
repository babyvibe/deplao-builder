/**
 * Main-process contracts between the MCP modules (docs/mcp/design.md §3).
 *
 *   http/ + protocol/   McpPlatform: listener, guards, SDK handler (uses McpAuthenticator, McpAuditSink, McpToolProvider)
 *   auth/ + mcpDb.ts    McpConnectionService (implements McpAuthenticator), scope derivation
 *   audit/              McpAuditLog (implements McpAuditSink)
 *   tools/ + present/   tool registry (implements McpToolProvider), every tool calls the API through ApiCaller
 *
 * Keep this file free of runtime code so every module can import it without side effects.
 */
import type { Principal } from '../api/types';
import type { McpCallOutcome, McpConnectionView, McpLastClient } from '../../shared/mcp/types';

/** A verified connection for one HTTP request. */
export interface McpRequestAuth {
    connection: McpConnectionView;
    /** kind 'mcp', id = connection id, scopes derived from toolsets / write switches / send mode (auth/scopes.ts). */
    principal: Principal;
}

export interface McpAuthenticator {
    /**
     * Token → connection. null when the token is unknown, revoked or expired.
     * Looks up by prefix, compares SHA-256 hashes with crypto.timingSafeEqual.
     */
    verify(token: string): McpRequestAuth | null;
    /**
     * Record use: last_used_at / last_used_ip at most once a minute per connection,
     * last_client_json when the agent name / version changes. Returns true when this is the first call ever
     * or the agent changed (the caller then emits mcp:connectionSeen).
     */
    touch(connectionId: string, info: { ip: string; client?: Partial<McpLastClient> }): boolean;
}

/** One tool call in the audit log. Never message text, never tokens. */
export interface McpAuditEntry {
    at: number;
    connectionId: string;
    tool: string;
    accountId: string | null;
    threadId: string | null;
    outcome: McpCallOutcome;
    errorCode: string | null;
    tookMs: number;
    /** Name of the agent that made this call (protocol/agentNames.ts), null when it never said. */
    clientName?: string | null;
    /** The message that went out (send_message), when the channel named it. */
    messageId?: string | null;
    /** The request this call left waiting for the person: its answer updates the row (McpAuditLog.settle). */
    approvalId?: string | null;
}

export interface McpAuditSink {
    /** Buffered, written in batches (like api RequestLog). Must never throw. */
    record(entry: McpAuditEntry): void;
}

/** Context handed to a tool / prompt run. */
export interface McpCallContext {
    auth: McpRequestAuth;
    requestId: string;
    /** Aborted when the agent closes the HTTP request. */
    signal: AbortSignal;
    /** Progress notification; no-op when the client sent no progressToken. */
    progress: (progress: number, total?: number, message?: string) => void;
    /** Agent identity, when known. */
    client?: Partial<McpLastClient>;
}

/**
 * The only way tools reach Deplao data: one API v1 operation per call (docs/mcp/design.md §8).
 * Phase A: in-process ApiPlatform.invoke(target, { …, surface: 'mcp' }). Phase E: REST to the Boss machine.
 * Resolves with the API envelope: { status, payload: { success, data, pagination?, error? } }.
 */
export interface ApiCaller {
    call(target: string, input: {
        params?: Record<string, any>;
        query?: Record<string, any>;
        body?: any;
        binary?: { maxBytes: number };
    }): Promise<{ status: number; payload: any }>;
    /**
     * Puts a file where `sendMessage` finds it as `upload_id` (the temporary upload store). The id belongs to the caller's
     * connection: no other principal can use it. A URL is downloaded by Deplao and never from a private network. A file of a
     * saved quick reply is looked up again from the quick reply (a tool can name the row, never a path) and copied only when it
     * really is a picture or a video.
     * Rejects with a McpApiError (400 URL refused, 404 quick reply or its file gone, 413 too big, 415 not a picture or video,
     * 504 timeout, 502 the other server failed).
     */
    upload(source: ApiUploadSource, maxBytes: number): Promise<ApiUploadResult>;
}

/**
 * A file for an upload: a public http(s) URL that Deplao downloads, the bytes themselves (`mime` may be empty: guessed from the
 * name), or a picture / video of a saved quick reply.
 */
export type ApiUploadSource =
    | { url: string }
    | { data: Buffer; filename: string; mime: string }
    | { quickReply: QuickReplyFileRef };

/** The n-th file of a saved quick reply. */
export interface QuickReplyFileRef {
    accountId: string;
    replyId: number;
    index: number;
    /** true: a quick reply kept on Zalo's server (shared with the phone), false: one of Deplao. */
    onZalo: boolean;
}

export interface ApiUploadResult {
    /** Pass as `upload_id` of a message attachment. */
    uploadId: string;
    /** File name as stored (cleaned of path characters). */
    name: string;
    mime: string;
    size: number;
    /**
     * The bytes of a picture of at most 10 MB, so the tool can show it (get_attachment) or draw a small preview for the approval
     * card. Set for a `url` or `quickReply` source that turned out to be a picture; a `data` source is already in the tool's hands.
     */
    content?: Buffer;
}

// ─── Tools and prompts (docs/mcp/design.md §3, docs/mcp/tools.md §1) ─────────────────────────────────────────────

/**
 * Which switch of a connection must be on for a tool to be listed at all:
 *  read         always
 *  draft        sendMode draft | ask | direct
 *  send         sendMode ask | direct
 *  chat_manage  write.chat_manage
 *  write        the write switch of the tool's toolset (contacts | erp | workflow)
 *  run          write.workflow (any send mode): with sendMode direct a run starts at once, otherwise it waits for the
 *               approval card, because a workflow can send messages
 *  create       the drafts switch of the tool's toolset: write.workflow_drafts (workflow) or write.campaign_drafts
 *               (contacts). What it creates stays off (a workflow switched off, a campaign in draft) until the person
 *               turns it on in Deplao
 */
export type McpToolAccess = 'read' | 'draft' | 'send' | 'chat_manage' | 'write' | 'run' | 'create';

/** MCP tool annotations. All four are mandatory on every Deplao tool so a client can decide what to confirm. */
export interface McpToolAnnotations {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
}

export type McpContentBlock =
    | { type: 'text'; text: string }
    | { type: 'image'; data: string; mimeType: string };

/** Facts a tool run reports for the audit log. Internal: stripped before the result goes to the agent. */
export interface McpToolResultAudit {
    outcome?: McpCallOutcome;
    errorCode?: string | null;
    accountId?: string | null;
    threadId?: string | null;
    /** The message that went out. */
    messageId?: string | null;
    /** Only for a call that ends while the person has not answered yet, or while the approved run still goes on. */
    approvalId?: string | null;
}

export interface McpToolResult {
    content: McpContentBlock[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    audit?: McpToolResultAudit;
}

/** What `tools/list` shows for one tool. Schemas are plain JSON Schema so this file stays free of zod. */
export interface McpToolDescriptor {
    name: string;
    title: string;
    description: string;
    annotations: McpToolAnnotations;
    inputSchema: Record<string, unknown>;
    outputSchema?: Record<string, unknown>;
}

export interface McpToolProvider {
    /** Tools this connection may see (toolsets, send mode, write switches and scopes already applied). */
    list(auth: McpRequestAuth): McpToolDescriptor[];
    /**
     * Runs a tool. null = no such tool for this connection (unknown or hidden: both look the same to the agent).
     * Never throws: failures come back as `isError: true` results.
     */
    call(name: string, args: unknown, ctx: McpCallContext): Promise<McpToolResult | null>;
}

export interface McpPromptArgument {
    name: string;
    description?: string;
    required?: boolean;
}

export interface McpPromptDescriptor {
    name: string;
    title: string;
    description: string;
    arguments: McpPromptArgument[];
}

export interface McpPromptResult {
    description?: string;
    messages: Array<{ role: 'user' | 'assistant'; content: { type: 'text'; text: string } }>;
}

/** Phase B: prompts (slash commands in some agents). Optional on McpPlatform. */
export interface McpPromptProvider {
    list(auth: McpRequestAuth): McpPromptDescriptor[];
    /** null = no such prompt for this connection. */
    get(name: string, args: Record<string, string>, ctx: McpCallContext): Promise<McpPromptResult | null>;
}
