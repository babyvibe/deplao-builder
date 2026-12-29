/**
 * chat.ts: chat tools, read side (docs/mcp/tools.md §3.2).
 *
 *   list_conversations   listConversations (+ listAccounts, listLabels, listZaloLabels, listLabelConversations, listConversationLabels)
 *   get_conversation     getConversation, listMessages, getCrmContact (contacts toolset), listConversations (seen marks, detailed)
 *   search_messages      searchMessages (+ listConversations for the names of the chats found)
 *   list_labels          listLabels, listZaloLabels
 *   list_quick_replies   listQuickMessages, listZaloQuickMessages, listLibraryItems
 *
 * get_attachment, the tool that opens a file, is in attachment.ts.
 *
 * A tool never reads data itself: it calls API v1 operations and presents the answer (present/).
 */
import { z } from 'zod';
import { foldSearchText } from '../../../shared/chat/searchFold';
import { tr } from '../../../shared/i18n';
import {
    MAX_CURSOR_CHARS, TextBudget, block, channelName, clipMessage, collapse, conversationKind, decodeCursor, encodeCursor, finish, fingerprintOf,
    adWords, describeMessage, formatBytes, formatConversationLine, formatLocalDate, formatLocalTime, formatMessage, kindWords, nowLine, parseRangeEnd, parseSince,
    presentConversation, preview, renderSections, shortName, snippetAround, toEpochMs, truncationNote, MESSAGE_KINDS, RESULT_BUDGET_CHARS,
    type ConversationKind, type FormattedMessage, type PresentedConversation,
} from '../present';
import { getAttachmentTool } from './attachment';
import { McpApiError, McpToolError } from './errors';
import { mapLimit, unwrapApi } from './apiCaller';
import { defineTool, type McpTool, type McpToolContext } from './defineTool';
import { mergeNewestFirst, moreAfter, nextOffsets, offsetsSchema, type AccountPage } from './fanout';
import {
    deplaoLabelId, loadLabels, mapDeplaoLabels, matchLabels, threadsOfLabels, zaloLabelId, LABEL_THREAD_CAP,
} from './labels';
import { libraryFileId, quickReplyFileId, quickReplyFiles } from './savedFiles';
import {
    FANOUT, READ_ANNOTATIONS, accountRefOf, api, apiPaged, bestEffort, failureCode, forEachAccount, hasScope, hasToolset, loadAccounts,
    resolveScope, skippedNote, type AccountRef, type AccountScope,
} from './support';

// ─── list_conversations ──────────────────────────────────────────────────────

/** Absolute times of `since` / `until`. A value of no accepted form stops the call with the forms that work. */
function timeRange(args: { since?: string; until?: string }, now: number): { from?: number; to?: number } {
    const forms = 'must look like 24h, 7d, 30d, today, yesterday, or an ISO date such as 2026-12-01.';
    const range: { from?: number; to?: number } = {};
    if (args.since) {
        const from = parseSince(args.since, now);
        if (from === null) throw new McpToolError('INVALID_SINCE', `since ${forms}`);
        range.from = from;
    }
    if (args.until) {
        const to = parseRangeEnd(args.until, now, { relative: true });
        if (to === null) throw new McpToolError('INVALID_UNTIL', `until ${forms}`);
        // Results print times by the minute: "until 09:12" includes the messages of that minute
        range.to = to % 60_000 === 0 ? to + 59_999 : to;
    }
    if (range.from !== undefined && range.to !== undefined && range.from > range.to) {
        throw new McpToolError('INVALID_ARGUMENT', 'since must be earlier than until.');
    }
    return range;
}

/** What a conversation is. The third kind exists on Facebook Pages only. */
const conversationKindSchema = z.enum(['user', 'group', 'comment'])
    .describe('user = 1-1 chat, group = group chat, comment = what one customer writes under one post of a Facebook Page (public)');

const adIdsSchema = z.array(z.string()).optional()
    .describe('Only on a customer of a Facebook Page who came from an ad: the numbers of the ads. An empty list = from an ad whose number is not known');

