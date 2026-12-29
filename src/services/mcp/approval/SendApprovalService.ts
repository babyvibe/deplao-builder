/**
 * SendApprovalService: the queue of what an AI agent wants to do while the person approves each one in Deplao: messages
 * (send_message) and workflow runs (run_workflow) (docs/mcp/design.md §6.4, docs/mcp/tools.md §3.3, §3.6, docs/mcp/plan.md B2).
 *
 * Pure in-memory and free of Electron: everything it touches (renderer events, taskbar / tray count, connection check,
 * settings, clock) is injected, so tests build their own instance. Production uses getSendApprovalService().
 *
 *   request()             the tool stores the message and waits up to mcp_approval_wait_s (45 s) for the person. After that
 *                         the agent gets 'pending' + approvalId and polls get_send_status. The approval itself lives until
 *                         mcp_approval_expire_min (15 min): aborting the agent's call never cancels it.
 *   requestWorkflowRun()  the same for a workflow run (polled with get_workflow_run_status).
 *   decide()              the person's click (IPC mcp:approvals:decide): approve (a message's text may be edited) or decline
 *                         (optional note).
 *   get()                 status for the agent, only for the connection that asked. Finished results are kept for one hour.
 *
 * Life of a request: pending → sending (sending the message / running the workflow) → sent | failed, or
 * pending → declined | expired | failed. Every final state emits mcp:approvalResolved once. Message text is never logged.
 */
import * as crypto from 'crypto';
import Logger from '../../../utils/Logger';
import { tr } from '../../../shared/i18n';
import {
    MCP_EVENTS,
    type McpApprovalDecision, type McpApprovalStatus, type McpApprovalView, type McpWorkflowRunSummary,
} from '../../../shared/mcp/types';
import { getMcpSettingInt } from '../settings';
import { cleanError, cleanNote, oneLine, toAttachmentView } from './text';
import { DeadlineTimer, unrefTimer, withTimeout } from './timers';
import {
    SendApprovalError,
    type LateApproval, type SendApprovalDecisionResult, type SendApprovalDeps, type SendApprovalDisplay, type SendApprovalErrorCode,
    type SendApprovalHooks, type SendApprovalInput, type SendApprovalOptions, type SendApprovalOutcome,
    type SendApprovalSettings, type SendApprovalStatusView, type WorkflowApprovalInput,
} from './types';

export { SendApprovalError } from './types';
export type {
    LateApproval, SendApprovalAttachment, SendApprovalDecisionResult, SendApprovalDeps, SendApprovalDisplay, SendApprovalErrorCode,
    SendApprovalHooks, SendApprovalInput, SendApprovalOptions, SendApprovalOutcome, SendApprovalSendContext,
    SendApprovalSettings, SendApprovalStatusView, WorkflowApprovalInput, WorkflowApprovalRunResult,
} from './types';

/** Requests of one connection that may wait for the person at the same time. The next one is refused at once. */
export const MAX_PENDING_PER_CONNECTION = 20;
/** How long a finished result stays readable through get(). */
export const FINISHED_RETENTION_MS = 60 * 60 * 1000;
export const DEFAULT_WAIT_MS = 45_000;
export const DEFAULT_EXPIRE_MS = 15 * 60_000;
export const DEFAULT_SEND_TIMEOUT_MS = 90_000;
/** A run through the API gives up after 300 s by itself, with its own error: this only catches a run that never answers. */
export const DEFAULT_RUN_TIMEOUT_MS = 310_000;
/** Claude Code cuts a tool call after 240 s: waiting longer than that only wastes the call. */
const MAX_WAIT_S = 240;
const MAX_EXPIRE_MIN = 24 * 60;

type FinalStatus = Exclude<McpApprovalStatus, 'pending'>;
type EntryState = 'pending' | 'sending' | FinalStatus;

