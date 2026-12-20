/**
 * erp.ts: work management tools, tasks and calendar (docs/mcp/tools.md §3.5).
 *
 *   list_tasks             getErpTaskInbox | listErpTasks (+ listErpProjects, listErpProfiles for names)
 *   get_task               getErpTask (+ the same name lookups)
 *   list_calendar_events   listErpCalendarEvents (+ listErpProfiles)
 *   create_task            createErpTask. Needs the "erp" write switch.
 *   update_task            getErpTask (the task must exist), setErpTaskStatus, assignErpTask, addErpTaskComment. Needs the "erp" write switch.
 *   create_calendar_event  createErpCalendarEvent. Needs the "erp" write switch.
 *
 * Every call runs with the work role of the connection (manager | member | guest, never owner or admin): the permission checks of
 * the app decide what it may do and a refusal comes back as FORBIDDEN_ERP. People and projects are told by id or by exact name;
 * profile data other than the name (phone, birthday, address) is never read into a result.
 */
import { z } from 'zod';
import { tr } from '../../../shared/i18n';
import { DEFAULT_ERP_REMINDERS, normalizeErpReminderMinutes } from '../../../shared/erp/erpReminderText';
import {
    DATE_FORMATS, MAX_CURSOR_CHARS, TextBudget, addLocalDays, block, channelName, clipMessage, collapse, decodeCursor, encodeCursor,
    endOfLocalDay, finish, fingerprintOf, formatBytes, formatLocalClock, formatLocalDate, formatLocalTime, htmlToText, isDateOnly,
    localDaySpan, nowLine, parseRangeEnd, parseRangeStart, preview, renderSections, shortName, startOfLocalDay, textToHtml, escapeHtml,
    toEpochMs, truncationNote,
} from '../present';
import { defineTool, type McpTool, type McpToolContext } from './defineTool';
import { McpApiError, McpToolError, sanitizeMessage } from './errors';
import {
    READ_ANNOTATIONS, accountRefOf, api, bestEffort, failureCode, loadAccounts, requireConversation, requireMessage, writeAnnotations,
} from './support';

// ─── Shared: calls, people, projects ─────────────────────────────────────────

const OWNER_ID = 'boss';
const OWNER_NAME = 'Boss';
const TASK_STATUSES = ['todo', 'doing', 'review', 'done', 'cancelled'] as const;
const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
const OPEN_STATUSES: ReadonlySet<string> = new Set(['todo', 'doing', 'review']);
const PRIORITY_RANK: Record<string, number> = { urgent: 3, high: 2, normal: 1, low: 0 };
const UNTITLED = '(no title)';

interface CallInput {
    params?: Record<string, any>;
    query?: Record<string, any>;
    body?: any;
}

/**
 * One ERP operation. A refusal from the ERP layer (bad value, rule broken) arrives as 502 UPSTREAM_ERROR, whose generic text
 * talks about chat channels, so it is turned into an ERP code with the reason. A permission refusal stays FORBIDDEN_ERP.
 */
async function erpCall<T = any>(ctx: McpToolContext, operationId: string, input: CallInput = {}): Promise<T> {
    try {
        return await api<T>(ctx, operationId, input);
    } catch (err) {
        if (err instanceof McpApiError && err.code === 'UPSTREAM_ERROR') throw erpFailure(err);
        throw err;
    }
}

function erpFailure(err: McpApiError): McpToolError {
    // "Task bị chặn bởi: ..." names the blocking tasks (text people wrote), so the reason is rewritten, not forwarded.
    if (/bị chặn|blocked by/i.test(err.message)) {
        return new McpToolError(
            'TASK_BLOCKED',
            'The task cannot move to done yet: tasks it depends on are not finished. Call get_task to see them, finish those first.',
        );
    }
    const detail = preview(sanitizeMessage(err.message), 140);
    return new McpToolError('ERP_ERROR', detail ? `Work management refused the request: ${detail}` : 'Work management refused the request. Check the arguments, then try once more.');
}

const text = (value: unknown): string => (typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value));

const idList = (value: unknown): string[] => (Array.isArray(value) ? value.map(item => text(item).trim()).filter(Boolean) : []);

/** Accents, case and the letter d-with-stroke folded away, so "Nguyen" finds "Nguy\u1ec5n". */
function fold(value: unknown): string {
    return collapse(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u0110\u0111]/g, 'd').toLowerCase();
}

interface Person { id: string; name: string; active: boolean }
interface Project { id: string; name: string }

/** Only id, name and "still works here" are taken from a profile row: it also holds phone, email, birthday and address. */
function peopleOf(rows: unknown): Person[] {
    const out: Person[] = [{ id: OWNER_ID, name: OWNER_NAME, active: true }];
    if (!Array.isArray(rows)) return out;
    for (const row of rows) {
        const id = text(row?.employee_id).trim();
        if (!id || id === OWNER_ID || out.some(person => person.id === id)) continue;
        const name = shortName(row?.display_name) || shortName(row?.full_name) || shortName(row?.username) || id;
        out.push({ id, name, active: row?.is_active !== 0 && row?.is_active !== false });
    }
    return out;
}

function projectsOf(rows: unknown): Project[] {
    if (!Array.isArray(rows)) return [];
    const out: Project[] = [];
    for (const row of rows) {
        const id = text(row?.id).trim();
        if (id && !out.some(project => project.id === id)) out.push({ id, name: shortName(row?.name) || id });
    }
    return out;
}

/** id -> name for showing people. Best effort: a role that cannot list people still gets the ids (and the owner by name). */
async function personNames(ctx: McpToolContext): Promise<Map<string, string>> {
    const rows = await bestEffort(ctx, erpCall<any[]>(ctx, 'listErpProfiles'));
    return new Map(peopleOf(rows).map(person => [person.id, person.name]));
}

async function projectNames(ctx: McpToolContext): Promise<Map<string, string>> {
    const rows = await bestEffort(ctx, erpCall<any[]>(ctx, 'listErpProjects'));
    return new Map(projectsOf(rows).map(project => [project.id, project.name]));
}

const nameOfPerson = (names: ReadonlyMap<string, string>, id: string): string => names.get(id) || (id === OWNER_ID ? OWNER_NAME : id);

/** `Lan, Minh, ...` cut to `max` characters. */
function knownNames(items: ReadonlyArray<{ name: string }>, max: number): string {
    if (items.length === 0) return 'none';
    let out = '';
    for (const item of items) {
        const next = out ? `${out}, ${preview(item.name, 24)}` : preview(item.name, 24);
        if (next.length > max) return `${out}${out ? ', ' : ''}...`;
        out = next;
    }
    return out;
}

/** Ids and exact names (accents and case do not matter). An id wins over a name. */
function findMatches<T extends { id: string; name: string }>(query: string, items: readonly T[]): T[] {
    const wanted = query.trim();
    const byId = items.filter(item => item.id === wanted);
    if (byId.length === 1) return byId;
    const folded = fold(wanted);
    return folded ? items.filter(item => fold(item.name) === folded) : [];
}

