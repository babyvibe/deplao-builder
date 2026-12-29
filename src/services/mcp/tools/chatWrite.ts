/**
 * chatWrite.ts: chat tools, write side (docs/mcp/tools.md §3.3).
 *
 *   draft_reply                 getConversation, getDraft, saveDraft
 *   send_message                getConversation, getMessage, uploads, getLibraryItem, then sendMessage (direct) or the approval service (ask)
 *   get_send_status             the approval service
 *   react_to_message            getConversation, listAccounts, addReaction
 *   mark_as_read                getConversation, markConversationRead
 *   update_conversation_labels  getConversation, listLabels, listZaloLabels, add/removeConversationLabel, assign/removeZaloLabel
 *
 * A tool never touches data itself: it calls API v1 operations. What an agent may do depends on the send mode of its
 * connection (draft: only draft_reply; ask: a person approves every send_message in Deplao; direct: sent at once), and
 * on the "chat_manage" switch for mark_as_read and update_conversation_labels. Visibility is the registry's job.
 */
import { z } from 'zod';
import { tr } from '../../../shared/i18n';
import { DEFAULT_TELEGRAM_REACTIONS, normalizeTelegramReaction } from '../../../shared/telegram/telegramReactions';
import { EMOJI_TO_REACTION } from '../../api/channels/ChannelActions';
import type { SendApprovalService } from '../approval/SendApprovalService';
import { SendApprovalError, type SendApprovalAttachment, type SendApprovalOutcome, type SendApprovalSendContext } from '../approval/types';
import type { ApiUploadResult, ApiUploadSource, McpRequestAuth } from '../contracts';
import { channelName, collapse, finish, formatLocalTime, neutralizeUntrusted, preview } from '../present';
import { defineTool, type McpTool, type McpToolContext } from './defineTool';
import { McpApiError, McpToolError, explainError } from './errors';
import { nativeImageResizer, type ImageResizer } from './imageResize';
import { deplaoLabelId, loadLabels, matchLabels, zaloLabelId, type AccountLabels } from './labels';
import { parseFileId } from './savedFiles';
import {
    APPROVAL_WAIT_CAP_MS, READ_ANNOTATIONS, accountRefOf, api, bestEffort, failureCode, loadAccounts, requireConversation, requireMessage,
    sharedApprovals, writeAnnotations,
} from './support';

// ─── Limits ──────────────────────────────────────────────────────────────────

const MAX_DRAFT_CHARS = 4000;
const MAX_SEND_CHARS = 10_000;
/** As many as the sendMessage operation takes, and as one Telegram album holds. */
const MAX_ATTACHMENTS = 10;
/** One attachment, decoded. The request itself is limited to 30 MB by the HTTP layer. */
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** A video of a quick reply: it is copied on this computer, nothing travels through the request. Library files have no limit here. */
const MAX_QUICK_REPLY_FILE_BYTES = 100 * 1024 * 1024;
/** The picture on the approval card. */
const PREVIEW_SIDE = 320;
const PREVIEW_QUALITY = 70;
const PREVIEW_MAX_CHARS = 500_000;
const PREVIEW_SOURCE_MAX_BYTES = 10 * 1024 * 1024;
const DRAFT_QUOTE_CHARS = 100;

// ─── Fields the tools share ──────────────────────────────────────────────────

const accountIdField = z.string().min(1).max(200)
    .describe('Account of the conversation (account_id from list_accounts or list_conversations)');
const threadIdField = z.string().min(1).max(200)
    .describe('Conversation id (thread_id from list_conversations or search_contacts). The conversation must already exist in Deplao.');

function nonBlank(value: string): boolean {
    return value.trim() !== '';
}

// ─── draft_reply ─────────────────────────────────────────────────────────────

const draftReplyInput = z.object({
    account_id: accountIdField,
    thread_id: threadIdField,
    text: z.string().min(1).max(MAX_DRAFT_CHARS).refine(nonBlank, { message: 'text is empty' })
        .describe(`The reply exactly as the person should send it, in the language of the customer. Plain text, up to ${MAX_DRAFT_CHARS} characters.`),
    replace: z.boolean().default(false)
        .describe('true overwrites text that is already in the message box. Default false: the call fails when the box holds other text.'),
});

const draftReplyOutput = z.object({
    status: z.enum(['saved', 'unchanged']).describe('unchanged: the box already held exactly this text'),
    account_id: z.string(),
    thread_id: z.string(),
    replaced: z.boolean().describe('true when an older draft was overwritten'),
});

export const draftReplyTool = defineTool({
    name: 'draft_reply',
    title: () => tr('Soạn nháp trả lời'),
    description:
        'Put a reply into the message box of a conversation as a draft. Nothing is sent: the person opens the chat, reads the draft, '
        + 'edits it and presses Send. An open chat shows the draft at once, but never over text the person is typing. Use this for every '
        + 'reply you write. Fails with DRAFT_EXISTS when the box already holds other text: ask the user, or call again with replace=true. '
        + 'The conversation must already exist in Deplao. In a comment conversation (type comment) the reply is public.',
    toolset: 'chat',
    access: 'draft',
    scopes: ['chat:read', 'chat:manage'],
    annotations: writeAnnotations({ idempotentHint: true }),
    input: draftReplyInput,
    output: draftReplyOutput,
    async run(args, ctx) {
        const accountId = args.account_id;
        const threadId = args.thread_id;
        await requireConversation(ctx, accountId, threadId, 'draft_reply');

        const params = { accountId, threadId };
        const existing: any = await api(ctx, 'getDraft', { params });
        const current = typeof existing?.content === 'string' ? existing.content : '';
        const hasDraft = nonBlank(current);

        if (hasDraft && current === args.text) {
            return finish({
                text: `The message box already holds exactly this draft (account_id=${accountId}, thread_id=${threadId}). Nothing to do: the person reviews it and presses Send.`,
                data: { status: 'unchanged' as const, account_id: accountId, thread_id: threadId, replaced: false },
            });
        }
        if (hasDraft && !args.replace) {
            const quote = preview(neutralizeUntrusted(current), DRAFT_QUOTE_CHARS);
            throw new McpToolError('DRAFT_EXISTS', `Draft box not empty: "${quote}". Ask the user, or call again with replace=true to overwrite it.`);
        }

        await api(ctx, 'saveDraft', { params, body: { content: args.text } });
        return finish({
            text: `Draft saved in the message box (account_id=${accountId}, thread_id=${threadId})${hasDraft ? ', replacing the earlier draft' : ''}. `
                + 'Nothing was sent: the person reads it, edits it and presses Send.',
            data: { status: 'saved' as const, account_id: accountId, thread_id: threadId, replaced: hasDraft },
        });
    },
});