interface Entry {
    id: string;
    kind: 'message' | 'workflow';
    connectionId: string;
    state: EntryState;
    /** epoch ms */
    expiresAt: number;
    /** epoch ms, set when the request reaches a final state. */
    finishedAt: number;
    /** Card data. Dropped when the request ends (image previews can be large). */
    view: McpApprovalView | null;
    send: SendApprovalInput['send'] | null;
    /** Workflow requests: starts the run. */
    runner: WorkflowApprovalInput['run'] | null;
    payloads: unknown[];
    /** The agent's text while pending, the text that went out once sent. */
    text: string;
    messageId?: string | null;
    note?: string;
    error?: string;
    code?: SendApprovalErrorCode;
    /** Workflow run that was carried out: what the agent reads, and what the card says. */
    result?: Record<string, unknown>;
    run?: McpWorkflowRunSummary;
    /** Resolvers of the request() calls still waiting (normally one). */
    waiters: Set<(outcome: SendApprovalOutcome) => void>;
}

/** Text the agent reads: English, one line each. */
const MSG = {
    incomplete: 'The approval request is incomplete: connection, account, conversation and sender are required.',
    incompleteRun: 'The approval request is incomplete: connection, workflow and runner are required.',
    empty: 'A message needs text or at least one attachment.',
    tooMany: `Too many requests from this connection are already waiting for approval in Deplao (limit ${MAX_PENDING_PER_CONNECTION}). Wait until the person answers some of them, then try again.`,
    connectionInvalid: 'This connection was revoked or has expired in Deplao, so the message was not sent.',
    connectionInvalidRun: 'This connection was revoked or has expired in Deplao, so the workflow was not run.',
    sendTimeout: 'The chat channel did not answer in time. The message may or may not have been sent: check the conversation in Deplao before sending it again.',
    runTimeout: 'The workflow did not finish in time. It may still be running: check its run history in Deplao before you run it again.',
    revoked: 'The connection was revoked in Deplao.',
    sendFailed: (reason: string): string => `The person approved the message, but Deplao could not send it.${reason ? ` Reason: ${reason}` : ''}`,
    runFailed: (reason: string): string => `The person approved the run, but the workflow could not be started.${reason ? ` Reason: ${reason}` : ''}`,
};

function refusal(code: SendApprovalErrorCode, error: string): SendApprovalOutcome {
    return { status: 'failed', error, code };
}

function newApprovalId(): string {
    return `apr_${crypto.randomBytes(12).toString('hex')}`;
}

function cloneView(view: McpApprovalView): McpApprovalView {
    const copy: McpApprovalView = { ...view, attachments: view.attachments.map(a => ({ ...a })) };
    if (view.workflow) {
        copy.workflow = {
            ...view.workflow,
            accountIds: [...view.workflow.accountIds],
            steps: view.workflow.steps.map(step => ({ ...step })),
            input: view.workflow.input.map(field => ({ ...field })),
        };
    }
    return copy;
}

function clamp(n: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, n));
}

/** Seconds / minutes from the settings, held inside sane limits (an expiry of 0 would expire every request at once). */
function productionSettings(): SendApprovalSettings {
    return {
        waitMs: () => clamp(getMcpSettingInt('mcp_approval_wait_s'), 0, MAX_WAIT_S) * 1000,
        expireMs: () => clamp(getMcpSettingInt('mcp_approval_expire_min'), 1, MAX_EXPIRE_MIN) * 60_000,
    };
}

export class SendApprovalService {
    /** Insertion order = creation order, which is the order list() returns. */
    private readonly entries = new Map<string, Entry>();
    private readonly timer: DeadlineTimer;
    private readonly settings: SendApprovalSettings;
    private disposed = false;

    constructor(private readonly deps: SendApprovalDeps) {
        this.settings = deps.settings ?? productionSettings();
        this.timer = new DeadlineTimer(() => this.sweep(), () => this.now());
    }

    // ── For the tool (send_message, get_send_status) ────────────────────────