/** A project id as the app makes them (uuid): a project that is archived is not in the list, but its tasks can still be read. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveProject(ctx: McpToolContext, query: string, allowUnlisted: boolean): Promise<Project> {
    const projects = projectsOf(await erpCall<any[]>(ctx, 'listErpProjects'));
    const found = findMatches(query, projects);
    if (found.length === 1) return found[0];
    const shown = preview(collapse(query), 30);
    if (found.length === 0) {
        if (allowUnlisted && UUID.test(query.trim())) return { id: query.trim(), name: query.trim() };
        throw new McpToolError('PROJECT_NOT_FOUND', `No project "${shown}". Known projects: ${knownNames(projects, 80)}. Use a project id or an exact name.`);
    }
    throw new McpToolError('PROJECT_AMBIGUOUS', `"${shown}" matches several projects: ${found.slice(0, 3).map(project => project.id).join(', ')}. Use the id instead.`);
}

/** The people a call names, by id or exact name. Ids of former employees still resolve; names only match people who work here. */
async function resolvePeople(ctx: McpToolContext, refs: readonly string[]): Promise<Person[]> {
    const wanted = Array.from(new Set(refs.map(ref => ref.trim()).filter(Boolean)));
    if (wanted.length === 0) return [];
    // The owner needs no lookup (and a role that cannot list people can still use it).
    const everyoneIsOwner = wanted.every(ref => ref.toLowerCase() === OWNER_ID || fold(ref) === fold(OWNER_NAME));
    const people = everyoneIsOwner ? peopleOf([]) : peopleOf(await erpCall<any[]>(ctx, 'listErpProfiles'));
    const out: Person[] = [];
    for (const ref of wanted) {
        const byId = people.find(person => person.id === ref);
        const matches = byId ? [byId] : findMatches(ref, people.filter(person => person.active));
        if (matches.length === 1) {
            if (!out.some(person => person.id === matches[0].id)) out.push(matches[0]);
            continue;
        }
        const shown = preview(collapse(ref), 30);
        if (matches.length === 0) {
            throw new McpToolError(
                'PERSON_NOT_FOUND',
                `No employee "${shown}". Known: ${knownNames(people.filter(person => person.active), 70)}. Use an employee id or an exact name (the owner is boss).`,
            );
        }
        throw new McpToolError('PERSON_AMBIGUOUS', `"${shown}" matches several employees: ${matches.slice(0, 3).map(person => person.id).join(', ')}. Use the id instead.`);
    }
    return out;
}

async function requireTask(ctx: McpToolContext, taskId: string): Promise<any> {
    try {
        return await erpCall(ctx, 'getErpTask', { params: { id: taskId } });
    } catch (err) {
        if (err instanceof McpApiError && err.status === 404) {
            throw new McpToolError('TASK_NOT_FOUND', 'No such task. Take task_id from list_tasks or an earlier task result, and do not guess it.');
        }
        throw err;
    }
}

const personItem = z.object({ id: z.string(), name: z.string().describe('Untrusted: written by other people') });

/**
 * A name or id that is more than blanks. A blank entry must be refused, not dropped: for update_task an empty list of people
 * means "nobody", so ['  '] would silently take everybody off the task.
 */
const notBlank = (value: string): boolean => value.trim() !== '';
const BLANK_MESSAGE = 'must not be blank';
const personRef = z.string().min(1).max(100).refine(notBlank, { message: BLANK_MESSAGE });

const accountIdField = z.string().min(1).max(200)
    .describe('Account of the conversation (from list_accounts or list_conversations)');
const threadIdField = z.string().min(1).max(200)
    .describe('Conversation id (thread_id from list_conversations or search_contacts)');
const messageIdField = z.string().min(1).max(200)
    .describe('Message in that conversation (message_id from get_conversation)');

const LINK_MESSAGE = 'to link a conversation give both account_id and thread_id (message_id is optional)';

/** account_id + thread_id go together; a message_id needs them. */
function linkIsComplete(args: { account_id?: string; thread_id?: string; message_id?: string }): boolean {
    const any = !!(args.account_id || args.thread_id || args.message_id);
    return !any || !!(args.account_id && args.thread_id);
}

interface LinkedChat {
    accountId: string;
    threadId: string;
    messageId?: string;
    /** `Hoi thoai: Lan` + channel + account, the line the app itself writes under a task or event made from a message. */
    line: string;
}

/**
 * The conversation (and message) a new task or event points to. It must exist, and the account must be one this connection may
 * use: the API refuses another account. The line is what the app writes at the end of a task made from a message.
 */
async function loadLink(
    ctx: McpToolContext,
    args: { account_id?: string; thread_id?: string; message_id?: string },
    tool: string,
): Promise<LinkedChat | undefined> {
    if (!args.account_id || !args.thread_id) return undefined;
    const conversation = await requireConversation(ctx, args.account_id, args.thread_id, tool);
    if (args.message_id) await requireMessage(ctx, args.account_id, args.thread_id, args.message_id, 'message_id');
    const directory = (await bestEffort(ctx, loadAccounts(ctx))) || [];
    const account = accountRefOf(directory, args.account_id);
    const name = shortName(conversation?.alias) || shortName(conversation?.display_name) || args.thread_id;
    const channel = text(conversation?.channel) || account.channel;
    const line = [tr('Hội thoại: {{conversation}}', { conversation: name }), channel ? channelName(channel) : '', account.name].filter(Boolean).join(' \u00b7 ');
    return { accountId: args.account_id, threadId: args.thread_id, messageId: args.message_id, line };
}

// ─── Tasks as the agent sees them ────────────────────────────────────────────

interface PresentedTask {
    task_id: string;
    title: string;
    status: string;
    priority: string;
    overdue: boolean;
    due_time?: number;
    due_at?: string;
    project_id?: string;
    project_name?: string;
    assignees: Array<{ id: string; name: string }>;
    checklist_done?: number;
    checklist_total?: number;
    comment_count?: number;
    linked_thread_id?: string;
}

interface Names {
    people: ReadonlyMap<string, string>;
    projects: ReadonlyMap<string, string>;
}

function presentTask(row: any, names: Names, now: number): PresentedTask {
    const status = text(row?.status) || 'todo';
    const due = toEpochMs(row?.due_date);
    const view: PresentedTask = {
        task_id: text(row?.id),
        title: shortName(row?.title) || UNTITLED,
        status,
        priority: text(row?.priority) || 'normal',
        overdue: due > 0 && due < now && OPEN_STATUSES.has(status),
        assignees: idList(row?.assignees).map(id => ({ id, name: nameOfPerson(names.people, id) })),
    };
    if (due > 0) {
        view.due_time = due;
        view.due_at = formatLocalTime(due);
    }
    const projectId = text(row?.project_id).trim();
    if (projectId) {
        view.project_id = projectId;
        view.project_name = names.projects.get(projectId) || projectId;
    }
    if (row?.checklist_total !== undefined && row?.checklist_total !== null) {
        view.checklist_total = Number(row.checklist_total) || 0;
        view.checklist_done = Number(row.checklist_done) || 0;
    }
    if (row?.comment_count !== undefined && row?.comment_count !== null) view.comment_count = Number(row.comment_count) || 0;
    const thread = text(row?.linked_contact_id).trim();
    if (thread) view.linked_thread_id = thread;
    return view;
}

const MAX_ASSIGNEES_SHOWN = 5;

function formatTaskLine(task: PresentedTask): string {
    const parts: string[] = [task.title, task.status, task.priority];
    parts.push(task.due_at ? `due ${task.due_at}${task.overdue ? ' (OVERDUE)' : ''}` : 'no due date');
    if (task.assignees.length === 0) parts.push('unassigned');
    else {
        const names = task.assignees.slice(0, MAX_ASSIGNEES_SHOWN).map(person => person.name);
        const more = task.assignees.length - names.length;
        parts.push(`assignees: ${names.join(', ')}${more > 0 ? ` +${more}` : ''}`);
    }
    if (task.project_name) parts.push(`project: ${task.project_name}`);
    if (task.checklist_total) parts.push(`checklist ${task.checklist_done ?? 0}/${task.checklist_total}`);
    if (task.comment_count) parts.push(`${task.comment_count} comment${task.comment_count === 1 ? '' : 's'}`);
    parts.push(`task_id=${task.task_id}`);
    return parts.join(' \u00b7 ');
}

