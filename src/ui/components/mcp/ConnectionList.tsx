/**
 * "AI agent đã kết nối": the connection cards and the "Kết nối AI agent…" button that opens the 3-step dialog.
 */
import React, { useMemo } from 'react';
import { Button, EmptyState, Tooltip } from '@/components/ui';
import { PlusIcon } from '@/components/common/icons';
import { CloudSpinner } from '@/components/settings/cloud/cloudUi';
import { Notice, SettingsSection } from '@/components/settings/settingsUi';
import type { McpClientDetect, McpConnectionView } from '../../../shared/mcp/types';
import { tr } from '../../../shared/i18n';
import ConnectionCard, { type ConnectionAction } from './ConnectionCard';
import { McpIcon } from './McpIcon';
import type { McpLoadError } from './useMcpStatus';

const NO_CLIENTS: McpClientDetect[] = [];

/** The agents found on this computer whose config already has the "deplao" entry: their cards offer "Gỡ khỏi <agent>". */
export function configuredAgentIds(clients: McpClientDetect[]): Set<string> {
  return new Set(clients.filter((c) => c.installed && c.configured).map((c) => c.id));
}

export default function ConnectionList({ connections, loaded, error, running, now, clients = NO_CLIENTS, onConnect, onAction, onRetry }: {
  connections: McpConnectionView[];
  loaded: boolean;
  error: McpLoadError | null;
  /** The listener is open: without it a new agent could not connect, so the button waits. */
  running: boolean;
  now: number;
  /** The agents found on this computer: a card whose agent already has the "deplao" entry offers "Gỡ khỏi <agent>". */
  clients?: McpClientDetect[];
  onConnect: () => void;
  onAction: (action: ConnectionAction, connection: McpConnectionView) => void;
  onRetry: () => void;
}) {
  const configuredAgents = useMemo(() => configuredAgentIds(clients), [clients]);
  const connectButton = (
    <Button leftIcon={<PlusIcon className="size-3.5" />} disabled={!running} onClick={onConnect}>
      {tr('Kết nối AI agent…')}
    </Button>
  );

  return (
    <SettingsSection
      title={tr('AI agent đã kết nối')}
      flush
      action={running ? connectButton : <Tooltip content={tr('Máy chủ MCP chưa chạy. Xem thông báo ở trên.')}>{connectButton}</Tooltip>}
    >
      {error && (
        <div className="p-3">
          <Notice tone="destructive" action={<Button variant="secondary" size="sm" onClick={onRetry}>{tr('Thử lại')}</Button>}>
            {tr('Chưa tải được danh sách kết nối: {{message}}', { message: error.message })}
          </Notice>
        </div>
      )}
      {!loaded && !error ? (
        <div className="flex justify-center py-8"><CloudSpinner /></div>
      ) : connections.length === 0 ? (
        // A failed load is not "no connections": the error above says what went wrong.
        error ? null : (
          <EmptyState
            compact
            icon={<McpIcon className="size-6" />}
            title={tr('Chưa có AI agent nào kết nối')}
            description={tr('Bấm "Kết nối AI agent" để Claude, ChatGPT, Gemini CLI, Cursor, VS Code… làm việc với Deplao.')}
          />
        )
      ) : (
        <ul className="divide-y divide-border/60">
          {connections.map((c) => (
            <ConnectionCard key={c.id} connection={c} now={now} agentConfigured={configuredAgents.has(c.clientId)} onAction={onAction} />
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}
