/**
 * Settings → Accounts, in two columns so it stays short with many accounts: the accounts on the left (grouped by channel;
 * picture with channel badge, name, then phone / @username / UID, or the connection state when not online; a search box
 * once there are more than 7), the selected account and its own settings on the right. ↑ ↓ Home End move through the list.
 * A frame narrower than 34rem (small window, large font) puts the account picker above the settings instead of the list.
 * Every setting of the open account is a section that is always open: its title is larger than what is inside
 * (AccountSettingSection), the options sit right below it.
 * "Menu của bot" (Telegram Bot, owner's machine only): the command menu customers see and what the bot answers
 * (botMenu/BotMenuSection).
 * "Nhận bình luận" (Facebook Page, owner's machine only): a switch next to the title (facebookPage/FbpCommentsSection).
 * "Thông báo trong app" (In-app notifications): a switch next to the title, applies at once.
 * "Proxy" (Zalo, Facebook): add / change / remove a proxy, the account reconnects by itself (AccountProxySettings).
 * "Tự động xoá media" (Auto-delete media): every channel, reads its config when the account opens (app_settings on this
 * machine only) (MediaAutoDeleteSection).
 * Zalo adds "Quyền riêng tư Zalo" (Zalo privacy) and "Hội thoại ẩn" (Hidden conversations): both read from Zalo (and the bot
 * menu from Telegram) a short moment after the account opens, so moving fast through the list does not call the platform for
 * every account passed.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import ipc from '@/lib/ipc';
import { cn } from '@/lib/cn';
import { useAccountStore, type AccountInfo } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { showConfirm } from '../../common/ConfirmDialog';
import { extractApiError } from '@/lib/app/apiError';
import { BellIcon, TrashIcon } from '@/components/common/icons';
import { Button, ChoiceCard, ChoiceCardGroup, Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle, Switch } from '@/components/ui';
import { ListEmpty, ListSearchBox } from '@/components/ui/select';
import { AccountAvatar } from '@/components/common/accounts/AccountAvatar';
import AccountSelect, { ACCOUNT_SEARCH_MIN, accountSecondaryLine, groupAccountsByChannel } from '@/components/common/accounts/AccountSelect';
import FbpAccountNote from '@/components/common/accounts/facebookPage/FbpAccountNote';
import { hostRemovalWarning } from '@/lib/facebookPage/fbpHostPages';
import { useFrameRem } from '@/hooks/layout/useFrameRem';
import { matchAccountSearch } from '@/lib/accounts/accountSearch';
import { getChannelLabel, resolveAccountChannel } from '../../../../configs/channels/channelConfig';
import { isFacebookPage, isTelegramBot, isZalo } from '@/lib/channels/channelHelper';
import { useInAppNotifyStore } from '@/store/chat/inAppNotifyStore';
import { isInAppNotifyEnabled } from '@/lib/chat/notifications/inAppNotify';
import ZaloPrivacySettings from './ZaloPrivacySettings';
import ZaloHiddenPinSection from './ZaloHiddenPinSection';
import AccountProxySettings, { type ProxyOption } from './AccountProxySettings';
import MediaAutoDeleteSection from './MediaAutoDeleteSection';
import BotMenuSection from './botMenu/BotMenuSection';
import FbpCommentsSection from './facebookPage/FbpCommentsSection';
import { AccountSettingSection } from './AccountSettingSection';
import { supportsAccountProxy } from '../../../../shared/accounts/accountProxy';
import { fbpPageId } from '../../../../shared/facebookPage/ids';
import { SettingsPage } from '../settingsUi';
import { tr, trc } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

type ConnectionState = 'online' | 'connecting' | 'offline';

/** Wait before a section reads from Zalo or Telegram: moving through the list with ↑ ↓ only reads the account that stays open. */
const PLATFORM_READ_DELAY_MS = 400;

/** Online, connecting again (the session is still there) or offline: the same three states as the account cards. */
function connectionState(acc: AccountInfo): ConnectionState {
  if (acc.isOnline) return 'online';
  return acc.isConnected ? 'connecting' : 'offline';
}

