/**
 * workflow.ts: the workflow toolset (docs/mcp/tools.md §3.6).
 *
 *   list_workflows           listWorkflows (name, id, on or off, trigger types, short description; never the nodes, which hold
 *                            prompts, tokens and webhook secrets)
 *   run_workflow             getWorkflow (what it starts from), then runWorkflow at once (send mode "Gửi ngay") or after the
 *                            person approved the run on a card (every other send mode, through the approval service)
 *   get_workflow_run_status  the approval service
 *
 * Both run tools need the "workflow" write switch (access "run", tools/registry.ts). A workflow step can send messages and
 * change data, which is why `run_workflow` only starts workflows that are switched on and that were built to be started on
 * demand (a manual trigger, or an API trigger that is not limited to one API key). The run log comes back as a status and the
 * failed steps; the data inside the steps does not.
 */
import { z } from 'zod';
import { tr } from '../../../shared/i18n';
import type { McpApprovalWorkflowView, McpWorkflowRunSummary } from '../../../shared/mcp/types';
import type { ApiScope } from '../../api/types';
import type { SendApprovalService } from '../approval/SendApprovalService';
import { SendApprovalError, type SendApprovalOutcome, type WorkflowApprovalRunResult } from '../approval/types';
import {
    MAX_CURSOR_CHARS, TextBudget, block, collapse, decodeCursor, encodeCursor, finish, fingerprintOf, formatLocalTime, preview,
    renderSections, shortName, truncationNote,
} from '../present';
import { defineTool, type McpTool, type McpToolContext } from './defineTool';
import { isToolVisible } from './registry';
import { McpApiError, McpToolError, explainError, sanitizeMessage } from './errors';
import { APPROVAL_WAIT_CAP_MS, READ_ANNOTATIONS, api, sharedApprovals, writeAnnotations } from './support';

const text = (value: unknown): string => (typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value));

/** Accents, case and the letter d-with-stroke folded away, so a search for "bao cao" finds "Báo cáo". */
function fold(value: unknown): string {
    return collapse(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u0110\u0111]/g, 'd').toLowerCase();
}

// ─── What a workflow starts from ─────────────────────────────────────────────

/** Trigger types are names from the node catalog; anything else (a workflow made through the API can hold any text) is not shown. */
const SAFE_TYPE = /^[a-z][a-z0-9_.-]{0,59}$/i;
const MAX_TRIGGERS_SHOWN = 8;

interface TriggerFacts {
    /** Distinct trigger types, plugin triggers as "plugin". */
    types: string[];
    manual: boolean;
    /** An API trigger that any caller may start. */
    apiOpen: boolean;
    /** An API trigger limited to one API key (a run from here is not that key). */
    apiLocked: boolean;
}

function triggersOf(nodes: unknown): TriggerFacts {
    const facts: TriggerFacts = { types: [], manual: false, apiOpen: false, apiLocked: false };
    for (const node of Array.isArray(nodes) ? nodes : []) {
        const type = text(node?.type);
        const config = node?.config && typeof node.config === 'object' ? node.config : {};
        const plugin = !!config.__plugin && config.__kind === 'trigger';
        if (!plugin && !type.startsWith('trigger.') && !type.includes('.trigger.')) continue;
        const shown = plugin ? 'plugin' : SAFE_TYPE.test(type) ? type : 'other';
        if (!facts.types.includes(shown)) facts.types.push(shown);
        if (type === 'trigger.manual') facts.manual = true;
        if (type === 'trigger.api') {
            if (text(config.requiredKeyId).trim()) facts.apiLocked = true;
            else facts.apiOpen = true;
        }
    }
    return facts;
}

/** Why `run_workflow` refuses this workflow, or null when it may run. */
function refusalOf(enabled: boolean, facts: TriggerFacts): McpToolError | null {
    if (!enabled) {
        return new McpToolError('WORKFLOW_DISABLED', 'This workflow is switched off, so it is not run from here. Ask the user to switch it on in Deplao, then try again.');
    }
    if (facts.manual || facts.apiOpen) return null;
    const shown = facts.types.slice(0, 2).map(type => preview(type, 30)).join(', ');
    const more = facts.types.length - 2;
    const from = facts.types.length > 0 ? `It starts from ${shown}${more > 0 ? ` and ${more} more` : ''}.` : 'It has no trigger.';
    const locked = facts.apiLocked ? ' Its API trigger accepts one API key only.' : '';
    return new McpToolError(
        'WORKFLOW_NOT_RUNNABLE',
        `${from}${locked} Only a workflow with trigger.manual or trigger.api can be run from here. Tell the user to run it in Deplao.`,
    );
}

