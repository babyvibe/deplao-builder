/**
 * ChannelActions: per-channel chat action flows, MIRRORING what the UI does
 * (src/ui/components/chat/window/, src/ui/lib/chat/forward/forwardSend.ts, MessageInput.tsx, src/ui/lib/channels/adapters/*).
 *
 * Only calls IPC channels through ctx.call (ctx.ipc when a refusal still has to be read), never the service / DB directly.
 * When the UI changes its flow, update this file too (the test chatAdapters.test.ts locks the channel names + parameters).
 */
import { unwrapIpcResult } from '../IpcInvoker';
import { AccountInfo, ApiContext, ApiError } from '../types';
import { CALL_ANSWERED_ACTION, CALL_MISSED_ACTION } from '../../../shared/chat/callCard';
import { botMessageWords } from '../../../shared/telegram/botMediaLabel';
import { tr } from '../../../shared/i18n';
import { isBuiltInActionChannel, registeredChannelAction, type ChannelActionFn, type ChannelActionName } from './registry';

export type ThreadType = 'user' | 'group';

export const CHANNELS = {
    ZALO: 'zalo',
    FACEBOOK: 'facebook',
    TELEGRAM_USER: 'telegram_user',
    TELEGRAM_BOT: 'telegram_bot',
} as const;

export function threadTypeNum(t: ThreadType | number | undefined | null): 0 | 1 {
    if (t === 'group' || t === 1) return 1;
    return 0;
}

export function threadTypeName(n: any): ThreadType {
    return Number(n) === 1 ? 'group' : 'user';
}

/**
 * Zalo IPC needs `auth` exactly as the UI passes it (buildZaloAuth): cookies + imei + userAgent + accountId.
 * Obtained through ctx.zaloAuth (cookies only live inside the process). Do not use an empty auth: some handlers
 * (e.g. zalo:getLabels) have no fallback by accountId and may pick the wrong account.
 */
export function zaloAuth(ctx: ApiContext, accountId: string): Promise<Record<string, string>> {
    return ctx.zaloAuth(accountId);
}

/**
 * Blocked before reaching IPC: the account must be online. For Zalo, zaloIpc has a fallback
 * "use the only connection" when the account does not match, so the check must happen here so that
 * a message is not sent from the wrong account.
 */
export function requireOnline(acc: AccountInfo): void {
    if (!acc.online) {
        throw new ApiError(409, 'ACCOUNT_OFFLINE', `Tài khoản ${acc.id} (${acc.channel}) chưa kết nối`);
    }
}

export function unsupported(acc: AccountInfo, action: string): never {
    throw new ApiError(422, 'CHANNEL_UNSUPPORTED', tr('Kênh {{channel}} không hỗ trợ {{action}}', { channel: acc.channel, action }));
}

/**
 * Registered module of a non built-in channel (WhatsApp, Instagram…, see ./registry.ts). Built-in channels → undefined
 * (the flow of this file runs). A non built-in channel without this action → CHANNEL_UNSUPPORTED, never the Zalo flow.
 */
function channelModuleAction<K extends ChannelActionName>(acc: AccountInfo, name: K, label: string, optional = false): ChannelActionFn<K> | undefined {
    if (isBuiltInActionChannel(acc.channel)) return undefined;
    const fn = registeredChannelAction(acc.channel, name);
    if (!fn && !optional) unsupported(acc, label);
    return fn;
}

/**
 * Forum topic of a send (`topic_id`). Only Telegram has topics; other channels ignore the value. The General topic (id 1) is the
 * group's main timeline and goes out like an ordinary message, as in the composer (isTelegramForumGeneral).
 */
export function telegramTopicId(acc: AccountInfo, topicId: unknown): string | undefined {
    if (acc.channel !== CHANNELS.TELEGRAM_USER && acc.channel !== CHANNELS.TELEGRAM_BOT) return undefined;
    const id = topicId === undefined || topicId === null ? '' : String(topicId).trim();
    if (!id) return undefined;
    if (!/^\d{1,12}$/.test(id)) throw new ApiError(400, 'VALIDATION_ERROR', tr('topic_id của Telegram là số'));
    return id === '1' ? undefined : id;
}

/**
 * reply_parameters of a Telegram bot send. The quoted row may be a bare `{ msg_id }` reference to a group message only the
 * owner's user account stored (see quotedMessage in routes/chat.ts): supergroup message ids are the same for every member.
 */
function botReplyTo(quoteRow: any): { replyToMessageId?: string } {
    const id = quoteRow ? String(quoteRow.msg_id ?? '').replace(/^tg_/, '') : '';
    return /^\d{1,12}$/.test(id) ? { replyToMessageId: id } : {};
}

/** Copy of buildQuotePayload (MessageInput.tsx): a Zalo quote needs the original message object. */
export function buildQuotePayload(msg: any): string | null {
    if (!msg) return null;
    let content = msg.content || '';
    if (content && typeof content === 'string' && content.trim().startsWith('{')) {
        try { content = JSON.parse(content); } catch { /* keep the string */ }
    }
    return JSON.stringify({
        content,
        msgType: msg.msg_type || 'webchat',
        propertyExt: msg.property_ext ?? undefined,
        uidFrom: msg.sender_id || '',
        msgId: String(msg.msg_id || ''),
        cliMsgId: String(msg.cli_msg_id || msg.msg_id || ''),
        ts: String(msg.timestamp || Date.now()),
        ttl: 0,
    });
}

