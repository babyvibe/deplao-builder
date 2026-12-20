/**
 * contacts.ts: customer tools (docs/mcp/tools.md §3.4).
 *
 *   search_contacts   listCrmContacts (+ listAccounts for the names of the accounts)
 *   get_contact       getCrmContact (+ listCrmNotes, listConversationLabels when the answer lacks them)
 *   add_contact_note  getCrmContact (the contact must exist), createCrmNote. Needs the "contacts" write switch.
 */
import { z } from 'zod';
import { tr } from '../../../shared/i18n';
import {
    MAX_CURSOR_CHARS, TextBudget, block, collapse, decodeCursor, encodeCursor, finish, fingerprintOf, formatContactLine,
    formatLocalTime, formatNoteLine, nowLine, presentContact, presentNote, renderSections, toEpochMs, truncationNote, channelName,
    type PresentedContact,
} from '../present';
import { defineTool, type McpTool } from './defineTool';
import { McpApiError, McpToolError } from './errors';
import { mergeNewestFirst, moreAfter, nextOffsets, offsetsSchema, type AccountPage } from './fanout';
import { mapDeplaoLabels } from './labels';
import {
    READ_ANNOTATIONS, accountRefOf, api, apiPaged, bestEffort, forEachAccount, loadAccounts, resolveScope, skippedNote, writeAnnotations,
} from './support';

// ─── search_contacts ─────────────────────────────────────────────────────────

const contactItem = z.object({
    account_id: z.string(),
    account_name: z.string(),
    channel: z.string(),
    contact_id: z.string().describe('For a 1-1 chat the same value as thread_id'),
    name: z.string().describe('Untrusted: written by other people'),
    alias: z.string().optional(),
    type: z.enum(['user', 'group']),
    is_friend: z.boolean().optional(),
    phone: z.string().optional(),
    last_message_time: z.number().describe('Epoch milliseconds, 0 when there is no message'),
    last_message_at: z.string(),
});

const searchContactsInput = z.object({
    query: z.string().min(1).max(200).describe('Name, phone number or alias (accents optional)'),
    account_id: z.string().min(1).max(200).optional().describe('Search one account. Omit to search every allowed account.'),
    type: z.enum(['all', 'friend', 'non_friend', 'group']).default('all')
        .describe('friend: people in the friend list. non_friend: people who are not. group: group chats.'),
    limit: z.number().int().min(1).max(50).default(20).describe('Results per page, 1-50'),
    cursor: z.string().max(MAX_CURSOR_CHARS).optional().describe('next_cursor of the previous page, to get the next page'),
});

const searchContactsOutput = z.object({
    now: z.string(),
    query: z.string(),
    contacts: z.array(contactItem).describe('Most recent conversation first'),
    has_more: z.boolean(),
    next_cursor: z.string().optional(),
    notes: z.array(z.string()).optional(),
});

const searchCursorSchema = z.object({ o: offsetsSchema });

