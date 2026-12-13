/**
 * Pure form logic of "Tạo vận đơn" (chat quick panel + Trung tâm). No React, no IPC: validation, who pays the fee,
 * the `CreateShipOrderParams` body and the retry after the carrier changed its price.
 */
import { tr } from '../../../../../shared/i18n';
import { feesTotal } from '../../../../../shared/integrations/nhanhship/rate';
import { pointOf } from '../../../../../shared/maps/googleMapsLink';
import type {
  CreateShipOrderParams, RateQuote, ShipFees, ShipOrderView, ShipReceiver,
} from '../../../../../shared/integrations/nhanhship/types';

export { feePayerFor, codCoversFee } from '../../../../../shared/integrations/nhanhship/rate';

/** Address picked by AddressPicker (2 levels for the receiver: province → ward). */
export interface OrderAddressValue {
  locationVer: 'v1' | 'v2';
  provinceId: number;
  districtId?: number | null;
  wardId: number;
  provinceName?: string;
  districtName?: string;
  wardName?: string;
}

export interface OrderDimensions {
  length: number;
  width: number;
  height: number;
}

/** One filled form, numbers already parsed (the inputs keep strings; OrderForm converts before calling here). */
export interface OrderFormValues {
  accountId: string;
  threadId?: string | null;
  threadType?: 0 | 1 | null;
  customerName?: string | null;
  senderAddressId: number | null;
  receiverName: string;
  receiverPhone: string;
  /** Street line ("số nhà, đường"). */
  addressText: string;
  /** Province / ward of the receiver (the form only sends the current 2-level catalog). */
  address: OrderAddressValue | null;
  /** Note for the carrier / recipient (`receiver.note`); omitted when empty. */
  receiverNote?: string;
  productDetails: string;
  /** Gram. */
  weight: number;
  codAmount: number;
  declaredAmount?: number | null;
  allowTest: boolean;
  shipFeeBy: 'sender' | 'receiver';
  dimensions?: OrderDimensions | null;
  carrierId: number;
  serviceId: number;
  expectedTotalFee?: number | null;
  appOrderId?: string;
  sendCarrier: boolean;
  /** Receiver coordinates (hoả tốc needs them; kept with the local order unless they came from Google). */
  location?: { latitude: number; longitude: number } | null;
  /** Where `location` came from. */
  locationSource?: CreateShipOrderParams['locationSource'] | null;
  /** The picked quote is a same-day (hoả tốc) service. */
  instant?: boolean;
}

export type OrderFieldKey = 'name' | 'phone' | 'address' | 'product' | 'weight' | 'sender';

export const ORDER_FIELD_LABELS: Record<OrderFieldKey, string> = {
  name: tr('Tên người nhận'),
  phone: tr('Số điện thoại'),
  address: tr('Địa chỉ'),
  product: tr('Sản phẩm'),
  weight: tr('Khối lượng'),
  sender: tr('Kho lấy hàng'),
};

/** Digits only: the phone is checked with them, the adapter sends them unchanged. */
export function normalizePhone(value: unknown): string {
  return String(value ?? '').replace(/[^\d]/g, '');
}

/** Vietnamese mobile / landline numbers: 9 to 11 digits. */
export function isValidPhone(value: unknown): boolean {
  const digits = normalizePhone(value);
  return digits.length >= 9 && digits.length <= 11;
}

/** Required fields of the form that are still missing, in display order. */
export function validateOrderForm(values: OrderFormValues): OrderFieldKey[] {
  const missing: OrderFieldKey[] = [];
  if (!String(values.receiverName || '').trim()) missing.push('name');
  if (!isValidPhone(values.receiverPhone)) missing.push('phone');
  if (!String(values.addressText || '').trim() || !addressComplete(values.address)) missing.push('address');
  if (!String(values.productDetails || '').trim()) missing.push('product');
  if (!(Number(values.weight) > 0)) missing.push('weight');
  if (values.senderAddressId === null || values.senderAddressId === undefined) missing.push('sender');
  return missing;
}

/** "Thông tin chưa đúng: Địa chỉ, Khối lượng" */
export function missingFieldsMessage(missing: OrderFieldKey[]): string {
  const labels = missing.map((key) => ORDER_FIELD_LABELS[key]).join(', ');
  return tr('Thông tin chưa đúng: {{detail}}', { detail: labels });
}

/** Fields that show their own error, in the order of the form (the first wrong one gets the focus). */
export type OrderErrorField = 'sender' | 'name' | 'phone' | 'area' | 'street' | 'product' | 'weight';

