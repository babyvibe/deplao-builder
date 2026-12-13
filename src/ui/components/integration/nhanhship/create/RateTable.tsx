/**
 * Rates of "Tạo vận đơn" and "Tra cước": one debounced `calculateFee` call for the Nhanh + Thường packages, rows ordered
 * by total. With `onSelect` the rows are radio cards (pick the carrier of the order); without it they only list the fees.
 * Hoả tốc has its own block (InstantRates): it needs COD = 0, the receiver's coordinates and one call per carrier.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { shipCall, type ShipCallError } from '@/lib/integrations/nhanhship/api';
import { formatVnd } from '@/lib/integrations/nhanhship/format';
import { sortQuotes } from '../../../../../shared/integrations/nhanhship/rate';
import { isInstantQuote } from '../../../../../shared/integrations/nhanhship/instant';
import type { RateQuote, ShipReceiver } from '../../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../../shared/i18n';
import { Badge, Button } from '@/components/ui';
import CarrierLogo from '../common/CarrierLogo';
import { cheapestQuote, quoteKey, type OrderDimensions } from './orderFormLogic';

/** Typing pause before the fee is asked again. */
const RATE_DEBOUNCE_MS = 600;

/** One rate row: same surface as the kit ChoiceCard, tighter so 6-10 carriers fit the chat panel. */
const ROW_CLASS =
  'flex w-full min-w-0 items-center gap-3 rounded-xl border border-input bg-field px-3.5 py-3 text-left ' +
  'transition-[border-color,box-shadow] duration-150';

export interface RateTableProps {
  accountId: string;
  senderAddressId: number;
  receiver: ShipReceiver | null;
  productDetails?: string;
  /** Gram. */
  weight: number;
  packageDimensions?: OrderDimensions | null;
  codAmount: number;
  declaredAmount?: number | null;
  allowTest?: boolean;
  shipFeeBy: 'sender' | 'receiver';
  /** `${carrierId}:${serviceId}` of the row the shop picked. */
  selectedKey?: string | null;
  /** Rows become radio cards; without it the table only shows the fees. */
  onSelect?: (quote: RateQuote) => void;
  /** Called once with every quote of the successful call (OrderForm picks the cheapest). */
  onLoaded?: (quotes: RateQuote[]) => void;
  className?: string;
}

/** Same shape as the rows while the fees load. */
export function RateSkeleton({ className, rows = 3 }: { className?: string; rows?: number }) {
  return (
    <div className={cn('flex flex-col gap-2', className)} aria-busy="true">
      <span className="sr-only" role="status">{tr('Đang xem phí các hãng...')}</span>
      {Array.from({ length: Math.max(1, rows) }, (_, row) => row).map((row) => (
        <div
          key={row}
          aria-hidden="true"
          className="flex animate-pulse items-center gap-3 rounded-xl border border-border px-3.5 py-3 motion-reduce:animate-none"
        >
          <span className="h-8 w-14 shrink-0 rounded-lg bg-muted" />
          <span className="flex min-w-0 flex-1 flex-col gap-2">
            <span className="h-3.5 w-2/5 rounded bg-muted" />
            <span className="h-3 w-3/5 rounded bg-muted" />
          </span>
          <span className="h-3.5 w-14 shrink-0 rounded bg-muted" />
        </div>
      ))}
    </div>
  );
}

export default function RateTable({
  accountId, senderAddressId, receiver, productDetails, weight, packageDimensions,
  codAmount, declaredAmount, allowTest, shipFeeBy, selectedKey, onSelect, onLoaded, className,
}: RateTableProps) {
  const [quotes, setQuotes] = useState<RateQuote[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Bumped by "Thử lại": the same request runs again. */
  const [attempt, setAttempt] = useState(0);

  const requestKey = useMemo(() => JSON.stringify({
    accountId, senderAddressId, receiver, productDetails: productDetails || '', weight,
    packageDimensions: packageDimensions || null, codAmount, declaredAmount: declaredAmount ?? null,
    allowTest: !!allowTest, shipFeeBy,
  }), [accountId, senderAddressId, receiver, productDetails, weight, packageDimensions, codAmount, declaredAmount, allowTest, shipFeeBy]);

  useEffect(() => {
    if (!accountId || !senderAddressId || !receiver || !(weight > 0)) {
      setQuotes([]);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params: Record<string, unknown> = {
      accountId,
      senderAddressId,
      receiver,
      productDetails: productDetails || '',
      weight,
      codAmount,
      shipFeeBy,
    };
    if (packageDimensions) params.packageDimensions = packageDimensions;
    if (declaredAmount && Number(declaredAmount) > 0) params.declaredAmount = Number(declaredAmount);
    if (allowTest) params.allowTest = true;
    // serviceType omitted = Nhanh + Thường, one call.
    // Wait for a typing pause: one fee call per change burst, not one per keystroke.
    const timer = setTimeout(() => {
      void shipCall<{ quotes: RateQuote[] }>('calculateFee', params).then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          setQuotes([]);
          setError((res as { ok: false; error: ShipCallError }).error.message);
          return;
        }
        const list = sortQuotes(Array.isArray(res.data?.quotes) ? res.data.quotes : [])
          .filter((quote) => !isInstantQuote(quote));
        setQuotes(list);
        onLoaded?.(list);
      }).finally(() => {
        if (!cancelled) setLoading(false);
      });
    }, RATE_DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(timer); };
    // requestKey covers every input that changes the call

  }, [requestKey, attempt]);

  if (loading) return <RateSkeleton className={className} />;
  if (error) {
    return (
      <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', className)}>
        <p className="text-13 text-destructive" role="alert">{error}</p>
        <Button variant="link" size="sm" onClick={() => setAttempt((n) => n + 1)}>{tr('Thử lại')}</Button>
      </div>
    );
  }
  if (!quotes.length) {
    return <p className={cn('text-13 text-muted-foreground', className)}>{tr('Chưa có phí. Điền đủ người nhận và khối lượng để xem phí.')}</p>;
  }

  return (
    <RateRows
      quotes={quotes}
      selectedKey={selectedKey}
      onSelect={onSelect}
      ariaLabel={tr('Phí các hãng')}
      className={className}
    />
  );
}