const STATE_TONE: Record<ConnectionState, { text: string; dot: string }> = {
  online: { text: 'text-success', dot: 'bg-success' },
  connecting: { text: 'text-warning', dot: 'bg-warning' },
  offline: { text: 'text-muted-foreground', dot: 'bg-border-strong' },
};

/** Dot + word of the connection state (the list shows it in place of the phone when the account is not online). */
function ConnectionStatus({ state, className }: { state: ConnectionState; className?: string }) {
  const label = state === 'online' ? tr('Online') : state === 'connecting' ? tr('Đang kết nối') : tr('Offline');
  return (
    <span className={cn('flex min-w-0 items-center gap-1.5', STATE_TONE[state].text, className)}>
      <span aria-hidden="true" className={cn('size-1.5 flex-shrink-0 rounded-full', STATE_TONE[state].dot)} />
      <span className="truncate">{label}</span>
    </span>
  );
}

/** "Thông báo trong app" (In-app notifications) of the account: the switch next to the title applies at once. */
function InAppNotifySection({ accountId }: { accountId: string }) {
  const on = useInAppNotifyStore((s) => isInAppNotifyEnabled(s.prefs, accountId));
  const setAccount = useInAppNotifyStore((s) => s.setAccount);
  return (
    <AccountSettingSection icon={<BellIcon className="size-4" />} title={tr('Thông báo trong app')}
      description={tr('Hiện tin nhắn mới ở góc trên')}
      action={<Switch checked={on} onCheckedChange={(next) => setAccount(accountId, next)} aria-label={tr('Thông báo tin nhắn trong app')} />} />
  );
}

/** Right side: the selected account (picture, name, channel, UID · phone, connection, delete) and all its settings, open. */
export function AccountDetail({ acc, proxies, onDelete }: {
  acc: AccountInfo;
  /** Proxy list (null = loading, undefined = no Proxy section) */
  proxies?: ProxyOption[] | null;
  onDelete: () => void;
}) {
  const zalo = isZalo(acc.channel);
  const name = acc.full_name || acc.zalo_id;
  // A Facebook Page: the id Facebook shows
  const uid = fbpPageId(acc.zalo_id) || acc.zalo_id;

  return (
    <section aria-label={name}>
      {/* Account header. The name block keeps 16rem; on a narrower pane the status and the delete button go to the next line */}
      <header className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-border/60 px-6 py-5">
        <div className="flex min-w-0 flex-[1_1_16rem] items-center gap-3">
          <AccountAvatar account={acc} size={40} />
          <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              <h3 className="min-w-0 max-w-full truncate text-base font-semibold text-foreground">{name}</h3>
              <span className="max-w-full flex-shrink-0 truncate rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                {getChannelLabel(resolveAccountChannel(acc))}
              </span>
            </div>
            <p className="truncate text-13 text-muted-foreground" title={acc.phone ? tr('UID {{zalo_id}} · SĐT {{phone}}', { zalo_id: uid, phone: acc.phone }) : `UID ${uid}`}>
              {uid}
              {acc.phone && <> {trx('· SĐT {{phone}}', { phone: acc.phone })}</>}
            </p>
            {isFacebookPage(acc.channel) && <FbpAccountNote accountId={acc.zalo_id} className="text-13" />}
          </div>
        </div>
        <div className="flex flex-shrink-0 items-center gap-4">
          <ConnectionStatus state={connectionState(acc)} className="text-13" />
          <Button variant="destructive" leftIcon={<TrashIcon className="size-4" />} onClick={onDelete}>
            {tr('Xoá tài khoản…')}
          </Button>
        </div>
      </header>

      {/* The account's own settings, each one open with its title above its options */}
      <div className="space-y-8 px-6 py-6">
        {isTelegramBot(acc.channel) && <BotMenuSection accountId={acc.zalo_id} deferMs={PLATFORM_READ_DELAY_MS} />}
        {isFacebookPage(acc.channel) && <FbpCommentsSection accountId={acc.zalo_id} />}
        <InAppNotifySection accountId={acc.zalo_id} />
        {proxies !== undefined && supportsAccountProxy(acc.channel) && <AccountProxySettings account={acc} proxies={proxies} />}
        <MediaAutoDeleteSection accountId={acc.zalo_id} />
        {zalo && <ZaloPrivacySettings accountId={acc.zalo_id} deferMs={PLATFORM_READ_DELAY_MS} />}
        {zalo && <ZaloHiddenPinSection accountId={acc.zalo_id} deferMs={PLATFORM_READ_DELAY_MS} />}
      </div>
    </section>
  );
}

