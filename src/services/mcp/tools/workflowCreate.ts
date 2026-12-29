/**
 * workflowCreate.ts: building a workflow from a chat with an AI agent (docs/mcp/tools.md §3.6).
 *
 *   list_workflow_node_types  listWorkflowNodeTypes: the steps a workflow of one channel can use, and in full the settings of
 *                             the steps the agent asks about (the text the workflow AI assistant of the editor reads)
 *   create_workflow           listAccounts (the accounts it runs on), then createWorkflow, ALWAYS switched off
 *
 * Both need the "create workflows" switch of the workflow toolset (access "create", tools/registry.ts). The checks and the
 * shape of a new workflow are those of the workflow AI assistant of the editor (ui/components/workflow/ai/aiCopilot.ts:
 * validateProposal, materializeProposal), so a workflow made here opens in the editor like one that assistant made, and the
 * problems an agent reads are the ones that assistant gets. Nothing here switches a workflow on: the person checks it and
 * turns it on in Deplao. A setting that points into this computer (a file path) or holds a secret (key, token, password) is
 * refused: the person fills those in Deplao. Steps of installed apps (plugins) are not offered here.
 */
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { tr } from '../../../shared/i18n';
import { API_CHANNELS } from '../../api/types';
import {
    configKeysOf, describeNodeDetails, foldAscii, isNodeAllowedForChannel, materializeProposal, validateProposal,
    type AIProposal, type CopilotContext,
} from '../../../ui/components/workflow/ai/aiCopilot';
import { DEFAULT_CONFIGS } from '../../../ui/components/workflow/nodes/workflowConfig';
import { getTriggerVars, isTriggerType } from '../../../ui/components/workflow/editor/templateVars';
import { TextBudget, channelName, collapse, finish, preview, redactPathsInText, renderSections, truncationNote } from '../present';
import { defineTool, type McpToolContext } from './defineTool';
import { McpApiError, McpToolError } from './errors';
import { READ_ANNOTATIONS, api, loadAccounts, writeAnnotations } from './support';

const text = (value: unknown): string => (typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value));

/** Types the agent may ask to see in full at once. */
const MAX_DETAIL_TYPES = 10;
const MAX_STEPS = 50;
const MAX_EDGES = 100;
const MAX_ACCOUNTS = 50;
/** All the settings of a workflow, as JSON. */
const MAX_CONFIG_CHARS = 100_000;
const DESCRIPTION_CHARS = 110;

/** The context of the workflow AI assistant for a new workflow of one channel (no field schema: that one lives in the editor). */
function copilotContext(channel: string): CopilotContext {
    return { channel, channelLabel: channelName(channel), schema: {}, currentNodes: [], currentEdges: [] };
}

/** The assistant of the editor names its own lookup tool; here it is list_workflow_node_types. */
function forAgent(message: string): string {
    return message.replace(/\bget_node_details\b/g, 'list_workflow_node_types');
}

// ─── list_workflow_node_types ────────────────────────────────────────────────

interface StepType {
    type: string;
    name: string;
    description: string;
    group: string;
    trigger: boolean;
}

const stepTypeItem = z.object({
    type: z.string(),
    name: z.string(),
    description: z.string(),
    group: z.string(),
    trigger: z.boolean().describe('Starts the workflow. A workflow has exactly one trigger'),
});

const listNodeTypesInput = z.object({
    channel: z.enum(API_CHANNELS)
        .describe('Channel of the workflow, the channel of the accounts it runs on: zalo, facebook, telegram_user, telegram_bot, whatsapp, instagram or facebook_page'),
    types: z.array(z.string().min(1).max(80)).min(1).max(MAX_DETAIL_TYPES).optional()
        .describe('Step types to explain in full: settings with their defaults, branches, the values a trigger provides, what a step returns. Omit to list the steps.'),
    search: z.string().min(1).max(100).optional().describe('Only steps with these words in the type, name or description (accents optional)'),
});

