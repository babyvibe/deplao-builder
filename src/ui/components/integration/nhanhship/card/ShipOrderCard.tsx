/**
 * Ship Nhanh order card: drawn as its own row in the Deplao chat (never sent to the customer) and reused by the Trung tâm.
 * Buttons are always there ("Gửi cho khách", "Chi tiết", "Huỷ đơn"); Huỷ needs the integration module permission.
 */
import React, { useState } from 'react';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/app/appStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import { pageNoticeName } from '../center/display';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { shipCall, type ShipCallError } from '@/lib/integrations/nhanhship/api';
import { formatVnd } from '@/lib/integrations/nhanhship/format';
import { shipGroupColorClass, shipGroupLabel } from '@/lib/integrations/nhanhship/statusDisplay';
import { isFinalGroup } from '../../../../../shared/integrations/nhanhship/status';
import { feesTotal } from '../../../../../shared/integrations/nhanhship/rate';
import { buildShipNotice } from '../../../../../shared/integrations/nhanhship/notice';
import type { NhanhShipPage, ShipOrderView } from '../../../../../shared/integrations/nhanhship/types';
import { appLocale, tr } from '../../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { showConfirm } from '@/components/common/ConfirmDialog';

export interface ShipOrderCardProps {
  order: ShipOrderView;
  /** Settings of the order's page (customer message templates). */
  page?: NhanhShipPage | null;
  /** Customer name of the conversation, when the order has none. */
  customerName?: string | null;
  compact?: boolean;
  className?: string;
  onChanged?: (order: ShipOrderView) => void;
}

function notifiedTime(at: number): string {
  try {
    return new Intl.DateTimeFormat(appLocale(), { hour: '2-digit', minute: '2-digit' }).format(new Date(at));
  } catch {
    return '';
  }
}

