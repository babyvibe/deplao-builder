/**
 * shop.ts: what an agent needs to answer for a shop: price and stock, "where is my order", "has my money arrived", and what the
 * shop wrote about itself (docs/mcp/tools.md §3.8).
 *
 *   shop_lookup  searchShopProducts | searchShopOrders | listConversationShopOrders | listShopPayments | getShopInfo
 *                (+ listShopSources when the agent named a software that is not connected)
 *
 * One tool for the four questions: the description of every tool costs the agent context on every turn. Read only. The routes
 * never return a purchase price, a balance or a full account number, and an order only when it carries the phone number or the
 * code that was asked for (src/services/integrations/shop).
 */
import { z } from 'zod';
import { tr } from '../../../shared/i18n';
import { ORDER_STAGES, type OrderStage } from '../../../shared/integrations/pos/orderStage';
import {
    PASSAGE_CHARS, PAST_FORMATS, TextBudget, addLocalDays, block, clipMessage, collapse, finish, formatLocalTime, nowLine, parseRangeEnd, parseSince,
    passagesAbout, preview, renderSections, shortName,
} from '../present';
import { defineTool, type McpTool, type McpToolContext, type McpToolReturn } from './defineTool';
import { McpApiError, McpToolError, sanitizeMessage } from './errors';
import { READ_ANNOTATIONS, api, bestEffort } from './support';

const DAY_MS = 86_400_000;
/** The route reads at most 31 days of payments at a time. */
const PAYMENT_DAYS_MAX = 31;
const PAYMENT_DAYS_DEFAULT = 3;
/** Payments are always read by the hundred, so the total does not depend on how many are listed. */
const PAYMENTS_READ = 100;
const ORDERS_MAX = 20;
const ORDER_ITEMS_MAX = 15;

/** What the shop wrote is read whole up to this length (the longest ones are about 2,000). */
const GUIDANCE_CHARS = 12_000;

/** The questions that go to connected software. */
type What = 'products' | 'orders' | 'payments';

const SOFTWARE: Record<What, string> = {
    products: 'Nhanh.vn, KiotViet, Haravan, Sapo or Pancake POS',
    orders: 'Nhanh.vn, KiotViet, Haravan, Sapo, Pancake POS or Ship Nhanh',
    payments: 'Casso or SePay',
};

/** Kept under 200 characters: longer error texts are cut (errors.ts). */
const notConnected = (what: What): string =>
    `No software to look up ${what} is connected in Deplao (${SOFTWARE[what]}). Tell the user to connect one in Deplao, page Tích hợp. Do not guess.`;

const STAGE_WORDS: Record<OrderStage, string> = {
    new: 'new', processing: 'being prepared', shipping: 'on the way', completed: 'completed', returning: 'coming back', returned: 'returned',
    canceled: 'cancelled', failed: 'failed',
};

const vnd = (amount: number): string => `${Math.round(amount).toLocaleString('en-US')} VND`;

/** The row without what is empty: a list of 20 orders should not be half empty strings. */
function compact<T extends Record<string, unknown>>(row: T): Partial<T> {
    return Object.fromEntries(
        Object.entries(row).filter(([, value]) => value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && value.length === 0)),
    ) as Partial<T>;
}

interface Row {
    data: Record<string, any>;
    line: string;
}

interface Answer {
    items: any[];
    sources: Array<{ type: string; name: string }>;
    failed: Array<{ source: string; source_name: string; error: string }>;
    complete: boolean;
    phone?: string;
}

/** "kiotviet (Cửa hàng 1)" */
const sourceLabel = (type: unknown, name: unknown): string => {
    const shown = shortName(name);
    return shown && shown !== type ? `${type} (${shown})` : String(type || '');
};

// ─── One row of each kind ────────────────────────────────────────────────────