export interface RateRowsProps {
  quotes: RateQuote[];
  /** `${carrierId}:${serviceId}` of the row the shop picked. */
  selectedKey?: string | null;
  /** Rows become radio cards; without it they only list the fees. */
  onSelect?: (quote: RateQuote) => void;
  ariaLabel: string;
  className?: string;
}

/** Rate rows: radio cards with `onSelect`, a plain list without. Shared by the Nhanh / Thường table and Hoả tốc. */
export function RateRows({ quotes, selectedKey, onSelect, ariaLabel, className }: RateRowsProps) {
  const groupRef = useRef<HTMLDivElement | null>(null);
  const selectable = !!onSelect;
  // "Rẻ nhất" only means something when there is a choice.
  const cheapestKey = quotes.length > 1 ? quoteKey(cheapestQuote(quotes)) : '';
  const selectedIndex = selectable ? quotes.findIndex((quote) => quoteKey(quote) === selectedKey) : -1;
  // One Tab stop: the picked row, or the first one.
  const tabStop = selectedIndex >= 0 ? selectedIndex : 0;

  // Arrow keys move and pick, as in a native radio group (Home / End jump to the ends).
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!onSelect) return;
    const keys = ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    const rows = Array.from(groupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []);
    if (!rows.length) return;
    const current = rows.indexOf(event.target as HTMLButtonElement);
    let next: number;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = rows.length - 1;
    else {
      const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1;
      next = current < 0 ? 0 : (current + step + rows.length) % rows.length;
    }
    event.preventDefault();
    rows[next].focus();
    const quote = quotes[next];
    if (quote) onSelect(quote);
  };

  return (
    <div
      ref={groupRef}
      role={selectable ? 'radiogroup' : 'list'}
      aria-label={ariaLabel}
      onKeyDown={selectable ? handleKeyDown : undefined}
      className={cn('flex flex-col gap-2', className)}
    >
      {quotes.map((quote, index) => {
        const key = quoteKey(quote);
        const active = selectable && index === selectedIndex;
        // Hoả tốc never collects COD: its fee line has no COD part.
        const feeLine = isInstantQuote(quote)
          ? tr('Cước {{fee}}', { fee: formatVnd(quote.shipFee) })
          : tr('Cước {{fee}} · COD {{cod}}', { fee: formatVnd(quote.shipFee), cod: formatVnd(quote.codFee) });
        const body = (
          <>
            {selectable ? (
              <span
                aria-hidden="true"
                className={cn(
                  'size-[1.125rem] shrink-0 rounded-full bg-field transition-[border-color] duration-150',
                  active ? 'border-[0.3125rem] border-primary' : 'border-[1.5px] border-border-strong',
                )}
              />
            ) : null}
            <CarrierLogo name={quote.carrierName} />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate text-sm font-medium leading-5 text-foreground">
                  {quote.carrierName || tr('Hãng')}
                  {quote.serviceName ? <span className="font-normal text-muted-foreground"> · {quote.serviceName}</span> : null}
                </span>
                {key === cheapestKey ? <Badge variant="success" size="sm" className="shrink-0">{tr('Rẻ nhất')}</Badge> : null}
              </span>
              <span className="truncate text-13 text-muted-foreground">
                {feeLine}
                {Number(quote.declaredFee) > 0 ? <> · {tr('Khai giá {{fee}}', { fee: formatVnd(quote.declaredFee) })}</> : null}
              </span>
              {quote.estimate ? <span className="truncate text-13 text-muted-foreground">{quote.estimate}</span> : null}
            </span>
            <span className="shrink-0 text-sm font-semibold tabular-nums text-foreground">{formatVnd(quote.total)}</span>
          </>
        );
        if (!selectable) {
          return <div key={key} role="listitem" className={ROW_CLASS}>{body}</div>;
        }
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={index === tabStop ? 0 : -1}
            onClick={() => onSelect?.(quote)}
            className={cn(
              ROW_CLASS,
              'press-lg cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              'focus-visible:ring-offset-2 focus-visible:ring-offset-card',
              active ? 'border-primary ring-2 ring-primary/20' : 'hover:border-border-strong',
            )}
          >
            {body}
          </button>
        );
      })}
    </div>
  );
}
