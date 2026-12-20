/**
 * campaigns.ts: create_campaign and add_campaign_recipients (docs/mcp/tools.md §3.4).
 *
 *   create_campaign          listAccounts (the sending account), listLabels | getConversation (the recipients exist), createCampaign
 *                            (always a draft), then addCampaignContactsFromLabel | addCampaignContactsFromGroup | addCampaignContacts
 *   add_campaign_recipients  listAccounts, getCampaign (a draft of that account), getConversation (the chats exist), addCampaignContacts
 *
 * Both need the "campaign drafts" switch of the contacts toolset (access "create", tools/registry.ts). The campaign is saved as a
 * draft and sends nothing: the person checks it and starts it in Deplao (CRM, Chiến dịch). No MCP tool starts a campaign, and
 * the API scope that would (campaigns:run) is never given to an AI connection (auth/scopes.ts). add_campaign_recipients only
 * touches a draft, so nothing it adds goes out before the person has looked at it.
 *
 * A recipient list (one row per person, such as the lines of a spreadsheet) may give each person an own message: it replaces the
 * campaign message for that person only (shared/crm/campaignRecipientMessage.ts). The pace stays the campaign's (gap between
 * recipients, daily limit, auto-stop). A row is a chat or, on channels that look numbers up when sending (Zalo, WhatsApp), a
 * phone number. The recipients are checked before anything is written, so a wrong label, id or number leaves no half-made
 * campaign behind.
 */
import { z } from 'zod';
import { CHANNEL_CONFIG, isKnownChannel } from '../../../configs/channels/channelConfig';
import { isValidCampaignPhone, normalizeCampaignPhone } from '../../../shared/crm/campaignPhones';
import { MAX_RECIPIENT_MESSAGE_CHARS } from '../../../shared/crm/campaignRecipientMessage';
import { tr } from '../../../shared/i18n';
import { channelName, collapse, finish, preview, renderSections, shortName } from '../present';
import { mapLimit } from './apiCaller';
import { defineTool, type McpToolContext } from './defineTool';
import { McpApiError, McpToolError, explainError } from './errors';
import { loadLabels, matchLabels, type DeplaoLabel } from './labels';
import { FANOUT, api, loadAccounts, requireConversation, writeAnnotations, type AccountRef } from './support';

const MAX_VERSIONS = 5;
const MAX_MESSAGE_CHARS = 4000;
const MAX_CONTACT_IDS = 200;
const MAX_RECIPIENTS = 200;
const MIN_DELAY_SECONDS = 30;

/** Campaign types that send no message: an own message would never be used there. */
const NO_MESSAGE_TYPES = new Set(['friend_request', 'invite_to_group']);

const nonBlank = (value: string): boolean => value.trim() !== '';
const text = (value: unknown): string => (typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value));
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/** One row of a recipient list: a chat or a phone number, with an optional name and own message (blank = none). */
const recipientRow = z.object({
    contact_id: z.string().min(1).max(200).refine(nonBlank, { message: 'contact_id is empty' }).optional()
        .describe('A chat of the account: contact_id from search_contacts or thread_id from list_conversations'),
    phone: z.string().min(1).max(30).refine(nonBlank, { message: 'phone is empty' }).optional()
        .describe('Or a phone number as text (Zalo and WhatsApp accounts): "0901234567", or with the country code "84901234567" for WhatsApp'),
    name: z.string().max(200).optional()
        .describe('Name used for {name} and shown in the campaign. Default: the name Deplao knows'),
    message: z.string().max(MAX_RECIPIENT_MESSAGE_CHARS).optional()
        .describe('Own message of this person, sent instead of the campaign messages. Placeholders work here too'),
}).refine(row => (row.contact_id === undefined) !== (row.phone === undefined), { message: 'give either contact_id or phone' });

type RecipientRow = z.infer<typeof recipientRow>;

const recipientList = () => z.array(recipientRow).min(1).max(MAX_RECIPIENTS);