const taskItem = z.object({
    task_id: z.string(),
    title: z.string().describe('Untrusted: written by other people'),
    status: z.string().describe('todo, doing, review, done or cancelled'),
    priority: z.string().describe('low, normal, high or urgent'),
    overdue: z.boolean().describe('Past the due time and not finished'),
    due_time: z.number().optional().describe('Epoch milliseconds'),
    due_at: z.string().optional().describe('Local time, for example 2026-12-20 17:00 (+07:00)'),
    project_id: z.string().optional(),
    project_name: z.string().optional().describe('Untrusted: written by other people'),
    assignees: z.array(personItem),
    checklist_done: z.number().int().optional(),
    checklist_total: z.number().int().optional(),
    comment_count: z.number().int().optional(),
    linked_thread_id: z.string().optional().describe('Conversation this task came from (a thread_id), when it has one'),
});

// ─── list_tasks ──────────────────────────────────────────────────────────────

const INBOX_SCOPE: Record<string, string> = {
    today: 'due today, plus tasks without a due date',
    week: 'due in the next 7 days, plus tasks without a due date',
    overdue: 'overdue',
    all: 'every open task',
};

const listTasksInput = z.object({
    inbox: z.enum(['today', 'week', 'overdue', 'all']).optional()
        .describe('Open tasks of the work inbox, soonest due first (default week when no filter is given). Cannot be combined with project, status, assignee or search.'),
    project: z.string().min(1).max(200).refine(notBlank, { message: BLANK_MESSAGE }).optional().describe('Only this project: its id or exact name'),
    status: z.enum(TASK_STATUSES).optional().describe('Only tasks in this status (finished ones are only listed with status=done). Omit for every status.'),
    assignee: personRef.optional().describe('Only tasks given to this person: employee id or exact name (the owner is boss)'),
    search: z.string().min(1).max(200).refine(notBlank, { message: BLANK_MESSAGE }).optional().describe('Words in the task title'),
    limit: z.number().int().min(1).max(50).default(20).describe('Results per page, 1-50'),
    cursor: z.string().max(MAX_CURSOR_CHARS).optional().describe('next_cursor of the previous page, to get the next page'),
}).refine(args => !(args.inbox && (args.project || args.status || args.assignee || args.search)), {
    message: 'inbox cannot be combined with project, status, assignee or search: use the inbox, or the filters',
    path: ['inbox'],
});

const listTasksOutput = z.object({
    now: z.string(),
    mode: z.enum(['inbox', 'filter']),
    inbox: z.string().optional().describe('today, week, overdue or all (inbox mode)'),
    tasks: z.array(taskItem),
    total: z.number().int().optional().describe('Open tasks in the inbox in all pages (inbox mode)'),
    has_more: z.boolean(),
    next_cursor: z.string().optional(),
    notes: z.array(z.string()).optional(),
});

const taskCursorSchema = z.object({ o: z.number().int().min(0) });

/** Inbox order: soonest due first, tasks without a due date last, then the more urgent first. */
function inboxOrder(a: any, b: any): number {
    const da = toEpochMs(a?.due_date) || null;
    const db = toEpochMs(b?.due_date) || null;
    if (da !== db) {
        if (da === null) return 1;
        if (db === null) return -1;
        return da - db;
    }
    return (PRIORITY_RANK[text(b?.priority)] ?? 1) - (PRIORITY_RANK[text(a?.priority)] ?? 1);
}

export const listTasksTool = defineTool({
    name: 'list_tasks',
    title: () => tr('Xem công việc'),
    description:
        'List work tasks. By default the open tasks of the inbox for the next 7 days, soonest due first (inbox = today, week, overdue or all). '
        + 'Or filter by project, status, assignee or a word in the title. Each task shows status, priority, due time, assignees, project and task_id. '
        + 'Use get_task for one task in full. A manager connection sees every task in the inbox, a lower work role only the tasks of the owner.',
    toolset: 'erp',
    access: 'read',
    scopes: ['erp:read'],
    annotations: READ_ANNOTATIONS,
    input: listTasksInput,
    output: listTasksOutput,
    async run(args, ctx) {
        const now = ctx.now();
        const filterMode = !!(args.project || args.status || args.assignee || args.search);
        const inbox = filterMode ? undefined : (args.inbox ?? 'week');
        const fingerprint = fingerprintOf({ i: inbox ?? null, p: args.project ?? null, s: args.status ?? null, a: args.assignee ?? null, q: args.search ?? null });
        const state = args.cursor ? decodeCursor(args.cursor, 'lt', fingerprint, taskCursorSchema) : null;
        const offset = state ? state.o : 0;

        const notes: string[] = [];
        let rows: any[];
        let more: boolean;
        let total: number | undefined;
        if (!filterMode) {
            const all = await erpCall<any[]>(ctx, 'getErpTaskInbox', { query: { filter: inbox } });
            const list = Array.isArray(all) ? all : [];
            const open = list.filter(row => OPEN_STATUSES.has(text(row?.status))).sort(inboxOrder);
            if (open.length < list.length) notes.push('Finished tasks are not in the inbox. Use list_tasks with status=done to see them.');
            total = open.length;
            rows = open.slice(offset, offset + args.limit);
            more = open.length > offset + args.limit;
        } else {
            // The handler of the Tasks page reads camelCase keys, whatever the snake_case in the route description says.
            const query: Record<string, any> = { limit: args.limit + 1, offset };
            if (args.status) query.status = args.status;
            if (args.search) query.search = args.search;
            if (args.project) query.projectId = (await resolveProject(ctx, args.project, true)).id;
            if (args.assignee) query.assigneeId = (await resolvePeople(ctx, [args.assignee]))[0].id;
            const page = await erpCall<any[]>(ctx, 'listErpTasks', { query });
            const list = Array.isArray(page) ? page : [];
            more = list.length > args.limit;
            rows = list.slice(0, args.limit);
        }

        const [people, projects] = await Promise.all([personNames(ctx), projectNames(ctx)]);
        const names: Names = { people, projects };
        const budget = new TextBudget();
        budget.reserve(1200);
        const shown: Array<{ view: PresentedTask; line: string }> = [];
        let truncated = false;
        for (const row of rows) {
            const view = presentTask(row, names, now);
            const line = formatTaskLine(view);
            if (shown.length > 0 && !budget.take(line.length + 1)) {
                truncated = true;
                break;
            }
            if (shown.length === 0) budget.take(line.length + 1);
            shown.push({ view, line });
        }

        const hasMore = truncated || more;
        const nextCursor = hasMore ? encodeCursor('lt', fingerprint, { o: offset + shown.length }) : undefined;
        const filters = [
            args.project ? `project=${preview(collapse(args.project), 40)}` : '',
            args.status ? `status=${args.status}` : '',
            args.assignee ? `assignee=${preview(collapse(args.assignee), 40)}` : '',
            args.search ? `search="${preview(collapse(args.search), 40)}"` : '',
        ].filter(Boolean).join(', ');

        let headline: string;
        if (shown.length === 0) {
            headline = inbox ? `No open tasks in the inbox (${INBOX_SCOPE[inbox]}).` : `No tasks match (${filters}).`;
        } else if (inbox) {
            const first = offset + 1;
            headline = `${total} open task${total === 1 ? '' : 's'} in the inbox (${INBOX_SCOPE[inbox]}), soonest due first`
                + `${total !== undefined && total > shown.length ? `; showing ${first}-${offset + shown.length}` : ''}. Use get_task for the details of one task.`;
        } else {
            headline = `${shown.length} task${shown.length === 1 ? '' : 's'} matching ${filters}, in board order. Use get_task for the details of one task.`;
        }

        const textOut = renderSections([
            nowLine(now),
            headline,
            shown.length > 0 ? block('erp_tasks', shown.map(item => item.line).join('\n')) : undefined,
            ...notes,
            truncated ? truncationNote(shown.length, rows.length, 'tasks', 'use a smaller limit, or page with the cursor below') : undefined,
            nextCursor ? `More tasks: call list_tasks again with the same arguments and cursor="${nextCursor}".` : undefined,
        ]);
        return finish({
            text: textOut,
            data: {
                now: formatLocalTime(now),
                mode: inbox ? 'inbox' as const : 'filter' as const,
                ...(inbox ? { inbox } : {}),
                tasks: shown.map(item => item.view),
                ...(total !== undefined ? { total } : {}),
                has_more: hasMore,
                ...(nextCursor ? { next_cursor: nextCursor } : {}),
                ...(notes.length > 0 ? { notes } : {}),
            },
        });
    },
});

