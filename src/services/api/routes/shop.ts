/**
 * Shop lookups, read only: products and stock, orders, money received, from the sales software (Nhanh.vn, KiotViet, Haravan, Sapo,
 * Pancake POS), Ship Nhanh and the payment services (Casso, SePay) connected in Deplao. One shape whatever the software
 * (src/services/integrations/shop). IPC channels: integration:list, integration:execute (lookup actions only), db:getContactById.
 *
 * The raw actions of one integration, creating orders included, stay under /integrations with their own scopes: shop:read cannot
 * change anything. The data belongs to the shop, not to one chat account, so a key limited to some accounts may read it.
 *
 * Shop info: what the shop wrote for its own AI assistant (IPC ai:getAccountAssistant, ai:getFiles), so another AI can answer
 * customers the same way. Its own scope (shop:info): a prompt is not something every key that checks stock should read.
 */
import { s } from '../schema';
import { ApiContext, ApiError, route, RouteDef } from '../types';
import { accountParams, notFound, threadParams } from './common';
import { normalizeVnPhone } from '../../integrations/posOrderOwnership';
import { ORDER_STAGES } from '../../../shared/integrations/pos/orderStage';
import { findOrders, findProducts, listPayments, shopSources, type ShopAnswer, type ShopDeps } from '../../integrations/shop/shopLookup';
import { amount, httpsUrl, text, vnDay } from '../../integrations/shop/values';
import type { ShopCapability } from '../../integrations/shop/types';
import { tr } from '../../../shared/i18n';

/** Longer than one adapter call may take: the lookup has its own deadline per source. */
const ACTION_TIMEOUT_MS = 60_000;
const DAY_MS = 86_400_000;
const PAYMENT_DAYS_DEFAULT = 3;
const PAYMENT_DAYS_MAX = 31;

const paymentsCache: NonNullable<ShopDeps['paymentsCache']> = new Map();

async function depsOf(ctx: ApiContext): Promise<ShopDeps> {
    const res = await ctx.call('integration:list');
    return {
        sources: shopSources(res?.integrations || []),
        // logResult false: the answer holds customers' names, phones and payments, which must not end up in the app log
        execute: async (id, action, params) => (await ctx.call('integration:execute', { id, action, params, logResult: false }, { timeoutMs: ACTION_TIMEOUT_MS }))?.data,
        paymentsCache,
    };
}

/** `source` must name something connected: a typo would otherwise read as "nothing found". */
function checkSource(deps: ShopDeps, can: ShopCapability, source?: string): void {
    if (!source) return;
    const able = deps.sources.filter(item => item.can.includes(can));
    if (able.some(item => item.id === source || item.type === source)) return;
    throw new ApiError(400, 'VALIDATION_ERROR', tr('Chưa kết nối "{{source}}" cho việc này (đang có: {{list}})', {
        source, list: able.map(item => item.type).join(', ') || tr('chưa có kết nối nào'),
    }));
}

const answer = <T>(found: ShopAnswer<T>) => ({ items: found.items, sources: found.sources, failed: found.failed, complete: found.complete });

const sourceQuery = s.string().max(100).optional().describe(tr('Chỉ hỏi một nguồn: loại (vd. kiotviet) hoặc ID tích hợp. Bỏ trống = mọi nguồn đang bật'));
const ordersLimit = s.int().min(1).max(20).default(5).describe(tr('Số đơn mới nhất mỗi nguồn (1–20)'));

const sourceSchema = s.object({
    id: s.string(), type: s.string(), name: s.string(), can: s.array(s.enum(['products', 'orders', 'payments'] as const)),
});

function answerSchema(item: Record<string, any>) {
    return s.object({
        items: s.array(s.object({ ...item, source: s.string(), source_name: s.string() })),
        sources: s.array(sourceSchema).describe(tr('Các nguồn đã hỏi')),
        failed: s.array(s.object({ source: s.string(), source_name: s.string(), error: s.string() })).describe(tr('Nguồn không trả lời được và lý do')),
        complete: s.boolean().describe(tr('false = còn dữ liệu chưa lấy hết, nên tìm hẹp lại')),
    });
}

const productItem = {
    code: s.string(), barcode: s.string(), name: s.string(), unit: s.string(),
    price: s.number().nullable().describe(tr('Giá bán, VND')),
    original_price: s.number().nullable().describe(tr('Giá trước khi giảm')),
    stock: s.number().nullable().describe(tr('Số còn bán được; null = shop không theo dõi tồn của món này')),
    stock_by_branch: s.array(s.object({ branch: s.string(), stock: s.number() })),
    on_sale: s.boolean().describe(tr('false = đã ngừng bán')),
    image_url: s.string(),
};

