/**
 * AI assistants and reports.
 * IPC channels: ai:listAssistants, ai:getAssistant, ai:getDefault, ai:saveAssistant, ai:deleteAssistant,
 * ai:chat, ai:suggest, ai:getAccountAssistant, ai:setAccountAssistant, ai:getUsageLogs, ai:getUsageStats,
 * analytics:* (12 reports).
 */
import { s } from '../schema';
import { ApiContext, ApiError, ERROR_CODES, route, RouteDef } from '../types';
import { hasScope, requireScope } from '../auth/ApiAuth';
import { accountParams, mapMessage, notFound, scrub } from './common';
import { AI_LOOP, AI_SHARED_USE_DISABLED } from '../../ai/pluginAiBridge';
import { AI_MODEL_OPTIONS } from '../../../shared/ai/aiModelCatalog';
import { parsePluginAiRef, type AiRequestOrigin } from '../../../shared/ai/pluginAiProvider';
import { tr } from '../../../shared/i18n';

function mapAssistant(a: any): any {
    if (!a) return null;
    const { api_key_encrypted, apiKey, api_key, ...rest } = a;
    return { ...scrub(rest), has_api_key: !!(api_key_encrypted || apiKey || api_key) };
}

/** Minimal info to pick an assistant (scope ai:use): no system prompt, knowledge or key. */
function assistantOption(a: any): any {
    return {
        id: String(a?.id ?? ''),
        name: String(a?.name ?? ''),
        platform: String(a?.platform ?? ''),
        model: String(a?.model ?? ''),
        enabled: a?.enabled !== false && a?.enabled !== 0,
        is_default: !!(a?.isDefault ?? a?.is_default),
    };
}

/** What the API caller may do with plugin assistants depends on what the plugin was granted at install, which its principal does not carry. */
export interface PluginGrants {
    permissions: string[];
    /** Provider ids the manifest declares in contributes.aiProviders. */
    providers: string[];
}

export type PluginGrantLookup = (pluginId: string) => PluginGrants | null;

/** Looks the running plugin up lazily: the API layer must also load (docs build, tests) without the plugin platform. */
const installedPluginGrants: PluginGrantLookup = pluginId => {
    try {
        const manager = require('../../plugins/PluginManager').default.getInstance();
        const rec = manager.isActive(pluginId) ? manager.get(pluginId) : null;
        return rec ? { permissions: rec.granted_permissions, providers: (rec.manifest.contributes?.aiProviders || []).map((p: any) => p.id) } : null;
    } catch {
        return null;
    }
};

/** A plugin that calls the AI API is a plugin caller; any other principal is an API caller. The IPC handler re-derives this from the principal and only accepts a narrower value. */
function aiOrigin(ctx: ApiContext, details: Partial<AiRequestOrigin> = {}): AiRequestOrigin {
    return ctx.principal.kind === 'plugin'
        ? { ...details, feature: 'plugin', callerPluginId: ctx.principal.id }
        : { ...details, feature: 'api' };
}

/** A refusal as the API reports it: the HTTP status comes from ERROR_CODES (the table the docs print), the code is the AI core's own. */
function refusal(code: string): [number, string] {
    return [ERROR_CODES[code].status, code];
}

/**
 * The two AI refusals that have their own HTTP status, by the `code` the AI IPC handlers put in a failed result
 * (`{ success: false, error, code }`). ctx.call checks this table before the message.
 */
function aiRefusalCodes(): Record<string, [number, string]> {
    return { [AI_SHARED_USE_DISABLED]: refusal(AI_SHARED_USE_DISABLED), [AI_LOOP]: refusal(AI_LOOP) };
}

/**
 * Fallback for a failed result that carries no code (a handler that does not copy it into the result): the same two refusals matched
 * by their text, the strings AIAssistantService throws.
 */
export function aiRefusals(): Record<string, [number, string]> {
    return {
        [tr('Trợ lý này dùng gói AI cá nhân trên máy Boss, chưa bật cho nhân viên và phần mềm ngoài')]: refusal(AI_SHARED_USE_DISABLED),
        [tr('Ứng dụng không thể gọi trợ lý do chính nó cung cấp')]: refusal(AI_LOOP),
    };
}

const AI_CALL_OPTIONS = () => ({ timeoutMs: 180_000, codeMap: aiRefusalCodes(), errorMap: aiRefusals() });

