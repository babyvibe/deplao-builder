/**
 * orders.ts: orders of each sales software -> ShopOrder, plus the phone numbers an order or a customer carries (the check that an
 * order really belongs to the person who asks). Pure.
 *
 * Money: `total` = what the customer pays for the goods and the delivery, `paid` = what came in already, `to_collect` = what the
 * carrier still has to collect. A number the software does not give stays null.
 */
import { normalizeVnPhone } from '../posOrderOwnership';
import { nhanhOrderStatus } from '../../../shared/integrations/pos/nhanhOrderStatus';
import type { OrderStage } from '../../../shared/integrations/pos/orderStage';
import type { ShopOrder, ShopOrderItem, ShopPaymentStatus } from './types';
import { amount, httpsUrl, list, text, timeOf } from './values';

const EMPTY: ShopOrder = {
  kind: 'order', code: '', related_code: '', created_at: null, stage: null, status: '', customer_name: '', customer_phone: '', address: '',
  items: [], total: null, paid: null, to_collect: null, shipping_fee: null, discount: null, payment_status: '',
  carrier: '', tracking_code: '', tracking_url: '', delivery_status: '', delivered_at: null,
};

const joined = (parts: unknown[], separator = ', '): string => parts.map((part) => text(part)).filter(Boolean).join(separator);
const plus = (...values: Array<number | null>): number => values.reduce<number>((sum, value) => sum + (value ?? 0), 0);

// ─── Nhanh.vn (https://developers.nhanh.group/pos, order/list) ──────────────

function nhanhOrder(o: any): ShopOrder {
  const info = o?.info || {};
  const pay = o?.payment || {};
  const status = nhanhOrderStatus(info.status);
  const items = list(o?.products).map((p): ShopOrderItem => ({
    name: text(p?.name), code: text(p?.code), quantity: amount(p?.quantity), price: amount(p?.priceAfterVAT, p?.price),
  }));
  const paid = plus(amount(pay.deposit?.amount), amount(pay.transfer?.amount), amount(pay.credit?.amount));
  const toCollect = amount(pay.codAmount);
  const fee = amount(o?.carrier?.customerShipFee);
  const discount = plus(amount(pay.discount?.amount), amount(pay.usedPoints?.amount));
  const goods = items.reduce((sum, item) => sum + (item.price ?? 0) * (item.quantity ?? 0), 0);
  return {
    ...EMPTY,
    code: text(info.id, o?.id),
    created_at: timeOf(info.createdAt),
    stage: status?.stage ?? null,
    status: status?.name || text(info.statusName, info.status),
    customer_name: text(o?.shippingAddress?.name),
    customer_phone: text(o?.shippingAddress?.mobile),
    address: text(o?.shippingAddress?.address),
    items,
    // codAmount = goods + delivery - discount - deposit - transfer; it is 0 once an order came back
    total: toCollect || paid ? plus(toCollect, paid) : goods > 0 ? Math.max(0, goods + (fee ?? 0) - discount) : null,
    paid,
    to_collect: toCollect,
    shipping_fee: fee,
    discount: discount || null,
    carrier: text(o?.carrier?.name),
    tracking_code: text(o?.carrier?.carrierCode),
    tracking_url: httpsUrl(info.trackingUrl),
  };
}

// ─── KiotViet (Public API: orders DH…, invoices HD…) ────────────────────────

const KIOTVIET_ORDER_STAGES: Record<number, OrderStage> = { 1: 'new', 5: 'processing', 2: 'shipping', 3: 'completed', 4: 'canceled' };
const KIOTVIET_INVOICE_STAGES: Record<number, OrderStage> = { 1: 'completed', 2: 'canceled', 3: 'processing', 5: 'failed' };

