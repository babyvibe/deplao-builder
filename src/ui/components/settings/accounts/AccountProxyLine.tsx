/**
 * The "Proxy" row under each Zalo / Facebook account in Settings → Accounts: shows the proxy in use, click to pick another proxy
 * (or remove it) right there. "Áp dụng" (Apply) tests the proxy, saves it, and reconnects the account without logging in again (issue #73,
 * previously the proxy could only be picked at login).
 */
import React, { useEffect, useState } from 'react';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { useApplyAccountProxy } from '@/hooks/accounts/useAccountProxy';
import { GlobeIcon } from '@/components/common/icons';
import { Button, RadioGroup } from '@/components/ui';
import { SettingLine } from '../settingsUi';
import { tr } from '../../../../shared/i18n';

export interface ProxyOption {
  id: number;
  name: string;
  type: string;
  host: string;
  port: number;
}

/** Summary text on the right of the row: the name of the proxy in use, or "Không dùng" (Not used); a proxy removed from the list needs attention. */
export function accountProxySummary(proxyId: number | null | undefined, proxies: ProxyOption[] | null): { text: string; warning?: boolean } {
  if (proxyId == null) return { text: tr('Không dùng') };
  if (!proxies) return { text: tr('Đang tải...') };
  const proxy = proxies.find((p) => p.id === proxyId);
  return proxy ? { text: `${proxy.name} · ${proxy.type.toUpperCase()}` } : { text: tr('Proxy đã bị xoá'), warning: true };
}

const openProxySettings = () => {
  window.dispatchEvent(new CustomEvent('nav:settings', { detail: { tab: 'proxy' } }));
};

export default function AccountProxyLine({ account, proxies, panelId, open, onToggle }: {
  account: AccountInfo;
  /** null = proxy list still loading */
  proxies: ProxyOption[] | null;
  panelId: string;
  open: boolean;
  onToggle: () => void;
}) {
  const applyProxy = useApplyAccountProxy();
  const current = account.proxy_id ?? null;
  const [choice, setChoice] = useState<number | null>(current);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');

  // Open the row: select by the saved value, clear the old error
  useEffect(() => {
    if (!open) return;
    setChoice(current);
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  // Proxy changed elsewhere (the Proxy page) or just saved: follow the new value, keep the reconnect error (if any) so the user can see it
  useEffect(() => {
    if (!applying) setChoice(current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  const dirty = choice !== current;
  const summary = accountProxySummary(current, proxies);

  const apply = async () => {
    if (!dirty || applying) return;
    setApplying(true);
    setError('');
    const outcome = await applyProxy(account.zalo_id, choice);
    setApplying(false);
    if (!outcome.ok) setError(outcome.error || tr('Không đổi được proxy'));
    else if (outcome.connected === false) setError(tr('Đã lưu nhưng chưa kết nối lại được: {{error}}', { error: outcome.error }));
    else onToggle();
  };

  const keyOf = (id: number | null) => (id === null ? 'none' : String(id));
  const optionLabel = (id: number | null, title: string) => (
    <>
      {title}
      {id === current && <span className="ml-1.5 text-11 font-normal text-muted-foreground">{tr('(đang dùng)')}</span>}
    </>
  );

  return (
    <SettingLine panelId={panelId} icon={<GlobeIcon className="h-4 w-4" />} title={tr('Proxy')}
      summary={summary.text} summaryTone={summary.warning ? 'warning' : undefined} open={open} onToggle={onToggle}>
      {!proxies ? (
        <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
          <div className="h-3 w-3 animate-spin rounded-full border-2 border-border-strong border-t-transparent" />
          {tr('Đang tải danh sách proxy...')}
        </div>
      ) : (
        <div className="space-y-3">
          <RadioGroup
            className="space-y-1.5"
            value={keyOf(choice)}
            onChange={key => setChoice(key === 'none' ? null : Number(key))}
            options={[
              { value: 'none', label: optionLabel(null, tr('Không dùng proxy')), description: tr('Kết nối thẳng bằng mạng của máy'), disabled: applying },
              ...proxies.map(p => ({
                value: keyOf(p.id),
                label: optionLabel(p.id, p.name),
                description: `${p.type.toUpperCase()} · ${p.host}:${p.port}`,
                disabled: applying,
              })),
            ]}
          />
          {proxies.length === 0 && (
            <p className="text-xs text-muted-foreground">
              {tr('Chưa có proxy nào. ')}
              <button type="button" onClick={openProxySettings} className="font-medium text-primary hover:underline">{tr('Thêm proxy')}</button>
            </p>
          )}
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          <div className="flex items-center gap-2">
            <p className="flex-1 text-11 leading-relaxed text-muted-foreground">{tr('Đổi xong tài khoản tự kết nối lại, không cần đăng nhập lại.')}</p>
            {dirty && !applying && (
              <Button variant="ghost" size="sm" onClick={() => setChoice(current)}>{tr('Huỷ')}</Button>
            )}
            <Button size="sm" onClick={() => void apply()} disabled={!dirty || applying}>
              {applying ? tr('Đang kết nối lại...') : tr('Áp dụng')}
            </Button>
          </div>
        </div>
      )}
    </SettingLine>
  );
}