export interface Mention {
    user_id: string;
    offset: number;
    length: number;
}

function toUidMentions(mentions?: Mention[]): Array<{ uid: string; pos: number; len: number }> | undefined {
    if (!mentions || mentions.length === 0) return undefined;
    return mentions.map(m => ({ uid: String(m.user_id), pos: Number(m.offset) || 0, len: Number(m.length) || 0 }));
}

/** Gets the msgId from the send result (mirrors the UI's extractMsgIdFromResponse). */
export function extractSentId(res: any): { msg_id: string | null; cli_msg_id: string | null } {
    const r = res?.response ?? res;
    const msgId = r?.message?.msgId ?? r?.msgId ?? r?.messageId ?? res?.messageId ?? res?.msgId
        ?? (Array.isArray(r?.attachment) ? r.attachment[0]?.msgId : undefined) ?? null;
    const cli = r?.message?.cliMsgId ?? r?.cliMsgId ?? null;
    return { msg_id: msgId !== null && msgId !== undefined ? String(msgId) : null, cli_msg_id: cli !== null && cli !== undefined ? String(cli) : null };
}

/** Every message id of a send result: an album or a batch goes out as several messages. */
export function sentMessageIds(res: any): string[] {
    const r = res?.response ?? res;
    const ids: unknown[] = [
        extractSentId(res).msg_id,
        ...(Array.isArray(res?.messageIds) ? res.messageIds : []),
        ...(Array.isArray(r?.attachment) ? r.attachment.map((a: any) => a?.msgId) : []),
    ];
    return [...new Set(ids.filter(id => id !== null && id !== undefined && id !== '').map(String))];
}

/**
 * Keeps the agent's name on what an AI agent (MCP) just sent: "AI gửi" in the chat, `sent_by_agent` here. Other callers: nothing.
 * The message is already out, so a failure here never fails the send.
 */
export async function markSentByAgent(ctx: ApiContext, acc: AccountInfo, threadId: string, res: any): Promise<void> {
    if (ctx.principal.kind !== 'mcp') return;
    const msgIds = sentMessageIds(res);
    if (msgIds.length === 0) return;
    try {
        await ctx.call('db:markMessagesSentByAgent', { zaloId: acc.id, threadId, msgIds, agent: ctx.principal.name });
    } catch {
        // Secondary
    }
}

// ─── Send ─────────────────────────────────────────────────────────────────────

export interface SendTextInput {
    threadId: string;
    threadType: ThreadType;
    text: string;
    quoteRow?: any;
    mentions?: Mention[];
    /** Telegram forum topic (see telegramTopicId); other channels ignore it. */
    topicId?: string;
}

export async function sendText(ctx: ApiContext, acc: AccountInfo, input: SendTextInput): Promise<any> {
    requireOnline(acc);
    const own = channelModuleAction(acc, 'sendText', 'gửi tin nhắn');
    if (own) return own(ctx, acc, input);
    const quote = input.quoteRow ? buildQuotePayload(input.quoteRow) : null;
    switch (acc.channel) {
        case CHANNELS.ZALO:
            return ctx.call('zalo:sendMessage', {
                auth: await zaloAuth(ctx, acc.id),
                threadId: input.threadId,
                type: threadTypeNum(input.threadType),
                message: input.text,
                ...(quote ? { quote } : {}),
                ...(input.mentions?.length ? { mentions: toUidMentions(input.mentions) } : {}),
            });
        case CHANNELS.FACEBOOK: {
            const replyToMessageId = input.quoteRow ? String(input.quoteRow.msg_id) : undefined;
            return ctx.call('fb:sendMessage', {
                accountId: acc.id,
                threadId: input.threadId,
                body: input.text,
                options: {
                    typeChat: input.threadType === 'group' ? null : 'user',
                    ...(replyToMessageId ? { replyToMessageId } : {}),
                },
            });
        }
        case CHANNELS.TELEGRAM_USER:
            // A forum topic goes through the composer's topic path: a plain send would land in General
            if (input.topicId) {
                return ctx.call('telegramUser:sendTopicMessage', {
                    accountId: acc.id,
                    chatId: input.threadId,
                    topicRootMessageId: input.topicId,
                    text: input.text,
                    mentions: toUidMentions(input.mentions),
                    replyToMsgId: input.quoteRow ? String(input.quoteRow.msg_id).replace(/^tg_/, '') : undefined,
                });
            }
            return ctx.call('telegramUser:sendMessage', {
                accountId: acc.id,
                chatId: input.threadId,
                text: input.text,
                mentions: toUidMentions(input.mentions),
                replyToMsgId: input.quoteRow ? String(input.quoteRow.msg_id).replace(/^tg_/, '') : undefined,
            });
        case CHANNELS.TELEGRAM_BOT:
            return ctx.call('telegram:sendMessage', {
                accountId: acc.id,
                chatId: input.threadId,
                text: input.text,
                mentions: toUidMentions(input.mentions),
                ...(input.topicId ? { messageThreadId: input.topicId } : {}),
                ...botReplyTo(input.quoteRow),
            });
        default:
            return unsupported(acc, 'gửi tin nhắn');
    }
}