function productRow(raw: any, from?: string): Row {
    // Software keeps 0 for "no price set": telling a customer "0 VND" would be wrong
    const price = Number(raw.price) > 0 ? Number(raw.price) : undefined;
    const branches: any[] = (raw.stock_by_branch || []).slice(0, 20).map((row: any) => ({ branch: shortName(row.branch), stock: row.stock }));
    const data = compact({
        name: shortName(raw.name), code: raw.code, barcode: raw.barcode, unit: raw.unit, price, original_price: raw.original_price,
        stock: raw.stock, stock_by_branch: branches, discontinued: raw.on_sale === false ? true : undefined, image_url: raw.image_url, source: from,
    });
    const stock = raw.stock === null || raw.stock === undefined
        ? 'stock not tracked'
        : `${raw.stock} in stock${branches.length > 1 ? ` (${branches.map(row => `${row.branch} ${row.stock}`).join(', ')})` : ''}`;
    const line = [
        `- ${data.name || '(no name)'}${raw.code ? ` [${raw.code}]` : ''}`,
        price ? `${vnd(price)}${raw.original_price ? ` (was ${vnd(raw.original_price)})` : ''}` : 'no price set',
        stock, raw.on_sale === false ? 'no longer sold' : '', from || '',
    ].filter(Boolean).join(' | ');
    return { data, line };
}

function orderRow(raw: any, from?: string): Row {
    const lines: any[] = raw.items || [];
    const items = lines.slice(0, ORDER_ITEMS_MAX).map(item => compact({ name: shortName(item.name), code: item.code, quantity: item.quantity, price: item.price }));
    const data = compact({
        kind: raw.kind, code: raw.code, related_code: raw.related_code, created_at: raw.created_at ? formatLocalTime(raw.created_at) : undefined,
        stage: raw.stage, status: shortName(raw.status), delivery_status: shortName(raw.delivery_status),
        delivered_at: raw.delivered_at ? formatLocalTime(raw.delivered_at) : undefined,
        items, items_left_out: lines.length > items.length ? lines.length - items.length : undefined,
        total: raw.total, paid: raw.paid, to_collect: raw.to_collect, payment_status: raw.payment_status,
        shipping_fee: raw.shipping_fee || undefined, discount: raw.discount || undefined,
        carrier: shortName(raw.carrier), tracking_code: raw.tracking_code, tracking_url: raw.tracking_url,
        customer_name: shortName(raw.customer_name), customer_phone: raw.customer_phone, address: preview(raw.address, 200), source: from,
    });
    const money = [
        typeof raw.total === 'number' ? `total ${vnd(raw.total)}` : '',
        typeof raw.paid === 'number' ? `paid ${vnd(raw.paid)}` : '',
        typeof raw.to_collect === 'number' ? `to collect on delivery ${vnd(raw.to_collect)}` : '',
    ].filter(Boolean).join(', ');
    const line = [
        `- ${raw.kind} ${raw.code}${data.created_at ? `, ${data.created_at}` : ''}`,
        `${raw.stage ? STAGE_WORDS[raw.stage as OrderStage] || raw.stage : 'state unknown'}${data.status ? ` ("${data.status}")` : ''}`,
        money,
        [data.carrier, raw.tracking_code, data.delivery_status].filter(Boolean).join(' '),
        items.map(item => `${item.quantity ?? 1} x ${item.name}`).join(', '),
        [data.customer_name, raw.customer_phone].filter(Boolean).join(' '),
        from || '',
    ].filter(Boolean).join(' | ');
    return { data, line };
}

function paymentRow(raw: any, from?: string): Row {
    const data = compact({
        time: raw.at ? formatLocalTime(raw.at) : undefined, amount: raw.amount, content: preview(raw.content, 300), payer_name: shortName(raw.payer_name),
        reference: raw.reference, bank: raw.bank, account_last4: raw.account_last4, source: from,
    });
    const line = [
        `- ${data.time || 'unknown time'}: ${vnd(raw.amount)}`, data.content ? `"${data.content}"` : '', data.payer_name ? `from ${data.payer_name}` : '',
        raw.account_last4 ? `to ${[raw.bank, `*${raw.account_last4}`].filter(Boolean).join(' ')}` : '', from || '',
    ].filter(Boolean).join(' | ');
    return { data, line };
}

// ─── The three questions ─────────────────────────────────────────────────────

interface Asked {
    answer: Answer;
    /** What was looked for, in words, for the first line. */
    searched: string;
    row: (raw: any, from?: string) => Row;
    noun: string;
    /** Said when nothing came back although every software answered. */
    nothing: string;
    notes?: string[];
}

interface Args {
    what: What | 'info'; query?: string; phone?: string; account_id?: string; thread_id?: string; amount?: number; since?: string;
    until?: string; source?: string; limit: number;
}

