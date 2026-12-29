/**
 * "Facebook Page" step of the add-account window: the Messenger account that manages the Page, then its Pages to tick. Nothing is
 * typed: a Page is opened with the session of that Messenger account, which stays the only place the session is kept. Without a
 * Messenger account the step opens its login and comes back (AddAccountModal keeps the account picked meanwhile).
 */
import React, { useEffect, useMemo, useState } from 'react';
import ipc from '@/lib/ipc';
import { useShallow } from 'zustand/react/shallow';
import { Button, EmptyState, FormField } from '@/components/ui';
import AccountSelect from '@/components/common/accounts/AccountSelect';
import { MessengerLogo } from '@/components/common/avatars/ChannelBadge';
import { AlertIcon } from '@/components/common/icons';
import { isFacebook } from '@/lib/channels/channelHelper';
import { fbpIpc, type FbpPageChoice } from '@/lib/facebookPage/fbpIpc';
import { loadFbpStatuses } from '@/hooks/facebookPage/useFacebookPageEvents';
import { useAccountStore, type AccountInfo } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { tr } from '../../../../../shared/i18n';
import PageByLink from './PageByLink';
import PageList, { useAddablePages } from './PageList';
import { useManagedPages } from './useManagedPages';

/** The Messenger account to start with: the one on screen, else one that is online, else the first. */
export function firstHost(hosts: AccountInfo[], activeAccountId: string | null): string | null {
  return (hosts.find((a) => a.zalo_id === activeAccountId) || hosts.find((a) => a.isOnline) || hosts[0])?.zalo_id ?? null;
}

function RiskNote() {
  return (
    <div className="flex items-start gap-2.5 rounded-lg bg-warning/10 px-3.5 py-3 text-13 text-foreground/80">
      <AlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
      <p>{tr('Đây không phải cách kết nối chính thức của Meta: tài khoản Messenger quản trị Page có thể bị Facebook bắt xác minh hoặc khoá. Nên gửi tin vừa phải, và để Page có thêm một quản trị viên khác.')}</p>
    </div>
  );
}

export default function FacebookPageAddStep({ hostAccountId, onHostChange, onMessengerLogin, onBack, onDone }: {
  /** The Messenger account picked before; null = none yet */
  hostAccountId: string | null;
  onHostChange: (accountId: string) => void;
  /** Opens the Messenger login and comes back here. `again`: the account whose session ran out. */
  onMessengerLogin: (again?: AccountInfo) => void;
  onBack: () => void;
  onDone: () => void;
}) {
  const hosts = useAccountStore(useShallow((s) => s.accounts.filter((a) => isFacebook(a.channel))));
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const showNotification = useAppStore((s) => s.showNotification);
  const host = hosts.find((a) => a.zalo_id === (hostAccountId ?? firstHost(hosts, activeAccountId))) ?? hosts[0] ?? null;
  const hostId = host?.zalo_id ?? null;

  const { pages, loading, more, error, signIn, reload, put } = useManagedPages(hostId);
  const isAddable = useAddablePages(pages, hostId);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [pickError, setPickError] = useState('');
  const [adding, setAdding] = useState(false);
  const [byLink, setByLink] = useState(false);

  // Another list: nothing is ticked, except the only Page there is to add
  const addable = useMemo(() => pages.filter(isAddable), [pages]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setPickError('');
    setPicked(new Set(!loading && addable.length === 1 ? [addable[0].pageId] : []));
  }, [hostId, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!host) {
    return (
      <div className="flex flex-col gap-4 p-6">
        <EmptyState compact icon={<MessengerLogo size={28} />} title={tr('Cần một tài khoản Messenger quản trị Page')}
          description={tr('Deplao mở hộp thư của Page bằng tài khoản Messenger đang quản trị Page đó. Đăng nhập một lần, rồi quay lại đây chọn Page.')}
          action={<Button onClick={() => onMessengerLogin()}>{tr('Đăng nhập Messenger')}</Button>} />
        <RiskNote />
      </div>
    );
  }

  const pick = (pageIds: string[], on: boolean) => {
    setPickError('');
    setPicked((before) => {
      const next = new Set(before);
      for (const id of pageIds) { if (on) next.add(id); else next.delete(id); }
      return next;
    });
  };

  const found = (page: FbpPageChoice) => {
    put(page);
    if (isAddable(page)) pick([page.pageId], true);
  };

  const add = async () => {
    if (adding) return;
    const chosen = pages.filter((p) => picked.has(p.pageId) && isAddable(p));
    if (!chosen.length) { setPickError(tr('Chọn ít nhất 1 Page')); return; }
    setAdding(true);
    setPickError('');
    const res = await fbpIpc.addPages({
      hostAccountId: host.zalo_id, pages: chosen.map(({ pageId, profileId, name, avatarUrl }) => ({ pageId, profileId, name, avatarUrl })),
    }).catch((err: any) => ({ success: false as const, error: String(err?.message || '') }));
    if (!('accounts' in res)) {
      setPickError(res.error || tr('Chưa thêm được Page'));
      setAdding(false);
      return;
    }
    const list = await ipc.login?.getAccounts().catch(() => null);
    if (list?.accounts) useAccountStore.getState().setAccounts(list.accounts);
    await loadFbpStatuses();
    showNotification(res.accounts.length > 1
      ? tr('Đã thêm {{count}} Page. Danh sách hội thoại đang tải về.', { count: res.accounts.length })
      : tr('Đã thêm {{name}}. Danh sách hội thoại đang tải về.', { name: res.accounts[0]?.name || 'Page' }), 'success');
    onDone();
  };

  const showLink = byLink || more || (!loading && !error && !pages.length);
  return (
    <div className="flex flex-col gap-[1.375rem] p-6">
      <FormField label={tr('Tài khoản Messenger quản trị Page')}
        hint={<button type="button" onClick={() => onMessengerLogin()} className="text-primary hover:underline">{tr('Dùng tài khoản Messenger khác')}</button>}>
        <AccountSelect accounts={hosts} value={host.zalo_id} onChange={(id) => { if (id) onHostChange(id); }} disabled={adding}
          triggerClassName="w-full" aria-label={tr('Tài khoản Messenger quản trị Page')} />
      </FormField>

      <FormField label={tr('Chọn Page')} error={pickError} hint={more ? tr('Facebook chỉ trả về một phần danh sách. Page không có ở đây thì dán link bên dưới.') : undefined}>
        <PageList pages={pages} loading={loading} error={error} signIn={signIn} picked={picked} isAddable={isAddable}
          onPick={pick} onReload={() => void reload()} onSignIn={() => onMessengerLogin(host)} />
      </FormField>

      {showLink
        ? <PageByLink key={host.zalo_id} hostAccountId={host.zalo_id} autoFocus={byLink} onFound={found} />
        : !loading && (
          <button type="button" onClick={() => setByLink(true)} className="self-start text-13 text-primary hover:underline">
            {tr('Không thấy Page cần thêm?')}
          </button>
        )}

      <RiskNote />

      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onBack} disabled={adding}>{tr('Quay lại')}</Button>
        <Button onClick={() => void add()} loading={adding}>{picked.size > 1 ? tr('Thêm {{count}} Page', { count: picked.size }) : tr('Thêm Page')}</Button>
      </div>
    </div>
  );
}
