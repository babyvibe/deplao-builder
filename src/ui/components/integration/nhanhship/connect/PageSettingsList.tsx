import React, { useEffect, useMemo, useState } from 'react';
import { useAppStore } from '@/store/app/appStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useNhanhShipStore } from '@/store/integrations/nhanhShipStore';
import { shipCall } from '@/lib/integrations/nhanhship/api';
import type { NhanhShipPage, NhanhShipState } from '../../../../../shared/integrations/nhanhship/types';
import { tr } from '../../../../../shared/i18n';
import { PlusIcon, TrashIcon, UsersIcon } from '@/components/common/icons';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState } from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import { showConfirm } from '@/components/common/ConfirmDialog';
import { PageLabel, ToneBadge, TONE_TEXT } from '../center/centerUi';

export interface PageSettingsListProps {
  state: NhanhShipState;
  /** Narrow layout for the chat quick panel. */
  compact?: boolean;
  /** Called after a page was attached / changed / removed. */
  onChanged?: () => void;
  /** Opens the "Chăm sóc tự động" tab with this page selected (the "Báo khách" button of a row). */
  onOpenNotifyCustomer?: (pageId: string) => void;
  /** Opens the "Kho lấy hàng" tab (warehouses and page assignment live there). */
  onOpenWarehouses?: () => void;
}

/**
 * Card "Page dùng Ship Nhanh": one row per chat page using Ship Nhanh (pickup warehouse name, open the customer
 * notices, remove the page). Warehouses are created and assigned in the "Kho lấy hàng" tab. Shop machine: attach a page
 * from the chat account list. Employee machine: read only.
 */