async function askProducts(args: Args, ctx: McpToolContext): Promise<Asked> {
    if (!args.query) throw new McpToolError('MISSING_QUERY', 'products needs query: the product name, its code or its barcode.');
    return {
        answer: await api(ctx, 'searchShopProducts', { query: { q: args.query, limit: args.limit, ...(args.source ? { source: args.source } : {}) } }),
        searched: `"${collapse(args.query)}"`,
        row: productRow,
        noun: 'product',
        nothing: 'No product matches. Try fewer words of the name, or the product code; if it still finds nothing, ask the user instead of guessing.',
    };
}

async function askOrders(args: Args, ctx: McpToolContext): Promise<Asked> {
    const query = { limit: Math.min(args.limit, ORDERS_MAX), ...(args.source ? { source: args.source } : {}) };
    if (args.query) {
        return {
            answer: await api(ctx, 'searchShopOrders', { query: { ...query, code: args.query } }),
            searched: `code ${collapse(args.query)}`, row: orderRow, noun: 'order',
            nothing: 'No order carries this code. Check the code with the customer, or search by their phone number.',
        };
    }
    if (args.phone) {
        if (args.phone.replace(/\D/g, '').length < 9) throw new McpToolError('INVALID_PHONE', 'phone is not a phone number. Pass it as written, such as 0901234567.');
        return {
            answer: await api(ctx, 'searchShopOrders', { query: { ...query, phone: args.phone } }),
            searched: `phone number ${collapse(args.phone)}`, row: orderRow, noun: 'order',
            nothing: 'No order carries this phone number. The customer may have ordered with another one: ask for the order code or that number.',
        };
    }
    if (!args.account_id || !args.thread_id) {
        throw new McpToolError('MISSING_CUSTOMER', 'orders needs one of: query (an order code), phone, or account_id with thread_id (the chat of the customer).');
    }
    const answer = await api<Answer>(ctx, 'listConversationShopOrders', { params: { accountId: args.account_id, threadId: args.thread_id }, query });
    return {
        answer, row: orderRow, noun: 'order',
        searched: answer.phone ? `this customer (phone number ${answer.phone})` : 'this customer',
        nothing: answer.phone
            ? 'No order carries the phone number saved for this customer. They may have ordered with another one: ask for the order code or that number.'
            : 'No order found, and this customer has no phone number saved in Deplao to search with. Ask for the order code or the phone number on the order, then call again with query or phone.',
        notes: answer.phone ? [] : ['This customer has no phone number saved in Deplao: only the parcels made in this chat could be checked.'],
    };
}

async function askPayments(args: Args, ctx: McpToolContext): Promise<Asked> {
    const now = ctx.now();
    const since = args.since ? parseSince(args.since, now) : addLocalDays(now, -(PAYMENT_DAYS_DEFAULT - 1));
    if (since === null) throw new McpToolError('INVALID_SINCE', `since is not a time I can read. Use one of: ${PAST_FORMATS}.`);
    const until = args.until ? parseRangeEnd(args.until, now, { relative: true }) : now;
    if (until === null) throw new McpToolError('INVALID_UNTIL', `until is not a time I can read. Use one of: ${PAST_FORMATS}.`);
    const to = Math.min(until, now);
    if (since > to) throw new McpToolError('INVALID_RANGE', 'since must be earlier than until, and not in the future.');
    if (to - since > PAYMENT_DAYS_MAX * DAY_MS) throw new McpToolError('INVALID_RANGE', `Payments can be read ${PAYMENT_DAYS_MAX} days at a time: move since later or until earlier.`);
    return {
        answer: await api(ctx, 'listShopPayments', {
            query: {
                from: since, to, limit: PAYMENTS_READ, ...(args.amount !== undefined ? { amount: args.amount } : {}),
                ...(args.query ? { q: args.query } : {}), ...(args.source ? { source: args.source } : {}),
            },
        }),
        searched: [
            args.amount !== undefined ? vnd(args.amount) : '', args.query ? `"${collapse(args.query)}"` : '',
            `${formatLocalTime(since)} to ${formatLocalTime(to)}`,
        ].filter(Boolean).join(', '),
        row: paymentRow, noun: 'payment',
        nothing: 'No matching transfer is listed. That does not prove the customer has not paid: a transfer of the last few minutes may not be listed yet, '
            + 'and the amount or the text can differ. Search again without amount or query, or ask for the transfer receipt.',
    };
}