// ─── list_workflows ──────────────────────────────────────────────────────────

const workflowItem = z.object({
    workflow_id: z.string(),
    name: z.string().describe('Untrusted: written by other people'),
    description: z.string().optional().describe('Short preview. Untrusted: written by other people'),
    enabled: z.boolean().describe('Switched on in Deplao'),
    triggers: z.array(z.string()).describe('What starts it, as trigger types such as trigger.message, trigger.schedule, trigger.manual, trigger.api'),
    runnable: z.boolean().describe('true when it can be started on demand: switched on, with a manual trigger or an API trigger'),
});

const listWorkflowsInput = z.object({
    search: z.string().min(1).max(200).optional().describe('Words in the workflow name (accents optional)'),
    account_id: z.string().min(1).max(200).optional().describe('Only workflows that apply to this account, plus those for every account'),
    limit: z.number().int().min(1).max(50).default(20).describe('Results per page, 1-50'),
    cursor: z.string().max(MAX_CURSOR_CHARS).optional().describe('next_cursor of the previous page, to get the next page'),
});

const listWorkflowsOutput = z.object({
    workflows: z.array(workflowItem).describe('By name'),
    total: z.number().int().describe('Workflows that match, all pages'),
    has_more: z.boolean(),
    next_cursor: z.string().optional(),
});

const listCursorSchema = z.object({ o: z.number().int().min(0) });

interface WorkflowSummary {
    workflow_id: string;
    name: string;
    description?: string;
    enabled: boolean;
    triggers: string[];
    runnable: boolean;
}

const DESCRIPTION_CHARS = 160;

function summarize(row: any): WorkflowSummary {
    const enabled = row?.enabled === true || row?.enabled === 1;
    const facts = triggersOf(row?.nodes);
    const description = preview(row?.description, DESCRIPTION_CHARS);
    return {
        workflow_id: text(row?.id),
        name: shortName(row?.name) || '(no name)',
        ...(description ? { description } : {}),
        enabled,
        triggers: facts.types.slice(0, MAX_TRIGGERS_SHOWN),
        runnable: refusalOf(enabled, facts) === null,
    };
}

function formatWorkflowLine(item: WorkflowSummary): string {
    const parts = [
        item.name,
        item.enabled ? 'on' : 'off',
        item.triggers.length > 0 ? `starts from: ${item.triggers.join(', ')}` : 'no trigger',
        item.runnable ? 'can be run on demand' : 'cannot be run from here',
    ];
    if (item.description) parts.push(`"${item.description}"`);
    parts.push(`workflow_id=${item.workflow_id}`);
    return parts.join(' \u00b7 ');
}