const listNodeTypesOutput = z.object({
    channel: z.string(),
    steps: z.array(stepTypeItem).describe('Listed steps, or the steps explained in full when types was given'),
    total: z.number().int().describe('Steps that match'),
    unknown_types: z.array(z.string()).optional().describe('Types asked for that do not exist, or do not fit this channel'),
    details: z.string().optional()
        .describe('Only with types: how to write the steps in create_workflow and the full settings of each asked step (names, defaults, branches, values)'),
});

const BUILD_RULES = [
    'How to use them in create_workflow:',
    '- A step: {"id": "n1", "type": "<type>", "label": "<short name>", "config": {<only the settings you change>}}. The defaults fill the rest.',
    '- An arrow: {"source": "n1", "target": "n2"}, plus "branch" after logic.if ("true" or "false"), logic.switch (a case label or "default") '
        + 'and logic.forEach ("default" runs for each item, "done" once after the loop).',
    '- In text settings: {{ $trigger.<field> }}, {{ $node.<id>.<field> }} of a step that runs before, {{ $var.<name> }}, {{ $date.now }}, '
        + '{{ $date.today }}, {{ $pageId }}. One variable inside each {{ }}, no maths.',
    '- Leave file paths, API keys, tokens, passwords and the AI assistant empty: the person fills them in Deplao.',
    'The settings below are written in the language of the app.',
].join('\n');

/** The steps of the catalog that fit a workflow of this channel (built-in steps only). */
function stepsOf(catalog: any, channel: string): StepType[] {
    const groups: any[] = Array.isArray(catalog?.groups) ? catalog.groups : [];
    const out: StepType[] = [];
    for (const group of groups) {
        for (const item of Array.isArray(group?.items) ? group.items : []) {
            const type = text(item?.type);
            if (!type || !isNodeAllowedForChannel({ channel: text(item?.channel) || undefined }, channel)) continue;
            out.push({
                type,
                name: preview(item?.label, 80),
                description: preview(item?.desc, 300),
                group: preview(group?.label, 60),
                trigger: isTriggerType(type),
            });
        }
    }
    return out;
}

/** Every word of the search in the type, name or description. */
function matches(step: StepType, search: string | undefined): boolean {
    if (!search) return true;
    const haystack = foldAscii(`${step.type} ${step.name} ${step.description}`);
    return foldAscii(search).split(/\s+/).filter(Boolean).every(word => haystack.includes(word));
}

/** "Trigger values: {{ $trigger.content }} (Nội dung), ..." for a trigger type. */
function triggerValuesLine(type: string): string {
    const vars = getTriggerVars([type]);
    if (vars.length === 0) return 'Trigger values: none (steps after it must name their own chat or recipient).';
    return `Trigger values: ${vars.map(item => `{{ ${item.key} }} (${preview(item.label, 50)})`).join(', ')}.`;
}