const createCampaignInput = z.object({
    account_id: z.string().min(1).max(200).describe('Account that sends it (from list_accounts)'),
    name: z.string().min(1).max(200).refine(nonBlank, { message: 'name is empty' }).describe('Campaign name shown in Deplao'),
    messages: z.array(z.string().min(1).max(MAX_MESSAGE_CHARS).refine(nonBlank, { message: 'a message is empty' })).min(1).max(MAX_VERSIONS)
        .describe('The message, in the language of the customers. With 2-5 versions each recipient gets one picked at random. '
            + 'Placeholders filled per recipient: {name}, {phone}, {gender}, {userId}. A recipient with an own message gets that instead'),
    label: z.string().min(1).max(200).optional()
        .describe('Send to every 1-1 chat that has this Deplao label: its name or id from list_labels'),
    group_id: z.string().min(1).max(200).optional()
        .describe('Send to the members of this group chat (its thread_id), as Deplao saved them'),
    contact_ids: z.array(z.string().min(1).max(200)).min(1).max(MAX_CONTACT_IDS).optional()
        .describe('Send to these chats: contact_id from search_contacts, or thread_id from list_conversations'),
    recipients: recipientList().optional().describe(
        `Send to this list, such as the rows of a spreadsheet: each row a chat or a phone number, with an optional own message. Up to ${MAX_RECIPIENTS} rows; `
            + 'add the rest with add_campaign_recipients',
    ),
    delay_seconds: z.number().int().min(MIN_DELAY_SECONDS).max(86_400).default(60)
        .describe(`Seconds between two recipients, ${MIN_DELAY_SECONDS}-86400`),
}).refine(args => [args.label, args.group_id, args.contact_ids, args.recipients].filter(value => value !== undefined).length === 1, {
    message: 'give exactly one of label, group_id, contact_ids or recipients',
    path: ['label'],
});

const createCampaignOutput = z.object({
    campaign_id: z.string(),
    account_id: z.string(),
    name: z.string(),
    status: z.literal('draft').describe('Always draft: it sends nothing until the person starts it in Deplao'),
    recipients_added: z.number().int(),
    own_messages: z.number().int().optional().describe('Recipients of the list that have their own message'),
    recipients_note: z.string().optional().describe('Why there are fewer recipients than expected, or none, and what happens to phone numbers'),
    message_versions: z.number().int(),
    delay_seconds: z.number().int(),
});

/** A recipient as the API takes it (addCampaignContacts). A "phone:<number>" id is looked up when the campaign sends. */
interface CampaignContact {
    contact_id: string;
    display_name?: string;
    phone?: string;
    avatar?: string;
    message?: string;
}

/** A checked recipient list: the rows to add, the repeated rows left out, and what the result has to explain. */
interface RecipientList {
    contacts: CampaignContact[];
    skipped: number;
    ownMessages: number;
    phones: number;
}

type Recipients =
    | { kind: 'label'; label: DeplaoLabel }
    | { kind: 'group'; groupId: string }
    | { kind: 'contacts'; contacts: CampaignContact[] }
    | { kind: 'list'; list: RecipientList };

/** The sending account, as this connection sees it. */
async function requireAccount(ctx: McpToolContext, accountId: string): Promise<AccountRef> {
    const accounts = await loadAccounts(ctx);
    const account = accounts.find(item => item.id === accountId);
    if (!account) throw new McpToolError('ACCOUNT_NOT_FOUND', 'This connection has no such account. Take account_id from list_accounts.');
    return account;
}

async function labelRecipients(ctx: McpToolContext, accountId: string, query: string): Promise<Recipients> {
    if (/^zalo:/i.test(query.trim())) {
        throw new McpToolError(
            'LABEL_NOT_SUPPORTED',
            'A Zalo label cannot be used here. Use a Deplao label, or list the chats of that label with list_conversations and pass contact_ids.',
        );
    }
    const { deplao } = await loadLabels(ctx, accountId, false);
    const found = matchLabels(query, deplao, []).deplao;
    if (found.length === 0) {
        throw new McpToolError('LABEL_NOT_FOUND', 'No Deplao label with that name or id on this account (Zalo labels do not count here). Take it from list_labels.');
    }
    if (found.length > 1) throw new McpToolError('LABEL_AMBIGUOUS', `${found.length} Deplao labels have that name. Pass the id from list_labels instead.`);
    return { kind: 'label', label: found[0] };
}

async function groupRecipients(ctx: McpToolContext, accountId: string, groupId: string): Promise<Recipients> {
    const conversation = await requireConversation(ctx, accountId, groupId, 'create_campaign');
    if (conversation?.type !== 'group') {
        throw new McpToolError('NOT_A_GROUP', 'group_id is not a group chat. Pass the thread_id of a group, or use contact_ids for people.');
    }
    return { kind: 'group', groupId };
}

