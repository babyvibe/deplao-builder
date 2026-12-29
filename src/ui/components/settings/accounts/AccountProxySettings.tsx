/**
 * "Proxy" of one account (Settings → Accounts, right side), always open: the proxy in use and the other
 * choices. "Áp dụng" (Apply) shows once the choice changes; it tests the proxy, saves it and reconnects the account
 * without logging in again (issue #73, previously the proxy could only be picked at login). Up to 4 choices are radio
 * buttons, more go into a list (form kit).
 */
import React, { useEffect, useState } from 'react';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { useApplyAccountProxy } from '@/hooks/accounts/useAccountProxy';
import { isFacebookPage } from '@/lib/channels/channelHelper';
import { GlobeIcon } from '@/components/common/icons';
import { Button, RadioGroup, Select } from '@/components/ui';
import { AccountSettingSection } from './AccountSettingSection';
import { tr } from '../../../../shared/i18n';

export interface ProxyOption {
  id: number;
  name: string;
  type: string;
  host: string;
  port: number;
}

/** Short text for the proxy in use: its name, or "Không dùng" (Not used); a proxy removed from the list needs attention. */
export function accountProxySummary(proxyId: number | null | undefined, proxies: ProxyOption[] | null): { text: string; warning?: boolean } {
  if (proxyId == null) return { text: tr('Không dùng') };
  if (!proxies) return { text: tr('Đang tải...') };
  const proxy = proxies.find((p) => p.id === proxyId);
  return proxy ? { text: `${proxy.name} · ${proxy.type.toUpperCase()}` } : { text: tr('Proxy đã bị xoá'), warning: true };
}

/** Radio buttons up to this many choices ("Không dùng proxy" included), a list beyond that. */
const RADIO_MAX = 4;

const openProxySettings = () => {
  window.dispatchEvent(new CustomEvent('nav:settings', { detail: { tab: 'proxy' } }));
};

const keyOf = (id: number | null) => (id === null ? 'none' : String(id));

export default function AccountProxySettings({ account, proxies }: {
  account: AccountInfo;
  /** null = proxy list still loading */
  proxies: ProxyOption[] | null;
}) {
  const applyProxy = useApplyAccountProxy();
  const current = account.proxy_id ?? null;
  const [choice, setChoice] = useState<number | null>(current);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');

  // Proxy changed elsewhere (the Proxy page) or just saved: follow the new value, keep the reconnect error (if any) so the user can see it
  useEffect(() => {
    if (!applying) setChoice(current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  const dirty = choice !== current;
  const removed = accountProxySummary(current, proxies).warning === true;

  const apply = async () => {
    if (!dirty || applying) return;
    setApplying(true);
    setError('');
    const outcome = await applyProxy(account.zalo_id, choice);
    setApplying(false);
    if (!outcome.ok) setError(outcome.error || tr('Không đổi được proxy'));
    else if (outcome.connected === false) setError(tr('Đã lưu nhưng chưa kết nối lại được: {{error}}', { error: outcome.error }));
  };

  const choices = [
    {
      id: null as number | null, name: tr('Không dùng proxy'),
      // A Page without a proxy of its own goes the way of the Messenger account that opens it
      detail: isFacebookPage(account.channel) ? tr('Theo proxy của tài khoản Messenger, nếu có') : tr('Kết nối thẳng bằng mạng của máy'),
    },
    ...(proxies ?? []).map((p) => ({ id: p.id as number | null, name: p.name, detail: `${p.type.toUpperCase()} · ${p.host}:${p.port}` })),
  ];
  const pick = (key: string) => {
    setChoice(key === 'none' ? null : Number(key));
    setError('');
  };

  return (
    <AccountSettingSection icon={<GlobeIcon className="size-4" />} title={tr('Proxy')}
      description={tr('Đổi xong tài khoản tự kết nối lại, không cần đăng nhập lại.')}>
      {!proxies ? (
        <div className="flex items-center gap-2 text-13 text-muted-foreground">
          <div className="size-3 animate-spin rounded-full border-2 border-border-strong border-t-transparent" />
          {tr('Đang tải danh sách proxy...')}
        </div>
      ) : (
        <div className="space-y-4">
          {removed && <p className="text-13 text-warning">{tr('Proxy đã bị xoá')}</p>}
          {choices.length <= RADIO_MAX ? (
            <RadioGroup
              className="max-w-md"
              value={keyOf(choice)}
              onChange={pick}
              options={choices.map((c) => ({
                value: keyOf(c.id),
                label: (
                  <>
                    {c.name}
                    {c.id === current && <span className="ml-1.5 text-13 font-normal text-muted-foreground">{tr('(đang dùng)')}</span>}
                  </>
                ),
                description: c.detail,
                disabled: applying,
              }))}
            />
          ) : (
            <Select value={keyOf(choice)} onChange={(e) => pick(e.target.value)} disabled={applying} aria-label={tr('Proxy')}
              wrapperClassName="max-w-md">
              {choices.map((c) => (
                <option key={keyOf(c.id)} value={keyOf(c.id)}>
                  {c.id === null ? c.name : `${c.name} · ${c.detail}`}{c.id === current ? ` ${tr('(đang dùng)')}` : ''}
                </option>
              ))}
            </Select>
          )}
          {proxies.length === 0 && (
            <p className="text-13 text-muted-foreground">
              {tr('Chưa có proxy nào. ')}
              <button type="button" onClick={openProxySettings} className="font-medium text-primary hover:underline">{tr('Thêm proxy')}</button>
            </p>
          )}
          {error && <p role="alert" className="text-13 text-destructive">{error}</p>}
          {(dirty || applying) && (
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => { setChoice(current); setError(''); }} disabled={applying}>{tr('Huỷ')}</Button>
              <Button onClick={() => void apply()} loading={applying}>{tr('Áp dụng')}</Button>
            </div>
          )}
        </div>
      )}
    </AccountSettingSection>
  );
}