export const listWorkflowNodeTypesTool = defineTool({
    name: 'list_workflow_node_types',
    title: () => tr('Xem các bước workflow'),
    description:
        'List the steps a workflow of one channel can use: triggers that start it, chat actions, logic, data, AI, notifications, sales '
        + 'software. Then pass types=[...] for the full settings of the steps you plan to use (defaults, branches, the values a trigger '
        + 'provides, what each step returns) and build the workflow with create_workflow. Read only.',
    toolset: 'workflow',
    access: 'create',
    scopes: ['workflow:read'],
    annotations: READ_ANNOTATIONS,
    input: listNodeTypesInput,
    output: listNodeTypesOutput,
    async run(args, ctx) {
        const catalog = await api(ctx, 'listWorkflowNodeTypes');
        const steps = stepsOf(catalog, args.channel);
        const pluginSteps = Array.isArray((catalog as any)?.plugin_nodes) ? (catalog as any).plugin_nodes.length : 0;
        const channelLabel = channelName(args.channel);

        if (args.types) {
            const wanted = Array.from(new Set(args.types.map(type => type.trim()).filter(Boolean)));
            const byType = new Map(steps.map(step => [step.type, step]));
            const known = wanted.filter(type => byType.has(type));
            const unknown = wanted.filter(type => !byType.has(type));
            const context = copilotContext(args.channel);

            const budget = new TextBudget();
            budget.reserve(BUILD_RULES.length + 400);
            const sections: string[] = [];
            let cut = 0;
            for (const type of wanted) {
                const lines = [forAgent(describeNodeDetails({ types: [type] }, context))];
                if (byType.get(type)?.trigger) lines.push(triggerValuesLine(type));
                const section = redactPathsInText(lines.join('\n'));
                if (sections.length > 0 && !budget.take(section.length + 2)) {
                    cut = wanted.length - sections.length;
                    break;
                }
                if (sections.length === 0) budget.take(section.length + 2);
                sections.push(section);
            }
            const headline = known.length > 0
                ? `Settings of ${known.length} step${known.length === 1 ? '' : 's'} for a ${channelLabel} workflow.`
                : `None of these steps fits a ${channelLabel} workflow.`;
            const details = renderSections([
                BUILD_RULES,
                sections.join('\n\n'),
                cut > 0 ? truncationNote(sections.length, wanted.length, 'steps', 'ask for fewer types at a time') : undefined,
            ]);
            return finish({
                text: renderSections([
                    headline,
                    unknown.length > 0 ? `Not usable here: ${unknown.map(type => preview(type, 60)).join(', ')} (see below).` : undefined,
                    details,
                ]),
                data: {
                    channel: args.channel,
                    steps: known.map(type => byType.get(type)!),
                    total: known.length,
                    ...(unknown.length > 0 ? { unknown_types: unknown.map(type => preview(type, 80)) } : {}),
                    // The same text again: clients that hand the model only the JSON would otherwise lose every setting.
                    details,
                },
            });
        }

        const listed = steps.filter(step => matches(step, args.search));
        const budget = new TextBudget();
        budget.reserve(800);
        const lines: string[] = [];
        const shown: StepType[] = [];
        let group = '';
        for (const step of listed) {
            const heading = step.group !== group ? `${step.group}:` : '';
            const line = `- ${step.type}: ${step.name}. ${preview(step.description, DESCRIPTION_CHARS)}`;
            const size = line.length + (heading ? heading.length + 1 : 0) + 1;
            if (!budget.take(size)) break;
            if (heading) {
                lines.push(heading);
                group = step.group;
            }
            lines.push(line);
            shown.push(step);
        }
        const query = args.search ? ` with "${preview(collapse(args.search), 40)}"` : '';
        const headline = listed.length === 0
            ? `No step${query} fits a ${channelLabel} workflow.`
            : `${listed.length} step${listed.length === 1 ? '' : 's'}${query} fit a ${channelLabel} workflow, by group. Call list_workflow_node_types `
                + 'again with types=[...] for the settings of the steps you plan to use, then create_workflow.';
        return finish({
            text: renderSections([
                headline,
                lines.length > 0 ? lines.join('\n') : undefined,
                shown.length < listed.length ? truncationNote(shown.length, listed.length, 'steps', 'narrow it with search') : undefined,
                pluginSteps > 0 ? `${pluginSteps} step${pluginSteps === 1 ? '' : 's'} of installed apps ${pluginSteps === 1 ? 'is' : 'are'} not listed: the person adds those in Deplao.` : undefined,
            ]),
            data: { channel: args.channel, steps: shown, total: listed.length },
        });
    },
});

// ─── create_workflow ─────────────────────────────────────────────────────────

const STEP_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** A setting that names a file on this computer. */
const PATH_KEY = /path$/i;
/** A setting that holds a secret. */
const SECRET_KEY = /(?:api[_-]?key|token|secret(?:[_-]?key)?|password|passwd|pass)$/i;
/** A value that is only template variables ({{ $node.n2.file }}): no literal path or secret in it. */
const TEMPLATE_ONLY = /^\s*(?:\{\{[^{}]*\}\}\s*)+$/;

const stepInput = z.object({
    id: z.string().regex(STEP_ID, 'use 1-40 letters, digits, _ or -').describe('Your id for the step, such as n1. Edges and {{ $node.<id>.<field> }} use it'),
    type: z.string().min(1).max(80).describe('A type from list_workflow_node_types'),
    label: z.string().min(1).max(120).optional().describe('Short name shown on the step'),
    config: z.record(z.string(), z.any()).optional().describe('Only the settings you change; the defaults fill the rest'),
});