function kiotVietOrder(o: any, kind: 'order' | 'invoice'): ShopOrder {
  const delivery = (kind === 'invoice' ? o?.invoiceDelivery : o?.orderDelivery) || {};
  const total = amount(o?.total);
  const paid = amount(o?.totalPayment);
  const left = total !== null && paid !== null ? Math.max(0, total - paid) : null;
  const stages = kind === 'invoice' ? KIOTVIET_INVOICE_STAGES : KIOTVIET_ORDER_STAGES;
  const deliveryStatus = text(delivery.statusValue);
  return {
    ...EMPTY,
    kind,
    code: text(o?.code, o?.id),
    related_code: kind === 'invoice' ? text(o?.orderCode) : '',
    created_at: timeOf(o?.purchaseDate) ?? timeOf(o?.createdDate),
    stage: stages[Number(o?.status)] ?? null,
    status: text(o?.statusValue, o?.status),
    customer_name: text(delivery.receiver, o?.customerName),
    customer_phone: text(delivery.contactNumber, o?.customer?.contactNumber),
    address: joined([delivery.address, delivery.wardName, delivery.locationName]),
    items: list(kind === 'invoice' ? o?.invoiceDetails : o?.orderDetails).map((d): ShopOrderItem => ({
      name: text(d?.productName), code: text(d?.productCode), quantity: amount(d?.quantity), price: amount(d?.price),
    })),
    total,
    paid,
    to_collect: o?.usingCod === true ? left : null,
    shipping_fee: null,
    discount: amount(o?.discount) || null,
    payment_status: left === null || total === null ? '' : left === 0 && total > 0 ? 'paid' : (paid ?? 0) > 0 ? 'partially_paid' : 'unpaid',
    carrier: text(delivery.partnerDelivery?.name),
    tracking_code: text(delivery.deliveryCode),
    delivery_status: deliveryStatus,
  };
}

// ─── Haravan / Sapo (the same family as Shopify) ────────────────────────────

/** Carrier states of a fulfillment (Haravan `carrier_status_code`, Sapo `delivery_status`), written without "_". */
const DELIVERY_STAGES: Record<string, OrderStage> = {
  pending: 'processing', confirmed: 'processing', readytopick: 'processing', picking: 'processing',
  delivering: 'shipping', intransit: 'shipping', outfordelivery: 'shipping', notmeetcustomer: 'shipping', attempteddelivery: 'shipping',
  delivered: 'completed',
  waitingforreturn: 'returning', returning: 'returning', return: 'returned', returned: 'returned',
  failure: 'failed',
};

const MONEY_STATES: Record<string, ShopPaymentStatus> = {
  pending: 'unpaid', authorized: 'unpaid', unpaid: 'unpaid', partially_paid: 'partially_paid', paid: 'paid',
  partially_refunded: 'refunded', refunded: 'refunded',
};

const fullName = (person: any): string => text(person?.name, joined([person?.last_name, person?.first_name], ' '));

function shopifyLikeOrder(o: any): ShopOrder {
  const to = o?.shipping_address || o?.billing_address || {};
  const parcels = list(o?.fulfillments).filter((f) => !/^(cancel|cancelled|error)$/i.test(text(f?.status)));
  const parcel = parcels[parcels.length - 1] || {};
  const deliveryCode = text(parcel.carrier_status_code, parcel.delivery_status, parcel.shipment_status).toLowerCase().replace(/[^a-z]/g, '');
  const delivery = DELIVERY_STAGES[deliveryCode];
  const canceled = !!(o?.cancelled_at || /^cancell?ed$/i.test(text(o?.cancelled_status)) || /^cancell?ed$/i.test(text(o?.status)));
  const closed = !!(o?.closed_at || /^closed$/i.test(text(o?.closed_status)) || /^closed$/i.test(text(o?.status)));
  const shipped = text(o?.fulfillment_status).toLowerCase();
  const confirmed = /^confirmed$/i.test(text(o?.confirmed_status)) || !!o?.confirmed_at;
  const stage: OrderStage = canceled ? 'canceled'
    : delivery ?? (closed ? 'completed' : shipped === 'fulfilled' ? 'shipping' : shipped === 'partial' || confirmed ? 'processing' : 'new');
  const total = amount(o?.total_price);
  const money = MONEY_STATES[text(o?.financial_status).toLowerCase()] ?? '';
  return {
    ...EMPTY,
    code: text(o?.name, o?.order_number, o?.id),
    created_at: timeOf(o?.created_at) ?? timeOf(o?.created_on),
    stage,
    status: canceled ? 'cancelled' : joined([o?.financial_status, o?.fulfillment_status], ' / ') || text(o?.status),
    customer_name: fullName(to) || fullName(o?.customer),
    customer_phone: text(to.phone, o?.phone, o?.customer?.phone),
    address: joined([to.address1, to.ward, to.district, to.province || to.city]),
    items: list(o?.line_items).map((line): ShopOrderItem => {
      const variant = /^(default title|default|mặc định)$/i.test(text(line?.variant_title)) ? '' : text(line?.variant_title);
      const name = text(line?.title, line?.name, line?.product_name);
      return {
        name: variant && !name.includes(variant) ? `${name} - ${variant}` : name,
        code: text(line?.sku), quantity: amount(line?.quantity), price: amount(line?.price),
      };
    }),
    total,
    paid: money === 'paid' ? total : money === 'unpaid' ? 0 : null,
    to_collect: amount(parcel.cod_amount),
    shipping_fee: list(o?.shipping_lines).length > 0 ? plus(...list(o.shipping_lines).map((line) => amount(line?.price))) : null,
    discount: amount(o?.total_discounts) || null,
    payment_status: money,
    carrier: text(parcel.tracking_company),
    tracking_code: text(parcel.tracking_number, ...list(parcel.tracking_numbers)),
    tracking_url: httpsUrl(parcel.tracking_url, ...list(parcel.tracking_urls)),
    delivery_status: text(parcel.carrier_status_name, parcel.carrier_status_code, parcel.delivery_status, parcel.shipment_status),
    delivered_at: timeOf(parcel.delivered_date) ?? timeOf(parcel.delivered_on),
  };
}

