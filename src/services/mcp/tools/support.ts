/**
 * support.ts: small helpers the read tools share (account directory, API calls, "best effort" side calls).
 * No business logic: every fact comes from an API v1 operation through ctx.api.
 */
import type { SendApprovalService } from '../approval/SendApprovalService';
import type { McpToolAnnotations } from '../contracts';
import type { McpToolContext } from './defineTool';
import { mapLimit, unwrapApi, unwrapApiPaged, type ApiPage } from './apiCaller';
import { McpApiError, McpToolError } from './errors';

/** Maximum API calls in flight for the accounts of one tool call (docs/mcp/design.md §9). */
export const FANOUT = 4;

/** Read tools: nothing changes, nothing leaves Deplao. All four hints written out (docs/mcp/tools.md §1). */
export const READ_ANNOTATIONS: McpToolAnnotations = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
};

/**
 * Write tools: something changes. None of them deletes anything (destructive false); the other three hints are set by
 * the tool (idempotent: the same call twice leaves the same state; openWorld: something leaves Deplao for a chat channel).
 */
export function writeAnnotations(over: Partial<McpToolAnnotations> = {}): McpToolAnnotations {
    return { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, ...over };
}

interface ApiInput {
    params?: Record<string, any>;
    query?: Record<string, any>;
    body?: any;
    binary?: { maxBytes: number };
}

/**
 * The longest send_message / run_workflow waits for the person. Many agent clients give up on a call after 60 s (the MCP SDK
 * default), and a call cut there would lose the approval_id: at this mark the call answers "pending" with the id instead.
 * The setting allows 55 s.
 */
export const APPROVAL_WAIT_CAP_MS = 55_000;

/** The approval service of the app. Lazy: it pulls in the logger and the settings; the tool list loads without them. */
export function sharedApprovals(): SendApprovalService {
    return (require('../approval/SendApprovalService') as typeof import('../approval/SendApprovalService')).getSendApprovalService();
}

/** One API operation, unwrapped: an error envelope becomes a McpApiError. */
export async function api<T = any>(ctx: McpToolContext, operationId: string, input: ApiInput = {}): Promise<T> {
    return unwrapApi<T>(await ctx.api.call(operationId, input));
}

/** Like api(), keeping the pagination block. */
export async function apiPaged<T = any>(ctx: McpToolContext, operationId: string, input: ApiInput = {}): Promise<ApiPage<T>> {
    return unwrapApiPaged<T>(await ctx.api.call(operationId, input));
}

/** The value, or undefined when the call failed (a side fact that must not fail the whole tool). */
export async function bestEffort<T>(ctx: McpToolContext, work: Promise<T>): Promise<T | undefined> {
    try {
        return await work;
    } catch (err) {
        if (ctx.signal.aborted) throw err;
        return undefined;
    }
}

export interface AccountRef {
    id: string;
    name: string;
    channel: string;
    online: boolean;
}

/** The accounts this connection may use (listAccounts already filters by the connection's account list). */
export async function loadAccounts(ctx: McpToolContext, query: Record<string, any> = {}): Promise<AccountRef[]> {
    const rows = await api<any[]>(ctx, 'listAccounts', Object.keys(query).length > 0 ? { query } : {});
    return (Array.isArray(rows) ? rows : []).map(row => ({
        id: String(row?.id ?? ''),
        name: String(row?.display_name || row?.phone || row?.id || ''),
        channel: String(row?.channel || ''),
        online: !!row?.online,
    })).filter(row => row.id);
}

export function accountRefOf(accounts: readonly AccountRef[], id: string): AccountRef {
    return accounts.find(account => account.id === id) || { id, name: id, channel: '', online: false };
}

export interface AccountScope {
    /** Accounts to read, in the order of listAccounts. */
    ids: string[];
    directory: AccountRef[];
    /** The caller named one account: an error there is the caller's to see, not something to skip. */
    single: boolean;
}

/**
 * The accounts a call covers: the one given, or every allowed account. A failing listAccounts is tolerated when the
 * account is named (the name is then only decoration) and fatal otherwise.
 */