/** The chats with these ids, each looked up once (null = not a chat of the account). */
async function loadChats(ctx: McpToolContext, accountId: string, ids: readonly string[]): Promise<any[]> {
    return mapLimit(ids, FANOUT, async threadId => {
        try {
            return await api(ctx, 'getConversation', { params: { accountId, threadId } });
        } catch (err) {
            if (err instanceof McpApiError && err.status === 404) return null;
            throw err;
        }
    });
}

/** A chat as a recipient, with the name, phone and picture Deplao knows (a name given by the agent wins). */
function chatContact(row: any, fallbackId: string, name = ''): CampaignContact {
    const displayName = name || shortName(row?.display_name || row?.alias);
    const phone = text(row?.phone).slice(0, 30);
    const avatar = text(row?.avatar_url);
    return {
        contact_id: text(row?.thread_id) || fallbackId,
        ...(displayName ? { display_name: displayName } : {}),
        ...(phone ? { phone } : {}),
        ...(avatar && avatar.length <= 1000 ? { avatar } : {}),
    };
}

async function contactRecipients(ctx: McpToolContext, accountId: string, ids: readonly string[]): Promise<Recipients> {
    const unique = Array.from(new Set(ids.map(id => id.trim()).filter(Boolean)));
    const rows = await loadChats(ctx, accountId, unique);
    const missing = unique.filter((_, index) => !rows[index]);
    if (missing.length > 0) {
        throw new McpToolError(
            'CONTACT_NOT_FOUND',
            `${missing.length} of contact_ids ${missing.length === 1 ? 'is' : 'are'} not a chat of this account, such as ${preview(missing[0], 40)}. `
                + 'Take them from search_contacts or list_conversations.',
        );
    }
    return { kind: 'contacts', contacts: rows.map((row, index) => chatContact(row, unique[index])) };
}

/** Whether recipients may be phone numbers on this account: the channel looks a number up when the campaign sends. */
function takesPhones(channel: string): boolean {
    return isKnownChannel(channel) && CHANNEL_CONFIG[channel].supportsCRMPhoneImport;
}

/**
 * Checks a recipient list and turns it into the rows of addCampaignContacts. Throws before anything is written: a phone number on
 * a channel that cannot look numbers up, a number that is not one, a chat that is not there. The same chat or number twice is one
 * recipient: the first row wins.
 */
async function listRecipients(ctx: McpToolContext, account: AccountRef, rows: readonly RecipientRow[]): Promise<RecipientList> {
    const firstPhone = rows.findIndex(row => row.phone !== undefined);
    if (firstPhone >= 0 && !takesPhones(account.channel)) {
        throw new McpToolError(
            'PHONE_NOT_SUPPORTED',
            `Give contact_id from search_contacts instead: ${channelName(account.channel)} accounts cannot send to a phone number (recipients[${firstPhone}]).`,
        );
    }
    const keys = rows.map((row, index) => {
        if (row.phone === undefined) return `id:${text(row.contact_id).trim()}`;
        const number = normalizeCampaignPhone(row.phone, account.channel);
        if (!isValidCampaignPhone(number, account.channel)) {
            throw new McpToolError(
                'INVALID_PHONE',
                account.channel === 'whatsapp'
                    ? `Fix or drop recipients[${index}]: "${preview(row.phone, 30)}" is not a WhatsApp number. Write it with the country code, such as 84901234567.`
                    : `Fix or drop recipients[${index}]: "${preview(row.phone, 30)}" is not a phone number. Write it like 0901234567.`,
            );
        }
        return `phone:${number}`;
    });

    const firstRowOf = new Map<string, number>();
    keys.forEach((key, index) => { if (!firstRowOf.has(key)) firstRowOf.set(key, index); });
    const kept = Array.from(firstRowOf.values());

    const chatRows = kept.filter(index => keys[index].startsWith('id:'));
    const chats = await loadChats(ctx, account.id, chatRows.map(index => keys[index].slice(3)));
    const missing = chatRows.filter((_, i) => !chats[i]);
    if (missing.length > 0) {
        throw new McpToolError(
            'CONTACT_NOT_FOUND',
            `Take contact_id from search_contacts or list_conversations: recipients[${missing[0]}] (${preview(rows[missing[0]].contact_id, 40)}) is not a chat of this account`
                + (missing.length === 1 ? '.' : missing.length === 2 ? ', nor is 1 other.' : `, nor are ${missing.length - 1} others.`),
        );
    }
    const chatOf = new Map(chatRows.map((index, i) => [index, chats[i]]));

    const contacts: CampaignContact[] = [];
    const seen = new Set<string>();
    let ownMessages = 0;
    let phones = 0;
    for (const index of kept) {
        const row = rows[index];
        const name = shortName(row.name);
        const message = text(row.message).trim();
        const contact: CampaignContact = row.phone !== undefined
            ? { contact_id: keys[index], phone: keys[index].slice(6), ...(name ? { display_name: name } : {}) }
            : chatContact(chatOf.get(index), keys[index].slice(3), name);
        // Two ids can be the same chat: it is still one recipient
        if (seen.has(contact.contact_id)) continue;
        seen.add(contact.contact_id);
        if (message) {
            contact.message = message;
            ownMessages++;
        }
        if (row.phone !== undefined) phones++;
        contacts.push(contact);
    }
    return { contacts, skipped: rows.length - contacts.length, ownMessages, phones };
}