const orderItem = {
    kind: s.enum(['order', 'invoice', 'shipment'] as const).describe(tr('order = đơn đặt, invoice = hoá đơn bán tại quầy (KiotViet), shipment = vận đơn Ship Nhanh')),
    code: s.string(), related_code: s.string(), created_at: s.timestamp().nullable(),
    stage: s.enum(ORDER_STAGES).nullable().describe(tr('Chặng của đơn, giống nhau cho mọi phần mềm')),
    status: s.string().describe(tr('Trạng thái theo cách gọi của phần mềm')),
    customer_name: s.string(), customer_phone: s.string(), address: s.string(),
    items: s.array(s.object({ name: s.string(), code: s.string(), quantity: s.number().nullable(), price: s.number().nullable() })),
    total: s.number().nullable(), paid: s.number().nullable(),
    to_collect: s.number().nullable().describe(tr('Còn phải thu khi giao (COD)')),
    shipping_fee: s.number().nullable(), discount: s.number().nullable(),
    payment_status: s.string().describe('unpaid | partially_paid | paid | refunded | ""'),
    carrier: s.string(), tracking_code: s.string(), tracking_url: s.string(), delivery_status: s.string(), delivered_at: s.timestamp().nullable(),
};

const paymentItem = {
    id: s.string(), at: s.timestamp().nullable(), amount: s.number(), content: s.string().describe(tr('Nội dung chuyển khoản do người chuyển ghi')),
    reference: s.string(), bank: s.string(), account_last4: s.string().describe(tr('4 số cuối tài khoản nhận')), payer_name: s.string(),
};

/** A pinned product as the assistant shows it. The stored row is the raw one of the sales software, purchase price included. */
function pinnedProduct(raw: any): { name: string; code: string; price: number | null; image_url: string } {
    return {
        name: text(raw?.name, raw?._name), code: text(raw?.code, raw?._code),
        price: amount(raw?._price, raw?.price) || null, image_url: httpsUrl(raw?._image, raw?.image),
    };
}

function pinnedProducts(json: unknown): any[] {
    try {
        const rows = JSON.parse(String(json || '[]'));
        return Array.isArray(rows) ? rows.map(pinnedProduct).filter(item => item.name) : [];
    } catch {
        return [];
    }
}

