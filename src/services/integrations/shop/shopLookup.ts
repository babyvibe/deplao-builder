/**
 * shopLookup.ts: answers "is it in stock", "where is my order", "has the money arrived" from the software the shop connected in
 * Deplao, whichever it is. Read only: it calls lookup actions of the adapters and nothing else.
 *
 * Every source is asked at the same time; one that fails or is too slow is named in `failed` and the others still answer.
 * Orders are only returned when they really carry the phone number (or the code) that was asked for: several platforms quietly
 * ignore a filter they do not know and answer with other people's orders (posOrderOwnership.ts).
 *
 * The caller brings `execute` (the API route: the integration:execute channel), so this file has no Electron and no HTTP.
 */
import { orderCodeKey } from '../orderNumberSearch';
import { normalizeVnPhone } from '../posOrderOwnership';
import { foldVietnamese } from '../vnPlaceNames';
import { customerPhones, orderCodes, orderPhones, shopOrder } from './orders';
import { shopPayment } from './payments';
import { shopProducts } from './products';
import type { FromSource, ShopCapability, ShopOrder, ShopPayment, ShopProduct, ShopSource } from './types';
import { list, text, vnDateTime, vnDay } from './values';

const CAPABILITIES: Record<string, ShopCapability[]> = {
  nhanh: ['products', 'orders'],
  kiotviet: ['products', 'orders'],
  haravan: ['products', 'orders'],
  sapo: ['products', 'orders'],
  pancake: ['products', 'orders'],
  nhanhship: ['orders'],
  casso: ['payments'],
  sepay: ['payments'],
};

/** A source that takes longer is reported instead of holding the answer (agents give up on a call after about a minute). */
const SOURCE_DEADLINE_MS = 30_000;
/** One product can have dozens of variants. */
const PRODUCT_ROWS_MAX = 60;
const PAYMENT_ROWS_READ = 100;
/** Casso allows 2 calls a minute on its free plan: the same question asked again within this time reuses the answer. */
export const PAYMENTS_CACHE_MS = 30_000;

export interface ShopDeps {
  sources: ShopSource[];
  /** Runs one adapter action; rejects with an Error whose message is the platform's. */
  execute: (sourceId: string, action: string, params: Record<string, any>) => Promise<any>;
  /** Raw payment lists by question, kept by the caller between calls. */
  paymentsCache?: Map<string, { at: number; rows: Promise<any[]> }>;
  now?: () => number;
  deadlineMs?: number;
}

export interface ShopAnswer<T> {
  items: Array<T & FromSource>;
  /** Sources that were asked. */
  sources: ShopSource[];
  failed: Array<FromSource & { error: string }>;
  /** false: a source had more than was read. */
  complete: boolean;
}

/** The enabled connections that can answer shop questions, from the integration:list rows. */
export function shopSources(integrations: any[]): ShopSource[] {
  return list(integrations)
    .filter((row) => row?.enabled && CAPABILITIES[row?.type])
    .map((row) => ({ id: String(row.id), type: String(row.type), name: text(row.name, row.type), can: CAPABILITIES[row.type] }));
}

/** Sources with the capability; `only` narrows by type ("kiotviet") or by connection id. */
function pick(deps: ShopDeps, can: ShopCapability, only?: string): ShopSource[] {
  return deps.sources.filter((source) => source.can.includes(can) && (!only || only === source.type || only === source.id));
}

/** What the platform said, on one line. Addresses are dropped: some platforms take the shop's key in the query string. */
const messageOf = (err: unknown): string => {
  const message = err instanceof Error ? err.message : String(err ?? '');
  return message.replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim().slice(0, 200) || 'ERROR';
};

/** "No such order" as the platforms say it (KiotViet also answers 400 and 420): an answer, not a failure. */
const isNotFound = (err: unknown): boolean =>
  /\b(404|420)\b|status code 400\b|\bnot found\b|không tìm thấy (đơn|khách|sản phẩm|hoá đơn|hóa đơn)/i.test(err instanceof Error ? err.message : String(err ?? ''));