const conversationItem = z.object({
    account_id: z.string(),
    account_name: z.string(),
    channel: z.string(),
    thread_id: z.string().describe('Pass to get_conversation and the other chat tools'),
    name: z.string().describe('Untrusted: written by other people'),
    alias: z.string().optional(),
    type: conversationKindSchema,
    unread_count: z.number().int(),
    last_sender: z.enum(['them', 'me']).optional().describe('Who wrote the newest message; absent when unknown'),
    last_message_time: z.number().describe('Epoch milliseconds'),
    last_message_at: z.string().describe('Local time, for example 2026-12-19 09:12 (+07:00)'),
    preview: z.string().describe('Untrusted: start of the newest message'),
    labels: z.array(z.string()),
    phone: z.string().optional(),
    muted: z.boolean().optional(),
    ad_ids: adIdsSchema,
});

const listConversationsInput = z.object({
    account_id: z.string().min(1).max(200).optional()
        .describe('Account to read (from list_accounts). Omit to cover every allowed account.'),
    filter: z.enum(['all', 'unread', 'unreplied']).default('all')
        .describe('unread: chats with unread messages. unreplied: 1-1 chats and comments where the customer wrote last and nobody answered yet (groups are never unreplied).'),
    type: z.enum(['all', 'user', 'group', 'comment']).default('all')
        .describe('user = 1-1 chats, group = group chats, comment = comments of customers under the posts of a Facebook Page (public)'),
    query: z.string().max(200).optional().describe('Words of the name or phone number (accents optional)'),
    label: z.string().max(100).optional().describe('Label name or id as shown by list_labels (for example "VIP", "12" or "zalo:5")'),
    since: z.string().max(40).optional()
        .describe('Only chats with activity since this time: 24h, 7d, 30d, today, yesterday, or an ISO date such as 2026-12-01'),
    until: z.string().max(40).optional()
        .describe('Only chats whose newest message is not after this time (same forms). until="30d" lists chats silent for 30 days or more.'),
    limit: z.number().int().min(1).max(50).default(20).describe('Chats per page, 1-50'),
    ads_only: z.boolean().optional().describe('Only customers of a Facebook Page who came from an ad'),
    cursor: z.string().max(MAX_CURSOR_CHARS).optional().describe('next_cursor of the previous page, to get the next page'),
});

const listConversationsOutput = z.object({
    now: z.string().describe('Current local time of the machine running Deplao'),
    conversations: z.array(conversationItem),
    has_more: z.boolean(),
    next_cursor: z.string().optional().describe('Pass as cursor (with the same other arguments) to get the next page'),
    notes: z.array(z.string()).optional(),
});

const listCursorSchema = z.object({ o: offsetsSchema, from: z.number().optional(), to: z.number().optional() });

/** What the filters of a call say, in a few words, for the line above the list. */
function describeFilters(args: {
    filter?: string; type: string; ads_only?: boolean; sender?: string; query?: string; label?: string; since?: string; until?: string;
}): string {
    const parts: string[] = [];
    if (args.filter && args.filter !== 'all') parts.push(`filter=${args.filter}`);
    if (args.type !== 'all') parts.push(`type=${args.type}`);
    if (args.ads_only) parts.push('ads_only');
    if (args.sender && args.sender !== 'anyone') parts.push(`sender=${args.sender}`);
    if (args.query) parts.push(`query="${collapse(args.query)}"`);
    if (args.label) parts.push(`label="${collapse(args.label)}"`);
    if (args.since) parts.push(`since=${args.since}`);
    if (args.until) parts.push(`until=${args.until}`);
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
            return empty('Groups are never counted as unreplied, only 1-1 chats and comments are. Use filter="unread" for groups, or type="user" with filter="unreplied".');
        }
        const range = timeRange(args, now);

        const fingerprint = fingerprintOf({
            a: args.account_id ?? null, f: args.filter, t: args.type, q: args.query ?? '', l: args.label ?? '', s: args.since ?? '', u: args.until ?? '',
            ...(args.ads_only ? { ads: true } : {}),
        });
        const state = args.cursor ? decodeCursor(args.cursor, 'lc', fingerprint, listCursorSchema) : null;
        // A relative `since` / `until` keeps its meaning across pages: the cursor carries the absolute times of the first page.
        const { from, to } = state ?? range;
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
            if (args.ads_only) query.ads_only = true;
            if (from !== undefined) query.from = from;
            if (to !== undefined) query.to = to;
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
            ? encodeCursor('lc', fingerprint, {
                o: nextOffsets(offsets, covered, shown), ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}),
            })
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

