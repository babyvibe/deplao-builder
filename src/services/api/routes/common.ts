/**
 * common.ts: shared schemas and normalizing functions for the v1 routes.
 *
 * Output data conventions: snake_case, following the DB columns; JSON columns (attachments, reactions,
 * quote_data) are parsed into objects ahead of time; file paths on the machine are NEVER returned (messages go
 * through publicMessage: Telegram quotes, for one, keep the local path of their preview image).
 */
import { s } from '../schema';
import { messageText, threadTypeName } from '../channels/ChannelActions';
import { messageCard } from '../../../shared/chat/messageCard';
import { adIdsOf, isAdChat } from '../../../shared/chat/adChat';
import { isCommentChat } from '../../../shared/chat/commentChat';
import { ApiContext, ApiError, Pagination, paged } from '../types';
import { isLocalRequest } from '../http/ip';
import { getApiSettingBool } from '../settings';
import { tr } from '../../../shared/i18n';

export const accountParams = s.object({
    accountId: s.id().describe(tr('ID tài khoản (accounts.zalo_id). Facebook dùng Facebook ID, Telegram dùng ID tài khoản Telegram.')),
});

export const threadParams = s.object({
    accountId: s.id().describe(tr('ID tài khoản')),
    threadId: s.id().describe(tr('ID hội thoại (user id hoặc group id của kênh)')),
});

export const messageParams = s.object({
    accountId: s.id().describe(tr('ID tài khoản')),
    threadId: s.id().describe(tr('ID hội thoại')),
    msgId: s.id().describe(tr('ID tin nhắn (msg_id)')),
});

export const pageShape = {
    limit: s.int().min(1).max(200).default(50).describe(tr('Số bản ghi tối đa (1–200)')),
    offset: s.int().min(0).default(0).describe(tr('Bỏ qua N bản ghi đầu')),
};

export const threadTypeSchema = s.enum(['user', 'group'] as const).describe(tr('user = chat 1-1, group = nhóm'));
/** What a list can be limited to: comments under the posts of a Facebook Page are conversations of their own. */
export const conversationTypeSchema = s.enum(['user', 'group', 'comment'] as const);

export function parseJson<T>(raw: any, fallback: T): T {
    if (raw === null || raw === undefined || raw === '') return fallback;
    if (typeof raw !== 'string') return raw as T;
    try { return JSON.parse(raw); } catch { return fallback; }
}

function hasLocalMedia(raw: any): boolean {
    const lp = parseJson<Record<string, any>>(raw, {});
    return !!lp && typeof lp === 'object' && Object.values(lp).some(v => typeof v === 'string' && v.length > 0);
}

// ── Machine paths ────────────────────────────────────────────────────────────

/** Keys that hold where a file sits on this machine: localPath, imageLocalPath, local_paths, filePath, thumb_path... */
const MACHINE_PATH_KEY = /local_?(?:paths?|uri|url)$|^_?(?:file|thumb|save|cache)_?path$/i;
/** Values that point into this machine: drive and network paths, file: and local-media: addresses, home and temp folders. */
const MACHINE_PATH_VALUE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\]|file:|local-media:|\/(?:Users|home|root|tmp|var|private|mnt|Volumes|opt)\/)/i;
/** What people wrote stays as written, even when it looks like a path. */
const TEXT_KEYS = new Set(['msg', 'content', 'text', 'title', 'description', 'caption', 'body', 'message', 'name', 'fromD', 'dName']);

function cleanPaths(value: any, key: string, depth: number): any {
    if (value === null || value === undefined || depth > 8) return value;
    if (typeof value === 'string') {
        if (!TEXT_KEYS.has(key) && MACHINE_PATH_VALUE.test(value.trim())) return undefined;
        return cleanJsonText(value, depth);
    }
    if (Array.isArray(value)) {
        const out: any[] = [];
        for (const item of value) {
            const kept = cleanPaths(item, key, depth + 1);
            if (kept !== undefined) out.push(kept);
        }
        return out;
    }
    if (typeof value !== 'object') return value;
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
        if (MACHINE_PATH_KEY.test(k)) continue;
        const kept = cleanPaths(v, k, depth + 1);
        if (kept !== undefined) out[k] = kept;
    }
    return out;
}

/** JSON kept as text inside a message (Zalo and Telegram "attach", Zalo "params"): cleaned inside, else left as it was. */
function cleanJsonText(text: string, depth: number): string {
    const trimmed = text.trim();
    if (!(trimmed.startsWith('{') || trimmed.startsWith('[')) || trimmed.length > 500_000) return text;
    let parsed: any;
    try { parsed = JSON.parse(trimmed); } catch { return text; }
    if (!parsed || typeof parsed !== 'object') return text;
    const cleaned = JSON.stringify(cleanPaths(parsed, '', depth + 1));
    return cleaned === JSON.stringify(parsed) ? text : cleaned;
}

/**
 * A copy of `value` without the machine's file paths, which the API never returns: keys naming a local path and values
 * pointing into this machine are dropped, also inside JSON kept as text. What people wrote (msg, text, caption...) stays.
 * `key` names the field `value` came from ("content" keeps a text that merely looks like a path).
 */
export function withoutMachinePaths<T>(value: T, key = ''): T {
    return cleanPaths(value, key, 0);
}