// ─── Pancake POS (https://pos.pancake.vn/developers/api/en/order; times are UTC) ─────────────

const PANCAKE_STATUS: Record<number, { stage: OrderStage; name: string }> = {
  0: { stage: 'new', name: 'New' }, 17: { stage: 'new', name: 'Waiting for confirmation' },
  1: { stage: 'processing', name: 'Confirmed' }, 8: { stage: 'processing', name: 'Packaging' },
  9: { stage: 'processing', name: 'Waiting for pick up' }, 11: { stage: 'processing', name: 'Restocking' },
  12: { stage: 'processing', name: 'Waiting for printing' }, 13: { stage: 'processing', name: 'Printed' },
  20: { stage: 'processing', name: 'Purchased' }, 2: { stage: 'shipping', name: 'Shipped' },
  3: { stage: 'completed', name: 'Received' }, 16: { stage: 'completed', name: 'Collected money' },
  4: { stage: 'returning', name: 'Returning' }, 15: { stage: 'returned', name: 'Partial return' }, 5: { stage: 'returned', name: 'Returned' },
  6: { stage: 'canceled', name: 'Canceled' }, 7: { stage: 'canceled', name: 'Deleted' },
};

/** The detail call answers { data: {...order}, success }, a list row is the order itself. */
const pancakeRow = (raw: any): any => (raw?.data && typeof raw.data === 'object' && !Array.isArray(raw.data) && raw.id === undefined ? raw.data : raw);

function pancakeOrder(raw: any): ShopOrder {
  const o = pancakeRow(raw);
  const status = PANCAKE_STATUS[Number(o?.status)];
  const fee = o?.is_free_shipping === true ? 0 : amount(o?.shipping_fee);
  const goods = amount(o?.total_price);
  const discount = amount(o?.total_discount);
  const to = o?.shipping_address || {};
  return {
    ...EMPTY,
    code: text(o?.display_id, o?.id, o?.system_id),
    created_at: timeOf(o?.inserted_at, 'Z'),
    stage: status?.stage ?? null,
    status: status?.name || text(o?.status_name, o?.status),
    customer_name: text(o?.bill_full_name, to.full_name, o?.customer?.name),
    customer_phone: text(o?.bill_phone_number, to.phone_number),
    address: text(to.full_address, joined([to.address, to.commune_name, to.district_name, to.province_name])),
    items: list(o?.items).map((item): ShopOrderItem => ({
      name: joined([item?.variation_info?.name, item?.variation_info?.detail], ' - '),
      code: text(item?.variation_info?.display_id, item?.variation_info?.product_display_id),
      quantity: amount(item?.quantity),
      price: amount(item?.variation_info?.retail_price),
    })),
    total: goods === null ? null : Math.max(0, goods - (discount ?? 0) + (fee ?? 0)),
    paid: plus(amount(o?.cash), amount(o?.transfer_money), amount(o?.prepaid_by_point?.money)),
    to_collect: amount(o?.money_to_collect, o?.cod),
    shipping_fee: fee,
    discount: discount || null,
    carrier: text(o?.partner?.partner_name),
    tracking_code: text(o?.partner?.extend_code),
    delivery_status: text(o?.partner?.partner_status),
  };
}