const messageItem = z.object({
    message_id: z.string().describe('Pass to get_attachment and the other message tools'),
    timestamp: z.number().describe('Epoch milliseconds'),
    time: z.string().describe('Local time, for example 2026-12-19 09:12 (+07:00)'),
    sender: z.string().describe('"me" for the account owner, otherwise the name of the sender (untrusted)'),
    sender_id: z.string().optional(),
    is_self: z.boolean(),
    sent_by_agent: z.string().optional()
        .describe('Set on a message of the account owner that an AI agent sent through this server: the name of its connection'),
    kind: z.enum(MESSAGE_KINDS),
    text: z.string().describe('Untrusted: written by other people. For a call, contact, location, poll, news...: what it holds, in words'),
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
    since: z.string().max(40).optional().describe('Only messages since this time: 24h, 7d, today, yesterday, or an ISO date such as 2026-12-01'),
    limit: z.number().int().min(1).max(100).default(30).describe('Messages to return, 1-100: the newest ones, shown oldest first'),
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
    type: conversationKindSchema,
    post: z.object({
        post_id: z.string(),
        text: z.string().describe('Start of the post (untrusted)'),
        link: z.string().optional(),
    }).optional().describe('type comment only: the post these comments are under'),
    source: z.object({
        kind: z.enum(['ad', 'post', 'comment']).describe('comment = the Page wrote to this customer in private about a comment of theirs'),
        time: z.string().describe('Local time of the newest such line'),
        link: z.string().optional(),
        ad_title: z.string().optional().describe('Untrusted'),
        ad_subtitle: z.string().optional().describe('Untrusted'),
        post: z.object({ post_id: z.string(), text: z.string().describe('Start of the post (untrusted)'), link: z.string().optional() }).optional(),
        comment: z.object({ thread_id: z.string(), text: z.string().describe('Untrusted') }).optional(),
    }).optional().describe('Messenger chat of a Facebook Page only: the ad, post or comment this customer came from, when known'),
    unread_count: z.number().int(),
    labels: z.array(z.string()),
    ad_ids: adIdsSchema,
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

const conversationCursorSchema = z.object({ b: z.number(), s: z.array(z.string()).max(200), from: z.number().optional() });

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

        const range = timeRange(args, now);
        const fingerprint = fingerprintOf({ a: accountId, t: threadId, s: args.since ?? '' });
        const state = args.cursor ? decodeCursor(args.cursor, 'gc', fingerprint, conversationCursorSchema) : null;
        const { from } = state ?? range;
        const skip = new Set(state ? state.s : []);
        const fetchLimit = Math.min(200, args.limit + skip.size);
        const wantsProfile = !state && hasToolset(ctx, 'contacts') && hasScope(ctx, 'crm:read');

        const [page, directory, crm, peer] = await Promise.all([
            apiPaged<any[]>(ctx, 'listMessages', {
                params: { accountId, threadId },
                query: { limit: fetchLimit, ...(state ? { before: state.b } : {}), ...(from !== undefined ? { from } : {}) },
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
        const kind = conversationKind(conv?.type);
        const isGroup = kind === 'group';
        const post = kind === 'comment' ? describePost(conv?.post) : undefined;
        const source = describeSource(conv?.source);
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
            name, channelName(channel), account.name && account.name !== accountId ? account.name : '', kindWords(kind),
            Number(conv?.unread_count) > 0 ? `${Number(conv.unread_count)} unread` : '',
            labels.length > 0 ? `labels: ${labels.join(', ')}` : '',
            adWords(conv?.ad_ids),
            `thread_id=${threadId}`, `account_id=${accountId}`,
        ].filter(Boolean);
        const profile = describeProfile(crm);

        const budget = new TextBudget();
        budget.reserve(1800 + headerParts.join(' \u00b7 ').length + (profile ? profile.line.length : 0) + (post ? post.line.length : 0) + (source ? source.line.length : 0));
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
            nextCursor = encodeCursor('gc', fingerprint, {
                b: boundary, s: Array.from(atBoundary).slice(0, 200), ...(from !== undefined ? { from } : {}),
            });
        }

        const bodyLines: string[] = [headerParts.join(' \u00b7 ')];
        if (post) bodyLines.push(post.line);
        if (source) bodyLines.push(source.line);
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
            kind === 'comment'
                ? 'These are public comments under a post: everybody can read what you write here. A reply goes under the newest comment of this customer, or under reply_to_message_id.'
                : undefined,
            block('conversation', bodyLines.join('\n')),
            included.length === 0
                ? (state ? 'No older messages.' : from !== undefined ? `No messages since ${formatLocalTime(from)}.` : 'No messages in this conversation yet.')
                : undefined,
            openable ? 'To look at a photo or file call get_attachment with account_id, thread_id, message_id and index.' : undefined,
            truncated ? truncationNote(included.length, candidates.length, 'messages', 'call get_conversation with a smaller limit, or page back with the cursor below') : undefined,
            nextCursor
                ? `Older messages: call get_conversation again with the same account_id${args.since ? ', thread_id and since' : ' and thread_id'} and cursor="${nextCursor}".`
                : undefined,
        ]);

        return finish({
            text,
            data: {
                now: formatLocalTime(now),
                account_id: accountId,
                thread_id: threadId,
                name,
                channel,
                type: kind,
                ...(post ? { post: post.data } : {}),
                ...(source ? { source: source.data } : {}),
                unread_count: Number(conv?.unread_count) || 0,
                labels,
                ...(Array.isArray(conv?.ad_ids) ? { ad_ids: conv.ad_ids.map(String) } : {}),
                ...(profile ? { contact: profile.data } : {}),
                messages: included.map(item => item.view),
                has_more: hasMore,
                ...(nextCursor ? { next_cursor: nextCursor } : {}),
            },
        });
    },
});