export async function resolveScope(ctx: McpToolContext, accountId?: string): Promise<AccountScope> {
    if (accountId) {
        const directory = (await bestEffort(ctx, loadAccounts(ctx))) || [];
        return { ids: [accountId], directory, single: true };
    }
    const directory = await loadAccounts(ctx);
    return { ids: directory.map(account => account.id), directory, single: false };
}

/** What went wrong for one account of a multi-account call, in a few words. */
export function failureCode(err: unknown): string {
    if (err instanceof McpApiError) return err.code;
    const code = err && typeof err === 'object' ? (err as any).code : undefined;
    return typeof code === 'string' && code ? code : 'ERROR';
}

export interface PerAccount<T> {
    accountId: string;
    value?: T;
    error?: unknown;
}

/**
 * Runs `work` for every account, 4 at a time. With several accounts a failing one is reported and skipped; when every
 * account fails (or only one was asked for) the first error is thrown so the agent gets the real guidance.
 */
export async function forEachAccount<T>(
    ctx: McpToolContext,
    scope: AccountScope,
    ids: readonly string[],
    work: (accountId: string) => Promise<T>,
): Promise<{ done: Array<{ accountId: string; value: T }>; failed: Array<{ accountId: string; error: unknown }> }> {
    const results = await mapLimit(ids, FANOUT, async (accountId): Promise<PerAccount<T>> => {
        try {
            return { accountId, value: await work(accountId) };
        } catch (err) {
            if (ctx.signal.aborted || scope.single) throw err;
            return { accountId, error: err };
        }
    });
    const done: Array<{ accountId: string; value: T }> = [];
    const failed: Array<{ accountId: string; error: unknown }> = [];
    for (const item of results) {
        if (item.error !== undefined) failed.push({ accountId: item.accountId, error: item.error });
        else done.push({ accountId: item.accountId, value: item.value as T });
    }
    if (done.length === 0 && failed.length > 0) throw failed[0].error;
    return { done, failed };
}

/** `Skipped: Shop Hoa (ACCOUNT_OFFLINE)`, or undefined when nothing failed. */
export function skippedNote(scope: AccountScope, failed: ReadonlyArray<{ accountId: string; error: unknown }>): string | undefined {
    if (failed.length === 0) return undefined;
    const names = failed.map(item => `${accountRefOf(scope.directory, item.accountId).name} (${failureCode(item.error)})`);
    return `Skipped accounts that could not be read: ${names.join(', ')}.`;
}

export function hasToolset(ctx: McpToolContext, toolset: string): boolean {
    return (ctx.auth.connection.toolsets || []).includes(toolset as any);
}

export function hasScope(ctx: McpToolContext, scope: string): boolean {
    const scopes = ctx.auth.principal?.scopes;
    return !!scopes && (scopes.has('admin' as any) || scopes.has(scope as any));
}

// ─── Write tools ─────────────────────────────────────────────────────────────

/**
 * The conversation a write tool acts on, as getConversation returns it (thread_id, account_id, channel, type, display_name,
 * alias, avatar_url...). A write needs a conversation that already exists in Deplao, so a 404 (unknown conversation or
 * unknown account) becomes guidance with its own code: the generic NOT_FOUND text would not say where the ids come from.
 */
export async function requireConversation(ctx: McpToolContext, accountId: string, threadId: string, tool: string): Promise<any> {
    try {
        return await api(ctx, 'getConversation', { params: { accountId, threadId } });
    } catch (err) {
        if (err instanceof McpApiError && err.status === 404) {
            throw new McpToolError(
                'CONVERSATION_NOT_FOUND',
                `No such conversation (or account). ${tool} only works in a chat that already exists in Deplao: take account_id and thread_id from list_conversations or search_contacts.`,
            );
        }
        throw err;
    }
}

/** A message that must exist in the conversation (the one a reply quotes). 404 becomes guidance. */
export async function requireMessage(ctx: McpToolContext, accountId: string, threadId: string, messageId: string, argument: string): Promise<void> {
    try {
        await api(ctx, 'getMessage', { params: { accountId, threadId, msgId: messageId } });
    } catch (err) {
        if (err instanceof McpApiError && err.status === 404) {
            throw new McpToolError('MESSAGE_NOT_FOUND', `${argument} was not found in this conversation. Use a message_id from get_conversation, or leave it out.`);
        }
        throw err;
    }
}
