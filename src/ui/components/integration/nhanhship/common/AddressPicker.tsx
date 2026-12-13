import React, { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { loadV1Provinces, loadV1Wards } from '@/lib/integrations/nhanhship/oldAreaCatalog';
import type { LocationItem } from '../../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../../shared/i18n';
import SearchSelect from '@/components/ui/search-select';

/** Address the rest of the Ship Nhanh screens send to the adapter (`receiver.shippingLocation`). */
export interface AddressPickerValue {
  locationVer: 'v1' | 'v2';
  provinceId: number;
  districtId?: number | null;
  wardId: number;
  provinceName?: string;
  districtName?: string;
  wardName?: string;
}

export interface AddressPickerProps {
  /** Initial value; the picker keeps its own state after the first render. */
  value?: AddressPickerValue | null;
  /** Called with the full address once every level is chosen, or null while incomplete. */
  onChange: (value: AddressPickerValue | null) => void;
  /** Address catalog: 'v2' (province → ward, default) or 'v1' (province → district → ward, warehouses). */
  version?: 'v1' | 'v2';
  disabled?: boolean;
  compact?: boolean;
  /** Draw a red * on the levels. */
  required?: boolean;
  className?: string;
}

/**
 * Province / ward picker for Ship Nhanh.
 * The caller fixes the catalog with `version`: 'v2' (province → ward, the receiver form) or
 * 'v1' (province → district → ward, the warehouse form). There is no switch between the two.
 * Each level is a SearchSelect: the search box lives inside the level's dropdown, not above it.
 */
export default function AddressPicker({
  value,
  onChange,
  version,
  disabled = false,
  compact = false,
  required = false,
  className,
}: AddressPickerProps) {
  const effectiveVersion: 'v1' | 'v2' = version ?? 'v2';

  const [provinceId, setProvinceId] = useState<number | null>(value?.provinceId ?? null);
  const [districtId, setDistrictId] = useState<number | null>(value?.districtId ?? null);
  const [wardId, setWardId] = useState<number | null>(value?.wardId ?? null);
  const [provinces, setProvinces] = useState<LocationItem[]>([]);
  const [districts, setDistricts] = useState<LocationItem[]>([]);
  const [wards, setWards] = useState<LocationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const lastSignature = useRef<string | null>(null);

  // Province list follows the catalog: v2 (current) or v1 (old 3 levels).
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    const run = effectiveVersion === 'v1'
      ? loadV1Provinces()
      : useNhanhShipStore.getState().loadProvinces();
    run
      .then(items => {
        if (!alive) return;
        setProvinces(items);
        if (!items.length) setError(tr('Chưa tải được danh sách tỉnh / thành phố'));
      })
      .catch(() => { if (alive) setError(tr('Chưa tải được danh sách tỉnh / thành phố')); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [effectiveVersion]);

  // Districts exist in the old 3-level catalog only.
  useEffect(() => {
    if (effectiveVersion !== 'v1' || !provinceId) { setDistricts([]); return; }
    let alive = true;
    setLoading(true);
    useNhanhShipStore.getState().loadDistricts(provinceId)
      .then(items => { if (alive) setDistricts(items); })
      .catch(() => { if (alive) setDistricts([]); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [effectiveVersion, provinceId]);

  // Wards come from the province (v2) or from the district (v1).
  useEffect(() => {
    const parentId = effectiveVersion === 'v1' ? districtId : provinceId;
    if (!parentId) { setWards([]); return; }
    let alive = true;
    setLoading(true);
    const run = effectiveVersion === 'v1'
      ? loadV1Wards(parentId)
      : useNhanhShipStore.getState().loadWards(parentId);
    run
      .then(items => { if (alive) setWards(items); })
      .catch(() => { if (alive) setWards([]); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [effectiveVersion, provinceId, districtId]);

  const province = useMemo(() => provinces.find(item => item.id === provinceId) || null, [provinces, provinceId]);
  const district = useMemo(() => districts.find(item => item.id === districtId) || null, [districts, districtId]);
  const ward = useMemo(() => wards.find(item => item.id === wardId) || null, [wards, wardId]);

  const complete = !!province && !!ward && (effectiveVersion === 'v2' || !!district);

  useEffect(() => {
    if (!complete || !province || !ward) {
      if (lastSignature.current !== null) {
        lastSignature.current = null;
        onChangeRef.current(null);
      }
      return;
    }
    const next: AddressPickerValue = {
      locationVer: effectiveVersion,
      provinceId: province.id,
      districtId: effectiveVersion === 'v1' ? district?.id ?? null : null,
      wardId: ward.id,
      provinceName: province.name,
      districtName: effectiveVersion === 'v1' ? district?.name : undefined,
      wardName: ward.name,
    };
    const signature = JSON.stringify(next);
    if (signature === lastSignature.current) return;
    lastSignature.current = signature;
    onChangeRef.current(next);
  }, [complete, effectiveVersion, province, district, ward]);

  const changeProvince = (id: number) => {
    setProvinceId(id);
    setDistrictId(null);
    setWardId(null);
  };

  const changeDistrict = (id: number) => {
    setDistrictId(id);
    setWardId(null);
  };

  const requiredMark = required ? <span className="ml-0.5 text-destructive" aria-hidden="true">*</span> : null;
  // Compact keeps the small labels of the chat order form; the full size matches the kit Label and field spacing.
  const labelClass = addressLabelClass(compact);

  return (
    <div className={cn(compact ? 'space-y-1.5' : 'space-y-[1.375rem]', className)}>
      <div>
        <label className={labelClass}>{tr('Tỉnh / Thành phố')}{requiredMark}</label>
        <SearchSelect
          value={provinceId}
          items={provinces}
          onChange={changeProvince}
          placeholder={tr('Chọn tỉnh / thành phố')}
          searchPlaceholder={tr('Tìm tỉnh / thành phố')}
          disabled={disabled || loading}
          compact={compact}
        />
      </div>

      {effectiveVersion === 'v1' && (
        <div>
          <label className={labelClass}>{tr('Quận / Huyện')}{requiredMark}</label>
          <SearchSelect
            value={districtId}
            items={districts}
            onChange={changeDistrict}
            placeholder={tr('Chọn quận / huyện')}
            searchPlaceholder={tr('Tìm quận / huyện')}
            disabled={disabled || loading || !provinceId}
            compact={compact}
          />
        </div>
      )}

      <div>
        <label className={labelClass}>{tr('Phường / Xã')}{requiredMark}</label>
        <SearchSelect
          value={wardId}
          items={wards}
          onChange={setWardId}
          placeholder={tr('Chọn phường / xã')}
          searchPlaceholder={tr('Tìm phường / xã')}
          disabled={disabled || loading || (effectiveVersion === 'v1' ? !districtId : !provinceId)}
          compact={compact}
        />
      </div>

      {error && <p className={cn(compact ? 'text-11' : 'text-13', 'text-destructive')} role="alert">{error}</p>}
    </div>
  );
}

/** Label above one address level: the kit Label (text-sm, medium, 0.5rem gap), or the small chat-form label. */
export function addressLabelClass(compact = false): string {
  return compact ? 'mb-1 block text-11 text-muted-foreground' : 'mb-2 block text-sm font-medium text-foreground';
}
