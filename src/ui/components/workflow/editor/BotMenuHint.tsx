/**
 * Under "Lệnh chính" of the trigger "Khi user gửi lệnh cho Bot": whether customers find the command in the Menu of each bot
 * this workflow runs for, and the way to put it there. Uses the copy of the menu kept on this machine (read again whenever a
 * bot starts); the dialog reads Telegram itself. Not on employee machines: the bot token is only on the owner's.
 */
import React, { useEffect, useMemo } from 'react';
import { MenuIcon } from '@/components/common/icons';
import { useAccountStore, type AccountInfo } from '@/store/accounts/accountStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useBotMenuStore } from '@/store/telegram/botMenuStore';
import { openBotMenuDialog } from '@/store/telegram/botMenuDialogStore';
import { isTelegramBot } from '@/lib/channels/channelHelper';
import { START_COMMAND } from '@/lib/telegram/botMenuDraft';
import { trx } from '@/lib/i18n/trx';
import { botTriggerCommands } from '../../../../shared/workflow/botCommands';
import { commandProblem, privateList } from '../../../../shared/telegram/botMenu';
import { tr } from '../../../../shared/i18n';

/** A workflow for every bot of a shop with many: the first ones are enough here. */
const BOTS_SHOWN = 5;

interface Props {
  /** Of the trigger being edited. */
  config: Record<string, any>;
  workflowId?: string;
  /** Bots the workflow runs for; empty = all. */
  pageIds?: string[];
  /** The canvas as it is on screen (React Flow nodes and edges). */
  nodes?: any[];
  edges?: any[];
}

export default function BotMenuHint(props: Props) {
  const isEmployeeMachine = useEmployeeStore((s) => s.mode) === 'employee';
  return isEmployeeMachine || !props.workflowId ? null : <OwnerHint {...props} workflowId={props.workflowId} />;
}

const botName = (bot: AccountInfo): string => (bot.username ? `@${bot.username.replace(/^@/, '')}` : bot.full_name || bot.zalo_id);

function OwnerHint({ config, workflowId, pageIds, nodes = [], edges = [] }: Props & { workflowId: string }) {
  const accounts = useAccountStore((s) => s.accounts);
  const menus = useBotMenuStore((s) => s.menus);
  const names = botTriggerCommands(config);
  const [main] = names;
  const bots = useMemo(() => accounts.filter((acc) => isTelegramBot(acc.channel)
    && (!pageIds?.length || pageIds.includes(acc.zalo_id)) && (!config.accountId || config.accountId === acc.zalo_id)),
  [accounts, pageIds, config.accountId]);
  const shown = bots.slice(0, BOTS_SHOWN);
  const shownIds = shown.map((bot) => bot.zalo_id).join(',');

  useEffect(() => {
    for (const id of shownIds.split(',').filter(Boolean)) void useBotMenuStore.getState().loadKept(id);
  }, [shownIds]);

  // The workflow behind the menu editor: its commands are the items of the menu
  if (nodes.some((node) => node.data?.type === 'tgbot.trigger.command' && node.data.config?.botMenu === true)) {
    return (
      <Callout>
        {trx('Workflow này chứa câu trả lời cho Menu của bot. Thêm, đổi tên hay sắp xếp mục ở <0>Cài đặt → Tài khoản</0>, chọn bot.', { 0: <b /> })}
      </Callout>
    );
  }
  if (!main || !bots.length) return null;
  if (main === START_COMMAND) return <Callout>{tr('Telegram tự gửi lệnh này khi khách mở bot lần đầu và bấm “Bắt đầu”.')}</Callout>;
  const problem = commandProblem(main);
  if (problem) return <Callout tone="tip">{tr('Lệnh này không đưa vào menu của bot được. {{problem}}.', { problem })}</Callout>;

  const rows = shown.map((bot) => {
    const items = privateList(menus[bot.zalo_id]?.snapshot?.lists ?? [])?.commands ?? [];
    // The main command before its aliases, whatever their order in the menu
    return { bot, name: botName(bot), item: names.map((name) => items.find((entry) => entry.command === name)).find(Boolean) };
  });
  const add = (accountId: string) => openBotMenuDialog({
    accountId,
    addCommand: main,
    openWorkflow: {
      id: workflowId,
      pageIds: pageIds ?? [],
      nodes: nodes.map((node) => ({ id: node.id, type: node.data.type, label: node.data.label, position: node.position, config: node.data.config ?? {} })),
      edges: edges.map((edge) => ({ id: edge.id, source: edge.source, sourceHandle: edge.sourceHandle, target: edge.target, data: edge.data })),
    },
  });

  return (
    <Callout title={tr('Menu của bot')}>
      {rows.some((row) => !row.item) && <p>{tr('Đưa lệnh vào menu để khách bấm chọn, không phải gõ.')}</p>}
      <ul className="mt-1.5 space-y-1.5">
        {rows.map(({ bot, name, item }) => (
          <li key={bot.zalo_id} className="flex min-h-6 min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-medium wf-text" title={name}>{name}</span>
            {item ? (
              <span className="min-w-0 max-w-[60%] truncate" title={item.description}>{tr('Đã có: “{{title}}”', { title: item.description })}</span>
            ) : (
              <button type="button" className="wf-btn wf-btn--sm flex-shrink-0" onClick={() => add(bot.zalo_id)}
                title={tr('Thêm lệnh /{{command}} vào menu của {{bot}}', { command: main, bot: name })}>
                {tr('Thêm vào menu…')}
              </button>
            )}
          </li>
        ))}
      </ul>
      {bots.length > shown.length && <p className="mt-1.5">{tr('và {{count}} bot khác', { count: bots.length - shown.length })}</p>}
    </Callout>
  );
}

function Callout({ title, tone, children }: { title?: string; tone?: 'tip'; children: React.ReactNode }) {
  return (
    <div className="wf-callout mt-2" data-tone={tone}>
      <MenuIcon />
      <div className="min-w-0 flex-1">
        {title && <div className="wf-callout__title">{title}</div>}
        {children}
      </div>
    </div>
  );
}