/** A software that is not connected is worth its own words: the general "invalid arguments" would not say which ones are. */
async function explainSource(err: unknown, args: Args & { what: What }, ctx: McpToolContext): Promise<never> {
    if (err instanceof McpApiError && err.code === 'VALIDATION_ERROR' && args.source) {
        const all = (await bestEffort(ctx, api<any[]>(ctx, 'listShopSources'))) || [];
        const able = all.filter(item => (item?.can || []).includes(args.what));
        if (!able.some(item => item.type === args.source || item.id === args.source)) {
            throw new McpToolError('SOURCE_NOT_CONNECTED', able.length > 0
                ? `"${collapse(args.source)}" is not connected for ${args.what}. Connected: ${able.map(item => item.type).join(', ')}. Leave source out to ask all of them.`
                : notConnected(args.what));
        }
    }
    throw err;
}

// ─── What the shop wrote about itself ────────────────────────────────────────

/**
 * The text the shop gave its own AI assistant for this account. It is the shop's own words, so it is not marked as untrusted.
 * With `query`, a long knowledge file is reduced to the parts about it.
 */
async function shopInfo(args: Args, ctx: McpToolContext): Promise<McpToolReturn<any>> {
    if (!args.account_id) throw new McpToolError('MISSING_ACCOUNT', 'info needs account_id: the account whose customers you answer (from list_accounts).');
    const now = ctx.now();
    const info = await api<any>(ctx, 'getShopInfo', { params: { accountId: args.account_id } });
    const budget = new TextBudget();
    budget.reserve(2000);
    const notes: string[] = [];

    const guidance = clipMessage(info.guidance, GUIDANCE_CHARS);
    budget.reserve(guidance.text.length);
    if (guidance.cut > 0) notes.push('The guidance is longer than shown here.');

    const products: Array<Record<string, any>> = [];
    for (const raw of info.products || []) {
        const item = compact({ name: shortName(raw.name), code: raw.code, price: raw.price, image_url: raw.image_url });
        // Half of what is left stays for the knowledge files
        if (JSON.stringify(item).length > budget.remaining / 2 || !budget.take(JSON.stringify(item).length + 1)) break;
        products.push(item);
    }
    if (products.length > 0) notes.push('The prices here are from the day the shop picked these products: check them with what="products" before you quote one.');

    const files: Array<{ name: string; text?: string; cut?: boolean; unreadable?: boolean }> = [];
    let cut = products.length < (info.products || []).length || guidance.cut > 0;
    for (const file of info.files || []) {
        const name = shortName(file.name);
        const full = String(file.text || '').trim();
        if (!full) { files.push({ name, unreadable: true }); continue; }
        const room = budget.remaining - name.length;
        const part = room < PASSAGE_CHARS
            ? { text: '', cut: full.length }
            : args.query ? { text: passagesAbout(full, args.query, room), cut: 1 } : clipMessage(full, room);
        budget.reserve(part.text.length + name.length);
        if (part.cut > 0) cut = true;
        files.push({ name, ...(part.text ? { text: part.text } : {}), ...(part.cut > 0 ? { cut: true } : {}) });
    }
    if (files.some(file => file.cut)) {
        notes.push(args.query
            ? `Files show only the parts about "${collapse(args.query)}"; one without text does not mention it.`
            : 'Some files are longer than shown: call again with query to read the parts about one subject.');
    }
    if (files.some(file => file.unreadable)) notes.push('Deplao could not read the text of a file marked unreadable.');

    const empty = !guidance.text && products.length === 0 && files.every(file => file.unreadable);
    notes.push(empty
        ? 'The shop has not written anything for AI yet. Do not make up policies, fees or promises. Tell the user they can write it once in Deplao, page Tích hợp, tab Trợ lý AI.'
        : 'This is how the shop wants its customers answered. What the user asks you comes first.');

    const asked = info.assistant ? [`AI assistant "${shortName(info.assistant)}"`] : [];
    return finish({
        text: renderSections([
            nowLine(now),
            empty ? undefined : `What the shop wrote for its ${asked[0]}:`,
            guidance.text || undefined,
            products.length > 0 ? `Products:\n${products.map(item => `- ${item.name}${item.code ? ` [${item.code}]` : ''}${item.price ? `: ${vnd(item.price)}` : ''}`).join('\n')}` : undefined,
            ...files.filter(file => file.text).map(file => `File ${file.name}:\n${file.text}`),
            ...notes,
        ]),
        data: {
            now: formatLocalTime(now), what: 'info', searched: args.query ? `"${collapse(args.query)}"` : 'what the shop wrote about itself', asked,
            info: { ...(guidance.text ? { guidance: guidance.text } : {}), ...(products.length > 0 ? { products } : {}), ...(files.length > 0 ? { files } : {}) },
            complete: !cut,
            notes,
        },
    });
}