/** What addCampaignContacts answered. An older Deplao answers without counts: then every row counts as added. */
function countsOf(res: any, rows: number): { added: number; updated: number; matched: number } {
    const counted = typeof res?.added === 'number';
    return {
        added: counted ? res.added : rows,
        updated: counted ? Number(res.updated) || 0 : 0,
        matched: counted ? Number(res.matched) || 0 : 0,
    };
}

/** Explains a list that did not all become new recipients, and what happens to phone numbers. */
function listNote(list: RecipientList, counts: { added: number; updated: number; matched: number }, channel: string): string | undefined {
    const parts: string[] = [];
    if (list.skipped > 0) parts.push(`${plural(list.skipped, 'repeated row')} left out: the first row of each person was kept.`);
    if (counts.updated > 0) parts.push(`${plural(counts.updated, 'recipient')} already in the draft got the new own message.`);
    const already = list.contacts.length - counts.added - counts.updated;
    if (already > 0) parts.push(`${already} ${already === 1 ? 'was' : 'were'} already in the campaign.`);
    if (list.phones > counts.matched) {
        parts.push(`Numbers that are not a chat in Deplao yet are looked up when the campaign sends: a number with no ${channelName(channel)} account fails, the rest go on.`);
    }
    return parts.length > 0 ? parts.join(' ') : undefined;
}

/** The template as the campaign editor saves it: one block per version, one picked at random for each recipient. */
function templateOf(messages: readonly string[]): string {
    return JSON.stringify({
        mode: 'random',
        blocks: messages.map((message, index) => ({ id: `mcp-${index + 1}`, text: message, images: [], videos: [], files: [] })),
    });
}

interface Added {
    added: number;
    note?: string;
    /** The API call failed: the draft exists without (some of) its recipients. */
    failed?: boolean;
}

/** Adds the recipients. Never throws: the campaign exists by now, so a failure is reported next to it. */
async function addRecipients(ctx: McpToolContext, account: AccountRef, campaignId: number, recipients: Recipients): Promise<Added> {
    const params = { accountId: account.id, campaignId };
    try {
        if (recipients.kind === 'label') {
            const res: any = await api(ctx, 'addCampaignContactsFromLabel', { params, body: { label_id: recipients.label.id, only_users: true } });
            const added = Number(res?.added) || 0;
            return added > 0 ? { added } : { added, note: 'The label has no 1-1 chats on this account, so nobody was added.' };
        }
        if (recipients.kind === 'group') {
            const res: any = await api(ctx, 'addCampaignContactsFromGroup', { params, body: { group_id: recipients.groupId } });
            const added = Number(res?.added) || 0;
            return added > 0
                ? { added }
                : { added, note: 'Deplao has no saved member list for this group yet: the person opens its members in Deplao, then adds them to the campaign.' };
        }
        if (recipients.kind === 'list') {
            const res: any = await api(ctx, 'addCampaignContacts', { params, body: { contacts: recipients.list.contacts } });
            const counts = countsOf(res, recipients.list.contacts.length);
            const note = listNote(recipients.list, counts, account.channel);
            return note ? { added: counts.added, note } : { added: counts.added };
        }
        const res: any = await api(ctx, 'addCampaignContacts', { params, body: { contacts: recipients.contacts } });
        return { added: Number(res?.added) || recipients.contacts.length };
    } catch (err) {
        if (ctx.signal.aborted) throw err;
        return { added: 0, failed: true, note: `The draft was saved but the recipients could not be added: ${explainError(err, ctx.auth).text}` };
    }
}