export const listWorkflowsTool = defineTool({
    name: 'list_workflows',
    title: () => tr('Xem workflow'),
    description:
        'List the automation workflows in Deplao: name, id, on or off, what starts each one (trigger types) and a short description. '
        + 'It never shows their steps or settings. Use it to find a workflow by name, or to tell the user what is automated.',
    toolset: 'workflow',
    access: 'read',
    scopes: ['workflow:read'],
    annotations: READ_ANNOTATIONS,
    input: listWorkflowsInput,
    output: listWorkflowsOutput,
    async run(args, ctx) {
        const fingerprint = fingerprintOf({ q: args.search ?? null, a: args.account_id ?? null });
        const state = args.cursor ? decodeCursor(args.cursor, 'lw', fingerprint, listCursorSchema) : null;
        const offset = state ? state.o : 0;

        const rows = await api<any[]>(ctx, 'listWorkflows', args.account_id ? { query: { account_id: args.account_id } } : {});
        const wanted = args.search ? fold(args.search) : '';
        const all = (Array.isArray(rows) ? rows : [])
            .map(summarize)
            .filter(item => !wanted || fold(item.name).includes(wanted))
            // Alphabetical, so the pages stay put whatever order the app keeps them in.
            .sort((a, b) => fold(a.name).localeCompare(fold(b.name)) || a.workflow_id.localeCompare(b.workflow_id));

        const page = all.slice(offset, offset + args.limit);
        const budget = new TextBudget();
        budget.reserve(1000);
        const shown: Array<{ item: WorkflowSummary; line: string }> = [];
        let truncated = false;
        for (const item of page) {
            const line = formatWorkflowLine(item);
            if (shown.length > 0 && !budget.take(line.length + 1)) {
                truncated = true;
                break;
            }
            if (shown.length === 0) budget.take(line.length + 1);
            shown.push({ item, line });
        }
        const hasMore = truncated || all.length > offset + page.length;
        const nextCursor = hasMore ? encodeCursor('lw', fingerprint, { o: offset + shown.length }) : undefined;

        // Only a connection that has run_workflow is pointed at it: the others would get "tool not found".
        const runHint = isToolVisible({ toolset: 'workflow', access: 'run', scopes: RUN_SCOPES }, ctx.auth)
            ? ' Use run_workflow only for those that can be run on demand.'
            : '';
        const headline = shown.length === 0
            ? (args.search ? `No workflow has "${preview(collapse(args.search), 40)}" in its name.` : 'No workflows.')
            : `${all.length} workflow${all.length === 1 ? '' : 's'}${args.search ? ` matching "${preview(collapse(args.search), 40)}"` : ''}, by name`
                + `${all.length > shown.length ? `; showing ${offset + 1}-${offset + shown.length}` : ''}.${runHint}`;
        return finish({
            text: renderSections([
                headline,
                shown.length > 0 ? block('workflows', shown.map(entry => entry.line).join('\n')) : undefined,
                truncated ? truncationNote(shown.length, page.length, 'workflows', 'use a smaller limit, or page with the cursor below') : undefined,
                nextCursor ? `More workflows: call list_workflows again with the same arguments and cursor="${nextCursor}".` : undefined,
            ]),
            data: {
                workflows: shown.map(entry => entry.item),
                total: all.length,
                has_more: hasMore,
                ...(nextCursor ? { next_cursor: nextCursor } : {}),
            },
        });
    },
});

// ─── run_workflow / get_workflow_run_status ──────────────────────────────────

const MAX_TRIGGER_DATA_CHARS = 10_000;
const MAX_FAILED_STEPS = 5;
/** Steps and input fields drawn on the approval card. */
const CARD_STEPS = 12;
const CARD_INPUT_FIELDS = 8;
const CARD_VALUE_CHARS = 200;
const RUN_SCOPES: ApiScope[] = ['workflow:read', 'workflow:run'];

const runWorkflowInput = z.object({
    workflow_id: z.string().min(1).max(200).describe('workflow_id from list_workflows'),
    trigger_data: z.record(z.string(), z.any())
        .refine(value => JSON.stringify(value).length <= MAX_TRIGGER_DATA_CHARS, { message: `trigger_data is longer than ${MAX_TRIGGER_DATA_CHARS} characters` })
        .optional()
        .describe('What the workflow reads as $trigger.<field>. A manual trigger reads fields such as content, threadId, zaloId. An API trigger reads them from payload, so send {"payload": {...}}. Omit for none.'),
});

/** What the agent reads about a finished run. */
const runFields = {
    run_id: z.string().optional(),
    duration_ms: z.number().int().optional(),
    steps: z.object({
        total: z.number().int(),
        succeeded: z.number().int(),
        failed: z.number().int(),
        skipped: z.number().int(),
    }).optional(),
    error: z.string().optional().describe('Why the run stopped, or why it could not start. Untrusted'),
    failed_steps: z.array(z.object({
        label: z.string().describe('Untrusted: written by other people'),
        type: z.string(),
        error: z.string().describe('Untrusted'),
    })).optional().describe('The first failed steps. Their data is not shown.'),
};

const approvalFields = {
    approval_id: z.string().optional().describe('Pass to get_workflow_run_status while the status is pending or running'),
    note: z.string().optional().describe('Why the person declined, when they said'),
    expires_at: z.string().optional().describe('Local time the approval request runs out (pending or expired)'),
};

