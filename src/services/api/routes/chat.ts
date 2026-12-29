/**
 * Chat group: conversations and messages for every channel (Zalo, Facebook, Telegram).
 *
 * Read: db:getContactsFiltered, db:getContactById, db:getMessages, db:getMessageById,
 *       db:getMessagesAround, db:getMessagesByType, db:searchMessages, db:getMediaMessages,
 *       db:getFileMessages, db:getLinks, db:getPinnedMessages, db:getUnreadCount, db:getDraft.
 * Write: ChannelActions (mirrors the UI) + db:setLocalPinnedConversation, db:setContactFlags,
 *       db:setContactAlias, db:pinMessage/unpinMessage, db:upsertDraft/deleteDraft, db:deleteMessages.
 */
import * as fs from 'fs';
import * as path from 'path';
import { s } from '../schema';
import { AccountInfo, ApiContext, ApiError, FileContent, paged, route, RouteDef, RESPONSE_HANDLED } from '../types';
import { accountAllowed } from '../auth/ApiAuth';
import { hidesPinChats } from '../auth/hiddenConversations';
import * as actions from '../channels/ChannelActions';
import { CHANNELS, ThreadType, extractSentId, messageText } from '../channels/ChannelActions';
import { channelActionModule } from '../channels/registry';
import { UploadStore, kindFromName } from '../UploadStore';
import { getApiSettingNumber } from '../settings';
import {
    accountParams, conversationTypeSchema, mapConversation, mapMessage, messageParams, notFound, offsetPage, pageShape, threadParams,
    threadTypeSchema, allowPrivateTargets,
} from './common';
import { MESSAGE_CARD_KINDS } from '../../../shared/chat/messageCard';
import { isCommentChat } from '../../../shared/chat/commentChat';
import { FBP_CHANNEL } from '../../../shared/facebookPage/ids';
import { isLocalMediaUrl, localMediaUrlToPath } from '../../../shared/media/localMediaUrl';
import { tr } from '../../../shared/i18n';
import { libraryFileName, storedFilePath } from '../../library/libraryCopy';
import type { FbpSource } from '../../../models/facebookPage/comments';

export { libraryFileName, storedFilePath };

export interface ChatRouteDeps {
    uploads: UploadStore;
}

const conversationSchema = s.object({
    thread_id: s.string(), account_id: s.string(), channel: s.string(),
    type: s.string().describe(tr('user = chat 1-1, group = nhóm, comment = bình luận của một khách dưới một bài viết của Facebook Page (công khai)')),
    display_name: s.string(), alias: s.string(), avatar_url: s.string(),
    has_avatar_file: s.boolean().optional().describe(tr('Ảnh đại diện là file app lưu trên máy (avatar_url để trống): lấy ảnh bằng getConversationAvatar')),
    phone: s.string(), is_friend: s.boolean(), unread_count: s.int(),
    last_message: s.string(), last_message_time: s.int(), is_muted: s.boolean(), mute_until: s.int(),
    is_in_others: s.boolean(), has_mention: s.boolean(),
    ad_ids: s.array(s.string()).optional().describe(tr('Chỉ có khi khách của Facebook Page đến từ quảng cáo: ID các quảng cáo. Mảng rỗng = chưa biết ID')),
    is_replied: s.boolean().nullable().optional().describe(tr('false = người kia nhắn cuối và chưa ai trả lời, true = đã trả lời (hoặc đánh dấu đã trả lời), null = chưa có tin')),
    peer_delivered_ts: s.int().optional().describe(tr('Tin của bạn đến mốc này đã tới phía kia (epoch ms, 0 = chưa biết)')),
    peer_read_ts: s.int().optional().describe(tr('Tin của bạn đến mốc này đã được phía kia xem (epoch ms, 0 = chưa biết)')),
});

/** One row of listConversations: the conversation, who wrote last (is_replied) and the marks of the other side. */
function mapListedConversation(row: any): any {
    const replied = row?.is_replied;
    return {
        ...mapConversation(row),
        is_replied: replied === null || replied === undefined ? null : Number(replied) === 1,
        peer_delivered_ts: Number(row?.peer_delivered_ts) || 0,
        peer_read_ts: Number(row?.peer_read_ts) || 0,
    };
}

/**
 * `from` / `to` of a list: epoch ms or an ISO date. A date alone is the start of that day (the end of it for `to`) in the
 * time zone of this machine; a date-time without an offset is machine time too.
 */
function timeBound(value: unknown, edge: 'from' | 'to'): number | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value === 'number') return value;
    const text = String(value).trim();
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    let ms = NaN;
    if (day) {
        const y = Number(day[1]);
        const m = Number(day[2]) - 1;
        const d = Number(day[3]);
        // 2026-02-31 is not a day: the calendar must not roll it over to March
        const probe = new Date(y, m, d);
        if (probe.getFullYear() === y && probe.getMonth() === m && probe.getDate() === d) {
            ms = edge === 'to' ? new Date(y, m, d + 1).getTime() - 1 : probe.getTime();
        }
    } else if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/i.test(text)) {
        ms = Date.parse(text.replace(' ', 'T'));
    }
    if (!Number.isFinite(ms)) {
        throw new ApiError(400, 'VALIDATION_ERROR', tr('`{{name}}` phải là epoch ms hoặc ngày ISO (vd 2026-12-01 hoặc 2026-12-01T09:00:00+07:00)', { name: edge }));
    }
    return ms;
}

const timeParam = s.union(s.timestamp(), s.string().min(1).max(40));