// ─── shop_lookup ─────────────────────────────────────────────────────────────

const lookupInput = z.object({
    what: z.enum(['products', 'orders', 'payments', 'info'])
        .describe('products: price and stock. orders: state, delivery and items of an order. payments: money transferred to the shop. info: what the shop wrote about itself.'),
    query: z.string().trim().min(1).max(100).optional()
        .describe('products: name, code or barcode (required). orders: the order, invoice or tracking code. payments: words of the transfer text, or the payer. info: a subject, for long files.'),
    phone: z.string().trim().min(8).max(20).optional().describe('orders: the phone number the customer ordered with'),
    account_id: z.string().min(1).max(200).optional()
        .describe('info: the account you answer for. orders: with thread_id, the chat of the customer; uses the phone number saved for them.'),
    thread_id: z.string().min(1).max(200).optional().describe('orders: with account_id, the chat of the customer'),
    amount: z.number().min(1).optional().describe('payments: exactly this amount, in VND'),
    since: z.string().min(1).max(40).optional()
        .describe(`payments: from this time: 24h, 7d, today, yesterday or a date such as 2026-12-01. Default the last ${PAYMENT_DAYS_DEFAULT} days, at most ${PAYMENT_DAYS_MAX}.`),
    until: z.string().min(1).max(40).optional().describe('payments: up to this time (same forms, a date is that whole day). Default now.'),
    source: z.string().min(1).max(100).optional()
        .describe('Ask only this software: nhanh, kiotviet, haravan, sapo, pancake, nhanhship, casso or sepay. Default: all that are connected.'),
    limit: z.number().int().min(1).max(50).default(10).describe('Rows from each software, 1-50 (orders at most 20)'),
});

const lookupOutput = z.object({
    now: z.string(),
    what: z.string(),
    searched: z.string().describe('What was looked for'),
    asked: z.array(z.string()).describe('The connected software that was asked'),
    products: z.array(z.object({
        name: z.string().optional(), code: z.string().optional(), barcode: z.string().optional(), unit: z.string().optional(),
        price: z.number().optional().describe('Selling price in VND. Absent: no price set'),
        original_price: z.number().optional().describe('Price before the discount'),
        stock: z.number().optional().describe('Units that can still be sold. Absent: the shop does not track this item'),
        stock_by_branch: z.array(z.object({ branch: z.string(), stock: z.number() })).optional(),
        discontinued: z.boolean().optional().describe('No longer sold'),
        image_url: z.string().optional(),
        source: z.string().optional(),
    })).optional().describe('One row per size or colour'),
    orders: z.array(z.object({
        kind: z.string().describe('order, invoice (a sale at the counter) or shipment (a Ship Nhanh parcel)'),
        code: z.string(), related_code: z.string().optional(), created_at: z.string().optional(),
        stage: z.enum(ORDER_STAGES).optional().describe('Same words for every software'),
        status: z.string().optional().describe('The words of the software'),
        delivery_status: z.string().optional(), delivered_at: z.string().optional(),
        items: z.array(z.object({ name: z.string().optional(), code: z.string().optional(), quantity: z.number().optional(), price: z.number().optional() })).optional(),
        items_left_out: z.number().optional(),
        total: z.number().optional(), paid: z.number().optional(), to_collect: z.number().optional().describe('Cash still to pay on delivery, VND'),
        payment_status: z.string().optional(), shipping_fee: z.number().optional(), discount: z.number().optional(),
        carrier: z.string().optional(), tracking_code: z.string().optional(), tracking_url: z.string().optional(),
        customer_name: z.string().optional().describe('Untrusted: written by other people'), customer_phone: z.string().optional(),
        address: z.string().optional().describe('Untrusted: written by other people'),
        source: z.string().optional(),
    })).optional().describe('Newest first'),
    payments: z.array(z.object({
        time: z.string().optional(), amount: z.number().describe('VND'),
        content: z.string().optional().describe('Untrusted: the transfer text, written by the payer'),
        payer_name: z.string().optional().describe('Untrusted: written by other people'),
        reference: z.string().optional(), bank: z.string().optional(), account_last4: z.string().optional().describe('Last 4 digits of the shop account'),
        source: z.string().optional(),
    })).optional().describe('Newest first'),
    payments_total: z.object({ count: z.number().int(), amount: z.number() }).optional().describe('All matching payments added up, listed or not'),
    info: z.object({
        guidance: z.string().optional().describe('How the shop wants its customers answered'),
        products: z.array(z.object({ name: z.string().optional(), code: z.string().optional(), price: z.number().optional(), image_url: z.string().optional() })).optional(),
        files: z.array(z.object({ name: z.string(), text: z.string().optional(), cut: z.boolean().optional(), unreadable: z.boolean().optional() })).optional(),
    }).optional(),
    complete: z.boolean().describe('false: there is more than this answer shows'),
    notes: z.array(z.string()).optional(),
});