// ─── send_message / get_send_status ──────────────────────────────────────────

const attachmentInput = z.object({
    file_id: z.string().min(1).max(400).optional()
        .describe('A file the shop already keeps in Deplao (library file or picture of a quick reply): the file_id from list_quick_replies.'),
    url: z.string().max(2048).optional()
        .describe('Public http(s) address of the file. Deplao downloads it. Private network addresses are refused.'),
    data_base64: z.string().optional()
        .describe('The file itself, base64 encoded. Inline data counts against the 30 MB request size, so prefer url for big files.'),
    filename: z.string().min(1).max(200).optional().describe('File name with extension. Required with data_base64.'),
    mime_type: z.string().max(100).optional().describe('For example image/jpeg. Optional: guessed from the file name.'),
})
    .refine(item => [item.file_id, item.url, item.data_base64].filter(Boolean).length === 1, { message: 'give exactly one of file_id, url or data_base64' })
    .refine(item => !item.data_base64 || !!item.filename, { message: 'filename is required with data_base64', path: ['filename'] });

const sendMessageInput = z.object({
    account_id: accountIdField,
    thread_id: threadIdField,
    text: z.string().max(MAX_SEND_CHARS).optional()
        .describe(`Message text, up to ${MAX_SEND_CHARS} characters, in the language of the customer. Optional when attachments are given.`),
    reply_to_message_id: z.string().min(1).max(200).optional()
        .describe('message_id (from get_conversation) of the message to answer as a reply. It must be in this conversation.'),
    attachments: z.array(attachmentInput).max(MAX_ATTACHMENTS).optional()
        .describe(`Up to ${MAX_ATTACHMENTS} files, sent before the text. Each is {file_id}, {url} or {data_base64, filename, mime_type}; a url or inline file can be up to 25 MB.`),
})
    .refine(input => nonBlank(input.text ?? '') || (input.attachments?.length ?? 0) > 0, { message: 'give text, attachments, or both', path: ['text'] });

const sendOutput = z.object({
    status: z.enum(['sent', 'declined', 'pending', 'expired'])
        .describe('sent: delivered (approved: true when the person approved it in Deplao first). declined: the person said no (read note). '
            + 'pending: still waiting, poll get_send_status. expired: nobody answered in time.'),
    approval_id: z.string().optional().describe('Pass to get_send_status while status is pending'),
    approved: z.boolean().optional().describe('true: the person approved this message in Deplao before it went out'),
    message_id: z.string().optional(),
    text: z.string().optional().describe('The text that went out, only when the person edited it before sending'),
    note: z.string().optional().describe('Why the person declined, when they said'),
    expires_at: z.string().optional().describe('Local time the approval request runs out (pending or expired)'),
});

const sendStatusOutput = z.object({
    status: z.enum(['pending', 'sent', 'declined', 'expired', 'failed']),
    approval_id: z.string(),
    approved: z.boolean().optional().describe('true: the person approved this message in Deplao before it went out'),
    message_id: z.string().optional(),
    text: z.string().optional().describe('The text that went out (sent)'),
    note: z.string().optional().describe('Why the person declined, when they said'),
    error: z.string().optional().describe('failed: the person approved but Deplao could not send it'),
    error_code: z.string().optional(),
    expires_at: z.string().optional().describe('Local time the request runs out (pending) or ran out (expired)'),
});

const getSendStatusInput = z.object({
    approval_id: z.string().min(1).max(100).describe('approval_id returned by send_message when its status was pending'),
});

/** Message id of the text the API sent, else of the last message that has one. */
function pickMessageId(res: any): string | null {
    const sent: any[] = Array.isArray(res?.sent) ? res.sent : [];
    const known = (item: any): boolean => item && item.msg_id !== undefined && item.msg_id !== null && item.msg_id !== '';
    const text = sent.find(item => item?.type === 'text' && known(item));
    const last = sent.slice().reverse().find(known);
    const picked = text || last;
    return picked ? String(picked.msg_id) : null;
}

/** One attachment as the sendMessage operation takes it: a file put in the upload store, or a file the library already has. */
type OutgoingFile = { upload_id: string } | { library_uuid: string };

interface SendRequest {
    accountId: string;
    threadId: string;
    threadType: 'user' | 'group';
    text: string;
    files: OutgoingFile[];
    replyTo?: string;
}

/** The one place a message is handed to sendMessage: after approval, or at once in direct mode. Returns the message id. */
async function sendNow(ctx: McpToolContext, req: SendRequest): Promise<string | null> {
    const body: Record<string, unknown> = { thread_type: req.threadType };
    if (req.text) body.text = req.text;
    if (req.files.length > 0) body.attachments = req.files;
    if (req.replyTo) body.quote_msg_id = req.replyTo;
    const res = await api(ctx, 'sendMessage', { params: { accountId: req.accountId, threadId: req.threadId }, body });
    return pickMessageId(res);
}