const edgeInput = z.object({
    source: z.string().regex(STEP_ID, 'use the id of a step'),
    target: z.string().regex(STEP_ID, 'use the id of a step'),
    branch: z.string().min(1).max(120).optional()
        .describe('After logic.if: "true" or "false". After logic.switch: a case label or "default". After logic.forEach: "default" (each item) or "done". Omit otherwise'),
});

const createWorkflowInput = z.object({
    name: z.string().min(1).max(200).refine(value => value.trim() !== '', { message: 'name is empty' }).describe('Name shown in Deplao'),
    description: z.string().max(2000).optional().describe('What it does, for the person who checks it'),
    channel: z.enum(API_CHANNELS).describe('Channel of the accounts it runs on'),
    account_ids: z.array(z.string().min(1).max(200)).max(MAX_ACCOUNTS).optional()
        .describe('Accounts it runs on (from list_accounts, all of the same channel). Omit for every account of the channel.'),
    nodes: z.array(stepInput).min(2).max(MAX_STEPS)
        .refine(list => JSON.stringify(list).length <= MAX_CONFIG_CHARS, { message: `the steps are longer than ${MAX_CONFIG_CHARS} characters` })
        .describe('The steps: exactly one trigger, then the actions'),
    edges: z.array(edgeInput).max(MAX_EDGES).default([]).describe('Arrows between the steps, from the trigger on'),
});

const setupItem = z.object({
    step: z.string(),
    type: z.string(),
    settings: z.array(z.string()),
});

const createWorkflowOutput = z.object({
    created: z.boolean(),
    workflow_id: z.string().optional(),
    name: z.string(),
    enabled: z.boolean().describe('Always false: the person switches it on in Deplao'),
    steps: z.number().int().optional(),
    needs_setup: z.array(setupItem).optional().describe('Settings the person still fills in Deplao before switching it on'),
    problems: z.array(z.string()).optional().describe('Why it was not created. Fix all of them, then call create_workflow again'),
    warnings: z.array(z.string()).optional(),
});

type CreateArgs = z.infer<typeof createWorkflowInput>;

/** Read by the engine for any step (continueOnError) or most channel steps (accountId), though no default lists them. */
const GENERIC_SETTINGS = ['accountId', 'continueOnError'];

/**
 * Settings a step does not take: the engine ignores them without a word (logic.if reads only left / operator / right), so
 * a guessed name would leave the step doing something else. One problem line per step, null when every name is known.
 */
function unknownSettings(node: { id: string; type: string; config?: Record<string, unknown> }): string | null {
    const type = node.type.trim();
    const documented = configKeysOf(type);
    // An unknown type is reported by validateProposal.
    if (!documented) return null;
    const accepted = new Set([...documented, ...Object.keys(DEFAULT_CONFIGS[type] || {})]);
    const extra = Object.keys(node.config ?? {}).filter(key => !accepted.has(key) && !GENERIC_SETTINGS.includes(key));
    if (extra.length === 0) return null;
    const names = extra.slice(0, 5).map(key => preview(key, 40)).join(', ') + (extra.length > 5 ? ` and ${extra.length - 5} more` : '');
    const valid = accepted.size > 0 ? `Its settings are: ${Array.from(accepted).join(', ')}.` : 'It takes no settings: pass config {}.';
    return `Step ${preview(node.id, 40)} (${type}) has settings it does not use: ${names}. ${valid} `
        + `Look them up with list_workflow_node_types (types=["${type}"]) and use only those names.`;
}

/** Settings of one step that name a file on this computer or hold a secret (refused). */
function forbiddenSettings(config: Record<string, unknown>): string[] {
    const keys = new Set<string>();
    const visit = (value: unknown, key: string, depth: number): void => {
        if (depth > 8) return;
        if (typeof value === 'string') {
            const literal = value.trim() !== '' && !TEMPLATE_ONLY.test(value);
            if (literal && (PATH_KEY.test(key) || SECRET_KEY.test(key))) keys.add(key);
            // A machine path anywhere, in any setting (redactPathsInText finds the same ones the tools never show).
            else if (redactPathsInText(value) !== value) keys.add(key);
            return;
        }
        if (Array.isArray(value)) {
            for (const item of value) visit(item, key, depth + 1);
            return;
        }
        if (value && typeof value === 'object') {
            for (const [inner, item] of Object.entries(value as Record<string, unknown>)) visit(item, inner, depth + 1);
        }
    };
    for (const [key, value] of Object.entries(config)) visit(value, key, 0);
    return Array.from(keys);
}