export type FileKind = 'image' | 'video' | 'audio' | 'file';

export interface SendFileInput {
    threadId: string;
    threadType: ThreadType;
    /** Absolute path created by the server (upload / library): never accepts a path from the client. */
    filePath: string;
    kind: FileKind;
    caption?: string;
    quoteRow?: any;
    /** Telegram forum topic (see telegramTopicId); other channels ignore it. */
    topicId?: string;
}

export async function sendFile(ctx: ApiContext, acc: AccountInfo, input: SendFileInput): Promise<any> {
    requireOnline(acc);
    const own = channelModuleAction(acc, 'sendFile', 'gửi file');
    if (own) return own(ctx, acc, input);
    const type = threadTypeNum(input.threadType);
    const quote = input.quoteRow ? buildQuotePayload(input.quoteRow) : null;
    switch (acc.channel) {
        case CHANNELS.ZALO: {
            const auth = await zaloAuth(ctx, acc.id);
            if (input.kind === 'image') {
                return ctx.call('zalo:sendImage', {
                    auth, filePath: input.filePath, threadId: input.threadId, type, message: input.caption || '',
                    ...(quote ? { quote } : {}),
                }, { timeoutMs: 180_000 });
            }
            if (input.kind === 'video') {
                return sendZaloVideo(ctx, acc, input, quote);
            }
            const res = await ctx.call('zalo:sendFile', {
                auth, filePath: input.filePath, threadId: input.threadId, type,
                ...(quote ? { quote } : {}),
            }, { timeoutMs: 300_000 });
            if (input.caption) {
                await ctx.call('zalo:sendMessage', { auth, threadId: input.threadId, type, message: input.caption });
            }
            return res;
        }
        case CHANNELS.FACEBOOK:
            return ctx.call('fb:sendAttachment', {
                accountId: acc.id,
                threadId: input.threadId,
                filePath: input.filePath,
                body: input.caption || '',
                typeChat: input.threadType === 'group' ? null : 'user',
                fileType: input.kind,
                ...(input.quoteRow ? { replyToMessageId: String(input.quoteRow.msg_id) } : {}),
            }, { timeoutMs: 300_000 });
        case CHANNELS.TELEGRAM_USER:
            if (input.topicId) {
                return ctx.call('telegramUser:sendTopicFile', {
                    accountId: acc.id,
                    chatId: input.threadId,
                    topicRootMessageId: input.topicId,
                    filePath: input.filePath,
                    caption: input.caption || '',
                    fileType: input.kind,
                    replyToMsgId: input.quoteRow ? String(input.quoteRow.msg_id).replace(/^tg_/, '') : undefined,
                }, { timeoutMs: 300_000 });
            }
            return ctx.call('telegramUser:sendFile', {
                accountId: acc.id,
                chatId: input.threadId,
                filePath: input.filePath,
                caption: input.caption || '',
                fileType: input.kind,
                replyToMsgId: input.quoteRow ? String(input.quoteRow.msg_id).replace(/^tg_/, '') : undefined,
            }, { timeoutMs: 300_000 });
        case CHANNELS.TELEGRAM_BOT: {
            const topic = { ...(input.topicId ? { messageThreadId: input.topicId } : {}), ...botReplyTo(input.quoteRow) };
            if (input.kind === 'image') {
                return ctx.call('telegram:sendPhoto', { accountId: acc.id, chatId: input.threadId, photoPath: input.filePath, caption: input.caption || '', ...topic }, { timeoutMs: 180_000 });
            }
            if (input.kind === 'video') {
                return ctx.call('telegram:sendVideo', { accountId: acc.id, chatId: input.threadId, videoPath: input.filePath, caption: input.caption || '', ...topic }, { timeoutMs: 300_000 });
            }
            return ctx.call('telegram:sendDocument', { accountId: acc.id, chatId: input.threadId, filePath: input.filePath, caption: input.caption || '', ...topic }, { timeoutMs: 300_000 });
        }
        default:
            return unsupported(acc, 'gửi file');
    }
}

/**
 * Several images in ONE action per channel (Telegram = a real album of up to 10, Zalo = one album message,
 * Facebook = one batch upload+send). Used by POST /send when the caller attaches several images without
 * per-image captions: sending them one by one looked like spam on Telegram.
 */