/** The reason a send failed, in a few English words (the API's own messages are in Vietnamese). */
export function shortReason(err: unknown, auth?: McpRequestAuth): string {
    const explained = explainError(err, auth);
    switch (explained.code) {
        case 'ACCOUNT_OFFLINE': return 'the account is offline in Deplao';
        case 'CHANNEL_UNSUPPORTED': return 'the channel does not support this kind of message';
        case 'NOT_FOUND': return 'the conversation, the quoted message or a file was not found';
        case 'UPSTREAM_ERROR': return 'the chat channel returned an error';
        case 'TIMEOUT': return 'the chat channel did not answer in time';
        case 'RATE_LIMITED': return 'the rate limit of this connection was reached';
        case 'FORBIDDEN_SCOPE':
        case 'FORBIDDEN_ACCOUNT': return 'this connection is not allowed to send there';
        case 'VALIDATION_ERROR': return 'the channel rejected the message';
        case 'PAYLOAD_TOO_LARGE': return 'a file is too large for the channel';
        default: {
            const first = explained.text.split(/(?<=[.!?])\s/)[0] || explained.text;
            return preview(first.replace(/[.!?]+$/, ''), 100);
        }
    }
}

/** A failed upload, explained to the agent. */
function uploadFailure(err: unknown, index: number, source: ApiUploadSource): unknown {
    if (err instanceof McpToolError) return err;
    const status = err instanceof McpApiError ? err.status : Number((err as any)?.status) || 0;
    const code = failureCode(err);
    const label = `Attachment ${index + 1}`;
    if ('quickReply' in source) {
        if (status === 404) return new McpToolError('FILE_NOT_FOUND', `${label}: this quick reply or its file is no longer in Deplao. Call list_quick_replies for the current ones.`);
        if (status === 413) return new McpToolError('ATTACHMENT_FAILED', `${label} is larger than 100 MB. The person can send it from Deplao.`);
        if (status === 415) return new McpToolError('ATTACHMENT_FAILED', `${label}: this file of the quick reply is not a picture or a video, so it was not sent.`);
        return err;
    }
    if (status === 413 || code === 'PAYLOAD_TOO_LARGE') {
        return new McpToolError('ATTACHMENT_FAILED', `${label} is larger than 25 MB. Send a smaller file.`);
    }
    if (status === 504 || code === 'TIMEOUT') {
        return new McpToolError('ATTACHMENT_FAILED', `${label}: downloading the url took too long. Try another address, or send the file as data_base64.`);
    }
    if ('url' in source && (code === 'VALIDATION_ERROR' || status === 400)) {
        return new McpToolError('ATTACHMENT_FAILED', `${label}: the url cannot be used. It must be a public http(s) address that returns a file; private network addresses are blocked.`);
    }
    if ('url' in source && (status === 502 || code === 'UPSTREAM_ERROR')) {
        return new McpToolError('ATTACHMENT_FAILED', `${label}: the server of the url did not return the file. Check the address.`);
    }
    return err;
}

/** An attachment argument as something the upload store takes, or a library file. Local checks only: nothing is downloaded or written here. */
function toSource(item: z.infer<typeof attachmentInput>, index: number): ApiUploadSource | { library: string } {
    const label = `Attachment ${index + 1}`;
    if (item.file_id) {
        const ref = parseFileId(item.file_id);
        if (!ref) throw new McpToolError('ATTACHMENT_INVALID', `${label}: unknown file_id. Use one exactly as list_quick_replies returned it.`);
        return ref;
    }
    if (item.url) {
        let parsed: URL | null = null;
        try { parsed = new URL(item.url); } catch { parsed = null; }
        if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
            throw new McpToolError('ATTACHMENT_INVALID', `${label}: url must be a full http or https address.`);
        }
        return { url: item.url };
    }

    let body = String(item.data_base64 ?? '').trim();
    // "data:image/png;base64," in front is common when an agent copies a data URL.
    const prefix = /^data:[^,]{0,200},/i.exec(body);
    if (prefix) body = body.slice(prefix[0].length);
    body = body.replace(/\s+/g, '');
    // base64 grows the file by a third: reject what cannot fit before decoding it.
    if (Math.floor((body.length * 3) / 4) - 4 > MAX_ATTACHMENT_BYTES) {
        throw new McpToolError('ATTACHMENT_TOO_LARGE', `${label} is larger than 25 MB. Send a smaller file, or pass a url instead.`);
    }
    const digits = body.replace(/=+$/, '');
    if (!digits || /[^A-Za-z0-9+/_-]/.test(digits) || body.length - digits.length > 2) {
        throw new McpToolError('ATTACHMENT_INVALID', `${label}: data_base64 is empty or is not valid base64.`);
    }
    const data = Buffer.from(digits, 'base64');
    if (data.length === 0) throw new McpToolError('ATTACHMENT_INVALID', `${label}: data_base64 holds no bytes.`);
    if (data.length > MAX_ATTACHMENT_BYTES) {
        throw new McpToolError('ATTACHMENT_TOO_LARGE', `${label} is larger than 25 MB. Send a smaller file, or pass a url instead.`);
    }
    return { data, filename: String(item.filename || 'file'), mime: String(item.mime_type || '') };
}

const PREVIEW_MIME = /^image\/(?:png|jpe?g|gif|webp)$/i;