    /**
     * Stores the message, shows the card, then waits for the person. Resolves with sent / declined / failed / expired as
     * soon as the person answers, or with 'pending' after the wait (or when `opts.signal` aborts). Never rejects: a refused
     * request (too many waiting, nothing to send) resolves with status 'failed' and a `code`.
     */
    request(input: SendApprovalInput, opts: SendApprovalOptions = {}): Promise<SendApprovalOutcome> {
        this.sweep();
        const connectionId = String(input?.connection?.id ?? '');
        const accountId = String(input?.accountId ?? '');
        const threadId = String(input?.threadId ?? '');
        if (!connectionId || !accountId || !threadId || typeof input?.send !== 'function') {
            return Promise.resolve(refusal('INVALID_REQUEST', MSG.incomplete));
        }
        const text = typeof input.text === 'string' ? input.text : '';
        const attachments = Array.isArray(input.attachments) ? input.attachments : [];
        if (text.trim() === '' && attachments.length === 0) {
            return Promise.resolve(refusal('INVALID_REQUEST', MSG.empty));
        }
        if (this.countPending(connectionId) >= MAX_PENDING_PER_CONNECTION) {
            return Promise.resolve(refusal('TOO_MANY_PENDING', MSG.tooMany));
        }

        const now = this.now();
        const id = newApprovalId();
        const expiresAt = now + this.expireMs();
        const display: Partial<SendApprovalDisplay> = input.display || {};
        const view: McpApprovalView = {
            id,
            connectionId,
            connectionName: oneLine(input.connection.name, 100),
            clientId: oneLine(input.connection.clientId, 64) || 'other',
            accountId,
            accountName: oneLine(display.accountName, 200),
            channel: oneLine(display.channel, 40),
            threadId,
            threadName: oneLine(display.threadName, 200),
            threadAvatar: display.threadAvatar ? String(display.threadAvatar) : null,
            isGroup: display.isGroup === true,
            ...(display.isPublic === true ? { isPublic: true } : {}),
            text,
            attachments: attachments.map(toAttachmentView),
            replyToMessageId: input.replyToMessageId ? String(input.replyToMessageId) : null,
            createdAt: now,
            expiresAt,
        };
        return this.enqueue({
            id,
            kind: 'message',
            connectionId,
            state: 'pending',
            expiresAt,
            finishedAt: 0,
            view,
            send: input.send,
            runner: null,
            payloads: attachments.map(a => (a as { payload?: unknown } | null | undefined)?.payload),
            text,
            waiters: new Set(),
        }, opts);
    }

    /**
     * A workflow run that waits for the person, like request(): resolves with 'sent' (the run was carried out: `result`),
     * declined / failed / expired as soon as there is an answer, or 'pending' after the wait (`approved` when the run is
     * going on right now). Never rejects.
     */
    requestWorkflowRun(input: WorkflowApprovalInput, opts: SendApprovalOptions = {}): Promise<SendApprovalOutcome> {
        this.sweep();
        const connectionId = String(input?.connection?.id ?? '');
        const workflow = input?.workflow;
        const workflowId = String(workflow?.workflowId ?? '');
        if (!connectionId || !workflowId || typeof input?.run !== 'function') {
            return Promise.resolve(refusal('INVALID_REQUEST', MSG.incompleteRun));
        }
        if (this.countPending(connectionId) >= MAX_PENDING_PER_CONNECTION) {
            return Promise.resolve(refusal('TOO_MANY_PENDING', MSG.tooMany));
        }

        const now = this.now();
        const id = newApprovalId();
        const expiresAt = now + this.expireMs();
        const view: McpApprovalView = {
            id,
            kind: 'workflow',
            workflow: {
                workflowId,
                name: oneLine(workflow.name, 200),
                description: oneLine(workflow.description, 400),
                trigger: workflow.trigger === 'api' ? 'api' : 'manual',
                channel: oneLine(workflow.channel, 40),
                accountIds: (Array.isArray(workflow.accountIds) ? workflow.accountIds : []).map(String).slice(0, 50),
                steps: (Array.isArray(workflow.steps) ? workflow.steps : []).slice(0, 20)
                    .map(step => ({ type: oneLine(step?.type, 80), label: oneLine(step?.label, 120) })),
                stepCount: Math.max(0, Math.floor(Number(workflow.stepCount) || 0)),
                input: (Array.isArray(workflow.input) ? workflow.input : []).slice(0, 20)
                    .map(field => ({ key: oneLine(field?.key, 80), value: oneLine(field?.value, 300) })),
                inputMore: Math.max(0, Math.floor(Number(workflow.inputMore) || 0)),
            },
            connectionId,
            connectionName: oneLine(input.connection.name, 100),
            clientId: oneLine(input.connection.clientId, 64) || 'other',
            accountId: '',
            accountName: '',
            channel: oneLine(workflow.channel, 40),
            threadId: '',
            threadName: '',
            threadAvatar: null,
            isGroup: false,
            text: '',
            attachments: [],
            replyToMessageId: null,
            createdAt: now,
            expiresAt,
        };
        return this.enqueue({
            id,
            kind: 'workflow',
            connectionId,
            state: 'pending',
            expiresAt,
            finishedAt: 0,
            view,
            send: null,
            runner: input.run,
            payloads: [],
            text: '',
            waiters: new Set(),
        }, opts);
    }