export async function sendImages(ctx: ApiContext, acc: AccountInfo, input: {
    threadId: string;
    threadType: ThreadType;
    filePaths: string[];
    caption?: string;
    quoteRow?: any;
    /** Telegram forum topic (see telegramTopicId); other channels ignore it. */
    topicId?: string;
}): Promise<any> {
    requireOnline(acc);
    const own = channelModuleAction(acc, 'sendImages', 'gửi ảnh');
    if (own) return own(ctx, acc, input);
    const type = threadTypeNum(input.threadType);
    const quote = input.quoteRow ? buildQuotePayload(input.quoteRow) : null;
    const files = input.filePaths.filter(Boolean);
    if (files.length === 0) throw new ApiError(400, 'VALIDATION_ERROR', tr('Không có ảnh để gửi'));
    switch (acc.channel) {
        case CHANNELS.ZALO: {
            const auth = await zaloAuth(ctx, acc.id);
            if (files.length === 1) {
                return ctx.call('zalo:sendImage', {
                    auth, filePath: files[0], threadId: input.threadId, type, message: input.caption || '',
                    ...(quote ? { quote } : {}),
                }, { timeoutMs: 180_000 });
            }
            return ctx.call('zalo:sendImages', {
                auth, filePaths: files, threadId: input.threadId, type,
                ...(quote ? { quote } : {}),
            }, { timeoutMs: 300_000 });
        }
        case CHANNELS.FACEBOOK:
            return ctx.call('fb:sendAttachments', {
                accountId: acc.id,
                threadId: input.threadId,
                filePaths: files,
                body: input.caption || '',
                typeChat: input.threadType === 'group' ? null : 'user',
            }, { timeoutMs: 300_000 });
        case CHANNELS.TELEGRAM_USER:
            return ctx.call('telegramUser:sendAlbum', {
                accountId: acc.id,
                chatId: input.threadId,
                filePaths: files,
                caption: input.caption || '',
                replyToMsgId: input.quoteRow ? String(input.quoteRow.msg_id).replace(/^tg_/, '') : undefined,
                ...(input.topicId ? { topicRootMessageId: input.topicId } : {}),
            }, { timeoutMs: 300_000 });
        case CHANNELS.TELEGRAM_BOT:
            return ctx.call('telegram:sendPhotoAlbum', {
                accountId: acc.id,
                chatId: input.threadId,
                photoPaths: files,
                caption: input.caption || '',
                ...(input.topicId ? { messageThreadId: input.topicId } : {}),
                ...botReplyTo(input.quoteRow),
            }, { timeoutMs: 300_000 });
        default:
            return unsupported(acc, 'gửi ảnh');
    }
}

/** Mirror MessageInput.tsx: getVideoMeta → uploadVideoThumb → uploadVideoFile → sendVideo. */
async function sendZaloVideo(ctx: ApiContext, acc: AccountInfo, input: SendFileInput, quote: string | null): Promise<any> {
    const auth = await zaloAuth(ctx, acc.id);
    const type = threadTypeNum(input.threadType);
    let meta: any = {};
    try { meta = await ctx.call('file:getVideoMeta', { filePath: input.filePath }, { timeoutMs: 60_000 }); } catch { meta = {}; }
    let thumbUrl = '';
    if (meta?.thumbPath) {
        try {
            const up = await ctx.call('zalo:uploadVideoThumb', { auth, thumbPath: meta.thumbPath, threadId: input.threadId, type }, { timeoutMs: 120_000 });
            const r = up?.response;
            thumbUrl = r?.normalUrl || r?.hdUrl || r?.url || r?.thumbUrl || r?.fileUrl || r?.href || '';
        } catch { thumbUrl = ''; }
    }
    const upVideo = await ctx.call('zalo:uploadVideoFile', { auth, videoPath: input.filePath, threadId: input.threadId, type }, { timeoutMs: 600_000 });
    const videoUrl: string = upVideo?.response?.fileUrl || '';
    if (!videoUrl) throw new ApiError(502, 'UPSTREAM_ERROR', tr('Upload video lên Zalo thất bại'));
    const duration = Number(meta?.duration) || 0;
    const res = await ctx.call('zalo:sendVideo', {
        auth,
        options: {
            videoUrl,
            thumbnailUrl: thumbUrl || videoUrl,
            duration: duration ? duration * 1000 : undefined,
            width: Number(meta?.width) || undefined,
            height: Number(meta?.height) || undefined,
        },
        threadId: input.threadId,
        type,
        ...(quote ? { quote } : {}),
    }, { timeoutMs: 120_000 });
    if (input.caption) {
        await ctx.call('zalo:sendMessage', { auth, threadId: input.threadId, type, message: input.caption });
    }
    return res;
}

export async function sendSticker(ctx: ApiContext, acc: AccountInfo, threadId: string, threadType: ThreadType, stickerId: string | number, topicId?: string): Promise<any> {
    requireOnline(acc);
    const own = channelModuleAction(acc, 'sendSticker', 'gửi sticker');
    if (own) return own(ctx, acc, threadId, threadType, stickerId, topicId);
    if (acc.channel === CHANNELS.ZALO) {
        return ctx.call('zalo:sendSticker', { auth: await zaloAuth(ctx, acc.id), stickerId, threadId, type: threadTypeNum(threadType) });
    }
    if (acc.channel === CHANNELS.TELEGRAM_USER) {
        return ctx.call('telegramUser:sendSticker', {
            accountId: acc.id, chatId: threadId, stickerId: String(stickerId),
            ...(topicId ? { topicRootMessageId: topicId } : {}),
        });
    }
    return unsupported(acc, 'gửi sticker');
}

export async function sendLink(ctx: ApiContext, acc: AccountInfo, threadId: string, threadType: ThreadType, url: string, text?: string, topicId?: string): Promise<any> {
    requireOnline(acc);
    // Optional: without its own sendLink the channel gets the plain-text fallback below.
    const own = channelModuleAction(acc, 'sendLink', 'gửi link', true);
    if (own) return own(ctx, acc, threadId, threadType, url, text, topicId);
    if (acc.channel === CHANNELS.ZALO) {
        return ctx.call('zalo:sendLink', { auth: await zaloAuth(ctx, acc.id), url, threadId, type: threadTypeNum(threadType), message: text || '' });
    }
    // Other channels: the link is a plain text message.
    return sendText(ctx, acc, { threadId, threadType, text: text ? `${text}\n${url}` : url, topicId });
}