/** A small picture for the approval card, or undefined when the file is not a picture or cannot be drawn. */
async function previewOf(resizer: ImageResizer, bytes: Buffer | undefined, mime: string): Promise<string | undefined> {
    if (!bytes || bytes.length === 0 || bytes.length > PREVIEW_SOURCE_MAX_BYTES || !PREVIEW_MIME.test(mime)) return undefined;
    try {
        const out = await resizer({ data: bytes, mimeType: mime.toLowerCase(), maxSide: PREVIEW_SIDE, quality: PREVIEW_QUALITY });
        if (!out || !out.data || out.data.length === 0) return undefined;
        const outMime = String(out.mimeType || '').toLowerCase();
        if (!PREVIEW_MIME.test(outMime)) return undefined;
        const url = `data:${outMime};base64,${out.data.toString('base64')}`;
        return url.length <= PREVIEW_MAX_CHARS ? url : undefined;
    } catch {
        // The card works without a picture.
        return undefined;
    }
}

interface PreparedFile {
    send: OutgoingFile;
    name: string;
    mime: string;
    size: number;
    previewDataUrl?: string;
}

/** The picture of a library file for the approval card: its thumbnail, else the file itself when it is small enough. */
async function libraryPreview(ctx: McpToolContext, uuid: string, resizer: ImageResizer): Promise<string | undefined> {
    const input = { params: { uuid }, binary: { maxBytes: PREVIEW_SOURCE_MAX_BYTES } };
    const draw = async (file: any): Promise<string | undefined> =>
        (file?.base64 ? previewOf(resizer, Buffer.from(String(file.base64), 'base64'), String(file.mime || '')) : undefined);
    return (await draw(await bestEffort(ctx, api(ctx, 'downloadLibraryThumb', input))))
        ?? (await draw(await bestEffort(ctx, api(ctx, 'downloadLibraryItem', input))));
}

/** A library file goes out by its id: Deplao already has it, so nothing is downloaded or copied here. */
async function prepareLibraryFile(ctx: McpToolContext, uuid: string, index: number, resizer: ImageResizer, withPreview: boolean): Promise<PreparedFile> {
    const label = `Attachment ${index + 1}`;
    let item: any;
    try {
        item = await api(ctx, 'getLibraryItem', { params: { uuid } });
    } catch (err) {
        if (err instanceof McpApiError && err.status === 404) {
            throw new McpToolError('FILE_NOT_FOUND', `${label}: this file is no longer in the media library. Call list_quick_replies for the current ones.`);
        }
        throw err;
    }
    if (item?.file_exists === false) {
        throw new McpToolError('FILE_NOT_FOUND', `${label}: the library still lists this file but it is gone from this computer. Tell the user to add it again.`);
    }
    const previewDataUrl = withPreview && item?.type === 'image' ? await libraryPreview(ctx, uuid, resizer) : undefined;
    return {
        send: { library_uuid: uuid },
        name: String(item?.name || 'file'),
        mime: String(item?.mime_type || ''),
        size: Number(item?.size) || 0,
        ...(previewDataUrl ? { previewDataUrl } : {}),
    };
}

async function prepareAll(ctx: McpToolContext, sources: Array<ApiUploadSource | { library: string }>, resizer: ImageResizer, withPreview: boolean): Promise<PreparedFile[]> {
    const out: PreparedFile[] = [];
    for (let index = 0; index < sources.length; index++) {
        const source = sources[index];
        if ('library' in source) {
            out.push(await prepareLibraryFile(ctx, source.library, index, resizer, withPreview));
            continue;
        }
        let result: ApiUploadResult;
        try {
            result = await ctx.api.upload(source, 'quickReply' in source ? MAX_QUICK_REPLY_FILE_BYTES : MAX_ATTACHMENT_BYTES);
        } catch (err) {
            if (ctx.signal.aborted) throw err;
            throw uploadFailure(err, index, source);
        }
        const bytes = 'data' in source ? source.data : result.content;
        const previewDataUrl = withPreview ? await previewOf(resizer, bytes, result.mime) : undefined;
        out.push({
            send: { upload_id: result.uploadId },
            name: result.name,
            mime: result.mime,
            size: result.size,
            ...(previewDataUrl ? { previewDataUrl } : {}),
        });
    }
    return out;
}

export interface ChatWriteOptions {
    /** The approval service of the app. Default: the shared instance (created on first use). Tests pass their own. */
    approvals?: () => SendApprovalService;
    /** Draws the small picture on the approval card. Default: Electron nativeImage. */
    resizer?: ImageResizer;
    /** Longest wait for the person, in ms. Default APPROVAL_WAIT_CAP_MS. */
    maxWaitMs?: number;
}

function asCode(code: string): string {
    return /^[A-Z][A-Z0-9_]{2,40}$/.test(code) ? code : 'SEND_FAILED';
}