// ─── Ship Nhanh (ShipOrderView: a parcel made in Deplao) ─────────────────────

const SHIP_STAGES: Record<string, OrderStage> = {
  creating: 'new', draft: 'new', pending_pickup: 'processing', in_transit: 'shipping', delivered: 'completed', failed: 'failed',
  returning: 'returning', returned: 'returned', cancelled: 'canceled', deleted: 'canceled',
};

function shipment(o: any): ShopOrder {
  const receiver = o?.local?.receiver || {};
  const goods = text(o?.local?.productDetails);
  return {
    ...EMPTY,
    kind: 'shipment',
    code: text(o?.orderCode, o?.appOrderId),
    created_at: timeOf(o?.createdAt),
    stage: SHIP_STAGES[text(o?.statusGroup)] ?? null,
    status: text(o?.statusName, o?.statusGroup),
    customer_name: text(receiver.name, o?.local?.customerName),
    customer_phone: text(receiver.mobile),
    address: joined([receiver.address, receiver.wardName, receiver.districtName, receiver.provinceName]),
    items: goods ? [{ name: goods, code: '', quantity: null, price: null }] : [],
    to_collect: amount(o?.codAmount),
    tracking_code: text(o?.carrierCode),
    delivered_at: timeOf(o?.deliveredAt),
  };
}

export function shopOrder(type: string, raw: any, kind: 'order' | 'invoice' = 'order'): ShopOrder | null {
  if (!raw || typeof raw !== 'object') return null;
  let order: ShopOrder | null = null;
  switch (type) {
    case 'nhanh': order = nhanhOrder(raw); break;
    case 'kiotviet': order = kiotVietOrder(raw, kind); break;
    case 'haravan':
    case 'sapo': order = shopifyLikeOrder(raw); break;
    case 'pancake': order = pancakeOrder(raw); break;
    case 'nhanhship': order = shipment(raw); break;
  }
  return order?.code ? order : null;
}

// ─── Whose order is it ───────────────────────────────────────────────────────

/** Every code an order is known by in its software: compared with what the person typed. */
export function orderCodes(type: string, raw: any): string[] {
  const o = type === 'pancake' ? pancakeRow(raw) : raw;
  const codes = type === 'nhanh' ? [o?.info?.id]
    : type === 'nhanhship' ? [o?.orderCode, o?.carrierCode, o?.appOrderId]
      : [o?.code, o?.name, o?.order_number, o?.id, o?.display_id, o?.system_id, o?.custom_id];
  return codes.map((code) => text(code)).filter(Boolean);
}

/** Phone numbers written on an order, in the local "0…" form. */
export function orderPhones(type: string, raw: any): string[] {
  const o = type === 'pancake' ? pancakeRow(raw) : raw;
  return [
    o?.shippingAddress?.mobile, o?.shippingAddress?.phone,
    o?.orderDelivery?.contactNumber, o?.invoiceDelivery?.contactNumber,
    o?.shipping_address?.phone, o?.shipping_address?.phone_number, o?.billing_address?.phone, o?.phone, o?.bill_phone_number,
    o?.local?.receiver?.mobile,
    ...customerPhones(o?.customer),
  ].map(normalizeVnPhone).filter(Boolean);
}

/** Phone numbers of a customer record of any of the platforms, in the local "0…" form. */
export function customerPhones(customer: any): string[] {
  if (!customer || typeof customer !== 'object') return [];
  return [
    customer.contactNumber, customer.mobile, customer.phone, customer.default_address?.phone,
    ...list(customer.addresses).map((address) => address?.phone),
    ...list(customer.phone_numbers),
  ].map(normalizeVnPhone).filter(Boolean);
}