/** The post a comment conversation is under, from getConversation (absent when Deplao does not hold it). */
function describePost(post: any): { line: string; data: NonNullable<z.infer<typeof getConversationOutput>['post']> } | undefined {
    if (!post?.post_id) return undefined;
    const text = preview(post.text, 300);
    const link = collapse(post.link);
    const data = { post_id: String(post.post_id), text, ...(link ? { link } : {}) };
    return { line: `Post: ${text ? `"${text}"` : '(no text)'}, post_id=${data.post_id}${link ? `, ${link}` : ''}`, data };
}

/** The ad, post or comment a Messenger chat of a Page came from, from getConversation (absent when nothing is known). */
function describeSource(source: any): { line: string; data: NonNullable<z.infer<typeof getConversationOutput>['source']> } | undefined {
    const kind = source?.kind;
    if (kind !== 'ad' && kind !== 'post' && kind !== 'comment') return undefined;
    const data: NonNullable<z.infer<typeof getConversationOutput>['source']> = { kind, time: formatLocalTime(toEpochMs(source.time)) };
    const parts = [kind === 'ad' ? 'From an ad' : kind === 'post' ? 'From a post' : 'From a comment the Page answered in private'];
    const title = preview(source.ad_title, 300);
    const subtitle = preview(source.ad_subtitle, 300);
    if (title) { data.ad_title = title; parts.push(`ad title "${title}"`); }
    if (subtitle) { data.ad_subtitle = subtitle; parts.push(`ad subtitle "${subtitle}"`); }
    const post = describePost(source.post);
    if (post) { data.post = post.data; parts.push(post.data.text ? `post "${post.data.text}"` : 'post (no text)', `post_id=${post.data.post_id}`); }
    if (source.comment?.thread_id) {
        data.comment = { thread_id: String(source.comment.thread_id), text: preview(source.comment.text, 300) };
        parts.push(`comment "${data.comment.text}" in thread_id=${data.comment.thread_id}`);
    }
    const link = collapse(source.link);
    if (link) { data.link = link; parts.push(link); }
    return { line: parts.join(', '), data };
}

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
    thread_type: conversationKindSchema,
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
    type: z.enum(['all', 'user', 'group']).default('all')
        .describe('user = 1-1 chats and comments under the posts of a Facebook Page, group = group chats'),
    sender: z.enum(['anyone', 'them', 'me']).default('anyone').describe('them = written by the other people, me = written by the account owner'),
    since: z.string().max(40).optional().describe('Only messages since this time: 24h, 7d, today, yesterday, or an ISO date such as 2026-12-01'),
    until: z.string().max(40).optional().describe('Only messages up to this time (same forms, or the time of the last hit to go further back)'),
    limit: z.number().int().min(1).max(50).default(20).describe('Matches to return, 1-50'),
});