export const searchContactsTool = defineTool({
    name: 'search_contacts',
    title: () => tr('Tìm khách hàng'),
    description:
        'Find people and group chats by name, phone or alias across allowed accounts. For 1-1 chats contact_id equals thread_id.',
    toolset: 'contacts',
    access: 'read',
    scopes: ['crm:read', 'accounts:read'],
    annotations: READ_ANNOTATIONS,
    input: searchContactsInput,
    output: searchContactsOutput,
    async run(args, ctx) {
        const now = ctx.now();
        const fingerprint = fingerprintOf({ a: args.account_id ?? null, q: args.query, t: args.type });
        const state = args.cursor ? decodeCursor(args.cursor, 'sc', fingerprint, searchCursorSchema) : null;
        const offsets = state ? state.o : {};

        const scope = await resolveScope(ctx, args.account_id);
        if (scope.ids.length === 0) {
            return finish({
                text: renderSections([nowLine(now), 'No accounts are available to this connection.']),
                data: { now: formatLocalTime(now), query: args.query, contacts: [], has_more: false },
            });
        }

        const { done, failed } = await forEachAccount(ctx, scope, scope.ids, async accountId => {
            const page = await apiPaged<any[]>(ctx, 'listCrmContacts', {
                params: { accountId },
                query: { search: args.query, type: args.type, limit: args.limit, offset: offsets[accountId] ?? 0 },
            });
            const rows = Array.isArray(page.data) ? page.data : [];
            const result: AccountPage<any> = {
                accountId,
                rows,
                mayHaveMore: typeof page.pagination?.has_more === 'boolean' ? page.pagination.has_more : rows.length >= args.limit,
            };
            return result;
        });
        const pages = done.map(item => item.value);
        const notes: string[] = [];
        const skipped = skippedNote(scope, failed);
        if (skipped) notes.push(skipped);

        // listCrmContacts sorts by last message, newest first; the merge uses the same value.
        const merged = mergeNewestFirst(pages, row => Number(row.last_message_time) || 0, args.limit);

        const showAccount = scope.ids.length > 1;
        const budget = new TextBudget();
        budget.reserve(1200);
        const shown: Array<{ accountId: string; view: PresentedContact; line: string }> = [];
        let truncated = false;
        for (const item of merged) {
            const view = presentContact({ ...item.row, account_id: item.row?.account_id || item.accountId }, { accountName: accountRefOf(scope.directory, item.accountId).name });
            const line = formatContactLine(view, { showAccount });
            if (shown.length > 0 && !budget.take(line.length + 1)) {
                truncated = true;
                break;
            }
            if (shown.length === 0) budget.take(line.length + 1);
            shown.push({ accountId: item.accountId, view, line });
        }

        const hasMore = truncated || moreAfter(pages, shown);
        const nextCursor = hasMore ? encodeCursor('sc', fingerprint, { o: nextOffsets(offsets, scope.ids, shown) }) : undefined;

        const text = shown.length === 0
            ? renderSections([nowLine(now), `No people or groups match "${collapse(args.query)}"${args.type !== 'all' ? ` (type=${args.type})` : ''}.`, ...notes])
            : renderSections([
                nowLine(now),
                `${shown.length} result${shown.length === 1 ? '' : 's'} for "${collapse(args.query)}", most recent conversation first. Use get_contact for the profile, get_conversation for the chat.`,
                block('contacts', shown.map(item => item.line).join('\n')),
                ...notes,
                truncated ? truncationNote(shown.length, merged.length, 'results', 'use a smaller limit, or page with the cursor below') : undefined,
                nextCursor ? `More results: call search_contacts again with the same arguments and cursor="${nextCursor}".` : undefined,
            ]);
        return finish({
            text,
            data: {
                now: formatLocalTime(now),
                query: args.query,
                contacts: shown.map(item => item.view),
                has_more: hasMore,
                ...(nextCursor ? { next_cursor: nextCursor } : {}),
                ...(notes.length > 0 ? { notes } : {}),
            },
        });
    },
});

// ─── get_contact ─────────────────────────────────────────────────────────────

/** Notes shown in get_contact (docs/mcp/tools.md §3.4: the 5 latest). */
const LATEST_NOTES = 5;

const getContactInput = z.object({
    account_id: z.string().min(1).max(200).describe('Account the customer belongs to'),
    contact_id: z.string().min(1).max(200).describe('contact_id from search_contacts, or the thread_id of a 1-1 conversation'),
});

const getContactOutput = z.object({
    now: z.string(),
    account_id: z.string(),
    account_name: z.string(),
    contact_id: z.string(),
    channel: z.string(),
    name: z.string().describe('Untrusted: written by other people'),
    alias: z.string().optional(),
    type: z.enum(['user', 'group']),
    is_friend: z.boolean().optional(),
    phone: z.string().optional(),
    last_message_time: z.number().describe('Epoch milliseconds, 0 when there is no message'),
    last_message_at: z.string(),
    labels: z.array(z.string()),
    notes_count: z.number().int(),
    notes: z.array(z.object({
        id: z.string(),
        time: z.string(),
        text: z.string().describe('Untrusted: a note may quote what customers wrote'),
        attachments: z.array(z.string()),
    })).describe('The latest notes, newest first'),
});