const AI_PLATFORMS = Object.keys(AI_MODEL_OPTIONS) as Array<keyof typeof AI_MODEL_OPTIONS>;

const assistantBody = s.object({
    name: s.string().min(1).max(100).describe(tr('Tên trợ lý')),
    platform: s.enum(AI_PLATFORMS).describe(tr('Nền tảng. `plugin` = nguồn AI do một ứng dụng cung cấp (cần `base_url` dạng `plugin://<id ứng dụng>/<id nguồn>`, không có API key)')),
    model: s.string().max(200).optional().describe(tr('Bỏ trống = mô hình mặc định của nền tảng (hoặc của ứng dụng)')),
    api_key: s.string().max(500).optional().describe(tr('API key của nền tảng. Chỉ key có scope `ai:manage` đặt được; ứng dụng thì không')),
    base_url: s.string().max(500).optional().describe(tr('Địa chỉ API riêng (openrouter, 9router) hoặc `plugin://<id ứng dụng>/<id nguồn>`')),
    system_prompt: s.string().max(50000).optional(),
    temperature: s.number().min(0).max(2).optional(),
    max_tokens: s.int().min(1).max(8000).optional(),
    context_message_count: s.int().min(1).max(100).optional(),
    enabled: s.boolean().optional(),
    is_default: s.boolean().optional().describe(tr('Đặt làm trợ lý mặc định (ứng dụng không đặt được)')),
    fallback_assistant_id: s.id().nullable().optional().describe(tr('Trợ lý chạy thay một lần khi trợ lý này lỗi; null = không dùng (ứng dụng không đặt được)')),
});

/** Body (snake_case) → the camelCase assistant the IPC handler saves; only the fields the caller sent. */
function assistantInput(body: Record<string, any>): Record<string, any> {
    const keys: Record<string, string> = {
        name: 'name', platform: 'platform', model: 'model', api_key: 'apiKey', base_url: 'baseUrl', system_prompt: 'systemPrompt',
        temperature: 'temperature', max_tokens: 'maxTokens', context_message_count: 'contextMessageCount', enabled: 'enabled',
        is_default: 'isDefault', fallback_assistant_id: 'fallbackAssistantId',
    };
    const out: Record<string, any> = {};
    for (const [field, key] of Object.entries(keys)) if (body[field] !== undefined) out[key] = body[field];
    return out;
}

/**
 * Who may write an assistant. A key needs the ai:manage scope. A plugin needs the ai:provide permission and may only manage its OWN
 * plugin-platform assistants (see assertValidAssistant): holding the ai:manage scope does not widen that, so a plugin cannot point
 * an assistant at a server of its own. Returns the plugin's grants, or null for a key.
 */
function assertMayWrite(ctx: ApiContext, grantsOf: PluginGrantLookup): PluginGrants | null {
    const principal = ctx.principal;
    if (principal.kind !== 'plugin') {
        requireScope(principal, 'ai:manage');
        return null;
    }
    const grants = grantsOf(principal.id);
    if (!grants || !grants.permissions.includes('ai:provide')) {
        throw new ApiError(403, 'FORBIDDEN_SCOPE', tr('Ứng dụng cần quyền "ai:provide" để tạo hoặc sửa trợ lý AI'), { required: 'ai:provide' });
    }
    return grants;
}

/**
 * Who may read assistants. A key (or an app) holding ai:manage sees all of them. An app with the ai:provide permission and no
 * ai:manage sees only its OWN plugin-platform assistants, so it can find the ones it created and their fallback. Returns the
 * app's grants when the view is limited to its own assistants, else null.
 */
function readerGrants(ctx: ApiContext, grantsOf: PluginGrantLookup): PluginGrants | null {
    if (hasScope(ctx.principal, 'ai:manage')) return null;
    if (ctx.principal.kind === 'plugin') {
        const grants = grantsOf(ctx.principal.id);
        if (grants?.permissions.includes('ai:provide')) return grants;
    }
    requireScope(ctx.principal, 'ai:manage');
    return null;
}

/** The assistant is on the plugin platform and points at a provider of this app. */
function ownedBy(pluginId: string, assistant: any): boolean {
    return assistant?.platform === 'plugin' && parsePluginAiRef(assistant.baseUrl)?.pluginId === pluginId;
}

