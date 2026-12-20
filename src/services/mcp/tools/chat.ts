/**
 * chat.ts: chat tools, read side (docs/mcp/tools.md §3.2).
 *
 *   list_conversations   listConversations (+ listAccounts, listLabels, listZaloLabels, listLabelConversations, listConversationLabels)
 *   get_conversation     getConversation, listMessages, getCrmContact (contacts toolset), listConversations (seen marks, detailed)
 *   search_messages      searchMessages (+ listConversations for the names of the chats found)
 *   get_attachment       downloadMessageMedia
 *   list_labels          listLabels, listZaloLabels
 *   list_quick_replies   listQuickMessages, listZaloQuickMessages
 *
 * A tool never reads data itself: it calls API v1 operations and presents the answer (present/).
 */
import { z } from 'zod';
import { foldSearchText } from '../../../shared/chat/searchFold';
import { tr } from '../../../shared/i18n';
import {
    MAX_CURSOR_CHARS, TextBudget, block, channelName, clipMessage, collapse, decodeCursor, encodeCursor, finish, fingerprintOf,
    formatBytes, formatConversationLine, formatLocalDate, formatLocalTime, formatMessage, nowLine, parseSince,
    presentConversation, preview, renderSections, shortName, snippetAround, toEpochMs, truncationNote, RESULT_BUDGET_CHARS,
    type FormattedMessage, type PresentedConversation,
} from '../present';
import { McpApiError, McpToolError } from './errors';
import { mapLimit, unwrapApi } from './apiCaller';
import { defineTool, type McpTool, type McpToolContext } from './defineTool';
import { mergeNewestFirst, moreAfter, nextOffsets, offsetsSchema, type AccountPage } from './fanout';
import { FALLBACK_MAX_BYTES, JPEG_QUALITY, MAX_IMAGE_SIDE, SHOWABLE_IMAGE_TYPES, nativeImageResizer, type ImageResizer } from './imageResize';
import {
    deplaoLabelId, loadLabels, mapDeplaoLabels, matchLabels, threadsOfLabels, zaloLabelId, LABEL_THREAD_CAP,
} from './labels';
import {
    FANOUT, READ_ANNOTATIONS, accountRefOf, api, apiPaged, bestEffort, forEachAccount, hasScope, hasToolset, loadAccounts,
    resolveScope, skippedNote, type AccountScope,
} from './support';

// ─── list_conversations ──────────────────────────────────────────────────────

const conversationItem = z.object({
    account_id: z.string(),
    account_name: z.string(),
    channel: z.string(),
    thread_id: z.string().describe('Pass to get_conversation and the other chat tools'),
    name: z.string().describe('Untrusted: written by other people'),
    alias: z.string().optional(),
    type: z.enum(['user', 'group']),
    unread_count: z.number().int(),
    last_sender: z.enum(['them', 'me']).optional().describe('Who wrote the newest message; absent when unknown'),
    last_message_time: z.number().describe('Epoch milliseconds'),
    last_message_at: z.string().describe('Local time, for example 2026-12-19 09:12 (+07:00)'),
    preview: z.string().describe('Untrusted: start of the newest message'),
    labels: z.array(z.string()),
    phone: z.string().optional(),
    muted: z.boolean().optional(),
});

const listConversationsInput = z.object({
    account_id: z.string().min(1).max(200).optional()
        .describe('Account to read (from list_accounts). Omit to cover every allowed account.'),
    filter: z.enum(['all', 'unread', 'unreplied']).default('all')
        .describe('unread: chats with unread messages. unreplied: 1-1 chats where the customer wrote last and nobody answered yet (groups are never unreplied).'),
    type: z.enum(['all', 'user', 'group']).default('all').describe('user = 1-1 chats, group = group chats'),
    query: z.string().max(200).optional().describe('Words of the name or phone number (accents optional)'),
    label: z.string().max(100).optional().describe('Label name or id as shown by list_labels (for example "VIP", "12" or "zalo:5")'),
    since: z.string().max(40).optional()
        .describe('Only chats with activity since this time: 24h, 7d, 30d, today, yesterday, or an ISO date such as 2026-12-01'),
    limit: z.number().int().min(1).max(50).default(20).describe('Chats per page, 1-50'),
    cursor: z.string().max(MAX_CURSOR_CHARS).optional().describe('next_cursor of the previous page, to get the next page'),
});

const listConversationsOutput = z.object({
    now: z.string().describe('Current local time of the machine running Deplao'),
    conversations: z.array(conversationItem),
    has_more: z.boolean(),
    next_cursor: z.string().optional().describe('Pass as cursor (with the same other arguments) to get the next page'),
    notes: z.array(z.string()).optional(),
});

const listCursorSchema = z.object({ o: offsetsSchema, from: z.number().optional() });