const RUN_STATUS_TEXT = 'success, partial (some steps failed, the rest ran) or error: the run is over. pending: waiting for the person to approve '
    + 'the run in Deplao. running: approved, still running. declined: the person said no (read note). expired: nobody answered in time.';

const runWorkflowOutput = z.object({
    workflow_id: z.string(),
    workflow_name: z.string().describe('Untrusted: written by other people'),
    status: z.enum(['success', 'partial', 'error', 'unknown', 'pending', 'running', 'declined', 'expired']).describe(RUN_STATUS_TEXT),
    ...approvalFields,
    ...runFields,
});

const runStatusOutput = z.object({
    approval_id: z.string(),
    status: z.enum(['success', 'partial', 'error', 'unknown', 'pending', 'running', 'declined', 'expired', 'failed'])
        .describe(`${RUN_STATUS_TEXT} failed: approved, but the run could not start (read error).`),
    workflow_id: z.string().optional(),
    workflow_name: z.string().optional().describe('Untrusted: written by other people'),
    note: approvalFields.note,
    expires_at: approvalFields.expires_at,
    error_code: z.string().optional(),
    ...runFields,
});

const runStatusInput = z.object({
    approval_id: z.string().min(1).max(100).describe('approval_id returned by run_workflow when its status was pending or running'),
});

type RunData = ReturnType<typeof describeRun>;

function statusOf(value: unknown): 'success' | 'partial' | 'error' | 'unknown' {
    const status = text(value);
    return status === 'success' || status === 'partial' || status === 'error' ? status : 'unknown';
}

/** The run log as the agent sees it: counts, status and the reason of each failed step. Never the input or output of a step. */
function describeRun(workflowId: string, workflowName: string, log: any) {
    const results: any[] = Array.isArray(log?.nodeResults) ? log.nodeResults : [];
    const failed = results.filter(item => item?.status === 'error');
    const steps = {
        total: results.length,
        succeeded: results.filter(item => item?.status === 'success').length,
        failed: failed.length,
        skipped: results.filter(item => item?.status === 'skipped').length,
    };
    const started = Number(log?.startedAt);
    const finished = Number(log?.finishedAt);
    const duration = Number.isFinite(started) && Number.isFinite(finished) && finished >= started && started > 0 ? Math.round(finished - started) : undefined;
    const message = sanitizeMessage(log?.errorMessage);
    return {
        workflow_id: workflowId,
        workflow_name: workflowName,
        ...(text(log?.id) ? { run_id: text(log.id) } : {}),
        status: statusOf(log?.status),
        ...(duration !== undefined ? { duration_ms: duration } : {}),
        steps,
        ...(message ? { error: message } : {}),
        ...(failed.length > 0
            ? {
                failed_steps: failed.slice(0, MAX_FAILED_STEPS).map(item => ({
                    label: shortName(item?.label) || '(no name)',
                    type: SAFE_TYPE.test(text(item?.nodeType)) ? text(item.nodeType) : 'other',
                    error: preview(sanitizeMessage(item?.error), 160) || 'no message',
                })),
            }
            : {}),
    };
}

const durationText = (ms: number): string => (ms < 1000 ? `${ms} ms` : `${Math.round(ms / 100) / 10} s`);

/** Deplao started the run but sent no log back (describeRun of null). */
function noLog(data: RunData): boolean {
    return data.status === 'unknown' && !data.run_id && data.steps.total === 0;
}

/** What the agent reads about a finished run. `approved` = a person approved it first. */
function runText(data: RunData, approved: boolean): string {
    const lead = approved ? 'The person approved the run in Deplao. ' : '';
    if (noLog(data)) {
        // The name is written by people, so it stays out of the text (it is in the data, marked untrusted).
        return `${lead}The workflow (workflow_id=${data.workflow_id}) was started but Deplao returned no run log. Do not run it again blindly: ask the user to look at its run history in Deplao.`;
    }
    const failedLines = (data.failed_steps || []).map(item => `- ${item.label} (${item.type}): ${item.error}`);
    const verdict = data.status === 'success'
        ? 'finished without errors'
        : data.status === 'partial' ? 'finished, but some steps failed'
            : data.status === 'error' ? 'stopped with an error' : 'finished with an unknown status';
    const summary = `${lead}Workflow run ${verdict} (status ${data.status}${data.duration_ms !== undefined ? `, ${durationText(data.duration_ms)}` : ''}`
        + `; steps: ${data.steps.succeeded} ok, ${data.steps.failed} failed, ${data.steps.skipped} skipped${data.run_id ? `; run_id=${data.run_id}` : ''}).`;
    return renderSections([
        summary,
        data.error || failedLines.length > 0
            ? block('workflow_run', [`Workflow: ${data.workflow_name}`, data.error ? `Error: ${data.error}` : '', ...failedLines].filter(Boolean).join('\n'))
            : undefined,
        data.status === 'success' ? undefined : 'Do not run it again before the user has seen what failed: a second run repeats the steps that worked.',
    ]);
}

