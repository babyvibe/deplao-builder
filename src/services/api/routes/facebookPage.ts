/**
 * Posts of a Facebook Page and the comments under them. Mirrors the screen "Bài viết của Page"
 * (src/ui/components/chat/facebookPage/posts): the same 'fbp:*' handlers, the same rules.
 *
 * - Whatever is written here is PUBLIC, except the private reply.
 * - What one customer writes under one post, with the answers of the Page, is a conversation too (type "comment"):
 *   listConversations, listMessages and sendMessage work with its thread_id.
 * Test: src/__tests__/api/facebookPagePosts.test.ts
 */
import type { FbpPost, FbpStoredComment } from '../../../models/facebookPage/comments';
import { FBP_COMMENT_REACTIONS } from '../../../shared/facebookPage/reactions';
import { FBP_CHANNEL, FBP_MAX_COMMENT_BYTES } from '../../../shared/facebookPage/ids';
import { tr } from '../../../shared/i18n';
import { requireOnline, unsupported } from '../channels/ChannelActions';
import { s } from '../schema';
import { AccountInfo, ApiContext, ApiError, IpcCallOptions, paged, route, RouteDef } from '../types';
import { ChatRouteDeps, resolveAttachment } from './chat';
import { accountParams } from './common';

const postParams = s.object({ accountId: s.id(), postId: s.id().describe(tr('ID bài viết (post_id)')) });
const commentParams = s.object({ accountId: s.id(), commentId: s.id().describe(tr('ID bình luận (comment_id)')) });
const cursorSchema = s.string().max(200).optional().describe(tr('Trang sau: pagination.next_cursor của lần gọi trước'));

const postSchema = s.object({
    post_id: s.string(), account_id: s.string(), text: s.string(), picture: s.string(), link: s.string().describe(tr('Link mở bài viết trên Facebook')),
    kind: s.string().describe(tr('Loại bài theo cách gọi của Facebook, vd FB_PAGE_POST, FB_AD_POST')),
    posted_at: s.int(), comments_count: s.int().nullable().describe(tr('null = Deplao chưa đọc bình luận của bài này')), reactions_count: s.int(), shares_count: s.int(),
    last_comment_at: s.int().nullable().describe(tr('Lần thay đổi gần nhất trong phần bình luận')), is_read: s.boolean(),
});

const commentFields = {
    comment_id: s.string(), post_id: s.string(), account_id: s.string(),
    thread_id: s.string().nullable().describe(tr('Hội thoại bình luận chứa nó. null = chỉ hiện dưới bài viết (bình luận của chính Page)')),
    parent_id: s.string().nullable().describe(tr('Bình luận mà nó trả lời. null = viết thẳng dưới bài')), depth: s.int(),
    author: s.object({ id: s.string(), name: s.string(), avatar_url: s.string() }), is_page: s.boolean().describe(tr('true = Page viết')),
    text: s.string(),
    attachments: s.array(s.object({ type: s.string(), url: s.string(), preview_url: s.string(), width: s.int().nullable(), height: s.int().nullable() })),
    link: s.string(), timestamp: s.int(),
    is_hidden: s.boolean().describe(tr('Page đã ẩn: chỉ người viết và bạn bè của họ còn thấy')), is_edited: s.boolean(), is_deleted: s.boolean(),
    reactions: s.any().describe(tr('Cảm xúc và số người thả')), own_reaction: s.string().nullable().describe(tr('Cảm xúc của Page')),
    replies_count: s.int(),
    private_reply: s.enum(['can', 'done'] as const).nullable().describe(tr('can = còn nhắn riêng được, done = đã nhắn riêng, null = không nhắn riêng được')),
};
const commentSchema = s.object(commentFields);
const threadSchema = s.object({ ...commentFields, replies: s.array(commentSchema).describe(tr('Các trả lời bên dưới, cũ trước')) });

