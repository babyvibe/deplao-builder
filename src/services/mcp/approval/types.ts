/**
 * types.ts: types of the approval service (docs/mcp/design.md §6.4, docs/mcp/tools.md §3.3, §3.6): messages of send_message
 * and workflow runs of run_workflow.
 *
 * Only types and the error class live here, so the tools, the IPC layer and the tests can import them without pulling in
 * the service itself.
 */
import type {
    McpApprovalAttachmentView, McpApprovalStatus, McpApprovalWorkflowView, McpConnectionView, McpWorkflowRunSummary,
} from '../../../shared/mcp/types';

/**
 * decide() throws NOT_FOUND, ALREADY_DECIDED, EXPIRED and INVALID_DECISION. The other codes come back inside outcomes
 * (request refused, or an approved message that could not be sent).
 */
export type SendApprovalErrorCode =
    /** decide: no such request (never existed, or forgotten after an hour). */
    | 'NOT_FOUND'
    /** decide: answered already, or being sent right now. */
    | 'ALREADY_DECIDED'
    /** decide: the request ran out of time. */
    | 'EXPIRED'
    /** decide: malformed decision, or the edited message would be empty. */
    | 'INVALID_DECISION'
    /** request: incomplete input, or no text and no attachment. */
    | 'INVALID_REQUEST'
    /** request: 20 requests of this connection already wait for the person. */
    | 'TOO_MANY_PENDING'
    /** The person approved after the connection was revoked or expired. */
    | 'CONNECTION_INVALID'
    /** The person approved, but sending failed. */
    | 'SEND_FAILED'
    /** The person approved, but the channel never answered. */
    | 'SEND_TIMEOUT'
    /** The person approved a workflow run, but it could not start. */
    | 'RUN_FAILED'
    /** The person approved a workflow run, but it did not finish in time. */
    | 'RUN_TIMEOUT';

export class SendApprovalError extends Error {
    constructor(public readonly code: SendApprovalErrorCode, message: string) {
        super(message);
        this.name = 'SendApprovalError';
    }
}

/** An attachment as the tool hands it over: what the card shows, plus whatever the sender needs later. */
export interface SendApprovalAttachment extends McpApprovalAttachmentView {
    /**
     * Opaque to the service (an upload id, a buffer...). It never goes to the renderer or into a result: it is handed to
     * `send` in the same order as the attachments.
     */
    payload?: unknown;
}

/** Facts for the card that only the tool knows (it already read the account and the conversation). */
export interface SendApprovalDisplay {
    accountName: string;
    /** 'zalo' | 'facebook' | 'telegram_user' | 'telegram_bot' | 'whatsapp' | 'instagram' | 'facebook_page' */
    channel: string;
    threadName: string;
    threadAvatar?: string | null;
    isGroup: boolean;
    /** The message will be a public reply under a post (comments of a Facebook Page). */
    isPublic?: boolean;
}

export interface SendApprovalSendContext {
    approvalId: string;
    /** The `payload` of every attachment, in the order of the attachments. */
    attachments: unknown[];
}

export interface SendApprovalInput {
    /** The connection that asks (its id, name and agent id go on the card). */
    connection: McpConnectionView;
    accountId: string;
    threadId: string;
    /** What the agent wrote. May be empty when there are attachments. */
    text: string;
    attachments?: SendApprovalAttachment[];
    replyToMessageId?: string | null;
    display: SendApprovalDisplay;
    /**
     * Sends the approved message (the person may have edited the text). Called at most once, only after approval and only
     * while the connection is still valid. Throw to report a failure: the message of the error goes to the agent (paths
     * removed, cut to 300 characters), so make it one line of English guidance.
     */
    send: (finalText: string, ctx: SendApprovalSendContext) => Promise<{ messageId: string | null }>;
}

/** A workflow run the person approves first (run_workflow when the send mode is not "Gửi ngay"). */
export interface WorkflowApprovalInput {
    /** The connection that asks (its id, name and agent id go on the card). */
    connection: McpConnectionView;
    /** What the card shows. */
    workflow: McpApprovalWorkflowView;
    /**
     * Runs the workflow. Called at most once, only after approval and only while the connection is still valid. A run that
     * ends in error still resolves (its summary says so); throw only when it could not start: the message of the error goes
     * to the agent (paths removed, cut to 300 characters), so make it one line of English guidance.
     */
    run: (ctx: { approvalId: string }) => Promise<WorkflowApprovalRunResult>;
}