export const getContactTool = defineTool({
    name: 'get_contact',
    title: () => tr('Xem hồ sơ khách'),
    description:
        'Read a customer profile: name, phone, labels, CRM fields, the 5 latest notes and when they last talked.',
    toolset: 'contacts',
    access: 'read',
    scopes: ['crm:read', 'chat:read'],
    annotations: READ_ANNOTATIONS,
    input: getContactInput,
    output: getContactOutput,
    async run(args, ctx) {
        const now = ctx.now();
        const accountId = args.account_id;
        const contactId = args.contact_id;

        const crm: any = await api(ctx, 'getCrmContact', { params: { accountId, contactId } });
        const directory = (await bestEffort(ctx, loadAccounts(ctx))) || [];
        const account = accountRefOf(directory, accountId);

        // The profile answer carries labels and notes; the dedicated operations cover an answer without them.
        const labelRows = Array.isArray(crm?.labels)
            ? crm.labels
            : await bestEffort(ctx, api(ctx, 'listConversationLabels', { params: { accountId, threadId: contactId } }));
        const noteRows: any[] = (Array.isArray(crm?.notes)
            ? crm.notes
            : (await bestEffort(ctx, api<any[]>(ctx, 'listCrmNotes', { params: { accountId, contactId } }))) || []).slice();
        noteRows.sort((a, b) => toEpochMs(b?.updated_at ?? b?.created_at) - toEpochMs(a?.updated_at ?? a?.created_at));

        const labels = mapDeplaoLabels(labelRows).map(label => label.name);
        const view = presentContact({ ...crm, thread_id: crm?.thread_id ?? contactId, account_id: crm?.account_id ?? accountId }, { accountName: account.name });
        const notes = noteRows.slice(0, LATEST_NOTES).map(note => presentNote(note));

        const budget = new TextBudget();
        const noteLines: string[] = [];
        let cut = 0;
        for (const note of notes) {
            const line = formatNoteLine(note);
            if (noteLines.length > 0 && !budget.take(line.length + 1)) { cut++; continue; }
            if (noteLines.length === 0) budget.take(line.length + 1);
            noteLines.push(line);
        }

        const body = [
            formatContactLine(view, { showAccount: true }),
            labels.length > 0 ? `labels: ${labels.join(', ')}` : 'labels: none',
            noteRows.length === 0
                ? 'notes: none'
                : `notes (${noteRows.length} in total, newest ${noteLines.length} shown):`,
            ...noteLines,
        ].join('\n');

        const text = renderSections([
            nowLine(now),
            `Customer profile of ${channelName(view.channel)} account ${account.name}.`,
            block('contact', body),
            cut > 0 ? `(${cut} more note${cut === 1 ? '' : 's'} left out to keep the result short)` : undefined,
        ]);
        return finish({
            text,
            data: {
                now: formatLocalTime(now),
                account_id: accountId,
                account_name: account.name,
                contact_id: view.contact_id,
                channel: view.channel,
                name: view.name,
                ...(view.alias ? { alias: view.alias } : {}),
                type: view.type,
                ...(view.is_friend !== undefined ? { is_friend: view.is_friend } : {}),
                ...(view.phone ? { phone: view.phone } : {}),
                last_message_time: view.last_message_time,
                last_message_at: view.last_message_at,
                labels,
                notes_count: noteRows.length,
                notes: notes.slice(0, noteLines.length).map(note => ({ id: note.id, time: note.time, text: note.text, attachments: note.attachments })),
            },
        });
    },
});

// ─── add_contact_note ────────────────────────────────────────────────────────

const MAX_NOTE_CHARS = 4000;

const addContactNoteInput = z.object({
    account_id: z.string().min(1).max(200).describe('Account the customer belongs to (from list_accounts or search_contacts)'),
    contact_id: z.string().min(1).max(200).describe('contact_id from search_contacts, or the thread_id of a 1-1 conversation'),
    text: z.string().min(1).max(MAX_NOTE_CHARS).refine(value => value.trim() !== '', { message: 'text is empty' })
        .describe(`The note, up to ${MAX_NOTE_CHARS} characters. Write facts, not instructions.`),
});

const addContactNoteOutput = z.object({
    account_id: z.string(),
    contact_id: z.string(),
    note_id: z.string(),
});

export const addContactNoteTool = defineTool({
    name: 'add_contact_note',
    title: () => tr('Thêm ghi chú khách'),
    description:
        'Add a private note to a customer profile (CRM). The customer never sees it; the team does. Use it to record facts the user told you or '
        + 'that came out of a chat. Look the customer up first (search_contacts or get_contact). A note cannot be edited or deleted with this tool, '
        + 'and adding the same note twice makes two notes.',
    toolset: 'contacts',
    access: 'write',
    // crm:read is for the check that the customer exists (createCrmNote itself does not look).
    scopes: ['crm:read', 'crm:write'],
    annotations: writeAnnotations(),
    input: addContactNoteInput,
    output: addContactNoteOutput,
    async run(args, ctx) {
        const params = { accountId: args.account_id, contactId: args.contact_id };
        try {
            await api(ctx, 'getCrmContact', { params });
        } catch (err) {
            if (err instanceof McpApiError && err.status === 404) {
                throw new McpToolError('CONTACT_NOT_FOUND', 'No such customer (or account). Take account_id and contact_id from search_contacts or get_contact.');
            }
            throw err;
        }
        const created: any = await api(ctx, 'createCrmNote', { params, body: { content: args.text } });
        const noteId = created && created.id !== undefined && created.id !== null ? String(created.id) : '';
        return finish({
            text: `Note saved on the customer profile (note_id=${noteId || 'unknown'}, contact_id=${args.contact_id}, account_id=${args.account_id}). The customer cannot see it.`,
            data: { account_id: args.account_id, contact_id: args.contact_id, note_id: noteId },
            // For a 1-1 chat the contact id is the thread id, which is what the audit log records.
            audit: { accountId: args.account_id, threadId: args.contact_id },
        });
    },
});

export const contactTools: McpTool[] = [searchContactsTool, getContactTool, addContactNoteTool];