    /** Stores a new request, shows its card and waits for the person. */
    private enqueue(entry: Entry, opts: SendApprovalOptions): Promise<SendApprovalOutcome> {
        this.entries.set(entry.id, entry);
        // The waiter is registered before anything is emitted, so an answer given from inside an event handler still arrives.
        const outcome = this.waitFor(entry, this.waitMs(), opts.signal);
        this.scheduleDeadline();
        // Count first, then the event: an answer given from inside the event handler then still reads as 1, then 0.
        this.notifyPendingCount();
        this.safeEmit(MCP_EVENTS.approvalRequested, cloneView(entry.view!));
        Logger.debug(`[MCP] approval ${entry.id} (${entry.kind}) requested (connection ${entry.connectionId})`);
        return outcome;
    }

    /**
     * Status of a request, only for the connection that made it (null for an unknown id, a forgotten one, or one that
     * belongs to another connection: all look the same to the agent). A request that is being sent right now reads 'pending'.
     */
    get(approvalId: string, connectionId: string): SendApprovalStatusView | null {
        this.sweep();
        const entry = this.entries.get(String(approvalId));
        if (!entry || entry.connectionId !== String(connectionId)) return null;
        const expiresAt = entry.expiresAt;
        const kind = entry.kind;
        switch (entry.state) {
            case 'sent':
                return kind === 'workflow'
                    ? { kind, status: 'sent', result: entry.result ?? {}, expiresAt }
                    : { kind, status: 'sent', messageId: entry.messageId ?? null, text: entry.text, expiresAt };
            case 'declined':
                return entry.note ? { kind, status: 'declined', note: entry.note, expiresAt } : { kind, status: 'declined', expiresAt };
            case 'failed':
                return { kind, status: 'failed', error: entry.error, code: entry.code, expiresAt };
            case 'expired':
                return { kind, status: 'expired', expiresAt };
            case 'sending':
                return { kind, status: 'pending', approved: true, expiresAt };
            default:
                return { kind, status: 'pending', expiresAt };
        }
    }

    // ── For the person (IPC mcp:approvals:*) ────────────────────────────────

    /** Requests waiting for the person, oldest first. */
    list(): McpApprovalView[] {
        this.sweep();
        const out: McpApprovalView[] = [];
        for (const entry of this.entries.values()) {
            if (entry.state === 'pending' && entry.view) out.push(cloneView(entry.view));
        }
        return out;
    }

    /** Requests waiting for the person (not those already approved and being sent). */
    pendingCount(): number {
        this.sweep();
        return this.countPending();
    }