// ─── Actions on existing messages ────────────────────────────────────────────────

/** Mirrors ChatWindow.handleUndo: unsend on the channel, then mark it in the DB. */
export async function recall(ctx: ApiContext, acc: AccountInfo, row: any): Promise<void> {
    requireOnline(acc);
    const own = channelModuleAction(acc, 'recall', 'thu hồi tin nhắn');
    if (own) return own(ctx, acc, row);
    const threadId = String(row.thread_id);
    switch (acc.channel) {
        case CHANNELS.ZALO: {
            const isSent = !!row.is_sent;
            const message = JSON.stringify({
                data: {
                    msgId: row.msg_id,
                    cliMsgId: row.cli_msg_id || row.msg_id,
                    ...(!isSent && row.sender_id ? { uidFrom: row.sender_id } : {}),
                },
                threadId,
                type: row.thread_type,
            });
            await ctx.call('zalo:undoMessage', { auth: await zaloAuth(ctx, acc.id), message });
            break;
        }
        case CHANNELS.FACEBOOK:
            await ctx.call('fb:unsendMessage', { accountId: acc.id, messageId: String(row.msg_id) });
            break;
        case CHANNELS.TELEGRAM_USER:
            await ctx.call('telegramUser:deleteMessages', { accountId: acc.id, chatId: threadId, messageIds: [String(row.msg_id).replace(/^tg_/, '')] });
            break;
        case CHANNELS.TELEGRAM_BOT:
            await ctx.call('telegram:deleteMessage', { accountId: acc.id, chatId: threadId, messageId: String(row.msg_id).replace(/^tg_/, '') });
            break;
        default:
            unsupported(acc, 'thu hồi tin nhắn');
    }
    await ctx.call('db:markMessageRecalled', { zaloId: acc.id, msgId: String(row.msg_id), threadId });
}

/** Mirrors the ChatWindow reaction: Zalo uses a reactionType code; 'NONE' = remove. */
export async function react(ctx: ApiContext, acc: AccountInfo, row: any, emoji: string | null): Promise<void> {
    requireOnline(acc);
    const own = channelModuleAction(acc, 'react', 'reaction');
    if (own) return own(ctx, acc, row, emoji);
    const threadId = String(row.thread_id);
    switch (acc.channel) {
        case CHANNELS.ZALO: {
            const message = JSON.stringify({
                data: { msgId: row.msg_id, cliMsgId: row.cli_msg_id || row.msg_id },
                threadId,
                type: row.thread_type,
            });
            await ctx.call('zalo:addReaction', { auth: await zaloAuth(ctx, acc.id), reactionType: emoji ? zaloReactionKey(emoji) : 'NONE', message });
            return;
        }
        case CHANNELS.FACEBOOK:
            await ctx.call('fb:addReaction', { accountId: acc.id, messageId: String(row.msg_id), emoji: emoji || '', action: emoji ? 'add' : 'remove' });
            return;
        case CHANNELS.TELEGRAM_USER:
            await ctx.call('telegramUser:sendReaction', { accountId: acc.id, chatId: threadId, messageId: String(row.msg_id).replace(/^tg_/, ''), emoji: emoji || undefined });
            return;
        case CHANNELS.TELEGRAM_BOT:
            if (!emoji) unsupported(acc, 'gỡ reaction');
            await ctx.call('telegram:addReaction', { accountId: acc.id, chatId: threadId, messageId: String(row.msg_id).replace(/^tg_/, ''), emoji });
            return;
        default:
            unsupported(acc, 'reaction');
    }
}

/**
 * Saves the account's own reaction after react() (emoji null = removed), only where the chat window saves it itself after a tap
 * (useMessageActions), so Deplao counts what the platform shows:
 * - Zalo: nothing here. Zalo sends every reaction back to this session and that copy is saved once (useZaloEvents, or
 *   EventBroadcaster.broadcastReaction while an employee workspace is open), as for the workflow node or the phone; a tap in the
 *   app skips that copy instead (localReactionRegistry). Each Zalo tap adds +1, so saving here as well counted an API reaction twice.
 * - Facebook, Telegram bot: one reaction per person, so the old one is removed before the new one is saved.
 * - Telegram user and the channel modules (WhatsApp, Instagram): their services save it while sending.
 */
export async function saveOwnReaction(ctx: ApiContext, acc: AccountInfo, row: any, emoji: string | null): Promise<void> {
    if (acc.channel !== CHANNELS.FACEBOOK && acc.channel !== CHANNELS.TELEGRAM_BOT) return;
    const save = (value: string) => ctx.call('db:updateReaction', {
        zaloId: acc.id, msgId: row.msg_id, threadId: row.thread_id, userId: acc.id, emoji: value,
    });
    try {
        await save('');
        if (emoji) await save(emoji);
    } catch {
        // The reaction has already gone out: a failed local save does not turn the request into an error
    }
}

