/**
 * Settings of a Telegram group / channel in the public API: the fields of GET and PATCH …/groups/{groupId}/settings ↔ the settings the
 * app reads and changes (TelegramChatSettings, TelegramSettingChange). Pure data: the calls are in routes/telegramGroups.ts.
 *
 * Names are snake_case, permissions and admin rights as Telegram's Bot API calls them. A PATCH is checked as a whole before anything
 * is sent (planTelegramSettings), with the same rules as the app (telegramManageAccess), so a refused field changes nothing.
 * Test: src/__tests__/api/telegramGroups.test.ts
 */
import { s } from '../schema';
import { ApiError } from '../types';
import {
    normalizeTelegramSlowMode, TELEGRAM_ADMIN_RIGHT_KEYS, TELEGRAM_PERMISSION_KEYS, TELEGRAM_REACTIONS_PER_POST_MAX,
    TELEGRAM_SLOW_MODE_OPTIONS, isTelegramPermissionPublicLocked, isTelegramSupergroup, telegramAdminRightLabel, telegramManageAccess, telegramPermissionKeys,
    telegramPermissionLabel, telegramPermissionLockReason,
    type TelegramAdminRights, type TelegramManageFacts, type TelegramManageKey, type TelegramMemberPermissions,
    type TelegramReactionSetting, type TelegramSettingChange,
} from '../../../shared/telegram/groupManage';
import { telegramAdminRightField, telegramPermissionField } from '../../../shared/telegram/botGroupRights';
import { normalizeTelegramTtl, type TelegramChatSettings } from '../../../shared/telegram/telegramQuickModel';
import { tr } from '../../../shared/i18n';

/** 400 for one field of the request, in the shape of the router's own validation errors. */
export function invalidField(field: string, message: string, where: 'body' | 'query' | 'params' = 'body'): never {
    throw new ApiError(400, 'VALIDATION_ERROR', `${field}: ${message}`, [{ path: `${where}.${field}`, message }]);
}

// ─── Permissions and admin rights ─────────────────────────────────────────────

/** `{ can_send_messages?: boolean, … }`, each field described by its label in the app. */
export function telegramPermissionsSchema() {
    return s.object(Object.fromEntries(TELEGRAM_PERMISSION_KEYS.map(key => (
        [telegramPermissionField(key), s.boolean().optional().describe(telegramPermissionLabel(key))]
    ))) as Record<string, any>);
}

export function telegramAdminRightsSchema() {
    return s.object(Object.fromEntries(TELEGRAM_ADMIN_RIGHT_KEYS.map(key => (
        [telegramAdminRightField(key), s.boolean().optional().describe(telegramAdminRightLabel(key, 'supergroup'))]
    ))) as Record<string, any>);
}

/** `peerType` given = only the switches this kind of group has. */
export function telegramPermissionFields(permissions: TelegramMemberPermissions, peerType?: string): Record<string, boolean> {
    const keys = peerType ? telegramPermissionKeys(peerType) : TELEGRAM_PERMISSION_KEYS;
    return Object.fromEntries(keys.map(key => [telegramPermissionField(key), !!permissions[key]]));
}

export function telegramPermissionsFromFields(fields: Record<string, unknown> | undefined): Partial<TelegramMemberPermissions> {
    return Object.fromEntries(TELEGRAM_PERMISSION_KEYS
        .filter(key => typeof fields?.[telegramPermissionField(key)] === 'boolean')
        .map(key => [key, fields![telegramPermissionField(key)]])) as Partial<TelegramMemberPermissions>;
}

export function telegramRightFields(rights: TelegramAdminRights): Record<string, boolean> {
    return Object.fromEntries(TELEGRAM_ADMIN_RIGHT_KEYS.map(key => [telegramAdminRightField(key), !!rights[key]]));
}

export function telegramRightsFromFields(fields: Record<string, unknown> | undefined): Partial<TelegramAdminRights> {
    return Object.fromEntries(TELEGRAM_ADMIN_RIGHT_KEYS
        .filter(key => typeof fields?.[telegramAdminRightField(key)] === 'boolean')
        .map(key => [key, fields![telegramAdminRightField(key)]])) as Partial<TelegramAdminRights>;
}

// ─── Fields ───────────────────────────────────────────────────────────────────

/** Fields of PATCH …/settings for Telegram → the rule that says who may change them. */
const FIELD_ACCESS: Record<string, TelegramManageKey> = {
    description: 'info',
    username: 'type',
    permissions: 'permissions',
    slow_mode_seconds: 'slowMode',
    auto_delete_seconds: 'autoDelete',
    protected_content: 'protectedContent',
    history_visible: 'history',
    join_approval: 'joinRequest',
    join_to_send: 'joinToSend',
    topics: 'topics',
    topic_tabs: 'topics',
    anti_spam: 'antiSpam',
    hide_members: 'hideMembers',
    signatures: 'signatures',
    signature_profiles: 'signatures',
    auto_translation: 'autoTranslation',
    reactions: 'reactions',
};