function makeSendMessageTool(options: ChatWriteOptions): McpTool {
    const approvals = options.approvals ?? sharedApprovals;
    const resizer = options.resizer ?? nativeImageResizer;
    const maxWaitMs = options.maxWaitMs ?? APPROVAL_WAIT_CAP_MS;

    return defineTool({
        name: 'send_message',
        title: () => tr('Gửi tin nhắn'),
        description:
            'Send a message to an existing conversation as the account owner. Unless this connection may send directly, the person approves each '
            + 'message in Deplao first: the result says what happened. A declined result carries the note of the person: read it and do not send the '
            + 'same message again. Give text, up to 10 attachments, or both. An attachment is a file the shop already has (file_id from '
            + 'list_quick_replies), a public url, or data_base64 with filename. reply_to_message_id quotes a message. When the status is pending, '
            + 'call get_send_status with the approval_id and never send again. Other people see this message; in a '
            + 'comment conversation (type comment) everybody can read it.',
        toolset: 'chat',
        access: 'send',
        scopes: ['chat:send', 'media:write', 'media:read', 'chat:read'],
        annotations: writeAnnotations({ openWorldHint: true }),
        input: sendMessageInput,
        output: sendOutput,
        async run(args, ctx) {
            const accountId = args.account_id;
            const threadId = args.thread_id;
            const text = nonBlank(args.text ?? '') ? (args.text as string) : '';
            const direct = ctx.auth.connection.sendMode === 'direct';

            const conversation = await requireConversation(ctx, accountId, threadId, 'send_message');
            const threadType: 'user' | 'group' = conversation?.type === 'group' ? 'group' : 'user';
            if (args.reply_to_message_id) {
                await requireMessage(ctx, accountId, threadId, args.reply_to_message_id, 'reply_to_message_id');
            }
            const sources = (args.attachments ?? []).map((item, index) => toSource(item, index));
            const directory = (await bestEffort(ctx, loadAccounts(ctx))) || [];
            const account = accountRefOf(directory, accountId);

            const files = await prepareAll(ctx, sources, resizer, !direct);
            if (ctx.signal.aborted) throw new McpToolError('CANCELLED', 'The request was cancelled.');
            const request: SendRequest = {
                accountId, threadId, threadType, text, files: files.map(file => file.send), replyTo: args.reply_to_message_id,
            };

            if (direct) {
                const messageId = await sendNow(ctx, request);
                return finish({
                    text: messageId ? `Sent. message_id=${messageId}.` : 'Sent (the channel did not report a message_id).',
                    data: { status: 'sent' as const, ...(messageId ? { message_id: messageId } : {}) },
                    audit: { outcome: 'ok', messageId },
                });
            }

            const attachments: SendApprovalAttachment[] = files.map(file => ({
                name: file.name,
                mime: file.mime,
                size: file.size,
                ...(file.previewDataUrl ? { previewDataUrl: file.previewDataUrl } : {}),
                payload: file.send,
            }));
            const send = async (finalText: string, sendCtx: SendApprovalSendContext): Promise<{ messageId: string | null }> => {
                try {
                    return { messageId: await sendNow(ctx, { ...request, text: finalText, files: sendCtx.attachments as OutgoingFile[] }) };
                } catch (err) {
                    // The approval service shows this line to the agent: English, short, no API wording.
                    throw new Error(shortReason(err, ctx.auth));
                }
            };

            const cap = new AbortController();
            const timer = setTimeout(() => cap.abort(), maxWaitMs);
            if (typeof timer.unref === 'function') timer.unref();
            let outcome: SendApprovalOutcome;
            try {
                outcome = await approvals().request({
                    connection: ctx.auth.connection,
                    accountId,
                    threadId,
                    text,
                    attachments,
                    replyToMessageId: args.reply_to_message_id ?? null,
                    display: {
                        accountName: account.name,
                        channel: String(conversation?.channel || account.channel || ''),
                        threadName: String(conversation?.alias || conversation?.display_name || threadId),
                        threadAvatar: conversation?.avatar_url ? String(conversation.avatar_url) : null,
                        isGroup: threadType === 'group',
                        isPublic: conversation?.type === 'comment',
                    },
                    send,
                }, { signal: AbortSignal.any([ctx.signal, cap.signal]) });
            } catch (err) {
                // request() reports every normal outcome as a value; a throw is a bug and must not reach the registry as such.
                const known = err instanceof SendApprovalError;
                outcome = {
                    status: 'failed',
                    code: known ? err.code : 'SEND_FAILED',
                    error: 'Deplao could not queue the message for approval. Try again later or tell the user.',
                };
            } finally {
                clearTimeout(timer);
            }

            switch (outcome.status) {
                case 'sent': {
                    const edited = outcome.text !== text;
                    const where = outcome.messageId ? `message_id=${outcome.messageId}` : 'the channel gave no message_id';
                    return finish({
                        text: `Sent: the person approved it in Deplao (${where}).`
                            + (edited ? ` The person changed the text first. Text that went out: "${preview(outcome.text, 300)}"` : ''),
                        data: {
                            status: 'sent' as const,
                            approval_id: outcome.approvalId,
                            approved: true,
                            ...(outcome.messageId ? { message_id: outcome.messageId } : {}),
                            ...(edited ? { text: outcome.text } : {}),
                        },
                        audit: { outcome: 'approved', messageId: outcome.messageId },
                    });
                }
                case 'declined':
                    return finish({
                        text: 'The person declined this message in Deplao, so nothing was sent.'
                            + (outcome.note ? ` Their note: "${outcome.note}".` : ' They gave no reason.')
                            + ' Do not send it again unless the user asks you to.',
                        data: {
                            status: 'declined' as const,
                            approval_id: outcome.approvalId,
                            ...(outcome.note ? { note: outcome.note } : {}),
                        },
                        audit: { outcome: 'declined' },
                    });
                case 'pending':
                    return finish({
                        text: `Waiting for the person to approve this message in Deplao (approval_id=${outcome.approvalId}). The request runs out at `
                            + `${formatLocalTime(outcome.expiresAt)}. Call get_send_status with that approval_id to see the answer. Do not send the message again.`,
                        data: { status: 'pending' as const, approval_id: outcome.approvalId, expires_at: formatLocalTime(outcome.expiresAt) },
                        audit: { outcome: 'pending', approvalId: outcome.approvalId },
                    });
                case 'expired':
                    return finish({
                        text: `Nobody answered in time (the request ran out at ${formatLocalTime(outcome.expiresAt)}), so the message was not sent. `
                            + 'Ask the user before you try again.',
                        data: { status: 'expired' as const, approval_id: outcome.approvalId, expires_at: formatLocalTime(outcome.expiresAt) },
                        audit: { outcome: 'expired' },
                    });
                default:
                    // TOO_MANY_PENDING, INVALID_REQUEST, SEND_FAILED, SEND_TIMEOUT, CONNECTION_INVALID: the text is English guidance.
                    throw new McpToolError(asCode(outcome.code), outcome.error);
            }
        },
    });
}