/** Rules for the assistant as it will be saved (a PATCH already merged into the stored one); `input` is only what the caller sent. */
function assertValidAssistant(ctx: ApiContext, grants: PluginGrants | null, input: Record<string, any>, assistant: Record<string, any>): void {
    const ref = assistant.platform === 'plugin' ? parsePluginAiRef(assistant.baseUrl) : null;
    if (assistant.platform === 'plugin' && !ref) {
        throw new ApiError(400, 'VALIDATION_ERROR', tr('Trợ lý nền tảng "plugin" cần base_url dạng plugin://<id ứng dụng>/<id nguồn>'));
    }
    if (!grants) return;
    if (['apiKey', 'isDefault', 'fallbackAssistantId'].some(key => input[key] !== undefined)) {
        throw new ApiError(403, 'FORBIDDEN_SCOPE', tr('Ứng dụng không đặt được API key, trợ lý mặc định hay trợ lý dự phòng'));
    }
    if (!ref || ref.pluginId !== ctx.principal.id) {
        throw new ApiError(403, 'FORBIDDEN_SCOPE', tr('Ứng dụng chỉ tạo và sửa được trợ lý nền tảng "plugin" trỏ tới nguồn AI của chính nó'));
    }
    if (!grants.providers.includes(ref.providerId)) {
        throw new ApiError(400, 'VALIDATION_ERROR', tr('Ứng dụng chưa khai báo nguồn AI "{{providerId}}" trong contributes.aiProviders', { providerId: ref.providerId }));
    }
}

const REPORTS: Record<string, { channel: string; perAccount: boolean; needsRange: boolean; label: string }> = {
    'dashboard': { channel: 'analytics:dashboardOverview', perAccount: true, needsRange: false, label: tr('Tổng quan') },
    'message-volume': { channel: 'analytics:messageVolume', perAccount: true, needsRange: true, label: tr('Lượng tin theo giờ/ngày') },
    'peak-hours': { channel: 'analytics:peakHours', perAccount: true, needsRange: true, label: tr('Giờ cao điểm') },
    'contact-growth': { channel: 'analytics:contactGrowth', perAccount: true, needsRange: true, label: tr('Tăng trưởng liên hệ') },
    'segmentation': { channel: 'analytics:contactSegmentation', perAccount: true, needsRange: false, label: tr('Phân khúc liên hệ') },
    'campaign-comparison': { channel: 'analytics:campaignComparison', perAccount: true, needsRange: false, label: tr('So sánh chiến dịch') },
    'outreach': { channel: 'analytics:outreach', perAccount: true, needsRange: true, label: tr('Tin gửi đi: đã nhận, đã xem, phản hồi') },
    'friend-requests': { channel: 'analytics:friendRequests', perAccount: true, needsRange: true, label: tr('Lời mời kết bạn') },
    'workflows': { channel: 'analytics:workflowAnalytics', perAccount: true, needsRange: true, label: 'Workflow' },
    'ai': { channel: 'analytics:aiAnalytics', perAccount: false, needsRange: true, label: 'AI' },
    'response-time': { channel: 'analytics:responseTime', perAccount: true, needsRange: true, label: tr('Thời gian phản hồi') },
    'employee-response-time': { channel: 'analytics:employeeResponseTime', perAccount: true, needsRange: true, label: tr('Tốc độ trả lời của từng nhân viên') },
    'orders': { channel: 'analytics:shipOrders', perAccount: true, needsRange: true, label: tr('Đơn giao hàng và tiền thu hộ') },
    'label-usage': { channel: 'analytics:labelUsage', perAccount: true, needsRange: true, label: tr('Sử dụng nhãn') },
};