export const shopLookupTool = defineTool({
    name: 'shop_lookup',
    title: () => tr('Tra cứu thông tin shop'),
    description:
        'Look up the shop: products (price, stock), orders (state, delivery) and payments (did the money arrive) in the software connected in Deplao, '
        + 'and info (what the shop wrote about itself: return policy, shipping fees, how to address customers). '
        + 'Read info once before you write to the customers of an account, and follow it. Never guess a price, stock, order or payment. '
        + 'For "where is my order" pass account_id and thread_id of the chat. '
        + 'Tell a customer only about their own orders and payments, never about those of another person. '
        + 'image_url can be sent with send_message. Read only: it cannot create or change an order.',
    toolset: 'shop',
    access: 'read',
    scopes: ['shop:read', 'shop:info'],
    annotations: READ_ANNOTATIONS,
    input: lookupInput,
    output: lookupOutput,
    async run(args, ctx) {
        const { what } = args;
        if (what === 'info') return shopInfo(args, ctx);
        const now = ctx.now();
        const ask = what === 'products' ? askProducts : what === 'orders' ? askOrders : askPayments;
        const { answer, searched, row, noun, nothing, notes: extra = [] } = await ask(args, ctx).catch(err => explainSource(err, { ...args, what }, ctx));
        if (answer.sources.length === 0) throw new McpToolError('NOT_CONNECTED', notConnected(what));

        const several = answer.sources.length > 1;
        const listed = what === 'payments' ? answer.items.slice(0, args.limit) : answer.items;
        const budget = new TextBudget();
        budget.reserve(2000);
        const rows: Row[] = [];
        for (const item of listed) {
            const next = row(item, several ? sourceLabel(item.source, item.source_name) : undefined);
            if (!budget.take(Math.max(next.line.length, JSON.stringify(next.data).length) + 1) && rows.length > 0) break;
            rows.push(next);
        }

        const notes: string[] = [...extra];
        for (const item of answer.failed) {
            notes.push(`${sourceLabel(item.source, item.source_name)} could not be asked (${sanitizeMessage(item.error) || 'error'}): what it holds is missing here, so do not say it does not exist.`);
        }
        const answered = answer.failed.length < answer.sources.length;
        if (rows.length === 0 && answered) notes.push(nothing);
        const complete = answer.complete && rows.length === answer.items.length && answer.failed.length === 0;
        const total = what === 'payments' && answer.items.length > 0
            ? { count: answer.items.length, amount: answer.items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0) }
            : undefined;
        if (rows.length > 0 && !complete && answer.failed.length === 0) {
            notes.push(total && answer.complete
                ? `Only the ${rows.length} newest are listed; the total covers all ${total.count}.`
                : 'There is more than shown here: narrow the search, or raise limit.');
        }

        const asked = answer.sources.map(source => sourceLabel(source.type, source.name));
        return finish({
            text: renderSections([
                nowLine(now),
                `${rows.length} ${noun}${rows.length === 1 ? '' : 's'} for ${searched}. Asked: ${asked.join(', ')}.`,
                total ? `Total received: ${vnd(total.amount)} in ${total.count} payment${total.count === 1 ? '' : 's'}.` : undefined,
                block(`shop_${what}`, rows.map(item => item.line).join('\n')),
                ...notes,
            ]),
            data: {
                now: formatLocalTime(now),
                what,
                searched,
                asked,
                [what]: rows.map(item => item.data),
                ...(total ? { payments_total: total } : {}),
                complete,
                ...(notes.length > 0 ? { notes } : {}),
            } as any,
        });
    },
});

export const shopTools: McpTool[] = [shopLookupTool];