export interface WorkflowApprovalRunResult {
    /** What the agent reads about the run (kept with the request for an hour, for get_workflow_run_status). */
    data: Record<string, unknown>;
    /** What the card says once the run is over. */
    summary: McpWorkflowRunSummary;
}

export interface SendApprovalOptions {
    /** The agent's request. Aborting it only ends the wait: the approval stays pending and can still be approved. */
    signal?: AbortSignal;
}

/**
 * What request() resolves with. 'pending' = no final answer during the wait: the agent keeps `approvalId` and polls
 * get_send_status / get_workflow_run_status (`approved` = the person said yes and it is being carried out right now).
 * 'sent' = carried out: the message went out, or the workflow ran (`result`). 'expired' only shows up when the wait is
 * longer than the expiry. A refused request has no approval id.
 */
export type SendApprovalOutcome =
    | { status: 'sent'; approvalId: string; messageId: string | null; text: string; result?: Record<string, unknown> }
    | { status: 'declined'; approvalId: string; note?: string }
    | { status: 'failed'; approvalId?: string; error: string; code: SendApprovalErrorCode }
    | { status: 'expired'; approvalId: string; expiresAt: number }
    | { status: 'pending'; approvalId: string; expiresAt: number; approved?: boolean };

/** What decide() returns once the person's answer has been carried out. */
export interface SendApprovalDecisionResult {
    status: 'sent' | 'declined' | 'failed';
    messageId?: string | null;
    /** The text that went out. */
    text?: string;
    note?: string;
    /** English, one line. Set when status is 'failed'. */
    error?: string;
    code?: SendApprovalErrorCode;
    /** A workflow run that was carried out: how it ended. */
    run?: McpWorkflowRunSummary;
}

/**
 * What get_send_status / get_workflow_run_status show. A request that is being carried out right now still reads 'pending',
 * with `approved`.
 */
export interface SendApprovalStatusView {
    /** A message of send_message, or a run of run_workflow. */
    kind: 'message' | 'workflow';
    status: McpApprovalStatus;
    /** pending only: the person approved, the message is being sent / the workflow is running. */
    approved?: boolean;
    messageId?: string | null;
    /** A workflow run that was carried out: what the agent reads about it. */
    result?: Record<string, unknown>;
    text?: string;
    note?: string;
    error?: string;
    code?: SendApprovalErrorCode;
    /** epoch ms */
    expiresAt: number;
}

export interface SendApprovalSettings {
    /** How long request() waits for an answer before it returns 'pending'. 0 = do not wait. */
    waitMs(): number;
    /** How long a request waits for the person before it expires. */
    expireMs(): number;
}

/** A request that ended after the agent's call had already been answered with 'pending', or was cut off. */
export interface LateApproval {
    approvalId: string;
    kind: 'message' | 'workflow';
    connectionId: string;
    accountId: string | null;
    threadId: string | null;
    status: 'sent' | 'declined' | 'expired' | 'failed';
    messageId: string | null;
    errorCode: string | null;
    /** epoch ms the request was made */
    requestedAt: number;
}

export interface SendApprovalDeps {
    /** Renderer push: MCP_EVENTS.approvalRequested (McpApprovalView) / MCP_EVENTS.approvalResolved ({ id, status }). */
    emit(channel: string, payload: unknown): void;
    /** Not revoked, not expired. Asked when the person approves. */
    isConnectionValid(connectionId: string): boolean;
    /** The number of requests waiting for the person changed (taskbar flash, tray tooltip). */
    onPendingCountChanged?(count: number): void;
    /** A request ended with no call of the agent waiting for it any more: the activity log learns how it ended. */
    onAnsweredLate?(done: LateApproval): void;
    /** Clock, epoch ms. Default Date.now(). */
    now?(): number;
    /** Default: the mcp_approval_wait_s / mcp_approval_expire_min settings (45 s / 15 min). */
    settings?: SendApprovalSettings;
    /** Longest a send may run before the approval is marked failed. Default 90 s, 0 = no limit. */
    sendTimeoutMs?: number;
    /** Longest an approved workflow run may take before the approval is marked failed. Default 310 s, 0 = no limit. */
    runTimeoutMs?: number;
}

/** What the IPC layer attaches to the shared instance (getSendApprovalService). Every part is optional. */
export interface SendApprovalHooks {
    emit?: SendApprovalDeps['emit'];
    onPendingCountChanged?: SendApprovalDeps['onPendingCountChanged'];
    onAnsweredLate?: SendApprovalDeps['onAnsweredLate'];
    /** Replaces the default check (McpConnectionService: not revoked, not expired). */
    isConnectionValid?: SendApprovalDeps['isConnectionValid'];
}
