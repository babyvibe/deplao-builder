/**
 * Pure parts of the approval cards (docs/mcp/design.md 6.4): the list of cards and how it changes, the payloads sent back
 * to the main process, how an `mcp:approvals:decide` answer is read, and the small texts. A card asks either to send a
 * message (send_message) or to run a workflow (run_workflow). No React, no Electron: approvalsController.ts wires these
 * to ipc.mcp and the components only draw them.
 */
import { formatNumber, tr } from '../../../../shared/i18n';
import { normalizeChannel, type Channel } from '../../../../configs/channels/channelConfig';
import type {
  McpApprovalAttachmentView,
  McpApprovalDecision,
  McpApprovalStatus,
  McpApprovalView,
  McpWorkflowRunSummary,
} from '../../../../shared/mcp/types';

/** What a request asks for. */
export type ApprovalKind = 'message' | 'workflow';

/** Requests from before workflow runs had cards carry no kind: they are messages. */
export function kindOf(view: Pick<McpApprovalView, 'kind'>): ApprovalKind {
  return view.kind === 'workflow' ? 'workflow' : 'message';
}

/** Most cards drawn at once; the rest wait behind a "Còn N yêu cầu" line. */
export const MAX_VISIBLE_CARDS = 3;
/** Exit animation of a card (ui-motion: out is shorter than in). The entry is removed right after. */
export const EXIT_MS = 120;
/** A card that closed by itself (expired, closed elsewhere, refused with a reason) stays this long so the reason can be read. */
export const CLOSED_LINGER_MS = 4_000;

// ─── Cards ───────────────────────────────────────────────────────────────────

export interface ApprovalClosed {
  /** 'notice' fades away by itself; 'failed' (approved, but the platform did not send it) waits for the person's "Đóng". */
  kind: 'notice' | 'failed';
  message: string;
}

/** One card on screen: what the main process sent plus this window's own state. */
export interface ApprovalEntry {
  view: McpApprovalView;
  /** The person's answer is being carried out: buttons locked, spinner on the one that was pressed. */
  deciding: 'approve' | 'decline' | null;
  /** Why the last answer did not go through while the request still waits (shown under the text). */
  error: string | null;
  /** The request no longer waits for the person. */
  closed: ApprovalClosed | null;
  /** The exit animation is running; the entry is removed right after. */
  leaving: boolean;
}

export function newEntry(view: McpApprovalView): ApprovalEntry {
  return { view, deciding: null, error: null, closed: null, leaving: false };
}

/** Oldest request first: it expires first, and a new one never pushes the card the person is reading. */
export function sortEntries(entries: ApprovalEntry[]): ApprovalEntry[] {
  return [...entries].sort((a, b) => (a.view.createdAt - b.view.createdAt) || a.view.id.localeCompare(b.view.id));
}

/** The first MAX_VISIBLE_CARDS cards, and how many more wait behind them. */
export function splitVisible(entries: ApprovalEntry[], max: number = MAX_VISIBLE_CARDS): { shown: ApprovalEntry[]; hidden: number } {
  return { shown: entries.slice(0, max), hidden: Math.max(0, entries.length - max) };
}

// ─── How the list changes ────────────────────────────────────────────────────

export type ApprovalAction =
  /** approvalsList(): everything that waits right now. */
  | { type: 'sync'; approvals: McpApprovalView[] }
  /** mcp:approvalRequested */
  | { type: 'requested'; approval: McpApprovalView }
  /** mcp:approvalResolved */
  | { type: 'resolved'; id: string; status: McpApprovalStatus }
  /** The person pressed Gửi / Từ chối. */
  | { type: 'deciding'; id: string; mode: 'approve' | 'decline' }
  /** What approvalsDecide answered. */
  | { type: 'answered'; id: string; outcome: DecisionOutcome }
  /** Start the exit animation ("Đóng", or the reason has been on screen long enough). */
  | { type: 'close'; id: string }
  /** The exit animation is over. */
  | { type: 'remove'; id: string };

