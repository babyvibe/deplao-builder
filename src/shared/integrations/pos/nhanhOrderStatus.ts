/**
 * Order status codes of Nhanh.vn POS (open API v3), copied from the "Order status" table of
 * https://developers.nhanh.group/pos/model-constant/ (read 2026-12-23). Codes 1-15, which Deplao used to list, do not exist.
 *
 * `name` is Nhanh's own wording and stays raw Vietnamese: workflows filter on it (trigger.posWebhook). Where it is drawn it
 * goes through a display table with tr() (IntegrationQuickPanel).
 */
import type { OrderStage } from './orderStage';

export interface NhanhOrderStatus {
  name: string;
  stage: OrderStage;
}

export const NHANH_ORDER_STATUS: Readonly<Record<number, NhanhOrderStatus>> = {
  54: { name: 'Đơn mới', stage: 'new' },
  55: { name: 'Đang xác nhận', stage: 'new' },
  57: { name: 'Chờ khách xác nhận', stage: 'new' },
  56: { name: 'Đã xác nhận', stage: 'processing' },
  42: { name: 'Đang đóng gói', stage: 'processing' },
  40: { name: 'Đã đóng gói', stage: 'processing' },
  43: { name: 'Chờ thu gom', stage: 'processing' },
  73: { name: 'Đổi kho xuất hàng', stage: 'processing' },
  59: { name: 'Đang chuyển', stage: 'shipping' },
  60: { name: 'Thành công', stage: 'completed' },
  71: { name: 'Đang chuyển hoàn', stage: 'returning' },
  74: { name: 'Xác nhận hoàn', stage: 'returning' },
  72: { name: 'Đã chuyển hoàn', stage: 'returned' },
  58: { name: 'Hãng vận chuyển hủy đơn', stage: 'canceled' },
  63: { name: 'Khách hủy', stage: 'canceled' },
  64: { name: 'Hệ thống hủy', stage: 'canceled' },
  61: { name: 'Thất bại', stage: 'failed' },
  68: { name: 'Hết hàng', stage: 'failed' },
};

/** The status of a code as Nhanh sends it (number or numeric text), or undefined for an unknown one. */
export function nhanhOrderStatus(code: unknown): NhanhOrderStatus | undefined {
  if (code === null || code === undefined || code === '') return undefined;
  return NHANH_ORDER_STATUS[Number(code)];
}
