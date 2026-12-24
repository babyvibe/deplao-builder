/**
 * Telegram groups and channels: the endpoints only Telegram has (restrictions, titles, invite links, admin log, upgrade), and the
 * Telegram side of the group endpoints every channel shares (groups.ts, groupsExtra.ts call the functions exported here).
 * Mirrors the "Quản lý nhóm" screens (src/ui/components/chat/telegram/manage): same IPC calls, same rules.
 *
 * - A personal account (`telegramUser:*`) can do everything here; a bot (`telegram:*`) only what the Bot API offers.
 * - Times are epoch ms here, seconds on Telegram. People come without a picture: the app keeps it as a file on this machine.
 * - Not offered: handing the group over. It needs the two-step password, which never travels through the API.
 * Test: src/__tests__/api/telegramGroups.test.ts
 */
import { s } from '../schema';
import { AccountInfo, ApiContext, ApiError, IpcCallOptions, paged, route, RouteDef } from '../types';
import { CHANNELS, requireOnline, unsupported } from '../channels/ChannelActions';
import {
    invalidField, mapTelegramSettings, planTelegramSettings, TELEGRAM_SETTING_FIELDS, telegramPermissionFields, telegramPermissionsFromFields,
    telegramPermissionsSchema, telegramRightFields, telegramRightsFromFields, type TelegramSettingStep,
} from '../channels/telegramGroupSettings';
import {
    telegramAdminLogLine, TELEGRAM_ADMIN_LOG_FILTERS, type TelegramAdminLogEvent, type TelegramAdminLogFilter,
} from '../../../shared/telegram/adminLog';
import { telegramAdminRightField, telegramPermissionField } from '../../../shared/telegram/botGroupRights';
import type { TelegramChatApi, TelegramGroupManageApi } from '../../../shared/telegram/groupManageApi';
import {
    allTelegramPermissions, TELEGRAM_INVITE_TITLE_MAX, TELEGRAM_INVITE_USAGE_MAX, TELEGRAM_RANK_MAX, TELEGRAM_RESTRICT_MAX_DAYS,
    telegramInviteDraftError, telegramInviteLinkState, telegramRankError, telegramRestrictUntilError,
    type TelegramAdminEntry, type TelegramGroupPerson, type TelegramInviteDraft, type TelegramInviteLink, type TelegramJoinRequest,
    type TelegramLinkMember, type TelegramMemberStatus, type TelegramRestrictedEntry,
} from '../../../shared/telegram/groupManage';
import type { TelegramChatSettings } from '../../../shared/telegram/telegramQuickModel';
import { tr } from '../../../shared/i18n';

const groupParams = s.object({ accountId: s.id(), groupId: s.id().describe(tr('ID nhóm (thread_id)')) });
const memberParams = s.object({ accountId: s.id(), groupId: s.id(), userId: s.id() });
const linkParams = s.object({
    accountId: s.id(), groupId: s.id(),
    link: s.id().describe(tr('Mã của link (`code`), hoặc cả link đã mã hoá URL')),
});

export function isTelegramAccount(acc: AccountInfo): boolean {
    return acc.channel === CHANNELS.TELEGRAM_USER || acc.channel === CHANNELS.TELEGRAM_BOT;
}

// ─── Calling ──────────────────────────────────────────────────────────────────

const RESULT_CODES: NonNullable<IpcCallOptions['codeMap']> = {
    NOT_PARTICIPANT: [404, 'NOT_FOUND'],
    UNRESOLVED: [404, 'NOT_FOUND'],
    BOT_NOT_IN_CHAT: [404, 'NOT_FOUND'],
    // Upgrading the group first makes the same request work
    BASIC_GROUP: [409, 'CONFLICT'],
};

type GroupCall = keyof TelegramGroupManageApi | keyof TelegramChatApi | 'deleteChat' | 'setChatUsername';

/** One name for both kinds of accounts: `telegramUser:<name>` or `telegram:<name>`. */
export function telegramGroupCall(ctx: ApiContext, acc: AccountInfo, name: GroupCall, params: Record<string, unknown>, opts: IpcCallOptions = {}): Promise<any> {
    requireOnline(acc);
    const prefix = acc.channel === CHANNELS.TELEGRAM_BOT ? 'telegram' : 'telegramUser';
    return ctx.call(`${prefix}:${name}`, { accountId: acc.id, ...params }, { codeMap: RESULT_CODES, ...opts });
}

