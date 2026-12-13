/**
 * "Chi tiết kho": one pickup warehouse in full (Ship Nhanh sends area ids only, the names come from the address
 * catalog), the pages that pick up there, and the ways to change it. Changing a warehouse makes a new one (Nhanh has
 * no edit call); the edit dialog says so.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { openExternalLink } from '@/lib/chat/links/externalLink';
import { useWarehouseAreas, warehouseAddressLine } from '@/hooks/integrations/useWarehouseAreas';
import { warehousePoint } from '../../../../../shared/integrations/nhanhship/instant';
import { formatPoint, googleMapsPointUrl } from '../../../../../shared/maps/googleMapsLink';
import type { NhanhShipPage, SenderAddress } from '../../../../../shared/integrations/nhanhship/types';
import { appLocale, tr } from '../../../../../shared/i18n';
import { Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui';
import { EditIcon, ExternalLinkIcon } from '@/components/common/icons';
import { PageLabel, ToneBadge } from './centerUi';

export interface WarehouseDetailsDialogProps {
  /** The warehouse shown; null closes the dialog. */
  warehouse: SenderAddress | null;
  /** Pages whose pickup warehouse this is. */
  pages: readonly NhanhShipPage[];
  /** Shop machine: "Sửa kho…" and the map location can be changed. */
  canEdit: boolean;
  onClose: () => void;
  onEdit: (warehouse: SenderAddress) => void;
  onLocate: (warehouse: SenderAddress) => void;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-13 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm text-foreground">{children}</dd>
    </>
  );
}

export default function WarehouseDetailsDialog({
  warehouse, pages, canEdit, onClose, onEdit, onLocate,
}: WarehouseDetailsDialogProps) {
  // The last warehouse stays drawn while the dialog plays its exit.
  const [shown, setShown] = useState<SenderAddress | null>(warehouse);
  useEffect(() => {
    if (warehouse) setShown(warehouse);
  }, [warehouse]);

  const list = useMemo(() => (shown ? [shown] : []), [shown]);
  const areas = useWarehouseAreas(list, { v2: true }).get(Number(shown?.id));
  const point = warehousePoint(shown);

  return (
    <Dialog open={!!warehouse} onOpenChange={(open) => { if (!open) onClose(); }} size="md">
      <DialogHeader>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <DialogTitle className="min-w-0 truncate">{shown?.name || tr('Chi tiết kho')}</DialogTitle>
          {Number(shown?.isDefault) ? <ToneBadge tone="primary">{tr('Kho mặc định')}</ToneBadge> : null}
        </div>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        {shown ? (
          <dl className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] items-baseline gap-x-4 gap-y-3">
            <Row label={tr('Số điện thoại')}>
              <span className="tabular-nums">{shown.mobile || '-'}</span>
            </Row>
            <Row label={tr('Địa chỉ')}>
              {warehouseAddressLine(shown, areas?.v1) || '-'}
            </Row>
            <Row label={tr('Địa chỉ mới')}>
              {areas ? (areas.v2.length ? areas.v2.join(', ') : '-') : <span className="text-muted-foreground">{tr('Đang tải…')}</span>}
            </Row>
            <Row label={tr('Vị trí trên bản đồ')}>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {point ? (
                  <>
                    <span className="tabular-nums">{formatPoint(point, 5)}</span>
                    <Button
                      variant="link"
                      size="sm"
                      rightIcon={<ExternalLinkIcon className="size-3.5" />}
                      onClick={() => openExternalLink(googleMapsPointUrl(point, appLocale()))}
                    >
                      {tr('Xem bản đồ')}
                    </Button>
                  </>
                ) : (
                  <span className="text-muted-foreground">{tr('Chưa có, chưa giao hoả tốc được')}</span>
                )}
                {canEdit ? (
                  <Button variant="link" size="sm" onClick={() => onLocate(shown)}>
                    {point ? tr('Sửa vị trí…') : tr('Thêm vị trí…')}
                  </Button>
                ) : null}
              </span>
            </Row>
            <Row label={tr('Mã kho Ship Nhanh')}>
              <span className="tabular-nums">{shown.id}</span>
            </Row>
          </dl>
        ) : null}

        <section className="flex flex-col gap-2">
          <h3 className="text-13 font-medium text-muted-foreground">
            {tr('Page dùng kho này ({{count}})', { count: pages.length })}
          </h3>
          {pages.length === 0 ? (
            <p className="text-13 text-muted-foreground">{tr('Chưa có page nào dùng kho này.')}</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {pages.map((page) => (
                <div key={page.pageId} className="rounded-lg bg-muted/40 px-3 py-2">
                  <PageLabel accountId={page.accountId} channel={page.channel} />
                </div>
              ))}
            </div>
          )}
        </section>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>{tr('Đóng')}</Button>
        {canEdit && shown ? (
          <Button leftIcon={<EditIcon className="size-4" />} onClick={() => onEdit(shown)}>
            {tr('Sửa kho…')}
          </Button>
        ) : null}
      </DialogFooter>
    </Dialog>
  );
}
