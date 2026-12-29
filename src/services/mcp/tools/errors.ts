/**
 * errors.ts: error handling of MCP tools (docs/mcp/design.md §9, docs/mcp/tools.md §1).
 *
 * A tool never throws to the agent. Every failure becomes a result with `isError: true` and ONE line of English
 * guidance that tells the model what to do next. Raw messages from the API or from a channel are shown only for the
 * codes where they help, trimmed, and never with file paths or stack traces. Text here is for the AI agent, so it is not
 * wrapped in tr().
 */
import type { McpRequestAuth, McpToolResult } from '../contracts';

/** Thrown by a tool when it wants a specific error code in the result. */
export class McpToolError extends Error {
    constructor(public readonly code: string, message: string, public readonly details?: unknown) {
        super(message);
        this.name = 'McpToolError';
    }
}

/** An API v1 error envelope turned into an exception by unwrapApi (tools/apiCaller.ts). */
export class McpApiError extends Error {
    constructor(
        public readonly status: number,
        public readonly code: string,
        message: string,
        public readonly details?: unknown,
    ) {
        super(message);
        this.name = 'McpApiError';
    }
}

export interface ExplainedError {
    code: string;
    /** One line, English, ready to put in a tool result. */
    text: string;
}

const MAX_MESSAGE = 200;