    /**
     * The person's answer. Approve sends the message (with the edited text, if any) or runs the workflow; decline closes it
     * with the optional note. A send or run that fails does not throw: the result has status 'failed' and an `error`. Rejects
     * with a SendApprovalError (Vietnamese message, shown to the person) for an unknown, expired or already answered request,
     * and for an edit that would leave nothing to send; in that last case the request stays pending.
     */
    async decide(decision: McpApprovalDecision): Promise<SendApprovalDecisionResult> {
        this.sweep();
        const raw = decision as { id?: unknown; approve?: unknown; text?: unknown; note?: unknown } | null | undefined;
        if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.approve !== 'boolean') {
            throw new SendApprovalError('INVALID_DECISION', tr('Yêu cầu duyệt không hợp lệ'));
        }
        const entry = this.entries.get(raw.id);
        if (!entry) throw new SendApprovalError('NOT_FOUND', tr('Không tìm thấy yêu cầu duyệt này (có thể đã quá hạn)'));
        if (entry.state === 'expired') throw new SendApprovalError('EXPIRED', tr('Yêu cầu đã hết hạn, AI cần gửi lại'));
        if (entry.state !== 'pending') throw new SendApprovalError('ALREADY_DECIDED', tr('Yêu cầu này đã được xử lý'));

        if (!raw.approve) {
            this.finalize(entry, 'declined', { note: cleanNote(raw.note) });
            return this.resultOf(entry);
        }
        if (entry.kind === 'workflow') return this.runApproved(entry);

        let finalText = entry.text;
        if (raw.text !== undefined && raw.text !== null) {
            if (typeof raw.text !== 'string') throw new SendApprovalError('INVALID_DECISION', tr('Yêu cầu duyệt không hợp lệ'));
            finalText = raw.text;
        }
        if (finalText.trim() === '') finalText = '';
        if (finalText === '' && (entry.view?.attachments.length ?? 0) === 0) {
            throw new SendApprovalError('INVALID_DECISION', tr('Tin nhắn trống: nhập nội dung hoặc giữ tệp đính kèm'));
        }
        if (!this.connectionValid(entry.connectionId)) {
            this.finalize(entry, 'failed', { error: MSG.connectionInvalid, code: 'CONNECTION_INVALID' });
            return this.resultOf(entry);
        }