/** How the run ended, for the approval card. */
function summaryOf(data: RunData): McpWorkflowRunSummary {
    const first = data.failed_steps?.[0];
    const reason = data.error || (first && first.error !== 'no message' ? first.error : '');
    return {
        status: data.status,
        failedSteps: data.steps.failed,
        ...(first ? { failedStep: first.label } : {}),
        ...(reason ? { error: preview(reason, 160) } : {}),
    };
}

/** getWorkflow, then the checks that refuse a workflow that may not be run from here. */
async function loadRunnable(ctx: McpToolContext, workflowId: string): Promise<{ workflow: any; name: string; facts: TriggerFacts }> {
    let workflow: any;
    try {
        workflow = await api(ctx, 'getWorkflow', { params: { workflowId } });
    } catch (err) {
        if (err instanceof McpApiError && err.status === 404) {
            throw new McpToolError('WORKFLOW_NOT_FOUND', 'No such workflow. Take workflow_id from list_workflows and do not guess it.');
        }
        throw err;
    }
    const name = shortName(workflow?.name) || '(no name)';
    const enabled = workflow?.enabled === true || workflow?.enabled === 1;
    const facts = triggersOf(workflow?.nodes);
    const refusal = refusalOf(enabled, facts);
    if (refusal) throw refusal;
    return { workflow, name, facts };
}

/** runWorkflow. Resolves with the run log (null when Deplao sent none); a refusal comes back as a McpToolError. */
async function startRun(ctx: McpToolContext, workflowId: string, triggerData: Record<string, unknown> | undefined): Promise<any> {
    try {
        const done: any = await api(ctx, 'runWorkflow', { params: { workflowId }, body: { trigger_data: triggerData ?? {} } });
        return done?.log ?? null;
    } catch (err) {
        if (err instanceof McpApiError && err.code === 'FORBIDDEN_ACCOUNT') {
            throw new McpToolError(
                'WORKFLOW_OUT_OF_SCOPE',
                'This connection may only run workflows that belong to its own accounts, and this one is for other accounts or for all of them. Tell the user to run it in Deplao.',
            );
        }
        if (err instanceof McpApiError && err.code === 'UPSTREAM_ERROR') {
            const detail = preview(sanitizeMessage(err.message), 120);
            throw new McpToolError(
                'WORKFLOW_RUN_FAILED',
                `The workflow could not be started${detail ? `: ${detail}` : '.'} Check it in Deplao before you try again.`,
                { reason: detail ? `Deplao said: ${preview(detail, 90)}` : 'Deplao could not start it' },
            );
        }
        throw err;
    }
}

/** The order a person reads the steps in: from the triggers along the arrows, then whatever no arrow reaches, left to right. */
function stepsInOrder(nodes: any[], edges: any[]): any[] {
    const isTrigger = (node: any): boolean => {
        const type = text(node?.type);
        const config = node?.config && typeof node.config === 'object' ? node.config : {};
        return type.startsWith('trigger.') || type.includes('.trigger.') || (!!config.__plugin && config.__kind === 'trigger');
    };
    const byId = new Map<string, any>();
    for (const node of nodes) if (text(node?.id)) byId.set(text(node.id), node);
    const next = new Map<string, string[]>();
    for (const edge of edges) {
        const from = text(edge?.source);
        const to = text(edge?.target);
        if (!from || !to) continue;
        const list = next.get(from) ?? [];
        list.push(to);
        next.set(from, list);
    }
    const seen = new Set<string>();
    const ordered: any[] = [];
    const queue: string[] = nodes.filter(isTrigger).map(node => text(node?.id));
    queue.forEach(id => seen.add(id));
    while (queue.length > 0) {
        const id = queue.shift()!;
        const node = byId.get(id);
        if (node && !isTrigger(node)) ordered.push(node);
        for (const target of next.get(id) ?? []) {
            if (seen.has(target)) continue;
            seen.add(target);
            queue.push(target);
        }
    }
    const rest = nodes
        .filter(node => !isTrigger(node) && !seen.has(text(node?.id)))
        .sort((a, b) => (Number(a?.position?.x) || 0) - (Number(b?.position?.x) || 0));
    return [...ordered, ...rest];
}

