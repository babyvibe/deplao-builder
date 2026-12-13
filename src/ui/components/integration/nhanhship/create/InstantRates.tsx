/**
 * Hoả tốc (same-day) part of "Tạo vận đơn" and "Tra cước". Nhanh quotes Instant one carrier per call
 * (`serviceType: 5`, `carrierIds: [id]`) and only with COD = 0, a warehouse that has a map location and the
 * receiver's coordinates. `InstantQuotes` asks every instant carrier and lists the answers; `InstantSection` is the
 * folding block of the order form that also explains what is missing.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { shipCall, type ShipCallError } from '@/lib/integrations/nhanhship/api';
import { formatVnd } from '@/lib/integrations/nhanhship/format';
import { SERVICE_TYPES } from '../../../../../shared/integrations/nhanhship/constants';
import {
  instantCarrierIds, isInstantQuote, receiverPoint, warehousePoint,
} from '../../../../../shared/integrations/nhanhship/instant';
import { sortQuotes } from '../../../../../shared/integrations/nhanhship/rate';
import type { RateQuote, SenderAddress, ShipReceiver } from '../../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../../shared/i18n';
import { AlertIcon, ChevronDownIcon, LightningIcon } from '@/components/common/icons';
import { Button, FormField } from '@/components/ui';
import { RateRows, RateSkeleton } from './RateTable';
import type { OrderDimensions } from './orderFormLogic';

/** Typing pause before the carriers are asked again (same as the Nhanh / Thường table). */
const RATE_DEBOUNCE_MS = 600;

export interface InstantQuotesProps {
  accountId: string;
  senderAddressId: number;
  /** Complete receiver with latitude / longitude. */
  receiver: ShipReceiver;
  productDetails?: string;
  /** Gram. */
  weight: number;
  packageDimensions?: OrderDimensions | null;
  declaredAmount?: number | null;
  allowTest?: boolean;
  selectedKey?: string | null;
  /** Rows become radio cards; without it they only list the fees. */
  onSelect?: (quote: RateQuote) => void;
  /** Every finished ask (an empty list when nothing came back or the inputs are gone). */
  onLoaded?: (quotes: RateQuote[]) => void;
  className?: string;
}

