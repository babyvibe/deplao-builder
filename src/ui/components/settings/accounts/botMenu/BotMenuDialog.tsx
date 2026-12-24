/**
 * "Menu của bot" as a dialog, for the places outside Settings → Accounts: the + menu of the conversation list, a bot just
 * added, the command trigger of a workflow. Same editor; closing drops the unsaved edit (asked first), "Mở workflow" keeps it.
 */
import React, { useMemo, useState } from 'react';
import { Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle, EmptyState } from '@/components/ui';
import { MenuIcon } from '@/components/common/icons';
import { AccountAvatar } from '@/components/common/accounts/AccountAvatar';
import AccountSelect from '@/components/common/accounts/AccountSelect';
import { useAccountStore, type AccountInfo } from '@/store/accounts/accountStore';
import { closeBotMenuDialog, type BotMenuDialogRequest } from '@/store/telegram/botMenuDialogStore';
import { useBotMenu } from '@/hooks/telegram/useBotMenu';
import { isTelegramBot } from '@/lib/channels/channelHelper';
import { openWorkflowEditor } from '@/lib/workflow/openWorkflow';
import { tr } from '../../../../../shared/i18n';
import BotMenuEditor, { BotMenuSaveBar } from './BotMenuEditor';

export default function BotMenuDialog({ request }: { request: BotMenuDialogRequest }) {
  const accounts = useAccountStore((s) => s.accounts);
  const bots = useMemo(() => accounts.filter((acc) => isTelegramBot(acc.channel)), [accounts]);
  const [picked, setPicked] = useState(request.accountId);
  const bot = bots.find((acc) => acc.zalo_id === picked) ?? bots.find((acc) => acc.isConnected) ?? bots[0];
  if (bot) return <MenuOfBot request={request} bots={bots} bot={bot} onPick={setPicked} onClose={closeBotMenuDialog} />;
  // The bot was removed while the dialog was open
  return (
    <Dialog open onOpenChange={(next) => { if (!next) closeBotMenuDialog(); }} size="md">
      <DialogHeader><DialogTitle>{tr('Menu của bot')}</DialogTitle><DialogClose /></DialogHeader>
      <DialogBody><EmptyState compact icon={<MenuIcon className="size-6" />} title={tr('Chưa có tài khoản Telegram Bot nào')} /></DialogBody>
    </Dialog>
  );
}

function MenuOfBot({ request, bots, bot, onPick, onClose }: {
  request: BotMenuDialogRequest;
  bots: AccountInfo[];
  bot: AccountInfo;
  onPick: (accountId: string) => void;
  onClose: () => void;
}) {
  const editing = useBotMenu(bot.zalo_id, { openWorkflow: request.openWorkflow, onSaved: onClose });
  const { dirty, saving } = editing;
  const cancel = () => { editing.discard(); onClose(); };
  return (
    <Dialog open size="lg" dirty={dirty} onOpenChange={(next) => { if (!next && !saving) cancel(); }}>
      <DialogHeader>
        <div className="min-w-0">
          <DialogTitle>{tr('Menu của bot')}</DialogTitle>
          <DialogDescription>{tr('Danh sách khách thấy khi bấm nút Menu cạnh ô nhập. Khách bấm một mục là bot trả lời ngay.')}</DialogDescription>
        </div>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        {bots.length > 1 ? (
          <div title={dirty ? tr('Cập nhật hoặc huỷ thay đổi trước khi chọn bot khác') : undefined}>
            <AccountSelect accounts={bots} value={bot.zalo_id} disabled={dirty || saving} onChange={(id) => { if (id) onPick(id); }}
              triggerClassName="w-full" aria-label={tr('Chọn bot')} />
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-3">
            <AccountAvatar account={bot} size={40} />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-foreground">{bot.full_name || bot.zalo_id}</p>
              {bot.username && <p className="truncate text-13 text-muted-foreground">@{bot.username.replace(/^@/, '')}</p>}
            </div>
          </div>
        )}
        <BotMenuEditor key={bot.zalo_id} editing={editing} addCommand={request.addCommand}
          onOpenWorkflow={request.openWorkflow ? undefined : (id) => { onClose(); openWorkflowEditor(id); }} />
      </DialogBody>
      <DialogFooter>
        {dirty ? <BotMenuSaveBar editing={editing} onCancel={cancel} className="w-full" /> : <Button onClick={onClose}>{tr('Xong')}</Button>}
      </DialogFooter>
    </Dialog>
  );
}