export default function AccountSettings() {
  const accounts = useAccountStore((s) => s.accounts);
  const removeAccount = useAccountStore((s) => s.removeAccount);
  const showNotification = useAppStore((s) => s.showNotification);
  // Proxy managed by the server: employee machines do not have a Proxy row
  const isEmployeeMachine = useEmployeeStore((s) => s.mode) === 'employee';
  const [proxies, setProxies] = useState<ProxyOption[] | null>(null);
  useEffect(() => {
    if (isEmployeeMachine) return;
    let alive = true;
    ipc.proxy?.list()
      .then((res) => { if (alive) setProxies(res?.success && Array.isArray(res.proxies) ? res.proxies : []); })
      .catch(() => { if (alive) setProxies([]); });
    return () => { alive = false; };
  }, [isEmployeeMachine]);

  // Accounts by channel (Zalo → Facebook → Telegram → …), the same order as the account pickers; titles only with 2+ channels
  const groups = useMemo(() => groupAccountsByChannel(accounts), [accounts]);
  const showGroupTitles = groups.length > 1;
  // Quick search by name, UID, phone number (only filters the list, the open account stays on the right)
  const [query, setQuery] = useState('');
  const searchOn = accounts.length > ACCOUNT_SEARCH_MIN || query !== '';
  const visibleGroups = useMemo(() => groups
    .map((group) => ({ label: group.label, accounts: group.accounts.filter((acc) => matchAccountSearch(acc, query)) }))
    .filter((group) => group.accounts.length > 0), [groups, query]);
  const visible = useMemo(() => visibleGroups.flatMap((group) => group.accounts), [visibleGroups]);

  // The open account; the first one in the list on arrival or after it is deleted
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const current = accounts.find((acc) => acc.zalo_id === selectedId) ?? groups[0]?.accounts[0] ?? null;
  // Frame width in rem of the real root font: below 34rem two columns get too tight, the picker goes on top instead
  const [frameRef, frameRem] = useFrameRem<HTMLDivElement>();
  const narrow = frameRem < 34;

  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const openAccount = (id: string, focus: boolean) => {
    setSelectedId(id);
    if (focus) listRef.current?.querySelector<HTMLElement>(`[data-account-id="${CSS.escape(id)}"]`)?.focus();
  };
  // ↑ ↓ Home End move through the list and open the account right away
  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!visible.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = current ? visible.findIndex((acc) => acc.zalo_id === current.zalo_id) : -1;
    const last = visible.length - 1;
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? last
      : event.key === 'ArrowDown' ? Math.min(last, index + 1)
      : Math.max(0, index - 1);
    openAccount(visible[next].zalo_id, true);
  };
  // Search box: ↓ or Enter opens the first account found
  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if ((event.key === 'ArrowDown' || event.key === 'Enter') && visible.length) {
      event.preventDefault();
      openAccount(visible[0].zalo_id, true);
    }
  };

  // Delete account dialog: defaults to "Chỉ xoá tài khoản" (Delete account only) (keeps data); deleting all data must be chosen explicitly
  const [deleteModalAcc, setDeleteModalAcc] = useState<string | null>(null);
  const [deleteWithData, setDeleteWithData] = useState(false);
  // Account being deleted now. An account with years of messages takes a few minutes: the app stays usable, the dialog may be closed
  const [deleting, setDeleting] = useState<{ zaloId: string; percent: number } | null>(null);
  const deletingThis = deleting !== null && deleting.zaloId === deleteModalAcc;
  const openDelete = (zaloId: string) => {
    if (deleting?.zaloId !== zaloId) setDeleteWithData(false);
    setDeleteModalAcc(zaloId);
  };

  const handleDeleteAccount = async (zaloId: string) => {
    const ok = await showConfirm({
      title: deleteWithData ? tr('Xoá tài khoản và tất cả dữ liệu?') : tr('Xoá tài khoản này?'),
      message: [
        deleteWithData
          ? tr('Tài khoản, tin nhắn, hội thoại, danh bạ, khách hàng, file media, nhãn, ghi chú và tất cả dữ liệu CRM sẽ bị XOÁ VĨNH VIỄN. Không thể khôi phục!')
          : tr('Tài khoản sẽ bị xoá khỏi ứng dụng. Bạn cần đăng nhập lại để thêm lại. Dữ liệu tin nhắn và media được giữ lại.'),
        hostRemovalWarning(zaloId),
      ].filter(Boolean).join('\n\n'),
      confirmText: deleteWithData ? tr('Xoá tất cả') : tr('Xoá tài khoản'),
      variant: deleteWithData ? 'danger' : 'warning',
    });
    if (!ok) return;
    setDeleting({ zaloId, percent: 0 });
    const unsub = ipc.on?.('account:deleteProgress', (data: { zaloId: string; percent: number }) => {
      if (data?.zaloId === zaloId) setDeleting({ zaloId, percent: data.percent });
    });
    let res: any;
    try {
      res = await ipc.login?.removeAccount(zaloId, deleteWithData);
    } catch (err) {
      res = err;
    } finally {
      unsub?.();
      setDeleting(null);
    }
    if (res?.success) {
      removeAccount(zaloId);
      showNotification(
        deleteWithData ? tr('Đã xoá tài khoản và toàn bộ dữ liệu') : tr('Đã xoá tài khoản'),
        'success'
      );
      setDeleteModalAcc((open) => (open === zaloId ? null : open));
    } else {
      showNotification(extractApiError(res, tr('Xoá tài khoản thất bại')), 'error');
    }
  };

  return (
    <SettingsPage
      title={trc('tên mục', 'Tài khoản')}
      description={tr('Chọn một tài khoản để xem và chỉnh cài đặt riêng.')}
      fill={accounts.length > 0}
    >
      <div ref={frameRef} className="flex min-h-0 flex-1 flex-col">
        {accounts.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">{tr('Chưa có tài khoản nào')}</p>
        ) : (
          <div className={cn('flex min-h-0 flex-1 overflow-hidden rounded-xl border border-border/60 bg-card', narrow && 'flex-col')}>
            {narrow ? (
              // Narrow frame: the account picker (groups, search over 7 accounts) above the settings
              <div className="flex-shrink-0 border-b border-border/60 px-6 py-4">
                <AccountSelect accounts={accounts} value={current?.zalo_id ?? null} onChange={(id) => { if (id) setSelectedId(id); }}
                  triggerClassName="w-full" aria-label={tr('Chọn tài khoản')} />
              </div>
            ) : (
              /* Left: the accounts (scrolls by itself) */
              <nav aria-label={tr('Danh sách tài khoản')} className="flex w-72 max-w-[40%] flex-shrink-0 flex-col border-r border-border/60">
                {searchOn && (
                  <div className="flex-shrink-0 px-3 pt-3" onKeyDown={onSearchKeyDown}>
                    <ListSearchBox inputRef={searchRef} value={query} onChange={setQuery}
                      onClear={() => { setQuery(''); searchRef.current?.focus(); }} placeholder={tr('Tìm tên, UID, SĐT')} />
                  </div>
                )}
                <div ref={listRef} onKeyDown={onListKeyDown} className="min-h-0 flex-1 overflow-y-auto py-2">
                  {visible.length === 0 ? (
                    <ListEmpty query={query} onClear={() => { setQuery(''); searchRef.current?.focus(); }} />
                  ) : visibleGroups.map((group, groupIndex) => (
                    <div key={group.label} role="group" aria-label={group.label}>
                      {showGroupTitles && (
                        <p aria-hidden="true" className={cn('px-4 pb-1 text-xs font-medium text-subtle-foreground', groupIndex === 0 ? 'pt-1' : 'pt-3')}>{group.label}</p>
                      )}
                      {group.accounts.map((acc) => {
                        const active = acc.zalo_id === current?.zalo_id;
                        const state = connectionState(acc);
                        return (
                          <button
                            key={acc.zalo_id}
                            type="button"
                            data-account-id={acc.zalo_id}
                            aria-current={active ? 'true' : undefined}
                            onClick={() => openAccount(acc.zalo_id, false)}
                            className={cn(
                              'relative flex w-full min-w-0 items-center gap-3 px-4 py-2 text-left outline-none',
                              'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
                              active ? 'bg-selected' : 'hover:bg-muted',
                            )}
                          >
                            {active && <span aria-hidden="true" className="absolute inset-y-1 left-0 w-[0.1875rem] rounded-r-full bg-primary" />}
                            <AccountAvatar account={acc} size={32} />
                            <span className="flex min-w-0 flex-1 flex-col">
                              <span className={cn('truncate text-sm', active ? 'font-medium text-primary' : 'text-foreground')}>
                                {acc.full_name || acc.zalo_id}
                              </span>
                              {state === 'online'
                                ? <span className="truncate text-xs text-muted-foreground">{accountSecondaryLine(acc)}</span>
                                : <ConnectionStatus state={state} className="text-xs" />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </nav>
            )}

            {/* Right (below the picker when narrow): the open account and its settings (scrolls by itself, back at the top for each account) */}
            {current && (
              <div key={current.zalo_id} className="min-h-0 min-w-0 flex-1 overflow-y-auto">
                <AccountDetail acc={current} proxies={isEmployeeMachine ? undefined : proxies}
                  onDelete={() => openDelete(current.zalo_id)} />
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Delete account confirmation dialog ── */}
      <Dialog open={deleteModalAcc !== null} onOpenChange={(open) => { if (!open) setDeleteModalAcc(null); }} size="md">
        <DialogHeader>
          <div className="min-w-0">
            <DialogTitle className="flex items-center gap-2">
              {trx('<0/> Xoá tài khoản', { 0: <TrashIcon className="h-4 w-4 text-destructive" /> })}
            </DialogTitle>
            <p className="mt-1 text-xs text-muted-foreground">
              {accounts.find(a => a.zalo_id === deleteModalAcc)?.full_name || deleteModalAcc}
            </p>
          </div>
        </DialogHeader>

        <DialogBody>
          <ChoiceCardGroup aria-label={tr('Cách xoá')} className="space-y-2.5">
            <ChoiceCard
              selected={!deleteWithData}
              disabled={deletingThis}
              onSelect={() => setDeleteWithData(false)}
              title={tr('Chỉ xoá tài khoản')}
              description={tr('Gỡ khỏi danh sách đăng nhập. Tin nhắn, danh bạ, CRM và file vẫn giữ trên máy.')}
            />
            <ChoiceCard
              selected={deleteWithData}
              disabled={deletingThis}
              onSelect={() => setDeleteWithData(true)}
              title={tr('Xoá tất cả dữ liệu')}
              description={tr('Xoá vĩnh viễn tin nhắn, hội thoại, danh bạ, khách hàng, nhãn, ghi chú, chiến dịch, workflow và mọi file của tài khoản. Không thể khôi phục.')}
            />
          </ChoiceCardGroup>
          {deletingThis && deleteWithData && (
            <div className="mt-4" role="status">
              <div className="flex items-baseline justify-between gap-3 text-13">
                <span className="min-w-0 text-foreground">{tr('Đang xoá dữ liệu')}</span>
                <span className="flex-shrink-0 tabular-nums text-muted-foreground">{deleting.percent}%</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full origin-left rounded-full bg-destructive transition-transform duration-200 ease-out"
                  style={{ transform: `scaleX(${Math.max(1, deleting.percent) / 100})` }} />
              </div>
              <p className="mt-2 text-13 text-muted-foreground">
                {tr('Tài khoản nhiều tin nhắn có thể mất vài phút. Bạn vẫn dùng app bình thường và đóng được cửa sổ này.')}
              </p>
            </div>
          )}
        </DialogBody>

        <DialogFooter>
          <Button variant="secondary" onClick={() => setDeleteModalAcc(null)}>{deletingThis ? tr('Đóng') : tr('Huỷ')}</Button>
          <Button variant="destructive" loading={deletingThis} disabled={deleting !== null && !deletingThis}
            onClick={() => { if (deleteModalAcc) void handleDeleteAccount(deleteModalAcc); }}>
            {deleteWithData ? tr('Xoá tất cả') : tr('Xoá tài khoản')}
          </Button>
        </DialogFooter>
      </Dialog>
    </SettingsPage>
  );
}