/** Things the Bot API does not have. */
export function telegramPersonalOnly(acc: AccountInfo, action: string): void {
    if (acc.channel === CHANNELS.TELEGRAM_BOT) {
        throw new ApiError(422, 'CHANNEL_UNSUPPORTED', tr('Telegram không cho bot {{action}}. Dùng tài khoản Telegram cá nhân.', { action }));
    }
    if (acc.channel !== CHANNELS.TELEGRAM_USER) unsupported(acc, action);
}

function telegramOnly(acc: AccountInfo, action: string): void {
    if (!isTelegramAccount(acc)) unsupported(acc, action);
}

// ─── Values ───────────────────────────────────────────────────────────────────

/** Unix seconds → epoch ms; 0 = never / forever → null. */
const toMs = (seconds: number): number | null => (seconds ? seconds * 1000 : null);
/** Never rounds a time down to 0: that would turn "already over" into "forever". */
const toSeconds = (ms: number | undefined): number => (ms ? Math.max(1, Math.floor(ms / 1000)) : 0);
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/** Title of an admin / tag of a member, checked with the rule of the app. */
function titleOf(value: string): string {
    const title = value.trim();
    const problem = telegramRankError(title);
    if (problem) invalidField('title', problem);
    return title;
}

function publicPerson(person: TelegramGroupPerson) {
    return { user_id: person.id, display_name: person.name, username: person.username, is_bot: person.isBot };
}

function publicAdmin(admin: TelegramAdminEntry) {
    return {
        ...publicPerson(admin), is_owner: admin.creator, title: admin.rank, rights: telegramRightFields(admin.rights),
        promoted_by: admin.promotedBy || null, can_edit: admin.canEdit,
    };
}

function publicRestricted(entry: TelegramRestrictedEntry) {
    return {
        ...publicPerson(entry), permissions: telegramPermissionFields(entry.permissions), until: toMs(entry.untilDate),
        restricted_at: toMs(entry.date), restricted_by: entry.by || null, left: entry.left,
    };
}

function publicBlocked(entry: TelegramRestrictedEntry) {
    return { ...publicPerson(entry), blocked_at: toMs(entry.date), blocked_by: entry.by || null };
}

function publicStatus(status: TelegramMemberStatus) {
    switch (status.kind) {
        case 'creator':
        case 'admin': {
            const { is_owner: _owner, ...admin } = publicAdmin(status.admin);
            return { status: status.kind === 'creator' ? 'owner' : 'admin', ...admin };
        }
        case 'restricted':
            return { status: 'restricted', ...publicRestricted(status.restricted) };
        case 'removed':
            return { status: 'blocked', ...publicBlocked(status.restricted) };
        case 'member':
            return { status: 'member', ...publicPerson(status.person), title: status.rank };
        default:
            return { status: 'left', ...publicPerson(status.person) };
    }
}

