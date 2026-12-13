import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/app/appStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { shipCall } from '@/lib/integrations/nhanhship/api';
import type { LocationItem, SenderAddress } from '../../../../../shared/integrations/nhanhship/types';
import { warehousePoint } from '../../../../../shared/integrations/nhanhship/instant';
import { samePoint } from '../../../../../shared/maps/googleMapsLink';
import { tr } from '../../../../../shared/i18n';
import SearchSelect from '@/components/ui/search-select';
import AddressPicker, { addressLabelClass, type AddressPickerValue } from '../common/AddressPicker';
import LocationField, { type LocationValue } from '../common/LocationField';
import { Button, Checkbox, FormField, Input } from '@/components/ui';

export interface SenderAddressFormProps {
  /** Narrow layout inside a page row. */
  compact?: boolean;
  /** Inside a dialog: no outer box and no title of its own. */
  embedded?: boolean;
  /**
   * Edit this warehouse: the form starts from its data, and saving adds the edited copy as a new warehouse that
   * replaces it (Nhanh cannot edit one) and takes over its pages. Saving without a change just closes.
   */
  initial?: SenderAddress | null;
  /** Reports whether the form holds typed data (the dialog asks before it closes). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Called once the address was saved; the sender address list is already reloaded. */
  onSaved?: (address: SenderAddress | null, duplicate: boolean) => void;
  onCancel?: () => void;
}

/** The 3-level pick a warehouse was saved with, when all three ids are there. */
function savedV1(address: SenderAddress | null | undefined): AddressPickerValue | null {
  if (!address) return null;
  const provinceId = Number(address.cityIdV1) || 0;
  const districtId = Number(address.districtIdV1) || 0;
  const wardId = Number(address.wardIdV1) || 0;
  if (!provinceId || !districtId || !wardId) return null;
  return { locationVer: 'v1', provinceId, districtId, wardId };
}

function sameV1(a: AddressPickerValue | null, b: AddressPickerValue | null): boolean {
  if (!a || !b) return a === b;
  return a.provinceId === b.provinceId && Number(a.districtId) === Number(b.districtId) && a.wardId === b.wardId;
}

function phoneDigits(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '');
}