export default function PageSettingsList({
  state, compact = false, onChanged, onOpenNotifyCustomer, onOpenWarehouses,
}: PageSettingsListProps) {
  const accounts = useAccountStore(s => s.accounts);
  const senderAddresses = useNhanhShipStore(s => s.senderAddresses);
  const loadSenderAddresses = useNhanhShipStore(s => s.loadSenderAddresses);
  const refresh = useNhanhShipStore(s => s.refresh);
  const showNotification = useAppStore(s => s.showNotification);

  const isBoss = state.isBossMachine !== false;
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Warehouse names are needed on both machine kinds (employees read them, they cannot change them).
  useEffect(() => {
    void loadSenderAddresses();
  }, [loadSenderAddresses]);

  const accountById = useMemo(() => {
    const map = new Map<string, (typeof accounts)[number]>();
    for (const account of accounts) map.set(account.zalo_id, account);
    return map;
  }, [accounts]);

  const attachedIds = useMemo(() => new Set(state.pages.map(page => page.accountId)), [state.pages]);
  const availableAccounts = useMemo(
    () => (isBoss ? accounts.filter(account => !attachedIds.has(account.zalo_id)) : []),
    [accounts, attachedIds, isBoss],
  );

  const senderName = (id: number | null | undefined): string => {
    if (id == null) return tr('Chưa gán kho');
    return senderAddresses.find(item => item.id === id)?.name || tr('Kho #{{id}}', { id });
  };

  const run = async (key: string, fn: () => Promise<{ ok: boolean; error?: { message: string } }>, okMessage?: string) => {
    if (busyKey) return false;
    setBusyKey(key);
    setError(null);
    try {
      const result = await fn();
      if (!result.ok) {
        setError(result.error?.message || tr('Thao tác Ship Nhanh thất bại'));
        return false;
      }
      await refresh();
      if (okMessage) showNotification(okMessage, 'success');
      onChanged?.();
      return true;
    } finally {
      setBusyKey(null);
    }
  };

  const attach = (accountId: string) => run(
    `attach:${accountId}`,
    () => shipCall('attachPage', { accountId }),
    tr('Đã gắn page vào Ship Nhanh'),
  );

  const detach = async (page: NhanhShipPage, displayName: string) => {
    const confirmed = await showConfirm({
      title: tr('Gỡ page {{name}} khỏi Ship Nhanh? Đơn đã tạo vẫn được giữ.', { name: displayName }),
      confirmText: tr('Gỡ'),
      variant: 'danger',
    });
    if (!confirmed) return;
    void run(`detach:${page.pageId}`, () => shipCall('detachPage', { pageId: page.pageId }), tr('Đã gỡ page'));
  };

  // The "Báo khách" tab selects the page the button belongs to.
  const openNotifyCustomer = (page: NhanhShipPage) => {
    onOpenNotifyCustomer?.(page.pageId);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {tr('Page dùng Ship Nhanh')}
          <ToneBadge tone="neutral">{state.pages.length}</ToneBadge>
        </CardTitle>
        <CardDescription>
          {isBoss
            ? tr('Mỗi page có kho lấy hàng và tin báo khách riêng')
            : tr('Chỉ máy chủ shop gắn page và quản lý kho được.')}
        </CardDescription>
      </CardHeader>

      <CardContent className={compact ? 'space-y-2' : 'space-y-3'}>
        {!state.pages.length && (
          <EmptyState
            icon={<UsersIcon className="h-5 w-5" />}
            title={tr('Chưa có page nào')}
            description={isBoss
              ? tr('Chưa có page nào dùng Ship Nhanh. Gắn page từ danh sách tài khoản chat bên dưới.')
              : tr('Chưa có page nào được giao dùng Ship Nhanh.')}
          />
        )}

        {state.pages.length > 0 && (
          <div className="space-y-2">
            {state.pages.map(page => {
              const account = accountById.get(page.accountId);
              const displayName = account?.full_name || account?.display_name || page.accountId;
              const channel = account?.channel || page.channel;
              const senderId = page.defaultSenderAddressId ?? null;

              return (
                <div
                  key={page.pageId}
                  className="flex flex-wrap items-center gap-3 rounded-lg border border-border px-3 py-2.5"
                >
                  <PageLabel
                    accountId={page.accountId}
                    size={32}
                    channel={channel}
                    className="min-w-0 flex-1"
                    sub={senderId == null
                      ? <span className={TONE_TEXT.warning}>{tr('Chưa gán kho')}</span>
                      : <>{tr('Kho lấy hàng: ')}<span className="text-foreground">{senderName(senderId)}</span></>}
                  />
                  {isBoss && (
                    <div className="ml-auto flex flex-shrink-0 items-center gap-1.5">
                      <Button variant="outline" size="sm" onClick={() => onOpenWarehouses?.()} disabled={!!busyKey}>
                        {tr('Kho')}
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => openNotifyCustomer(page)} disabled={!!busyKey}>
                        {tr('Báo khách')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        leftIcon={<TrashIcon className="h-3.5 w-3.5" />}
                        loading={busyKey === `detach:${page.pageId}`}
                        onClick={() => detach(page, displayName)}
                        disabled={!!busyKey && busyKey !== `detach:${page.pageId}`}
                        className="text-destructive hover:bg-destructive/10"
                      >
                        {tr('Gỡ')}
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {error && <Notice tone="destructive">{error}</Notice>}

        {/* Always open on the shop machine: attaching a page is the main job of this card. */}
        {isBoss && accounts.length > 0 && (
          <div className="rounded-lg border border-border">
            <p className="border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
              {tr('Chọn tài khoản chat để gắn vào Ship Nhanh')}
            </p>
            <div className="max-h-72 divide-y divide-border overflow-y-auto">
              {availableAccounts.length === 0 ? (
                <p className="px-3 py-3 text-xs text-muted-foreground">{tr('Mọi tài khoản chat đã được gắn.')}</p>
              ) : availableAccounts.map(account => {
                const busy = busyKey === `attach:${account.zalo_id}`;
                return (
                  <div key={account.zalo_id} className="flex items-center gap-3 px-3 py-2">
                    <PageLabel
                      accountId={account.zalo_id}
                      size={32}
                      channel={account.channel}
                      className="min-w-0 flex-1"
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      leftIcon={<PlusIcon className="h-3.5 w-3.5" />}
                      loading={busy}
                      onClick={() => attach(account.zalo_id)}
                      disabled={!!busyKey && !busy}
                    >
                      {tr('Gắn')}
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
