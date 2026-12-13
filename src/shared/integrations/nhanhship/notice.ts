/**
 * The customer notice of a Ship Nhanh order, one function for the manual button (renderer) and the automatic
 * sender (main) so both produce the same text.
 */
import { tr } from '../../i18n';
import { feesTotal } from './rate';
import { SHIP_TEMPLATE_VARS, fillShipTemplate, templateFor } from './templates';
import { formatVnd } from './format';
import type { ShipOrderView } from './types';

export interface ShipNoticeInput {
  order: ShipOrderView;
  /** `page.notifyCustomer` (custom templates + switches). */
  notifyCustomer?: Record<string, string> | null;
  /** Customer name already resolved by the caller (order → receiver → conversation name). */
  customerName?: string | null;
  /** Carrier display name; empty falls back to the carrier code, then a generic label. */
  carrierName?: string | null;
  /** Name of the chat account (page) that owns the order; empty when unknown, never the account id. */
  pageName?: string | null;
}

/** Filled template of the order's current status group, or the generic fallback when the group has none. */
export function buildShipNotice(input: ShipNoticeInput): string {
  const { order } = input;
  const group = order.statusGroup || 'unknown';
  const template = templateFor(group, input.notifyCustomer)
    || tr('Đơn {{code}} của bạn đang được xử lý.', { code: order.orderCode || '' });
  return fillShipTemplate(template, {
    [SHIP_TEMPLATE_VARS.customerName]: input.customerName || '',
    [SHIP_TEMPLATE_VARS.orderCode]: order.orderCode || '',
    [SHIP_TEMPLATE_VARS.carrierName]: input.carrierName || order.carrierCode || tr('Hãng vận chuyển'),
    [SHIP_TEMPLATE_VARS.carrierCode]: order.carrierCode || '',
    [SHIP_TEMPLATE_VARS.codAmount]: formatVnd(order.codAmount),
    [SHIP_TEMPLATE_VARS.shipFee]: formatVnd(feesTotal(order.fees)),
    [SHIP_TEMPLATE_VARS.pageName]: input.pageName || '',
    [SHIP_TEMPLATE_VARS.productName]: order.local?.productDetails || '',
    [SHIP_TEMPLATE_VARS.reason]: order.local?.lastReason || '',
  });
}

/** Customer name for the notice: the order, then the receiver, then the conversation name. */
export function shipNoticeCustomerName(order: ShipOrderView, conversationName?: string | null): string {
  return order.local?.customerName || order.local?.receiver?.name || conversationName || '';
}