/** Trim, collapse whitespace and lowercase, so "  Thành  phố Hà Nội " matches "thành phố hà nội". */
function nameKey(value?: string | null): string {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Province of the current catalog for a 3-level pick: the same id when it exists, otherwise the same name. */
function matchProvinceV2(provinces: LocationItem[], picked: AddressPickerValue): LocationItem | null {
  const byId = provinces.find(item => Number(item.id) === Number(picked.provinceId));
  if (byId) return byId;
  const key = nameKey(picked.provinceName);
  if (!key) return null;
  return provinces.find(item => nameKey(item.name) === key) || null;
}

/** Wards of the current catalog whose name (or other name) equals the 3-level ward name, one entry per id. */
function matchWardsV2(wards: LocationItem[], wardName?: string | null): LocationItem[] {
  const key = nameKey(wardName);
  if (!key) return [];
  const seen = new Set<number>();
  const hits: LocationItem[] = [];
  for (const ward of wards) {
    if (nameKey(ward.name) !== key && nameKey(ward.otherName) !== key) continue;
    if (seen.has(Number(ward.id))) continue;
    seen.add(Number(ward.id));
    hits.push(ward);
  }
  return hits;
}

/**
 * Adds a pickup warehouse right where it is needed (page row), or edits one (`initial`).
 * The form picks the old 3-level address (province → district → ward), which is the one shops know.
 * Nhanh Ship also stores the current 2-level ids (provinceId / wardId) of the same place, so they are
 * derived from the 3-level pick; the shop only picks a ward when the name match is not unique.
 */
export default function SenderAddressForm({
  compact = false, embedded = false, initial = null, onSaved, onCancel, onDirtyChange,
}: SenderAddressFormProps) {
  const loadSenderAddresses = useNhanhShipStore(s => s.loadSenderAddresses);
  const replaceSenderAddress = useNhanhShipStore(s => s.replaceSenderAddress);
  const showNotification = useAppStore(s => s.showNotification);

  const editing = !!initial;
  // The warehouse being edited is fixed for the life of the form (the dialog mounts a new form per warehouse).
  const initialV1 = useMemo(() => savedV1(initial), [initial?.id]);
  const initialPoint = useMemo(() => warehousePoint(initial), [initial?.id]);
  const wasDefault = !!Number(initial?.isDefault);

  const [name, setName] = useState(() => String(initial?.name ?? ''));
  const [mobile, setMobile] = useState(() => String(initial?.mobile ?? ''));
  const [address, setAddress] = useState(() => String(initial?.address ?? ''));
  const [locationV1, setLocationV1] = useState<AddressPickerValue | null>(initialV1);
  const [provinceV2Id, setProvinceV2Id] = useState<number | null>(null);
  const [wardsV2, setWardsV2] = useState<LocationItem[]>([]);
  const [wardV2Id, setWardV2Id] = useState<number | null>(null);
  const [wardChoiceNeeded, setWardChoiceNeeded] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [makeDefault, setMakeDefault] = useState(wasDefault);
  /** Map location of the warehouse (optional; hoả tốc needs it). */
  const [location, setLocation] = useState<LocationValue | null>(
    () => (initialPoint ? { point: initialPoint, source: 'saved' } : null),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deriveSeq = useRef(0);
  const fieldId = useId();

  // A changed 3-level pick derives the 2-level ids again and drops a hand-picked ward.
  useEffect(() => {
    const seq = ++deriveSeq.current;
    setProvinceV2Id(null);
    setWardsV2([]);
    setWardV2Id(null);
    setWardChoiceNeeded(false);
    if (!locationV1) { setResolving(false); return; }
    // Editing and the place is unchanged: keep the warehouse's own 2-level ids.
    if (initial && sameV1(locationV1, initialV1) && Number(initial.provinceId) > 0 && Number(initial.wardId) > 0) {
      setProvinceV2Id(Number(initial.provinceId));
      setWardV2Id(Number(initial.wardId));
      setResolving(false);
      return;
    }
    setResolving(true);
    (async () => {
      const provinces = await useNhanhShipStore.getState().loadProvinces();
      if (seq !== deriveSeq.current) return;
      const province = matchProvinceV2(provinces, locationV1);
      if (!province) { setResolving(false); return; }
      setProvinceV2Id(Number(province.id));
      const wards = await useNhanhShipStore.getState().loadWards(Number(province.id));
      if (seq !== deriveSeq.current) return;
      setWardsV2(wards);
      const matches = matchWardsV2(wards, locationV1.wardName);
      if (matches.length === 1) setWardV2Id(Number(matches[0].id));
      else setWardChoiceNeeded(true);
      setResolving(false);
    })().catch(() => {
      if (seq === deriveSeq.current) { setResolving(false); setWardChoiceNeeded(false); }
    });
  }, [locationV1]);

  const noProvinceMessage = tr('Không tìm được tỉnh / thành phố tương ứng ở địa chỉ mới. Chọn lại địa chỉ kho.');

  /** Editing: something differs from the saved warehouse. */
  const changed = editing && (
    name.trim() !== String(initial?.name ?? '').trim()
    || phoneDigits(mobile) !== phoneDigits(initial?.mobile)
    || address.trim() !== String(initial?.address ?? '').trim()
    || !sameV1(locationV1, initialV1)
    || !samePoint(location?.point ?? null, initialPoint)
    || makeDefault !== wasDefault
  );

  const submit = async () => {
    if (saving || resolving) return;
    if (editing && !changed) {
      onCancel?.();
      return;
    }
    if (!name.trim() || !mobile.trim() || !address.trim()) {
      setError(tr('Điền tên kho, số điện thoại và địa chỉ.'));
      return;
    }
    if (!locationV1 || !locationV1.districtId) {
      setError(tr('Chọn đủ địa chỉ 3 cấp cho kho lấy hàng.'));
      return;
    }
    if (!provinceV2Id) {
      setError(noProvinceMessage);
      return;
    }
    if (!wardV2Id) {
      setError(tr('Chọn phường / xã ở địa chỉ mới cho kho lấy hàng.'));
      return;
    }
    const fields = {
      name: name.trim(),
      mobile: mobile.trim(),
      address: address.trim(),
      provinceId: provinceV2Id,
      wardId: wardV2Id,
      cityIdV1: locationV1.provinceId,
      districtIdV1: Number(locationV1.districtId),
      wardIdV1: locationV1.wardId,
      isDefault: makeDefault,
      ...(location ? { latitude: location.point.latitude, longitude: location.point.longitude } : {}),
    };
    setSaving(true);
    setError(null);
    try {
      if (initial) {
        const replaced = await replaceSenderAddress(Number(initial.id), fields);
        if (!replaced.ok) {
          setError(replaced.message);
          return;
        }
        if (replaced.failed > 0) {
          showNotification(tr('Đã lưu kho, còn {{count}} page chưa chuyển sang kho mới. Gắn lại ở mục Kho lấy hàng.', { count: replaced.failed }), 'warning');
        } else {
          showNotification(tr('Đã lưu kho'), 'success');
        }
        onSaved?.(replaced.address, false);
        return;
      }
      const res = await shipCall<{ address: SenderAddress; duplicate: boolean }>('addSenderAddress', { ...fields });
      if ('error' in res) {
        setError(res.error.message);
        return;
      }
      await loadSenderAddresses(true);
      const duplicate = !!res.data?.duplicate;
      showNotification(duplicate ? tr('Kho này đã có trong danh sách') : tr('Đã thêm kho'), 'success');
      onSaved?.(res.data?.address ?? null, duplicate);
    } catch {
      setError(editing ? tr('Không lưu được kho, thử lại sau') : tr('Không thêm được kho, thử lại sau'));
    } finally {
      setSaving(false);
    }
  };

  // Tells the parent whether the form holds typed data (editing: whether anything changed).
  const dirty = editing ? changed : !!(name.trim() || mobile.trim() || address.trim());
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const requiredMark = <span className="ml-0.5 text-destructive" aria-hidden="true">*</span>;

  return (
    <div className={cn('space-y-[1.375rem]', !embedded && cn('rounded-xl border border-border bg-background/60', compact ? 'p-3' : 'p-4'))}>
      {!embedded && (
        <p className="text-sm font-semibold text-foreground">{editing ? tr('Sửa kho lấy hàng') : tr('Thêm kho lấy hàng')}</p>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField label={tr('Tên kho')} htmlFor={`${fieldId}-name`} required className="min-w-0">
          <Input
            id={`${fieldId}-name`}
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder={tr('vd: Kho Cầu Giấy')}
            autoComplete="off"
          />
        </FormField>
        <FormField label={tr('Số điện thoại')} htmlFor={`${fieldId}-mobile`} required className="min-w-0">
          <Input
            id={`${fieldId}-mobile`}
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={mobile}
            onChange={e => setMobile(e.target.value)}
            placeholder={tr('SĐT người gửi')}
          />
        </FormField>
      </div>

      <FormField label={tr('Địa chỉ (số nhà, đường)')} htmlFor={`${fieldId}-address`} required>
        <Input
          id={`${fieldId}-address`}
          value={address}
          onChange={e => setAddress(e.target.value)}
          placeholder={tr('vd: 12 Trần Thái Tông')}
          autoComplete="off"
        />
      </FormField>

      {/* One 3-level block; the 2-level ids are derived from it, a hand-picked ward only when the match is not unique. */}
      <div className={compact ? 'space-y-2' : 'space-y-[1.375rem]'}>
        <AddressPicker version="v1" value={locationV1} required compact={compact} onChange={setLocationV1} disabled={saving} />
        {wardChoiceNeeded && (
          <div>
            <label className={addressLabelClass(compact)}>{tr('Phường / Xã (địa chỉ mới)')}{requiredMark}</label>
            <SearchSelect
              value={wardV2Id}
              items={wardsV2}
              onChange={setWardV2Id}
              placeholder={tr('Chọn phường / xã')}
              searchPlaceholder={tr('Tìm phường / xã')}
              disabled={saving}
              compact={compact}
            />
          </div>
        )}
        {locationV1 && !provinceV2Id && !resolving && (
          <p className="text-13 text-destructive" role="alert">{noProvinceMessage}</p>
        )}
      </div>

      <FormField
        label={tr('Vị trí kho trên bản đồ')}
        hint={tr('Không bắt buộc. Cần khi giao hoả tốc (tài xế đến lấy hàng).')}
      >
        <LocationField
          value={location}
          onChange={setLocation}
          query={[address.trim(), locationV1?.wardName, locationV1?.districtName, locationV1?.provinceName].filter(Boolean).join(', ') || undefined}
          pickerTitle={name.trim() ? tr('Vị trí kho {{name}}', { name: name.trim() }) : tr('Vị trí kho')}
          disabled={saving}
        />
      </FormField>

      {/* Nhanh only moves the default onto a new warehouse: an edited default warehouse stays the default. */}
      {!wasDefault && (
        <Checkbox checked={makeDefault} onCheckedChange={setMakeDefault} disabled={saving} label={tr('Đặt làm kho mặc định')} />
      )}

      {error && <p className="text-13 text-destructive" role="alert">{error}</p>}

      {/* Kit order: Huỷ (grey) on the left of the main button, the group aligned right. */}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/60 pt-4">
        {onCancel && (
          <Button variant="secondary" onClick={onCancel} disabled={saving}>
            {tr('Huỷ')}
          </Button>
        )}
        <Button onClick={submit} loading={saving} disabled={resolving}>
          {tr('Lưu kho')}
        </Button>
      </div>
    </div>
  );
}