/** What a message holds when nobody typed it (shared/chat/messageCard.ts): one shape for every channel. */
const cardSchema = s.object({
    kind: s.enum(MESSAGE_CARD_KINDS).describe(tr('call = cuộc gọi, call_recording = ghi âm cuộc gọi, contact = danh thiếp, bank_account = thẻ tài khoản ngân hàng, location = vị trí, poll = bình chọn, news = tin của Official Account, notice = thông báo của Zalo, reminder = nhắc hẹn, event = sự kiện, link = liên kết, template = tin có nút bấm')),
    title: s.string().optional().describe(tr('Tên trang của liên kết, câu hỏi bình chọn, tiêu đề nhắc hẹn...')),
    description: s.string().optional(),
    url: s.string().optional(),
    video: s.boolean().optional().describe(tr('Cuộc gọi có hình')),
    call_status: s.enum(['answered', 'missed', 'not_answered', 'cancelled', 'declined'] as const).optional()
        .describe(tr('answered = có người nghe, missed = người kia gọi mà không ai nghe, not_answered = bạn gọi mà người kia không nghe, cancelled = bạn tắt trước khi người kia nghe, declined = bị từ chối')),
    duration_seconds: s.int().optional().describe(tr('Số giây nói chuyện (cuộc gọi có người nghe) hoặc độ dài bản ghi âm')),
    contacts: s.array(s.object({ name: s.string(), phones: s.array(s.string()), user_id: s.string() })).optional(),
    bank_bin: s.string().optional(),
    account_number: s.string().optional().describe(tr('Chỉ có khi tin chứa sẵn số tài khoản (thẻ gửi từ Deplao). Thẻ nhận trên Zalo không kèm số')),
    account_name: s.string().optional(),
    latitude: s.number().optional(),
    longitude: s.number().optional(),
    live: s.boolean().optional().describe(tr('Vị trí trực tiếp')),
    options: s.array(s.object({ text: s.string(), votes: s.int() })).optional(),
    closed: s.boolean().optional().describe(tr('Bình chọn đã khoá')),
    items: s.array(s.object({ title: s.string(), description: s.string(), url: s.string() })).optional().describe(tr('Các bài trong một tin Official Account')),
    starts_at: s.int().optional().describe(tr('Thời điểm nhắc hẹn hoặc sự kiện (epoch ms)')),
    repeat: s.enum(['daily', 'weekly', 'monthly'] as const).optional(),
    buttons: s.array(s.object({ title: s.string(), url: s.string(), phone: s.string() })).optional(),
});

const messageSchema = s.object({
    msg_id: s.string(), cli_msg_id: s.string().nullable(), account_id: s.string(), channel: s.string(),
    thread_id: s.string(), thread_type: s.string(), sender_id: s.string(), sender_name: s.string().nullable(),
    is_self: s.boolean(), msg_type: s.string(), content: s.string().describe(tr('Nội dung gốc (có thể là JSON của kênh)')),
    text: s.string().describe(tr('Văn bản thuần rút từ content')),
    card: cardSchema.nullable().describe(tr('Tin không phải do người gõ (cuộc gọi, danh thiếp, vị trí, bình chọn, tin Official Account, liên kết...). null = tin chữ, ảnh, file, tin thoại, sticker')),
    timestamp: s.int(), status: s.string().nullable(),
    is_recalled: s.boolean(), is_edited: s.boolean(), topic_id: s.string().nullable(), reply_to_id: s.string().nullable(),
    attachments: s.array(s.any()), quote: s.any().nullable(), reactions: s.any(), has_local_media: s.boolean(),
    handled_by_employee: s.string().nullable(),
    sent_by_agent: s.string().nullable().describe(tr('Tên kết nối AI Agent (MCP) đã gửi tin này. null = không phải AI Agent gửi')),
});

const mentionSchema = s.object({
    user_id: s.id(), offset: s.int().min(0), length: s.int().min(1),
});

const attachmentInput = s.object({
    upload_id: s.string().optional().describe(tr('ID từ POST /media/uploads')),
    library_uuid: s.string().optional().describe(tr('UUID item trong thư viện media')),
    url: s.string().format('uri').optional().describe(tr('Link http/https công khai, server tự tải về (≤ giới hạn upload)')),
    kind: s.enum(['image', 'video', 'audio', 'file'] as const).optional().describe(tr('Bỏ trống = tự nhận theo đuôi file')),
    caption: s.string().max(2000).optional(),
});

const sendBody = s.object({
    thread_type: threadTypeSchema.optional().describe(tr('Bỏ trống = tự tra theo hội thoại')),
    text: s.string().max(10000).optional(),
    attachments: s.array(attachmentInput).max(10).optional(),
    sticker_id: s.union(s.string(), s.int()).optional(),
    link: s.object({ url: s.string().format('uri'), text: s.string().max(2000).optional() }).optional(),
    quote_msg_id: s.string().optional().describe(tr('Trả lời tin nhắn này. Bot Telegram trả lời được cả tin trong nhóm mà bot không lưu (id tin của nhóm)')),
    mentions: s.array(mentionSchema).max(50).optional(),
    topic_id: s.string().max(32).optional().describe(tr('Telegram: gửi vào chủ đề (forum topic) này, lấy từ `topic_id` của tin; 1 (General) gửi như tin thường. Kênh khác bỏ qua')),
});

export async function threadTypeOf(ctx: ApiContext, accountId: string, threadId: string, explicit?: ThreadType): Promise<ThreadType> {
    if (explicit) return explicit;
    try {
        const res = await ctx.call('db:getContactById', { zaloId: accountId, contactId: threadId });
        return res?.contact?.contact_type === 'group' ? 'group' : 'user';
    } catch {
        return 'user';
    }
}

export async function loadMessage(ctx: ApiContext, accountId: string, threadId: string, msgId: string): Promise<any> {
    const res = await ctx.call('db:getMessageById', { zaloId: accountId, msgId, threadId });
    const row = res?.message;
    if (!row || String(row.thread_id) !== String(threadId)) notFound(`tin nhắn ${msgId}`);
    return row;
}

/**
 * Message a send answers (`quote_msg_id`). A Telegram bot may answer a group message it never stored (privacy mode, or only the
 * owner's user account reads the group): supergroup message ids are the same for every member, so a numeric id becomes a bare
 * reference that the bot sends as reply_parameters.
 */
async function quotedMessage(ctx: ApiContext, acc: AccountInfo, threadId: string, msgId: string): Promise<any> {
    try {
        return await loadMessage(ctx, acc.id, threadId, msgId);
    } catch (err) {
        const id = String(msgId).replace(/^tg_/, '');
        if (err instanceof ApiError && err.status === 404 && acc.channel === CHANNELS.TELEGRAM_BOT && /^\d{1,12}$/.test(id)) {
            return { msg_id: id, thread_id: threadId };
        }
        throw err;
    }
}