export const TELEGRAM_SETTING_FIELDS: readonly string[] = Object.keys(FIELD_ACCESS);

/** Body fields of PATCH …/settings a Telegram account accepts; `join_approval` is shared with Zalo and Facebook. */
export function telegramSettingShape(): Record<string, any> {
    return {
        description: s.string().max(255).optional().describe(tr('Telegram: mô tả nhóm / kênh, chuỗi rỗng = xoá')),
        username: s.string().max(64).optional().describe(tr('Telegram: tên công khai (t.me/…), chuỗi rỗng = chuyển thành riêng tư')),
        permissions: telegramPermissionsSchema().optional().describe(tr('Telegram: quyền mặc định của thành viên, chỉ gửi quyền cần đổi')),
        slow_mode_seconds: s.int().min(0).optional()
            .describe(tr('Telegram: chế độ chậm, mỗi người chờ bao nhiêu giây giữa 2 tin ({{values}})', { values: TELEGRAM_SLOW_MODE_OPTIONS.join(', ') })),
        auto_delete_seconds: s.int().min(0).optional().describe(tr('Telegram: tự xoá tin sau bao nhiêu giây, tròn ngày (86400 = 1 ngày), 0 = tắt')),
        protected_content: s.boolean().optional().describe(tr('Telegram: chặn sao chép và chuyển tiếp')),
        history_visible: s.boolean().optional().describe(tr('Telegram: người mới xem được tin cũ')),
        join_to_send: s.boolean().optional().describe(tr('Telegram: chỉ thành viên được gửi tin (nhóm gắn với kênh)')),
        topics: s.boolean().optional().describe(tr('Telegram: chia nhóm thành chủ đề')),
        topic_tabs: s.boolean().optional().describe(tr('Telegram: hiện chủ đề dạng thẻ thay vì danh sách')),
        anti_spam: s.boolean().optional().describe(tr('Telegram: chống spam mạnh tay')),
        hide_members: s.boolean().optional().describe(tr('Telegram: ẩn danh sách thành viên')),
        signatures: s.boolean().optional().describe(tr('Telegram: ký tên người đăng dưới bài của kênh')),
        signature_profiles: s.boolean().optional().describe(tr('Telegram: kèm hồ sơ người đăng')),
        auto_translation: s.boolean().optional().describe(tr('Telegram: tự động dịch bài của kênh')),
        reactions: s.object({
            mode: s.enum(['all', 'official', 'some', 'none'] as const).optional()
                .describe(tr('all = mọi cảm xúc, official = bộ có sẵn của Telegram, some = chỉ những cảm xúc trong emoji, none = tắt')),
            emoji: s.array(s.string().min(1).max(16)).max(100).optional().describe(tr('Danh sách cảm xúc cho mode = some')),
            max_per_post: s.int().min(1).max(TELEGRAM_REACTIONS_PER_POST_MAX).optional().describe(tr('Kênh: tối đa bao nhiêu loại cảm xúc trên một bài')),
        }).optional().describe(tr('Telegram: cảm xúc được dùng')),
    };
}

/**
 * Settings as GET …/settings returns them. `editable` = the fields this account may change right now. A bot does not see everything:
 * what the Bot API leaves out, or a setting this kind of group does not have, is null, never a made-up value.
 */
export function mapTelegramSettings(settings: TelegramChatSettings): Record<string, any> {
    const manage = settings.manage;
    const known = <T>(value: T): T | null => (manage?.facts.bot ? null : value);
    /** The Bot API tells these to admins only. */
    const knownToAdmins = <T>(value: T): T | null => (manage?.facts.bot && !settings.isAdmin ? null : value);
    const base = {
        type: settings.peerType,
        name: settings.title,
        description: settings.about,
        username: settings.username,
        members_count: settings.membersCount,
        is_owner: settings.isCreator,
        is_admin: settings.isAdmin,
        linked_chat: settings.linkedChat ? { group_id: settings.linkedChat.id, name: settings.linkedChat.title } : null,
        auto_delete_seconds: settings.ttlPeriod,
        join_approval: settings.joinRequest,
        signatures: known(settings.signatures),
    };
    if (!manage) return { ...base, editable: [] };
    const { facts, reactions } = manage;
    const access = telegramManageAccess(facts);
    return {
        ...base,
        permissions: facts.permissions ? telegramPermissionFields(facts.permissions, facts.peerType) : null,
        slow_mode_seconds: manage.slowMode,
        protected_content: manage.protectedContent,
        history_visible: isTelegramSupergroup(facts.peerType) ? knownToAdmins(!manage.historyHidden) : null,
        join_to_send: manage.joinToSend,
        topics: !!facts.topicsOn,
        topic_tabs: known(manage.topicTabs),
        anti_spam: knownToAdmins(manage.antiSpam),
        hide_members: manage.membersHidden,
        signature_profiles: known(manage.signatureProfiles),
        auto_translation: known(manage.autoTranslation),
        reactions: {
            mode: reactions.mode,
            emoji: reactions.emoticons,
            custom_emoji_ids: reactions.customIds,
            max_per_post: facts.peerType === 'channel' && reactions.limit ? reactions.limit : null,
        },
        counts: {
            admins: manage.adminsCount,
            restricted: known(manage.restrictedCount), blocked: known(manage.removedCount), pending: known(manage.requestsPending),
        },
        editable: TELEGRAM_SETTING_FIELDS.filter(field => access[FIELD_ACCESS[field]].edit),
    };
}