/** Notice of a request that closed while the card was on screen, by its final status. null = nothing worth saying. */
export function resolvedNotice(status: McpApprovalStatus): string | null {
  switch (status) {
    case 'expired': return tr('Yêu cầu đã hết hạn, AI cần gửi lại.');
    case 'declined':
    case 'failed': return tr('Yêu cầu này đã đóng.');
    default: return null;
  }
}

/** Keeps the same array when `change` leaves the entry as it is, so React does not redraw for nothing. */
function patch(state: ApprovalEntry[], id: string, change: (entry: ApprovalEntry) => ApprovalEntry): ApprovalEntry[] {
  let touched = false;
  const next = state.map((entry) => {
    if (entry.view.id !== id) return entry;
    const changed = change(entry);
    if (changed !== entry) touched = true;
    return changed;
  });
  return touched ? next : state;
}

function syncEntries(state: ApprovalEntry[], incoming: McpApprovalView[]): ApprovalEntry[] {
  const listed = new Set(incoming.map((view) => view.id));
  let changed = false;
  const kept = state.map((entry) => {
    if (listed.has(entry.view.id) || entry.deciding || entry.closed || entry.leaving) return entry;
    changed = true;
    // It is no longer pending: answered or expired while this window was not listening. An error the person has not
    // read yet stays on screen as the reason.
    return entry.error
      ? { ...entry, error: null, closed: { kind: 'notice' as const, message: entry.error } }
      : { ...entry, leaving: true };
  });
  const known = new Set(state.map((entry) => entry.view.id));
  const added = incoming.filter((view) => !known.has(view.id)).map(newEntry);
  if (!changed && added.length === 0) return state;
  return sortEntries([...kept, ...added]);
}

function answerEntry(entry: ApprovalEntry, outcome: DecisionOutcome): ApprovalEntry {
  switch (outcome.kind) {
    case 'done':
      return { ...entry, deciding: null, error: null, leaving: true };
    case 'sendFailed':
      return { ...entry, deciding: null, error: null, closed: { kind: 'failed', message: outcome.message } };
    case 'rejected':
      return outcome.closed
        ? { ...entry, deciding: null, error: null, closed: { kind: 'notice', message: outcome.message } }
        : { ...entry, deciding: null, error: outcome.message };
  }
}

export function approvalsReducer(state: ApprovalEntry[], action: ApprovalAction): ApprovalEntry[] {
  switch (action.type) {
    case 'sync':
      return syncEntries(state, action.approvals);
    case 'requested':
      return state.some((entry) => entry.view.id === action.approval.id) ? state : sortEntries([...state, newEntry(action.approval)]);
    case 'resolved':
      return patch(state, action.id, (entry) => {
        // The answer of the person's own click follows and decides what to show; a failed send stays until "Đóng".
        if (entry.deciding || entry.leaving || entry.closed || action.status === 'pending') return entry;
        if (action.status === 'sent') return { ...entry, leaving: true };
        const message = resolvedNotice(action.status);
        return message ? { ...entry, error: null, closed: { kind: 'notice', message } } : { ...entry, leaving: true };
      });
    case 'deciding':
      return patch(state, action.id, (entry) => (entry.deciding || entry.closed || entry.leaving ? entry : { ...entry, deciding: action.mode, error: null }));
    case 'answered':
      return patch(state, action.id, (entry) => answerEntry(entry, action.outcome));
    case 'close':
      return patch(state, action.id, (entry) => (entry.leaving || entry.deciding ? entry : { ...entry, leaving: true }));
    case 'remove':
      return state.some((entry) => entry.view.id === action.id) ? state.filter((entry) => entry.view.id !== action.id) : state;
  }
}

// ─── What the person's answer sends ──────────────────────────────────────────