/** Turn an attachment input into a file on the machine (only files created by the server or allowed library files). */
export async function resolveAttachment(ctx: ApiContext, deps: ChatRouteDeps, a: any): Promise<{ path: string; name: string; kind: actions.FileKind; caption?: string }> {
    const principalId = `${ctx.principal.kind}:${ctx.principal.id}`;
    const given = [a.upload_id, a.library_uuid, a.url].filter(Boolean).length;
    if (given !== 1) throw new ApiError(400, 'VALIDATION_ERROR', tr('Mỗi attachment cần đúng một trong upload_id, library_uuid, url'));
    if (a.upload_id) {
        const rec = deps.uploads.get(a.upload_id, principalId);
        return { path: rec.path, name: rec.name, kind: (a.kind || rec.kind) as actions.FileKind, caption: a.caption };
    }
    if (a.library_uuid) {
        const res = await ctx.call('library:getItem', { uuid: a.library_uuid });
        const item = res?.item;
        if (!item) notFound(`item thư viện ${a.library_uuid}`);
        if (!accountAllowed(ctx.principal, String(item.owner_zalo_id))) {
            throw new ApiError(403, 'FORBIDDEN_ACCOUNT', tr('Item thư viện thuộc tài khoản key không được cấp'));
        }
        const p = storedFilePath(String(item._localPath || ''));
        if (!p || !fs.existsSync(p)) throw new ApiError(404, 'NOT_FOUND', tr('File của item thư viện không còn trên máy'));
        const name = libraryFileName(String(item.name || ''), p);
        const kind = a.kind || (item.type === 'image' ? 'image' : item.type === 'video' ? 'video' : kindFromName(name));
        // The other person sees the name of a document, never the one of a photo or a video
        const shown = kind === 'image' || kind === 'video' ? p : await deps.uploads.namedCopy(String(item.uuid), p, name);
        return { path: shown, name, kind, caption: a.caption };
    }
    const maxBytes = Math.max(1, getApiSettingNumber('api_upload_max_mb')) * 1024 * 1024;
    const rec = await deps.uploads.saveFromUrl(a.url, principalId, maxBytes, { allowPrivate: allowPrivateTargets(ctx) });
    return { path: rec.path, name: rec.name, kind: (a.kind || rec.kind) as actions.FileKind, caption: a.caption };
}

/** Where a Messenger chat of a Facebook Page came from (fbp:chatSource), in the field names of the API. */
function presentSource({ kind, link, ad, post, comment }: FbpSource, time: number) {
    return {
        kind, time, link,
        ...(ad ? { ad_title: ad.title, ad_subtitle: ad.subtitle } : {}),
        ...(post ? { post: { post_id: post.id, text: post.text, link: post.link, picture: post.picture } } : {}),
        ...(comment ? { comment: { comment_id: comment.id, text: comment.text, thread_id: comment.threadId } } : {}),
    };
}