/** One input value as the card shows it. */
function inputPreview(value: unknown): string {
    if (typeof value === 'string') return preview(value, CARD_VALUE_CHARS);
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (value === null || value === undefined) return '';
    try {
        return preview(JSON.stringify(value), CARD_VALUE_CHARS);
    } catch {
        return '';
    }
}

/** What the approval card shows about the run. */
function cardOf(workflowId: string, workflow: any, facts: TriggerFacts, triggerData: Record<string, unknown> | undefined): McpApprovalWorkflowView {
    const steps = stepsInOrder(Array.isArray(workflow?.nodes) ? workflow.nodes : [], Array.isArray(workflow?.edges) ? workflow.edges : []);
    const fields: Array<{ key: string; value: string }> = [];
    for (const [key, value] of Object.entries(triggerData ?? {})) {
        // An API trigger reads its fields from payload: show those, not one line of JSON.
        if (key === 'payload' && value && typeof value === 'object' && !Array.isArray(value)) {
            for (const [inner, innerValue] of Object.entries(value as Record<string, unknown>)) {
                fields.push({ key: `payload.${preview(inner, 60)}`, value: inputPreview(innerValue) });
            }
        } else {
            fields.push({ key: preview(key, 60), value: inputPreview(value) });
        }
    }
    return {
        workflowId,
        name: preview(collapse(workflow?.name), 200) || workflowId,
        description: preview(collapse(workflow?.description), 300),
        trigger: facts.manual ? 'manual' : 'api',
        channel: text(workflow?.channel),
        accountIds: Array.isArray(workflow?.account_ids) ? workflow.account_ids.map((id: unknown) => text(id)).filter(Boolean) : [],
        steps: steps.slice(0, CARD_STEPS).map(node => ({
            type: SAFE_TYPE.test(text(node?.type)) ? text(node.type) : 'other',
            label: preview(collapse(node?.label), 120),
        })),
        stepCount: steps.length,
        input: fields.slice(0, CARD_INPUT_FIELDS),
        inputMore: Math.max(0, fields.length - CARD_INPUT_FIELDS),
    };
}

/**
 * Why an approved run could not start, in a few English words. The approval service puts it after "the workflow could not
 * be started. Reason:", and the whole line has to stay under the 200 characters the registry keeps of an error.
 */
function startFailure(err: unknown, ctx: McpToolContext): string {
    if (err instanceof McpToolError && err.code === 'WORKFLOW_OUT_OF_SCOPE') {
        return 'this connection may only run workflows of its own accounts. Tell the user to run it in Deplao';
    }
    const reason = err instanceof McpToolError ? (err.details as { reason?: unknown } | undefined)?.reason : undefined;
    if (typeof reason === 'string' && reason) return reason;
    const explained = explainError(err, ctx.auth).text;
    const first = explained.split(/(?<=[.!?])\s/)[0] || explained;
    return preview(first.replace(/[.!?]+$/, ''), 100);
}

function asCode(code: string): string {
    return /^[A-Z][A-Z0-9_]{2,40}$/.test(code) ? code : 'RUN_FAILED';
}

export interface WorkflowToolOptions {
    /** The approval service of the app. Default: the shared instance (created on first use). Tests pass their own. */
    approvals?: () => SendApprovalService;
    /** Longest wait for the person, in ms. Default APPROVAL_WAIT_CAP_MS. */
    maxWaitMs?: number;
}