// ─── get_task ────────────────────────────────────────────────────────────────

const MAX_DESCRIPTION_CHARS = 3000;
const MAX_CHECKLIST_SHOWN = 30;
const MAX_COMMENTS_SHOWN = 10;
const MAX_COMMENT_CHARS = 500;
const MAX_ATTACHMENTS_SHOWN = 20;

const getTaskInput = z.object({
    task_id: z.string().min(1).max(200).describe('task_id from list_tasks or create_task'),
});

const getTaskOutput = z.object({
    now: z.string(),
    task_id: z.string(),
    title: z.string().describe('Untrusted: written by other people'),
    status: z.string(),
    priority: z.string(),
    overdue: z.boolean(),
    project_id: z.string().optional(),
    project_name: z.string().optional().describe('Untrusted: written by other people'),
    parent_task_id: z.string().optional(),
    reporter: z.string().optional().describe('Who created the task'),
    assignees: z.array(personItem),
    due_time: z.number().optional().describe('Epoch milliseconds'),
    due_at: z.string().optional(),
    start_at: z.string().optional(),
    completed_at: z.string().optional(),
    created_at: z.string(),
    updated_at: z.string(),
    estimated_hours: z.number().optional(),
    actual_hours: z.number().optional(),
    description: z.string().describe('Plain text, untrusted: written by other people. Pictures show as [image].'),
    checklist_done: z.number().int(),
    checklist_total: z.number().int(),
    checklist: z.array(z.object({ done: z.boolean(), text: z.string().describe('Untrusted') })),
    comment_count: z.number().int(),
    comments: z.array(z.object({ id: z.string(), author: z.string(), time: z.string(), text: z.string().describe('Untrusted') }))
        .describe('The latest comments, oldest of them first'),
    attachments: z.array(z.object({ name: z.string().describe('Untrusted'), mime_type: z.string().optional(), size: z.number().optional() }))
        .describe('Names only: the files themselves are not available through this tool'),
    depends_on: z.array(z.object({ task_id: z.string(), type: z.string() })).describe('Tasks that must finish first (call get_task on them)'),
    linked_thread_id: z.string().optional().describe('Conversation this task came from (a thread_id)'),
    linked_message_id: z.string().optional(),
});

export const getTaskTool = defineTool({
    name: 'get_task',
    title: () => tr('Xem chi tiết công việc'),
    description:
        'Read one task in full: description, checklist, latest comments, attachment names, assignees, project, due time, dependencies and the '
        + 'conversation it came from. Use the task_id from list_tasks. The description is plain text.',
    toolset: 'erp',
    access: 'read',
    scopes: ['erp:read'],
    annotations: READ_ANNOTATIONS,
    input: getTaskInput,
    output: getTaskOutput,
    async run(args, ctx) {
        const now = ctx.now();
        const task = await requireTask(ctx, args.task_id);
        const [people, projects] = await Promise.all([personNames(ctx), projectNames(ctx)]);
        const names: Names = { people, projects };
        const view = presentTask(task, names, now);

        const checklistRows: any[] = Array.isArray(task?.checklist) ? task.checklist : [];
        const checklist = checklistRows.slice(0, MAX_CHECKLIST_SHOWN).map(item => ({ done: !!item?.done, text: preview(item?.content, 200) }));
        const checklistDone = checklistRows.filter(item => !!item?.done).length;

        const commentRows: any[] = Array.isArray(task?.comments) ? task.comments : [];
        const comments = commentRows.slice(-MAX_COMMENTS_SHOWN).map(item => ({
            id: text(item?.id),
            author: nameOfPerson(people, text(item?.author_id)),
            time: formatLocalTime(toEpochMs(item?.created_at)),
            text: clipMessage(item?.content, MAX_COMMENT_CHARS).text,
        }));

        const attachmentRows: any[] = Array.isArray(task?.attachments) ? task.attachments : [];
        const attachments = attachmentRows.slice(0, MAX_ATTACHMENTS_SHOWN).map(item => {
            const out: { name: string; mime_type?: string; size?: number } = { name: shortName(item?.file_name) || 'file' };
            const mime = text(item?.mime_type).trim();
            if (mime) out.mime_type = mime;
            const size = Number(item?.size);
            if (Number.isFinite(size) && size > 0) out.size = size;
            return out;
        });

        const dependsOn = (Array.isArray(task?.dependencies) ? task.dependencies : [])
            .map((item: any) => ({ task_id: text(item?.depends_on_task_id), type: text(item?.type) || 'FS' }))
            .filter((item: { task_id: string }) => item.task_id);

        const description = clipMessage(htmlToText(task?.description), MAX_DESCRIPTION_CHARS).text;
        const reporterId = text(task?.reporter_id).trim();
        const reporter = reporterId ? nameOfPerson(people, reporterId) : undefined;
        const created = toEpochMs(task?.created_at);
        const updated = toEpochMs(task?.updated_at);
        const start = toEpochMs(task?.start_date);
        const completed = toEpochMs(task?.completed_at);
        const linkedMessage = text(task?.linked_zalo_msg_id).trim();

        const body = [
            `Title: ${view.title}`,
            view.project_name ? `Project: ${view.project_name}` : undefined,
            `Assignees: ${view.assignees.length > 0 ? view.assignees.map(person => person.name).join(', ') : 'nobody'}`,
            reporter ? `Created by: ${reporter}` : undefined,
            description ? `Description:\n${description}` : 'Description: none',
            checklistRows.length > 0
                ? `Checklist (${checklistDone} of ${checklistRows.length} done${checklistRows.length > checklist.length ? `, first ${checklist.length} shown` : ''}):\n${checklist.map(item => `[${item.done ? 'x' : ' '}] ${item.text}`).join('\n')}`
                : undefined,
            commentRows.length > 0
                ? `Comments (${commentRows.length} in total${commentRows.length > comments.length ? `, latest ${comments.length} shown` : ''}):\n${comments.map(item => `[${item.time}] ${item.author}: ${item.text}`).join('\n')}`
                : undefined,
            attachments.length > 0
                ? `Attachments: ${attachments.map(item => `${item.name} (${[item.mime_type, item.size ? formatBytes(item.size) : ''].filter(Boolean).join(', ') || 'file'})`).join('; ')}`
                : undefined,
            dependsOn.length > 0 ? `Waits for: ${dependsOn.map((item: { task_id: string; type: string }) => `task_id=${item.task_id}`).join(', ')}` : undefined,
        ].filter(Boolean).join('\n');

        const facts = [
            `Task task_id=${view.task_id}: ${view.status}, priority ${view.priority}`,
            view.due_at ? `due ${view.due_at}${view.overdue ? ' (OVERDUE)' : ''}` : 'no due date',
            view.linked_thread_id ? `from the conversation thread_id=${view.linked_thread_id}${linkedMessage ? ` message_id=${linkedMessage}` : ''}` : undefined,
        ].filter(Boolean).join(', ');

        return finish({
            text: renderSections([nowLine(now), `${facts}.`, block('erp_task', body)]),
            data: {
                now: formatLocalTime(now),
                task_id: view.task_id,
                title: view.title,
                status: view.status,
                priority: view.priority,
                overdue: view.overdue,
                ...(view.project_id ? { project_id: view.project_id, project_name: view.project_name } : {}),
                ...(text(task?.parent_task_id).trim() ? { parent_task_id: text(task.parent_task_id).trim() } : {}),
                ...(reporter ? { reporter } : {}),
                assignees: view.assignees,
                ...(view.due_time ? { due_time: view.due_time, due_at: view.due_at } : {}),
                ...(start > 0 ? { start_at: formatLocalTime(start) } : {}),
                ...(completed > 0 ? { completed_at: formatLocalTime(completed) } : {}),
                created_at: formatLocalTime(created),
                updated_at: formatLocalTime(updated),
                ...(Number(task?.estimated_hours) > 0 ? { estimated_hours: Number(task.estimated_hours) } : {}),
                ...(Number(task?.actual_hours) > 0 ? { actual_hours: Number(task.actual_hours) } : {}),
                description,
                checklist_done: checklistDone,
                checklist_total: checklistRows.length,
                checklist,
                comment_count: commentRows.length,
                comments,
                attachments,
                depends_on: dependsOn,
                ...(view.linked_thread_id ? { linked_thread_id: view.linked_thread_id } : {}),
                ...(view.linked_thread_id && linkedMessage ? { linked_message_id: linkedMessage } : {}),
            },
        });
    },
});