const pictureInput = s.object({
    upload_id: s.string().optional().describe(tr('ID từ POST /media/uploads')),
    library_uuid: s.string().optional().describe(tr('UUID ảnh trong thư viện media')),
    url: s.string().format('uri').optional().describe(tr('Link ảnh http/https công khai, server tự tải về')),
});
const writeBody = s.object({
    text: s.string().max(FBP_MAX_COMMENT_BYTES).optional().describe(tr('Chữ của bình luận, tối đa 8000 byte UTF-8')),
    picture: pictureInput.optional().describe(tr('Một ảnh gửi kèm: đúng một trong upload_id, library_uuid, url')),
});

const mapPost = (accountId: string, post: FbpPost) => ({
    post_id: post.id, account_id: accountId, text: post.text, picture: post.picture, link: post.link, kind: post.kind, posted_at: post.at,
    comments_count: post.uncounted ? null : post.comments, reactions_count: post.reactions, shares_count: post.shares, last_comment_at: post.changedAt || null, is_read: post.isRead,
});

const mapComment = (accountId: string, c: FbpStoredComment) => ({
    comment_id: c.id, post_id: c.postId, account_id: accountId, thread_id: c.threadId || null, parent_id: c.parentId || null, depth: c.depth ?? 0,
    author: { id: c.author.id, name: c.author.name, avatar_url: c.author.picture }, is_page: c.fromPage, text: c.text,
    attachments: c.files.map(f => ({ type: f.type, url: f.url, preview_url: f.previewUrl || '', width: f.width ?? null, height: f.height ?? null })),
    link: c.link, timestamp: c.at, is_hidden: !!c.hidden, is_edited: !!c.edited, is_deleted: !!c.deleted, reactions: c.reactions || {},
    own_reaction: c.own || null, replies_count: c.answers || 0, private_reply: c.privateReply || null,
});

/** Comments under the post, each with the answers below it. */
const mapThreads = (accountId: string, comments: FbpStoredComment[]) => comments.filter(c => !c.depth).map(root => ({
    ...mapComment(accountId, root), replies: comments.filter(c => c.rootId === root.id && c.id !== root.id).map(c => mapComment(accountId, c)),
}));

/** The service tells why it refuses: the code decides the HTTP status, not the words. */
const RESULT_CODES: NonNullable<IpcCallOptions['codeMap']> = {
    NOT_FOUND: [404, 'NOT_FOUND'],
    BAD_REQUEST: [400, 'VALIDATION_ERROR'],
    UNSUPPORTED: [422, 'CHANNEL_UNSUPPORTED'],
    NOT_CONNECTED: [409, 'ACCOUNT_OFFLINE'],
    TIMEOUT: [504, 'TIMEOUT'],
};

/** `online`: the call needs the Page to be connected (reading what is stored does not). */
async function ask(ctx: ApiContext, name: string, params: Record<string, unknown>, opts: { online?: boolean; timeoutMs?: number } = {}): Promise<{ acc: AccountInfo; res: any }> {
    const acc = await ctx.account(ctx.params.accountId);
    if (acc.channel !== FBP_CHANNEL) unsupported(acc, tr('bài viết và bình luận'));
    if (opts.online) requireOnline(acc);
    return { acc, res: await ctx.call(`fbp:${name}`, { accountId: acc.id, ...params }, { codeMap: RESULT_CODES, timeoutMs: opts.timeoutMs ?? 120_000 }) };
}

/** Text and picture of a comment, checked before anything is asked of Facebook. */
async function draftOf(ctx: ApiContext, deps: ChatRouteDeps): Promise<{ text?: string; filePath?: string }> {
    const { text, picture } = ctx.body;
    if (!text?.trim() && !picture) throw new ApiError(400, 'VALIDATION_ERROR', tr('Cần text hoặc picture'));
    if (!picture) return { text };
    const file = await resolveAttachment(ctx, deps, picture);
    if (file.kind !== 'image') throw new ApiError(400, 'VALIDATION_ERROR', tr('{{name}} không phải ảnh', { name: file.name }));
    return { text, filePath: file.path };
}