function makeGetSendStatusTool(options: ChatWriteOptions): McpTool {
    const approvals = options.approvals ?? sharedApprovals;
    return defineTool({
        name: 'get_send_status',
        title: () => tr('Xem trạng thái gửi'),
        description:
            'Check a message that send_message left waiting for the person to approve. Pass the approval_id of that result. Returns pending, '
            + 'sent (with message_id), declined (with the note of the person), expired or failed. Sends nothing, so it is safe to repeat; '
            + 'wait a little between checks.',
        toolset: 'chat',
        access: 'send',
        scopes: ['chat:send'],
        annotations: READ_ANNOTATIONS,
        input: getSendStatusInput,
        output: sendStatusOutput,
        async run(args, ctx) {
            const view = approvals().get(args.approval_id, ctx.auth.connection.id);
            if (!view) throw new McpToolError('NOT_FOUND', 'Unknown approval_id for this connection (it may be older than one hour). Use the approval_id that send_message returned.');
            if (view.kind === 'workflow') throw new McpToolError('NOT_FOUND', 'This approval_id belongs to a workflow run, not a message. Use get_workflow_run_status for it.');
            const base = { approval_id: args.approval_id };
            switch (view.status) {
                case 'sent':
                    return finish({
                        text: `Sent: the person approved it in Deplao${view.messageId ? ` (message_id=${view.messageId})` : ''}.`
                            + (view.text ? ` Text that went out: "${preview(view.text, 300)}"` : ''),
                        data: {
                            status: 'sent' as const,
                            ...base,
                            approved: true,
                            ...(view.messageId ? { message_id: view.messageId } : {}),
                            ...(view.text ? { text: view.text } : {}),
                        },
                    });
                case 'declined':
                    return finish({
                        text: 'The person declined this message, so nothing was sent.'
                            + (view.note ? ` Their note: "${view.note}".` : ' They gave no reason.')
                            + ' Do not send it again unless the user asks you to.',
                        data: { status: 'declined' as const, ...base, ...(view.note ? { note: view.note } : {}) },
                    });
                case 'expired':
                    return finish({
                        text: `Nobody answered in time (ran out at ${formatLocalTime(view.expiresAt)}), so the message was not sent. Ask the user before you try again.`,
                        data: { status: 'expired' as const, ...base, expires_at: formatLocalTime(view.expiresAt) },
                    });
                case 'failed':
                    return finish({
                        text: `The message was not sent. ${view.error || 'Sending failed.'}`,
                        data: {
                            status: 'failed' as const,
                            ...base,
                            approved: true,
                            ...(view.error ? { error: view.error } : {}),
                            ...(view.code ? { error_code: view.code } : {}),
                        },
                    });
                default:
                    return finish({
                        text: `Still waiting for the person to approve it in Deplao. The request runs out at ${formatLocalTime(view.expiresAt)}. `
                            + 'Check again in a little while. Do not send the message again.',
                        data: { status: 'pending' as const, ...base, expires_at: formatLocalTime(view.expiresAt) },
                    });
            }
        },
    });
}

// ─── react_to_message ────────────────────────────────────────────────────────

const stripVariation = (emoji: string): string => emoji.replace(/\uFE0F/g, '');

/** Zalo reactions by emoji (without the variation selector), and the codes Zalo knows. Both come from the API's own table. */
function zaloReactions(): { byEmoji: Map<string, string>; codes: Set<string> } {
    const byEmoji = new Map<string, string>();
    for (const key of Object.keys(EMOJI_TO_REACTION)) byEmoji.set(stripVariation(key), key);
    return { byEmoji, codes: new Set(Object.values(EMOJI_TO_REACTION)) };
}

const TELEGRAM_CHANNELS: ReadonlySet<string> = new Set(['telegram_user', 'telegram_bot']);

/** The emoji to hand to addReaction. Zalo turns an unknown emoji into a heart without a word, so it is checked here. */
function reactionFor(channel: string, raw: string): string {
    const emoji = raw.trim();
    if (channel === 'zalo') {
        const { byEmoji, codes } = zaloReactions();
        const key = byEmoji.get(stripVariation(emoji));
        if (key) return key;
        if (codes.has(emoji)) return emoji;
        throw new McpToolError('INVALID_EMOJI', `Zalo does not accept that emoji. Use one of: ${Array.from(byEmoji.values()).join(' ')}`);
    }
    // Telegram takes exactly the strings of its list, without the variation selector.
    if (TELEGRAM_CHANNELS.has(channel)) return normalizeTelegramReaction(emoji);
    return emoji;
}

const telegramSample = (): string => DEFAULT_TELEGRAM_REACTIONS.slice(0, 12).join(' ');

const reactInput = z.object({
    account_id: accountIdField,
    thread_id: threadIdField,
    message_id: z.string().min(1).max(200).describe('message_id of the message to react to (from get_conversation or search_messages)'),
    emoji: z.string().min(1).max(32).describe('One emoji, for example a thumbs up or a heart. Zalo accepts a fixed set, Telegram the set its chat allows.'),
});

const reactOutput = z.object({
    account_id: z.string(),
    thread_id: z.string(),
    message_id: z.string(),
    emoji: z.string(),
    reacted: z.boolean(),
});