/** Collapses whitespace, drops absolute file paths and cuts the text, so a raw message is safe to show an agent. */
export function sanitizeMessage(message: unknown): string {
    let text = typeof message === 'string' ? message : '';
    text = text
        .replace(/[A-Za-z]:[\\/][^\s"'`)]*/g, '<path>')
        .replace(/(^|[\s("'`])\/(?:Users|home|var|tmp|opt|etc|usr|private|mnt|root)\/[^\s"'`)]*/g, '$1<path>')
        .replace(/\s+/g, ' ')
        .trim();
    if (text.length > MAX_MESSAGE) text = `${text.slice(0, MAX_MESSAGE - 3)}...`;
    return text;
}

/** Field names out of the `details` of a validation error: API details are [{ path, message }], zod issues have `path` arrays. */
export function fieldNames(details: unknown, limit = 8): string[] {
    const out: string[] = [];
    const push = (value: unknown): void => {
        const name = Array.isArray(value) ? value.join('.') : typeof value === 'string' ? value : '';
        const clean = name.replace(/^(body|query|params)\./, '').slice(0, 60);
        if (clean && !out.includes(clean) && out.length < limit) out.push(clean);
    };
    if (Array.isArray(details)) {
        for (const item of details) {
            if (item && typeof item === 'object') push((item as any).path ?? (item as any).field);
            else if (typeof item === 'string') push(item);
        }
    } else if (details && typeof details === 'object') {
        for (const key of Object.keys(details as object)) push(key);
    }
    return out;
}

/**
 * One line that names every bad argument with the reason, for the agent to fix and call again.
 * `issues` are zod issues (path + message); a missing field reads "is required".
 */
export function describeValidationIssues(issues: ReadonlyArray<{ path?: ReadonlyArray<PropertyKey>; message?: string }>, limit = 6): string {
    const parts: string[] = [];
    const seen = new Set<string>();
    let extra = 0;
    for (const issue of issues) {
        const path = (issue.path || []).map(String).join('.') || 'arguments';
        // One reason per argument: an empty text fails both the length check and the "is empty" check.
        if (seen.has(path)) continue;
        seen.add(path);
        if (parts.length >= limit) {
            extra++;
            continue;
        }
        let message = sanitizeMessage(issue.message || 'invalid');
        if (/received undefined$/.test(message)) message = 'is required';
        parts.push(`${path}: ${message}`);
    }
    const more = extra > 0 ? ` (+${extra} more)` : '';
    return `Invalid arguments. ${parts.join('; ')}${more}. Fix them and call the tool again.`;
}

function withFields(base: string, details: unknown): string {
    const fields = fieldNames(details);
    return fields.length > 0 ? `${base} Check these fields: ${fields.join(', ')}.` : base;
}

function allowedAccounts(auth?: McpRequestAuth): string {
    const ids = auth?.principal?.accountIds;
    if (!Array.isArray(ids) || ids.length === 0) return '';
    return ` Accounts this connection may use: ${ids.slice(0, 10).join(', ')}.`;
}

/**
 * FORBIDDEN_ERP is refused by the work role of the connection (manager | member | guest), not by a scope, so the text names
 * that role: the user fixes it in the advanced settings of the connection. Keeps the plain sentence when the role is unknown.
 */
function forbiddenErpText(auth?: McpRequestAuth): string {
    const role = auth?.connection?.erpRole;
    if (role !== 'manager' && role !== 'member' && role !== 'guest') {
        return 'This connection is not allowed to do that. Ask the user to change the permissions of this connection in Deplao.';
    }
    return `This connection is not allowed to do that: its work role "${role}" does not cover it. `
        + 'Do something that role allows, or ask the user to raise the work role of this connection in its advanced settings in Deplao. Do not retry.';
}

/** Guidance for the codes the registry knows. Anything else falls to the default branch of explainError. */
const GUIDANCE: Record<string, string> = {
    ACCOUNT_OFFLINE: 'The account is offline in Deplao right now. Ask the user to reconnect it in Deplao, then try again. Do not retry in a loop.',
    CHANNEL_UNSUPPORTED: 'This channel does not support that action. Look at the channel of the account (list_accounts) and use an action that channel supports.',
    CONVERSATION_HIDDEN: 'This chat is hidden with a PIN on Zalo, so AI agents cannot read it or write to it. Tell the user; only they can unhide it. Do not retry.',
    NOT_FOUND: 'Nothing found for that id. Use ids that came from an earlier tool result (account_id, thread_id, message_id) and do not guess them.',
    TIMEOUT: 'The operation took too long. It may still finish inside Deplao, so check the current state before you try again.',
    RATE_LIMITED: 'Rate limit of this connection reached. Wait a little, then try again with fewer calls.',
    AUTH_BLOCKED: 'Too many failed attempts from this address. Wait several minutes before trying again.',
    UPSTREAM_ERROR: 'The chat channel (Zalo, Telegram, Facebook, Facebook Page, WhatsApp, Instagram) returned an error. Try again later or tell the user.',
    MCP_DISABLED: 'The AI connection (MCP) is switched off in Deplao. Ask the user to switch it on in Deplao, then try again.',
    API_DISABLED: 'The AI connection (MCP) is switched off in Deplao. Ask the user to switch it on in Deplao, then try again.',
    FORBIDDEN_SCOPE: 'This connection is not allowed to do that. Ask the user to change the permissions of this connection in Deplao.',
    FORBIDDEN_ERP: 'This connection is not allowed to do that. Ask the user to change the permissions of this connection in Deplao.',
    FORBIDDEN_IP: 'This connection is not allowed to do that from here. Ask the user to check the connection settings in Deplao.',
    PATH_FORBIDDEN: 'That file location is not allowed. Use media returned by Deplao tools instead of file paths.',
    WORKSPACE_UNAVAILABLE: 'Deplao cannot reach its data right now (the app is on another workspace). Ask the user to open the main workspace.',
    CONFLICT: 'The request conflicts with the current state (already done or changed meanwhile). Read the current state, then decide again.',
    NOT_IMPLEMENTED: 'This feature is not available in this version of Deplao.',
    PAYLOAD_TOO_LARGE: 'The content is too large. Send something smaller.',
    INTERNAL_ERROR: 'Unexpected error inside Deplao. Do not retry more than once, and tell the user.',
    OUTPUT_INVALID: 'Deplao produced a result in an unexpected shape. This is a bug in Deplao: do not retry, tell the user.',
    CANCELLED: 'The request was cancelled before the tool finished.',
};

/**
 * Turns anything a tool can throw into a code plus one line of guidance.
 * `auth` is only used to list the accounts a connection may use (FORBIDDEN_ACCOUNT).
 */
export function explainError(err: unknown, auth?: McpRequestAuth): ExplainedError {
    let code = 'INTERNAL_ERROR';
    let message = '';
    let details: unknown;
    /** True when the error carries a real API / tool code (as opposed to a raw Error from deep inside). */
    let coded = false;

    if (err instanceof McpApiError || err instanceof McpToolError) {
        code = err.code || code;
        message = err.message;
        details = err.details;
        coded = true;
    } else if (err && typeof err === 'object' && typeof (err as any).code === 'string' && /^[A-Z][A-Z0-9_]{2,40}$/.test((err as any).code)) {
        // ApiError from src/services/api/types.ts, or anything shaped like it.
        code = (err as any).code;
        message = typeof (err as any).message === 'string' ? (err as any).message : '';
        details = (err as any).details;
        coded = true;
    } else if (err instanceof Error) {
        message = err.message;
        if (err.name === 'AbortError') code = 'TIMEOUT';
    }

    switch (code) {
        case 'VALIDATION_ERROR':
        case 'INVALID_JSON':
            return { code: 'VALIDATION_ERROR', text: withFields('Invalid arguments. Fix them and call the tool again.', details) };
        case 'FORBIDDEN_ACCOUNT':
        case 'FORBIDDEN':
            return {
                code: 'FORBIDDEN_ACCOUNT',
                text: `This connection is not allowed to use that account. Call list_accounts to see which accounts you can use.${allowedAccounts(auth)}`,
            };
        case 'UPSTREAM_ERROR':
        case 'PLUGIN_ERROR': {
            const shown = sanitizeMessage(message);
            return { code: 'UPSTREAM_ERROR', text: shown ? `${GUIDANCE.UPSTREAM_ERROR} Detail: ${shown}` : GUIDANCE.UPSTREAM_ERROR };
        }
        case 'FORBIDDEN_ERP':
            return { code: 'FORBIDDEN_ERP', text: forbiddenErpText(auth) };
        case 'UNAUTHORIZED':
            return { code: 'FORBIDDEN_SCOPE', text: GUIDANCE.FORBIDDEN_SCOPE };
        default:
            break;
    }
    const guidance = GUIDANCE[code];
    // A tool that raises NOT_FOUND itself knows which id was wrong (get_send_status: approval_id), so its own words win.
    if (guidance && code === 'NOT_FOUND' && err instanceof McpToolError) {
        const shown = sanitizeMessage(message);
        if (shown) return { code, text: shown };
    }
    if (guidance) return { code, text: guidance };

    // Unknown code: keep the code, never leak internals. Only a short, path-free message goes through, and only for
    // errors a tool raised on purpose (McpToolError); a raw Error from deep inside is reported as INTERNAL_ERROR.
    if (err instanceof McpToolError) {
        const shown = sanitizeMessage(message);
        return { code, text: shown || GUIDANCE.INTERNAL_ERROR };
    }
    if (coded) return { code, text: GUIDANCE.INTERNAL_ERROR };
    return { code: 'INTERNAL_ERROR', text: GUIDANCE.INTERNAL_ERROR };
}

export function textResult(text: string, structured?: Record<string, unknown>): McpToolResult {
    return structured
        ? { content: [{ type: 'text', text }], structuredContent: structured }
        : { content: [{ type: 'text', text }] };
}

export function errorResult(code: string, text: string): McpToolResult {
    return {
        content: [{ type: 'text', text: `Error ${code}: ${text}` }],
        isError: true,
        audit: { outcome: 'error', errorCode: code },
    };
}