export function facebookPageRoutes(deps: ChatRouteDeps): RouteDef[] {
    const tags = ['Bài viết & bình luận'];
    const written = async (ctx: ApiContext, name: string, params: Record<string, unknown>) => {
        const { acc, res } = await ask(ctx, name, params, { online: true, timeoutMs: 180_000 });
        return res?.comment ? mapComment(acc.id, res.comment) : { comment_id: String(res?.commentId || ''), thread_id: res?.threadId || null };
    };
    return [
        // ── Reading ───────────────────────────────────────────────────────
        route({
            method: 'GET', path: '/accounts/:accountId/posts', scope: 'chat:read', tags, operationId: 'listPagePosts',
            summary: tr('Bài viết của Facebook Page'),
            description: tr('Mặc định chỉ các bài có bình luận, bài vừa có thay đổi đứng trước (20 bài mỗi trang). `all=true` lấy mọi bài của Page theo ngày đăng, hỏi thẳng Facebook.'),
            params: accountParams,
            query: s.object({ all: s.boolean().default(false).describe(tr('Lấy cả bài chưa có bình luận')), cursor: cursorSchema }),
            response: s.array(postSchema),
            handler: async ctx => {
                const { acc, res } = await ask(ctx, 'listPosts', { all: ctx.query.all, next: ctx.query.cursor || '' }, { online: ctx.query.all });
                const posts = (res?.posts || []).map((post: FbpPost) => mapPost(acc.id, post));
                return paged(posts, { limit: posts.length, has_more: !!res?.next, next_cursor: res?.next || null });
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/posts/:postId', scope: 'chat:read', tags, operationId: 'getPagePost',
            summary: tr('Một bài viết của Facebook Page'),
            params: postParams,
            response: postSchema,
            handler: async ctx => {
                const { acc, res } = await ask(ctx, 'openPost', { postId: ctx.params.postId });
                return mapPost(acc.id, res.post);
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/posts/:postId/comments', scope: 'chat:read', tags, operationId: 'listPostComments',
            summary: tr('Bình luận của một bài viết, mới trước, kèm các trả lời bên dưới'),
            description: tr('Mỗi trang tối đa 20 bình luận viết thẳng dưới bài, `replies` là các trả lời của nó. Bài mở lần đầu được đọc từ Facebook; trả lời dưới các bình luận cũ có thể đến sau vài giây, gọi lại hoặc dùng listCommentReplies để lấy đủ.'),
            params: postParams,
            query: s.object({ cursor: cursorSchema }),
            response: s.array(threadSchema),
            handler: async ctx => {
                const [, at, id] = /^(\d+)_(\d+)$/.exec(ctx.query.cursor || '') || [];
                if (ctx.query.cursor && !at) throw new ApiError(400, 'VALIDATION_ERROR', tr('cursor không đúng, dùng next_cursor của lần gọi trước'));
                const { acc, res } = await ask(ctx, at ? 'moreComments' : 'openPost', { postId: ctx.params.postId, ...(at ? { before: { at: Number(at), id } } : {}) });
                const threads = mapThreads(acc.id, res?.comments || []);
                const last = threads[threads.length - 1];
                const next = res?.hasOlder && last ? `${last.timestamp}_${last.comment_id}` : null;
                return paged(threads, { limit: 20, has_more: !!next, next_cursor: next });
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/comments/:commentId/replies', scope: 'chat:read', tags, operationId: 'listCommentReplies',
            summary: tr('Một bình luận với mọi trả lời bên dưới, đọc mới từ Facebook'),
            params: commentParams,
            response: threadSchema.nullable(),
            handler: async ctx => {
                const { acc, res } = await ask(ctx, 'loadAnswers', { commentId: ctx.params.commentId }, { online: true });
                return mapThreads(acc.id, res?.comments || [])[0] ?? null;
            },
        }),

        // ── Writing ───────────────────────────────────────────────────────
        route({
            method: 'POST', path: '/accounts/:accountId/posts/:postId/comments', scope: 'chat:send', tags, operationId: 'commentOnPost',
            summary: tr('Viết bình luận dưới bài viết với tên Page (công khai)'),
            params: postParams,
            body: writeBody,
            response: commentSchema,
            examples: { request: { text: tr('Shop còn đủ màu, cả nhà nhắn tin để được tư vấn nhé') } },
            handler: async ctx => written(ctx, 'commentOnPost', { postId: ctx.params.postId, ...(await draftOf(ctx, deps)) }),
        }),
        route({
            method: 'POST', path: '/accounts/:accountId/comments/:commentId/replies', scope: 'chat:send', tags, operationId: 'replyToComment',
            summary: tr('Trả lời một bình luận với tên Page (công khai)'),
            description: tr('Mọi người xem bài viết đều thấy câu trả lời này. Trả lời một bình luận nằm dưới bình luận khác thì Deplao tự nhắc tên người đó ở đầu câu, như trên Facebook.'),
            params: commentParams,
            body: writeBody,
            response: commentSchema,
            examples: { request: { text: tr('Dạ shop đã nhắn tin cho mình rồi ạ') } },
            handler: async ctx => written(ctx, 'answerComment', { commentId: ctx.params.commentId, ...(await draftOf(ctx, deps)) }),
        }),
        route({
            method: 'POST', path: '/accounts/:accountId/comments/:commentId/private-reply', scope: 'chat:send', tags, operationId: 'replyToCommentPrivately',
            summary: tr('Nhắn riêng cho người viết bình luận qua Messenger'),
            description: tr('Facebook chỉ cho nhắn riêng một lần cho mỗi bình luận (`private_reply` = can). Sau đó nhắn tiếp trong hội thoại Messenger `thread_id` trả về.'),
            params: commentParams,
            body: s.object({ text: s.string().min(1).max(2000) }),
            response: s.object({ thread_id: s.string() }),
            handler: async ctx => {
                const { res } = await ask(ctx, 'replyPrivately', { commentId: ctx.params.commentId, text: ctx.body.text }, { online: true });
                return { thread_id: String(res?.threadId || '') };
            },
        }),
        route({
            method: 'PATCH', path: '/accounts/:accountId/comments/:commentId', scope: 'chat:manage', tags, operationId: 'updateComment',
            summary: tr('Ẩn, bỏ ẩn bình luận của khách, hoặc sửa bình luận của Page'),
            description: tr('Mỗi lần một việc: `hidden` cho bình luận của khách (người viết và bạn bè của họ vẫn thấy), `text` cho bình luận của Page (ảnh kèm theo được giữ).'),
            params: commentParams,
            body: s.object({ hidden: s.boolean().optional(), text: s.string().max(FBP_MAX_COMMENT_BYTES).optional() }),
            response: commentSchema,
            handler: async ctx => {
                const { hidden, text } = ctx.body;
                if ((hidden === undefined) === (text === undefined)) throw new ApiError(400, 'VALIDATION_ERROR', tr('Gửi đúng một trong hidden, text'));
                return hidden === undefined
                    ? written(ctx, 'editComment', { commentId: ctx.params.commentId, text })
                    : written(ctx, 'hideComment', { commentId: ctx.params.commentId, hidden });
            },
        }),
        route({
            method: 'DELETE', path: '/accounts/:accountId/comments/:commentId', scope: 'chat:manage', tags, operationId: 'deleteComment',
            summary: tr('Xoá bình luận trên Facebook'),
            description: tr('Xoá với tất cả mọi người, không lấy lại được; các trả lời bên dưới cũng mất. Muốn khách khác không thấy mà vẫn giữ lại thì ẩn (updateComment).'),
            params: commentParams,
            handler: async ctx => {
                await ask(ctx, 'deleteComment', { commentId: ctx.params.commentId }, { online: true });
                return { deleted: true };
            },
        }),
        route({
            method: 'PUT', path: '/accounts/:accountId/comments/:commentId/reaction', scope: 'chat:send', tags, operationId: 'setCommentReaction',
            summary: tr('Thả cảm xúc của Page vào bình luận, hoặc gỡ ra'),
            params: commentParams,
            body: s.object({ emoji: s.string().max(16).describe(tr('{{list}}. Bỏ trống = gỡ cảm xúc', { list: FBP_COMMENT_REACTIONS.join(' ') })) }),
            handler: async ctx => {
                await ask(ctx, 'reactToComment', { commentId: ctx.params.commentId, emoji: ctx.body.emoji }, { online: true });
                return { emoji: ctx.body.emoji || null };
            },
        }),
    ];
}