export const createCampaignTool = defineTool({
    name: 'create_campaign',
    title: () => tr('Tạo chiến dịch nháp'),
    description:
        'Create a draft message campaign in Deplao: one account sends a message to many chats, one by one with a pause. It is saved as a DRAFT '
        + 'and sends nothing: the person checks it and starts it in Deplao. Pick the recipients with exactly one of: label (a Deplao label from '
        + 'list_labels), group_id (members of a group chat), contact_ids (from search_contacts) or recipients (a list such as spreadsheet rows: '
        + 'chats or phone numbers, each with an optional own message). Give 2-5 message versions to vary the text. Each call makes a new draft; '
        + 'add more rows with add_campaign_recipients.',
    toolset: 'contacts',
    access: 'create',
    scopes: ['crm:read', 'crm:write', 'accounts:read', 'chat:read'],
    annotations: writeAnnotations(),
    input: createCampaignInput,
    output: createCampaignOutput,
    async run(args, ctx) {
        const account = await requireAccount(ctx, args.account_id);
        const recipients: Recipients = args.label !== undefined
            ? await labelRecipients(ctx, account.id, args.label)
            : args.group_id !== undefined
                ? await groupRecipients(ctx, account.id, args.group_id)
                : args.recipients !== undefined
                    ? { kind: 'list', list: await listRecipients(ctx, account, args.recipients) }
                    : await contactRecipients(ctx, account.id, args.contact_ids ?? []);

        const name = collapse(args.name);
        const created: any = await api(ctx, 'createCampaign', {
            params: { accountId: account.id },
            body: { name, campaign_type: 'message', template_message: templateOf(args.messages), delay_seconds: args.delay_seconds },
        });
        const campaignId = Number(created?.id);
        if (!Number.isFinite(campaignId) || campaignId <= 0) {
            throw new McpToolError('CAMPAIGN_NOT_CREATED', 'Deplao did not return the new campaign. Ask the user to check the campaigns in Deplao before trying again.');
        }
        const { added, note, failed } = await addRecipients(ctx, account, campaignId, recipients);

        const ownMessages = recipients.kind === 'list' ? recipients.list.ownMessages : undefined;
        const from = recipients.kind === 'label'
            ? ` from the label "${preview(recipients.label.name, 60)}"`
            : recipients.kind === 'group' ? ' from the group members' : '';
        const own = ownMessages ? ` (${ownMessages} with their own message)` : '';
        return finish({
            text: renderSections([
                `Draft campaign "${preview(name, 80)}" created on ${channelName(account.channel)} account ${preview(account.name, 60)} (campaign_id=${campaignId}) `
                    + `with ${plural(added, 'recipient')}${from}${own}, ${plural(args.messages.length, 'message version')}, `
                    + `${args.delay_seconds} s between recipients.`,
                'It sends nothing until the person checks it and starts it in Deplao (CRM, Chiến dịch). Tell the user that.',
                note,
            ]),
            data: {
                campaign_id: String(campaignId),
                account_id: account.id,
                name,
                status: 'draft' as const,
                recipients_added: added,
                ...(ownMessages !== undefined ? { own_messages: ownMessages } : {}),
                ...(note ? { recipients_note: note } : {}),
                message_versions: args.messages.length,
                delay_seconds: args.delay_seconds,
            },
            audit: failed
                ? { accountId: account.id, outcome: 'error' as const, errorCode: 'RECIPIENTS_NOT_ADDED' }
                : { accountId: account.id },
        });
    },
});

const addRecipientsInput = z.object({
    account_id: z.string().min(1).max(200).describe('Account of the campaign (from list_accounts)'),
    campaign_id: z.string().regex(/^[1-9]\d{0,15}$/, { message: 'campaign_id is a number such as 7' })
        .describe('The campaign_id create_campaign returned'),
    recipients: recipientList().describe(
        `Up to ${MAX_RECIPIENTS} more rows, such as the next lines of a spreadsheet: each a chat or a phone number, with an optional own message`,
    ),
});