/** Line breaks of a textarea value are always "\n"; the agent may have written "\r\n". */
function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** True when the person changed the text the agent wrote. */
export function textChanged(original: string, current: string): boolean {
  return normalizeNewlines(original) !== normalizeNewlines(current);
}

/**
 * Gửi. The edited text goes back only when it changed (the agent then reads exactly what was sent, nothing is rewritten
 * when the person did not touch it). The text is not trimmed: it is what the person sees.
 */
export function buildApproveDecision(view: Pick<McpApprovalView, 'id' | 'text'>, text: string): McpApprovalDecision {
  return textChanged(view.text, text) ? { id: view.id, approve: true, text } : { id: view.id, approve: true };
}

/** Từ chối. The reason is one line; empty = no `note` key at all. */
export function buildDeclineDecision(view: Pick<McpApprovalView, 'id'>, note: string): McpApprovalDecision {
  const clean = note.replace(/\s+/g, ' ').trim();
  return clean ? { id: view.id, approve: false, note: clean } : { id: view.id, approve: false };
}

/** Nothing to send: no text (blanks do not count) and no attachment. The service refuses it too (INVALID_DECISION). */
export function isEmptyApproval(view: Pick<McpApprovalView, 'attachments'>, text: string): boolean {
  return text.trim() === '' && view.attachments.length === 0;
}

// ─── How an answer is read ───────────────────────────────────────────────────

/**
 * done       sent or declined (or the workflow ran with every step through): the card goes away.
 * sendFailed approved, but the platform did not send it (account offline, platform error), or the workflow could not
 *            start or stopped on a step: the card stays with the reason and a "Đóng" button, no second try is offered.
 * rejected   the call itself failed. `closed` = the request no longer waits for the person (card goes away after the
 *            reason was read); otherwise it still waits and the person can try again.
 */
export type DecisionOutcome =
  | { kind: 'done'; status: 'sent' | 'declined' }
  | { kind: 'sendFailed'; message: string }
  | { kind: 'rejected'; message: string; closed: boolean };

/** Codes of a failed call after which the request is certainly not pending any more (SendApprovalError in the service). */
const CLOSED_CODES: readonly string[] = ['NOT_FOUND', 'ALREADY_DECIDED', 'EXPIRED'];

