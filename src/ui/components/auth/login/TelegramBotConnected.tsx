/**
 * Last step of adding a Telegram bot: the bot is connected and its menu is read from Telegram right away. Says what customers
 * find in the menu now, or that there is none yet, and leads to the menu editor.
 */
import React, { useEffect } from 'react';
import { Button } from '@/components/ui';
import { AccountAvatar } from '@/components/common/accounts/AccountAvatar';
import { AlertIcon, MenuIcon } from '@/components/common/icons';
import { Spinner } from '@/components/common/PageLoading';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useBotMenuStore } from '@/store/telegram/botMenuStore';
import { openBotMenuDialog } from '@/store/telegram/botMenuDialogStore';
import { menuNames, privateList } from '../../../../shared/telegram/botMenu';
import { tr } from '../../../../shared/i18n';

export interface ConnectedBot {
  accountId: string;
  /** "@shop_bot", else the name of the bot. */
  name: string;
  /** Added, but its messages do not come in yet: why. */
  problem?: string;
}

const Problem = ({ children }: { children: React.ReactNode }) => (
  <p className="mt-0.5 flex gap-1.5 text-13 leading-relaxed text-foreground">
    <AlertIcon className="mt-0.5 size-4 flex-shrink-0 text-warning" /><span className="min-w-0">{children}</span>
  </p>
);

export default function TelegramBotConnected({ bot, onDone }: { bot: ConnectedBot; onDone: () => void }) {
  const { accountId, name, problem } = bot;
  const account = useAccountStore((s) => s.accounts.find((acc) => acc.zalo_id === accountId));
  const menu = useBotMenuStore((s) => s.menus[accountId]);

  useEffect(() => { void useBotMenuStore.getState().load(accountId); }, [accountId]);

  const items = menu?.snapshot ? privateList(menu.snapshot.lists)?.commands ?? [] : null;
  const failed = !items && !!menu && !menu.loading && !!menu.error;
  return (
    <div className="space-y-5 p-7">
      <div className="flex min-w-0 items-center gap-3">
        {account && <AccountAvatar account={account} size={40} />}
        <div className="min-w-0">
          <p className="truncate text-base font-semibold text-foreground">{tr('Đã kết nối {{bot}}', { bot: name })}</p>
          {problem
            ? <Problem>{problem}</Problem>
            : <p className="text-13 text-muted-foreground">{tr('Tin khách gửi cho bot sẽ hiện trong danh sách hội thoại.')}</p>}
        </div>
      </div>

      <div className="flex min-w-0 gap-3 rounded-xl border border-border/60 px-4 py-3.5">
        <MenuIcon className="mt-0.5 size-4 flex-shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1" role="status">
          <p className="text-sm font-medium text-foreground">{tr('Menu của bot')}</p>
          {failed ? (
            <Problem>{menu.error}</Problem>
          ) : !items ? (
            <p className="mt-0.5 flex items-center gap-2 text-13 text-muted-foreground"><Spinner size={3} />{tr('Đang đồng bộ từ Telegram…')}</p>
          ) : (
            <p className="mt-0.5 text-13 leading-relaxed text-muted-foreground">
              {items.length
                ? tr('Đã đồng bộ {{count}} mục: {{names}}.', { count: items.length, names: menuNames(items) })
                : tr('Bot chưa có menu. Thêm các mục như Bảng giá, Đặt hàng để khách bấm chọn thay vì phải gõ.')}
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" className="flex-1" onClick={() => { onDone(); openBotMenuDialog({ accountId }); }}>{tr('Cài đặt menu…')}</Button>
        <Button className="flex-1" onClick={onDone}>{tr('Xong')}</Button>
      </div>
    </div>
  );
}