function makeRunWorkflowTool(options: WorkflowToolOptions): McpTool {
    const approvals = options.approvals ?? sharedApprovals;
    const maxWaitMs = options.maxWaitMs ?? APPROVAL_WAIT_CAP_MS;

    return defineTool({
        name: 'run_workflow',
        title: () => tr('Chạy workflow'),
        description:
            'Run one workflow for real: its steps can send messages and change data, and a run cannot be undone. Unless this connection may act '
            + 'directly, the person approves each run in Deplao first. Only a workflow that is switched on and has a manual or API trigger can be '
            + 'run (list_workflows shows which). trigger_data is what it reads: for a manual trigger fields such as content, threadId, zaloId; '
            + 'for an API trigger put them under payload. Run it only when the user asked for it. When the status is pending or running, call '
            + 'get_workflow_run_status with the approval_id and never run it again. Returns the status and the failed steps, not their data.',
        toolset: 'workflow',
        access: 'run',
        scopes: [...RUN_SCOPES],
        annotations: writeAnnotations({ destructiveHint: true, openWorldHint: true }),
        input: runWorkflowInput,
        output: runWorkflowOutput,
        async run(args, ctx) {
            const workflowId = args.workflow_id;
            const { workflow, name, facts } = await loadRunnable(ctx, workflowId);

            if (ctx.auth.connection.sendMode === 'direct') {
                const data = describeRun(workflowId, name, await startRun(ctx, workflowId, args.trigger_data));
                return finish({
                    text: runText(data, false),
                    data,
                    // A run that ended in error shows in red in the activity log of the connection, though the call itself worked.
                    audit: data.status === 'error' ? { outcome: 'error', errorCode: 'WORKFLOW_RUN_ERROR' } : undefined,
                });
            }

            const run = async (): Promise<WorkflowApprovalRunResult> => {
                let log: any;
                try {
                    log = await startRun(ctx, workflowId, args.trigger_data);
                } catch (err) {
                    // The approval service shows this line to the agent: English, short, no API wording.
                    throw new Error(startFailure(err, ctx));
                }
                const data = describeRun(workflowId, name, log);
                return { data, summary: summaryOf(data) };
            };

            const cap = new AbortController();
            const timer = setTimeout(() => cap.abort(), maxWaitMs);
            if (typeof timer.unref === 'function') timer.unref();
            let outcome: SendApprovalOutcome;
            try {
                outcome = await approvals().requestWorkflowRun({
                    connection: ctx.auth.connection,
                    workflow: cardOf(workflowId, workflow, facts, args.trigger_data),
                    run,
                }, { signal: AbortSignal.any([ctx.signal, cap.signal]) });
            } catch (err) {
                // requestWorkflowRun() reports every normal outcome as a value; a throw is a bug and must not reach the registry as such.
                outcome = {
                    status: 'failed',
                    code: err instanceof SendApprovalError ? err.code : 'RUN_FAILED',
                    error: 'Deplao could not queue the run for approval. Try again later or tell the user.',
                };
            } finally {
                clearTimeout(timer);
            }

            const head = { workflow_id: workflowId, workflow_name: name };
            switch (outcome.status) {
                case 'sent': {
                    const data = { ...(outcome.result as RunData), approval_id: outcome.approvalId };
                    return finish({
                        text: runText(data, true),
                        data,
                        audit: data.status === 'error' ? { outcome: 'error', errorCode: 'WORKFLOW_RUN_ERROR' } : { outcome: 'approved' },
                    });
                }
                case 'declined':
                    return finish({
                        text: 'The person declined this run in Deplao, so the workflow did not run.'
                            + (outcome.note ? ` Their note: "${outcome.note}".` : ' They gave no reason.')
                            + ' Do not run it again unless the user asks you to.',
                        data: { ...head, status: 'declined' as const, approval_id: outcome.approvalId, ...(outcome.note ? { note: outcome.note } : {}) },
                        audit: { outcome: 'declined' },
                    });
                case 'pending':
                    return finish({
                        text: outcome.approved
                            ? `The person approved the run and the workflow is still running (approval_id=${outcome.approvalId}). Call get_workflow_run_status `
                                + 'with that approval_id in a little while to see how it ended. Do not run it again.'
                            : `Waiting for the person to approve this run in Deplao (approval_id=${outcome.approvalId}). The request runs out at `
                                + `${formatLocalTime(outcome.expiresAt)}. Call get_workflow_run_status with that approval_id to see the answer. Do not run it again.`,
                        data: outcome.approved
                            ? { ...head, status: 'running' as const, approval_id: outcome.approvalId }
                            : { ...head, status: 'pending' as const, approval_id: outcome.approvalId, expires_at: formatLocalTime(outcome.expiresAt) },
                        audit: { outcome: outcome.approved ? 'approved' : 'pending', approvalId: outcome.approvalId },
                    });
                case 'expired':
                    return finish({
                        text: `Nobody approved the run in time (the request ran out at ${formatLocalTime(outcome.expiresAt)}), so the workflow did not run. `
                            + 'Ask the user before you try again.',
                        data: { ...head, status: 'expired' as const, approval_id: outcome.approvalId, expires_at: formatLocalTime(outcome.expiresAt) },
                        audit: { outcome: 'expired' },
                    });
                default:
                    // TOO_MANY_PENDING, INVALID_REQUEST, RUN_FAILED, RUN_TIMEOUT, CONNECTION_INVALID: the text is English guidance.
                    throw new McpToolError(asCode(outcome.code), outcome.error);
            }
        },
    });
}