/** One `calculateFee` per instant carrier; a carrier that refuses is left out, an error shows only when all fail. */
export function InstantQuotes({
  accountId, senderAddressId, receiver, productDetails, weight, packageDimensions, declaredAmount, allowTest,
  selectedKey, onSelect, onLoaded, className,
}: InstantQuotesProps) {
  const carriers = useNhanhShipStore((s) => s.carriers);
  const loadCarriers = useNhanhShipStore((s) => s.loadCarriers);
  const carrierIds = useMemo(() => instantCarrierIds(carriers), [carriers]);
  const [quotes, setQuotes] = useState<RateQuote[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Bumped by "Thử lại": the same request runs again. */
  const [attempt, setAttempt] = useState(0);
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  useEffect(() => { void loadCarriers(); }, [loadCarriers]);

  const requestKey = useMemo(() => JSON.stringify({
    accountId, senderAddressId, receiver, productDetails: productDetails || '', weight,
    packageDimensions: packageDimensions || null, declaredAmount: declaredAmount ?? null, allowTest: !!allowTest,
    carrierIds,
  }), [accountId, senderAddressId, receiver, productDetails, weight, packageDimensions, declaredAmount, allowTest, carrierIds]);

  useEffect(() => {
    if (!accountId || !senderAddressId || !receiverPoint(receiver) || !(weight > 0) || !carrierIds.length) {
      setQuotes([]);
      setError(null);
      setLoading(false);
      onLoadedRef.current?.([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    const base: Record<string, unknown> = {
      accountId,
      senderAddressId,
      receiver,
      productDetails: productDetails || '',
      weight,
      // Instant never collects COD; with COD = 0 the receiver pays the driver.
      codAmount: 0,
      shipFeeBy: 'receiver',
      serviceType: SERVICE_TYPES.instant,
    };
    if (packageDimensions) base.packageDimensions = packageDimensions;
    if (declaredAmount && Number(declaredAmount) > 0) base.declaredAmount = Number(declaredAmount);
    if (allowTest) base.allowTest = true;
    const timer = setTimeout(() => {
      void Promise.all(carrierIds.map((carrierId) => (
        shipCall<{ quotes: RateQuote[] }>('calculateFee', { ...base, carrierIds: [carrierId] })
      ))).then((results) => {
        if (cancelled) return;
        const list = sortQuotes(results.flatMap((res) => (
          res.ok && Array.isArray(res.data?.quotes) ? res.data.quotes : []
        ))).filter((quote) => isInstantQuote(quote));
        const failures = results.filter((res) => !res.ok) as Array<{ ok: false; error: ShipCallError }>;
        if (!list.length && failures.length && failures.length === results.length) {
          setQuotes([]);
          setError(failures[0].error.message);
          onLoadedRef.current?.([]);
          return;
        }
        setQuotes(list);
        onLoadedRef.current?.(list);
      }).finally(() => {
        if (!cancelled) setLoading(false);
      });
    }, RATE_DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(timer); };
    // requestKey covers every input that changes the calls
  }, [requestKey, attempt]);

  if (loading) return <RateSkeleton className={className} rows={Math.min(3, Math.max(1, carrierIds.length))} />;
  if (error) {
    return (
      <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', className)}>
        <p className="text-13 text-destructive" role="alert">{error}</p>
        <Button variant="link" size="sm" onClick={() => setAttempt((n) => n + 1)}>{tr('Thử lại')}</Button>
      </div>
    );
  }
  if (!quotes.length) {
    return (
      <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', className)}>
        <p className="text-13 text-muted-foreground">
          {tr('Chưa có hãng hoả tốc nhận đơn này (xa quá hoặc ngoài giờ chạy).')}
        </p>
        <Button variant="link" size="sm" onClick={() => setAttempt((n) => n + 1)}>{tr('Thử lại')}</Button>
      </div>
    );
  }
  return (
    <RateRows
      quotes={quotes}
      selectedKey={selectedKey}
      onSelect={onSelect}
      ariaLabel={tr('Phí hoả tốc')}
      className={className}
    />
  );
}

export interface InstantSectionProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  codAmount: number;
  /** Warehouse picked in the form (null: none yet). */
  warehouse: SenderAddress | null;
  /** Boss machine: opens the warehouse location dialog. Employees get a note instead. */
  onLocateWarehouse?: () => void;
  /** Receiver location (LocationField) drawn inside the block. */
  locationField: React.ReactNode;
  /** Short reason shown on the folded row, e.g. "khách đã gửi vị trí". */
  foldedHint?: string | null;
  /** Everything Nhanh needs besides the coordinates is filled (address, weight…): quotes can be asked. */
  quoteProps: Omit<InstantQuotesProps, 'className'> | null;
}

/** The order form's folding "Hoả tốc" block: what is missing (COD, warehouse location, receiver location) or the quotes. */
export function InstantSection({
  open, onOpenChange, codAmount, warehouse, onLocateWarehouse, locationField, foldedHint, quoteProps,
}: InstantSectionProps) {
  const contentId = useId();
  const hasCod = codAmount > 0;
  const warehouseReady = !!warehousePoint(warehouse);
  const receiverReady = !!quoteProps && !!receiverPoint(quoteProps.receiver);
  const folded = hasCod ? tr('chỉ nhận đơn không thu hộ') : foldedHint || tr('giao trong ngày');

  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => onOpenChange(!open)}
        className="inline-flex h-9 min-w-0 items-center gap-1.5 self-start rounded-lg text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <ChevronDownIcon
          className={cn(
            'size-4 shrink-0 text-subtle-foreground transition-transform duration-150 ease-[var(--ease-out)] motion-reduce:transition-none',
            !open && '-rotate-90',
          )}
        />
        <LightningIcon className="size-4 shrink-0 text-warning" />
        {tr('Hoả tốc')}
        {!open ? <span className="min-w-0 truncate text-13 font-normal text-muted-foreground">· {folded}</span> : null}
      </button>

      {open ? (
        <div id={contentId} className="flex flex-col gap-4 pt-2">
          <p className="text-13 text-muted-foreground">
            {tr('Tài xế Ahamove, Grab… giao trong ngày. Không thu hộ, người nhận trả phí ship cho tài xế.')}
          </p>

          {hasCod ? (
            <p className="text-13 text-muted-foreground">
              {tr('Đơn đang thu hộ {{cod}}. Để COD = 0 mới xem được giá hoả tốc.', { cod: formatVnd(codAmount) })}
            </p>
          ) : (
            <>
              {warehouse && !warehouseReady ? (
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                  <p className="flex min-w-0 items-start gap-1.5 text-13 text-warning">
                    <AlertIcon className="mt-0.5 size-3.5 shrink-0" />
                    <span className="min-w-0">
                      {onLocateWarehouse
                        ? tr('Kho "{{name}}" chưa có vị trí trên bản đồ.', { name: warehouse.name })
                        : tr('Kho "{{name}}" chưa có vị trí. Nhờ chủ shop thêm trong Ship Nhanh → Kho lấy hàng.', { name: warehouse.name })}
                    </span>
                  </p>
                  {onLocateWarehouse ? (
                    <Button variant="link" size="sm" className="shrink-0" onClick={onLocateWarehouse}>
                      {tr('Thêm vị trí kho…')}
                    </Button>
                  ) : null}
                </div>
              ) : null}

              <FormField label={tr('Vị trí người nhận')}>
                {locationField}
              </FormField>

              {receiverReady && warehouseReady && quoteProps ? (
                <InstantQuotes {...quoteProps} />
              ) : receiverReady && !warehouseReady ? null : !quoteProps ? (
                <p className="text-13 text-muted-foreground">{tr('Nhập đủ thông tin bắt buộc để xem giá hoả tốc')}</p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