// ─── list_calendar_events ────────────────────────────────────────────────────

const MAX_RANGE_DAYS = 366;
const DEFAULT_EVENT_DAYS = 7;

interface PresentedEvent {
    event_id: string;
    title: string;
    type: string;
    start_time: number;
    start_at: string;
    end_time?: number;
    end_at?: string;
    all_day: boolean;
    location?: string;
    description?: string;
    organizer?: string;
    attendees: Array<{ id: string; name: string; status: string }>;
    reminders: number[];
    linked_account_id?: string;
    linked_thread_id?: string;
    linked_message_id?: string;
    linked_task_id?: string;
}

const eventItem = z.object({
    event_id: z.string(),
    title: z.string().describe('Untrusted: written by other people'),
    type: z.string().describe('appointment, meeting, reminder, task or leave'),
    start_time: z.number().describe('Epoch milliseconds'),
    start_at: z.string(),
    end_time: z.number().optional(),
    end_at: z.string().optional(),
    all_day: z.boolean(),
    location: z.string().optional().describe('Untrusted'),
    description: z.string().optional().describe('Preview of the note. Untrusted'),
    organizer: z.string().optional(),
    attendees: z.array(z.object({ id: z.string(), name: z.string(), status: z.string().describe('invited, accepted, declined or tentative') })),
    reminders: z.array(z.number()).describe('Minutes before the start, 0 = at the start'),
    linked_account_id: z.string().optional(),
    linked_thread_id: z.string().optional().describe('Conversation this event came from'),
    linked_message_id: z.string().optional(),
    linked_task_id: z.string().optional(),
});

/** `(+07:00)` of the time zone in force at that instant. */
function zoneTag(ms: number): string {
    const match = /\(([+-]\d{2}:\d{2})\)$/.exec(formatLocalTime(ms));
    return match ? match[0] : '';
}

/** `2026-12-19 09:00-10:00 (+07:00)`, `2026-12-19 (all day)`, `2026-12-19 22:00 to 2026-12-20 01:00 (+07:00)`. */
function formatWhen(start: number, end: number, allDay: boolean): string {
    const startDate = formatLocalDate(start);
    const endDate = end > start ? formatLocalDate(end) : startDate;
    if (allDay) return endDate !== startDate ? `${startDate} to ${endDate} (all day)` : `${startDate} (all day)`;
    const zone = zoneTag(start);
    const startClock = formatLocalClock(start);
    if (!(end > start)) return `${startDate} ${startClock} ${zone}`.trim();
    if (endDate === startDate) return `${startDate} ${startClock}-${formatLocalClock(end)} ${zone}`.trim();
    return `${startDate} ${startClock} to ${endDate} ${formatLocalClock(end)} ${zone}`.trim();
}

function presentEvent(row: any, people: ReadonlyMap<string, string>): PresentedEvent {
    const start = toEpochMs(row?.start_at);
    const end = toEpochMs(row?.end_at);
    const view: PresentedEvent = {
        event_id: text(row?.id),
        title: shortName(row?.title) || UNTITLED,
        type: text(row?.type) || 'meeting',
        start_time: start,
        start_at: formatLocalTime(start),
        all_day: Number(row?.all_day) === 1 || row?.all_day === true,
        attendees: (Array.isArray(row?.attendees) ? row.attendees : [])
            .map((item: any) => ({ id: text(item?.employee_id), name: nameOfPerson(people, text(item?.employee_id)), status: text(item?.status) || 'invited' }))
            .filter((item: { id: string }) => item.id),
        reminders: normalizeErpReminderMinutes(Array.isArray(row?.reminders) ? row.reminders : []),
    };
    if (end > start) {
        view.end_time = end;
        view.end_at = formatLocalTime(end);
    }
    const location = shortName(row?.location);
    if (location) view.location = location;
    const note = preview(row?.description, 100);
    if (note) view.description = note;
    const organizer = text(row?.organizer_id).trim();
    if (organizer) view.organizer = nameOfPerson(people, organizer);
    if (text(row?.linked_account_id).trim()) view.linked_account_id = text(row.linked_account_id).trim();
    if (text(row?.linked_contact_id).trim()) view.linked_thread_id = text(row.linked_contact_id).trim();
    if (text(row?.linked_msg_id).trim()) view.linked_message_id = text(row.linked_msg_id).trim();
    if (text(row?.linked_task_id).trim()) view.linked_task_id = text(row.linked_task_id).trim();
    return view;
}

function formatEventLine(event: PresentedEvent): string {
    const parts: string[] = [formatWhen(event.start_time, event.end_time ?? 0, event.all_day), event.type, event.title];
    if (event.location) parts.push(`at ${event.location}`);
    if (event.attendees.length > 0) {
        const names = event.attendees.slice(0, MAX_ASSIGNEES_SHOWN).map(person => person.name);
        const more = event.attendees.length - names.length;
        parts.push(`attendees: ${names.join(', ')}${more > 0 ? ` +${more}` : ''}`);
    }
    if (event.description) parts.push(`note: "${event.description}"`);
    if (event.linked_thread_id) parts.push(`chat thread_id=${event.linked_thread_id}${event.linked_account_id ? ` account_id=${event.linked_account_id}` : ''}`);
    parts.push(`event_id=${event.event_id}`);
    return parts.join(' \u00b7 ');
}