export const ORDER_ERROR_FIELDS: readonly OrderErrorField[] = ['sender', 'name', 'phone', 'area', 'street', 'product', 'weight'];

/** Province + ward picked (and the district for an old 3-level address). */
function addressComplete(address: OrderAddressValue | null | undefined): boolean {
  return !!address && Number(address.provinceId) > 0 && Number(address.wardId) > 0
    && (address.locationVer === 'v2' || Number(address.districtId) > 0);
}

/**
 * Message under each wrong field (checked when a field loses focus and on save). Same rules as validateOrderForm,
 * with the street line and the province / ward told apart.
 */
export function orderFieldErrors(values: OrderFormValues): Partial<Record<OrderErrorField, string>> {
  const errors: Partial<Record<OrderErrorField, string>> = {};
  if (values.senderAddressId === null || values.senderAddressId === undefined) errors.sender = tr('Chọn kho lấy hàng');
  if (!String(values.receiverName || '').trim()) errors.name = tr('Nhập tên người nhận');
  if (!normalizePhone(values.receiverPhone)) errors.phone = tr('Nhập số điện thoại');
  else if (!isValidPhone(values.receiverPhone)) errors.phone = tr('Số điện thoại chưa đúng');
  if (!String(values.addressText || '').trim()) errors.street = tr('Nhập số nhà, đường');
  if (!addressComplete(values.address)) errors.area = tr('Chọn đủ tỉnh và phường');
  if (!String(values.productDetails || '').trim()) errors.product = tr('Nhập tên hàng');
  if (!(Number(values.weight) > 0)) errors.weight = tr('Nhập khối lượng');
  return errors;
}

/** First field of the form that has an error, or null. */
export function firstErrorField(errors: Partial<Record<OrderErrorField, string>>): OrderErrorField | null {
  return ORDER_ERROR_FIELDS.find((field) => !!errors[field]) ?? null;
}

/** Receiver object of `CreateShipOrderParams` (null while the address is incomplete). */
export function buildReceiver(values: OrderFormValues): ShipReceiver | null {
  const address = values.address;
  if (!address) return null;
  const receiver: ShipReceiver = {
    name: String(values.receiverName || '').trim(),
    mobile: normalizePhone(values.receiverPhone),
    address: String(values.addressText || '').trim(),
    locationVer: address.locationVer,
    provinceId: Number(address.provinceId),
    wardId: Number(address.wardId),
  };
  if (address.locationVer === 'v1') receiver.districtId = Number(address.districtId || 0) || null;
  const note = String(values.receiverNote || '').trim();
  if (note) receiver.note = note;
  if (address.provinceName) receiver.provinceName = address.provinceName;
  if (address.districtName) receiver.districtName = address.districtName;
  if (address.wardName) receiver.wardName = address.wardName;
  const point = values.location ? pointOf(values.location.latitude, values.location.longitude) : null;
  if (point) {
    receiver.latitude = point.latitude;
    receiver.longitude = point.longitude;
  }
  return receiver;
}

/**
 * Identity of a receiver address (province, ward, street): a location found for one address (previous order, Google)
 * is dropped when the shop types another one.
 */