/** Settings of a created step that are still empty and that only the person can fill (a file, the AI assistant). */
function setupOf(type: string, config: Record<string, any>): string[] {
    if (isTriggerType(type)) return [];
    const empty = (value: unknown): boolean => value === '' || value === null || value === undefined;
    return Object.keys(config).filter(key => {
        if (!empty(config[key])) return false;
        if (PATH_KEY.test(key)) return true;
        return key === 'assistantId' && (type === 'ai.generateText' || type === 'ai.classify') && (config.aiConfigMode || 'assistant') === 'assistant';
    });
}

/** The accounts given exist for this connection and belong to the channel of the workflow. */
async function checkAccounts(ctx: McpToolContext, args: CreateArgs): Promise<string[]> {
    const ids = Array.from(new Set((args.account_ids ?? []).map(id => id.trim()).filter(Boolean)));
    if (ids.length === 0) {
        if (Array.isArray(ctx.auth.principal?.accountIds)) {
            throw new McpToolError(
                'ACCOUNTS_REQUIRED',
                'This connection may use only some accounts, so pass account_ids (from list_accounts) for the accounts this workflow runs on.',
            );
        }
        return [];
    }
    const accounts = await loadAccounts(ctx);
    const unknown = ids.filter(id => !accounts.some(account => account.id === id));
    if (unknown.length > 0) {
        throw new McpToolError('ACCOUNT_NOT_FOUND', `This connection has no account ${preview(unknown[0], 60)}. Take account_ids from list_accounts.`);
    }
    // The API names Telegram accounts telegram_user; an older row may still say telegram.
    const workflowChannel = (channel: string): string => (channel === 'telegram' ? 'telegram_user' : channel);
    const other = accounts.find(account => ids.includes(account.id) && workflowChannel(account.channel) !== args.channel);
    if (other) {
        throw new McpToolError(
            'CHANNEL_MISMATCH',
            `Account ${preview(other.id, 60)} is a ${channelName(workflowChannel(other.channel))} account. A ${channelName(args.channel)} workflow runs only on accounts of that channel.`,
        );
    }
    return ids;
}

function notCreated(name: string, problems: string[], warnings: string[]) {
    const list = problems.map((problem, index) => `${index + 1}. ${problem}`).join('\n');
    return finish({
        text: renderSections([
            'The workflow was NOT created. Fix every problem below, then call create_workflow again with the whole workflow.',
            list,
            warnings.length > 0 ? `Also check:\n${warnings.map(item => `- ${item}`).join('\n')}` : undefined,
        ]),
        data: {
            created: false,
            name,
            enabled: false,
            problems,
            ...(warnings.length > 0 ? { warnings } : {}),
        },
        audit: { outcome: 'error' as const, errorCode: 'WORKFLOW_INVALID' },
    });
}

