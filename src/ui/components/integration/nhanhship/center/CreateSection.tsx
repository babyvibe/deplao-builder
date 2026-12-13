/**
 * Trung tâm Ship Nhanh → Tạo vận đơn: the same form as the chat quick panel, with a page picker (only pages attached
 * to Ship Nhanh; an employee sees the pages assigned to them) and a customer picker.
 * Picking a customer attaches the conversation and adds the order card; leaving it empty creates an order with no
 * conversation. Only the shop can attach pages, that lives in the Settings section.
 */
import React, { useEffect, useState } from 'react';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import type { ShipOrderView } from '../../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../../shared/i18n';
import { Button, Card, CardContent, CardHeader, CardTitle, EmptyState, FormField } from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import { PackageIcon } from '@/components/common/icons';
import OrderForm from '../create/OrderForm';
import MoneyNote from '../common/MoneyNote';
import type { ShipCenterSectionProps } from './centerTypes';
import { SectionToolbar, ShipPageSelect } from './centerUi';

export default function CreateSection({ ctx }: ShipCenterSectionProps) {
  const pages = useNhanhShipStore((s) => s.state?.pages);
  const pageList = pages || [];
  const isBoss = useNhanhShipStore((s) => s.state?.isBossMachine !== false);

  const [accountId, setAccountId] = useState('');
  const [created, setCreated] = useState<ShipOrderView | null>(null);

  // The page filter at the top of the center selects the page here too.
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
      return pageList.length === 1 ? pageList[0].accountId : '';
    });
  }, [ctx.pageId, pageList]);

  const toolbar = (
    <SectionToolbar
      title={tr('Tạo vận đơn không qua hội thoại')}
      description={tr('Đơn cho khách đang chat nên tạo trong hội thoại để có thẻ đơn')}
    />
  );

  if (!pageList.length) {
    return (
      <div>
        {toolbar}
        <Card>
          <EmptyState
            icon={<PackageIcon className="h-5 w-5" />}
            title={tr('Chưa có page nào dùng Ship Nhanh')}
            description={isBoss
              ? tr('Gắn page trong mục Cài đặt của Trung tâm, sau đó quay lại tạo đơn.')
              : tr('Nhờ chủ shop gắn page của bạn vào Ship Nhanh.')}
            action={(
              <Button size="sm" onClick={() => ctx.openSection('settings')}>{tr('Gắn page')}</Button>
            )}
          />
        </Card>
      </div>
    );
  }

  const steps = [
    tr('Chọn page'),
    tr('Điền người nhận, gói hàng'),
    tr('So cước, chọn hãng'),
    tr('Tạo vận đơn'),
  ];

  return (
    <div>
      {toolbar}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <Card className="p-4">
          <FormField label={tr('Page tạo đơn')} hint={tr('Page quyết định kho lấy hàng của đơn')}>
            <ShipPageSelect
              pages={pageList}
              value={accountId}
              onChange={(next) => {
                setAccountId(next);
                setCreated(null);
              }}
              className="w-full"
              aria-label={tr('Page tạo đơn')}
            />
          </FormField>

          {created ? (
            <Notice
              tone="success"
              className="mt-3"
              action={(
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => ctx.openSection('orders', { appOrderId: created.appOrderId })}
                >
                  {tr('Xem trong Vận đơn')}
                </Button>
              )}
            >
              <span className="font-medium">
                {created.orderCode
                  ? tr('Đã tạo đơn {{code}}', { code: created.orderCode })
                  : tr('Đã tạo đơn')}
              </span>
            </Notice>
          ) : null}

          <div className="mt-8">
            {accountId ? (
              <OrderForm
                key={accountId}
                layout="card"
                accountId={accountId}
                threadType={0}
                customerOnly
                showCustomerPicker
                onOpenWarehouseSettings={() => ctx.openSection('warehouse')}
                onCreated={(order) => setCreated(order)}
              />
            ) : (
              <EmptyState
                icon={<PackageIcon className="h-5 w-5" />}
                title={tr('Chọn page để bắt đầu')}
                description={tr('Page quyết định kho lấy hàng của đơn')}
              />
            )}
          </div>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{tr('Các bước')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <ol className="space-y-2.5">
              {steps.map((label, index) => (
                <li key={label} className="flex items-center gap-2.5 text-xs text-foreground">
                  <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                    {index + 1}
                  </span>
                  <span>{label}</span>
                </li>
              ))}
            </ol>
            <MoneyNote />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