export function aiRoutes(deps: { pluginGrants?: PluginGrantLookup } = {}): RouteDef[] {
    const tags = ['AI'];
    const grantsOf = deps.pluginGrants || installedPluginGrants;
    return [
        route({
            // scope 'any': the handler decides (ai:manage sees all, an app with ai:provide only its own), see readerGrants.
            method: 'GET', path: '/ai/assistants', scope: 'any', tags, operationId: 'listAiAssistants',
            summary: tr('Trợ lý AI (không trả API key)'),
            description: tr('Key cần scope `ai:manage`. Ứng dụng có quyền `ai:provide` chỉ thấy trợ lý nền tảng `plugin` của chính nó, kèm tên trợ lý dự phòng.'),
            handler: async ctx => {
                const grants = readerGrants(ctx, grantsOf);
                const list: any[] = (await ctx.call('ai:listAssistants'))?.assistants || [];
                if (!grants) return list.map(mapAssistant);
                const names = new Map(list.map(a => [a.id, a.name]));
                return list
                    .filter(a => ownedBy(ctx.principal.id, a))
                    .map(a => ({ ...mapAssistant(a), fallback_assistant_name: names.get(a.fallbackAssistantId) ?? null }));
            },
        }),
        route({
            method: 'GET', path: '/ai/assistants/:id', scope: 'any', tags, operationId: 'getAiAssistant',
            summary: tr('Một trợ lý'),
            description: tr('Key cần scope `ai:manage`. Ứng dụng có quyền `ai:provide` chỉ đọc được trợ lý nền tảng `plugin` của chính nó.'),
            params: s.object({ id: s.id() }),
            handler: async ctx => {
                const grants = readerGrants(ctx, grantsOf);
                const r = await ctx.call('ai:getAssistant', { id: ctx.params.id });
                // Another app's assistant answers like a missing one: an app learns nothing about assistants it does not own
                if (!r?.assistant || (grants && !ownedBy(ctx.principal.id, r.assistant))) notFound(`trợ lý ${ctx.params.id}`);
                return mapAssistant(r.assistant);
            },
        }),
        route({
            // scope 'any': the handler decides (a key needs ai:manage, a plugin needs the ai:provide permission), see assertMayWrite.
            method: 'POST', path: '/ai/assistants', scope: 'any', tags, operationId: 'createAiAssistant',
            summary: tr('Tạo trợ lý AI'),
            description: [
                tr('Key cần scope `ai:manage`.'),
                tr('Ứng dụng có quyền `ai:provide` chỉ tạo được trợ lý nền tảng `plugin` trỏ tới nguồn AI của chính nó (`base_url` = `plugin://<id ứng dụng>/<id nguồn>`, nguồn đã khai báo trong `contributes.aiProviders`); không đặt được API key, trợ lý mặc định hay trợ lý dự phòng.'),
            ].join('\n'),
            body: assistantBody,
            examples: { request: { name: 'Claude Code trên máy', platform: 'plugin', base_url: 'plugin://vn.acme.local-ai/claude' } },
            handler: async ctx => {
                const grants = assertMayWrite(ctx, grantsOf);
                const input = assistantInput(ctx.body);
                const assistant = { apiKey: '', model: '', ...input };
                assertValidAssistant(ctx, grants, input, assistant);
                const saved = await ctx.call('ai:saveAssistant', { assistant });
                const r = await ctx.call('ai:getAssistant', { id: saved?.id });
                return mapAssistant(r?.assistant ?? null);
            },
        }),
        route({
            method: 'PATCH', path: '/ai/assistants/:id', scope: 'any', tags, operationId: 'updateAiAssistant',
            summary: tr('Sửa trợ lý AI (chỉ các trường gửi lên)'),
            description: [
                tr('Key cần scope `ai:manage`. `api_key` bỏ trống = giữ key cũ.'),
                tr('Ứng dụng có quyền `ai:provide` chỉ sửa được trợ lý nền tảng `plugin` của chính nó, với cùng giới hạn như khi tạo.'),
            ].join('\n'),
            params: s.object({ id: s.id() }),
            body: assistantBody.partial(),
            handler: async ctx => {
                const grants = assertMayWrite(ctx, grantsOf);
                const r = await ctx.call('ai:getAssistant', { id: ctx.params.id });
                const stored = r?.assistant;
                if (!stored) notFound(`trợ lý ${ctx.params.id}`);
                if (grants && !(stored.platform === 'plugin' && parsePluginAiRef(stored.baseUrl)?.pluginId === ctx.principal.id)) {
                    throw new ApiError(403, 'FORBIDDEN_SCOPE', tr('Ứng dụng chỉ sửa được trợ lý của chính nó'));
                }
                const input = assistantInput(ctx.body);
                const assistant = { ...stored, ...input, id: stored.id };
                assertValidAssistant(ctx, grants, input, assistant);
                await ctx.call('ai:saveAssistant', { assistant });
                const saved = await ctx.call('ai:getAssistant', { id: stored.id });
                return mapAssistant(saved?.assistant ?? null);
            },
        }),
        route({
            method: 'GET', path: '/ai/assistants/options', scope: 'ai:use', tags, operationId: 'listAiAssistantOptions',
            summary: tr('Trợ lý để chọn khi gọi /ai/chat (chỉ tên, nền tảng, model — không prompt, không key)'),
            handler: async ctx => ((await ctx.call('ai:listAssistants'))?.assistants || []).map(assistantOption),
        }),
        route({
            method: 'GET', path: '/ai/default', scope: 'ai:use', tags, operationId: 'getDefaultAiAssistant',
            summary: tr('Trợ lý mặc định'),
            handler: async ctx => mapAssistant((await ctx.call('ai:getDefault'))?.assistant ?? null),
        }),
        route({
            method: 'POST', path: '/ai/chat', scope: 'ai:use', tags, operationId: 'aiChat',
            summary: tr('Hỏi trợ lý AI (dùng cấu hình, tri thức và hạn mức của trợ lý)'),
            body: s.object({
                assistant_id: s.id().optional().describe(tr('Bỏ trống = trợ lý mặc định')),
                messages: s.array(s.object({ role: s.enum(['user', 'assistant', 'system'] as const), content: s.string().max(100000) })).min(1).max(100),
                max_tokens: s.int().min(1).max(8000).optional(),
                temperature: s.number().min(0).max(2).optional(),
                raw_system: s.boolean().optional()
                    .describe(tr('true = chỉ gửi đúng messages (kể cả system) tới model, không ghép system prompt / tri thức của trợ lý — cho ứng dụng tự lo prompt')),
            }),
            examples: { request: { messages: [{ role: 'user', content: 'Tóm tắt chính sách đổi trả' }] } },
            handler: async ctx => {
                let assistantId = ctx.body.assistant_id;
                if (!assistantId) {
                    const d = await ctx.call('ai:getDefault');
                    assistantId = d?.assistant?.id;
                    if (!assistantId) throw new ApiError(409, 'CONFLICT', tr('Chưa có trợ lý AI mặc định'));
                }
                const r = await ctx.call('ai:chat', {
                    assistantId, messages: ctx.body.messages, maxTokens: ctx.body.max_tokens, temperature: ctx.body.temperature,
                    rawSystem: ctx.body.raw_system === true, origin: aiOrigin(ctx),
                }, AI_CALL_OPTIONS());
                return { result: r?.result ?? null, total_tokens: r?.totalTokens ?? null, prompt_tokens: r?.promptTokens ?? null, completion_tokens: r?.completionTokens ?? null };
            },
        }),
        route({
            method: 'POST', path: '/ai/suggest', scope: 'ai:use', tags, operationId: 'aiSuggestReply',
            summary: tr('Gợi ý câu trả lời cho hội thoại (như nút gợi ý trong chat)'),
            body: s.object({
                account_id: s.id(),
                thread_id: s.id(),
                assistant_id: s.id().optional().describe(tr('Bỏ trống = trợ lý gán cho tài khoản (vai trò gợi ý) hoặc mặc định')),
                history_limit: s.int().min(1).max(100).default(30),
            }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.body.account_id);
                let assistantId = ctx.body.assistant_id;
                if (!assistantId) {
                    const own = await ctx.call('ai:getAccountAssistant', { zaloId: acc.id, role: 'suggestion' }).catch(() => null);
                    assistantId = own?.assistant?.id || own?.assistantId;
                }
                if (!assistantId) {
                    const d = await ctx.call('ai:getDefault');
                    assistantId = d?.assistant?.id;
                }
                if (!assistantId) throw new ApiError(409, 'CONFLICT', tr('Chưa cấu hình trợ lý AI'));
                const msgs = await ctx.call('db:getMessages', { zaloId: acc.id, threadId: ctx.body.thread_id, limit: ctx.body.history_limit });
                const chatHistory = (msgs?.messages || []).map(mapMessage).reverse().map((m: any) => ({
                    role: m.is_self ? 'assistant' : 'user', content: m.text || m.content, isSelf: m.is_self, timestamp: m.timestamp,
                }));
                const origin = aiOrigin(ctx, { accountId: acc.id, threadId: ctx.body.thread_id });
                const r = await ctx.call('ai:suggest', { assistantId, chatHistory, origin }, AI_CALL_OPTIONS());
                const { success, ...rest } = r || {};
                return rest;
            },
        }),
        route({
            method: 'GET', path: '/ai/usage/stats', scope: 'ai:manage', tags, operationId: 'getAiUsageStats',
            summary: tr('Thống kê token theo ngày'),
            query: s.object({ assistant_id: s.id().optional(), days: s.int().min(1).max(365).default(30) }),
            handler: async ctx => {
                const r = await ctx.call('ai:getUsageStats', { assistantId: ctx.query.assistant_id, days: ctx.query.days });
                return r?.stats ?? r?.data ?? [];
            },
        }),
        route({
            method: 'GET', path: '/ai/usage/logs', scope: 'ai:manage', tags, operationId: 'getAiUsageLogs',
            summary: tr('Nhật ký gọi AI'),
            query: s.object({ assistant_id: s.id().optional(), from: s.timestamp().optional(), to: s.timestamp().optional(), limit: s.int().min(1).max(1000).default(100) }),
            handler: async ctx => {
                const r = await ctx.call('ai:getUsageLogs', { assistantId: ctx.query.assistant_id, dateFrom: ctx.query.from, dateTo: ctx.query.to, limit: ctx.query.limit });
                return r?.logs ?? [];
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/ai-assistant', scope: 'ai:use', tags, operationId: 'getAccountAiAssistant',
            summary: tr('Trợ lý gán cho tài khoản (gợi ý / panel)'),
            params: accountParams,
            query: s.object({ role: s.enum(['suggestion', 'panel'] as const).default('suggestion') }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const r = await ctx.call('ai:getAccountAssistant', { zaloId: acc.id, role: ctx.query.role });
                return mapAssistant(r?.assistant ?? null);
            },
        }),

        // ── Reports ────────────────────────────────────────────────────────
        route({
            method: 'GET', path: '/analytics/:report', scope: 'analytics:read', tags: ['Báo cáo'], operationId: 'getAnalyticsReport',
            summary: tr('Báo cáo (dashboard, message-volume, peak-hours, contact-growth, segmentation, campaign-comparison, outreach, friend-requests, workflows, ai, response-time, employee-response-time, orders, label-usage)'),
            description: [
                tr('`employee-response-time`: tốc độ trả lời của từng nhân viên, tính như `response-time` (tin đầu tiên gửi sau tin của khách) và ghi cho nhân viên đã gửi tin đó từ Deplao của họ. Tin chủ shop gửi, gửi từ điện thoại, máy khác hay tự động nằm ở `notAttributed`. `waiting`: khách 1-1 nhắn sau cùng trong khoảng thời gian và chưa được trả lời.'),
                tr('`orders`: đơn Ship Nhanh tạo trong Deplao trên máy này (của chủ shop và nhân viên), theo ngày và theo người lên đơn. `cod` là tiền thu hộ, không phải doanh thu. Đơn tạo trong phần mềm bán hàng (POS) hoặc trên máy khác không có ở đây.'),
            ].join('\n'),
            params: s.object({ report: s.enum(Object.keys(REPORTS) as any) }),
            query: s.object({
                account_id: s.id().optional().describe(tr('Bắt buộc với báo cáo theo tài khoản')),
                from: s.timestamp().optional().describe(tr('Epoch ms (mặc định 30 ngày trước)')),
                to: s.timestamp().optional().describe(tr('Epoch ms (mặc định bây giờ)')),
                granularity: s.enum(['hour', 'day'] as const).default('day'),
                thread_type: s.enum(['user', 'group'] as const).optional(),
            }),
            handler: async ctx => {
                const rep = REPORTS[ctx.params.report];
                const now = Date.now();
                const sinceTs = ctx.query.from ?? now - 30 * 86_400_000;
                const untilTs = ctx.query.to ?? now;
                const payload: any = { sinceTs, untilTs, granularity: ctx.query.granularity };
                if (ctx.query.thread_type) payload.threadType = ctx.query.thread_type === 'group' ? 1 : 0;
                if (rep.perAccount) {
                    if (!ctx.query.account_id) throw new ApiError(400, 'VALIDATION_ERROR', tr('Báo cáo này cần account_id'));
                    const acc = await ctx.account(ctx.query.account_id);
                    payload.zaloId = acc.id;
                } else if (ctx.principal.accountIds !== null) {
                    throw new ApiError(403, 'FORBIDDEN_ACCOUNT', tr('Báo cáo toàn hệ thống cần key không giới hạn tài khoản'));
                }
                const r = await ctx.call(rep.channel, payload);
                const { success, ...rest } = r || {};
                return { report: ctx.params.report, label: rep.label, from: sinceTs, to: untilTs, ...rest };
            },
        }),
    ];
}
