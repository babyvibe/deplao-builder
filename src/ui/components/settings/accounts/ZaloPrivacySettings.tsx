/**
 * Settings → Accounts → the "Quyền riêng tư Zalo" (Zalo privacy) section on a Zalo account's page (ZL-02, Deplao SRS): reads getSettings every
 * time the account opens, changes each item with updateSettings, then reads back to confirm (the two camelCase keys of zca-js are not yet verified on a
 * real account). Switching to "Chỉ bạn bè" (Friends only) under Messaging / Calls needs confirmation, because non-friends can no longer reach the user.
 * `deferMs` waits before the first read, so moving fast through the accounts only asks Zalo for the one that stays open.
 */
import React from 'react';
import ipc, { buildZaloAuth } from '@/lib/ipc';
import { useAccountStore } from '@/store/accounts/accountStore';
import { Button, Select, Switch } from '@/components/ui';
import { showConfirm } from '../../common/ConfirmDialog';
import { RefreshIcon, ShieldIcon } from '@/components/common/icons';
import { AccountSettingSection } from './AccountSettingSection';
import {
  ZALO_PRIVACY_SETTINGS, ZALO_SETTING_GROUPS, readZaloSettingValue, zaloTwoFactorEnabled, type ZaloSettingDef,
} from '../../../../shared/zalo/zaloPrivacySettings';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

export default function ZaloPrivacySettings({ accountId, deferMs = 0 }: {
  accountId: string;
  /** Wait this long before the first read from Zalo */
  deferMs?: number;
}) {
  const [settings, setSettings] = React.useState<Record<string, any> | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [savingKey, setSavingKey] = React.useState<string | null>(null);
  const seq = React.useRef(0);

  const authOf = React.useCallback(() => {
    const account = useAccountStore.getState().accounts.find((a) => a.zalo_id === accountId);
    return account ? buildZaloAuth(account as any, accountId) : null;
  }, [accountId]);

  const load = React.useCallback(async (): Promise<Record<string, any> | null> => {
    const mySeq = ++seq.current;
    const auth = authOf();
    if (!auth) {
      setError(tr('Không tìm thấy tài khoản'));
      setLoading(false);
      return null;
    }
    setLoading(true);
    setError('');
    try {
      const res = await ipc.zalo?.getAccountSettings({ auth });
      if (mySeq !== seq.current) return null;
      if (res?.success && res.response) {
        setSettings(res.response);
        return res.response;
      }
      setError(res?.error || tr('Không đọc được cài đặt từ Zalo'));
    } catch (err: any) {
      if (mySeq === seq.current) setError(err?.message || tr('Không đọc được cài đặt từ Zalo'));
    } finally {
      if (mySeq === seq.current) setLoading(false);
    }
    return null;
  }, [authOf]);

  React.useEffect(() => {
    if (!deferMs) {
      void load();
      return () => { seq.current++; };
    }
    const timer = window.setTimeout(() => void load(), deferMs);
    return () => {
      window.clearTimeout(timer);
      seq.current++;
    };
  }, [load, deferMs]);

  const change = async (def: ZaloSettingDef, value: number) => {
    const previous = readZaloSettingValue(def, settings);
    if (previous === value || savingKey) return;
    if (def.confirm && value === def.confirm.value) {
      const ok = await showConfirm({ title: def.confirm.title, message: def.confirm.message, confirmText: tr('Vẫn đổi'), variant: 'warning' });
      if (!ok) return;
    }
    const auth = authOf();
    if (!auth) return;
    setSavingKey(def.key);
    setNotice('');
    setError('');
    try {
      const res = await ipc.zalo?.updateAccountSetting({ auth, key: def.key, value, previous });
      if (!res?.success) {
        setError(res?.error || tr('Zalo từ chối đổi "{{label}}"', { label: def.label }));
        return;
      }
      const fresh = await load();
      if (fresh && readZaloSettingValue(def, fresh) !== value) {
        setNotice(tr('Zalo chưa ghi nhận "{{label}}" — thử lại sau hoặc đổi trên app Zalo điện thoại.', { label: def.label }));
      }
    } catch (err: any) {
      setError(err?.message || tr('Không đổi được "{{label}}"', { label: def.label }));
    } finally {
      setSavingKey(null);
    }
  };

  const twoFactor = zaloTwoFactorEnabled(settings);
  return (
    <AccountSettingSection icon={<ShieldIcon className="size-4" />} title={tr('Quyền riêng tư Zalo')}
      description={tr('Đổi trực tiếp trên tài khoản Zalo, áp dụng cho cả điện thoại và Zalo PC.')}
      action={
        <Button variant="ghost" size="icon-sm" onClick={() => void load()} disabled={loading} title={tr('Đọc lại từ Zalo')} aria-label={tr('Đọc lại từ Zalo')}>
          <RefreshIcon className="size-4" />
        </Button>
      }>
      <div className="space-y-6">
        {error && <p role="alert" className="text-13 text-destructive">{error}</p>}
        {notice && <p className="text-13 text-warning">{notice}</p>}

        {loading && !settings && (
          <div className="flex items-center gap-2 text-13 text-muted-foreground">
            <div className="size-3 animate-spin rounded-full border-2 border-border-strong border-t-transparent" />
            {tr('Đang đọc cài đặt từ Zalo...')}
          </div>
        )}

        {/* Groups sit side by side when the pane is wide, one under another when it is narrow */}
        {settings && (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] items-start gap-x-8 gap-y-7">
            {ZALO_SETTING_GROUPS.map((group) => (
              <div key={group.id} className="space-y-4">
                <h5 className="text-sm font-semibold text-foreground">{group.label}</h5>
                {ZALO_PRIVACY_SETTINGS.filter((def) => def.group === group.id).map((def) => {
                  const value = readZaloSettingValue(def, settings);
                  const disabled = !!savingKey || value === null;
                  if (def.kind === 'toggle') {
                    // `flex w-fit`: one switch per line (the kit row is inline), clickable over its own text only
                    return (
                      <Switch key={def.key} className="flex w-fit" checked={value === 1} disabled={disabled} label={def.label} description={def.hint}
                        onCheckedChange={(on: boolean) => void change(def, on ? 1 : 0)} />
                    );
                  }
                  return (
                    <div key={def.key} className="space-y-2">
                      <p className="text-sm font-medium text-foreground">{def.label}</p>
                      <Select value={value === null ? '' : String(value)} disabled={!!savingKey} aria-label={def.label} wrapperClassName="max-w-sm"
                        onChange={(e) => void change(def, Number(e.target.value))}>
                        {value === null && <option value="">{tr('Không rõ')}</option>}
                        {(def.options || []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                      </Select>
                      <p className="text-13 text-muted-foreground">{def.hint}</p>
                    </div>
                  );
                })}
              </div>
            ))}
            <div className="space-y-1.5">
              <h5 className="text-sm font-semibold text-foreground">{tr('Bảo mật')}</h5>
              <p className="flex items-center gap-2 text-sm text-foreground">
                {trx('<0/>Xác thực 2 lớp: {{v1}}', { 0: <ShieldIcon className="size-4 text-muted-foreground" />, v1: twoFactor === null ? tr('không rõ') : twoFactor ? tr('đang bật') : tr('đang tắt') })}
              </p>
              <p className="text-13 text-muted-foreground">{tr('Bật / tắt trên app Zalo điện thoại.')}</p>
            </div>
          </div>
        )}
      </div>
    </AccountSettingSection>
  );
}
