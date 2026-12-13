/**
 * Trung tâm Ship Nhanh → Tra cước: sender warehouse, receiver address, weight, COD and declared value go to
 * `calculateFee` and the carrier table shows the fees. Nothing is created here.
 * The request is a snapshot taken with the button, so typing in the form does not call the carrier on every keystroke.
 * Kit form: shared page picker, kit-size fields, units inside the fields, errors under each field on "Xem phí các hãng".
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { useShipWarehouses } from '@/hooks/integrations/useShipWarehouses';
import type { ShipReceiver } from '../../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../../shared/i18n';
import { InfoIcon, LightningIcon, TagIcon } from '@/components/common/icons';
import { Button, Card, CardContent, CardHeader, CardTitle, EmptyState, FormField, Input, Select } from '@/components/ui';
import NumberInput from '@/components/ui/number-input';
import AddressPicker, { type AddressPickerValue } from '../common/AddressPicker';
import LocationField, { type LocationValue } from '../common/LocationField';
import RateTable from '../create/RateTable';
import { InstantQuotes } from '../create/InstantRates';
import { warehousePoint } from '../../../../../shared/integrations/nhanhship/instant';
import type { ShipCenterSectionProps } from './centerTypes';
import { SectionToolbar, ShipPageSelect } from './centerUi';

interface RateRequest {
  accountId: string;
  senderAddressId: number;
  receiver: ShipReceiver;
  weight: number;
  codAmount: number;
  declaredAmount: number | null;
}

type RateField = 'page' | 'warehouse' | 'street' | 'area' | 'weight';

/** Form order: the first field with an error takes the focus. */
const FIELD_ORDER: readonly RateField[] = ['page', 'warehouse', 'area', 'street', 'weight'];