export const reactToMessageTool = defineTool({
    name: 'react_to_message',
    title: () => tr('Thả cảm xúc'),
    description:
        'React to a message with an emoji as the account owner. The other person sees the reaction. Zalo accepts a fixed set of emoji, Telegram '
        + 'the set its chat allows, Facebook, Facebook Pages, WhatsApp and Instagram any emoji; a refused emoji comes back with the ones that work. '
        + 'Needs the message_id from get_conversation.',
    toolset: 'chat',
    access: 'send',
    scopes: ['chat:send', 'chat:read'],
    annotations: writeAnnotations({ idempotentHint: true, openWorldHint: true }),
    input: reactInput,
    output: reactOutput,
    async run(args, ctx) {
        const accountId = args.account_id;
        const threadId = args.thread_id;
        const conversation = await requireConversation(ctx, accountId, threadId, 'react_to_message');
        const directory = (await bestEffort(ctx, loadAccounts(ctx))) || [];
        const channel = accountRefOf(directory, accountId).channel || String(conversation?.channel || '');
        const emoji = reactionFor(channel, args.emoji);

        try {
            await api(ctx, 'addReaction', { params: { accountId, threadId, msgId: args.message_id }, body: { emoji } });
        } catch (err) {
            if (err instanceof McpApiError && err.code === 'CHANNEL_UNSUPPORTED') {
                throw new McpToolError('REACTION_NOT_SUPPORTED', `Reactions are not supported on ${channelName(channel)} in Deplao. Do not retry.`);
            }
            if (err instanceof McpApiError && TELEGRAM_CHANNELS.has(channel) && /REACTION|EMOJI/i.test(err.message)) {
                throw new McpToolError('INVALID_EMOJI', `Telegram refused that emoji here (a chat may allow only some). Try one of: ${telegramSample()}`);
            }
            throw err;
        }
        return finish({
            text: `Reacted with ${emoji} to message_id=${args.message_id} (account_id=${accountId}, thread_id=${threadId}).`,
            data: { account_id: accountId, thread_id: threadId, message_id: args.message_id, emoji, reacted: true },
        });
    },
});

// ─── mark_as_read ────────────────────────────────────────────────────────────

const markReadInput = z.object({
    account_id: accountIdField,
    thread_id: threadIdField,
});

const markReadOutput = z.object({
    account_id: z.string(),
    thread_id: z.string(),
    read: z.boolean(),
});

export const markAsReadTool = defineTool({
    name: 'mark_as_read',
    title: () => tr('Đánh dấu đã đọc'),
    description:
        'Mark a conversation as read in Deplao and tell the chat channel that the messages were seen. The other person may see the seen mark. '
        + 'Use it after the user has dealt with a chat, not while you only read it.',
    toolset: 'chat',
    access: 'chat_manage',
    scopes: ['chat:manage', 'chat:read'],
    annotations: writeAnnotations({ idempotentHint: true, openWorldHint: true }),
    input: markReadInput,
    output: markReadOutput,
    async run(args, ctx) {
        await requireConversation(ctx, args.account_id, args.thread_id, 'mark_as_read');
        await api(ctx, 'markConversationRead', { params: { accountId: args.account_id, threadId: args.thread_id } });
        return finish({
            text: `Marked as read (account_id=${args.account_id}, thread_id=${args.thread_id}). The channel was told the messages were seen, so the other person may see the seen mark.`,
            data: { account_id: args.account_id, thread_id: args.thread_id, read: true },
        });
    },
});

// ─── update_conversation_labels ──────────────────────────────────────────────

const MAX_LABELS_PER_SIDE = 10;

const labelRefList = (what: string) => z.array(z.string().min(1).max(100)).max(MAX_LABELS_PER_SIDE).default([])
    .describe(`Labels to ${what}: ids from list_labels ("12" for a Deplao label, "zalo:5" for a Zalo label) or exact label names. Up to ${MAX_LABELS_PER_SIDE}.`);

const labelsInput = z.object({
    account_id: accountIdField,
    thread_id: threadIdField,
    add: labelRefList('put on the conversation'),
    remove: labelRefList('take off the conversation'),
})
    .refine(input => input.add.length + input.remove.length > 0, { message: 'give at least one label in add or remove', path: ['add'] });

const labelItem = z.object({ id: z.string(), name: z.string() });

const labelsOutput = z.object({
    account_id: z.string(),
    thread_id: z.string(),
    added: z.array(labelItem),
    removed: z.array(labelItem),
    unchanged: z.array(labelItem).describe('Labels that were already as asked (Zalo only reports this)'),
});

interface LabelTarget {
    kind: 'deplao' | 'zalo';
    id: number;
    /** "12" or "zalo:5", as list_labels shows it. */
    ref: string;
    name: string;
}

/** `12 VIP, 13 Paid, zalo:5 Delivery`, cut to `max` characters. */
function knownLabels(labels: AccountLabels, max: number): string {
    const parts = [
        ...labels.deplao.map(label => `${deplaoLabelId(label)} ${preview(label.name, 24)}`),
        ...labels.zalo.map(label => `${zaloLabelId(label)} ${preview(label.name, 24)}`),
    ];
    if (parts.length === 0) return 'none';
    let out = '';
    for (const part of parts) {
        const next = out ? `${out}, ${part}` : part;
        if (next.length > max) return `${out}${out ? ', ' : ''}...`;
        out = next;
    }
    return out;
}

