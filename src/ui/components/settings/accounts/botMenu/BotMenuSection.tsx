/**
 * Settings → Accounts → a Telegram bot: "Menu của bot". Reads the menu from Telegram each time the bot is opened (the copy
 * kept on this machine shows at once) and writes it back with "Cập nhật lên Telegram". An unsaved edit stays while the user
 * looks at other pages. Not on employee machines: the bot token is only on the owner's.
 */
import React from 'react';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui';
import { MenuIcon, RefreshIcon } from '@/components/common/icons';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useBotMenu } from '@/hooks/telegram/useBotMenu';
import { openWorkflowEditor } from '@/lib/workflow/openWorkflow';
import { tr } from '../../../../../shared/i18n';
import { fmtWhen } from '../../cloud/cloudUi';
import { AccountSettingSection } from '../AccountSettingSection';
import BotMenuEditor, { BotMenuSaveBar } from './BotMenuEditor';

export default function BotMenuSection(props: { accountId: string; deferMs?: number }) {
  const isEmployeeMachine = useEmployeeStore((s) => s.mode) === 'employee';
  return isEmployeeMachine ? null : <OwnerSection {...props} />;
}

function OwnerSection({ accountId, deferMs }: { accountId: string; deferMs?: number }) {
  const editing = useBotMenu(accountId, { deferMs });
  const { snapshot, reading, dirty, saving } = editing;
  const readAt = snapshot?.readAt ? tr('Đọc lại từ Telegram (lần gần nhất {{time}})', { time: fmtWhen(snapshot.readAt) }) : tr('Đọc lại từ Telegram');
  return (
    <AccountSettingSection icon={<MenuIcon className="size-4" />} title={tr('Menu của bot')}
      description={tr('Danh sách khách thấy khi bấm nút Menu cạnh ô nhập. Khách bấm một mục là bot trả lời ngay.')}
      action={(
        <Button variant="ghost" size="icon-sm" title={readAt} aria-label={readAt} disabled={reading || saving} onClick={editing.reload}>
          <RefreshIcon className={cn('size-4', reading && 'animate-spin')} />
        </Button>
      )}>
      <BotMenuEditor editing={editing} onOpenWorkflow={openWorkflowEditor} />
      {/* Stays in sight while a long menu is scrolled */}
      {dirty && <BotMenuSaveBar editing={editing} onCancel={editing.discard} className="sticky bottom-0 z-10 mt-5 border-t border-border/60 bg-card py-3" />}
    </AccountSettingSection>
  );
}
