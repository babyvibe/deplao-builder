/**
 * Shop lookups: one shape for products, orders and incoming payments, whatever software the shop uses (Nhanh.vn, KiotViet,
 * Haravan, Sapo, Pancake POS, Ship Nhanh, Casso, SePay). Read by the Public API (/shop/...) and, through it, by AI agents.
 *
 * What stays out on purpose, because an agent may repeat it to a customer: import price, average cost, wholesale price, staff notes,
 * account balance, money going out, full account numbers.
 */
import type { OrderStage } from '../../../shared/integrations/pos/orderStage';

export type ShopCapability = 'products' | 'orders' | 'payments';

/** A connected software that can answer shop questions. */
export interface ShopSource {
  /** Integration id. */
  id: string;
  type: string;
  /** The name the person gave the connection. */
  name: string;
  can: ShopCapability[];
}

/** One thing that can be sold: a product, or one variant of it (size, colour). */
export interface ShopProduct {
  /** SKU / product code the shop works with. */
  code: string;
  barcode: string;
  name: string;
  unit: string;
  /** Selling price, VND. */
  price: number | null;
  /** Price before the discount, when there is one. */
  original_price: number | null;
  /** Units that can be sold now; null = this item's stock is not tracked. */
  stock: number | null;
  stock_by_branch: Array<{ branch: string; stock: number }>;
  /** false = the shop stopped selling it. */
  on_sale: boolean;
  /** https address of a picture, '' when there is none. */
  image_url: string;
}

export interface ShopOrderItem {
  name: string;
  code: string;
  quantity: number | null;
  price: number | null;
}

export type ShopPaymentStatus = '' | 'unpaid' | 'partially_paid' | 'paid' | 'refunded';

export interface ShopOrder {
  /** order = placed; invoice = rung up at the counter (KiotViet); shipment = a parcel of Ship Nhanh. */
  kind: 'order' | 'invoice' | 'shipment';
  code: string;
  /** Code of the order an invoice came from. */
  related_code: string;
  /** epoch ms */
  created_at: number | null;
  stage: OrderStage | null;
  /** The software's own wording of the status. */
  status: string;
  customer_name: string;
  customer_phone: string;
  address: string;
  items: ShopOrderItem[];
  total: number | null;
  /** Paid so far (deposit, transfer, cash). */
  paid: number | null;
  /** Still to be collected on delivery. */
  to_collect: number | null;
  shipping_fee: number | null;
  discount: number | null;
  payment_status: ShopPaymentStatus;
  carrier: string;
  tracking_code: string;
  tracking_url: string;
  delivery_status: string;
  delivered_at: number | null;
}

/** Money that came into one of the shop's accounts. */
export interface ShopPayment {
  id: string;
  /** epoch ms */
  at: number | null;
  amount: number;
  /** Transfer text, written by the payer. */
  content: string;
  reference: string;
  /** The shop's account that received it. */
  bank: string;
  account_last4: string;
  payer_name: string;
}

/** Which source a row came from. */
export interface FromSource {
  source: string;
  source_name: string;
}