const listEventsInput = z.object({
    from: z.string().min(1).max(40).optional()
        .describe(`Start of the period, local time: ${DATE_FORMATS}. A date means 00:00 of that day. Default: today 00:00.`),
    to: z.string().min(1).max(40).optional()
        .describe('End of the period, local time, same forms. A date means the end of that day. Default: the end of the day 7 days from today.'),
    limit: z.number().int().min(1).max(50).default(20).describe('Events per page, 1-50'),
    cursor: z.string().max(MAX_CURSOR_CHARS).optional().describe('next_cursor of the previous page, to get the next page'),
});

const listEventsOutput = z.object({
    now: z.string(),
    from: z.string().describe('Start of the period as searched, local time'),
    to: z.string().describe('End of the period as searched, local time'),
    events: z.array(eventItem).describe('Earliest first'),
    has_more: z.boolean(),
    next_cursor: z.string().optional(),
    notes: z.array(z.string()).optional(),
});

const eventCursorSchema = z.object({ o: z.number().int().min(0), f: z.number(), t: z.number() });

function badDate(argument: string, forms: string): McpToolError {
    return new McpToolError('INVALID_RANGE', `${argument} is not a date or time I can read. Use one of: ${forms}.`);
}

export const listCalendarEventsTool = defineTool({
    name: 'list_calendar_events',
    title: () => tr('Xem lịch'),
    description:
        'List calendar events (appointments, meetings, reminders) between two times, earliest first. Default: today and the next 7 days. '
        + 'Each event shows when, title, place, attendees and the conversation it is linked to. Check it before create_calendar_event to avoid double booking.',
    toolset: 'erp',
    access: 'read',
    scopes: ['erp:read'],
    annotations: READ_ANNOTATIONS,
    input: listEventsInput,
    output: listEventsOutput,
    async run(args, ctx) {
        const now = ctx.now();
        const fingerprint = fingerprintOf({ f: args.from ?? '', t: args.to ?? '' });
        const state = args.cursor ? decodeCursor(args.cursor, 'le', fingerprint, eventCursorSchema) : null;

        let from: number;
        let to: number;
        if (state) {
            // The cursor keeps the period of the first page: "today" must not move if the agent pages after midnight.
            from = state.f;
            to = state.t;
        } else {
            const parsedFrom = args.from ? parseRangeStart(args.from, now) : startOfLocalDay(now);
            if (parsedFrom === null) throw badDate('from', DATE_FORMATS);
            const parsedTo = args.to ? parseRangeEnd(args.to, now) : endOfLocalDay(addLocalDays(now, DEFAULT_EVENT_DAYS));
            if (parsedTo === null) throw badDate('to', DATE_FORMATS);
            from = parsedFrom;
            to = parsedTo;
        }
        if (to < from) throw new McpToolError('INVALID_RANGE', 'to is before from. Swap them, or move to later.');
        if (localDaySpan(from, to) > MAX_RANGE_DAYS) {
            throw new McpToolError('INVALID_RANGE', `The period is longer than ${MAX_RANGE_DAYS} days. Ask for a shorter one and page through it.`);
        }
        const offset = state ? state.o : 0;

        const page = await erpCall<any[]>(ctx, 'listErpCalendarEvents', { query: { from, to, limit: args.limit + 1, offset } });
        const list = Array.isArray(page) ? page : [];
        const rows = list.slice(0, args.limit);
        const people = await personNames(ctx);

        const budget = new TextBudget();
        budget.reserve(1200);
        const shown: Array<{ view: PresentedEvent; line: string }> = [];
        let truncated = false;
        for (const row of rows) {
            const view = presentEvent(row, people);
            const line = formatEventLine(view);
            if (shown.length > 0 && !budget.take(line.length + 1)) {
                truncated = true;
                break;
            }
            if (shown.length === 0) budget.take(line.length + 1);
            shown.push({ view, line });
        }
        const hasMore = truncated || list.length > args.limit;
        const nextCursor = hasMore ? encodeCursor('le', fingerprint, { o: offset + shown.length, f: from, t: to }) : undefined;
        const period = `${formatLocalTime(from)} to ${formatLocalTime(to)}`;

        const textOut = renderSections([
            nowLine(now),
            shown.length === 0
                ? `No calendar events between ${period}.`
                : `${shown.length} event${shown.length === 1 ? '' : 's'} between ${period}, earliest first.`,
            shown.length > 0 ? block('erp_events', shown.map(item => item.line).join('\n')) : undefined,
            truncated ? truncationNote(shown.length, rows.length, 'events', 'use a smaller limit, or page with the cursor below') : undefined,
            nextCursor ? `More events: call list_calendar_events again with the same arguments and cursor="${nextCursor}".` : undefined,
        ]);
        return finish({
            text: textOut,
            data: {
                now: formatLocalTime(now),
                from: formatLocalTime(from),
                to: formatLocalTime(to),
                events: shown.map(item => item.view),
                has_more: hasMore,
                ...(nextCursor ? { next_cursor: nextCursor } : {}),
            },
        });
    },
});

// ─── create_task ─────────────────────────────────────────────────────────────

const createTaskInput = z.object({
    title: z.string().min(1).max(500).refine(value => value.trim() !== '', { message: 'title is empty' })
        .describe('Short title of the task, up to 500 characters'),
    description: z.string().max(5000).optional().describe('Details as plain text (a blank line starts a new paragraph), up to 5000 characters'),
    project: z.string().min(1).max(200).refine(notBlank, { message: BLANK_MESSAGE }).optional().describe('Project: its id or exact name. Omit for no project.'),
    priority: z.enum(TASK_PRIORITIES).default('normal').describe('low, normal, high or urgent'),
    due: z.string().min(1).max(40).optional()
        .describe(`Due time, local: ${DATE_FORMATS}. A date alone means the end of that day. Omit for no due date.`),
    assignees: z.array(personRef).max(10).optional()
        .describe('People who do the task: employee ids or exact names (the owner is boss). Omit for unassigned.'),
    account_id: accountIdField.optional(),
    thread_id: threadIdField.optional(),
    message_id: messageIdField.optional(),
}).refine(linkIsComplete, { message: LINK_MESSAGE, path: ['thread_id'] });

const createTaskOutput = z.object({
    task_id: z.string(),
    title: z.string().describe('As saved'),
    status: z.string(),
    priority: z.string(),
    due_time: z.number().optional().describe('Epoch milliseconds'),
    due_at: z.string().optional(),
    project_id: z.string().optional(),
    project_name: z.string().optional(),
    assignees: z.array(personItem),
    linked_thread_id: z.string().optional(),
    linked_message_id: z.string().optional(),
});