/** One line, cut to `max`. */
function oneLine(value: unknown, max = 300): string {
  return (typeof value === 'string' ? value : '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function genericFailure(): string {
  return tr('Chưa xử lý được yêu cầu. Thử lại nhé.');
}

function codeMessage(code: string): string {
  switch (code) {
    case 'NOT_FOUND': return tr('Không tìm thấy yêu cầu này (có thể đã quá hạn).');
    case 'ALREADY_DECIDED': return tr('Yêu cầu này đã được xử lý.');
    case 'EXPIRED': return tr('Yêu cầu đã hết hạn, AI cần gửi lại.');
    case 'INVALID_DECISION': return tr('Yêu cầu không hợp lệ. Hãy kiểm tra lại nội dung.');
    default: return genericFailure();
  }
}

/** "Không gửi được: <English text from the platform>". The platform text is shown as it is. */
export function sendFailedText(error: unknown): string {
  const text = oneLine(error);
  return text ? tr('Không gửi được: {{error}}', { error: text }) : tr('Không gửi được tin nhắn.');
}

/**
 * An approved workflow that did not run, by the service's code. The service writes its reason for the agent in English
 * ("… could not be started. Reason: <why>"); only the part after "Reason:" is shown, as it is.
 */
export function runFailedText(code: unknown, error: unknown): string {
  if (code === 'CONNECTION_INVALID') return tr('Kết nối của AI này đã bị ngắt hoặc hết hạn, workflow không chạy.');
  if (code === 'RUN_TIMEOUT') return tr('Workflow chạy quá lâu, chưa biết kết quả. Xem lịch sử chạy trước khi chạy lại.');
  const text = oneLine(error);
  const marker = text.indexOf('Reason:');
  const reason = marker >= 0 ? text.slice(marker + 'Reason:'.length).trim() : '';
  return reason ? tr('Không chạy được workflow: {{error}}', { error: reason }) : tr('Không chạy được workflow.');
}

/**
 * What went wrong in a workflow run that did start, from its summary; null when every step went through (or the reply
 * carries no summary). The step label and the error are the workflow's own words.
 */
export function runProblemText(run: unknown): string | null {
  if (!run || typeof run !== 'object') return null;
  const summary = run as Partial<McpWorkflowRunSummary>;
  if (summary.status === 'success') return null;
  const step = oneLine(summary.failedStep, 80);
  const error = oneLine(summary.error, 160);
  const failed = typeof summary.failedSteps === 'number' && Number.isFinite(summary.failedSteps) ? Math.max(1, Math.floor(summary.failedSteps)) : 1;
  if (summary.status === 'partial') {
    if (step && error) return tr('Workflow chạy xong, {{count}} bước lỗi. Bước "{{step}}": {{error}}', { count: failed, step, error });
    if (step) return tr('Workflow chạy xong, {{count}} bước lỗi, đầu tiên là bước "{{step}}".', { count: failed, step });
    return tr('Workflow chạy xong, {{count}} bước lỗi.', { count: failed });
  }
  if (summary.status === 'error') {
    if (step && error) return tr('Workflow dừng vì lỗi ở bước "{{step}}": {{error}}', { step, error });
    if (step) return tr('Workflow dừng vì lỗi ở bước "{{step}}".', { step });
    if (error) return tr('Workflow dừng vì lỗi: {{error}}', { error });
    return tr('Workflow dừng vì lỗi. Xem lịch sử chạy của workflow.');
  }
  return tr('Workflow đã chạy nhưng chưa rõ kết quả. Xem lịch sử chạy của workflow.');
}

/**
 * Reads what ipc.mcp.approvalsDecide answered:
 * { success: true, status: 'sent' | 'declined', run? }, { success: true, status: 'failed', error, code },
 * { success: false, error, code } (NOT_FOUND, ALREADY_DECIDED, EXPIRED, INVALID_DECISION: Vietnamese message).
 * `kind` picks the words: a workflow that ran with failed steps keeps its card open with what went wrong.
 */
export function interpretDecision(res: unknown, kind: ApprovalKind = 'message'): DecisionOutcome {
  const reply = (res && typeof res === 'object' ? res : {}) as { success?: boolean; status?: string; error?: unknown; code?: unknown; run?: unknown };
  if (reply.success === true) {
    if (reply.status === 'sent') {
      const problem = kind === 'workflow' ? runProblemText(reply.run) : null;
      return problem ? { kind: 'sendFailed', message: problem } : { kind: 'done', status: 'sent' };
    }
    if (reply.status === 'declined') return { kind: 'done', status: 'declined' };
    if (reply.status === 'failed') {
      return { kind: 'sendFailed', message: kind === 'workflow' ? runFailedText(reply.code, reply.error) : sendFailedText(reply.error) };
    }
    if (reply.status === 'expired') return { kind: 'rejected', message: codeMessage('EXPIRED'), closed: true };
    return { kind: 'rejected', message: genericFailure(), closed: false };
  }
  const code = typeof reply.code === 'string' ? reply.code : '';
  return { kind: 'rejected', message: oneLine(reply.error) || codeMessage(code), closed: CLOSED_CODES.includes(code) };
}

/** The part of ipc.mcp the answer needs. */
export interface DecideApi {
  approvalsDecide: (decision: McpApprovalDecision) => Promise<unknown>;
}

/** Sends the answer and reads the reply. Never throws: a failed call is a `rejected` outcome that leaves the request pending. */
export async function sendDecision(
  api: DecideApi | null | undefined,
  decision: McpApprovalDecision,
  kind: ApprovalKind = 'message',
): Promise<DecisionOutcome> {
  if (!api) return { kind: 'rejected', message: genericFailure(), closed: false };
  try {
    return interpretDecision(await api.approvalsDecide(decision), kind);
  } catch {
    return { kind: 'rejected', message: genericFailure(), closed: false };
  }
}

// ─── Small texts ─────────────────────────────────────────────────────────────

/** "Hết hạn sau 12 phút". Under a minute: "Sắp hết hạn". */
export function expiryHint(expiresAt: number, now: number): string {
  const left = expiresAt - now;
  if (!(left > 0)) return tr('Đã hết hạn');
  const minutes = Math.floor(left / 60_000);
  if (minutes < 1) return tr('Sắp hết hạn');
  if (minutes < 60) return tr('Hết hạn sau {{count}} phút', { count: minutes });
  return tr('Hết hạn sau {{count}} giờ', { count: Math.floor(minutes / 60) });
}

/** Size of an attachment: "820 B", "48 KB", "1,5 MB" (separator by language). Empty when the size is unknown (0). */
export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${Math.floor(bytes)} B`;
  if (bytes < 1024 * 1024) return `${formatNumber(Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${formatNumber(mb, { maximumFractionDigits: mb < 10 ? 1 : 0 })} MB`;
}

/** An image the card can draw as a thumbnail: it has a small data: preview. */
export function hasThumbnail(att: Pick<McpApprovalAttachmentView, 'previewDataUrl'>): boolean {
  return typeof att.previewDataUrl === 'string' && att.previewDataUrl.startsWith('data:image/');
}

/** Name of the key that sends from the text field. */
export function sendShortcutLabel(): string {
  const platform = typeof navigator !== 'undefined' ? `${navigator.platform || ''} ${navigator.userAgent || ''}` : '';
  return /mac|iphone|ipad/i.test(platform) ? '⌘+Enter' : 'Ctrl+Enter';
}

/** Read by screen readers when a new request arrives (no sound, no system notification). */
export function approvalAnnouncement(view: Pick<McpApprovalView, 'kind' | 'workflow' | 'connectionName' | 'threadName'>): string {
  if (kindOf(view) === 'workflow') {
    return tr('{{name}} muốn chạy workflow {{workflow}}', { name: view.connectionName, workflow: view.workflow?.name || '' });
  }
  return tr('{{name}} muốn gửi tin tới {{thread}}', { name: view.connectionName, thread: view.threadName });
}

// ─── Workflow cards ──────────────────────────────────────────────────────────

/** Channel of a workflow as the app names it (old workflows say 'telegram' or nothing, which the engine reads like this). */
export function workflowChannel(channel: string | undefined): Channel {
  return channel === 'telegram' ? 'telegram_user' : normalizeChannel(channel);
}

/** What the run starts from, in words. */
export function workflowTriggerLabel(trigger: 'manual' | 'api'): string {
  return trigger === 'api' ? tr('Gọi qua API') : tr('Chạy bằng tay');
}

/** Steps the card does not list: the service sends the first ones in run order plus the full count. */
export function hiddenStepCount(workflow: { steps: unknown[]; stepCount: number }): number {
  const total = Number.isFinite(workflow.stepCount) ? workflow.stepCount : workflow.steps.length;
  return Math.max(0, total - workflow.steps.length);
}

/** Account that sends, in the shape the account avatar takes (the store account, or what the request says about it). */
export interface SenderAccount {
  zalo_id: string;
  full_name: string;
  avatar_url: string;
  channel?: Channel;
}

export function fallbackSender(view: Pick<McpApprovalView, 'accountId' | 'accountName' | 'channel'>): SenderAccount {
  return { zalo_id: view.accountId, full_name: view.accountName || view.accountId, avatar_url: '', channel: view.channel as Channel };
}

/** Thread type the chat view takes: 1 = group, 0 = one to one. */
export function threadTypeOf(view: Pick<McpApprovalView, 'isGroup'>): 0 | 1 {
  return view.isGroup ? 1 : 0;
}