const INVITE_LINK = /^(?:(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.(?:me|dog)\/(?:joinchat\/|\+)|\+)?([\w-]{6,100})(?:[/?#].*)?$/i;

/**
 * Code of an invite link: `AbC…`, `+AbC…`, `https://t.me/+AbC…` and `t.me/joinchat/AbC…` are the same link. '' = not one, like the
 * public address of a group (`t.me/name`).
 */
export function telegramInviteCode(value: string): string {
    return INVITE_LINK.exec(String(value || '').trim())?.[1] || '';
}

function inviteLinkOf(value: string, where: 'params' | 'query' = 'params'): string {
    const code = telegramInviteCode(value);
    if (!code) invalidField('link', tr('Không đúng dạng t.me/+…'), where);
    return `https://t.me/+${code}`;
}

/** A bot is not told how many people used a link: null, not 0. */
function publicLink(link: TelegramInviteLink, acc: AccountInfo) {
    return {
        code: telegramInviteCode(link.link), link: link.link, name: link.title, is_main: link.permanent,
        status: telegramInviteLinkState(link, nowSeconds()),
        join_approval: link.requestNeeded, expires_at: toMs(link.expireDate), member_limit: link.usageLimit || null,
        joined_count: acc.channel === CHANNELS.TELEGRAM_BOT ? null : link.usage, pending_count: link.requested, created_at: toMs(link.date),
        created_by: { user_id: link.adminId, display_name: link.adminName },
    };
}

/** Body of a new / changed invite link; only the fields that were sent. */
function linkDraft(body: { name?: string; expires_at?: number; member_limit?: number; join_approval?: boolean }): Partial<TelegramInviteDraft> {
    if (body.join_approval && body.member_limit) invalidField('member_limit', tr('Link cần duyệt không giới hạn số người, chọn một trong hai'));
    const draft: Partial<TelegramInviteDraft> = {
        ...(body.name !== undefined ? { title: body.name.trim() } : {}),
        ...(body.expires_at !== undefined ? { expireDate: toSeconds(body.expires_at) } : {}),
        ...(body.member_limit !== undefined ? { usageLimit: body.member_limit } : {}),
        ...(body.join_approval !== undefined ? { requestNeeded: body.join_approval } : {}),
    };
    const problem = telegramInviteDraftError({ title: '', expireDate: 0, usageLimit: 0, requestNeeded: false, ...draft }, nowSeconds());
    if (problem) invalidField({ title: 'name', expireDate: 'expires_at', usageLimit: 'member_limit' }[problem.field], problem.error);
    return draft;
}

const linkShape = {
    name: s.string().max(TELEGRAM_INVITE_TITLE_MAX).optional().describe(tr('Tên để nhận ra link, chỉ quản trị viên thấy')),
    expires_at: s.timestamp().optional().describe(tr('Epoch ms, 0 = không hết hạn')),
    member_limit: s.int().min(0).max(TELEGRAM_INVITE_USAGE_MAX).optional().describe(tr('Số người vào được bằng link này, 0 = không giới hạn')),
    join_approval: s.boolean().optional().describe(tr('Người bấm link phải chờ duyệt')),
};

// ─── Paging by position ───────────────────────────────────────────────────────
// Telegram pages these lists by the date and id of the last row: `cursor` carries both.

const cursorSchema = s.string().max(200).optional().describe(tr('Trang sau: pagination.next_cursor của lần gọi trước'));
const pageLimit = s.int().min(1).max(100).default(50).describe(tr('Số bản ghi tối đa, từ 1 đến 100'));

function readCursor(cursor: string | undefined): { date: number; id: string } | null {
    if (!cursor) return null;
    const match = /^(\d{1,12})_([\w-]+)$/.exec(cursor);
    return match ? { date: Number(match[1]), id: match[2] } : invalidField('cursor', tr('Sai định dạng'), 'query');
}

function cursorPage<T>(items: T[], limit: number, next: string | null, total?: number) {
    return paged(items, { limit, ...(total !== undefined ? { total } : {}), has_more: !!next, next_cursor: next });
}

function personPage<T>(items: T[], limit: number, answer: { total?: number; next?: { date: number; userId: string } | null }) {
    return cursorPage(items, limit, answer.next ? `${answer.next.date}_${answer.next.userId}` : null, Number(answer.total) || 0);
}

const personOffset = (cursor: string | undefined) => {
    const from = readCursor(cursor);
    return from ? { offset: { date: from.date, userId: from.id } } : {};
};

// ─── Telegram side of the shared group endpoints ──────────────────────────────

async function readSettings(ctx: ApiContext, acc: AccountInfo, chatId: string): Promise<TelegramChatSettings> {
    return (await telegramGroupCall(ctx, acc, 'getChatSettings', { chatId })).settings;
}

export async function getTelegramSettings(ctx: ApiContext, acc: AccountInfo, chatId: string) {
    return mapTelegramSettings(await readSettings(ctx, acc, chatId));
}

function runSettingStep(ctx: ApiContext, acc: AccountInfo, chatId: string, step: TelegramSettingStep): Promise<any> {
    switch (step.kind) {
        case 'about': return telegramGroupCall(ctx, acc, 'editChatAbout', { chatId, about: step.about });
        case 'username': return telegramGroupCall(ctx, acc, 'setChatUsername', { chatId, username: step.username });
        default: return telegramGroupCall(ctx, acc, 'updateChatSetting', { chatId, change: step.change });
    }
}

/** PATCH …/settings: everything is checked first, then changed one by one. A failure midway says what is already done. */
export async function updateTelegramSettings(ctx: ApiContext, acc: AccountInfo, chatId: string, body: Record<string, any>) {
    const names = Object.keys(body).filter(name => body[name] !== undefined);
    const foreign = names.filter(name => !TELEGRAM_SETTING_FIELDS.includes(name));
    if (foreign.length) throw new ApiError(422, 'CHANNEL_UNSUPPORTED', tr('Telegram không có cài đặt: {{names}}', { names: foreign.join(', ') }));
    if (!names.length) throw new ApiError(400, 'VALIDATION_ERROR', tr('Không có cài đặt nào để đổi'));

    const before = await readSettings(ctx, acc, chatId);
    const steps = planTelegramSettings(body, before);
    const applied: string[] = [];
    /** Settings after the last change; the calls for description and username do not return them. */
    let after: TelegramChatSettings | null = steps.length ? null : before;
    for (const step of steps) {
        try {
            const answer = await runSettingStep(ctx, acc, chatId, step);
            after = answer?.settings || null;
            applied.push(...step.fields);
        } catch (err: any) {
            if (!applied.length || !(err instanceof ApiError)) throw err;
            throw new ApiError(err.status, err.code, tr('Đã đổi {{done}}, nhưng {{failed}} bị lỗi: {{error}}', {
                done: applied.join(', '), failed: step.fields.join(', '), error: err.message,
            }), { applied, failed: step.fields });
        }
    }
    return mapTelegramSettings(after || await readSettings(ctx, acc, chatId));
}

export async function addTelegramAdmin(ctx: ApiContext, acc: AccountInfo, chatId: string, body: { user_id: string; rights?: Record<string, boolean>; title?: string }) {
    await telegramGroupCall(ctx, acc, 'setAdminRights', {
        chatId, userId: body.user_id,
        rights: body.rights ? telegramRightsFromFields(body.rights) : 'default',
        ...(body.title !== undefined ? { rank: titleOf(body.title) } : {}),
    });
}

export async function listTelegramPending(ctx: ApiContext, acc: AccountInfo, chatId: string, query: { limit: number; cursor?: string; search?: string; link?: string }) {
    telegramPersonalOnly(acc, tr('xem danh sách người xin vào'));
    const answer = await telegramGroupCall(ctx, acc, 'getJoinRequests', {
        chatId, limit: query.limit, ...personOffset(query.cursor),
        ...(query.link ? { link: inviteLinkOf(query.link, 'query') } : query.search ? { query: query.search } : {}),
    });
    const items = (answer.requests as TelegramJoinRequest[] || []).map(person => ({
        ...publicPerson(person), avatar_url: '', bio: person.about, requested_at: toMs(person.date),
        // Telegram does not ask a question: same fields as Zalo, always empty
        answer: null, answers: [],
    }));
    return personPage(items, query.limit, answer);
}

/** Same answer as the other channels: one result per person, also when Telegram refuses all of them. */
export async function reviewTelegramPending(ctx: ApiContext, acc: AccountInfo, chatId: string, userIds: string[], approve: boolean) {
    requireOnline(acc);
    let failed = new Map<string, string>();
    try {
        const answer = await telegramGroupCall(ctx, acc, 'reviewJoinRequests', { chatId, userIds, approve }, { timeoutMs: 120_000 });
        failed = new Map((answer.failed || []).map((item: { userId: string; error: string }) => [String(item.userId), item.error]));
    } catch (err: any) {
        failed = new Map(userIds.map(id => [id, err?.message || String(err)]));
    }
    return {
        approved: approve,
        results: userIds.map(id => (failed.has(id) ? { user_id: id, ok: false, error: failed.get(id) } : { user_id: id, ok: true })),
    };
}

async function listRestricted(ctx: ApiContext, acc: AccountInfo, chatId: string, kind: 'restricted' | 'removed', query: { limit: number; offset: number; search?: string }) {
    const answer = await telegramGroupCall(ctx, acc, 'getRestrictedMembers', {
        chatId, kind, limit: query.limit, offset: query.offset, ...(query.search ? { query: query.search } : {}),
    });
    const members: TelegramRestrictedEntry[] = answer.members || [];
    const next = typeof answer.next === 'number' ? answer.next : null;
    const toPublic: (entry: TelegramRestrictedEntry) => Record<string, unknown> = kind === 'removed' ? publicBlocked : publicRestricted;
    return paged(members.map(entry => toPublic(entry)), {
        limit: query.limit, offset: query.offset, total: Number(answer.total) || 0, has_more: next !== null, next_offset: next,
    });
}

export function listTelegramBlocked(ctx: ApiContext, acc: AccountInfo, chatId: string, query: { limit: number; offset: number; search?: string }) {
    telegramPersonalOnly(acc, tr('xem danh sách người bị chặn'));
    return listRestricted(ctx, acc, chatId, 'removed', query);
}

/** Paging of blocked / restricted people; Zalo ignores it. */
export const telegramPeopleQuery = {
    limit: s.int().min(1).max(200).default(100).describe(tr('Telegram: số người tối đa mỗi trang, từ 1 đến 200')),
    offset: s.int().min(0).default(0).describe(tr('Telegram: bỏ qua N người đầu')),
    search: s.string().max(100).optional().describe(tr('Telegram: tìm theo tên')),
};

export const telegramPendingQuery = {
    limit: s.int().min(1).max(100).default(50).describe(tr('Telegram: số người tối đa mỗi trang, từ 1 đến 100')),
    cursor: s.string().max(200).optional().describe(tr('Telegram: trang sau, lấy từ pagination.next_cursor')),
    search: s.string().max(100).optional().describe(tr('Telegram: tìm theo tên')),
    link: s.string().max(200).optional().describe(tr('Telegram: chỉ người xin vào qua link mời này')),
};

// ─── Admin log ────────────────────────────────────────────────────────────────

const camelToSnake = (name: string) => name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);

/** Structured part of a log line: snake_case, times in ms, permissions and rights by their Bot API names. */
function publicLogData(action: TelegramAdminLogEvent['action']): Record<string, unknown> {
    const { type, ...rest } = action as { type: string } & Record<string, any>;
    const rename = type === 'admin' ? telegramAdminRightField : telegramPermissionField;
    return Object.fromEntries(Object.entries(rest).map(([key, value]) => {
        if (key === 'untilDate') return ['until', toMs(Number(value) || 0)];
        if ((key === 'gained' || key === 'lost') && Array.isArray(value)) return [key, value.map(item => rename(item as never) || item)];
        return [camelToSnake(key), value];
    }));
}

const LOG_FILTERS = Object.keys(TELEGRAM_ADMIN_LOG_FILTERS) as TelegramAdminLogFilter[];

// ─── Endpoints ────────────────────────────────────────────────────────────────

export function telegramGroupRoutes(): RouteDef[] {
    const tags = ['Nhóm'];
    return [
        route({
            method: 'GET', path: '/accounts/:accountId/groups/:groupId/admins', scope: 'chat:read', tags, operationId: 'listGroupAdmins',
            summary: tr('Quản trị viên của nhóm Telegram: quyền, chức danh, ai đã thêm'),
            description: tr('Tên quyền giống Bot API của Telegram. Với Zalo, xem `creatorId` và `adminIds` trong `GET …/groups/{groupId}`.'),
            params: groupParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                telegramOnly(acc, tr('xem quyền của từng quản trị viên'));
                const answer = await telegramGroupCall(ctx, acc, 'getGroupAdminDetails', { chatId: ctx.params.groupId });
                return (answer.admins as TelegramAdminEntry[] || []).map(publicAdmin);
            },
        }),

        // ── One member ───────────────────────────────────────────────────
        route({
            method: 'GET', path: '/accounts/:accountId/groups/:groupId/members/:userId', scope: 'chat:read', tags, operationId: 'getGroupMember',
            summary: tr('Một người đang là gì trong nhóm Telegram'),
            description: tr('`status`: owner, admin, member, restricted (bị hạn chế), blocked (bị chặn) hoặc left (không ở trong nhóm). Dùng để kiểm tra khách còn trong nhóm hay không.'),
            params: memberParams,
            examples: { response: { status: 'member', user_id: '123456789', display_name: 'Lan Nguyễn', username: 'lannguyen', is_bot: false, title: '' } },
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                telegramOnly(acc, tr('xem một thành viên'));
                const answer = await telegramGroupCall(ctx, acc, 'getGroupMemberStatus', { chatId: ctx.params.groupId, userId: ctx.params.userId });
                return publicStatus(answer.status);
            },
        }),
        route({
            method: 'PUT', path: '/accounts/:accountId/groups/:groupId/members/:userId/restrictions', scope: 'chat:manage', tags, operationId: 'restrictGroupMember',
            summary: tr('Hạn chế một thành viên Telegram: tắt tiếng, cấm gửi ảnh, cấm thêm người…'),
            description: tr('Thay toàn bộ hạn chế cũ của người này. Chỉ siêu nhóm mới có. Tên quyền giống Bot API của Telegram, false = không được làm.'),
            params: memberParams,
            body: s.object({
                permissions: telegramPermissionsSchema().optional()
                    .describe(tr('Quyền không ghi thì vẫn được phép. Bỏ trống cả mục này = chỉ được đọc tin')),
                until: s.timestamp().optional()
                    .describe(tr('Epoch ms, tự gỡ khi tới giờ, tối đa {{count}} ngày. Bỏ trống = tới khi gỡ', { count: TELEGRAM_RESTRICT_MAX_DAYS })),
            }),
            examples: { request: { permissions: { can_send_photos: false, can_send_videos: false }, until: 1767225600000 }, response: { restricted: true, until: 1767225600000 } },
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                telegramOnly(acc, tr('hạn chế từng thành viên'));
                const permissions = ctx.body.permissions ? telegramPermissionsFromFields(ctx.body.permissions) : allTelegramPermissions(false);
                if (!Object.values(permissions).includes(false)) {
                    invalidField('permissions', tr('Ghi ít nhất một quyền là false. Muốn gỡ hạn chế thì gọi DELETE'));
                }
                const untilDate = toSeconds(ctx.body.until);
                const problem = telegramRestrictUntilError(untilDate, nowSeconds());
                if (problem) invalidField('until', problem);
                await telegramGroupCall(ctx, acc, 'restrictMember', { chatId: ctx.params.groupId, userId: ctx.params.userId, permissions, untilDate });
                return { restricted: true, until: toMs(untilDate) };
            },
        }),
        route({
            method: 'DELETE', path: '/accounts/:accountId/groups/:groupId/members/:userId/restrictions', scope: 'chat:manage', tags, operationId: 'unrestrictGroupMember',
            summary: tr('Gỡ hạn chế của một thành viên Telegram'),
            params: memberParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                telegramOnly(acc, tr('hạn chế từng thành viên'));
                await telegramGroupCall(ctx, acc, 'restrictMember', { chatId: ctx.params.groupId, userId: ctx.params.userId, permissions: null });
                return { restricted: false };
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/groups/:groupId/restricted-members', scope: 'chat:read', tags, operationId: 'listRestrictedGroupMembers',
            summary: tr('Thành viên đang bị hạn chế trong nhóm Telegram'),
            params: groupParams,
            query: s.object(telegramPeopleQuery),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                telegramPersonalOnly(acc, tr('xem danh sách người bị hạn chế'));
                return listRestricted(ctx, acc, ctx.params.groupId, 'restricted', ctx.query as { limit: number; offset: number; search?: string });
            },
        }),
        route({
            method: 'PUT', path: '/accounts/:accountId/groups/:groupId/members/:userId/title', scope: 'chat:manage', tags, operationId: 'setGroupMemberTitle',
            summary: tr('Đặt chức danh của quản trị viên hoặc nhãn của thành viên (Telegram)'),
            params: memberParams,
            body: s.object({ title: s.string().max(TELEGRAM_RANK_MAX * 2).describe(tr('Tối đa {{max}} ký tự, không emoji. Chuỗi rỗng = bỏ', { max: TELEGRAM_RANK_MAX })) }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                telegramOnly(acc, tr('đặt chức danh'));
                const title = titleOf(ctx.body.title);
                await telegramGroupCall(ctx, acc, 'setMemberRank', { chatId: ctx.params.groupId, userId: ctx.params.userId, rank: title });
                return { title };
            },
        }),
        route({
            method: 'DELETE', path: '/accounts/:accountId/groups/:groupId/members/:userId/messages', scope: 'chat:manage', tags, operationId: 'deleteGroupMemberMessages',
            summary: tr('Xoá mọi tin một người đã gửi trong siêu nhóm Telegram, với tất cả mọi người'),
            description: tr('Không thể hoàn tác, bắt buộc `?confirm=true`. Deplao giữ bản sao và đánh dấu đã xoá.'),
            params: memberParams,
            query: s.object({ confirm: s.boolean().default(false) }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                telegramPersonalOnly(acc, tr('xoá mọi tin của một người'));
                if (!ctx.query.confirm) throw new ApiError(400, 'VALIDATION_ERROR', tr('Xoá mọi tin của một người không thể hoàn tác, gửi kèm confirm=true'));
                const answer = await telegramGroupCall(ctx, acc, 'deleteMemberMessages', { chatId: ctx.params.groupId, userId: ctx.params.userId }, { timeoutMs: 300_000 });
                return { deleted: true, marked_in_app: Number(answer.marked) || 0 };
            },
        }),

        // ── Invite links ─────────────────────────────────────────────────
        route({
            method: 'GET', path: '/accounts/:accountId/groups/:groupId/invite-links', scope: 'chat:manage', tags, operationId: 'listGroupInviteLinks',
            summary: tr('Các link mời của nhóm Telegram và số người đã vào qua từng link'),
            description: tr('Link của chính tài khoản, mới trước. Chủ nhóm xem được link của quản trị viên khác bằng `admin_id`. Link chính lấy nhanh bằng `GET …/invite-link`.'),
            params: groupParams,
            query: s.object({
                revoked: s.boolean().default(false).describe(tr('true = các link đã thu hồi')),
                admin_id: s.id().optional().describe(tr('Link do quản trị viên này tạo')),
                limit: pageLimit, cursor: cursorSchema,
            }),
            examples: {
                response: [{
                    code: 'AbCdEfGhIjKlMnOp', link: 'https://t.me/+AbCdEfGhIjKlMnOp', name: tr('Quảng cáo Facebook'), is_main: false, status: 'active', join_approval: false,
                    expires_at: null, member_limit: null, joined_count: 128, pending_count: 0, created_at: 1764547200000,
                    created_by: { user_id: '123456789', display_name: 'Shop Hoa' },
                }],
            },
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                telegramPersonalOnly(acc, tr('xem danh sách link mời'));
                const from = readCursor(ctx.query.cursor);
                const answer = await telegramGroupCall(ctx, acc, 'getInviteLinks', {
                    chatId: ctx.params.groupId, revoked: ctx.query.revoked, limit: ctx.query.limit,
                    ...(ctx.query.admin_id ? { adminId: ctx.query.admin_id } : {}),
                    ...(from ? { offset: { date: from.date, link: `https://t.me/+${from.id}` } } : {}),
                });
                const next = answer.next ? `${answer.next.date}_${telegramInviteCode(answer.next.link)}` : null;
                return cursorPage((answer.links as TelegramInviteLink[] || []).map(link => publicLink(link, acc)), ctx.query.limit, next, Number(answer.total) || 0);
            },
        }),
        route({
            method: 'POST', path: '/accounts/:accountId/groups/:groupId/invite-links', scope: 'chat:manage', tags, operationId: 'createGroupInviteLink',
            summary: tr('Tạo thêm một link mời vào nhóm Telegram'),
            description: tr('Mỗi nơi quảng cáo một link có tên riêng thì đếm được bao nhiêu người vào từ nơi đó (`joined_count`). Bot cũng tạo được, ví dụ mỗi khách một link dùng 1 lần (`member_limit: 1`), nhưng không xem lại được danh sách nên cần lưu `link` trả về.'),
            params: groupParams,
            body: s.object(linkShape),
            examples: { request: { name: tr('Quảng cáo Facebook'), member_limit: 500 } },
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                telegramOnly(acc, tr('tạo thêm link mời'));
                const answer = await telegramGroupCall(ctx, acc, 'saveInviteLink', { chatId: ctx.params.groupId, draft: linkDraft(ctx.body) });
                return publicLink(answer.link, acc);
            },
        }),
        route({
            method: 'PATCH', path: '/accounts/:accountId/groups/:groupId/invite-links/:link', scope: 'chat:manage', tags, operationId: 'updateGroupInviteLink',
            summary: tr('Sửa một link mời Telegram'),
            description: tr('Chỉ gửi trường cần đổi. Link chính (`is_main`) chỉ đổi được tên.'),
            params: linkParams,
            body: s.object(linkShape),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                if (acc.channel === CHANNELS.TELEGRAM_BOT) {
                    throw new ApiError(422, 'CHANNEL_UNSUPPORTED', tr('Bot không đọc lại được link đã tạo nên không sửa từng mục được. Thu hồi link này rồi tạo link mới.'));
                }
                telegramPersonalOnly(acc, tr('sửa link mời'));
                const draft = linkDraft(ctx.body);
                if (!Object.keys(draft).length) throw new ApiError(400, 'VALIDATION_ERROR', tr('Không có gì để đổi'));
                const answer = await telegramGroupCall(ctx, acc, 'saveInviteLink', { chatId: ctx.params.groupId, link: inviteLinkOf(ctx.params.link), draft });
                return publicLink(answer.link, acc);
            },
        }),
        route({
            method: 'DELETE', path: '/accounts/:accountId/groups/:groupId/invite-links/:link', scope: 'chat:manage', tags, operationId: 'revokeGroupInviteLink',
            summary: tr('Thu hồi một link mời Telegram, link ngừng hoạt động ngay'),
            description: tr('Thu hồi link chính thì Telegram tạo ngay link chính mới, trả ở `replacement`. Bot chỉ thu hồi được link do chính bot tạo.'),
            params: linkParams,
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                telegramOnly(acc, tr('thu hồi link mời'));
                const answer = await telegramGroupCall(ctx, acc, 'stopInviteLink', { chatId: ctx.params.groupId, link: inviteLinkOf(ctx.params.link) });
                return { revoked: true, replacement: answer.replacement ? publicLink(answer.replacement, acc) : null };
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/groups/:groupId/invite-links/:link/members', scope: 'chat:read', tags, operationId: 'listGroupInviteLinkMembers',
            summary: tr('Ai đã vào nhóm Telegram qua một link mời'),
            params: linkParams,
            query: s.object({ limit: pageLimit, cursor: cursorSchema }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                telegramPersonalOnly(acc, tr('xem người vào qua link mời'));
                const answer = await telegramGroupCall(ctx, acc, 'getInviteLinkMembers', {
                    chatId: ctx.params.groupId, link: inviteLinkOf(ctx.params.link), limit: ctx.query.limit, ...personOffset(ctx.query.cursor),
                });
                const items = (answer.members as TelegramLinkMember[] || []).map(person => ({
                    ...publicPerson(person), joined_at: toMs(person.date), approved_by: person.approvedBy || null,
                }));
                return personPage(items, ctx.query.limit, answer);
            },
        }),

        // ── Admin log, upgrade ───────────────────────────────────────────
        route({
            method: 'GET', path: '/accounts/:accountId/groups/:groupId/admin-log', scope: 'chat:manage', tags, operationId: 'listGroupAdminLog',
            summary: tr('Nhật ký quản trị của nhóm Telegram trong 48 giờ gần nhất'),
            description: tr('Ai đổi cài đặt, xoá tin, thêm hay chặn người. `text` và `detail` là câu đọc được ngay, `data` là dữ liệu để xử lý tự động.'),
            params: groupParams,
            query: s.object({
                types: s.array(s.enum(LOG_FILTERS)).optional().describe(tr('Chỉ lấy các loại này, cách nhau bằng dấu phẩy')),
                admin_ids: s.array(s.id()).max(50).optional().describe(tr('Chỉ thao tác của những quản trị viên này')),
                search: s.string().max(100).optional(),
                limit: pageLimit, cursor: cursorSchema,
            }),
            examples: {
                response: [{
                    event_id: '1234567890', time: 1766400000000, actor: { user_id: '123456789', display_name: 'Minh', username: 'minh', is_bot: false },
                    type: 'ban', text: tr('Xoá {{name}} khỏi nhóm', { name: 'Hoa Mai' }), detail: null, data: { target: 'Hoa Mai', state: 'removed', until: null, lost: [], gained: [] },
                }],
            },
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                telegramPersonalOnly(acc, tr('xem nhật ký quản trị'));
                const { types, admin_ids: adminIds, search, limit, cursor } = ctx.query;
                if (cursor && !/^\d{1,20}$/.test(cursor)) invalidField('cursor', tr('Sai định dạng'), 'query');
                const chatId = ctx.params.groupId;
                const answer = await telegramGroupCall(ctx, acc, 'getAdminLog', {
                    chatId, limit,
                    ...(types?.length ? { filters: types } : {}), ...(adminIds?.length ? { adminIds } : {}),
                    ...(search ? { query: search } : {}), ...(cursor ? { beforeId: cursor } : {}),
                });
                // "nhóm" or "kênh" in the sentences: the kind saved with the conversation is enough
                const contact = (await ctx.call('db:getContactById', { zaloId: acc.id, contactId: chatId }).catch(() => null))?.contact;
                const peerType = String(contact?.telegram_peer_type || 'supergroup');
                const items = (answer.events as TelegramAdminLogEvent[] || []).map(event => {
                    const line = telegramAdminLogLine(event.action, peerType);
                    return {
                        event_id: event.id, time: event.date, actor: publicPerson(event.actor), type: event.action.type,
                        text: line.text, detail: line.detail || null, data: publicLogData(event.action),
                    };
                });
                return cursorPage(items, limit, answer.next || null);
            },
        }),
        route({
            method: 'POST', path: '/accounts/:accountId/groups/:groupId/upgrade', scope: 'chat:manage', tags, operationId: 'upgradeTelegramGroup',
            summary: tr('Nâng cấp nhóm thường Telegram lên siêu nhóm'),
            description: tr('Cần cho hạn chế từng người, chế độ chậm, chủ đề và nhật ký quản trị. Nhóm có ID mới (`group_id`), không đổi lại được nên bắt buộc `confirm: true`.'),
            params: groupParams,
            body: s.object({ confirm: s.boolean().default(false) }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                telegramPersonalOnly(acc, tr('nâng cấp nhóm'));
                if (!ctx.body.confirm) throw new ApiError(400, 'VALIDATION_ERROR', tr('Nâng cấp nhóm không thể hoàn tác, gửi kèm confirm=true'));
                const answer = await telegramGroupCall(ctx, acc, 'upgradeGroup', { chatId: ctx.params.groupId }, { timeoutMs: 60_000 });
                return { upgraded: true, group_id: answer.chatId };
            },
        }),
    ];
}
