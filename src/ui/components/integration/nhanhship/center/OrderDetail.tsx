/**
 * Chi tiết vận đơn opened right under its row (no dialog): the status milestones, the reason the carrier reported and the
 * actions of the group. Draft → Sửa (same form, edit mode) / Gửi hãng / Xoá; sent → Huỷ / Khiếu nại; an order with a
 * conversation also gets Nhắn khách; every order gets "Mở trên Nhanh".
 */
import React, { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import ipc from '@/lib/ipc';
import { Button } from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import { showConfirm } from '@/components/common/ConfirmDialog';
import { useAppStore } from '@/store/app/appStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { shipCall, type ShipCallError } from '@/lib/integrations/nhanhship/api';
import { formatShipDate, formatVnd } from '@/lib/integrations/nhanhship/format';
import { shipGroupLabel } from '@/lib/integrations/nhanhship/statusDisplay';
import { isFinalGroup } from '../../../../../shared/integrations/nhanhship/status';
import { feesTotal } from '../../../../../shared/integrations/nhanhship/rate';
import { NHANH_SHIP_WEB } from '../../../../../shared/integrations/nhanhship/constants';
import { buildShipNotice } from '../../../../../shared/integrations/nhanhship/notice';
import type { NhanhShipPage, ShipOrderView } from '../../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../../shared/i18n';
import { ExternalLinkIcon, SendIcon } from '@/components/common/icons';
import OrderForm from '../create/OrderForm';
import { SHIP_CENTER_CLOSE_EVENT } from './centerTypes';
import { StatusBadge } from './centerUi';
import { pageNoticeName } from './display';

export interface OrderDetailProps {
  order: ShipOrderView;
  page: NhanhShipPage | null;
  /** The integration module permission: Sửa / Gửi / Xoá / Huỷ need it. */
  canManage: boolean;
  /** Only passed when the Tickets section exists in this build. */
  onOpenTickets?: (orderCode: string) => void;
  onChanged: (order: ShipOrderView) => void;
}

const dangerGhost = 'text-destructive hover:bg-destructive/10 hover:text-destructive';

export default function OrderDetail({ order, page, canManage, onOpenTickets, onChanged }: OrderDetailProps) {
  const showNotification = useAppStore((s) => s.showNotification);
  const accounts = useAccountStore((s) => s.accounts);
  const carriers = useNhanhShipStore((s) => s.carriers);
  const upsertOrders = useNhanhShipStore((s) => s.upsertOrders);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const refreshedRef = useRef('');

  const group = order.statusGroup || 'unknown';
  const final = isFinalGroup(group);
  const isDraft = group === 'draft' || group === 'creating';
  const carrier = carriers.find((item) => item.carrierId === order.carrierId) || null;
  const carrierName = carrier?.name || order.carrierCode || tr('Hãng vận chuyển');
  const serviceName = carrier?.services?.find((item) => item.serviceId === order.serviceId)?.name || '';
  const total = feesTotal(order.fees);
  const receiver = order.local?.receiver || null;
  const customerName = order.local?.customerName || receiver?.name || '';
  const threadId = order.local?.threadId || '';
  const history = [...(order.local?.history || [])].sort((a, b) => a.at - b.at);
  const reason = String(order.local?.lastReason || '').trim();

  // The row row may come from a wire message (fewer fields): read the full order once when the detail opens.
  useEffect(() => {
    if (!order.orderCode || refreshedRef.current === order.orderCode) return;
    refreshedRef.current = order.orderCode;
    void shipCall<{ order: ShipOrderView }>('getOrder', { orderCode: order.orderCode }).then((res) => {
      if (res.ok && res.data?.order) {
        upsertOrders([res.data.order]);
        onChanged(res.data.order);
      }
    });
  }, [order.orderCode, onChanged, upsertOrders]);

  const apply = (next: ShipOrderView | undefined | null) => {
    if (!next) return;
    upsertOrders([next]);
    onChanged(next);
  };

  const reportError = (error: ShipCallError) => {
    showNotification(error.message, 'error');
    if (error.code === 'ERR_ORDER_ALREADY_SENT_CARRIER' && order.orderCode) {
      void shipCall<{ order: ShipOrderView }>('getOrder', { orderCode: order.orderCode }).then((res) => {
        if (res.ok) apply((res as { ok: true; data: { order: ShipOrderView } }).data?.order);
      });
    }
  };

  const sendToCarrier = async () => {
    if (busy || !canManage || !order.orderCode) return;
    setBusy(true);
    try {
      const res = await shipCall<{ order: ShipOrderView }>('sendOrder', { orderCode: order.orderCode });
      if (!res.ok) { reportError((res as { ok: false; error: ShipCallError }).error); return; }
      apply(res.data?.order);
      showNotification(tr('Đã gửi đơn cho hãng vận chuyển'), 'success');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (busy || !canManage || !order.orderCode) return;
    const confirmed = await showConfirm({
      title: tr('Xoá nháp đơn {{code}}?', { code: order.orderCode }),
      confirmText: tr('Xoá'),
      variant: 'danger',
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      const res = await shipCall<{ order: ShipOrderView }>('deleteOrder', { orderCode: order.orderCode });
      if (!res.ok) { reportError((res as { ok: false; error: ShipCallError }).error); return; }
      apply(res.data?.order);
      showNotification(tr('Đã xoá nháp'), 'success');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (busy || !canManage || !order.orderCode) return;
    const confirmed = await showConfirm({
      title: tr('Huỷ đơn {{code}} với hãng vận chuyển?', { code: order.orderCode }),
      confirmText: tr('Huỷ đơn'),
      cancelText: tr('Giữ đơn'),
      variant: 'danger',
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      const res = await shipCall<{ order: ShipOrderView }>('cancelOrder', { orderCode: order.orderCode });
      if (!res.ok) { reportError((res as { ok: false; error: ShipCallError }).error); return; }
      apply(res.data?.order);
      showNotification(tr('Đã huỷ đơn'), 'success');
    } finally {
      setBusy(false);
    }
  };

  /** Open the conversation like the in-app message card does, then leave the customer message in the composer. */
  const messageCustomer = async () => {
    if (!threadId) return;
    const text = buildShipNotice({ order, notifyCustomer: page?.notifyCustomer, customerName, carrierName, pageName: pageNoticeName(accounts, order.accountId) });
    window.dispatchEvent(new CustomEvent(SHIP_CENTER_CLOSE_EVENT));
    ipc.app?.openThread({
      zaloId: order.accountId,
      threadId,
      threadType: Number(order.local?.threadType || 0) === 1 ? 1 : 0,
    });
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('composer:insertText', { detail: { text } }));
    }, 400);
    const res = await shipCall<{ order: ShipOrderView }>('markNotified', {
      appOrderId: order.appOrderId,
      group,
      by: 'manual',
    });
    if (res.ok) apply(res.data?.order);
  };

  const canSend = canManage && isDraft && !!order.orderCode;
  const canEdit = canSend && !editing;
  const canDelete = canSend;
  const canCancel = canManage && !isDraft && !final && !!order.orderCode;
  const canTicket = canManage && !final && !!onOpenTickets && !!order.orderCode && group !== 'draft' && group !== 'creating';

  const rows: Array<[string, React.ReactNode, string?]> = [
    [tr('Người nhận'), customerName || tr('Không có trong máy này')],
    [tr('SĐT'), receiver?.mobile || '-'],
    [tr('Địa chỉ'), receiver?.address || '-', receiver?.address || ''],
    [tr('Sản phẩm'), order.local?.productDetails || '-', order.local?.productDetails || ''],
    [tr('COD'), formatVnd(order.codAmount)],
    [tr('Phí'), formatVnd(total)],
    [tr('Ngày tạo'), order.createdAt ? formatShipDate(order.createdAt) : '-'],
  ];

  return (
    <div className="border-t border-border bg-muted/30 px-4 py-4">
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge group={group} />
            <span className="text-sm font-semibold text-foreground">{order.orderCode || tr('Đang tạo…')}</span>
            {order.statusName ? <span className="text-xs text-muted-foreground">{order.statusName}</span> : null}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {carrierName}{serviceName ? ` · ${serviceName}` : ''}{order.carrierCode ? ` · ${order.carrierCode}` : ''}
          </p>

          <dl className="mt-3 grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
            {rows.map(([label, value, title]) => (
              <React.Fragment key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="truncate text-foreground" title={title || undefined}>{value}</dd>
              </React.Fragment>
            ))}
          </dl>

          {reason ? (
            <Notice tone="warning" className="mt-3">
              {tr('Hãng báo: {{reason}}', { reason })}
            </Notice>
          ) : null}

          <div className="mt-3 flex flex-wrap gap-2">
            {canSend ? (
              <Button size="sm" disabled={busy} leftIcon={<SendIcon className="h-4 w-4" />} onClick={() => void sendToCarrier()}>
                {tr('Gửi hãng')}
              </Button>
            ) : null}
            {canEdit ? (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>{tr('Sửa')}</Button>
            ) : null}
            {canTicket ? (
              <Button variant="outline" size="sm" onClick={() => onOpenTickets!(order.orderCode!)}>{tr('Khiếu nại')}</Button>
            ) : null}
            {threadId ? (
              <Button variant="outline" size="sm" onClick={() => void messageCustomer()}>{tr('Nhắn khách')}</Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              rightIcon={<ExternalLinkIcon className="h-3.5 w-3.5" />}
              onClick={() => ipc.shell?.openExternal(NHANH_SHIP_WEB)}
              title={tr('Mở trên Nhanh để xem phiếu in và đối soát')}
            >
              {tr('Mở trên Nhanh')}
            </Button>
            {canDelete || canCancel ? (
              <div className="ml-auto flex flex-wrap gap-2">
                {canDelete ? (
                  <Button variant="ghost" size="sm" disabled={busy} className={dangerGhost} onClick={() => void remove()}>
                    {tr('Xoá')}
                  </Button>
                ) : null}
                {canCancel ? (
                  <Button variant="ghost" size="sm" disabled={busy} className={dangerGhost} onClick={() => void cancel()}>
                    {tr('Huỷ')}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        <div className="min-w-0">
          <p className="mb-2 text-xs font-semibold text-foreground">{tr('Mốc thời gian')}</p>
          {history.length ? (
            <ol className="space-y-2.5 border-l border-border pl-4">
              {history.map((entry, index) => (
                <li key={`${entry.at}-${index}`} className="relative">
                  <span
                    className={cn(
                      'absolute -left-[1.28rem] top-1 h-2 w-2 rounded-full',
                      index === history.length - 1 ? 'bg-primary' : 'bg-border-strong',
                    )}
                    aria-hidden="true"
                  />
                  <p className="text-xs font-medium text-foreground">{entry.statusName || shipGroupLabel(entry.statusGroup)}</p>
                  <p className="text-[0.6875rem] text-muted-foreground">{formatShipDate(entry.at)}</p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-xs text-muted-foreground">{tr('Chưa có cập nhật trạng thái trên máy này')}</p>
          )}
        </div>
      </div>

      {editing ? (
        <div className="mt-4 rounded-xl border border-border bg-card p-4">
          <OrderForm
            layout="card"
            accountId={order.accountId}
            draft={order}
            onCreated={(next) => { setEditing(false); apply(next); }}
            onCancel={() => setEditing(false)}
          />
        </div>
      ) : null}
    </div>
  );
}