export function chatRoutes(deps: ChatRouteDeps): RouteDef[] {
    const tags = ['Chat'];
    return [
        // ── Conversations ─────────────────────────────────────────────────
        route({
            method: 'GET', path: '/accounts/:accountId/conversations', scope: 'chat:read', tags, operationId: 'listConversations',
            summary: tr('Danh sách hội thoại, mới nhất trước'),
            params: accountParams,
            query: s.object({
                ...pageShape,
                search: s.string().max(200).optional().describe(tr('Tìm theo tên/số điện thoại')),
                unread_only: s.boolean().optional(),
                unreplied_only: s.boolean().optional().describe(tr('Chỉ chat 1-1 mà người kia nhắn cuối và chưa ai trả lời (như bộ lọc "Chưa trả lời" của app)')),
                type: conversationTypeSchema.optional().describe(tr('user = chỉ chat 1-1, group = chỉ nhóm, comment = chỉ bình luận dưới bài viết của Facebook Page')),
                from: timeParam.optional().describe(tr('Chỉ hội thoại có tin cuối từ mốc này (epoch ms hoặc ngày ISO, vd 2026-12-01 = đầu ngày giờ máy)')),
                to: timeParam.optional().describe(tr('Chỉ hội thoại có tin cuối đến mốc này (epoch ms hoặc ngày ISO; ngày không kèm giờ = hết ngày đó)')),
                thread_ids: s.array(s.id()).max(200).optional().describe(tr('Chỉ các hội thoại này (tối đa 200 ID)')),
                ads_only: s.boolean().optional().describe(tr('Chỉ khách của Facebook Page đến từ quảng cáo (hội thoại có ad_ids)')),
                folder: s.enum(['all', 'main', 'others'] as const).default('all').describe(tr('Zalo: hộp thư chính / khác')),
            }),
            response: s.array(conversationSchema),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const { limit, offset, search, unread_only, unreplied_only, type, from, to, thread_ids, folder, ads_only } = ctx.query;
                const res = await ctx.call('db:getContactsFiltered', {
                    zaloId: acc.id,
                    search: search || undefined,
                    unreadOnly: !!unread_only,
                    unrepliedOnly: !!unreplied_only,
                    contactType: type || undefined,
                    fromTs: timeBound(from, 'from'),
                    toTs: timeBound(to, 'to'),
                    contactIds: thread_ids,
                    ...(ads_only ? { adsOnly: true } : {}),
                    ...(hidesPinChats(ctx) ? { excludeHidden: true } : {}),
                    othersOnly: folder === 'others',
                    excludeOthers: folder === 'main',
                    limit,
                    offset,
                });
                return offsetPage((res?.contacts || []).map(mapListedConversation), limit, offset);
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/conversations/:threadId', scope: 'chat:read', tags, operationId: 'getConversation',
            summary: tr('Một hội thoại kèm nhãn và trạng thái ghim'),
            description: tr('Hội thoại bình luận (type = comment) có thêm `post`: bài viết mà khách bình luận.')
                + ' ' + tr('Hội thoại Messenger của Facebook Page có thêm `source` khi biết khách nhắn từ quảng cáo, bài viết hay bình luận nào.'),
            params: threadParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const res = await ctx.call('db:getContactById', { zaloId: acc.id, contactId: ctx.params.threadId });
                if (!res?.contact) notFound(`hội thoại ${ctx.params.threadId}`);
                const [labels, pins] = await Promise.all([
                    ctx.call('db:getThreadLocalLabels', { zaloId: acc.id, threadId: ctx.params.threadId }).catch(() => null),
                    ctx.call('db:getLocalPinnedConversations', { zaloId: acc.id }).catch(() => null),
                ]);
                // Comments make sense only with the post they are about
                const about = isCommentChat(res.contact)
                    ? await ctx.call('fbp:threadPost', { accountId: acc.id, threadId: ctx.params.threadId }).catch(() => null) : null;
                const from = !isCommentChat(res.contact) && acc.channel === FBP_CHANNEL
                    ? await ctx.call('fbp:chatSource', { accountId: acc.id, threadId: ctx.params.threadId }).catch(() => null) : null;
                return {
                    ...mapConversation(res.contact),
                    labels: labels?.labels || [],
                    pinned: (pins?.threadIds || []).map(String).includes(String(ctx.params.threadId)),
                    ...(about?.post ? { post: { post_id: about.post.id, text: about.post.text, link: about.post.link, picture: about.post.picture } } : {}),
                    ...(from?.source ? { source: presentSource(from.source, from.at) } : {}),
                };
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/conversations/:threadId/avatar', scope: 'media:read', tags: ['Media'], operationId: 'getConversationAvatar',
            summary: tr('Ảnh đại diện của một hội thoại mà app đã lưu trên máy (hội thoại có has_avatar_file)'),
            params: threadParams,
            rawResponse: { contentType: 'image/jpeg', description: tr('Ảnh đại diện'), file: true },
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const res = await ctx.call('db:getContactById', { zaloId: acc.id, contactId: ctx.params.threadId });
                const avatar = String(res?.contact?.avatar_url || '');
                const filePath = isLocalMediaUrl(avatar) ? localMediaUrlToPath(avatar, { windows: process.platform === 'win32' }) : '';
                if (!filePath || !/\.(?:jpe?g|png|webp|gif)$/i.test(filePath)) throw new ApiError(404, 'NOT_FOUND', tr('Hội thoại này chưa có ảnh đại diện lưu trên máy'));
                return streamFile(ctx, filePath);
            },
        }),
        route({
            method: 'PATCH', path: '/accounts/:accountId/conversations/:threadId', scope: 'chat:manage', tags, operationId: 'updateConversation',
            summary: tr('Ghim, tắt thông báo, đặt biệt danh (trên Deplao)'),
            description: tr('Các cờ lưu trên Deplao như UI: ghim cục bộ (db:setLocalPinnedConversation), tắt thông báo (db:setContactFlags), biệt danh (db:setContactAlias).'),
            params: threadParams,
            body: s.object({
                pinned: s.boolean().optional(),
                muted: s.boolean().optional(),
                mute_until: s.int().min(0).optional().describe(tr('Epoch ms; 0 = vô thời hạn')),
                alias: s.string().max(100).optional(),
            }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const { pinned, muted, mute_until, alias } = ctx.body;
                if (pinned !== undefined) {
                    await ctx.call('db:setLocalPinnedConversation', { zaloId: acc.id, threadId: ctx.params.threadId, isPinned: pinned });
                }
                if (muted !== undefined) {
                    // Same as appStore.setMuted: indefinitely → is_muted=1; timed → mute_until (is_muted=0).
                    const until = muted ? (mute_until || 0) : 0;
                    await ctx.call('db:setContactFlags', {
                        zaloId: acc.id, contactId: ctx.params.threadId,
                        flags: !muted ? { is_muted: 0, mute_until: 0 } : until ? { is_muted: 0, mute_until: until } : { is_muted: 1, mute_until: 0 },
                    });
                }
                if (alias !== undefined) {
                    await ctx.call('db:setContactAlias', { zaloId: acc.id, contactId: ctx.params.threadId, alias });
                }
                return { updated: true };
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/unread-count', scope: 'chat:read', tags, operationId: 'getUnreadCount',
            summary: tr('Tổng số tin chưa đọc của tài khoản'),
            params: accountParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const res = await ctx.call('db:getUnreadCount', { zaloId: acc.id });
                return { total: Number(res?.total) || 0 };
            },
        }),

        // ── Messages ──────────────────────────────────────────────────────
        route({
            method: 'GET', path: '/accounts/:accountId/conversations/:threadId/messages', scope: 'chat:read', tags, operationId: 'listMessages',
            summary: tr('Tin nhắn của hội thoại, mới → cũ, phân trang bằng `before`'),
            description: tr('Trang sau: gọi lại với `before = pagination.next_before`. Tin cùng mốc thời gian có thể lặp ở ranh giới trang — khử trùng theo `msg_id`.'),
            params: threadParams,
            query: s.object({
                limit: s.int().min(1).max(200).default(50),
                before: s.int().min(0).optional().describe(tr('Chỉ lấy tin có timestamp <= before (epoch ms)')),
                from: timeParam.optional().describe(tr('Chỉ tin từ mốc này (epoch ms hoặc ngày ISO, vd 2026-12-01 = đầu ngày giờ máy)')),
                topic_id: s.string().optional().describe('Telegram forum topic'),
                type: s.string().max(50).optional().describe(tr('Lọc theo msg_type (vd: photo, file)')),
            }),
            response: s.array(messageSchema),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const { limit, before, topic_id, type } = ctx.query;
                const from = timeBound(ctx.query.from, 'from') ?? 0;
                if (type) {
                    const res = await ctx.call('db:getMessagesByType', { zaloId: acc.id, threadId: ctx.params.threadId, msgType: type, limit });
                    const items = (res?.messages || []).map(mapMessage).filter((m: any) => m.timestamp >= from);
                    return paged(items, { limit, has_more: false, next_before: null });
                }
                const res = await ctx.call('db:getMessages', {
                    zaloId: acc.id, threadId: ctx.params.threadId, limit, before: before || 0, topicId: topic_id,
                });
                const rows: any[] = (res?.messages || []).map(mapMessage);
                const items = rows.filter(m => m.timestamp >= from);
                const oldest = items.length ? Math.min(...items.map(m => m.timestamp)) : null;
                // A page that reaches past `from` is the last one
                const more = rows.length >= limit && items.length === rows.length;
                return paged(items, { limit, has_more: more, next_before: more ? oldest : null });
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/conversations/:threadId/messages/:msgId', scope: 'chat:read', tags, operationId: 'getMessage',
            summary: tr('Một tin nhắn'),
            params: messageParams,
            response: messageSchema,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                return mapMessage(await loadMessage(ctx, acc.id, ctx.params.threadId, ctx.params.msgId));
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/conversations/:threadId/messages/:msgId/around', scope: 'chat:read', tags, operationId: 'getMessagesAround',
            summary: tr('Các tin xung quanh một tin (để mở lại ngữ cảnh)'),
            params: messageParams,
            query: s.object({ limit: s.int().min(1).max(100).default(30) }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const row = await loadMessage(ctx, acc.id, ctx.params.threadId, ctx.params.msgId);
                const res = await ctx.call('db:getMessagesAround', {
                    zaloId: acc.id, threadId: ctx.params.threadId, timestamp: row.timestamp, limit: ctx.query.limit,
                });
                return (res?.messages || []).map(mapMessage);
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/messages/search', scope: 'chat:read', tags, operationId: 'searchMessages',
            summary: tr('Tìm tin nhắn theo nội dung (full-text)'),
            params: accountParams,
            query: s.object({
                q: s.string().min(1).max(200).describe(tr('Từ khoá')),
                thread_id: s.string().optional().describe(tr('Chỉ trong một hội thoại')),
                type: threadTypeSchema.optional().describe(tr('Chỉ chat 1-1 (user) hoặc chỉ nhóm (group)')),
                sender: s.enum(['them', 'me'] as const).optional().describe(tr('them = chỉ tin người khác gửi, me = chỉ tin của tài khoản này')),
                from: timeParam.optional().describe(tr('Chỉ tin từ mốc này (epoch ms hoặc ngày ISO, vd 2026-12-01 = đầu ngày giờ máy)')),
                to: timeParam.optional().describe(tr('Chỉ tin đến mốc này (epoch ms hoặc ngày ISO; ngày không kèm giờ = hết ngày đó)')),
                limit: s.int().min(1).max(200).default(50),
            }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                // The filters run in the DB: filtering the account's first page afterwards missed most matches of a busy account
                const { q, thread_id, type, sender, from, to, limit } = ctx.query;
                const res = await ctx.call('db:searchMessages', {
                    zaloId: acc.id, query: q, threadId: thread_id || undefined, threadType: type, sender,
                    fromTs: timeBound(from, 'from'), toTs: timeBound(to, 'to'), limit,
                    ...(hidesPinChats(ctx) ? { excludeHidden: true } : {}),
                });
                const rows: any[] = res?.results || [];
                return rows.slice(0, limit).map(mapMessage);
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/conversations/:threadId/media', scope: 'chat:read', tags, operationId: 'listConversationMedia',
            summary: tr('Ảnh/video, file hoặc link đã chia sẻ trong hội thoại'),
            params: threadParams,
            query: s.object({ kind: s.enum(['media', 'file', 'link'] as const).default('media'), ...pageShape }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const { kind, limit, offset } = ctx.query;
                const base = { zaloId: acc.id, threadId: ctx.params.threadId, limit, offset };
                if (kind === 'link') {
                    const res = await ctx.call('db:getLinks', base);
                    return offsetPage(res?.links || [], limit, offset);
                }
                const res = await ctx.call(kind === 'file' ? 'db:getFileMessages' : 'db:getMediaMessages', base);
                return offsetPage((res?.messages || []).map(mapMessage), limit, offset);
            },
        }),

        // ── Send ───────────────────────────────────────────────────────────
        route({
            method: 'POST', path: '/accounts/:accountId/conversations/:threadId/messages', scope: 'chat:send', tags, operationId: 'sendMessage',
            summary: tr('Gửi tin: văn bản, file/ảnh/video, sticker, link (mọi kênh)'),
            description: [
                tr('Gửi đúng như khi bấm gửi trên app (cùng handler IPC, cùng hàng đợi gửi). Thứ tự: attachments → sticker → link → text.'),
                '',
                tr('File đính kèm KHÔNG nhận đường dẫn trên máy: dùng `upload_id` (POST /media/uploads), `library_uuid` hoặc `url` công khai.'),
                tr('Video Zalo đi qua chuỗi getVideoMeta → uploadVideoThumb → uploadVideoFile → sendVideo như UI.'),
                tr('Hỗ trợ header `Idempotency-Key` để gửi lại an toàn khi mất kết nối.'),
            ].join('\n'),
            params: threadParams,
            body: sendBody,
            examples: {
                request: { text: tr('Đơn #2291 đã giao, cảm ơn anh!'), attachments: [{ upload_id: 'upl_8f1c...' }] },
                response: { channel: 'zalo', thread_id: '8899001122', sent: [{ type: 'file', msg_id: '7712', cli_msg_id: null }, { type: 'text', msg_id: '7713', cli_msg_id: '1760000000123' }] },
            },
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const b = ctx.body;
                if (!b.text && !(b.attachments?.length) && b.sticker_id === undefined && !b.link) {
                    throw new ApiError(400, 'VALIDATION_ERROR', tr('Cần ít nhất một trong text, attachments, sticker_id, link'));
                }
                // Telegram forum topic; undefined (General, other channels) = the ordinary send
                const topicId = actions.telegramTopicId(acc, b.topic_id);
                actions.requireOnline(acc);
                const threadId = ctx.params.threadId;
                const threadType = await threadTypeOf(ctx, acc.id, threadId, b.thread_type);
                const quoteRow = b.quote_msg_id ? await quotedMessage(ctx, acc, threadId, b.quote_msg_id) : undefined;
                const files = [];
                for (const a of b.attachments || []) files.push(await resolveAttachment(ctx, deps, a));

                const sent: any[] = [];
                const record = async (type: string, res: any, extra: Record<string, unknown> = {}): Promise<void> => {
                    sent.push({ type, ...extra, ...extractSentId(res) });
                    await actions.markSentByAgent(ctx, acc, threadId, res);
                };
                // Consecutive images WITHOUT their own caption go out as ONE batch (Telegram album) instead of
                // one message per photo; anything else keeps the per-file path (per-file captions still work).
                for (let index = 0; index < files.length;) {
                    const file = files[index];
                    const isPlainImage = file.kind === 'image' && !file.caption;
                    if (!isPlainImage) {
                        const res = await actions.sendFile(ctx, acc, { threadId, threadType, filePath: file.path, kind: file.kind, caption: file.caption, quoteRow, topicId });
                        await record(file.kind, res);
                        index++;
                        continue;
                    }
                    let end = index;
                    while (end < files.length && files[end].kind === 'image' && !files[end].caption) end++;
                    const run = files.slice(index, end);
                    if (run.length === 1) {
                        const res = await actions.sendFile(ctx, acc, { threadId, threadType, filePath: run[0].path, kind: 'image', quoteRow, topicId });
                        await record('image', res);
                    } else {
                        const res = await actions.sendImages(ctx, acc, { threadId, threadType, filePaths: run.map(f => f.path), quoteRow, topicId });
                        await record('image', res, { count: run.length });
                    }
                    index = end;
                }
                if (b.sticker_id !== undefined) {
                    const res = await actions.sendSticker(ctx, acc, threadId, threadType, b.sticker_id, topicId);
                    await record('sticker', res);
                }
                if (b.link) {
                    const res = await actions.sendLink(ctx, acc, threadId, threadType, b.link.url, b.link.text, topicId);
                    await record('link', res);
                }
                if (b.text) {
                    const res = await actions.sendText(ctx, acc, {
                        threadId, threadType, text: b.text, quoteRow: files.length ? undefined : quoteRow, mentions: b.mentions, topicId,
                    });
                    await record('text', res);
                }
                return { channel: acc.channel, thread_id: threadId, thread_type: threadType, sent };
            },
        }),
        route({
            method: 'POST', path: '/accounts/:accountId/conversations/:threadId/messages/:msgId/forward', scope: 'chat:send', tags, operationId: 'forwardMessage',
            summary: tr('Chuyển tiếp tin sang hội thoại khác (cùng tài khoản)'),
            description: tr('Telegram: chuyển tiếp bằng lệnh của Telegram với mọi loại tin, tin mới ghi "Chuyển tiếp từ …"; nội dung chỉ được gửi lại dạng tin mới khi tin gốc đã bị xoá hoặc nhóm, kênh nguồn chặn chuyển tiếp. Kênh khác: văn bản, ảnh, video, file (gửi lại từ file trên máy như UI), Facebook không có file thì dùng lệnh chuyển tiếp của Facebook. Loại khác trả 422.'),
            params: messageParams,
            body: s.object({
                targets: s.array(s.object({ thread_id: s.id(), thread_type: threadTypeSchema.default('user') })).min(1).max(20),
            }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const row = await loadMessage(ctx, acc.id, ctx.params.threadId, ctx.params.msgId);
                const results = await actions.forward(ctx, acc, row, ctx.body.targets);
                return { forwarded: ctx.body.targets.length, results: results.map(r => extractSentId(r)) };
            },
        }),
        route({
            method: 'POST', path: '/accounts/:accountId/conversations/:threadId/messages/:msgId/reactions', scope: 'chat:send', tags, operationId: 'addReaction',
            summary: tr('Thả reaction (emoji hoặc mã Zalo như HEART, LIKE)'),
            params: messageParams,
            body: s.object({ emoji: s.string().min(1).max(32) }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const row = await loadMessage(ctx, acc.id, ctx.params.threadId, ctx.params.msgId);
                await actions.react(ctx, acc, row, ctx.body.emoji);
                // Per channel, as after a tap in the app (Zalo: its own copy of the reaction is what gets saved)
                await actions.saveOwnReaction(ctx, acc, row, ctx.body.emoji);
                return { reacted: true };
            },
        }),
        route({
            method: 'DELETE', path: '/accounts/:accountId/conversations/:threadId/messages/:msgId/reactions', scope: 'chat:send', tags, operationId: 'removeReaction',
            summary: tr('Gỡ reaction của mình'),
            params: messageParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const row = await loadMessage(ctx, acc.id, ctx.params.threadId, ctx.params.msgId);
                await actions.react(ctx, acc, row, null);
                await actions.saveOwnReaction(ctx, acc, row, null);
                return { removed: true };
            },
        }),
        route({
            method: 'POST', path: '/accounts/:accountId/conversations/:threadId/messages/:msgId/recall', scope: 'chat:manage', tags, operationId: 'recallMessage',
            summary: tr('Thu hồi tin (với mọi người) rồi đánh dấu đã thu hồi trong DB'),
            params: messageParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const row = await loadMessage(ctx, acc.id, ctx.params.threadId, ctx.params.msgId);
                await actions.recall(ctx, acc, row);
                return { recalled: true };
            },
        }),
        route({
            method: 'PATCH', path: '/accounts/:accountId/conversations/:threadId/messages/:msgId', scope: 'chat:send', tags, operationId: 'editMessage',
            summary: tr('Sửa nội dung tin đã gửi (Facebook, Telegram, WhatsApp, Instagram)'),
            params: messageParams,
            body: s.object({ text: s.string().min(1).max(10000) }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const row = await loadMessage(ctx, acc.id, ctx.params.threadId, ctx.params.msgId);
                await actions.editMessage(ctx, acc, row, ctx.body.text);
                return { edited: true };
            },
        }),
        route({
            method: 'DELETE', path: '/accounts/:accountId/conversations/:threadId/messages/:msgId', scope: 'chat:manage', tags, operationId: 'deleteMessageForMe',
            summary: tr('Xoá tin phía mình'),
            description: tr('Zalo: zalo:deleteMessage (onlyMe) rồi đánh dấu trong DB như UI. Kênh khác: chỉ xoá khỏi DB của Deplao.'),
            params: messageParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const row = await loadMessage(ctx, acc.id, ctx.params.threadId, ctx.params.msgId);
                if (acc.channel === CHANNELS.ZALO) {
                    actions.requireOnline(acc);
                    const message = JSON.stringify({
                        data: { msgId: row.msg_id, cliMsgId: row.cli_msg_id || row.msg_id, uidFrom: row.sender_id },
                        threadId: row.thread_id,
                        type: row.thread_type,
                    });
                    await ctx.call('zalo:deleteMessage', { auth: await ctx.zaloAuth(acc.id), message, onlyMe: true });
                    await ctx.call('db:markMessageRecalled', { zaloId: acc.id, msgId: String(row.msg_id), threadId: String(row.thread_id) });
                } else {
                    await ctx.call('db:deleteMessages', { zaloId: acc.id, msgIds: [String(row.msg_id)], threadId: String(row.thread_id) });
                }
                return { deleted: true };
            },
        }),
        route({
            method: 'POST', path: '/accounts/:accountId/conversations/:threadId/messages/:msgId/pin', scope: 'chat:manage', tags, operationId: 'pinMessage',
            summary: tr('Ghim tin trong hội thoại'),
            params: messageParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const row = await loadMessage(ctx, acc.id, ctx.params.threadId, ctx.params.msgId);
                if (acc.channel === CHANNELS.FACEBOOK && acc.online) {
                    await ctx.call('fb:pinMessage', { accountId: acc.id, messageId: String(row.msg_id), threadId: String(row.thread_id) });
                } else if (acc.channel === CHANNELS.TELEGRAM_USER && acc.online) {
                    await ctx.call('telegramUser:pinMessage', { accountId: acc.id, chatId: String(row.thread_id), messageId: String(row.msg_id).replace(/^tg_/, '') });
                } else if (acc.channel === CHANNELS.TELEGRAM_BOT && acc.online) {
                    // A bot without the pin right keeps the pin in Deplao only, as in the app
                    await ctx.call('telegram:pinMessage', { accountId: acc.id, chatId: String(row.thread_id), messageId: String(row.msg_id) }).catch(() => null);
                }
                await ctx.call('db:pinMessage', {
                    zaloId: acc.id,
                    threadId: String(row.thread_id),
                    pin: {
                        msgId: String(row.msg_id), msgType: row.msg_type || 'text', content: row.content || '',
                        previewText: messageText(row).slice(0, 200), previewImage: '', senderId: String(row.sender_id || ''),
                        senderName: '', timestamp: Number(row.timestamp) || Date.now(),
                    },
                });
                return { pinned: true };
            },
        }),
        route({
            method: 'DELETE', path: '/accounts/:accountId/conversations/:threadId/messages/:msgId/pin', scope: 'chat:manage', tags, operationId: 'unpinMessage',
            summary: tr('Bỏ ghim tin'),
            params: messageParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                if (acc.channel === CHANNELS.FACEBOOK && acc.online) {
                    await ctx.call('fb:unpinMessage', { accountId: acc.id, messageId: ctx.params.msgId, threadId: ctx.params.threadId }).catch(() => null);
                } else if (acc.channel === CHANNELS.TELEGRAM_USER && acc.online) {
                    await ctx.call('telegramUser:pinMessage', { accountId: acc.id, chatId: ctx.params.threadId, messageId: ctx.params.msgId.replace(/^tg_/, ''), unpin: true }).catch(() => null);
                } else if (acc.channel === CHANNELS.TELEGRAM_BOT && acc.online) {
                    await ctx.call('telegram:unpinChatMessage', { accountId: acc.id, chatId: ctx.params.threadId, messageId: ctx.params.msgId }).catch(() => null);
                }
                await ctx.call('db:unpinMessage', { zaloId: acc.id, threadId: ctx.params.threadId, msgId: ctx.params.msgId });
                return { unpinned: true };
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/conversations/:threadId/pinned-messages', scope: 'chat:read', tags, operationId: 'listPinnedMessages',
            summary: tr('Tin đã ghim của hội thoại'),
            params: threadParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const res = await ctx.call('db:getPinnedMessages', { zaloId: acc.id, threadId: ctx.params.threadId });
                return res?.pins || [];
            },
        }),
        route({
            method: 'POST', path: '/accounts/:accountId/conversations/:threadId/read', scope: 'chat:manage', tags, operationId: 'markConversationRead',
            summary: tr('Đánh dấu đã đọc (DB + báo "đã xem" lên kênh)'),
            params: threadParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const threadType = await threadTypeOf(ctx, acc.id, ctx.params.threadId);
                const last = await ctx.call('db:getMessages', { zaloId: acc.id, threadId: ctx.params.threadId, limit: 1 });
                await actions.markRead(ctx, acc, ctx.params.threadId, threadType, (last?.messages || [])[0] || null);
                return { read: true };
            },
        }),
        route({
            method: 'POST', path: '/accounts/:accountId/conversations/:threadId/typing', scope: 'chat:send', tags, operationId: 'sendTyping',
            summary: tr('Hiện trạng thái "đang gõ"'),
            params: threadParams,
            body: s.object({
                thread_type: threadTypeSchema.optional(),
                topic_id: s.string().max(32).optional().describe(tr('Bot Telegram: hiện "đang gõ" trong chủ đề (forum topic) này. Kênh khác bỏ qua')),
            }).optional(),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const topicId = actions.telegramTopicId(acc, ctx.body?.topic_id);
                const threadType = await threadTypeOf(ctx, acc.id, ctx.params.threadId, ctx.body?.thread_type);
                await actions.typing(ctx, acc, ctx.params.threadId, threadType, topicId);
                return { typing: true };
            },
        }),

        // ── Drafts ──────────────────────────────────────────────────────────
        route({
            method: 'GET', path: '/accounts/:accountId/conversations/:threadId/draft', scope: 'chat:read', tags, operationId: 'getDraft',
            summary: tr('Tin nháp đang soạn'),
            params: threadParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const res = await ctx.call('db:getDraft', { zaloId: acc.id, threadId: ctx.params.threadId });
                return res?.draft ?? null;
            },
        }),
        route({
            method: 'PUT', path: '/accounts/:accountId/conversations/:threadId/draft', scope: 'chat:manage', tags, operationId: 'saveDraft',
            summary: tr('Lưu tin nháp (hiện trong ô soạn của app)'),
            params: threadParams,
            body: s.object({ content: s.string().max(10000) }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                await ctx.call('db:upsertDraft', { zaloId: acc.id, threadId: ctx.params.threadId, content: ctx.body.content });
                return { saved: true };
            },
        }),
        route({
            method: 'DELETE', path: '/accounts/:accountId/conversations/:threadId/draft', scope: 'chat:manage', tags, operationId: 'deleteDraft',
            summary: tr('Xoá tin nháp'),
            params: threadParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                await ctx.call('db:deleteDraft', { zaloId: acc.id, threadId: ctx.params.threadId });
                return { deleted: true };
            },
        }),

        // ── Attachments of a message ─────────────────────────────────────────
        route({
            method: 'GET', path: '/accounts/:accountId/conversations/:threadId/messages/:msgId/media', scope: 'media:read', tags: ['Media'], operationId: 'downloadMessageMedia',
            summary: tr('Tải file/ảnh/video/ghi âm của một tin (tự tải về máy nếu chưa có)'),
            params: messageParams,
            query: s.object({
                index: s.int().min(0).max(99).default(0).describe(tr('Tệp thứ mấy của tin (Facebook, Facebook Page, Instagram có thể gửi nhiều tệp trong một tin), bắt đầu từ 0')),
            }),
            rawResponse: { contentType: 'application/octet-stream', description: tr('Nội dung file'), file: true },
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const row = await loadMessage(ctx, acc.id, ctx.params.threadId, ctx.params.msgId);
                const index: number = ctx.query.index || 0;
                // Zalo voice notes: the app downloads them in the background when the message arrives (EventBroadcaster), so calling right after the message may not be done yet → download now.
                const kind: string = VOICE_MSG_TYPES.includes(String(row.msg_type || '')) ? 'voice' : actions.forwardKind(row);
                let filePath = '';
                try {
                    const lp = typeof row.local_paths === 'string' ? JSON.parse(row.local_paths || '{}') : (row.local_paths || {});
                    // Facebook / Instagram / Facebook Page keep the files of a message as att_0, att_1...; the first one may also be main / file
                    filePath = index > 0 ? String(lp?.[`att_${index}`] || '') : (actions.storedMediaPath(lp) || String(lp?.att_0 || ''));
                } catch { filePath = ''; }
                const { fetchMedia } = channelActionModule(acc.channel) || {};
                if (fetchMedia && !fileOnDisk(filePath)) filePath = await fetchMedia(ctx, acc, row, index);
                if (index > 0 && !filePath) throw new ApiError(404, 'NOT_FOUND', tr('Tin này không có tệp thứ {{index}} trên máy', { index }));
                if (!filePath && acc.channel === CHANNELS.ZALO && (kind === 'image' || kind === 'video' || kind === 'file' || kind === 'voice')) {
                    const dl = await ctx.call('file:downloadMessageMedia', { zaloId: acc.id, msgId: String(row.msg_id), threadId: String(row.thread_id), kind }, { timeoutMs: 300_000 });
                    filePath = String(dl?.localPath || '');
                }
                // Telegram (user or bot): file not on disk (history message, background download pending or failed, file removed)
                // → the app's own Telegram download, waited for like Zalo above
                if (isAccountChannel(acc, CHANNELS.TELEGRAM_USER, CHANNELS.TELEGRAM_BOT) && !fileOnDisk(filePath) && actions.hasTelegramMedia(row)) {
                    filePath = await actions.downloadTelegramMedia(ctx, acc, row);
                }
                if (!filePath) throw new ApiError(404, 'NOT_FOUND', tr('Tin này không có file trên máy (hoặc link đã hết hạn)'));
                return streamFile(ctx, filePath);
            },
        }),
    ];
}