export function shopRoutes(): RouteDef[] {
    const tags = ['Bán hàng'];
    return [
        route({
            method: 'GET', path: '/shop/sources', scope: 'shop:read', tags, operationId: 'listShopSources',
            summary: tr('Phần mềm bán hàng, vận chuyển, thanh toán đang kết nối và tra được gì'),
            response: s.array(sourceSchema),
            handler: async ctx => (await depsOf(ctx)).sources,
        }),
        route({
            method: 'GET', path: '/shop/products', scope: 'shop:read', tags, operationId: 'searchShopProducts',
            summary: tr('Tìm sản phẩm: giá bán, tồn kho'),
            description: tr('Hỏi mọi phần mềm bán hàng đang bật cùng lúc. Mỗi dòng là một món bán được (mỗi size, màu một dòng). Không trả giá nhập, giá vốn, giá sỉ.'),
            query: s.object({
                q: s.string().min(1).max(200).describe(tr('Tên, mã hàng hoặc mã vạch')),
                limit: s.int().min(1).max(50).default(20).describe(tr('Số sản phẩm lấy từ mỗi nguồn (1–50)')),
                source: sourceQuery,
            }),
            response: answerSchema(productItem),
            handler: async ctx => {
                const deps = await depsOf(ctx);
                checkSource(deps, 'products', ctx.query.source);
                return answer(await findProducts(deps, { query: ctx.query.q, limit: ctx.query.limit, source: ctx.query.source }));
            },
        }),
        route({
            method: 'GET', path: '/shop/orders', scope: 'shop:read', tags, operationId: 'searchShopOrders',
            summary: tr('Tra đơn theo mã đơn hoặc số điện thoại khách'),
            description: tr('Gửi đúng một trong hai: `code` hoặc `phone`. Chỉ trả đơn mang đúng mã / đúng số đó. Mã là mã khách nhìn thấy (#1001, DH000123, HD000123, mã vận đơn).'),
            query: s.object({
                code: s.string().min(1).max(100).optional().describe(tr('Mã đơn, mã hoá đơn hoặc mã vận đơn')),
                phone: s.string().min(8).max(20).optional().describe(tr('Số điện thoại trên đơn')),
                limit: ordersLimit,
                source: sourceQuery,
            }),
            response: answerSchema(orderItem),
            handler: async ctx => {
                const { code, phone, limit, source } = ctx.query;
                if (!code === !phone) throw new ApiError(400, 'VALIDATION_ERROR', tr('Gửi đúng một trong hai: code hoặc phone'));
                if (phone && normalizeVnPhone(phone).length < 9) throw new ApiError(400, 'VALIDATION_ERROR', tr('Số điện thoại không hợp lệ'));
                const deps = await depsOf(ctx);
                checkSource(deps, 'orders', source);
                return answer(await findOrders(deps, { code, phone, limit, source }));
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/conversations/:threadId/shop-orders', scope: 'shop:read', tags, operationId: 'listConversationShopOrders',
            summary: tr('Đơn của khách trong một hội thoại'),
            description: tr('Vận đơn Ship Nhanh tạo từ hội thoại này, cộng đơn của số điện thoại đã lưu ở khách. `phone` rỗng nghĩa là khách chưa có số điện thoại.'),
            params: threadParams,
            query: s.object({ limit: ordersLimit, source: sourceQuery }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const threadId = String(ctx.params.threadId);
                const contact = (await ctx.call('db:getContactById', { zaloId: acc.id, contactId: threadId }))?.contact;
                if (!contact) notFound(`hội thoại ${threadId}`);
                const deps = await depsOf(ctx);
                checkSource(deps, 'orders', ctx.query.source);
                const phone = normalizeVnPhone(contact.phone);
                const found = await findOrders(deps, { phone, thread: { accountId: acc.id, threadId }, limit: ctx.query.limit, source: ctx.query.source });
                return { phone, ...answer(found) };
            },
        }),
        route({
            method: 'GET', path: '/accounts/:accountId/shop-info', scope: 'shop:info', tags, operationId: 'getShopInfo',
            summary: tr('Thông tin shop đã viết cho trợ lý AI'),
            description: tr('Lấy từ trợ lý AI gợi ý trả lời cho tài khoản này (chưa gán thì trợ lý mặc định): lời dặn, chữ trong file kiến thức, sản phẩm đã ghim. Không trả API key, mô hình hay địa chỉ API. `assistant` rỗng nghĩa là chưa có trợ lý nào đang bật.'),
            params: accountParams,
            response: s.object({
                assistant: s.string().describe(tr('Tên trợ lý')),
                guidance: s.string().describe(tr('Lời dặn (system prompt)')),
                files: s.array(s.object({ name: s.string(), text: s.string().describe(tr('Rỗng nếu Deplao không đọc được chữ trong file')) })),
                products: s.array(s.object({ name: s.string(), code: s.string(), price: s.number().nullable().describe(tr('Giá lúc ghim, có thể đã cũ')), image_url: s.string() })),
            }),
            handler: async ctx => {
                const acc = await ctx.account(ctx.params.accountId);
                const assistant = (await ctx.call('ai:getAccountAssistant', { zaloId: acc.id, role: 'suggestion' }))?.assistant;
                if (!assistant) return { assistant: '', guidance: '', files: [], products: [] };
                const files = (await ctx.call('ai:getFiles', { assistantId: assistant.id }))?.files || [];
                return {
                    assistant: text(assistant.name),
                    guidance: text(assistant.systemPrompt),
                    files: files.map((file: any) => ({ name: text(file?.fileName), text: text(file?.contentText) })),
                    products: pinnedProducts(assistant.pinnedProductsJson),
                };
            },
        }),
        route({
            method: 'GET', path: '/shop/payments', scope: 'shop:read', tags, operationId: 'listShopPayments',
            summary: tr('Tiền khách chuyển vào tài khoản của shop (Casso, SePay)'),
            description: tr('Chỉ có tiền vào, mới nhất trước. Không trả số dư, tiền ra hay số tài khoản đầy đủ. Mỗi lần hỏi tối đa {{max}} ngày; hỏi lại trong 30 giây dùng lại kết quả vừa lấy.', { max: PAYMENT_DAYS_MAX }),
            query: s.object({
                from: s.timestamp().optional().describe(tr('Từ lúc (epoch ms). Bỏ trống = từ đầu ngày, {{days}} ngày gần nhất', { days: PAYMENT_DAYS_DEFAULT })),
                to: s.timestamp().optional().describe(tr('Đến lúc (epoch ms). Bỏ trống = bây giờ')),
                amount: s.number().min(1).optional().describe(tr('Đúng số tiền này, VND')),
                q: s.string().max(200).optional().describe(tr('Chữ trong nội dung chuyển khoản, mã giao dịch hoặc tên người chuyển; không cần dấu')),
                limit: s.int().min(1).max(100).default(20),
                source: sourceQuery,
            }),
            response: answerSchema(paymentItem),
            handler: async ctx => {
                const { q, limit, source } = ctx.query;
                const to = ctx.query.to ?? Date.now();
                const from = ctx.query.from ?? Date.parse(`${vnDay(to - (PAYMENT_DAYS_DEFAULT - 1) * DAY_MS)}T00:00:00+07:00`);
                if (from > to) throw new ApiError(400, 'VALIDATION_ERROR', tr('from phải trước to'));
                if (to - from > PAYMENT_DAYS_MAX * DAY_MS) throw new ApiError(400, 'VALIDATION_ERROR', tr('Mỗi lần hỏi tối đa {{max}} ngày', { max: PAYMENT_DAYS_MAX }));
                const deps = await depsOf(ctx);
                checkSource(deps, 'payments', source);
                return answer(await listPayments(deps, { from, to, amount: ctx.query.amount, query: q, limit, source }));
            },
        }),
    ];
}
