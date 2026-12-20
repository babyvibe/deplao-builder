/**
 * One connected AI agent: logo, name, status (never connected / in use / last seen / expired), permission summary,
 * the real agent name + version seen on its last call, and the ⋯ menu.
 * Memoized: the list re-renders every 30 s for the relative times, and cards only repaint when their own data or the minute changes.
 */
import React from 'react';
import { Badge, Button, DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui';
import { MoreHorizontalIcon } from '@/components/common/icons';
import { cn } from '@/lib/cn';
import { getMcpAgentOrOther } from '../../../shared/mcp/clientCatalog';
import type { McpConnectionView } from '../../../shared/mcp/types';
import { tr } from '../../../shared/i18n';
import { AgentLogo, StatusDot } from './McpUi';
import { connectionStatus, lastClientText, permissionSummary } from './labels';

export type ConnectionAction = 'reinstall' | 'edit' | 'rotate' | 'logs' | 'unconfigure' | 'revoke';

interface Props {
  connection: McpConnectionView;
  /** Current time, refreshed by the list; only its minute matters to the card. */
  now: number;
  /** The agent's own config file holds the "deplao" entry (found on this computer): the menu offers "Gỡ khỏi <agent>". */
  agentConfigured?: boolean;
  onAction: (action: ConnectionAction, connection: McpConnectionView) => void;
}

/** The entries of the ⋯ menu. "Gỡ khỏi <agent>" sits with the others and only shows while the agent's config has the entry. */
export function ConnectionMenuItems({ connection: c, agentConfigured = false, onAction }: {
  connection: McpConnectionView;
  agentConfigured?: boolean;
  onAction: (action: ConnectionAction, connection: McpConnectionView) => void;
}) {
  return (
    <>
      <DropdownMenuItem onSelect={() => onAction('reinstall', c)}>{tr('Hướng dẫn cài lại')}</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onAction('edit', c)}>{tr('Sửa quyền')}</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onAction('rotate', c)}>{tr('Tạo lại token')}</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onAction('logs', c)}>{tr('Xem nhật ký')}</DropdownMenuItem>
      {agentConfigured && (
        <DropdownMenuItem onSelect={() => onAction('unconfigure', c)}>
          {tr('Gỡ khỏi {{name}}', { name: getMcpAgentOrOther(c.clientId).name })}
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem destructive onSelect={() => onAction('revoke', c)}>{tr('Ngắt kết nối')}</DropdownMenuItem>
    </>
  );
}

function ConnectionCardImpl({ connection: c, now, agentConfigured, onAction }: Props) {
  const status = connectionStatus(c, now);
  const client = lastClientText(c);
  return (
    <li className="flex items-start gap-3.5 px-4 py-3.5">
      <AgentLogo agentId={c.clientId} size={40} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <p className="min-w-0 truncate text-sm font-medium text-foreground" title={c.name}>{c.name}</p>
          {status.kind === 'expired' ? (
            <Badge variant="warning" size="sm">{status.text}</Badge>
          ) : (
            <span className={cn('flex items-center gap-1.5 text-13', status.kind === 'active' ? 'text-success' : 'text-muted-foreground')}>
              {status.kind === 'active' && <StatusDot tone="green" />}
              {status.text}
            </span>
          )}
        </div>
        <p className="mt-0.5 text-13 text-muted-foreground">{permissionSummary(c)}</p>
        {client && <p className="mt-0.5 truncate text-13 text-muted-foreground">{tr('Agent: {{name}}', { name: client })}</p>}
      </div>
      <DropdownMenu
        align="end"
        trigger={(
          <Button variant="ghost" size="icon-sm" aria-label={tr('Thao tác với {{name}}', { name: c.name })}>
            <MoreHorizontalIcon className="size-4" />
          </Button>
        )}
      >
        <ConnectionMenuItems connection={c} agentConfigured={agentConfigured} onAction={onAction} />
      </DropdownMenu>
    </li>
  );
}

/** `now` changes every 30 s but only the minute is visible: skip the repaint when nothing the card shows changed. */
const ConnectionCard = React.memo(ConnectionCardImpl, (prev, next) =>
  prev.connection === next.connection
  && prev.onAction === next.onAction
  && !!prev.agentConfigured === !!next.agentConfigured
  && Math.floor(prev.now / 60_000) === Math.floor(next.now / 60_000));

export default ConnectionCard;