/** Copy of EMOJI_TO_REACTION (src/ui/lib/chat/messages/emojiUtils.ts): the Zalo reaction code per emoji. */
export const EMOJI_TO_REACTION: Record<string, string> = {
    '❤️': 'HEART', '👍': 'LIKE', '😆': 'HAHA', '😮': 'WOW', '😭': 'CRY', '😡': 'ANGRY',
    '😄': 'HAHA', '😢': 'CRY',
    '😘': 'KISS', '😂': 'TEARS_OF_JOY', '💩': 'SHIT', '🌹': 'ROSE', '💔': 'BROKEN_HEART',
    '👎': 'DISLIKE', '😍': 'LOVE', '👌': 'OK', '✌️': 'PEACE', '🙏': 'PRAY',
    '😉': 'WINK', '😕': 'CONFUSED', '😁': 'BIG_SMILE', '👊': 'PUNCH', '👋': 'BYE',
    '🫶': 'LOVE_YOU', '😎': 'COOL', '🎂': 'BIRTHDAY',
};

export function zaloReactionKey(emoji: string): string {
    const v = String(emoji || '').trim();
    if (/^[A-Z_]+$/.test(v)) return v;
    return EMOJI_TO_REACTION[v] || 'HEART';
}

/**
 * Mirrors ChatWindow + sendSeenHelper.ts: marks the message as read in the DB, then reports "đã xem" (seen)
 * for the last message (Zalo) or calls the matching channel (FB/TG).
 */
export async function markRead(ctx: ApiContext, acc: AccountInfo, threadId: string, threadType: ThreadType, lastRow: any | null): Promise<void> {
    const own = channelModuleAction(acc, 'markRead', 'đánh dấu đã đọc', true);
    if (own) return own(ctx, acc, threadId, threadType, lastRow);
    await ctx.call('db:markAsRead', { zaloId: acc.id, contactId: threadId });
    if (!acc.online) return;
    // Non built-in channel without a markRead action: local mark only
    if (!isBuiltInActionChannel(acc.channel)) return;
    try {
        switch (acc.channel) {
            case CHANNELS.ZALO: {
                if (!lastRow) return;
                const messages = [{
                    msgId: lastRow.msg_id || '',
                    cliMsgId: lastRow.cli_msg_id || lastRow.msg_id || '',
                    uidFrom: lastRow.sender_id || '',
                    idTo: threadId,
                    msgType: lastRow.msg_type || 'text',
                    st: lastRow.status === 'sent' ? 1 : 0,
                    at: 0,
                    cmd: 0,
                    ts: lastRow.timestamp || Date.now(),
                }];
                await ctx.call('zalo:sendSeenEvent', { auth: await zaloAuth(ctx, acc.id), messages, type: threadTypeNum(threadType) });
                return;
            }
            case CHANNELS.FACEBOOK:
                await ctx.call('fb:markAsRead', { accountId: acc.id, threadId });
                return;
            case CHANNELS.TELEGRAM_USER:
                await ctx.call('telegramUser:readChatHistory', { accountId: acc.id, chatId: threadId });
                return;
            default:
                return;
        }
    } catch {
        // Reporting "đã xem" (seen) to the channel is secondary: the DB is already marked, and the request is not broken.
    }
}

export async function typing(ctx: ApiContext, acc: AccountInfo, threadId: string, threadType: ThreadType, topicId?: string): Promise<void> {
    requireOnline(acc);
    const own = channelModuleAction(acc, 'typing', 'hiệu ứng đang gõ');
    if (own) return own(ctx, acc, threadId, threadType, topicId);
    switch (acc.channel) {
        case CHANNELS.ZALO:
            await ctx.call('zalo:sendTyping', { auth: await zaloAuth(ctx, acc.id), threadId, type: threadTypeNum(threadType) });
            return;
        case CHANNELS.FACEBOOK:
            await ctx.call('fb:sendTyping', { accountId: acc.id, threadId, isTyping: true, isGroup: threadType === 'group' });
            return;
        case CHANNELS.TELEGRAM_USER:
            await ctx.call('telegramUser:sendTyping', { accountId: acc.id, chatId: threadId });
            return;
        case CHANNELS.TELEGRAM_BOT:
            // Bot API sendChatAction: the status lasts about 5 s or until the bot's next message
            await ctx.call('telegram:sendChatAction', {
                accountId: acc.id, chatId: threadId, action: 'typing', ...(topicId ? { messageThreadId: topicId } : {}),
            });
            return;
        default:
            unsupported(acc, 'hiệu ứng đang gõ');
    }
}

export interface ForwardTarget {
    thread_id: string;
    thread_type: ThreadType;
}

export type ForwardKind = 'text' | 'image' | 'video' | 'file' | 'unsupported';

const ZALO_IMAGE_TYPES = ['photo', 'image', 'chat.photo', 'chat.doodle', 'chat.gif', 'gif'];
const ZALO_VIDEO_TYPES = ['video', 'chat.video.msg', 'chat.video'];
const ZALO_FILE_TYPES = ['file', 'share.file'];
const BLOCKED_TYPES = ['chat.ecard', 'group.poll', 'chat.poll', 'chat.todo', 'chat.list.action', 'chat.webcontent',
    'chat.webcontent.v2', 'chat.undo', 'recalled', 'system', 'chat.sticker', 'sticker', 'chat.voice', 'voice',
    'chat.recommended', 'chat.recommend', 'chat.location.new'];

