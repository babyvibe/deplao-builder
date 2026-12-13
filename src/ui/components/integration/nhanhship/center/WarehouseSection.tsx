/**
 * Trung tâm Ship Nhanh → Kho lấy hàng: one card per pickup warehouse, the pages that use it, and the shop's way to
 * create, view, edit a warehouse and attach a page to it. A page has exactly one warehouse (`defaultSenderAddressId`);
 * one warehouse serves many pages.
 * Nhanh can only list and add warehouses: an edit (form or map location) adds a new warehouse that replaces the old
 * one and takes over its pages; the old one stays active on Nhanh, so it is hidden here (see shared warehouses.ts).
 * Employee machine: read only.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useAppStore } from '@/store/app/appStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { shipCall, type ShipCallError } from '@/lib/integrations/nhanhship/api';
import { openExternalLink } from '@/lib/chat/links/externalLink';
import { useShipWarehouses } from '@/hooks/integrations/useShipWarehouses';
import { useWarehouseAreas, warehouseAddressLine } from '@/hooks/integrations/useWarehouseAreas';
import type { NhanhShipPage, SenderAddress } from '../../../../../shared/integrations/nhanhship/types';
import { NHANH_SHIP_WEB } from '../../../../../shared/integrations/nhanhship/constants';
import { tr } from '../../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import {
  Button, Card, Dialog, DialogBody, DialogClose, DialogDescription, DialogHeader, DialogTitle, EmptyState,
} from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import { EditIcon, LightningIcon, MapPinIcon, PhoneIcon, PlusIcon, StoreIcon } from '@/components/common/icons';
import { warehousePoint } from '../../../../../shared/integrations/nhanhship/instant';
import { formatPoint } from '../../../../../shared/maps/googleMapsLink';
import SenderAddressForm from '../connect/SenderAddressForm';
import WarehouseLocationDialog from '../common/WarehouseLocationDialog';
import WarehouseDetailsDialog from './WarehouseDetailsDialog';
import { PageLabel, SectionToolbar, ToneBadge } from './centerUi';
import type { ShipCenterSectionProps } from './centerTypes';

export default function WarehouseSection(_props: ShipCenterSectionProps) {
  const state = useNhanhShipStore((s) => s.state);
  const loadSenderAddresses = useNhanhShipStore((s) => s.loadSenderAddresses);
  const refresh = useNhanhShipStore((s) => s.refresh);
  const showNotification = useAppStore((s) => s.showNotification);
  const { all: allWarehouses, visible: warehouses, hidden } = useShipWarehouses();
  const areas = useWarehouseAreas(warehouses);

  const isBoss = state?.isBossMachine !== false;
  const [adding, setAdding] = useState(false);
  const [addDirty, setAddDirty] = useState(false);
  /** Warehouse open in the edit form (a new warehouse replaces it on save). */
  const [editing, setEditing] = useState<SenderAddress | null>(null);
  const [editDirty, setEditDirty] = useState(false);
  /** Warehouse shown in "Chi tiết kho". */
  const [viewing, setViewing] = useState<SenderAddress | null>(null);
  const [assignFor, setAssignFor] = useState<number | null>(null);
  const [busyPageId, setBusyPageId] = useState<string | null>(null);
  const [error, setError] = useState<{ warehouseId: number; message: string } | null>(null);
  /** Warehouse whose map location is being set (hoả tốc). */
  const [locating, setLocating] = useState<SenderAddress | null>(null);

  useEffect(() => {
    void loadSenderAddresses(true);
  }, [loadSenderAddresses]);

  const pages = state?.pages || [];

  const pagesByWarehouse = useMemo(() => {
    const map = new Map<number, NhanhShipPage[]>();
    for (const page of pages) {
      if (page.defaultSenderAddressId == null) continue;
      const list = map.get(page.defaultSenderAddressId) || [];
      list.push(page);
      map.set(page.defaultSenderAddressId, list);
    }
    return map;
  }, [pages]);

  const unassignedPages = useMemo(
    () => pages.filter((page) => page.defaultSenderAddressId == null),
    [pages],
  );

  // Names by id over every warehouse: a page may still point at a replaced one.
  const warehouseName = (id: number): string =>
    allWarehouses.find((item) => item.id === id)?.name || tr('Kho #{{id}}', { id });

  const assign = async (address: SenderAddress, page: NhanhShipPage) => {
    if (busyPageId) return;
    setBusyPageId(page.pageId);
    setError(null);
    try {
      const res = await shipCall('updatePage', { pageId: page.pageId, defaultSenderAddressId: address.id });
      if (!res.ok) {
        const errorInfo = (res as { ok: false; error: ShipCallError }).error;
        setError({ warehouseId: address.id, message: errorInfo?.message || tr('Không gắn được page vào kho') });
        return;
      }
      await refresh();
      showNotification(tr('Đã gắn page vào kho'), 'success');
    } finally {
      setBusyPageId(null);
    }
  };

  // Details → edit / location: one dialog at a time.
  const openEdit = (address: SenderAddress) => {
    setViewing(null);
    setEditDirty(false);
    setEditing(address);
  };
  const openLocate = (address: SenderAddress) => {
    setViewing(null);
    setLocating(address);
  };

  if (!state) return null;

  const addButton = isBoss ? (
    <Button size="sm" leftIcon={<PlusIcon className="h-4 w-4" />} onClick={() => setAdding(true)}>
      {tr('Thêm kho…')}
    </Button>
  ) : null;

  return (
    <div className="space-y-4">
      <SectionToolbar
        className="mb-0"
        title={tr('Kho lấy hàng')}
        description={tr('Mỗi page lấy hàng ở một kho')}
        actions={addButton}
      />

      {!isBoss && <Notice tone="info">{tr('Chỉ máy chủ shop thêm, sửa kho và gắn page được.')}</Notice>}

      {unassignedPages.length > 0 && (
        <Notice tone="warning" title={tr('{{count}} page chưa gán kho', { count: unassignedPages.length })}>
          <div className="flex flex-wrap gap-1.5">
            {unassignedPages.map((page) => (
              <span key={page.pageId} className="max-w-[16rem] rounded-full bg-background px-2 py-0.5">
                <PageLabel accountId={page.accountId} />
              </span>
            ))}
          </div>
          {isBoss && <p className="text-muted-foreground">{tr('Bấm Gắn page ở một kho')}</p>}
        </Notice>
      )}

      {isBoss && (
        <Dialog open={adding} onOpenChange={setAdding} size="md" dirty={addDirty}>
          <DialogHeader>
            <div className="min-w-0">
              <DialogTitle>{tr('Thêm kho')}</DialogTitle>
            </div>
            <DialogClose />
          </DialogHeader>
          <DialogBody>
            <SenderAddressForm
              embedded
              onDirtyChange={setAddDirty}
              onCancel={() => setAdding(false)}
              onSaved={() => setAdding(false)}
            />
          </DialogBody>
        </Dialog>
      )}

      {isBoss && (
        <Dialog open={!!editing} onOpenChange={(open) => { if (!open) setEditing(null); }} size="md" dirty={editDirty}>
          <DialogHeader>
            <div className="min-w-0">
              <DialogTitle>{tr('Sửa kho')}</DialogTitle>
              <DialogDescription>
                {tr('Ship Nhanh không cho sửa kho có sẵn: khi lưu, app tạo kho mới thay kho này và chuyển page sang.')}
              </DialogDescription>
            </div>
            <DialogClose />
          </DialogHeader>
          <DialogBody>
            {editing ? (
              <SenderAddressForm
                key={editing.id}
                embedded
                initial={editing}
                onDirtyChange={setEditDirty}
                onCancel={() => setEditing(null)}
                onSaved={() => setEditing(null)}
              />
            ) : null}
          </DialogBody>
        </Dialog>
      )}

      {isBoss ? (
        <WarehouseLocationDialog
          open={!!locating}
          onOpenChange={(open) => { if (!open) setLocating(null); }}
          warehouse={locating}
        />
      ) : null}

      <WarehouseDetailsDialog
        warehouse={viewing}
        pages={viewing ? pagesByWarehouse.get(viewing.id) || [] : []}
        canEdit={isBoss}
        onClose={() => setViewing(null)}
        onEdit={openEdit}
        onLocate={openLocate}
      />

      {warehouses.length === 0 ? (
        <Card>
          <EmptyState
            icon={<StoreIcon className="h-6 w-6" />}
            title={tr('Chưa có kho nào')}
            description={tr('Thêm kho để hãng biết nơi lấy hàng')}
            action={!adding ? addButton : undefined}
          />
        </Card>
      ) : (
        <div className="grid items-start gap-4 md:grid-cols-2">
          {warehouses.map((address) => {
            const warehousePages = pagesByWarehouse.get(address.id) || [];
            const addressLine = warehouseAddressLine(address, areas.get(address.id)?.v1);
            return (
              <Card key={address.id}>
                <div className="flex flex-wrap items-start gap-x-3 gap-y-2 p-4">
                  <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <StoreIcon className="h-4 w-4" />
                  </span>
                  <div className="min-w-[10rem] flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className="min-w-0 truncate rounded-sm text-left text-sm font-semibold text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        title={tr('Xem chi tiết kho')}
                        onClick={() => setViewing(address)}
                      >
                        {address.name}
                      </button>
                      {Number(address.isDefault) ? <ToneBadge tone="primary">{tr('Kho mặc định')}</ToneBadge> : null}
                      {address.replacedBy ? <ToneBadge tone="warning">{tr('Kho cũ')}</ToneBadge> : null}
                    </div>
                    {address.mobile ? (
                      <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                        <PhoneIcon className="h-3.5 w-3.5 flex-shrink-0" />
                        <span className="truncate">{address.mobile}</span>
                      </p>
                    ) : null}
                    {addressLine ? (
                      <p className="mt-1 flex items-start gap-1.5 text-xs text-muted-foreground">
                        <MapPinIcon className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
                        <span className="min-w-0">{addressLine}</span>
                      </p>
                    ) : null}
                    {(() => {
                      // Hoả tốc needs the warehouse on the map (the driver comes to it).
                      const point = warehousePoint(address);
                      return (
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                          <LightningIcon className={point ? 'size-3.5 shrink-0 text-warning' : 'size-3.5 shrink-0 text-muted-foreground'} />
                          {point ? (
                            <span className="tabular-nums text-muted-foreground">{tr('Có vị trí · {{point}}', { point: formatPoint(point, 5) })}</span>
                          ) : (
                            <span className="text-muted-foreground">{tr('Chưa có vị trí, chưa giao hoả tốc được')}</span>
                          )}
                          {isBoss ? (
                            <Button variant="link" size="sm" className="text-xs" onClick={() => setLocating(address)}>
                              {point ? tr('Sửa vị trí…') : tr('Thêm vị trí…')}
                            </Button>
                          ) : null}
                        </div>
                      );
                    })()}
                    {address.replacedBy ? (
                      <p className="mt-1.5 text-xs text-muted-foreground">
                        {tr('Đã có kho mới thay kho này. Gắn page sang kho mới thì kho này tự ẩn.')}
                      </p>
                    ) : null}
                  </div>
                  {isBoss && (
                    <div className="flex flex-shrink-0 flex-wrap items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        leftIcon={<EditIcon className="size-3.5" />}
                        onClick={() => openEdit(address)}
                      >
                        {tr('Sửa')}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setAssignFor((current) => (current === address.id ? null : address.id))}
                        disabled={!!busyPageId}
                      >
                        {tr('Gắn page')}
                      </Button>
                    </div>
                  )}
                </div>

                <div className="border-t border-border p-4">
                  <p className="text-xs font-medium text-muted-foreground">
                    {trx('Page dùng kho này (<0>{{count}}</0>)', {
                      0: <span className="text-foreground" />,
                      count: warehousePages.length,
                    })}
                  </p>

                  {warehousePages.length === 0 ? (
                    <p className="mt-2 text-xs text-muted-foreground">{tr('Chưa có page nào dùng kho này.')}</p>
                  ) : (
                    <div className="mt-2 space-y-1.5">
                      {warehousePages.map((page) => (
                        <div key={page.pageId} className="rounded-lg bg-muted/40 px-3 py-2">
                          <PageLabel accountId={page.accountId} channel={page.channel} />
                        </div>
                      ))}
                    </div>
                  )}

                  {isBoss && assignFor === address.id && (
                    <div className="mt-3 rounded-lg border border-border">
                      <p className="border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
                        {tr('Chọn page để gắn vào kho này')}
                      </p>
                      <div className="max-h-72 divide-y divide-border overflow-y-auto">
                        {pages.length === 0 ? (
                          <p className="px-3 py-3 text-xs text-muted-foreground">{tr('Chưa có page nào dùng Ship Nhanh.')}</p>
                        ) : pages.map((page) => {
                          const currentId = page.defaultSenderAddressId ?? null;
                          const isHere = currentId === address.id;
                          const busy = busyPageId === page.pageId;
                          return (
                            <div key={page.pageId} className="flex items-center justify-between gap-2 px-3 py-2">
                              <PageLabel
                                accountId={page.accountId}
                                className="flex-1"
                                sub={currentId != null
                                  ? tr('Kho hiện tại: {{name}}', { name: warehouseName(currentId) })
                                  : tr('Chưa gán kho')}
                              />
                              {isHere ? (
                                <span className="flex-shrink-0 text-xs text-muted-foreground">{tr('Đang dùng')}</span>
                              ) : (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  className="flex-shrink-0"
                                  onClick={() => void assign(address, page)}
                                  disabled={!!busyPageId}
                                  loading={busy}
                                >
                                  {busy ? tr('Đang gắn...') : currentId != null ? tr('Chuyển sang kho này') : tr('Gắn')}
                                </Button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {error?.warehouseId === address.id && (
                    <Notice tone="destructive" className="mt-3">{error.message}</Notice>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {hidden.length > 0 ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-13 text-muted-foreground">
          <span>{tr('Đã ẩn {{count}} kho cũ đã có kho mới thay (trên ship.nhanh.vn vẫn còn).', { count: hidden.length })}</span>
          <Button variant="link" size="sm" onClick={() => openExternalLink(NHANH_SHIP_WEB)}>
            {tr('Mở ship.nhanh.vn')}
          </Button>
        </p>
      ) : null}
    </div>
  );
}