export const createTaskTool = defineTool({
    name: 'create_task',
    title: () => tr('Tạo công việc'),
    description:
        'Create a task in work management. Give a clear title; optionally a plain text description, project, priority, due (date or date-time), '
        + 'assignees (employee ids or exact names) and the conversation it came from (account_id + thread_id, optionally message_id). '
        + 'Look people and projects up first. The same call twice creates two tasks. Later changes go through update_task.',
    toolset: 'erp',
    access: 'write',
    // erp:read is for the project and people lookups, chat:read for the conversation check.
    scopes: ['erp:read', 'erp:write', 'chat:read'],
    annotations: writeAnnotations(),
    input: createTaskInput,
    output: createTaskOutput,
    async run(args, ctx) {
        const now = ctx.now();
        let due: number | undefined;
        if (args.due) {
            const parsed = parseRangeEnd(args.due, now);
            if (parsed === null) throw badDueDate('due');
            due = parsed;
        }
        const project = args.project ? await resolveProject(ctx, args.project, false) : undefined;
        const people = args.assignees && args.assignees.length > 0 ? await resolvePeople(ctx, args.assignees) : [];
        const link = await loadLink(ctx, args, 'create_task');

        const paragraphs = [args.description && args.description.trim() ? textToHtml(args.description) : '', link ? `<p><em>${escapeHtml(link.line)}</em></p>` : ''].join('');
        const body: Record<string, any> = {
            title: args.title.trim(),
            priority: args.priority,
            ...(paragraphs ? { description: paragraphs } : {}),
            ...(project ? { project_id: project.id } : {}),
            ...(due !== undefined ? { due_date: due } : {}),
            ...(people.length > 0 ? { assignees: people.map(person => person.id) } : {}),
            // Tasks have no account column: the conversation is kept as ids, and the account is named in the last line of the description.
            ...(link ? { linked_contact_id: link.threadId, ...(link.messageId ? { linked_zalo_msg_id: link.messageId } : {}) } : {}),
        };
        const created: any = await erpCall(ctx, 'createErpTask', { body });
        const taskId = text(created?.id).trim();
        if (!taskId) {
            throw new McpToolError('ERP_ERROR', 'Work management did not return the id of the new task. Check list_tasks before you try again, so the task is not created twice.');
        }
        return finish({
            text: `Task created (task_id=${taskId}, status ${text(created?.status) || 'todo'}, priority ${args.priority}`
                + `${due !== undefined ? `, due ${formatLocalTime(due)}` : ''}${people.length > 0 ? `, assigned to ${people.map(person => person.id).join(', ')}` : ''}).`
                + `${link ? ' It is linked to the conversation.' : ''}`,
            data: {
                task_id: taskId,
                title: args.title.trim(),
                status: text(created?.status) || 'todo',
                priority: args.priority,
                ...(due !== undefined ? { due_time: due, due_at: formatLocalTime(due) } : {}),
                ...(project ? { project_id: project.id, project_name: project.name } : {}),
                assignees: people.map(person => ({ id: person.id, name: person.name })),
                ...(link ? { linked_thread_id: link.threadId, ...(link.messageId ? { linked_message_id: link.messageId } : {}) } : {}),
            },
        });
    },
});

function badDueDate(argument: string): McpToolError {
    return new McpToolError('INVALID_DATE', `${argument} is not a date or time I can read. Use one of: ${DATE_FORMATS}.`);
}

// ─── update_task ─────────────────────────────────────────────────────────────

const MAX_COMMENT_INPUT = 5000;

const updateTaskInput = z.object({
    task_id: z.string().min(1).max(200).describe('task_id from list_tasks or create_task'),
    status: z.enum(TASK_STATUSES).optional().describe('New status: todo, doing, review, done or cancelled'),
    assignees: z.array(personRef).max(20).optional()
        .describe('REPLACES the whole list of people who do the task: employee ids or exact names (the owner is boss). [] removes everybody.'),
    comment: z.string().min(1).max(MAX_COMMENT_INPUT).refine(value => value.trim() !== '', { message: 'comment is empty' }).optional()
        .describe(`A comment to add to the task, up to ${MAX_COMMENT_INPUT} characters`),
}).refine(args => args.status !== undefined || args.assignees !== undefined || args.comment !== undefined, {
    message: 'give at least one of status, assignees or comment',
    path: ['status'],
});

const updateTaskOutput = z.object({
    task_id: z.string(),
    applied: z.array(z.string()).describe('What was changed: status, assignees, comment'),
    unchanged: z.array(z.string()).describe('What was already as asked'),
    status: z.string().optional().describe('Status after the call, when status was given'),
    assignees: z.array(personItem).optional().describe('Assignees after the call, when assignees was given'),
    comment_id: z.string().optional(),
});

type UpdateStep = 'status' | 'assignees' | 'comment';

function sameIds(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every(id => b.includes(id));
}

export const updateTaskTool = defineTool({
    name: 'update_task',
    title: () => tr('Cập nhật công việc'),
    description:
        'Change one task: set its status, replace the people who do it, and/or add a comment, in one call. At least one of status, assignees or comment. '
        + 'Applied in that order; if a later one fails after an earlier one worked, the error says what is done so you can retry only the rest. '
        + 'assignees replaces the whole list ([] removes everybody). Cannot rename, re-date or delete a task. A comment added twice shows twice.',
    toolset: 'erp',
    access: 'write',
    // erp:read is for the check that the task exists (the status, assign and comment operations do not look).
    scopes: ['erp:read', 'erp:write'],
    annotations: writeAnnotations(),
    input: updateTaskInput,
    output: updateTaskOutput,
    async run(args, ctx) {
        const taskId = args.task_id;
        const task = await requireTask(ctx, taskId);
        // Everything that can be refused for a reason of the arguments is settled before the first change.
        const people = args.assignees !== undefined ? await resolvePeople(ctx, args.assignees) : undefined;
        const params = { id: taskId };

        const applied: UpdateStep[] = [];
        const unchanged: UpdateStep[] = [];
        let commentId: string | undefined;
        const plan: Array<{ step: UpdateStep; skip: boolean; run: () => Promise<void> }> = [];
        if (args.status !== undefined) {
            plan.push({
                step: 'status',
                skip: text(task?.status) === args.status,
                run: async () => { await erpCall(ctx, 'setErpTaskStatus', { params, body: { status: args.status } }); },
            });
        }
        if (people !== undefined) {
            plan.push({
                step: 'assignees',
                skip: sameIds(people.map(person => person.id), idList(task?.assignees)),
                run: async () => { await erpCall(ctx, 'assignErpTask', { params, body: { employee_ids: people.map(person => person.id) } }); },
            });
        }
        if (args.comment !== undefined) {
            plan.push({
                step: 'comment',
                skip: false,
                run: async () => {
                    const comment: any = await erpCall(ctx, 'addErpTaskComment', { params, body: { content: args.comment!.trim() } });
                    const id = text(comment?.id).trim();
                    if (id) commentId = id;
                },
            });
        }

        for (let i = 0; i < plan.length; i++) {
            const item = plan[i];
            if (item.skip) {
                unchanged.push(item.step);
                continue;
            }
            try {
                await item.run();
                applied.push(item.step);
            } catch (err) {
                if (ctx.signal.aborted || applied.length === 0) throw err;
                const rest = plan.slice(i + 1).map(next => next.step);
                throw new McpToolError(
                    'TASK_PARTLY_UPDATED',
                    `Done: ${applied.join(', ')}. Failed: ${item.step} (${failureCode(err)}).${rest.length > 0 ? ` Not tried: ${rest.join(', ')}.` : ''} Call get_task to see the task now, then retry only what is missing.`,
                );
            }
        }

        const lines = [
            `Task updated (task_id=${taskId}).`,
            applied.includes('status') ? `Status set to ${args.status}.` : undefined,
            applied.includes('assignees') ? `Assignees set to ${people && people.length > 0 ? people.map(person => person.id).join(', ') : 'nobody'}.` : undefined,
            applied.includes('comment') ? `Comment added${commentId ? ` (comment_id=${commentId})` : ''}.` : undefined,
            unchanged.length > 0 ? `Already as asked: ${unchanged.join(', ')}.` : undefined,
        ].filter(Boolean);
        return finish({
            text: lines.join('\n'),
            data: {
                task_id: taskId,
                applied,
                unchanged,
                ...(args.status !== undefined ? { status: args.status } : {}),
                ...(people !== undefined ? { assignees: people.map(person => ({ id: person.id, name: person.name })) } : {}),
                ...(commentId ? { comment_id: commentId } : {}),
            },
        });
    },
});