async function orNothing<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer after ${Math.round(ms / 1000)} seconds`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

interface SourceRows<T> { rows: T[]; complete: boolean }

async function askAll<T>(deps: ShopDeps, sources: ShopSource[], ask: (source: ShopSource) => Promise<SourceRows<T>>): Promise<ShopAnswer<T>> {
  const answers = await Promise.all(sources.map(async (source) => {
    const from: FromSource = { source: source.type, source_name: source.name };
    try {
      const { rows, complete } = await withDeadline(ask(source), deps.deadlineMs ?? SOURCE_DEADLINE_MS);
      return { items: rows.map((row) => ({ ...row, ...from })), complete, failed: [] };
    } catch (err) {
      return { items: [], complete: true, failed: [{ ...from, error: messageOf(err) }] };
    }
  }));
  return {
    items: answers.flatMap((answer) => answer.items),
    sources,
    failed: answers.flatMap((answer) => answer.failed),
    complete: answers.every((answer) => answer.complete),
  };
}

// ─── Products ────────────────────────────────────────────────────────────────

/** "AT-01", "SP000123", "8936012345678": one word with a digit in it. */
const looksLikeCode = (query: string): boolean => /^[\w.\-/]+$/.test(query) && /\d/.test(query);

export interface ProductQuestion { query: string; limit: number; source?: string }

export async function findProducts(deps: ShopDeps, question: ProductQuestion): Promise<ShopAnswer<ShopProduct>> {
  const query = question.query.trim();
  const wanted = foldVietnamese(query);
  const isExact = (product: ShopProduct) => !!wanted && (foldVietnamese(product.code) === wanted || foldVietnamese(product.barcode) === wanted);

  return askAll(deps, pick(deps, 'products', question.source), async (source) => {
    let raw: any[] = [];
    // KiotViet searches names only; a code has its own call
    if (source.type === 'kiotviet' && looksLikeCode(query)) {
      raw = list((await orNothing(deps.execute(source.id, 'lookupProduct', { code: query })))?.products);
    }
    if (raw.length === 0) raw = list((await deps.execute(source.id, 'lookupProduct', { keyword: query, limit: question.limit }))?.products);
    const found = shopProducts(source.type, raw);
    const exact = found.filter(isExact);
    // A code names one item: the other sizes of the same product are not what was asked
    const rows = exact.length > 0 ? exact : found.sort((a, b) => Number(b.on_sale) - Number(a.on_sale));
    return { rows: rows.slice(0, PRODUCT_ROWS_MAX), complete: exact.length > 0 || (raw.length < question.limit && rows.length <= PRODUCT_ROWS_MAX) };
  });
}

// ─── Orders ──────────────────────────────────────────────────────────────────

export interface OrderQuestion {
  /** One of code, phone, thread. */
  code?: string;
  phone?: string;
  /** The chat a Ship Nhanh parcel was made in. */
  thread?: { accountId: string; threadId: string };
  limit: number;
  source?: string;
}

const newestFirst = (a: { created_at: number | null }, b: { created_at: number | null }): number => (b.created_at ?? 0) - (a.created_at ?? 0);

/** Raw orders of a source that carry this code. */
async function rawByCode(deps: ShopDeps, source: ShopSource, code: string): Promise<Array<{ raw: any; kind: 'order' | 'invoice' }>> {
  const key = orderCodeKey(code);
  if (source.type === 'nhanhship') {
    const found = await deps.execute(source.id, 'listOrders', { q: code, limit: 10 });
    return list(found?.items).map((raw) => ({ raw, kind: 'order' as const }));
  }
  if (source.type === 'kiotviet') {
    const invoice = async () => list((await orNothing(deps.execute(source.id, 'lookupInvoice', { invoiceCode: code })))?.invoices)
      .map((raw) => ({ raw, kind: 'invoice' as const }));
    if (key.startsWith('hd')) return invoice();
    const found = (await orNothing(deps.execute(source.id, 'lookupOrder', { orderId: code })))?.order;
    return found?.id !== undefined ? [{ raw: found, kind: 'order' }] : invoice();
  }
  // A Nhanh.vn order code is a number: anything else is no order of theirs
  if (source.type === 'nhanh' && !/^\d+$/.test(key)) return [];
  const answer = await orNothing(deps.execute(source.id, 'lookupOrder', { orderId: source.type === 'nhanh' ? key : code }));
  return list(answer?.orders).map((raw) => ({ raw, kind: 'order' as const }));
}

/** Raw orders of the person with this phone number. */
async function rawByPhone(deps: ShopDeps, source: ShopSource, phone: string, limit: number): Promise<Array<{ raw: any; kind: 'order' | 'invoice' }>> {
  if (source.type === 'nhanhship') {
    const found = await deps.execute(source.id, 'listOrders', { q: phone, limit });
    return list(found?.items).map((raw) => ({ raw, kind: 'order' as const }));
  }
  const answer = await deps.execute(source.id, 'lookupOrder', { phone, limit });
  const customer = answer?.customer;
  const rows = list(answer?.orders).map((raw) => ({ raw, kind: 'order' as 'order' | 'invoice' }));
  if (source.type === 'kiotviet' && customer?.id !== undefined && customerPhones(customer).includes(phone)) {
    const invoices = await orNothing(deps.execute(source.id, 'lookupInvoice', { customerId: customer.id, limit }));
    rows.push(...list(invoices?.invoices).map((raw) => ({ raw, kind: 'invoice' as const })));
  }
  // An order found through its customer belongs to the phone number of that customer
  return customerPhones(customer).includes(phone) ? rows : rows.filter(({ raw }) => orderPhones(source.type, raw).includes(phone));
}

/** Names of the Ship Nhanh carriers, asked once per lookup. A parcel without one is still an answer. */
async function carrierNames(deps: ShopDeps, source: ShopSource): Promise<Map<number, string>> {
  try {
    const answer = await deps.execute(source.id, 'getCarriers', {});
    return new Map(list(answer?.items ?? answer?.carriers).map((item) => [Number(item?.carrierId), text(item?.name)]));
  } catch {
    return new Map();
  }
}

export async function findOrders(deps: ShopDeps, question: OrderQuestion): Promise<ShopAnswer<ShopOrder>> {
  const phone = normalizeVnPhone(question.phone);
  const code = text(question.code);
  const answer = await askAll(deps, pick(deps, 'orders', question.source), async (source) => {
    let found: Array<{ raw: any; kind: 'order' | 'invoice' }> = [];
    if (code) {
      found = (await rawByCode(deps, source, code)).filter(({ raw }) => orderCodes(source.type, raw).some((own) => orderCodeKey(own) === orderCodeKey(code)));
    } else {
      if (source.type === 'nhanhship' && question.thread) {
        const own = await deps.execute(source.id, 'listThreadOrders', { ...question.thread, limit: question.limit });
        found = list(own?.items).map((raw) => ({ raw, kind: 'order' as const }));
      }
      if (phone) {
        const known = new Set(found.map(({ raw }) => text(raw?.appOrderId)));
        for (const row of await rawByPhone(deps, source, phone, question.limit)) {
          if (source.type === 'nhanhship' && (known.has(text(row.raw?.appOrderId)) || !orderPhones(source.type, row.raw).includes(phone))) continue;
          found.push(row);
        }
      }
    }
    // A parcel deleted in Deplao is nobody's order any more
    if (source.type === 'nhanhship') found = found.filter(({ raw }) => raw?.statusGroup !== 'deleted');
    const names = source.type === 'nhanhship' && found.length > 0 ? await carrierNames(deps, source) : null;
    const rows = found
      .map(({ raw, kind }) => {
        const order = shopOrder(source.type, raw, kind);
        return order && names ? { ...order, carrier: names.get(Number(raw?.carrierId)) || '' } : order;
      })
      .filter((order): order is ShopOrder => !!order)
      .sort(newestFirst);
    return { rows: rows.slice(0, question.limit), complete: rows.length < question.limit };
  });
  answer.items.sort(newestFirst);
  return answer;
}

// ─── Payments ────────────────────────────────────────────────────────────────

export interface PaymentQuestion {
  /** epoch ms, both included. */
  from: number;
  to: number;
  amount?: number;
  /** Words of the transfer text, reference or payer, without accents. */
  query?: string;
  limit: number;
  source?: string;
}

function readPayments(deps: ShopDeps, source: ShopSource, question: PaymentQuestion): Promise<any[]> {
  const now = (deps.now ?? Date.now)();
  const params = source.type === 'casso'
    ? { page: 1, pageSize: PAYMENT_ROWS_READ, fromDate: vnDay(question.from), toDate: vnDay(question.to) }
    // To the end of the minute, so that asking again a moment later is the same question
    : { limit: PAYMENT_ROWS_READ, fromDate: vnDateTime(question.from), toDate: `${vnDateTime(question.to).slice(0, 16)}:59`, amountIn: question.amount };
  const key = `${source.id}|${JSON.stringify(params)}`;
  const cache = deps.paymentsCache;
  for (const [old, entry] of cache || []) if (now - entry.at > PAYMENTS_CACHE_MS) cache!.delete(old);
  const kept = cache?.get(key);
  if (kept) return kept.rows;
  const rows = deps.execute(source.id, 'getTransactions', params).then((answer) => list(answer?.transactions));
  cache?.set(key, { at: now, rows });
  rows.catch(() => cache?.delete(key));
  return rows;
}

export async function listPayments(deps: ShopDeps, question: PaymentQuestion): Promise<ShopAnswer<ShopPayment>> {
  const wanted = foldVietnamese(question.query);
  const answer = await askAll(deps, pick(deps, 'payments', question.source), async (source) => {
    const raw = await readPayments(deps, source, question);
    const rows = raw
      .map((row) => shopPayment(source.type, row))
      .filter((payment): payment is ShopPayment => !!payment)
      .filter((payment) => payment.at === null || (payment.at >= question.from && payment.at <= question.to + 59_999))
      .filter((payment) => question.amount === undefined || payment.amount === question.amount)
      .filter((payment) => !wanted || [payment.content, payment.reference, payment.payer_name].some((part) => foldVietnamese(part).includes(wanted)))
      .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    return { rows: rows.slice(0, question.limit), complete: raw.length < PAYMENT_ROWS_READ && rows.length <= question.limit };
  });
  answer.items.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return answer;
}
