/**
 * Map location of a pickup warehouse (needed for hoả tốc). Nhanh has no "edit warehouse" call (editing on
 * ship.nhanh.vn makes a new id too), so saving replaces the warehouse with a copy that has the location: the pages
 * move onto it and the old one is hidden (`replaceSenderAddress`). Boss machine only.
 */
import React, { useEffect, useState } from 'react';
import { useAppStore } from '@/store/app/appStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { warehousePoint } from '../../../../../shared/integrations/nhanhship/instant';
import { samePoint } from '../../../../../shared/maps/googleMapsLink';
import type { SenderAddress } from '../../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../../shared/i18n';
import {
  Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField,
} from '@/components/ui';
import LocationField, { type LocationValue } from './LocationField';

export interface WarehouseLocationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  warehouse: SenderAddress | null;
  /** The warehouse that now carries the location (a new id), after the list and the pages were updated. */
  onSaved?: (address: SenderAddress) => void;
}

const ADDRESS_IDS = ['cityIdV1', 'districtIdV1', 'wardIdV1', 'provinceId', 'wardId'] as const;

/** Street line plus whatever area names the list sent (the picker searches it). */
function warehouseQuery(address: SenderAddress): string {
  const parts = [address.address, address.wardName, address.districtName, address.provinceName, address.cityName]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean);
  return Array.from(new Set(parts)).join(', ');
}

export default function WarehouseLocationDialog({ open, onOpenChange, warehouse, onSaved }: WarehouseLocationDialogProps) {
  const replaceSenderAddress = useNhanhShipStore((s) => s.replaceSenderAddress);
  const showNotification = useAppStore((s) => s.showNotification);
  const [location, setLocation] = useState<LocationValue | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const savedPoint = warehousePoint(warehouse);

  // Each opening starts from the warehouse's own location.
  useEffect(() => {
    if (!open) return;
    setLocation(savedPoint ? { point: savedPoint, source: 'saved' } : null);
    setError(null);
    // savedPoint follows warehouse
  }, [open, warehouse?.id]);

  const save = async () => {
    if (!warehouse || saving) return;
    if (!location) {
      setError(tr('Chọn vị trí của kho trên bản đồ hoặc dán link Google Maps.'));
      return;
    }
    if (samePoint(location.point, savedPoint)) {
      onOpenChange(false);
      return;
    }
    if (ADDRESS_IDS.some((key) => !(Number(warehouse[key]) > 0))) {
      setError(tr('Kho này thiếu mã địa chỉ nên chưa sao chép được. Thêm kho mới kèm vị trí ở mục Kho lấy hàng.'));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await replaceSenderAddress(warehouse.id, {
        name: warehouse.name,
        mobile: warehouse.mobile,
        address: warehouse.address,
        provinceId: Number(warehouse.provinceId),
        wardId: Number(warehouse.wardId),
        cityIdV1: Number(warehouse.cityIdV1),
        districtIdV1: Number(warehouse.districtIdV1),
        wardIdV1: Number(warehouse.wardIdV1),
        latitude: location.point.latitude,
        longitude: location.point.longitude,
        isDefault: !!Number(warehouse.isDefault),
      });
      if (!res.ok) {
        setError(res.message);
        return;
      }
      if (res.failed) {
        showNotification(tr('Đã lưu vị trí kho, còn {{count}} page chưa chuyển sang kho mới. Gắn lại ở mục Kho lấy hàng.', { count: res.failed }), 'warning');
      } else {
        showNotification(tr('Đã lưu vị trí kho'), 'success');
      }
      if (res.address) onSaved?.(res.address);
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  const dirty = !!location && !samePoint(location.point, savedPoint);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }} size="md" dirty={dirty}>
      <DialogHeader>
        <div className="min-w-0">
          <DialogTitle>{tr('Vị trí kho trên bản đồ')}</DialogTitle>
          <DialogDescription>{tr('Hoả tốc cần vị trí kho để tài xế đến lấy hàng.')}</DialogDescription>
        </div>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        {warehouse ? (
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="truncate text-sm font-medium text-foreground">{warehouse.name}</p>
            <p className="text-13 text-muted-foreground">
              {[warehouse.mobile, warehouse.address].filter(Boolean).join(' · ')}
            </p>
          </div>
        ) : null}
        <FormField label={tr('Vị trí kho')} error={error}>
          <LocationField
            value={location}
            onChange={(next) => {
              setLocation(next);
              setError(null);
            }}
            query={warehouse ? warehouseQuery(warehouse) : undefined}
            pickerTitle={warehouse ? tr('Vị trí kho {{name}}', { name: warehouse.name }) : undefined}
            disabled={saving}
          />
        </FormField>
        <p className="text-13 text-muted-foreground">
          {tr('Ship Nhanh không cho sửa kho có sẵn: app tạo kho mới có vị trí, chuyển page sang và ẩn kho cũ.')}
        </p>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={saving}>{tr('Huỷ')}</Button>
        <Button onClick={() => void save()} loading={saving}>{tr('Lưu vị trí')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