function resolveLabel(query: string, labels: AccountLabels): LabelTarget {
    const matches = matchLabels(query, labels.deplao, labels.zalo);
    const found: LabelTarget[] = [
        ...matches.deplao.map(label => ({ kind: 'deplao' as const, id: label.id, ref: deplaoLabelId(label), name: label.name })),
        ...matches.zalo.map(label => ({ kind: 'zalo' as const, id: label.id, ref: zaloLabelId(label), name: label.name })),
    ];
    if (found.length === 1) return found[0];
    const shown = preview(collapse(query), 40);
    if (found.length === 0) {
        throw new McpToolError(
            'LABEL_NOT_FOUND',
            `No label "${shown}" in this account. Known: ${knownLabels(labels, 90)}.${labels.zaloNote ? ` ${labels.zaloNote}` : ''} Use ids or exact names from list_labels.`,
        );
    }
    const list = found.map(label => `${label.ref} (${label.kind === 'zalo' ? 'Zalo' : 'Deplao'})`).join(', ');
    throw new McpToolError('LABEL_AMBIGUOUS', `"${shown}" matches several labels: ${list}. Use the id instead.`);
}

async function applyLabel(
    ctx: McpToolContext,
    accountId: string,
    threadId: string,
    target: LabelTarget,
    action: 'add' | 'remove',
): Promise<'changed' | 'unchanged'> {
    const params = { accountId, threadId, labelId: target.id };
    if (target.kind === 'deplao') {
        await api(ctx, action === 'add' ? 'addConversationLabel' : 'removeConversationLabel', { params });
        return 'changed';
    }
    const res: any = await api(ctx, action === 'add' ? 'assignZaloLabel' : 'removeZaloLabel', { params });
    return res && res.changed === false ? 'unchanged' : 'changed';
}

const describeLabels = (items: readonly LabelTarget[]): string => items.map(item => `${preview(item.name, 40)} (${item.ref})`).join(', ');

export const updateConversationLabelsTool = defineTool({
    name: 'update_conversation_labels',
    title: () => tr('Gắn nhãn hội thoại'),
    description:
        'Add or remove labels on one conversation. Give label ids from list_labels (12 for a Deplao label, zalo:5 for a Zalo label) or exact '
        + 'label names; a name that matches several labels is refused. Deplao labels stay in Deplao. Zalo labels are written to the Zalo account '
        + 'of the owner and show on the phone; a Zalo conversation holds one Zalo label, so adding one replaces the old one. Customers never see labels.',
    toolset: 'chat',
    access: 'chat_manage',
    scopes: ['chat:read', 'chat:manage'],
    // openWorld: Zalo labels are stored on the Zalo server, so this call can leave Deplao.
    annotations: writeAnnotations({ idempotentHint: true, openWorldHint: true }),
    input: labelsInput,
    output: labelsOutput,
    async run(args, ctx) {
        const accountId = args.account_id;
        const threadId = args.thread_id;
        const conversation = await requireConversation(ctx, accountId, threadId, 'update_conversation_labels');
        const labels = await loadLabels(ctx, accountId, String(conversation?.channel || '') === 'zalo');

        const additions = args.add.map(query => resolveLabel(query, labels));
        const removals = args.remove.map(query => resolveLabel(query, labels));
        const removalRefs = new Set(removals.map(label => label.ref));
        const clash = additions.find(label => removalRefs.has(label.ref));
        if (clash) {
            throw new McpToolError('LABEL_CONFLICT', `${preview(clash.name, 40)} (${clash.ref}) is in both add and remove. Choose one.`);
        }
        if (additions.filter(label => label.kind === 'zalo').length > 1) {
            throw new McpToolError('TOO_MANY_ZALO_LABELS', 'A conversation holds one Zalo label, so add at most one Zalo label per call.');
        }

        // Removals first: a Zalo label that is swapped must leave before the new one arrives.
        const steps: Array<{ target: LabelTarget; action: 'add' | 'remove' }> = [
            ...removals.map(target => ({ target, action: 'remove' as const })),
            ...additions.map(target => ({ target, action: 'add' as const })),
        ];
        const added: LabelTarget[] = [];
        const removed: LabelTarget[] = [];
        const unchanged: LabelTarget[] = [];
        const done: string[] = [];
        for (const step of steps) {
            try {
                const result = await applyLabel(ctx, accountId, threadId, step.target, step.action);
                if (result === 'unchanged') unchanged.push(step.target);
                else (step.action === 'add' ? added : removed).push(step.target);
                done.push(`${step.action === 'add' ? '+' : '-'}${step.target.ref}`);
            } catch (err) {
                if (ctx.signal.aborted || done.length === 0) throw err;
                throw new McpToolError(
                    'LABELS_PARTLY_UPDATED',
                    `Stopped at ${step.target.ref} (${failureCode(err)}) after ${done.join(' ')}. Read the labels with get_conversation, then retry the rest.`,
                );
            }
        }

        const lines = [
            `Labels updated (account_id=${accountId}, thread_id=${threadId}).`,
            added.length > 0 ? `Added: ${describeLabels(added)}.` : undefined,
            removed.length > 0 ? `Removed: ${describeLabels(removed)}.` : undefined,
            unchanged.length > 0 ? `Already as asked: ${describeLabels(unchanged)}.` : undefined,
            [...added, ...removed].some(label => label.kind === 'zalo') ? 'Zalo labels are also written to the Zalo account of the owner.' : undefined,
        ].filter(Boolean);
        const item = (label: LabelTarget) => ({ id: label.ref, name: label.name });
        return finish({
            text: lines.join('\n'),
            data: { account_id: accountId, thread_id: threadId, added: added.map(item), removed: removed.map(item), unchanged: unchanged.map(item) },
        });
    },
});

// ─── The list ────────────────────────────────────────────────────────────────

/** The chat write tools. Tests pass their own approval service and picture resizer. */
export function makeChatWriteTools(options: ChatWriteOptions = {}): McpTool[] {
    return [
        draftReplyTool,
        makeSendMessageTool(options),
        makeGetSendStatusTool(options),
        reactToMessageTool,
        markAsReadTool,
        updateConversationLabelsTool,
    ];
}

export const chatWriteTools: McpTool[] = makeChatWriteTools();