export default function ShipOrderCard({ order, page, customerName, compact, className, onChanged }: ShipOrderCardProps) {
  const showNotification = useAppStore(s => s.showNotification);
  const accounts = useAccountStore(s => s.accounts);
  const canManage = useEmployeeStore(s => s.hasPermission('integration'));
  const carriers = useNhanhShipStore(s => s.carriers);
  const upsertOrders = useNhanhShipStore(s => s.upsertOrders);
  const [busy, setBusy] = useState(false);

  const group = order.statusGroup || 'unknown';
  const carrier = carriers.find((item) => item.carrierId === order.carrierId) || null;
  const carrierName = carrier?.name || order.carrierCode || tr('Hãng vận chuyển');
  const serviceName = carrier?.services?.find((item) => item.serviceId === order.serviceId)?.name || '';
  const total = feesTotal(order.fees);
  const receiver = order.local?.receiver || null;
  const name = order.local?.customerName || receiver?.name || customerName || '';
  const final = isFinalGroup(group);
  const notified = order.local?.notified?.[group] || null;

  const applyResult = (next: ShipOrderView | undefined | null) => {
    if (!next) return;
    upsertOrders([next]);
    onChanged?.(next);
  };

  const sendToCustomer = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const text = buildShipNotice({ order, notifyCustomer: page?.notifyCustomer, customerName: name, carrierName, pageName: pageNoticeName(accounts, order.accountId) });
      window.dispatchEvent(new CustomEvent('composer:insertText', { detail: { text } }));
      const res = await shipCall<{ order: ShipOrderView }>('markNotified', {
        appOrderId: order.appOrderId,
        group,
        by: 'manual',
      });
      if (!res.ok) {
        showNotification((res as { ok: false; error: ShipCallError }).error.message, 'error');
        return;
      }
      applyResult(res.data?.order);
    } finally {
      setBusy(false);
    }
  };

  const openCenter = () => {
    window.dispatchEvent(new CustomEvent('nhanhship:openCenter', {
      detail: { section: 'orders', appOrderId: order.appOrderId, orderCode: order.orderCode || undefined },
    }));
  };

  const cancelOrDelete = async () => {
    if (busy || !canManage) return;
    const isDraft = group === 'draft';
    const question = isDraft
      ? tr('Xoá nháp đơn {{code}}?', { code: order.orderCode || '' })
      : tr('Huỷ đơn {{code}} với hãng vận chuyển?', { code: order.orderCode || '' });
    const confirmed = await showConfirm({
      title: question,
      confirmText: isDraft ? tr('Xoá') : tr('Huỷ đơn'),
      // "Huỷ" next to "Huỷ đơn" reads like two ways to cancel the order.
      ...(isDraft ? {} : { cancelText: tr('Giữ đơn') }),
      variant: 'danger',
    });
    if (!confirmed) return;
    if (!order.orderCode) {
      showNotification(tr('Đơn chưa có mã trên hãng, chưa huỷ được'), 'error');
      return;
    }
    setBusy(true);
    try {
      const res = isDraft
        ? await shipCall<{ order: ShipOrderView }>('deleteOrder', { orderCode: order.orderCode })
        : await shipCall<{ order: ShipOrderView }>('cancelOrder', { orderCode: order.orderCode });
      if (!res.ok) {
        const errorInfo = (res as { ok: false; error: ShipCallError }).error;
        showNotification(errorInfo.message, 'error');
        // Another machine already sent this draft to the carrier: read the new state so the card offers Huỷ đơn.
        if (isDraft && errorInfo.code === 'ERR_ORDER_ALREADY_SENT_CARRIER') {
          const refreshed = await shipCall<{ order: ShipOrderView }>('getOrder', { orderCode: order.orderCode });
          if (refreshed.ok) applyResult((refreshed as { ok: true; data: { order: ShipOrderView } }).data?.order);
        }
        return;
      }
      applyResult(res.data?.order);
      showNotification(isDraft ? tr('Đã xoá nháp') : tr('Đã huỷ đơn'), 'success');
    } finally {
      setBusy(false);
    }
  };

  const showCancel = canManage && !final && !(group === 'creating' && !order.orderCode);

  return (
    <div className={cn('w-full max-w-md rounded-xl border border-border/70 bg-card px-3 py-2.5 shadow-sm', compact && 'max-w-full', className)}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-foreground">
            {order.orderCode ? trx('Vận đơn {{code}}', { code: order.orderCode }) : tr('Đang tạo…')}
          </p>
          <p className="truncate text-11 text-muted-foreground">
            {carrierName}{serviceName ? ` · ${serviceName}` : ''}
          </p>
        </div>
        <span className={cn('flex-shrink-0 rounded-full px-2 py-0.5 text-10 font-medium', shipGroupColorClass(group))}>
          {shipGroupLabel(group)}
        </span>
      </div>

      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-11">
        <span className="text-muted-foreground">{trx('Phí {{fee}}', { fee: formatVnd(total) })}</span>
        <span className="text-muted-foreground">{trx('COD {{fee}}', { fee: formatVnd(order.codAmount) })}</span>
        {name ? <span className="truncate text-muted-foreground">{name}</span> : null}
      </div>

      <div className="mt-2 flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void sendToCustomer()}
          className="rounded-lg bg-blue-600 px-2.5 py-1 text-11 font-medium text-white transition-colors hover:bg-blue-500 disabled:opacity-60 press"
        >
          {tr('Gửi cho khách')}
        </button>
        <button
          type="button"
          onClick={openCenter}
          className="rounded-lg border border-input bg-muted px-2.5 py-1 text-11 font-medium text-foreground transition-colors hover:bg-accent press"
        >
          {tr('Chi tiết')}
        </button>
        {showCancel && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void cancelOrDelete()}
            className="rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-11 font-medium text-red-500 transition-colors hover:bg-red-500/20 disabled:opacity-60 press"
          >
            {group === 'draft' ? tr('Xoá nháp') : tr('Huỷ đơn')}
          </button>
        )}
      </div>

      <p className="mt-1.5 text-10 text-muted-foreground">
        {notified?.error ? (
          <span className="text-red-500">{tr('Tự gửi lỗi')}: {notified.error}</span>
        ) : notified ? (
          notified.by === 'auto'
            ? trx('Đã tự gửi lúc {{time}}', { time: notifiedTime(notified.at) })
            : trx('Đã báo khách lúc {{time}}', { time: notifiedTime(notified.at) })
        ) : (
          tr('Chưa báo khách')
        )}
      </p>
    </div>
  );
}