// ─── create_calendar_event ───────────────────────────────────────────────────

const MAX_DURATION_MINUTES = 7 * 24 * 60;
const DEFAULT_DURATION_MINUTES = 30;

const createEventInput = z.object({
    title: z.string().min(1).max(300).refine(value => value.trim() !== '', { message: 'title is empty' })
        .describe('Title of the event, up to 300 characters'),
    start: z.string().min(1).max(40)
        .describe(`Start, local time: a date-time such as 2026-12-20T09:00 or "tomorrow 09:30". With all_day=true a date such as 2026-12-20 (or tomorrow).`),
    end: z.string().min(1).max(40).optional()
        .describe('End, same forms (a time, after start). With all_day=true the last day, as a date. Not together with duration_minutes.'),
    duration_minutes: z.number().int().min(1).max(MAX_DURATION_MINUTES).optional()
        .describe(`Length in minutes when end is not given (default ${DEFAULT_DURATION_MINUTES}). Not with all_day.`),
    all_day: z.boolean().default(false).describe('A whole-day event: start is a date'),
    type: z.enum(['appointment', 'meeting', 'reminder']).default('appointment').describe('appointment, meeting or reminder'),
    location: z.string().max(300).optional().describe('Place, up to 300 characters'),
    description: z.string().max(2000).optional().describe('Note as plain text, up to 2000 characters'),
    reminders: z.array(z.number().int().min(0).max(43_200)).max(5).optional()
        .describe(`Minutes before the start to remind the owner, 0 = at the start. Default [${DEFAULT_ERP_REMINDERS.join(', ')}]. [] for no reminder.`),
    account_id: accountIdField.optional(),
    thread_id: threadIdField.optional(),
    message_id: messageIdField.optional(),
}).refine(linkIsComplete, { message: LINK_MESSAGE, path: ['thread_id'] });

const createEventOutput = z.object({
    event_id: z.string(),
    title: z.string().describe('As saved'),
    type: z.string(),
    start_time: z.number().describe('Epoch milliseconds'),
    start_at: z.string(),
    end_time: z.number().describe('Epoch milliseconds'),
    end_at: z.string(),
    all_day: z.boolean(),
    reminders: z.array(z.number()).describe('Minutes before the start, 0 = at the start'),
    linked_thread_id: z.string().optional(),
    linked_message_id: z.string().optional(),
});

export const createCalendarEventTool = defineTool({
    name: 'create_calendar_event',
    title: () => tr('Tạo lịch hẹn'),
    description:
        'Create a calendar event for the owner: appointment, meeting or reminder, with a start time, an end or a length, place, note and reminders. '
        + 'For a whole day use all_day=true and a date. Optionally link it to the conversation it came from (account_id + thread_id). '
        + 'Cannot invite other people or edit and delete events. Check list_calendar_events first to avoid double booking.',
    toolset: 'erp',
    access: 'write',
    // chat:read is for the conversation check.
    scopes: ['erp:write', 'chat:read'],
    annotations: writeAnnotations(),
    input: createEventInput,
    output: createEventOutput,
    async run(args, ctx) {
        const now = ctx.now();
        const allDay = args.all_day;
        const parsedStart = parseRangeStart(args.start, now);
        if (parsedStart === null) throw badEventTime('start');
        if (allDay && args.duration_minutes !== undefined) {
            throw new McpToolError('INVALID_ARGUMENT', 'duration_minutes does not go with all_day. Give end (the last day) instead, or leave it out for one day.');
        }
        if (args.end !== undefined && args.duration_minutes !== undefined) {
            throw new McpToolError('INVALID_ARGUMENT', 'Give end or duration_minutes, not both.');
        }
        if (!allDay && isDateOnly(args.start)) {
            throw new McpToolError('INVALID_START', 'start needs a time of day, for example 2026-12-20T09:00 or "tomorrow 09:30". For a whole-day event set all_day=true.');
        }

        let start: number;
        let end: number;
        if (allDay) {
            start = startOfLocalDay(parsedStart);
            if (args.end !== undefined) {
                const last = parseRangeStart(args.end, now);
                if (last === null) throw badEventTime('end');
                end = endOfLocalDay(last);
            } else {
                end = endOfLocalDay(start);
            }
            if (end < start) throw new McpToolError('INVALID_END', 'end is before start. For a whole-day event end is the last day.');
        } else {
            start = parsedStart;
            if (args.end !== undefined) {
                if (isDateOnly(args.end)) throw new McpToolError('INVALID_END', 'end needs a time of day, after start. Or give duration_minutes.');
                const parsedEnd = parseRangeStart(args.end, now);
                if (parsedEnd === null) throw badEventTime('end');
                end = parsedEnd;
            } else {
                end = start + (args.duration_minutes ?? DEFAULT_DURATION_MINUTES) * 60_000;
            }
            if (end <= start) throw new McpToolError('INVALID_END', 'end must be after start.');
        }

        const link = await loadLink(ctx, args, 'create_calendar_event');
        const reminders = normalizeErpReminderMinutes(args.reminders !== undefined ? args.reminders : [...DEFAULT_ERP_REMINDERS]);
        // The calendar page does not show a linked conversation yet, so its name goes into the note too, like the app does.
        const note = [args.description ? args.description.trim() : '', link ? link.line : ''].filter(Boolean).join('\n');
        const body: Record<string, any> = {
            title: args.title.trim(),
            type: args.type,
            start_at: start,
            end_at: end,
            all_day: allDay ? 1 : 0,
            ...(args.location && args.location.trim() ? { location: args.location.trim() } : {}),
            ...(note ? { description: note } : {}),
            ...(reminders.length > 0 ? { reminders: reminders.map(minutes => ({ minutes_before: minutes, channel: 'toast' })) } : {}),
            ...(link ? { linked_contact_id: link.threadId, linked_account_id: link.accountId, ...(link.messageId ? { linked_msg_id: link.messageId } : {}) } : {}),
        };
        const created: any = await erpCall(ctx, 'createErpCalendarEvent', { body });
        const eventId = text(created?.id).trim();
        if (!eventId) {
            throw new McpToolError('ERP_ERROR', 'Work management did not return the id of the new event. Check list_calendar_events before you try again, so the event is not created twice.');
        }
        return finish({
            text: `Event created (event_id=${eventId}): ${formatWhen(start, end, allDay)}, ${args.type}`
                + `${reminders.length > 0 ? `, reminders ${reminders.map(minutes => (minutes === 0 ? 'at the start' : `${minutes} min before`)).join(' and ')}` : ', no reminder'}.`
                + `${link ? ' It is linked to the conversation.' : ''}`,
            data: {
                event_id: eventId,
                title: args.title.trim(),
                type: args.type,
                start_time: start,
                start_at: formatLocalTime(start),
                end_time: end,
                end_at: formatLocalTime(end),
                all_day: allDay,
                reminders,
                ...(link ? { linked_thread_id: link.threadId, ...(link.messageId ? { linked_message_id: link.messageId } : {}) } : {}),
            },
        });
    },
});

function badEventTime(argument: string): McpToolError {
    return new McpToolError('INVALID_DATE', `${argument} is not a time I can read. Use a local date-time such as 2026-12-20T09:00 or "tomorrow 09:30" (a date such as 2026-12-20 with all_day=true).`);
}

export const erpTools: McpTool[] = [
    listTasksTool,
    getTaskTool,
    listCalendarEventsTool,
    createTaskTool,
    updateTaskTool,
    createCalendarEventTool,
];