/**
 * Classifies messages for the API forward: a subset of getForwardPlan (src/ui/lib/chat/forward/forwardSupport.ts).
 * Types the UI can do but the API cannot yet (sticker, contact card, link card, voice message, rtf) → 'unsupported'.
 */
export function forwardKind(row: any): ForwardKind {
    if (!row || row.is_recalled === 1 || row.status === 'recalled') return 'unsupported';
    const t = String(row.msg_type || '');
    if (BLOCKED_TYPES.includes(t)) return 'unsupported';
    if (ZALO_IMAGE_TYPES.includes(t)) return 'image';
    if (ZALO_VIDEO_TYPES.includes(t)) return 'video';
    if (ZALO_FILE_TYPES.includes(t)) return 'file';
    try {
        const obj = typeof row.content === 'string' && row.content.trim().startsWith('{') ? JSON.parse(row.content) : null;
        if (obj && obj.action === 'rtf') return 'unsupported';
    } catch { /* plain text */ }
    return messageText(row) ? 'text' : 'unsupported';
}

function localMediaPath(row: any): string {
    try {
        const lp = typeof row.local_paths === 'string' ? JSON.parse(row.local_paths || '{}') : (row.local_paths || {});
        return String(lp?.main || lp?.file || lp?.hd || '');
    } catch {
        return '';
    }
}

const isTelegramAccount = (acc: AccountInfo): boolean => acc.channel === CHANNELS.TELEGRAM_USER || acc.channel === CHANNELS.TELEGRAM_BOT;

/** Telegram forwards inside one account itself: the new message shows who it came from, and every kind of message can go. */
function forwardOnTelegram(ctx: ApiContext, acc: AccountInfo, row: any, target: ForwardTarget): Promise<any> {
    const fromChatId = String(row.thread_id);
    const messageId = String(row.msg_id).replace(/^tg_/, '');
    return acc.channel === CHANNELS.TELEGRAM_USER
        ? ctx.ipc('telegramUser:forwardMessages', { accountId: acc.id, fromChatId, toChatId: target.thread_id, messageIds: [messageId] })
        : ctx.ipc('telegram:forwardMessage', { accountId: acc.id, chatId: target.thread_id, fromChatId, messageId });
}

/**
 * Forward: mirrors runForwardJob (src/ui/lib/chat/forward/forwardSend.ts). Telegram forwards the message itself; its content goes out as
 * a new message only when Telegram can no longer forward the original (deleted there, protected chat). Other channels: forwardContent.
 */
export async function forward(ctx: ApiContext, acc: AccountInfo, row: any, targets: ForwardTarget[]): Promise<any[]> {
    requireOnline(acc);
    const own = channelModuleAction(acc, 'forward', 'chuyển tiếp tin nhắn');
    if (own) return own(ctx, acc, row, targets);
    if (!isTelegramAccount(acc)) return forwardContent(ctx, acc, row, targets);
    const results: any[] = [];
    for (const target of targets) {
        const res = await forwardOnTelegram(ctx, acc, row, target);
        // A sticker, a poll… cannot be sent again from here: the caller gets Telegram's own reason
        if (res?.success === false && res.sendAsCopy && forwardKind(row) !== 'unsupported') {
            results.push(...await forwardContent(ctx, acc, row, [target]));
        } else {
            results.push(unwrapIpcResult(res));
        }
    }
    return results;
}

/**
 * Sends the content of a message again, like sendOneForward of the UI in its main branches:
 *  - text → resend the text (zca-js forwardMessage only supports text),
 *  - image/video/file → resend from the local file (downloaded first if not yet on the machine),
 *  - no file: Facebook uses its own forward.
 */
async function forwardContent(ctx: ApiContext, acc: AccountInfo, row: any, targets: ForwardTarget[]): Promise<any[]> {
    const telegram = isTelegramAccount(acc);
    let kind = forwardKind(row);
    // A song or a round video is no kind of its own here: the file goes out, not only the words next to it
    if (telegram && kind === 'text' && hasTelegramMedia(row)) kind = 'file';
    if (kind === 'unsupported') {
        throw new ApiError(422, 'CHANNEL_UNSUPPORTED', tr('Loại tin này chưa chuyển tiếp được qua API (chỉ văn bản, ảnh, video, file)'));
    }
    const results: any[] = [];
    if (kind === 'text') {
        const text = messageText(row);
        for (const t of targets) {
            results.push(await sendText(ctx, acc, { threadId: t.thread_id, threadType: t.thread_type, text }));
        }
        return results;
    }
    let filePath = telegram ? storedMediaPath(row.local_paths) || await downloadTelegramMedia(ctx, acc, row) : localMediaPath(row);
    if (!filePath && acc.channel === CHANNELS.ZALO) {
        const dl = await ctx.call('file:downloadMessageMedia', {
            zaloId: acc.id, msgId: String(row.msg_id), threadId: String(row.thread_id), kind,
        }, { timeoutMs: 300_000 });
        filePath = String(dl?.localPath || '');
    }
    if (filePath) {
        const caption = telegram ? botMessageWords(String(row.msg_type || ''), messageText(row)) : '';
        for (const t of targets) {
            results.push(await sendFile(ctx, acc, {
                threadId: t.thread_id, threadType: t.thread_type, filePath, kind, ...(caption ? { caption } : {}),
            }));
        }
        return results;
    }
    switch (acc.channel) {
        case CHANNELS.FACEBOOK:
            for (const t of targets) {
                results.push(await ctx.call('fb:forwardMessage', {
                    accountId: acc.id, messageId: String(row.msg_id), targetThreadId: t.thread_id, isGroup: t.thread_type === 'group',
                }));
            }
            return results;
        default:
            throw new ApiError(502, 'UPSTREAM_ERROR', tr('Không tải được tệp của tin nhắn (link đã hết hạn?) nên không chuyển tiếp được'));
    }
}