/** Voice message type (Zalo chat.voice; same as the trigger filter). */
const VOICE_MSG_TYPES = ['chat.voice', 'voice', 'audio'];

function fmtMb(bytes: number): string {
    return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** The stored path still points at a file (relative media/... paths resolve through FileStorageService, like streamFile). */
function fileOnDisk(filePath: string): boolean {
    if (!filePath) return false;
    let abs = filePath;
    try {
        abs = require('../../file/FileStorageService').default.resolveAbsolutePath(filePath);
    } catch { /* test */ }
    return !!abs && fs.existsSync(abs);
}

/**
 * Stream a file on the machine to the response. Relative paths (media/...) are resolved through FileStorageService.
 * Called without HTTP with ctx.binary (plugin) → returns FileContent as base64 (a file larger than maxBytes → 413).
 */
export async function streamFile(ctx: ApiContext, filePath: string, downloadName?: string): Promise<typeof RESPONSE_HANDLED | FileContent> {
    if (!ctx.raw && !ctx.binary) throw new ApiError(400, 'VALIDATION_ERROR', tr('Chỉ tải được qua HTTP'));
    const abs = storedFilePath(filePath);
    if (!abs || !fs.existsSync(abs)) throw new ApiError(404, 'NOT_FOUND', tr('File không còn trên máy'));
    const stat = fs.statSync(abs);
    const name = downloadName || path.basename(abs);
    const { mimeFromName } = require('../UploadStore');
    if (!ctx.raw) {
        const maxBytes = ctx.binary!.maxBytes;
        if (stat.size > maxBytes) {
            throw new ApiError(413, 'PAYLOAD_TOO_LARGE', tr('File {{v1}} lớn hơn giới hạn {{v2}} khi đọc qua ứng dụng — tải qua HTTP API', { v1: fmtMb(stat.size), v2: fmtMb(maxBytes) }));
        }
        const buf = await fs.promises.readFile(abs);
        return { name, mime: mimeFromName(name), size: buf.length, base64: buf.toString('base64') };
    }
    const res = ctx.raw.res;
    res.writeHead(200, {
        'Content-Type': mimeFromName(name),
        'Content-Length': String(stat.size),
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'private, max-age=3600',
    });
    await new Promise<void>((resolve, reject) => {
        const stream = fs.createReadStream(abs);
        stream.on('error', reject);
        stream.on('end', () => resolve());
        stream.pipe(res);
    });
    return RESPONSE_HANDLED;
}

export function isAccountChannel(acc: AccountInfo, ...channels: string[]): boolean {
    return channels.includes(acc.channel);
}