        // From here to the first await nothing can interleave: a second click on the same card finds 'sending' and is refused.
        const send = entry.send!;
        const ctx = { approvalId: entry.id, attachments: entry.payloads };
        entry.state = 'sending';
        this.scheduleDeadline();
        this.notifyPendingCount();
        let work: Promise<{ messageId: string | null }>;
        try {
            work = Promise.resolve(send(finalText, ctx));
        } catch (err) {
            work = Promise.reject(err);
        }
        try {
            const result = await withTimeout(work, this.sendTimeoutMs(), () => new SendApprovalError('SEND_TIMEOUT', MSG.sendTimeout));
            const messageId = result && result.messageId !== undefined && result.messageId !== null ? String(result.messageId) : null;
            this.finalize(entry, 'sent', { messageId, text: finalText });
        } catch (err) {
            const timedOut = err instanceof SendApprovalError && err.code === 'SEND_TIMEOUT';
            this.finalize(entry, 'failed', {
                error: timedOut ? MSG.sendTimeout : MSG.sendFailed(cleanError(err)),
                code: timedOut ? 'SEND_TIMEOUT' : 'SEND_FAILED',
            });
        }
        return this.resultOf(entry);
    }

    /** Runs an approved workflow. Same steps as a message send, with the run's own timeout and wording. */
    private async runApproved(entry: Entry): Promise<SendApprovalDecisionResult> {
        if (!this.connectionValid(entry.connectionId)) {
            this.finalize(entry, 'failed', { error: MSG.connectionInvalidRun, code: 'CONNECTION_INVALID' });
            return this.resultOf(entry);
        }
        const run = entry.runner!;
        entry.state = 'sending';
        this.scheduleDeadline();
        this.notifyPendingCount();
        let work: ReturnType<typeof run>;
        try {
            work = Promise.resolve(run({ approvalId: entry.id }));
        } catch (err) {
            work = Promise.reject(err);
        }
        try {
            const done = await withTimeout(work, this.runTimeoutMs(), () => new SendApprovalError('RUN_TIMEOUT', MSG.runTimeout));
            this.finalize(entry, 'sent', { result: done?.data ?? {}, run: done?.summary });
        } catch (err) {
            const timedOut = err instanceof SendApprovalError && err.code === 'RUN_TIMEOUT';
            this.finalize(entry, 'failed', {
                error: timedOut ? MSG.runTimeout : MSG.runFailed(cleanError(err)),
                code: timedOut ? 'RUN_TIMEOUT' : 'RUN_FAILED',
            });
        }
        return this.resultOf(entry);
    }

    /**
     * A connection was revoked: every request of it that still waits for the person is closed as declined (the agent has
     * no token any more). A message being sent right now is not recalled. Returns how many requests were closed.
     */
    revokeConnection(connectionId: string): number {
        let closed = 0;
        for (const entry of [...this.entries.values()]) {
            if (entry.state === 'pending' && entry.connectionId === String(connectionId)) {
                this.finalize(entry, 'declined', { note: MSG.revoked });
                closed++;
            }
        }
        return closed;
    }

    /** Every connection was revoked ("Ngắt tất cả AI agent"). Returns how many requests were closed. */
    revokeAll(): number {
        let closed = 0;
        for (const entry of [...this.entries.values()]) {
            if (entry.state === 'pending') {
                this.finalize(entry, 'declined', { note: MSG.revoked });
                closed++;
            }
        }
        return closed;
    }

    /** Stops the timers and settles every waiting call as 'pending'. The instance is not used afterwards (tests, app quit). */
    dispose(): void {
        this.disposed = true;
        this.timer.stop();
        for (const entry of this.entries.values()) {
            for (const settle of [...entry.waiters]) settle(this.pendingOutcome(entry));
        }
        this.entries.clear();
    }

    // ── Waiting ─────────────────────────────────────────────────────────────

    /** Resolves with the final outcome, or with 'pending' when the wait ends or the agent's request is aborted. */
    private waitFor(entry: Entry, waitMs: number, signal?: AbortSignal): Promise<SendApprovalOutcome> {
        return new Promise<SendApprovalOutcome>(resolve => {
            let timer: ReturnType<typeof setTimeout> | null = null;
            const onAbort = (): void => settle(this.pendingOutcome(entry));
            const settle = (outcome: SendApprovalOutcome): void => {
                if (!entry.waiters.delete(settle)) return;
                if (timer !== null) clearTimeout(timer);
                signal?.removeEventListener('abort', onAbort);
                resolve(outcome);
            };
            entry.waiters.add(settle);
            if (signal?.aborted || !(waitMs > 0)) {
                settle(this.pendingOutcome(entry));
                return;
            }
            timer = setTimeout(() => settle(this.pendingOutcome(entry)), waitMs);
            unrefTimer(timer);
            signal?.addEventListener('abort', onAbort, { once: true });
        });
    }

    private pendingOutcome(entry: Entry): SendApprovalOutcome {
        return entry.state === 'sending'
            ? { status: 'pending', approvalId: entry.id, expiresAt: entry.expiresAt, approved: true }
            : { status: 'pending', approvalId: entry.id, expiresAt: entry.expiresAt };
    }

    private outcomeOf(entry: Entry): SendApprovalOutcome {
        switch (entry.state) {
            case 'sent':
                return entry.kind === 'workflow'
                    ? { status: 'sent', approvalId: entry.id, messageId: null, text: '', result: entry.result ?? {} }
                    : { status: 'sent', approvalId: entry.id, messageId: entry.messageId ?? null, text: entry.text };
            case 'declined':
                return entry.note
                    ? { status: 'declined', approvalId: entry.id, note: entry.note }
                    : { status: 'declined', approvalId: entry.id };
            case 'failed':
                return { status: 'failed', approvalId: entry.id, error: entry.error || 'Sending failed.', code: entry.code || 'SEND_FAILED' };
            case 'expired':
                return { status: 'expired', approvalId: entry.id, expiresAt: entry.expiresAt };
            default:
                return this.pendingOutcome(entry);
        }
    }

    private resultOf(entry: Entry): SendApprovalDecisionResult {
        switch (entry.state) {
            case 'sent':
                return entry.kind === 'workflow'
                    ? { status: 'sent', ...(entry.run ? { run: { ...entry.run } } : {}) }
                    : { status: 'sent', messageId: entry.messageId ?? null, text: entry.text };
            case 'declined':
                return entry.note ? { status: 'declined', note: entry.note } : { status: 'declined' };
            default:
                return { status: 'failed', error: entry.error || 'Sending failed.', code: entry.code || 'SEND_FAILED' };
        }
    }

    // ── State changes ───────────────────────────────────────────────────────

    /**
     * The one place a request reaches a final state: exactly once per request it emits mcp:approvalResolved, wakes the
     * agent's call and drops what is no longer needed. A second call for the same request does nothing.
     */
    private finalize(
        entry: Entry,
        status: FinalStatus,
        details: Partial<Pick<Entry, 'messageId' | 'text' | 'note' | 'error' | 'code' | 'result' | 'run'>> = {},
    ): void {
        if (entry.state !== 'pending' && entry.state !== 'sending') return;
        const wasPending = entry.state === 'pending';
        // Nobody waits any more: the agent's call ended with 'pending' (or was cut off), so it cannot log how this ended.
        const late: LateApproval | null = entry.waiters.size > 0 ? null : {
            approvalId: entry.id, kind: entry.kind, connectionId: entry.connectionId,
            accountId: entry.view?.accountId || null, threadId: entry.view?.threadId || null,
            status, messageId: details.messageId ?? null, errorCode: details.code ?? null, requestedAt: entry.view?.createdAt ?? this.now(),
        };
        entry.state = status;
        entry.finishedAt = this.now();
        Object.assign(entry, details);
        entry.view = null;
        entry.send = null;
        entry.runner = null;
        entry.payloads = [];
        this.scheduleDeadline();
        this.safeEmit(MCP_EVENTS.approvalResolved, { id: entry.id, status });
        // A request that was already approved left the count when it started sending.
        if (wasPending) this.notifyPendingCount();
        Logger.debug(`[MCP] approval ${entry.id} ${status}${entry.code ? ` (${entry.code})` : ''}`);
        const outcome = this.outcomeOf(entry);
        for (const settle of [...entry.waiters]) settle(outcome);
        if (late) this.notifyAnsweredLate(late);
    }

    /** Expires what ran out of time and forgets finished results older than an hour. Cheap: the maps hold a few dozen entries. */
    private sweep(): void {
        const now = this.now();
        for (const entry of [...this.entries.values()]) {
            if (entry.state === 'pending') {
                if (entry.expiresAt <= now) this.finalize(entry, 'expired');
            } else if (entry.state !== 'sending' && now - entry.finishedAt >= FINISHED_RETENTION_MS) {
                this.entries.delete(entry.id);
            }
        }
        this.scheduleDeadline();
    }

    /** One timer, set for the earliest expiry among the requests waiting for the person; none while nothing waits. */
    private scheduleDeadline(): void {
        let next: number | null = null;
        for (const entry of this.entries.values()) {
            if (entry.state === 'pending' && (next === null || entry.expiresAt < next)) next = entry.expiresAt;
        }
        this.timer.arm(next);
    }

    // ── Small helpers ───────────────────────────────────────────────────────

    private now(): number {
        return this.deps.now ? this.deps.now() : Date.now();
    }

    private waitMs(): number {
        const n = Number(this.settings.waitMs());
        return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : DEFAULT_WAIT_MS;
    }

    private expireMs(): number {
        const n = Number(this.settings.expireMs());
        return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_EXPIRE_MS;
    }

    private sendTimeoutMs(): number {
        const n = Number(this.deps.sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS);
        return Number.isFinite(n) && n > 0 ? n : 0;
    }

    private runTimeoutMs(): number {
        const n = Number(this.deps.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS);
        return Number.isFinite(n) && n > 0 ? n : 0;
    }

    private countPending(connectionId?: string): number {
        let n = 0;
        for (const entry of this.entries.values()) {
            if (entry.state === 'pending' && (connectionId === undefined || entry.connectionId === connectionId)) n++;
        }
        return n;
    }

    private connectionValid(connectionId: string): boolean {
        try {
            return !!this.deps.isConnectionValid(connectionId);
        } catch {
            return false;
        }
    }

    /** A broken hook (a closed window, a tray that is gone) must never change what happens to a request. */
    private safeEmit(channel: string, payload: unknown): void {
        if (this.disposed) return;
        try {
            this.deps.emit(channel, payload);
        } catch (err) {
            Logger.debug(`[MCP] approval event ${channel} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    private notifyAnsweredLate(done: LateApproval): void {
        if (this.disposed || !this.deps.onAnsweredLate) return;
        try {
            this.deps.onAnsweredLate(done);
        } catch (err) {
            Logger.debug(`[MCP] approval log hook failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    private notifyPendingCount(): void {
        if (this.disposed || !this.deps.onPendingCountChanged) return;
        try {
            this.deps.onPendingCountChanged(this.countPending());
        } catch (err) {
            Logger.debug(`[MCP] approval count hook failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
}

export default SendApprovalService;

// ─── Shared instance ─────────────────────────────────────────────────────────

/**
 * Not revoked, not expired: the default check of the shared instance. Looks the connection up the moment it is asked, so a
 * revoke or an expiry that happened while the card was open is noticed. A failing lookup counts as invalid (nothing is sent).
 */
export function defaultIsConnectionValid(connectionId: string): boolean {
    try {
        // Lazy: keeps this module importable without a database (tests).
        const Connections = require('../auth/McpConnectionService').default as typeof import('../auth/McpConnectionService').default;
        const connection = Connections.getInstance().get(connectionId);
        return !!connection && !connection.revokedAt && (!connection.expiresAt || connection.expiresAt > Date.now());
    } catch (err) {
        Logger.debug(`[MCP] approval connection check failed: ${err instanceof Error ? err.message : String(err)}`);
        return false;
    }
}

let shared: SendApprovalService | null = null;
let wiring: SendApprovalHooks = {};

/**
 * Attaches the app's side of the service: the renderer events (mcp:approvalRequested / mcp:approvalResolved), the pending
 * count (taskbar flash, tray tooltip), the activity log and, if wanted, another connection check. Safe to call before or after the first
 * getSendApprovalService(); later calls replace only the parts they pass.
 */
export function configureSendApprovalService(hooks: SendApprovalHooks): void {
    wiring = { ...wiring, ...hooks };
}

/** The instance of the app. Created on first use (no timer, no listener until a request comes in). */
export function getSendApprovalService(): SendApprovalService {
    if (!shared) {
        shared = new SendApprovalService({
            emit: (channel, payload) => wiring.emit?.(channel, payload),
            onPendingCountChanged: count => wiring.onPendingCountChanged?.(count),
            onAnsweredLate: done => wiring.onAnsweredLate?.(done),
            isConnectionValid: connectionId => (wiring.isConnectionValid ?? defaultIsConnectionValid)(connectionId),
        });
    }
    return shared;
}

/** Test: drop the shared instance (and its timers) and the wiring. */
export function resetSendApprovalServiceForTests(): void {
    shared?.dispose();
    shared = null;
    wiring = {};
}
