/**
 * Rate helpers for Nhanh Ship. `quoteTotal` is the number shown to the shop and the `expectedTotalFee`
 * when creating an order (Nhanh checks the total matches).
 */
import { tr } from '../../i18n';
import type { ShipFees } from './types';

interface PartialQuote {
  total?: number;
  shipFee?: number;
  codFee?: number;
  declaredFee?: number;
}

export function quoteTotal(quote: PartialQuote | null | undefined): number {
  if (!quote) return 0;
  return Number(quote.shipFee || 0) + Number(quote.codFee || 0) + Number(quote.declaredFee || 0);
}

/** Quotes ordered by total, cheapest first. */
export function sortQuotes<T extends PartialQuote>(quotes: readonly T[] | null | undefined): T[] {
  return [...(quotes || [])].sort((a, b) => totalOf(a) - totalOf(b));
}

function totalOf(quote: PartialQuote): number {
  if (typeof quote.total === 'number' && Number.isFinite(quote.total)) return quote.total;
  return quoteTotal(quote);
}

/**
 * Total of the fees object. Nhanh's `totalFee` does NOT include the declared-value fee:
 * expectedTotalFee = shipFee + codFee + declaredFee. When the parts are present, sum the parts;
 * otherwise start from totalFee. `declaredFee` is added either way.
 */
export function feesTotal(fees?: ShipFees | null): number {
  if (!fees) return 0;
  const declared = Number(fees.declaredFee || 0);
  if (typeof fees.shipFee === 'number' || typeof fees.codFee === 'number') {
    return Number(fees.shipFee || 0) + Number(fees.codFee || 0) + declared;
  }
  const base = typeof fees.totalFee === 'number' && Number.isFinite(fees.totalFee) ? fees.totalFee : 0;
  return base + declared;
}

export interface FeePayerDecision {
  shipFeeBy: 'sender' | 'receiver';
  reason: string | null;
}

/**
 * COD = 0 → the receiver always pays the shipping fee (Nhanh rejects a sender-paid fee without COD);
 * otherwise the shop's choice is kept.
 */
export function feePayerFor(codAmount: number, wanted: 'sender' | 'receiver'): FeePayerDecision {
  if (Number(codAmount) <= 0) {
    return { shipFeeBy: 'receiver', reason: tr('Đơn không có COD nên người nhận trả cước') };
  }
  return { shipFeeBy: wanted, reason: null };
}

/** The sender pays → the COD must cover the whole fee, otherwise the shop loses money. */
export function codCoversFee(codAmount: number, total: number, shipFeeBy: 'sender' | 'receiver'): boolean {
  if (shipFeeBy === 'receiver') return true;
  return Number(codAmount) >= Number(total);
}