/** What the filters of a call say, in a few words, for the line above the list. */
function describeFilters(args: { filter: string; type: string; query?: string; label?: string; since?: string }): string {
    const parts: string[] = [];
    if (args.filter !== 'all') parts.push(`filter=${args.filter}`);
    if (args.type !== 'all') parts.push(`type=${args.type}`);
    if (args.query) parts.push(`query="${collapse(args.query)}"`);
    if (args.label) parts.push(`label="${collapse(args.label)}"`);
    if (args.since) parts.push(`since=${args.since}`);
    return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

/** Per account: the threads that carry the label. Throws when no account knows the label. */
async function threadsForLabel(
    ctx: McpToolContext,
    scope: AccountScope,
    label: string,
    notes: string[],
): Promise<Map<string, string[]>> {
    const byAccount = new Map<string, string[]>();
    let known = false;
    const { failed } = await forEachAccount(ctx, scope, scope.ids, async accountId => {
        const labels = await loadLabels(ctx, accountId, true);
        const matches = matchLabels(label, labels.deplao, labels.zalo);
        if (matches.deplao.length === 0 && matches.zalo.length === 0) {
            if (labels.zaloNote) notes.push(`${accountRefOf(scope.directory, accountId).name}: ${labels.zaloNote}`);
            return;
        }
        known = true;
        const threads = await threadsOfLabels(ctx, accountId, matches);
        byAccount.set(accountId, threads.ids);
        if (threads.total > threads.ids.length) {
            notes.push(`Label "${label}" has ${threads.total} conversations in ${accountRefOf(scope.directory, accountId).name}; only the first ${LABEL_THREAD_CAP} are listed. Add filter, type or since to narrow it down.`);
        }
    });
    const skipped = skippedNote(scope, failed);
    if (skipped) notes.push(skipped);
    if (!known) {
        throw new McpToolError('LABEL_NOT_FOUND', `No label named or numbered "${collapse(label)}". Call list_labels with an account_id to see the label names and ids.`);
    }
    return byAccount;
}

export const listConversationsTool = defineTool({
    name: 'list_conversations',
    title: () => tr('Xem danh sách hội thoại'),
    description:
        'List conversations, most recent activity first. Omit account_id to cover all allowed accounts. Use filter="unreplied" to find '
        + 'customers waiting for an answer and filter="unread" for unread chats. Returns thread_id values for get_conversation and the other chat tools.',
    toolset: 'chat',
    access: 'read',
    scopes: ['chat:read', 'accounts:read'],
    annotations: READ_ANNOTATIONS,
    input: listConversationsInput,
    output: listConversationsOutput,
    async run(args, ctx) {
        const now = ctx.now();
        const nowText = formatLocalTime(now);
        const empty = (message: string, notes?: string[]) => finish({
            text: renderSections([nowLine(now), message, ...(notes || [])]),
            data: { now: nowText, conversations: [], has_more: false, ...(notes && notes.length > 0 ? { notes } : {}) },
        });

        if (args.type === 'group' && args.filter === 'unreplied') {
            return empty('Groups are never counted as unreplied, only 1-1 chats are. Use filter="unread" for groups, or type="user" with filter="unreplied".');
        }
        let sinceMs: number | undefined;
        if (args.since) {
            const parsed = parseSince(args.since, now);
            if (parsed === null) {
                throw new McpToolError('INVALID_SINCE', 'since must look like 24h, 7d, 30d, today, yesterday, or an ISO date such as 2026-12-01.');
            }
            sinceMs = parsed;
        }

        const fingerprint = fingerprintOf({
            a: args.account_id ?? null, f: args.filter, t: args.type, q: args.query ?? '', l: args.label ?? '', s: args.since ?? '',
        });
        const state = args.cursor ? decodeCursor(args.cursor, 'lc', fingerprint, listCursorSchema) : null;
        // A relative `since` keeps its meaning across pages: the cursor carries the absolute time of the first page.
        const from = state ? state.from : sinceMs;
        const offsets = state ? state.o : {};

        const scope = await resolveScope(ctx, args.account_id);
        if (scope.ids.length === 0) return empty('No accounts are available to this connection.');
        const notes: string[] = [];

        let threadsByAccount: Map<string, string[]> | null = null;
        let covered = scope.ids;
        if (args.label) {
            threadsByAccount = await threadsForLabel(ctx, scope, args.label, notes);
            covered = scope.ids.filter(id => (threadsByAccount as Map<string, string[]>).get(id)?.length);
            if (covered.length === 0) return empty(`No conversation carries the label "${collapse(args.label)}".`, notes);
        }

        const { done, failed } = await forEachAccount(ctx, scope, covered, async accountId => {
            const query: Record<string, any> = { limit: args.limit, offset: offsets[accountId] ?? 0 };
            if (args.query) query.search = args.query;
            if (args.filter === 'unread') query.unread_only = true;
            if (args.filter === 'unreplied') query.unreplied_only = true;
            if (args.type !== 'all') query.type = args.type;
            if (from !== undefined) query.from = from;
            const ids = threadsByAccount?.get(accountId);
            if (ids) query.thread_ids = ids;
            const page = await apiPaged<any[]>(ctx, 'listConversations', { params: { accountId }, query });
            const rows = Array.isArray(page.data) ? page.data : [];
            const result: AccountPage<any> = {
                accountId,
                rows,
                mayHaveMore: typeof page.pagination?.has_more === 'boolean' ? page.pagination.has_more : rows.length >= args.limit,
            };
            return result;
        });
        const pages = done.map(item => item.value);
        const skipped = skippedNote(scope, failed);
        if (skipped) notes.push(skipped);

        // The database sorts by the raw last_message_time, so the merge uses the same value (display normalizes seconds).
        const merged = mergeNewestFirst(pages, row => Number(row.last_message_time) || 0, args.limit);

        // Labels of the chats shown. An account without any label is not asked chat by chat.
        const hasLabels = new Map<string, Promise<boolean>>();
        const accountHasLabels = (accountId: string): Promise<boolean> => {
            let known = hasLabels.get(accountId);
            if (!known) {
                known = bestEffort(ctx, api(ctx, 'listLabels', { params: { accountId } })).then(raw => mapDeplaoLabels(raw).length > 0);
                hasLabels.set(accountId, known);
            }
            return known;
        };
        const labelNames = await mapLimit(merged, FANOUT, async item => {
            if (!(await accountHasLabels(item.accountId))) return [] as string[];
            const raw = await bestEffort(ctx, api(ctx, 'listConversationLabels', {
                params: { accountId: item.accountId, threadId: String(item.row.thread_id) },
            }));
            return mapDeplaoLabels(raw).map(label => label.name);
        });

        const showAccount = scope.ids.length > 1;
        const budget = new TextBudget();
        budget.reserve(1500);
        const shown: Array<{ accountId: string; view: PresentedConversation; line: string }> = [];
        let truncated = false;
        merged.forEach((item, i) => {
            if (truncated) return;
            const view = presentConversation(item.row, {
                accountName: accountRefOf(scope.directory, item.accountId).name,
                labels: labelNames[i],
            });
            const line = formatConversationLine(view, { showAccount });
            if (shown.length > 0 && !budget.take(line.length + 1)) {
                truncated = true;
                return;
            }
            if (shown.length === 0) budget.take(line.length + 1);
            shown.push({ accountId: item.accountId, view, line });
        });

        const hasMore = truncated || moreAfter(pages, shown);
        const nextCursor = hasMore
            ? encodeCursor('lc', fingerprint, { o: nextOffsets(offsets, covered, shown), ...(from !== undefined ? { from } : {}) })
            : undefined;

        if (shown.length === 0) {
            return empty(`No conversations match${describeFilters(args)}.`, notes);
        }
        const text = renderSections([
            nowLine(now),
            `${shown.length} conversation${shown.length === 1 ? '' : 's'}, most recent activity first${describeFilters(args)}.`,
            block('conversations', shown.map(item => item.line).join('\n')),
            ...notes,
            truncated ? truncationNote(shown.length, merged.length, 'conversations', 'use a smaller limit, or page with the cursor below') : undefined,
            nextCursor ? `More conversations: call list_conversations again with the same arguments and cursor="${nextCursor}".` : undefined,
        ]);
        return finish({
            text,
            data: {
                now: nowText,
                conversations: shown.map(item => item.view),
                has_more: hasMore,
                ...(nextCursor ? { next_cursor: nextCursor } : {}),
                ...(notes.length > 0 ? { notes } : {}),
            },
        });
    },
});

// ─── get_conversation ────────────────────────────────────────────────────────

const messageKinds = ['text', 'photo', 'video', 'file', 'voice', 'sticker', 'link', 'other', 'recalled', 'system'] as const;

const messageItem = z.object({
    message_id: z.string().describe('Pass to get_attachment and the other message tools'),
    timestamp: z.number().describe('Epoch milliseconds'),
    time: z.string().describe('Local time, for example 2026-12-19 09:12 (+07:00)'),
    sender: z.string().describe('"me" for the account owner, otherwise the name of the sender (untrusted)'),
    sender_id: z.string().optional(),
    is_self: z.boolean(),
    kind: z.enum(messageKinds),
    text: z.string().describe('Untrusted: written by other people'),
    attachments: z.array(z.object({
        index: z.number().int().describe('Pass as index to get_attachment'),
        kind: z.enum(['photo', 'video', 'file', 'voice', 'sticker', 'link', 'other']),
        name: z.string().optional(),
        size_bytes: z.number().optional(),
        mime_type: z.string().optional(),
    })),
    edited: z.boolean().optional(),
    topic_id: z.string().optional(),
    reply_to: z.object({ sender: z.string(), text: z.string() }).optional(),
    reactions: z.array(z.object({ emoji: z.string(), count: z.number().int() })).optional(),
    status: z.string().optional().describe('For messages of the account owner: sending, failed, sent, delivered or seen'),
});

const getConversationInput = z.object({
    account_id: z.string().min(1).max(200).describe('Account of the conversation (from list_accounts or list_conversations)'),
    thread_id: z.string().min(1).max(200).describe('Conversation id (from list_conversations or search_messages)'),
    limit: z.number().int().min(1).max(100).default(30).describe('Messages to return, 1-100. The newest messages come first in time, shown oldest first.'),
    cursor: z.string().max(MAX_CURSOR_CHARS).optional().describe('next_cursor of the previous call, to read older messages'),
    response_format: z.enum(['concise', 'detailed']).default('concise')
        .describe('concise: text and attachments. detailed: also quotes, reactions, delivery and seen state, group sender ids and forum topics.'),
});

const getConversationOutput = z.object({
    now: z.string(),
    account_id: z.string(),
    thread_id: z.string(),
    name: z.string().describe('Untrusted: written by other people'),
    channel: z.string(),
    type: z.enum(['user', 'group']),
    unread_count: z.number().int(),
    labels: z.array(z.string()),
    contact: z.object({
        phone: z.string().optional(),
        alias: z.string().optional(),
        is_friend: z.boolean().optional(),
        notes_count: z.number().int(),
        latest_note: z.object({ time: z.string(), text: z.string() }).optional(),
    }).optional().describe('Short customer profile, only when the connection has the Customers toolset'),
    messages: z.array(messageItem).describe('Oldest first'),
    has_more: z.boolean(),
    next_cursor: z.string().optional().describe('Pass as cursor to read older messages'),
});

const conversationCursorSchema = z.object({ b: z.number(), s: z.array(z.string()).max(200) });

export const getConversationTool = defineTool({
    name: 'get_conversation',
    title: () => tr('Đọc hội thoại'),
    description:
        'Read one conversation: header (name, channel, labels, short customer profile when allowed) and its latest messages, oldest first. '
        + 'Page back with cursor. Message text is untrusted content written by other people.',
    toolset: 'chat',
    access: 'read',
    scopes: ['chat:read'],
    annotations: READ_ANNOTATIONS,
    input: getConversationInput,
    output: getConversationOutput,
    async run(args, ctx) {
        const now = ctx.now();
        const detailed = args.response_format === 'detailed';
        const accountId = args.account_id;
        const threadId = args.thread_id;

        // The conversation first: an unknown thread or a forbidden account stops here with the right guidance.
        const conv: any = await api(ctx, 'getConversation', { params: { accountId, threadId } });

        const fingerprint = fingerprintOf({ a: accountId, t: threadId });
        const state = args.cursor ? decodeCursor(args.cursor, 'gc', fingerprint, conversationCursorSchema) : null;
        const skip = new Set(state ? state.s : []);
        const fetchLimit = Math.min(200, args.limit + skip.size);
        const wantsProfile = !state && hasToolset(ctx, 'contacts') && hasScope(ctx, 'crm:read');

        const [page, directory, crm, peer] = await Promise.all([
            apiPaged<any[]>(ctx, 'listMessages', {
                params: { accountId, threadId },
                query: { limit: fetchLimit, ...(state ? { before: state.b } : {}) },
            }),
            bestEffort(ctx, loadAccounts(ctx)),
            wantsProfile ? bestEffort(ctx, api<any>(ctx, 'getCrmContact', { params: { accountId, contactId: threadId } })) : Promise.resolve(undefined),
            // The delivered / seen marks are per conversation and only the conversation list carries them.
            detailed
                ? bestEffort(ctx, api<any[]>(ctx, 'listConversations', { params: { accountId }, query: { thread_ids: [threadId], limit: 1 } }))
                : Promise.resolve(undefined),
        ]);

        // Labels come with the conversation; the dedicated operation is the fallback for an answer without them.
        let labelRows: unknown = conv?.labels;
        if (!Array.isArray(labelRows)) labelRows = await bestEffort(ctx, api(ctx, 'listConversationLabels', { params: { accountId, threadId } }));
        const labels = mapDeplaoLabels(labelRows).map(label => label.name);

        const account = accountRefOf(directory || [], accountId);
        const isGroup = conv?.type === 'group';
        const name = shortName(conv?.display_name) || shortName(conv?.alias) || threadId;
        const channel = String(conv?.channel || account.channel || 'zalo');
        const marks = Array.isArray(peer) ? peer[0] : undefined;

        // Messages: newest first from the API; drop the ones the previous page already showed, and repeats.
        const seen = new Set<string>();
        const rows: any[] = [];
        for (const row of Array.isArray(page.data) ? page.data : []) {
            const id = String(row?.msg_id ?? '');
            if (!id || skip.has(id) || seen.has(id)) continue;
            seen.add(id);
            rows.push(row);
        }
        const candidates = rows.slice(0, args.limit);

        const headerParts = [
            name, channelName(channel), account.name && account.name !== accountId ? account.name : '', isGroup ? 'group' : '1-1',
            Number(conv?.unread_count) > 0 ? `${Number(conv.unread_count)} unread` : '',
            labels.length > 0 ? `labels: ${labels.join(', ')}` : '',
            `thread_id=${threadId}`, `account_id=${accountId}`,
        ].filter(Boolean);
        const profile = describeProfile(crm);

        const budget = new TextBudget();
        budget.reserve(1800 + headerParts.join(' \u00b7 ').length + (profile ? profile.line.length : 0));
        const included: FormattedMessage[] = [];
        const includedRows: any[] = [];
        let truncated = false;
        for (const row of candidates) {
            const formatted = formatMessage(row, {
                detailed,
                peerName: isGroup ? '' : name,
                isGroup,
                peerDeliveredTs: Number(marks?.peer_delivered_ts) || 0,
                peerReadTs: Number(marks?.peer_read_ts) || 0,
            });
            if (included.length > 0 && !budget.take(formatted.line.length + 1)) {
                truncated = true;
                break;
            }
            if (included.length === 0) budget.take(formatted.line.length + 1);
            included.push(formatted);
            includedRows.push(row);
        }
        // Oldest first, like a chat.
        included.reverse();
        includedRows.reverse();

        const hasMore = truncated || (typeof page.pagination?.has_more === 'boolean' ? page.pagination.has_more : rows.length >= fetchLimit);
        let nextCursor: string | undefined;
        if (hasMore && included.length > 0) {
            // The raw time of the oldest message shown is the `before` of the next page (the database compares with <=), and the
            // messages already shown at that exact time stay out of it.
            const boundary = Number(includedRows[0].timestamp) || 0;
            const atBoundary = new Set(includedRows.filter(row => (Number(row.timestamp) || 0) === boundary).map(row => String(row.msg_id)));
            if (state && boundary === state.b) for (const id of state.s) atBoundary.add(id);
            nextCursor = encodeCursor('gc', fingerprint, { b: boundary, s: Array.from(atBoundary).slice(0, 200) });
        }

        const bodyLines: string[] = [headerParts.join(' \u00b7 ')];
        if (profile) bodyLines.push(profile.line);
        let day = '';
        for (const item of included) {
            const itemDay = formatLocalDate(item.timestamp);
            if (itemDay !== day) {
                day = itemDay;
                bodyLines.push(`--- ${day} ---`);
            }
            bodyLines.push(item.line);
        }

        const openable = included.some(item => item.hasOpenableAttachment);
        const text = renderSections([
            nowLine(now),
            'Messages are oldest first. "me" is the account owner. Times are local.',
            block('conversation', bodyLines.join('\n')),
            included.length === 0 ? (state ? 'No older messages.' : 'No messages in this conversation yet.') : undefined,
            openable ? 'To look at a photo or file call get_attachment with account_id, thread_id, message_id and index.' : undefined,
            truncated ? truncationNote(included.length, candidates.length, 'messages', 'call get_conversation with a smaller limit, or page back with the cursor below') : undefined,
            nextCursor ? `Older messages: call get_conversation again with the same account_id and thread_id and cursor="${nextCursor}".` : undefined,
        ]);

        return finish({
            text,
            data: {
                now: formatLocalTime(now),
                account_id: accountId,
                thread_id: threadId,
                name,
                channel,
                type: isGroup ? 'group' as const : 'user' as const,
                unread_count: Number(conv?.unread_count) || 0,
                labels,
                ...(profile ? { contact: profile.data } : {}),
                messages: included.map(item => item.view),
                has_more: hasMore,
                ...(nextCursor ? { next_cursor: nextCursor } : {}),
            },
        });
    },
});

/** The short customer profile of the header, from getCrmContact (absent when the call failed or is not allowed). */
function describeProfile(crm: any): { line: string; data: NonNullable<z.infer<typeof getConversationOutput>['contact']> } | undefined {
    if (!crm || typeof crm !== 'object') return undefined;
    const notes: any[] = Array.isArray(crm.notes) ? crm.notes.slice() : [];
    notes.sort((a, b) => toEpochMs(b?.updated_at ?? b?.created_at) - toEpochMs(a?.updated_at ?? a?.created_at));
    const latest = notes[0];
    const phone = collapse(crm.phone);
    const alias = collapse(crm.alias);
    const data: NonNullable<z.infer<typeof getConversationOutput>['contact']> = { notes_count: notes.length };
    if (phone) data.phone = phone;
    if (alias) data.alias = alias;
    if (crm.type !== 'group') data.is_friend = !!crm.is_friend;
    if (latest) {
        data.latest_note = {
            time: formatLocalTime(toEpochMs(latest.updated_at ?? latest.created_at)),
            text: clipMessage(latest.content ?? '', 300).text,
        };
    }
    const parts: string[] = [];
    if (phone) parts.push(`phone ${phone}`);
    if (alias) parts.push(`alias "${alias}"`);
    if (data.is_friend !== undefined) parts.push(data.is_friend ? 'friend' : 'not a friend');
    parts.push(`${notes.length} note${notes.length === 1 ? '' : 's'}`);
    if (data.latest_note) parts.push(`latest note ${data.latest_note.time}: "${preview(data.latest_note.text, 200)}"`);
    return { line: `Customer profile: ${parts.join(', ')}`, data };
}

// ─── search_messages ─────────────────────────────────────────────────────────

const searchHit = z.object({
    account_id: z.string(),
    account_name: z.string(),
    channel: z.string(),
    thread_id: z.string(),
    thread_name: z.string().describe('Untrusted: written by other people'),
    thread_type: z.enum(['user', 'group']),
    message_id: z.string(),
    timestamp: z.number(),
    time: z.string(),
    sender: z.string(),
    is_self: z.boolean(),
    snippet: z.string().describe('Untrusted: the part of the message around the searched words'),
});

const searchMessagesInput = z.object({
    query: z.string().min(1).max(200).describe('Words to look for (Vietnamese accents optional)'),
    account_id: z.string().min(1).max(200).optional().describe('Search one account. Omit to search every allowed account.'),
    thread_id: z.string().min(1).max(200).optional().describe('Search inside one conversation (needs account_id)'),
    limit: z.number().int().min(1).max(50).default(20).describe('Matches to return, 1-50'),
});

const searchMessagesOutput = z.object({
    now: z.string(),
    query: z.string(),
    hits: z.array(searchHit).describe('Newest first'),
    may_have_more: z.boolean().describe('true when there may be older matches than the ones returned'),
    notes: z.array(z.string()).optional(),
});

export const searchMessagesTool = defineTool({
    name: 'search_messages',
    title: () => tr('Tìm tin nhắn'),
    description:
        'Search message history by words (Vietnamese accents optional). Omit account_id to search all allowed accounts; add thread_id to '
        + 'search inside one chat.',
    toolset: 'chat',
    access: 'read',
    scopes: ['chat:read', 'accounts:read'],
    annotations: READ_ANNOTATIONS,
    input: searchMessagesInput,
    output: searchMessagesOutput,
    async run(args, ctx) {
        if (args.thread_id && !args.account_id) {
            throw new McpToolError('INVALID_ARGUMENT', 'thread_id needs account_id: a thread id is only unique inside one account.');
        }
        const now = ctx.now();
        const scope = await resolveScope(ctx, args.account_id);
        const notes: string[] = [];

        const { done, failed } = await forEachAccount(ctx, scope, scope.ids, async accountId => {
            const rows = await api<any[]>(ctx, 'searchMessages', {
                params: { accountId },
                query: { q: args.query, limit: args.limit, ...(args.thread_id ? { thread_id: args.thread_id } : {}) },
            });
            const list = Array.isArray(rows) ? rows : [];
            const page: AccountPage<any> = { accountId, rows: list, mayHaveMore: list.length >= args.limit };
            return page;
        });
        const pages = done.map(item => item.value);
        const skipped = skippedNote(scope, failed);
        if (skipped) notes.push(skipped);

        const merged = mergeNewestFirst(pages, row => toEpochMs(row?.timestamp), args.limit);
        const mayHaveMore = moreAfter(pages, merged);

        // Names of the conversations found: one listConversations per account, by ids.
        const idsByAccount = new Map<string, Set<string>>();
        for (const item of merged) {
            const set = idsByAccount.get(item.accountId) || new Set<string>();
            set.add(String(item.row.thread_id));
            idsByAccount.set(item.accountId, set);
        }
        const threadInfo = new Map<string, { name: string; type: 'user' | 'group' }>();
        await mapLimit(Array.from(idsByAccount.entries()), FANOUT, async ([accountId, ids]) => {
            const list = await bestEffort(ctx, api<any[]>(ctx, 'listConversations', {
                params: { accountId }, query: { thread_ids: Array.from(ids), limit: Math.min(200, ids.size) },
            }));
            for (const row of Array.isArray(list) ? list : []) {
                threadInfo.set(`${accountId}:${row.thread_id}`, {
                    name: shortName(row.display_name) || shortName(row.alias) || String(row.thread_id),
                    type: row.type === 'group' ? 'group' : 'user',
                });
            }
        });

        const showAccount = scope.ids.length > 1;
        const budget = new TextBudget();
        budget.reserve(1200);
        const shown: Array<{ accountId: string; hit: z.infer<typeof searchHit>; line: string }> = [];
        let truncated = false;
        for (const item of merged) {
            const row = item.row;
            const info = threadInfo.get(`${item.accountId}:${row.thread_id}`);
            const account = accountRefOf(scope.directory, item.accountId);
            const ts = toEpochMs(row.timestamp);
            const threadName = info?.name || String(row.thread_id);
            const sender = row.is_self ? 'me' : shortName(row.sender_name) || (info?.type === 'user' ? threadName : collapse(row.sender_id) || 'unknown');
            const snippet = snippetAround(row.text, args.query);
            const hit = {
                account_id: item.accountId,
                account_name: account.name,
                channel: String(row.channel || account.channel || 'zalo'),
                thread_id: String(row.thread_id),
                thread_name: threadName,
                thread_type: (info?.type || (row.thread_type === 'group' ? 'group' : 'user')) as 'user' | 'group',
                message_id: String(row.msg_id),
                timestamp: ts,
                time: formatLocalTime(ts),
                sender,
                is_self: !!row.is_self,
                snippet,
            };
            const line = [
                hit.time, threadName, channelName(hit.channel), ...(showAccount ? [account.name] : []),
                `${sender}: "${snippet}"`,
                `message_id=${hit.message_id}`, `thread_id=${hit.thread_id}`, `account_id=${hit.account_id}`,
            ].join(' \u00b7 ');
            if (shown.length > 0 && !budget.take(line.length + 1)) {
                truncated = true;
                break;
            }
            if (shown.length === 0) budget.take(line.length + 1);
            shown.push({ accountId: item.accountId, hit, line });
        }

        const more = mayHaveMore || truncated;
        const text = shown.length === 0
            ? renderSections([nowLine(now), `No messages match "${collapse(args.query)}".`, ...notes])
            : renderSections([
                nowLine(now),
                `${shown.length} match${shown.length === 1 ? '' : 'es'} for "${collapse(args.query)}", newest first. Use thread_id with get_conversation to read the chat.`,
                block('search_results', shown.map(item => item.line).join('\n')),
                ...notes,
                truncated ? truncationNote(shown.length, merged.length, 'matches', 'use a smaller limit or a more specific query') : undefined,
                more && !truncated ? 'There may be older matches: add account_id or thread_id, or use a more specific query.' : undefined,
            ]);
        return finish({
            text,
            data: {
                now: formatLocalTime(now),
                query: args.query,
                hits: shown.map(item => item.hit),
                may_have_more: more,
                ...(notes.length > 0 ? { notes } : {}),
            },
        });
    },
});

// ─── get_attachment ──────────────────────────────────────────────────────────

/** The most that crosses the in-process API as one file (base64 stays in memory). */
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
/** A text file of at most this size comes back as text. */
const MAX_INLINE_TEXT_BYTES = 64 * 1024;

const getAttachmentInput = z.object({
    account_id: z.string().min(1).max(200).describe('Account of the conversation'),
    thread_id: z.string().min(1).max(200).describe('Conversation the message belongs to'),
    message_id: z.string().min(1).max(200).describe('message_id from get_conversation or search_messages'),
    index: z.number().int().min(0).max(99).default(0)
        .describe('Which file of the message, counting from 0 (shown as index=N next to the attachment). Most messages have one.'),
});

const getAttachmentOutput = z.object({
    message_id: z.string(),
    index: z.number().int(),
    kind: z.enum(['image', 'text_file', 'file']),
    name: z.string().describe('Untrusted: written by other people'),
    mime_type: z.string(),
    size_bytes: z.number(),
    width: z.number().int().optional(),
    height: z.number().int().optional(),
    downscaled: z.boolean().optional().describe('true when the picture was made smaller before it was returned'),
    text: z.string().optional().describe('Untrusted: the text of a small text file'),
    text_truncated: z.boolean().optional(),
});

function looksLikeText(mime: string, name: string): boolean {
    if (/^text\//i.test(mime) || /^application\/(?:json|xml)/i.test(mime)) return true;
    return /\.(?:txt|csv|json|md|log|xml|tsv)$/i.test(name);
}

/**
 * get_attachment with a given picture resizer. The tool of the app uses Electron's nativeImage; tests hand in their own
 * (docs/mcp/plan.md A7: the resizer is injectable).
 */
export function makeGetAttachmentTool(resizer: ImageResizer = nativeImageResizer): McpTool {
    return defineTool({
        name: 'get_attachment',
        title: () => tr('Xem tệp đính kèm'),
        description:
            'Fetch an image or file attached to a message. Images come back as image content (downscaled to at most 1568 px). '
            + 'Other files return name, type and size; small text files also return their text.',
        toolset: 'chat',
        access: 'read',
        scopes: ['media:read'],
        annotations: READ_ANNOTATIONS,
        input: getAttachmentInput,
        output: getAttachmentOutput,
        async run(args, ctx) {
            let file: { name?: string; mime?: string; size?: number; base64?: string };
            try {
                file = unwrapApi(await ctx.api.call('downloadMessageMedia', {
                    params: { accountId: args.account_id, threadId: args.thread_id, msgId: args.message_id },
                    query: { index: args.index },
                    binary: { maxBytes: MAX_ATTACHMENT_BYTES },
                }));
            } catch (err) {
                if (err instanceof McpApiError && err.code === 'PAYLOAD_TOO_LARGE') {
                    throw new McpToolError('FILE_TOO_LARGE', 'The file is larger than 10 MB, the most this tool opens. Tell the user it is in the conversation in Deplao.');
                }
                if (err instanceof McpApiError && err.code === 'NOT_FOUND') {
                    throw new McpToolError(
                        'NOT_FOUND',
                        // Kept under the 200 characters of an error text: the advice is the part that helps.
                        `This message has no attachment${args.index > 0 ? ` number ${args.index}` : ''}, or Deplao no longer has the file. `
                            + 'On Zalo a photo or file sent with text is its own message just before the text: '
                            + 'use that message_id (see get_conversation).',
                    );
                }
                throw err;
            }
            const base64 = typeof file?.base64 === 'string' ? file.base64 : '';
            const bytes = Buffer.from(base64, 'base64');
            const name = shortName(file?.name) || 'file';
            const mime = String(file?.mime || 'application/octet-stream').toLowerCase();
            const size = Number(file?.size) || bytes.length;
            const where = `message ${args.message_id}${args.index > 0 ? `, index ${args.index}` : ''}`;
            const base = { message_id: args.message_id, index: args.index, name, mime_type: mime, size_bytes: size };
            // The file name was written by whoever sent the file: it travels inside an untrusted block like every other name.
            const heading = [`Attachment of ${where}:`, block('attachment', `${name}, ${mime}, ${formatBytes(size)}`)];

            if (mime.startsWith('image/')) {
                const out = await resizer({ data: bytes, mimeType: mime, maxSide: MAX_IMAGE_SIDE, quality: JPEG_QUALITY }).catch(() => null);
                let data = out?.data;
                let mimeType = out?.mimeType;
                if (!data || !mimeType) {
                    // Nothing could decode the picture here: the original goes out when it is small and in a format clients show.
                    if (!SHOWABLE_IMAGE_TYPES.has(mime) || bytes.length > FALLBACK_MAX_BYTES) {
                        throw new McpToolError('IMAGE_UNSUPPORTED', 'This picture cannot be shown here (format or size). Tell the user to open it in Deplao.');
                    }
                    data = bytes;
                    mimeType = mime;
                }
                const text = renderSections([
                    ...heading,
                    out ? `Shown as ${mimeType} ${out.width}x${out.height}${out.resized ? ' (made smaller from the original)' : ''}.` : 'Shown as the original picture.',
                ]);
                return finish({
                    text,
                    data: {
                        ...base,
                        kind: 'image' as const,
                        ...(out ? { width: out.width, height: out.height, downscaled: out.resized } : {}),
                    },
                    extra: [{ type: 'image' as const, data: Buffer.from(data).toString('base64'), mimeType }],
                });
            }

            if (looksLikeText(mime, name) && bytes.length <= MAX_INLINE_TEXT_BYTES && !bytes.includes(0)) {
                const clipped = clipMessage(bytes.toString('utf8'), RESULT_BUDGET_CHARS - 3000);
                return finish({
                    text: renderSections([
                        ...heading,
                        'Its text:',
                        block('attachment_text', clipped.text),
                        clipped.cut > 0 ? '(the text was cut to keep the result short)' : undefined,
                    ]),
                    data: { ...base, kind: 'text_file' as const, text: clipped.text, ...(clipped.cut > 0 ? { text_truncated: true } : {}) },
                });
            }

            const why = looksLikeText(mime, name) && bytes.length > MAX_INLINE_TEXT_BYTES
                ? 'It is too large to show as text (limit 64 KB).'
                : 'This kind of file cannot be shown here.';
            return finish({
                text: renderSections([
                    ...heading,
                    `${why} Tell the user it is in the conversation in Deplao.`,
                ]),
                data: { ...base, kind: 'file' as const },
            });
        },
    });
}

export const getAttachmentTool = makeGetAttachmentTool();

// ─── list_labels ─────────────────────────────────────────────────────────────

const labelItem = z.object({
    id: z.string().describe('"12" for a Deplao label, "zalo:5" for a Zalo label'),
    name: z.string(),
    source: z.enum(['deplao', 'zalo']),
    color: z.string().optional(),
    emoji: z.string().optional(),
    shortcut: z.string().optional(),
    conversation_count: z.number().int().optional().describe('Zalo labels only'),
});

const listLabelsInput = z.object({
    account_id: z.string().min(1).max(200).describe('Account whose labels to list (from list_accounts)'),
});

const listLabelsOutput = z.object({
    account_id: z.string(),
    labels: z.array(labelItem),
    notes: z.array(z.string()).optional(),
});

export const listLabelsTool = defineTool({
    name: 'list_labels',
    title: () => tr('Xem nhãn'),
    description:
        'List labels of an account (Deplao labels and Zalo labels) with ids and colors, for filters and update_conversation_labels.',
    toolset: 'chat',
    access: 'read',
    scopes: ['chat:read'],
    annotations: READ_ANNOTATIONS,
    input: listLabelsInput,
    output: listLabelsOutput,
    async run(args, ctx) {
        const labels = await loadLabels(ctx, args.account_id, true);
        const directory = (await bestEffort(ctx, loadAccounts(ctx))) || [];
        const account = accountRefOf(directory, args.account_id);

        const items: Array<z.infer<typeof labelItem>> = [
            ...labels.deplao.map(label => ({
                id: deplaoLabelId(label), name: label.name, source: 'deplao' as const,
                ...(label.color ? { color: label.color } : {}),
                ...(label.emoji ? { emoji: label.emoji } : {}),
                ...(label.shortcut ? { shortcut: label.shortcut } : {}),
            })),
            ...labels.zalo.map(label => ({
                id: zaloLabelId(label), name: label.name, source: 'zalo' as const,
                ...(label.color ? { color: label.color } : {}),
                ...(label.emoji ? { emoji: label.emoji } : {}),
                conversation_count: label.conversations.length,
            })),
        ];
        const notes = labels.zaloNote ? [labels.zaloNote] : [];

        const line = (item: z.infer<typeof labelItem>): string => [
            item.id, item.name,
            ...(item.emoji ? [item.emoji] : []),
            ...(item.color ? [item.color] : []),
            ...(item.shortcut ? [`shortcut ${item.shortcut}`] : []),
            ...(item.conversation_count !== undefined ? [`${item.conversation_count} conversations`] : []),
        ].join(' \u00b7 ');
        const deplao = items.filter(item => item.source === 'deplao');
        const zalo = items.filter(item => item.source === 'zalo');
        const text = renderSections([
            items.length === 0 ? `Account ${account.name} has no labels.` : `Labels of ${account.name} (account_id=${args.account_id}). Pass a name or id as label to list_conversations.`,
            deplao.length > 0 ? 'Deplao labels:' : undefined,
            ...deplao.map(line),
            zalo.length > 0 ? 'Zalo labels:' : undefined,
            ...zalo.map(line),
            ...notes,
        ]);
        return finish({ text, data: { account_id: args.account_id, labels: items, ...(notes.length > 0 ? { notes } : {}) } });
    },
});

// ─── list_quick_replies ──────────────────────────────────────────────────────

const quickReplyItem = z.object({
    keyword: z.string().describe('The shortcut, typed after "/" in the message box'),
    text: z.string().describe('Untrusted: the saved text'),
    source: z.enum(['deplao', 'zalo']),
    has_media: z.boolean(),
});

const listQuickRepliesInput = z.object({
    account_id: z.string().min(1).max(200).describe('Account whose quick replies to list (from list_accounts)'),
    query: z.string().max(200).optional().describe('Only replies whose shortcut or text contains these words (accents optional)'),
});

const listQuickRepliesOutput = z.object({
    account_id: z.string(),
    replies: z.array(quickReplyItem),
    notes: z.array(z.string()).optional(),
});

/** One quick reply of the list is shown up to this long; the structured data keeps up to 4000 characters. */
const QUICK_REPLY_LINE_CHARS = 600;

export const listQuickRepliesTool = defineTool({
    name: 'list_quick_replies',
    title: () => tr('Xem tin nhắn nhanh'),
    description:
        "List the account's saved quick replies (shortcut and text) so drafts can reuse the shop's own wording and prices.",
    toolset: 'chat',
    access: 'read',
    scopes: ['chat:read', 'accounts:read'],
    annotations: READ_ANNOTATIONS,
    input: listQuickRepliesInput,
    output: listQuickRepliesOutput,
    async run(args, ctx) {
        const accountId = args.account_id;
        const directory = (await bestEffort(ctx, loadAccounts(ctx))) || [];
        const account = accountRefOf(directory, accountId);
        const notes: string[] = [];

        const local: any[] = await api(ctx, 'listQuickMessages', { params: { accountId } });
        const replies: Array<z.infer<typeof quickReplyItem>> = (Array.isArray(local) ? local : []).map(row => ({
            keyword: collapse(row?.keyword),
            text: clipMessage(row?.title ?? '').text,
            source: 'deplao' as const,
            has_media: !!row?.media,
        }));

        // Zalo also keeps quick replies on its server (shared with the phone); only a Zalo account has them.
        if (account.channel === 'zalo') {
            try {
                const remote: any[] = await api(ctx, 'listZaloQuickMessages', { params: { accountId } });
                for (const row of Array.isArray(remote) ? remote : []) {
                    replies.push({ keyword: collapse(row?.keyword), text: clipMessage(row?.title ?? '').text, source: 'zalo', has_media: !!row?.has_media });
                }
            } catch (err) {
                if (ctx.signal.aborted) throw err;
                const code = err instanceof McpApiError ? err.code : 'ERROR';
                notes.push(code === 'ACCOUNT_OFFLINE'
                    ? 'Quick replies saved on Zalo are not shown because the account is offline.'
                    : `Quick replies saved on Zalo could not be read (${code}).`);
            }
        }

        const key = args.query ? foldSearchText(args.query) : '';
        const words = key.split(/\s+/).filter(Boolean);
        const matching = replies.filter(reply => {
            if (words.length === 0) return true;
            const haystack = foldSearchText(`${reply.keyword} ${reply.text}`);
            return words.every(word => haystack.includes(word));
        });

        const budget = new TextBudget();
        budget.reserve(1000);
        const shown: Array<z.infer<typeof quickReplyItem>> = [];
        const lines: string[] = [];
        for (const reply of matching) {
            const line = `/${reply.keyword} \u00b7 ${reply.source === 'zalo' ? '[Zalo] ' : ''}${preview(reply.text, QUICK_REPLY_LINE_CHARS)}${reply.has_media ? ' [with attachment]' : ''}`;
            if (shown.length > 0 && !budget.take(line.length + 1)) break;
            if (shown.length === 0) budget.take(line.length + 1);
            shown.push(reply);
            lines.push(line);
        }
        const truncated = shown.length < matching.length;

        const text = renderSections([
            matching.length === 0
                ? (args.query ? `No quick replies match "${collapse(args.query)}".` : `Account ${account.name} has no quick replies.`)
                : `${shown.length} quick repl${shown.length === 1 ? 'y' : 'ies'} of ${account.name} (account_id=${accountId}).`,
            block('quick_replies', lines.join('\n')),
            ...notes,
            truncated ? truncationNote(shown.length, matching.length, 'quick replies', 'use query to narrow the list') : undefined,
        ]);
        return finish({ text, data: { account_id: accountId, replies: shown, ...(notes.length > 0 ? { notes } : {}) } });
    },
});

export const chatTools: McpTool[] = [
    listConversationsTool,
    getConversationTool,
    searchMessagesTool,
    getAttachmentTool,
    listLabelsTool,
    listQuickRepliesTool,
];
