/**
 * payments.ts: transactions of Casso and SePay -> ShopPayment. Pure. Only money that came in; the balance and money going out never
 * leave this file.
 */
import type { ShopPayment } from './types';
import { amount, last4, text, timeOf } from './values';

/** https://flow.casso.vn/docs/v3/casso-api/api/lay-giao-dich/ (V2 answers the same shape); a negative amount is money out. */
function cassoPayment(t: any): ShopPayment | null {
  const received = amount(t?.amount);
  if (received === null || received <= 0) return null;
  return {
    id: text(t?.id, t?.tid),
    at: timeOf(t?.when),
    amount: received,
    content: text(t?.description),
    reference: text(t?.tid),
    bank: text(t?.bankCodeName, t?.bankName),
    account_last4: last4(text(t?.bankSubAccId, t?.subAccId)),
    payer_name: text(t?.corresponsiveName),
  };
}

/** https://developer.sepay.vn/vi/sepay-api/api-giao-dich */
function sepayPayment(t: any): ShopPayment | null {
  const received = amount(t?.amount_in);
  if (received === null || received <= 0) return null;
  return {
    id: text(t?.id),
    at: timeOf(t?.transaction_date),
    amount: received,
    content: text(t?.transaction_content),
    reference: text(t?.reference_number),
    bank: text(t?.bank_brand_name),
    account_last4: last4(t?.account_number),
    payer_name: '',
  };
}

export function shopPayment(type: string, raw: any): ShopPayment | null {
  if (!raw || typeof raw !== 'object') return null;
  return type === 'casso' ? cassoPayment(raw) : type === 'sepay' ? sepayPayment(raw) : null;
}