/** Attachment types that carry a downloadable file, on both the user-account and the bot rows. */
const TELEGRAM_FILE_ATTACHMENTS = ['photo', 'video', 'gif', 'file', 'sticker', 'video_note', 'audio', 'voice'];

/** The Telegram row has a file to download (not only text, a poll, a link card or mention / album markers). */
export function hasTelegramMedia(row: any): boolean {
    let list: any = row?.attachments;
    if (typeof list === 'string') {
        try { list = JSON.parse(list || '[]'); } catch { list = []; }
    }
    return (Array.isArray(list) ? list : [list]).some((att: any) => TELEGRAM_FILE_ATTACHMENTS.includes(String(att?.type || '')));
}

/** File stored in local_paths: Zalo / Facebook use main / file, Telegram keeps videos under `video` and voice / audio under `voice`. */
export function storedMediaPath(localPaths: any): string {
    let lp = localPaths;
    if (typeof lp === 'string') {
        try { lp = JSON.parse(lp || '{}'); } catch { lp = {}; }
    }
    return String(lp?.main || lp?.file || lp?.video || lp?.voice || '');
}

/**
 * Downloads a Telegram message's file with the app's own download and waits for it, like file:downloadMessageMedia for Zalo.
 * User account: the shared per-account download queue (the bubble's repair), `urgent` because the caller waits for this one
 * file like a click on the download button. Bot: Bot API getFile. Returns the stored path ('' when none).
 */
export async function downloadTelegramMedia(ctx: ApiContext, acc: AccountInfo, row: any): Promise<string> {
    if (acc.channel !== CHANNELS.TELEGRAM_USER && acc.channel !== CHANNELS.TELEGRAM_BOT) return '';
    requireOnline(acc);
    const chatId = String(row.thread_id);
    const messageId = String(row.msg_id).replace(/^tg_/, '');
    const res = acc.channel === CHANNELS.TELEGRAM_USER
        ? await ctx.call('telegramUser:repairMessageMedia', { accountId: acc.id, chatId, messageId, urgent: true }, { timeoutMs: 300_000 })
        : await ctx.call('telegram:downloadMessageMedia', { accountId: acc.id, chatId, messageId }, { timeoutMs: 300_000 });
    return storedMediaPath(res?.localPaths) || String(res?.localPath || '');
}

export async function editMessage(ctx: ApiContext, acc: AccountInfo, row: any, text: string): Promise<any> {
    requireOnline(acc);
    const own = channelModuleAction(acc, 'editMessage', 'sửa tin nhắn');
    if (own) return own(ctx, acc, row, text);
    switch (acc.channel) {
        case CHANNELS.FACEBOOK:
            return ctx.call('fb:editMessage', { accountId: acc.id, messageId: String(row.msg_id), text });
        case CHANNELS.TELEGRAM_USER:
            return ctx.call('telegramUser:editMessage', { accountId: acc.id, chatId: String(row.thread_id), messageId: String(row.msg_id).replace(/^tg_/, ''), text });
        case CHANNELS.TELEGRAM_BOT:
            return ctx.call('telegram:editMessage', { accountId: acc.id, chatId: String(row.thread_id), messageId: String(row.msg_id).replace(/^tg_/, ''), text });
        default:
            return unsupported(acc, 'sửa tin nhắn');
    }
}

/** Types that hold what a person typed. */
const TYPED_TYPES = new Set(['', 'text', 'webchat']);

/**
 * Plain text of a message. Zalo wraps some content in a JSON object (msg / title...): the text inside is given. A call and the
 * articles of an Official Account have no words of their own: '' (shared/chat/messageCard says what they are).
 */
export function messageText(row: any): string {
    const raw = row?.content;
    if (typeof raw !== 'string') return '';
    const type = String(row?.msg_type || '');
    if (type === 'chat.list.action') return '';
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) return raw;
    // Only Zalo wraps what people type: on the other channels a text that looks like JSON is the text itself.
    if (type === 'text' && row?.channel && row.channel !== CHANNELS.ZALO) return raw;
    try {
        const obj = JSON.parse(trimmed);
        if (obj?.action === CALL_ANSWERED_ACTION || obj?.action === CALL_MISSED_ACTION) return '';
        const text = String(obj?.msg || obj?.title || obj?.description || obj?.text || '');
        // JSON somebody pasted into the chat, not a wrapper of the platform.
        return text || (TYPED_TYPES.has(type) && !obj?.action ? raw : '');
    } catch {
        return raw;
    }
}