function makeGetWorkflowRunStatusTool(options: WorkflowToolOptions): McpTool {
    const approvals = options.approvals ?? sharedApprovals;
    return defineTool({
        name: 'get_workflow_run_status',
        title: () => tr('Xem trạng thái chạy workflow'),
        description:
            'Check a workflow run that run_workflow left waiting for the person to approve, or still running. Pass the approval_id of that result. '
            + 'Returns pending, running, declined (with the note of the person), expired, failed, or how the run ended (success, partial, error). '
            + 'Runs nothing, so it is safe to repeat; wait a little between checks.',
        toolset: 'workflow',
        access: 'run',
        scopes: [...RUN_SCOPES],
        annotations: READ_ANNOTATIONS,
        input: runStatusInput,
        output: runStatusOutput,
        async run(args, ctx) {
            const view = approvals().get(args.approval_id, ctx.auth.connection.id);
            if (!view) throw new McpToolError('NOT_FOUND', 'Unknown approval_id for this connection (it may be older than one hour). Use the approval_id that run_workflow returned.');
            if (view.kind !== 'workflow') throw new McpToolError('NOT_FOUND', 'This approval_id belongs to a message, not a workflow run. Use get_send_status for it.');
            const base = { approval_id: args.approval_id };
            switch (view.status) {
                case 'sent': {
                    const data = { ...(view.result as RunData), ...base };
                    return finish({ text: runText(data, true), data });
                }
                case 'declined':
                    return finish({
                        text: 'The person declined this run, so the workflow did not run.'
                            + (view.note ? ` Their note: "${view.note}".` : ' They gave no reason.')
                            + ' Do not run it again unless the user asks you to.',
                        data: { status: 'declined' as const, ...base, ...(view.note ? { note: view.note } : {}) },
                    });
                case 'expired':
                    return finish({
                        text: `Nobody approved the run in time (ran out at ${formatLocalTime(view.expiresAt)}), so the workflow did not run. Ask the user before you try again.`,
                        data: { status: 'expired' as const, ...base, expires_at: formatLocalTime(view.expiresAt) },
                    });
                case 'failed':
                    return finish({
                        text: `The workflow did not run. ${view.error || 'It could not be started.'}`,
                        data: {
                            status: 'failed' as const,
                            ...base,
                            ...(view.error ? { error: view.error } : {}),
                            ...(view.code ? { error_code: view.code } : {}),
                        },
                    });
                default:
                    return finish({
                        text: view.approved
                            ? 'The person approved the run and the workflow is still running. Check again in a little while. Do not run it again.'
                            : `Still waiting for the person to approve the run in Deplao. The request runs out at ${formatLocalTime(view.expiresAt)}. `
                                + 'Check again in a little while. Do not run it again.',
                        data: view.approved
                            ? { status: 'running' as const, ...base }
                            : { status: 'pending' as const, ...base, expires_at: formatLocalTime(view.expiresAt) },
                    });
            }
        },
    });
}

/** The workflow toolset. Tests pass their own approval service. */
export function makeWorkflowTools(options: WorkflowToolOptions = {}): McpTool[] {
    return [listWorkflowsTool, makeRunWorkflowTool(options), makeGetWorkflowRunStatusTool(options)];
}

export const workflowTools: McpTool[] = makeWorkflowTools();
