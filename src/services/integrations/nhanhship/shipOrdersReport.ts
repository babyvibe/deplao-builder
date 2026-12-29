/**
 * Delivery orders report (report "orders" of the API and MCP): the Ship Nhanh orders kept in shipping_orders.
 *
 * Only orders created from Deplao on this computer have a row: the owner's, and the ones employees create through it. Orders
 * made in a POS (Nhanh.vn, KiotViet, Haravan, Sapo, Pancake), on the Ship Nhanh website or on another computer are not here.
 * cod_amount is the cash the carrier collects on delivery, not the value of the order (a prepaid order collects 0), so the
 * report calls it cash on delivery, never revenue. Statuses are the last ones this computer received.
 */
import { localDayBuckets, sqlLocalDay } from '../../../shared/analytics/localTimeBuckets';
import type { ReportDb } from '../../employee/employeeReplyReport';

export interface OrderTotals {
    orders: number;
    /** Cash on delivery of those orders (VND). */
    cod: number;
}

export interface CreatorOrders {
    /**
     * Who made the orders: 'employee' (named in `name`), 'owner' (by hand in Deplao, no employee), or the automation that
     * made them: 'workflow', 'api', 'plugin', 'excel'.
     */
    kind: string;
    /** The employee's name (as it was when the order was made) for kind 'employee', else ''. */
    name: string;
    /** Created in the period and not cancelled. */
    orders: number;
    cod: number;
    cancelled: number;
    /** Of the orders created in the period, delivered by now. */
    delivered: number;
    codDelivered: number;
}

export interface ShipOrdersReport {
    /** Created in the period, not cancelled or deleted (drafts included: see byStatus). */
    created: OrderTotals;
    /** Created in the period, then cancelled or deleted. */
    cancelled: OrderTotals;
    /** Delivered in the period, whenever they were created: the cash collected. */
    delivered: OrderTotals;
    /** Orders created in the period by their current status group. */
    byStatus: Array<{ group: string } & OrderTotals>;
    /** Most orders first. */
    byCreator: CreatorOrders[];
    /** Every local day of the period: orders created (not cancelled) and orders delivered that day. */
    daily: Array<{ day: string; orders: number; cod: number; delivered: number; codDelivered: number }>;
}

export interface ShipOrdersReportOptions {
    accountIds: string[];
    sinceTs: number;
    untilTs: number;
}

const CANCELLED_GROUPS = new Set(['cancelled', 'deleted']);

const num = (value: unknown): number => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
};

function accountFilter(column: string, ids: string[]): string {
    return ids.length === 1 ? `${column} = ?` : `${column} IN (${ids.map(() => '?').join(', ')})`;
}

export async function shipOrdersReport(db: ReportDb, opts: ShipOrdersReportOptions): Promise<ShipOrdersReport> {
    const accountIds = Array.from(new Set((opts.accountIds || []).map(id => String(id ?? '').trim()).filter(Boolean)));
    const daily = localDayBuckets(opts.sinceTs, opts.untilTs).map(bucket => ({ day: bucket.key, orders: 0, cod: 0, delivered: 0, codDelivered: 0 }));
    const report: ShipOrdersReport = {
        created: { orders: 0, cod: 0 },
        cancelled: { orders: 0, cod: 0 },
        delivered: { orders: 0, cod: 0 },
        byStatus: [],
        byCreator: [],
        daily,
    };
    if (accountIds.length === 0) return report;

    const days = new Map(daily.map(row => [row.day, row]));
    const statuses = new Map<string, { group: string } & OrderTotals>();
    const creators = new Map<string, CreatorOrders>();
    const creatorOf = (createdBy: string, source: string): CreatorOrders => {
        // An employee's name says who it was; without one, the source tells the owner's hand from automation.
        const kind = createdBy ? 'employee' : !source || source === 'app' ? 'owner' : source;
        const key = `${kind}:${createdBy}`;
        let item = creators.get(key);
        if (!item) {
            item = { kind, name: createdBy, orders: 0, cod: 0, cancelled: 0, delivered: 0, codDelivered: 0 };
            creators.set(key, item);
        }
        return item;
    };

    // `creating` is the app's own state before the carrier answered (or after a failed create): not an order yet.
    const createdRows = await db.query<any>(
        `SELECT ${sqlLocalDay('created_at')} AS day, status_group AS status_group, COALESCE(created_by, '') AS created_by,
                COALESCE(source, 'app') AS source, COUNT(*) AS orders, COALESCE(SUM(cod_amount), 0) AS cod
         FROM shipping_orders
         WHERE ${accountFilter('account_id', accountIds)} AND created_at >= ? AND created_at <= ? AND status_group <> 'creating'
         GROUP BY day, status_group, created_by, source`,
        [...accountIds, opts.sinceTs, opts.untilTs],
    );
    for (const row of createdRows) {
        const orders = num(row.orders);
        const cod = num(row.cod);
        const group = String(row.status_group || 'unknown');
        const status = statuses.get(group) ?? { group, orders: 0, cod: 0 };
        status.orders += orders;
        status.cod += cod;
        statuses.set(group, status);
        const creator = creatorOf(String(row.created_by || ''), String(row.source || 'app'));
        if (CANCELLED_GROUPS.has(group)) {
            report.cancelled.orders += orders;
            report.cancelled.cod += cod;
            creator.cancelled += orders;
            continue;
        }
        report.created.orders += orders;
        report.created.cod += cod;
        creator.orders += orders;
        creator.cod += cod;
        if (group === 'delivered') {
            creator.delivered += orders;
            creator.codDelivered += cod;
        }
        const day = days.get(String(row.day));
        if (day) {
            day.orders += orders;
            day.cod += cod;
        }
    }

    const deliveredRows = await db.query<any>(
        `SELECT ${sqlLocalDay('delivered_at')} AS day, COUNT(*) AS orders, COALESCE(SUM(cod_amount), 0) AS cod
         FROM shipping_orders
         WHERE ${accountFilter('account_id', accountIds)} AND status_group = 'delivered' AND delivered_at >= ? AND delivered_at <= ?
         GROUP BY day`,
        [...accountIds, opts.sinceTs, opts.untilTs],
    );
    for (const row of deliveredRows) {
        const orders = num(row.orders);
        const cod = num(row.cod);
        report.delivered.orders += orders;
        report.delivered.cod += cod;
        const day = days.get(String(row.day));
        if (day) {
            day.delivered += orders;
            day.codDelivered += cod;
        }
    }

    report.byStatus = [...statuses.values()].sort((a, b) => b.orders - a.orders || a.group.localeCompare(b.group));
    report.byCreator = [...creators.values()].sort((a, b) => b.orders - a.orders || b.cod - a.cod || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    return report;
}