// ─── Planning a PATCH ─────────────────────────────────────────────────────────

/** One call to make, and the fields of the request it covers. */
export type TelegramSettingStep = { fields: string[] } & (
    | { kind: 'about'; about: string }
    | { kind: 'username'; username: string }
    | { kind: 'setting'; change: TelegramSettingChange }
);

/** Refuses a field the account may not change now, saying which of three things is in the way: its rights, the group, the channel. */
function assertEditable(field: string, facts: TelegramManageFacts): void {
    const key = FIELD_ACCESS[field];
    const access = telegramManageAccess(facts)[key];
    if (access.edit) return;
    if (access.reason) throw new ApiError(409, 'CONFLICT', `${field}: ${access.reason}`);
    const ownerMay = telegramManageAccess({ ...facts, creator: true, canSetUsername: true, canDelete: true })[key].edit;
    if (ownerMay) throw new ApiError(403, 'FORBIDDEN_GROUP', tr('{{field}}: tài khoản không có quyền đổi cài đặt này trong nhóm', { field }));
    throw new ApiError(422, 'CHANNEL_UNSUPPORTED', facts.bot
        ? tr('{{field}}: Telegram không cho bot đổi cài đặt này. Dùng tài khoản Telegram cá nhân hoặc đổi trong Telegram.', { field })
        : tr('{{field}}: loại nhóm này không có cài đặt đó, hoặc một cài đặt khác đang chặn (nhóm công khai, gắn với kênh, đang bật chủ đề)', { field }));
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((item, i) => item === b[i]);

function planPermissions(wanted: Partial<TelegramMemberPermissions>, facts: TelegramManageFacts): TelegramSettingStep | null {
    if (!Object.keys(wanted).length) invalidField('permissions', tr('Ghi ít nhất một quyền cần đổi'));
    const changed = TELEGRAM_PERMISSION_KEYS.filter(key => wanted[key] !== undefined && wanted[key] !== facts.permissions?.[key]);
    if (!changed.length) return null;
    assertEditable('permissions', facts);
    for (const key of changed) {
        const reason = telegramPermissionLockReason(key, facts);
        if (!reason) continue;
        const [status, code] = isTelegramPermissionPublicLocked(key, facts) ? [409, 'CONFLICT'] as const : [403, 'FORBIDDEN_GROUP'] as const;
        throw new ApiError(status, code, `permissions.${telegramPermissionField(key)}: ${reason}`);
    }
    return {
        fields: ['permissions'], kind: 'setting',
        change: { setting: 'permissions', permissions: Object.fromEntries(changed.map(key => [key, wanted[key]])) as Partial<TelegramMemberPermissions> },
    };
}

function planReactions(
    wanted: { mode?: TelegramReactionSetting['mode']; emoji?: string[]; max_per_post?: number },
    current: TelegramReactionSetting,
    facts: TelegramManageFacts,
): TelegramSettingStep | null {
    const mode = wanted.mode ?? (wanted.emoji ? 'some' : current.mode);
    const emoticons = mode === 'some' ? Array.from(new Set(wanted.emoji ?? current.emoticons)) : [];
    if (mode === 'some' && !emoticons.length && !current.customIds.length) invalidField('reactions.emoji', tr('Chọn ít nhất 1 cảm xúc'));
    if (mode !== 'some' && wanted.emoji?.length) invalidField('reactions.emoji', tr('Chỉ dùng cùng mode = some'));
    if (wanted.max_per_post !== undefined && facts.peerType !== 'channel') invalidField('reactions.max_per_post', tr('Chỉ kênh mới có giới hạn này'));
    const limit = wanted.max_per_post ?? current.limit;
    const same = mode === current.mode && limit === current.limit && (mode !== 'some' || sameList(emoticons, current.emoticons));
    if (same) return null;
    assertEditable('reactions', facts);
    return {
        fields: ['reactions'], kind: 'setting',
        change: {
            setting: 'reactions', mode,
            ...(mode === 'some' ? { emoticons } : {}),
            ...(wanted.max_per_post !== undefined ? { limit } : {}),
        },
    };
}

/** Switches that change nothing but themselves. */
const SWITCHES: ReadonlyArray<[field: string, change: (on: boolean) => TelegramSettingChange]> = [
    ['protected_content', enabled => ({ setting: 'protectedContent', enabled })],
    ['history_visible', visible => ({ setting: 'historyHidden', enabled: !visible })],
    // Like the app: turning approval on also covers the invite links that already exist
    ['join_approval', enabled => ({ setting: 'joinRequest', enabled, ...(enabled ? { applyToInvites: true } : {}) })],
    ['join_to_send', enabled => ({ setting: 'joinToSend', enabled })],
    ['anti_spam', enabled => ({ setting: 'antiSpam', enabled })],
    ['hide_members', enabled => ({ setting: 'membersHidden', enabled })],
    ['auto_translation', enabled => ({ setting: 'autoTranslation', enabled })],
];

/**
 * The calls a PATCH needs, in order: only for values that differ from the current ones, so sending back what GET returned changes
 * nothing. Throws before anything is sent when a value is wrong or the account may not change a field.
 */
export function planTelegramSettings(body: Record<string, any>, settings: TelegramChatSettings): TelegramSettingStep[] {
    const manage = settings.manage;
    if (!manage) throw new ApiError(502, 'UPSTREAM_ERROR', tr('Chưa đọc được cài đặt của nhóm, thử lại sau'));
    const { facts } = manage;
    const now = mapTelegramSettings(settings);
    const steps: TelegramSettingStep[] = [];
    const given = (...fields: string[]) => fields.filter(field => body[field] !== undefined && body[field] !== now[field]);
    const setting = (fields: string[], change: TelegramSettingChange) => {
        assertEditable(fields[0], facts);
        steps.push({ fields, kind: 'setting', change });
    };

    if (body.description !== undefined && body.description.trim() !== settings.about) {
        assertEditable('description', facts);
        steps.push({ fields: ['description'], kind: 'about', about: body.description.trim() });
    }
    if (body.username !== undefined) {
        const username = String(body.username).trim().replace(/^(?:https?:\/\/)?t\.me\//i, '').replace(/^@/, '');
        if (username !== settings.username) {
            assertEditable('username', facts);
            steps.push({ fields: ['username'], kind: 'username', username });
        }
    }
    if (body.permissions) {
        const step = planPermissions(telegramPermissionsFromFields(body.permissions), facts);
        if (step) steps.push(step);
    }
    if (given('slow_mode_seconds').length) {
        if (normalizeTelegramSlowMode(body.slow_mode_seconds) === null) {
            invalidField('slow_mode_seconds', tr('Chỉ nhận: {{v1}}', { v1: TELEGRAM_SLOW_MODE_OPTIONS.join(', ') }));
        }
        setting(['slow_mode_seconds'], { setting: 'slowMode', seconds: body.slow_mode_seconds });
    }
    if (given('auto_delete_seconds').length) {
        if (body.auto_delete_seconds && !normalizeTelegramTtl(body.auto_delete_seconds)) {
            invalidField('auto_delete_seconds', tr('Chỉ nhận 0 hoặc số giây tròn ngày (86400 = 1 ngày), tối đa 365 ngày'));
        }
        setting(['auto_delete_seconds'], { setting: 'autoDelete', seconds: body.auto_delete_seconds });
    }
    for (const [field, change] of SWITCHES) {
        if (given(field).length) setting([field], change(body[field]));
    }
    const topics = given('topics', 'topic_tabs');
    if (topics.length) {
        const enabled: boolean = body.topics ?? now.topics;
        if (!enabled && body.topic_tabs) invalidField('topic_tabs', tr('Bật topics trước'));
        setting(topics, { setting: 'topics', enabled, tabs: enabled && !!(body.topic_tabs ?? now.topic_tabs) });
    }
    const signatures = given('signatures', 'signature_profiles');
    if (signatures.length) {
        if (body.signatures === false && body.signature_profiles) invalidField('signature_profiles', tr('Bật signatures trước'));
        const enabled: boolean = body.signatures ?? (!!body.signature_profiles || now.signatures);
        setting(signatures, { setting: 'signatures', enabled, profiles: enabled && !!(body.signature_profiles ?? now.signature_profiles) });
    }
    if (body.reactions) {
        const step = planReactions(body.reactions, manage.reactions, facts);
        if (step) steps.push(step);
    }
    return steps;
}