const searchMessagesOutput = z.object({
    now: z.string(),
    query: z.string(),
    hits: z.array(searchHit).describe('Newest first'),
    may_have_more: z.boolean().describe('true when there may be older matches: search again with until = time of the last hit'),
    notes: z.array(z.string()).optional(),
});

export const searchMessagesTool = defineTool({
    name: 'search_messages',
    title: () => tr('Tìm tin nhắn'),
    description:
        'Search message history by words (Vietnamese accents optional). Omit account_id to search all allowed accounts; add thread_id to '
        + 'search inside one chat. To see what customers ask, pass type="user" and sender="them": busy groups fill the results otherwise.',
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
        const { from, to } = timeRange(args, now);
        const scope = await resolveScope(ctx, args.account_id);
        const notes: string[] = [];
        const filters = describeFilters({ type: args.type, sender: args.sender, since: args.since, until: args.until });

        const { done, failed } = await forEachAccount(ctx, scope, scope.ids, async accountId => {
            const rows = await api<any[]>(ctx, 'searchMessages', {
                params: { accountId },
                query: {
                    q: args.query, limit: args.limit,
                    ...(args.thread_id ? { thread_id: args.thread_id } : {}),
                    ...(args.type !== 'all' ? { type: args.type } : {}),
                    ...(args.sender !== 'anyone' ? { sender: args.sender } : {}),
                    ...(from !== undefined ? { from } : {}),
                    ...(to !== undefined ? { to } : {}),
                },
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
        const threadInfo = new Map<string, { name: string; type: ConversationKind }>();
        await mapLimit(Array.from(idsByAccount.entries()), FANOUT, async ([accountId, ids]) => {
            const list = await bestEffort(ctx, api<any[]>(ctx, 'listConversations', {
                params: { accountId }, query: { thread_ids: Array.from(ids), limit: Math.min(200, ids.size) },
            }));
            for (const row of Array.isArray(list) ? list : []) {
                threadInfo.set(`${accountId}:${row.thread_id}`, {
                    name: shortName(row.display_name) || shortName(row.alias) || String(row.thread_id),
                    type: conversationKind(row.type),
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
            const sender = row.is_self ? 'me' : shortName(row.sender_name) || (info && info.type !== 'group' ? threadName : collapse(row.sender_id) || 'unknown');
            const snippet = snippetAround(describeMessage(row).text || row.text, args.query);
            const hit = {
                account_id: item.accountId,
                account_name: account.name,
                channel: String(row.channel || account.channel || 'zalo'),
                thread_id: String(row.thread_id),
                thread_name: threadName,
                thread_type: info?.type || conversationKind(row.thread_type),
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
            ? renderSections([nowLine(now), `No messages match "${collapse(args.query)}"${filters}.`, ...notes])
            : renderSections([
                nowLine(now),
                `${shown.length} match${shown.length === 1 ? '' : 'es'} for "${collapse(args.query)}"${filters}, newest first. Use thread_id with get_conversation to read the chat.`,
                block('search_results', shown.map(item => item.line).join('\n')),
                ...notes,
                truncated ? truncationNote(shown.length, merged.length, 'matches', 'use a smaller limit or a more specific query') : undefined,
                more && !truncated ? 'There may be older matches: search again with until set to the time of the last match, or use a more specific query.' : undefined,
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

const savedFileFields = {
    file_id: z.string().describe('Names this file for get_attachment (to look at it) and for the attachments of send_message (to send it)'),
    name: z.string().describe('Untrusted: the file name'),
    kind: z.enum(['image', 'video', 'audio', 'file']),
};

const quickReplyItem = z.object({
    keyword: z.string().describe('The shortcut, typed after "/" in the message box'),
    text: z.string().describe('Untrusted: the saved text'),
    source: z.enum(['deplao', 'zalo']),
    has_media: z.boolean(),
    files: z.array(z.object(savedFileFields)).optional().describe('The pictures and videos that go out with the text'),
});

const libraryFileItem = z.object({
    ...savedFileFields,
    size_bytes: z.number().int().optional(),
    folder: z.string().optional(),
    tags: z.string().optional(),
    library_of: z.string().optional().describe('Account whose library holds the file, when it is another one. Every account can send it.'),
});

const listQuickRepliesInput = z.object({
    account_id: z.string().min(1).max(200).describe('Account whose quick replies and library to list (from list_accounts)'),
    query: z.string().max(200).optional()
        .describe('Only what contains these words: shortcut, text, file name, tags or folder (accents optional), for example "bảng giá"'),
});

const listQuickRepliesOutput = z.object({
    account_id: z.string(),
    replies: z.array(quickReplyItem),
    library_files: z.array(libraryFileItem).describe('Files of the media library: those of this account first, newest first'),
    library_total: z.number().int().optional().describe('How many library files there are, when not all are listed'),
    notes: z.array(z.string()).optional(),
});

type QuickReplyItem = z.infer<typeof quickReplyItem>;
type LibraryFileItem = z.infer<typeof libraryFileItem>;

/** One quick reply of the list is shown up to this long; the structured data keeps up to 4000 characters. */
const QUICK_REPLY_LINE_CHARS = 600;
/** Library files one call reads, from the library of the account and again from the others. */
const LIBRARY_PAGE = 100;
/** Part of the result kept for library files, so long quick replies cannot push the price list out. */
const LIBRARY_SHARE_CHARS = 8000;
const TAGS_CHARS = 100;

function quickReplyOf(row: any, source: 'deplao' | 'zalo', accountId: string): QuickReplyItem {
    const files = quickReplyFiles(source === 'zalo' ? row?.images : row?.media).map(file => ({
        file_id: quickReplyFileId({ accountId, replyId: Number(row?.id), index: file.index, onZalo: source === 'zalo' }),
        name: shortName(file.name),
        kind: file.kind,
    }));
    return {
        keyword: collapse(row?.keyword),
        text: clipMessage(row?.title ?? '').text,
        source,
        has_media: files.length > 0 || !!(source === 'zalo' ? row?.has_media : row?.media),
        ...(files.length > 0 ? { files } : {}),
    };
}

function libraryFileOf(row: any, accountId: string, directory: readonly AccountRef[]): LibraryFileItem {
    const mime = String(row?.mime_type || '');
    const owner = String(row?.owner_zalo_id || '');
    const tags = preview(collapse(row?.tags), TAGS_CHARS);
    const folder = shortName(row?.folder_name ?? '');
    return {
        file_id: libraryFileId(String(row?.uuid)),
        name: shortName(row?.name) || 'file',
        kind: row?.type === 'image' || row?.type === 'video' ? row.type : /^audio\//i.test(mime) ? 'audio' : 'file',
        ...(Number(row?.size) > 0 ? { size_bytes: Number(row.size) } : {}),
        ...(folder ? { folder } : {}),
        ...(tags ? { tags } : {}),
        ...(owner && owner !== accountId ? { library_of: accountRefOf(directory, owner).name } : {}),
    };
}

/**
 * Files of the media library: those of the account first, then those of the other accounts this connection may use. A shop
 * keeps its price list in the library of one page and answers from all of them.
 */
async function loadLibraryFiles(ctx: McpToolContext, accountId: string, directory: readonly AccountRef[], search: string): Promise<{ files: LibraryFileItem[]; total: number }> {
    const page = async (every: boolean): Promise<{ rows: any[]; total: number }> => {
        const { data, pagination } = await apiPaged<any[]>(ctx, 'listLibraryItems', {
            params: { accountId },
            query: { limit: LIBRARY_PAGE, ...(search ? { search } : {}), ...(every ? { all_accounts: true } : {}) },
        });
        const found = (Array.isArray(data) ? data : []).filter(row => row?.uuid);
        return { rows: found, total: Number(pagination?.total) || found.length };
    };
    const own = await page(false);
    const every = directory.some(account => account.id !== accountId) ? await page(true) : own;
    const others = every === own ? [] : every.rows.filter(row => String(row.owner_zalo_id) !== accountId);
    return { files: [...own.rows, ...others].map(row => libraryFileOf(row, accountId, directory)), total: Math.max(own.total, every.total) };
}

export const listQuickRepliesTool = defineTool({
    name: 'list_quick_replies',
    title: () => tr('Xem tin nhắn nhanh và thư viện'),
    description:
        'List what the shop keeps ready for an account: saved quick replies (shortcut, text, their pictures) and the files of the media library '
        + '(price lists, product pictures, documents). Read it before you write a price or a policy, and to find a picture or file to send. '
        + 'Every file has a file_id: get_attachment opens it, send_message sends it. To send a quick reply the way the shop does, send its text '
        + 'together with its files. query narrows both lists.',
    toolset: 'chat',
    access: 'read',
    scopes: ['chat:read', 'accounts:read', 'media:read'],
    annotations: READ_ANNOTATIONS,
    input: listQuickRepliesInput,
    output: listQuickRepliesOutput,
    async run(args, ctx) {
        const accountId = args.account_id;
        const directory = (await bestEffort(ctx, loadAccounts(ctx))) || [];
        const account = accountRefOf(directory, accountId);
        const notes: string[] = [];

        const stored: any[] = await api(ctx, 'listQuickMessages', { params: { accountId } });
        const local = Array.isArray(stored) ? stored : [];
        const inUse = local.filter(row => row?.isActive !== false);
        const replies = inUse.map(row => quickReplyOf(row, 'deplao', accountId));
        if (inUse.length < local.length) {
            const off = local.length - inUse.length;
            notes.push(`${off} quick repl${off === 1 ? 'y is' : 'ies are'} switched off in Deplao and not listed.`);
        }

        // Zalo also keeps quick replies on its server (shared with the phone); only a Zalo account has them.
        if (account.channel === 'zalo') {
            try {
                const remote: any[] = await api(ctx, 'listZaloQuickMessages', { params: { accountId } });
                const same = (a: QuickReplyItem, b: QuickReplyItem): boolean => a.keyword === b.keyword && a.text === b.text && (!!a.files || !b.files);
                for (const row of Array.isArray(remote) ? remote : []) {
                    const reply = quickReplyOf(row, 'zalo', accountId);
                    // Copied into Deplao earlier: the same quick reply twice only costs room
                    if (!replies.some(known => same(known, reply))) replies.push(reply);
                }
            } catch (err) {
                if (ctx.signal.aborted) throw err;
                const code = err instanceof McpApiError ? err.code : 'ERROR';
                notes.push(code === 'ACCOUNT_OFFLINE'
                    ? 'Quick replies saved on Zalo are not shown because the account is offline.'
                    : `Quick replies saved on Zalo could not be read (${code}).`);
            }
        }

        // "bảng-giá" and "bảng giá" ask for the same thing: words only
        const words = foldSearchText(args.query ?? '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
        const matching = replies.filter(reply => {
            const haystack = foldSearchText([reply.keyword, reply.text, ...(reply.files ?? []).map(file => file.name)].join(' '));
            return words.every(word => haystack.includes(word));
        });

        let library: { files: LibraryFileItem[]; total: number } = { files: [], total: 0 };
        let libraryRead = true;
        try {
            library = await loadLibraryFiles(ctx, accountId, directory, words.join(' '));
        } catch (err) {
            if (ctx.signal.aborted) throw err;
            libraryRead = false;
            notes.push(`The media library could not be read (${failureCode(err)}).`);
        }

        const fileLine = (file: LibraryFileItem): string => [
            file.file_id, file.name, file.kind,
            ...(file.size_bytes ? [formatBytes(file.size_bytes)] : []),
            ...(file.folder ? [`folder ${file.folder}`] : []),
            ...(file.tags ? [`tags ${file.tags}`] : []),
            ...(file.library_of ? [`library of ${file.library_of}`] : []),
        ].join(' \u00b7 ');
        const replyLine = (reply: QuickReplyItem): string => [
            `/${reply.keyword} \u00b7 ${reply.source === 'zalo' ? '[Zalo] ' : ''}${preview(reply.text, QUICK_REPLY_LINE_CHARS)}${reply.has_media && !reply.files ? ' [with attachment]' : ''}`,
            ...(reply.files ?? []).map(file => `    ${file.file_id} \u00b7 ${file.name} \u00b7 ${file.kind}`),
        ].join('\n');
        // An agent may read the text or the data: whichever is longer has to fit
        const cost = (line: string, item: unknown): number => Math.max(line.length, JSON.stringify(item).length) + 1;
        const fit = <T>(items: readonly T[], line: (item: T) => string, budget: TextBudget): { shown: T[]; lines: string[] } => {
            const shown: T[] = [];
            const lines: string[] = [];
            for (const item of items) {
                const text = line(item);
                if (!budget.take(cost(text, item)) && shown.length > 0) break;
                shown.push(item);
                lines.push(text);
            }
            return { shown, lines };
        };

        const kept = Math.min(LIBRARY_SHARE_CHARS, library.files.reduce((sum, file) => sum + cost(fileLine(file), file), 0));
        const replyBudget = new TextBudget(RESULT_BUDGET_CHARS - 1500 - kept);
        const shownReplies = fit(matching, replyLine, replyBudget);
        const shownFiles = fit(library.files, fileLine, new TextBudget(Math.max(0, replyBudget.remaining) + kept));

        const more: string[] = [];
        if (shownReplies.shown.length < matching.length) more.push(truncationNote(shownReplies.shown.length, matching.length, 'quick replies', 'use query to narrow the list'));
        if (shownFiles.shown.length < library.total) more.push(truncationNote(shownFiles.shown.length, library.total, 'library files', 'use query to narrow the list'));
        const hasFiles = shownFiles.shown.length > 0 || shownReplies.shown.some(reply => reply.files);
        if (hasFiles && ctx.auth.connection.sendMode === 'draft') {
            more.push('This connection only writes drafts, and a draft holds text only: tell the person which file to add, or which shortcut to pick in the message box (it sends the text and its pictures).');
        }
        const allNotes = [...notes, ...more];

        const asked = args.query ? ` that match "${collapse(args.query)}"` : '';
        const text = renderSections([
            matching.length === 0
                ? (args.query ? `No quick replies match "${collapse(args.query)}".` : `Account ${account.name} has no quick replies.`)
                : `${shownReplies.shown.length} quick repl${shownReplies.shown.length === 1 ? 'y' : 'ies'} of ${account.name} (account_id=${accountId}).`,
            shownReplies.lines.length > 0 ? block('quick_replies', shownReplies.lines.join('\n')) : undefined,
            shownFiles.shown.length > 0 ? `${shownFiles.shown.length} file${shownFiles.shown.length === 1 ? '' : 's'} in the media library${asked}:`
                : libraryRead ? `No files in the media library${asked}.` : undefined,
            shownFiles.lines.length > 0 ? block('library_files', shownFiles.lines.join('\n')) : undefined,
            ...allNotes,
        ]);
        return finish({
            text,
            data: {
                account_id: accountId,
                replies: shownReplies.shown,
                library_files: shownFiles.shown,
                ...(shownFiles.shown.length < library.total ? { library_total: library.total } : {}),
                ...(allNotes.length > 0 ? { notes: allNotes } : {}),
            },
        });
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