export default function RateLookupSection({ ctx }: ShipCenterSectionProps) {
  const pages = useNhanhShipStore((s) => s.state?.pages);
  const pageList = pages || [];
  // Warehouses the shop replaced (Nhanh keeps them active) are not offered.
  const { visible: senderAddresses } = useShipWarehouses();
  const loadSenderAddresses = useNhanhShipStore((s) => s.loadSenderAddresses);

  const [accountId, setAccountId] = useState('');
  const [senderAddressId, setSenderAddressId] = useState<number | null>(null);
  const [addressText, setAddressText] = useState('');
  const [address, setAddress] = useState<AddressPickerValue | null>(null);
  const [weight, setWeight] = useState('');
  const [codAmount, setCodAmount] = useState('');
  const [declaredAmount, setDeclaredAmount] = useState('');
  /** Receiver location (only the hoả tốc quotes use it). */
  const [location, setLocation] = useState<LocationValue | null>(null);
  const [request, setRequest] = useState<RateRequest | null>(null);
  const [errors, setErrors] = useState<Partial<Record<RateField, string>>>({});
  // The store keeps no "loaded" flag: without this the empty warehouse row would flash before the list arrives.
  const [warehousesReady, setWarehousesReady] = useState(senderAddresses.length > 0);
  const formRef = useRef<HTMLDivElement | null>(null);
  const fieldId = useId();

  useEffect(() => {
    let alive = true;
    void loadSenderAddresses().finally(() => { if (alive) setWarehousesReady(true); });
    return () => { alive = false; };
  }, [loadSenderAddresses]);

  useEffect(() => {
    if (ctx.pageId) {
      const page = pageList.find((item) => item.pageId === ctx.pageId);
      if (page) {
        setAccountId(page.accountId);
        return;
      }
    }
    setAccountId((current) => {
      if (current && pageList.some((item) => item.accountId === current)) return current;
      return pageList.length ? pageList[0].accountId : '';
    });
  }, [ctx.pageId, pageList]);

  const page = useMemo(
    () => pageList.find((item) => item.accountId === accountId) || null,
    [pageList, accountId],
  );

  // Default warehouse of the chosen page (when it is still listed), then the account default.
  useEffect(() => {
    const pageDefault = page?.defaultSenderAddressId;
    const listed = pageDefault !== null && pageDefault !== undefined
      && senderAddresses.some((item) => item.id === Number(pageDefault));
    const preferred = (listed ? Number(pageDefault) : null)
      ?? senderAddresses.find((item) => !!item.isDefault)?.id
      ?? senderAddresses[0]?.id
      ?? null;
    setSenderAddressId((current) => {
      if (current !== null && senderAddresses.some((item) => item.id === current)) return current;
      return preferred;
    });
  }, [page, senderAddresses]);

  const weightGram = Math.max(0, Math.round(Number(weight) || 0));
  const cod = Math.max(0, Math.round(Number(codAmount) || 0));
  const declared = Math.max(0, Math.round(Number(declaredAmount) || 0));

  const toolbar = (
    <SectionToolbar title={tr('So phí các hãng')} description={tr('Chỉ tra phí, chưa tạo đơn')} />
  );

  if (!pageList.length) {
    return (
      <div>
        {toolbar}
        <Card>
          <EmptyState
            icon={<TagIcon className="h-5 w-5" />}
            title={tr('Chưa có page nào dùng Ship Nhanh')}
            description={tr('Gắn page trong mục Cài đặt trước khi tra cước.')}
            action={(
              <Button size="sm" onClick={() => ctx.openSection('settings')}>{tr('Gắn page')}</Button>
            )}
          />
        </Card>
      </div>
    );
  }

  /** Any edit drops the old fee table and the error of the edited field. */
  const edited = (field?: RateField) => {
    setRequest(null);
    if (field) setErrors((current) => (current[field] ? { ...current, [field]: undefined } : current));
  };

  const focusField = (field: RateField) => {
    const box = formRef.current?.querySelector(`[data-field="${field}"]`);
    box?.querySelector<HTMLElement>('input:not([type="hidden"]), button:not([disabled])')?.focus();
  };

  const lookUp = () => {
    const next: Partial<Record<RateField, string>> = {};
    if (!accountId) next.page = tr('Chọn page');
    if (!senderAddressId) next.warehouse = tr('Chọn kho');
    if (!addressText.trim()) next.street = tr('Nhập số nhà, đường');
    if (!address) next.area = tr('Chọn đủ tỉnh và phường của người nhận');
    if (!(weightGram > 0)) next.weight = tr('Nhập khối lượng của kiện hàng');
    setErrors(next);
    const first = FIELD_ORDER.find((field) => next[field]);
    if (first) {
      focusField(first);
      return;
    }
    if (!address || !senderAddressId) return;
    setRequest({
      accountId,
      senderAddressId,
      receiver: {
        name: '',
        mobile: '',
        address: addressText.trim(),
        locationVer: address.locationVer,
        provinceId: Number(address.provinceId),
        districtId: address.districtId ?? null,
        wardId: Number(address.wardId),
        provinceName: address.provinceName,
        districtName: address.districtName,
        wardName: address.wardName,
        ...(location ? { latitude: location.point.latitude, longitude: location.point.longitude } : {}),
      },
      weight: weightGram,
      codAmount: cod,
      declaredAmount: declared > 0 ? declared : null,
    });
  };

  const requestWarehouse = request ? senderAddresses.find((item) => item.id === request.senderAddressId) || null : null;
  const instantReady = !!request && request.codAmount <= 0 && !!warehousePoint(requestWarehouse)
    && request.receiver.latitude !== undefined;

  const declaredHelp = tr('Khai giá để hãng vận chuyển đền bù khi bị mất hàng. Nếu không khai giá, đền tối đa 4 lần cước vận chuyển.');

  return (
    <div>
      {toolbar}
      <div className="grid items-start gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>{tr('Gói hàng')}</CardTitle>
          </CardHeader>
          <CardContent>
            <div ref={formRef} className="space-y-[1.375rem]">
              <FormField label={tr('Page')} error={errors.page} data-field="page">
                <ShipPageSelect
                  pages={pageList}
                  value={accountId}
                  onChange={(next) => {
                    setAccountId(next);
                    edited('page');
                  }}
                  className="w-full"
                  aria-label={tr('Page')}
                />
              </FormField>

              <FormField label={tr('Kho gửi')} htmlFor={`${fieldId}-warehouse`} error={errors.warehouse} data-field="warehouse">
                {senderAddresses.length > 0 || !warehousesReady ? (
                  <Select
                    id={`${fieldId}-warehouse`}
                    value={senderAddressId == null ? '' : String(senderAddressId)}
                    placeholder={tr('Chọn kho')}
                    disabled={!senderAddresses.length}
                    onChange={(event) => {
                      setSenderAddressId(event.target.value ? Number(event.target.value) : null);
                      edited('warehouse');
                    }}
                  >
                    {senderAddresses.map((item) => (
                      <option key={item.id} value={item.id}>{item.name}</option>
                    ))}
                  </Select>
                ) : (
                  <div className="flex h-10 min-w-0 items-center justify-between gap-3 rounded-lg border border-dashed border-border px-4">
                    <span className="truncate text-sm text-muted-foreground">{tr('Chưa có kho nào')}</span>
                    <Button variant="link" size="sm" onClick={() => ctx.openSection('warehouse')}>
                      {tr('Tạo kho…')}
                    </Button>
                  </div>
                )}
              </FormField>

              {/* Province and ward carry their own labels; the field only adds the error line. */}
              <FormField label={null} error={errors.area} data-field="area">
                <AddressPicker
                  value={address}
                  onChange={(value) => {
                    setAddress(value);
                    edited('area');
                  }}
                  version="v2"
                />
              </FormField>
              <FormField label={tr('Số nhà, đường của người nhận')} htmlFor={`${fieldId}-street`} error={errors.street} data-field="street">
                <Input
                  id={`${fieldId}-street`}
                  value={addressText}
                  onChange={(event) => {
                    setAddressText(event.target.value);
                    edited('street');
                  }}
                  placeholder={tr('vd: 12 Nguyễn Trãi')}
                  autoComplete="off"
                />
              </FormField>

              <div className="grid grid-cols-2 gap-3">
                <FormField label={tr('Khối lượng')} htmlFor={`${fieldId}-weight`} error={errors.weight} data-field="weight" className="min-w-0">
                  <NumberInput
                    id={`${fieldId}-weight`}
                    value={weight}
                    onChange={(digits) => {
                      setWeight(digits);
                      edited('weight');
                    }}
                    suffix="g"
                    placeholder="500"
                  />
                </FormField>
                <FormField label={tr('Thu hộ (COD)')} htmlFor={`${fieldId}-cod`} className="min-w-0">
                  <NumberInput
                    id={`${fieldId}-cod`}
                    value={codAmount}
                    onChange={(digits) => {
                      setCodAmount(digits);
                      edited();
                    }}
                    suffix="đ"
                    placeholder="0"
                  />
                </FormField>
              </div>

              <FormField
                htmlFor={`${fieldId}-declared`}
                label={(
                  <span className="inline-flex items-center gap-1">
                    {tr('Khai giá')}
                    <span
                      role="img"
                      title={declaredHelp}
                      aria-label={declaredHelp}
                      className="inline-flex flex-shrink-0 text-muted-foreground"
                    >
                      <InfoIcon className="h-3.5 w-3.5" />
                    </span>
                  </span>
                )}
              >
                <NumberInput
                  id={`${fieldId}-declared`}
                  value={declaredAmount}
                  onChange={(digits) => {
                    setDeclaredAmount(digits);
                    edited();
                  }}
                  suffix="đ"
                  placeholder="0"
                />
              </FormField>

              <FormField
                label={tr('Vị trí người nhận')}
                htmlFor={`${fieldId}-location`}
                hint={tr('Chỉ cần khi xem giá hoả tốc (COD = 0).')}
              >
                <LocationField
                  id={`${fieldId}-location`}
                  value={location}
                  onChange={(next) => {
                    setLocation(next);
                    edited();
                  }}
                  query={[addressText.trim(), address?.wardName, address?.districtName, address?.provinceName]
                    .filter(Boolean).join(', ') || undefined}
                  pickerTitle={tr('Vị trí người nhận')}
                />
              </FormField>

              <Button className="w-full" onClick={lookUp}>
                {tr('Xem phí các hãng')}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{tr('Phí các hãng')}</CardTitle>
          </CardHeader>
          <CardContent>
            {request ? (
              <div>
                <RateTable
                  accountId={request.accountId}
                  senderAddressId={request.senderAddressId}
                  receiver={request.receiver}
                  weight={request.weight}
                  codAmount={request.codAmount}
                  declaredAmount={request.declaredAmount}
                  shipFeeBy="receiver"
                />
                <div className="mt-6 flex flex-col gap-2">
                  <h4 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                    <LightningIcon className="size-4 text-warning" />
                    {tr('Hoả tốc')}
                  </h4>
                  {instantReady ? (
                    <InstantQuotes
                      accountId={request.accountId}
                      senderAddressId={request.senderAddressId}
                      receiver={request.receiver}
                      weight={request.weight}
                      declaredAmount={request.declaredAmount}
                    />
                  ) : (
                    <p className="text-13 text-muted-foreground">
                      {request.codAmount > 0
                        ? tr('Hoả tốc chỉ nhận đơn không thu hộ (COD = 0).')
                        : !warehousePoint(requestWarehouse)
                          ? tr('Kho này chưa có vị trí trên bản đồ. Thêm ở mục Kho lấy hàng để xem giá hoả tốc.')
                          : tr('Thêm vị trí người nhận để xem giá hoả tốc.')}
                    </p>
                  )}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <p className="text-xs text-muted-foreground">
                    {tr('Chỉ tra phí, chưa tạo đơn. Sang mục Tạo vận đơn khi khách đồng ý.')}
                  </p>
                  <Button variant="link" size="sm" onClick={() => ctx.openSection('create')}>
                    {tr('Tạo vận đơn')}
                  </Button>
                </div>
              </div>
            ) : (
              <EmptyState
                icon={<TagIcon className="h-5 w-5" />}
                title={tr('Chưa có bảng phí')}
                description={tr('Điền gói hàng rồi bấm Xem phí các hãng')}
              />
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