const addRecipientsOutput = z.object({
    campaign_id: z.string(),
    account_id: z.string(),
    name: z.string(),
    status: z.literal('draft').describe('Still a draft: it sends nothing until the person starts it in Deplao'),
    recipients_added: z.number().int(),
    messages_replaced: z.number().int().describe('Recipients already in the draft, not sent yet, whose own message was replaced'),
    own_messages: z.number().int().describe('Rows of this call that have their own message'),
    total_recipients: z.number().int().describe('Recipients in the draft now'),
    recipients_note: z.string().optional().describe('Rows that were left out or already there, and what happens to phone numbers'),
});

/** A draft campaign of this account: the only kind this tool adds to, so nothing it adds is sent before the person looks. */
async function requireDraft(ctx: McpToolContext, accountId: string, campaignId: number): Promise<any> {
    let campaign: any;
    try {
        campaign = await api(ctx, 'getCampaign', { params: { accountId, campaignId } });
    } catch (err) {
        if (err instanceof McpApiError && err.status === 404) {
            throw new McpToolError('CAMPAIGN_NOT_FOUND', 'Use the campaign_id create_campaign returned: this account has no campaign with that id.');
        }
        throw err;
    }
    const status = text(campaign?.status);
    if (status !== 'draft') {
        throw new McpToolError(
            'CAMPAIGN_NOT_DRAFT',
            `Make a new draft with create_campaign, or ask the person to add them in Deplao: this campaign is ${preview(status || 'not a draft', 20)}, and only a draft takes recipients here.`,
        );
    }
    return campaign;
}

export const addCampaignRecipientsTool = defineTool({
    name: 'add_campaign_recipients',
    title: () => tr('Thêm người nhận vào chiến dịch nháp'),
    description:
        'Add recipients to a draft campaign, such as the next rows of a long spreadsheet after create_campaign: up to 200 per call. Each row '
        + 'is a chat (contact_id) or a phone number, with an optional own message sent instead of the campaign messages. A person already in '
        + 'the draft is not added twice; if not sent yet, a new own message replaces theirs. Only a DRAFT takes recipients here, and it still '
        + 'sends nothing until the person starts it in Deplao.',
    toolset: 'contacts',
    access: 'create',
    scopes: ['crm:read', 'crm:write', 'accounts:read', 'chat:read'],
    annotations: writeAnnotations({ idempotentHint: true }),
    input: addRecipientsInput,
    output: addRecipientsOutput,
    async run(args, ctx) {
        const account = await requireAccount(ctx, args.account_id);
        const campaignId = Number(args.campaign_id);
        const campaign = await requireDraft(ctx, account.id, campaignId);
        if (NO_MESSAGE_TYPES.has(text(campaign?.campaign_type)) && args.recipients.some(row => nonBlank(text(row.message)))) {
            throw new McpToolError(
                'MESSAGE_NOT_USED',
                'Drop message from the rows, or make a message campaign with create_campaign: this draft sends friend requests or group invites, not messages.',
            );
        }
        const list = await listRecipients(ctx, account, args.recipients);
        const res: any = await api(ctx, 'addCampaignContacts', { params: { accountId: account.id, campaignId }, body: { contacts: list.contacts } });
        const counts = countsOf(res, list.contacts.length);
        const note = listNote(list, counts, account.channel);
        const total = (Number(campaign?.total_contacts) || 0) + counts.added;
        const name = collapse(campaign?.name);
        const own = list.ownMessages ? ` (${list.ownMessages} with their own message)` : '';
        return finish({
            text: renderSections([
                `Added ${plural(counts.added, 'recipient')}${own} to the draft campaign "${preview(name, 80)}" (campaign_id=${campaignId}), which now has ${total}.`,
                'It still sends nothing until the person checks it and starts it in Deplao (CRM, Chiến dịch).',
                note,
            ]),
            data: {
                campaign_id: String(campaignId),
                account_id: account.id,
                name,
                status: 'draft' as const,
                recipients_added: counts.added,
                messages_replaced: counts.updated,
                own_messages: list.ownMessages,
                total_recipients: total,
                ...(note ? { recipients_note: note } : {}),
            },
            audit: { accountId: account.id },
        });
    },
});

export const campaignTools = [createCampaignTool, addCampaignRecipientsTool];