export const createWorkflowTool = defineTool({
    name: 'create_workflow',
    title: () => tr('Tạo workflow (tắt sẵn)'),
    description:
        'Create a new automation workflow in Deplao from steps and arrows. It is saved switched OFF and runs nothing until the person checks it '
        + 'and switches it on in Deplao. Look the steps up with list_workflow_node_types first. Give each step an id (n1, n2...), use exactly '
        + 'one trigger and connect every other step with edges. File paths and secrets (API keys, tokens, passwords) stay empty: the person '
        + 'fills them in Deplao. If the result lists problems, fix them all and call it again. Each call makes a new workflow.',
    toolset: 'workflow',
    access: 'create',
    scopes: ['workflow:read', 'workflow:write', 'accounts:read'],
    annotations: writeAnnotations(),
    input: createWorkflowInput,
    output: createWorkflowOutput,
    async run(args, ctx) {
        const name = collapse(args.name);
        for (const node of args.nodes) {
            const refused = forbiddenSettings(node.config ?? {});
            if (refused.length > 0) {
                throw new McpToolError(
                    'SETTING_NOT_ALLOWED',
                    `Step ${preview(node.id, 40)} sets ${refused.slice(0, 2).map(key => preview(key, 30)).join(', ')}: file paths and secrets stay empty, the person fills them in Deplao.`,
                );
            }
        }
        const accountIds = await checkAccounts(ctx, args);

        const proposal: AIProposal = {
            mode: 'replace',
            title: name,
            nodes: args.nodes.map(node => ({ id: node.id, type: node.type.trim(), ...(node.label ? { label: collapse(node.label) } : {}), config: node.config ?? {} })),
            edges: args.edges.map(edge => ({ source: edge.source, target: edge.target, sourceHandle: edge.branch ?? 'default' })),
            update: [],
            remove: [],
            removeEdges: [],
        };
        const context = copilotContext(args.channel);
        const checked = validateProposal(proposal, context, 'replace');
        const warnings = checked.warnings.map(forAgent);
        const problems = [
            ...checked.errors.map(forAgent),
            ...args.nodes.map(node => unknownSettings({ id: node.id, type: node.type, config: node.config ?? {} })).filter((line): line is string => !!line),
        ];
        if (problems.length > 0) return notCreated(name, problems, warnings);

        const built = materializeProposal(proposal, 'replace', context, () => randomUUID());
        const nodes = built.nodes.map(node => ({
            id: node.id,
            type: node.type,
            label: node.label || node.type,
            position: node.position || { x: 0, y: 0 },
            config: node.config || {},
        }));
        const edges = built.edges.map(edge => ({
            id: edge.id || randomUUID(),
            source: edge.source,
            target: edge.target,
            sourceHandle: edge.sourceHandle || 'default',
            ...(edge.data ? { data: edge.data } : {}),
        }));

        let created: any;
        try {
            created = await api(ctx, 'createWorkflow', {
                body: {
                    name,
                    description: collapse(args.description ?? ''),
                    // Never switched on from here: the person checks the workflow and turns it on in Deplao.
                    enabled: false,
                    channel: args.channel,
                    account_ids: accountIds,
                    nodes,
                    edges,
                },
            });
        } catch (err) {
            if (err instanceof McpApiError && err.code === 'FORBIDDEN_ACCOUNT') {
                throw new McpToolError('ACCOUNTS_REQUIRED', 'This connection may use only some accounts: pass account_ids (from list_accounts) that it may use.');
            }
            throw err;
        }
        const workflowId = text(created?.id);
        const setup = nodes
            .map(node => ({ step: preview(node.label, 80), type: node.type, settings: setupOf(node.type, node.config) }))
            .filter(item => item.settings.length > 0);

        const setupLine = setup.length > 0
            ? `Before switching it on, the person fills in: ${setup.slice(0, 6).map(item => `${item.step} (${item.settings.join(', ')})`).join('; ')}${setup.length > 6 ? ` and ${setup.length - 6} more steps` : ''}.`
            : undefined;
        return finish({
            text: renderSections([
                `Workflow "${preview(name, 80)}" created, switched OFF (workflow_id=${workflowId || 'unknown'}, ${nodes.length} steps). It runs nothing until `
                    + 'the person checks it and switches it on in Deplao (Workflow page). Tell the user that.',
                setupLine,
                warnings.length > 0 ? `Notes:\n${warnings.map(item => `- ${item}`).join('\n')}` : undefined,
            ]),
            data: {
                created: true,
                ...(workflowId ? { workflow_id: workflowId } : {}),
                name,
                enabled: false,
                steps: nodes.length,
                ...(setup.length > 0 ? { needs_setup: setup } : {}),
                ...(warnings.length > 0 ? { warnings } : {}),
            },
            audit: accountIds.length === 1 ? { accountId: accountIds[0] } : undefined,
        });
    },
});

export const workflowCreateTools = [listWorkflowNodeTypesTool, createWorkflowTool];