/** A message object about to leave the app (REST, events, webhooks, plugins): content, attachments, quote without paths. */
export function publicMessage(message: any): any {
    if (!message) return message;
    return {
        ...message,
        content: withoutMachinePaths(message.content ?? '', 'content'),
        attachments: withoutMachinePaths(Array.isArray(message.attachments) ? message.attachments : []),
        quote: withoutMachinePaths(parseJson<any>(message.quote, null)),
    };
}

/** Normalize one row of the messages table (all channels). */
export function mapMessage(row: any): any {
    if (!row) return null;
    return publicMessage({
        msg_id: String(row.msg_id ?? ''),
        cli_msg_id: row.cli_msg_id ? String(row.cli_msg_id) : null,
        account_id: String(row.owner_zalo_id ?? ''),
        channel: row.channel || 'zalo',
        thread_id: String(row.thread_id ?? ''),
        thread_type: threadTypeName(row.thread_type),
        sender_id: String(row.sender_id ?? ''),
        sender_name: row.sender_name ?? null,
        is_self: !!row.is_sent,
        msg_type: row.msg_type || 'text',
        content: row.content ?? '',
        text: messageText(row),
        card: messageCard(row),
        timestamp: Number(row.timestamp) || 0,
        status: row.status || null,
        is_recalled: !!row.is_recalled,
        is_edited: !!row.is_edited,
        topic_id: row.topic_id ?? null,
        reply_to_id: row.reply_to_id ?? null,
        attachments: parseJson<any[]>(row.attachments, []),
        quote: parseJson<any>(row.quote_data, null),
        reactions: parseJson<Record<string, any>>(row.reactions, {}),
        has_local_media: hasLocalMedia(row.local_paths),
        handled_by_employee: row.handled_by_employee ?? null,
        sent_by_agent: row.sent_by_agent ?? null,
    });
}

/** An avatar the app keeps as a file on this machine (Telegram: local-media://…), not a web address. */
export function isAvatarFile(avatar: unknown): boolean {
    return typeof avatar === 'string' && avatar !== '' && !/^(?:https?:|data:)/i.test(avatar);
}

/**
 * Normalize one row of the contacts table into a conversation. A picture kept as a file on this machine is not given by
 * its path: `avatar_url` is "" and `has_avatar_file` is true, the picture comes from getConversationAvatar.
 */
export function mapConversation(row: any): any {
    if (!row) return null;
    const avatarFile = isAvatarFile(row.avatar_url);
    return {
        thread_id: String(row.contact_id ?? ''),
        account_id: String(row.owner_zalo_id ?? ''),
        channel: row.channel || 'zalo',
        type: row.contact_type === 'group' ? 'group' : isCommentChat(row) ? 'comment' : 'user',
        display_name: row.display_name || '',
        alias: row.alias || '',
        avatar_url: avatarFile ? '' : (row.avatar_url || ''),
        ...(avatarFile ? { has_avatar_file: true } : {}),
        phone: row.phone || '',
        is_friend: !!row.is_friend,
        unread_count: Number(row.unread_count) || 0,
        last_message: row.last_message || '',
        last_message_time: Number(row.last_message_time) || 0,
        is_muted: !!row.is_muted || Number(row.mute_until) > Date.now(),
        mute_until: Number(row.mute_until) || 0,
        is_in_others: !!row.is_in_others,
        has_mention: !!row.has_mention,
        ...(isAdChat(row) ? { ad_ids: adIdsOf(row.ad_ids) } : {}),
    };
}

export function offsetPage<T>(items: T[], limit: number, offset: number, total?: number) {
    const pagination: Pagination = {
        limit,
        offset,
        has_more: total !== undefined ? offset + items.length < total : items.length >= limit,
        next_offset: (total !== undefined ? offset + items.length < total : items.length >= limit) ? offset + items.length : null,
    };
    if (total !== undefined) pagination.total = total;
    return paged(items, pagination);
}

/**
 * May it point to the private network (file URL, webhook)? Only when the request is made from the machine itself
 * (not through the tunnel), from the app, or when the user has enabled api_allow_private_urls.
 */
export function allowPrivateTargets(ctx: ApiContext): boolean {
    if (getApiSettingBool('api_allow_private_urls')) return true;
    if (ctx.principal.kind === 'system') return true;
    return !!ctx.raw && isLocalRequest(ctx.raw.req);
}

export function notFound(what: string): never {
    throw new ApiError(404, 'NOT_FOUND', tr('Không tìm thấy {{what}}', { what }));
}

/** Remove sensitive fields from an object (one level deep). */
export function stripSecrets<T extends Record<string, any>>(obj: T, keys: string[]): T {
    if (!obj || typeof obj !== 'object') return obj;
    const out: any = Array.isArray(obj) ? [...obj] : { ...obj };
    for (const k of keys) delete out[k];
    return out;
}

export const SECRET_FIELDS = [
    'cookies', 'imei', 'user_agent', 'userAgent', 'cookie_encrypted', 'session_data', 'session', 'password',
    'password_hash', 'api_key_encrypted', 'credentials_encrypted', 'credentials', 'secret', 'token', 'authtoken',
    '_localPath', '_thumbLocalPath', 'file_path', 'thumb_path', 'local_paths',
];

/** Recursively remove sensitive fields (used for data returned directly from a handler). */
export function scrub(value: any, depth = 0): any {
    if (depth > 6 || value === null || value === undefined) return value;
    if (Array.isArray(value)) return value.map(v => scrub(v, depth + 1));
    if (typeof value !== 'object') return value;
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
        if (SECRET_FIELDS.includes(k)) continue;
        out[k] = scrub(v, depth + 1);
    }
    return out;
}