export function receiverAddressKey(addressText: string | null | undefined, address: Pick<OrderAddressValue, 'provinceId' | 'wardId'> | null | undefined): string {
  const street = String(addressText || '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!street || !address) return '';
  return `${Number(address.provinceId) || 0}:${Number(address.wardId) || 0}:${street}`;
}

/** Full address line for a geocoder: street, ward, district, province (the names the picker sent). */
export function fullAddressText(addressText: string | null | undefined, address: OrderAddressValue | null | undefined): string {
  const parts = [addressText, address?.wardName, address?.districtName, address?.provinceName]
    .map((part) => String(part || '').trim())
    .filter(Boolean);
  return parts.length ? `${parts.join(', ')}, Việt Nam` : '';
}

/** The form → the adapter body. Who pays the fee already follows COD = 0 (receiver pays). */
export function buildCreateOrderParams(values: OrderFormValues): CreateShipOrderParams {
  const receiver = buildReceiver(values);
  if (!receiver) throw new Error(tr('Địa chỉ người nhận chưa đủ'));
  if (values.senderAddressId === null || values.senderAddressId === undefined) {
    throw new Error(tr('Chưa chọn kho lấy hàng'));
  }
  const decision = feePayerForDecision(values.codAmount, values.shipFeeBy);
  const params: CreateShipOrderParams = {
    accountId: values.accountId,
    threadId: values.threadId ?? null,
    threadType: values.threadType ?? null,
    customerName: values.customerName ?? null,
    senderAddressId: Number(values.senderAddressId),
    receiver,
    productDetails: String(values.productDetails || '').trim(),
    weight: Math.round(Number(values.weight) || 0),
    codAmount: Math.max(0, Math.round(Number(values.codAmount) || 0)),
    shipFeeBy: decision.shipFeeBy,
    carrierId: Number(values.carrierId),
    serviceId: Number(values.serviceId),
    sendCarrier: !!values.sendCarrier,
    source: 'app',
  };
  if (values.appOrderId) params.appOrderId = values.appOrderId;
  const dims = dimensionsOf(values.dimensions);
  if (dims) params.packageDimensions = dims;
  if (values.declaredAmount !== undefined && values.declaredAmount !== null && Number(values.declaredAmount) > 0) {
    params.declaredAmount = Math.round(Number(values.declaredAmount));
  }
  params.allowTest = !!values.allowTest;
  if (values.expectedTotalFee !== undefined && values.expectedTotalFee !== null) {
    params.expectedTotalFee = Math.round(Number(values.expectedTotalFee));
  }
  if (receiver.latitude !== undefined && values.locationSource) params.locationSource = values.locationSource;
  if (values.instant) {
    if (receiver.latitude === undefined) throw new Error(tr('Hoả tốc cần vị trí người nhận'));
    params.instant = true;
  }
  return params;
}

/** Only a complete set of three positive sides is sent; a half-filled box stays a plain parcel. */
export function dimensionsOf(dimensions?: OrderDimensions | null): OrderDimensions | null {
  if (!dimensions) return null;
  const length = Math.round(Number(dimensions.length) || 0);
  const width = Math.round(Number(dimensions.width) || 0);
  const height = Math.round(Number(dimensions.height) || 0);
  if (length <= 0 || width <= 0 || height <= 0) return null;
  return { length, width, height };
}

/** COD = 0 → the receiver pays; otherwise the shop's choice. */
export function feePayerForDecision(codAmount: number, wanted: 'sender' | 'receiver'): { shipFeeBy: 'sender' | 'receiver'; reason: string | null } {
  if (Number(codAmount) <= 0) {
    return { shipFeeBy: 'receiver', reason: tr('Đơn không có COD nên người nhận trả cước') };
  }
  return { shipFeeBy: wanted, reason: null };
}

export function quoteKey(quote: Pick<RateQuote, 'carrierId' | 'serviceId'> | null | undefined): string {
  return quote ? `${quote.carrierId}:${quote.serviceId}` : '';
}

/** Cheapest quote (the list from the adapter is already sorted, but a chosen one can be anywhere). */
export function cheapestQuote(quotes: readonly RateQuote[] | null | undefined): RateQuote | null {
  if (!quotes || !quotes.length) return null;
  return quotes.reduce((best, q) => (Number(q.total) < Number(best.total) ? q : best), quotes[0]);
}

/**
 * `ERR_CARRIER_RATE`: the carrier's fee changed. Retry with the SAME appOrderId (the draft on this machine is reused),
 * and `expectedTotalFee` = the total the shop just accepted (fee + declared-value fee).
 */
export function retryWithFee(params: CreateShipOrderParams, fees: ShipFees | null | undefined): CreateShipOrderParams {
  return { ...params, expectedTotalFee: feesTotal(fees) };
}

/**
 * Address of the last order of this conversation, the renderer fallback for `getLastReceiver`:
 * whatever order of the thread this machine has already cached (newest first). A group thread id repeats on every
 * member account, so the caller passes the account to filter by.
 */
export function lastReceiverFromOrders(
  orders: Record<string, ShipOrderView>,
  threadId: string | null | undefined,
  accountId?: string | null,
): ShipReceiver | null {
  const id = String(threadId ?? '');
  if (!id) return null;
  const account = String(accountId ?? '');
  let newest: ShipOrderView | null = null;
  for (const order of Object.values(orders || {})) {
    if (!order?.local?.receiver) continue;
    if (String(order.local.threadId ?? '') !== id) continue;
    if (account && String(order.accountId ?? '') !== account) continue;
    if (!newest || String(order.updatedAt || '') > String(newest.updatedAt || '')) newest = order;
  }
  return newest?.local?.receiver ?? null;
}
