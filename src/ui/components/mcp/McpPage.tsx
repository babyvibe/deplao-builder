/**
 * Tools → Kết nối AI Agent (MCP): lets AI agents (Claude, ChatGPT, Gemini CLI, Cursor, VS Code…) work with Deplao through its MCP server.
 * Off: the intro (use cases as slides) and one button. On: tabs Kết nối (status + connected agents), Nhật ký, Cài đặt and
 * Giới thiệu (the same intro, to read again).
 * Design: docs/mcp/design.md section 6. Data and actions go through ipc.mcp (src/shared/mcp/types.ts).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { ActivityIcon, LinkIcon, SettingsIcon, SparklesIcon } from '@/components/common/icons';
import { Notice, SettingsPage } from '@/components/settings/settingsUi';
import { CloudSpinner } from '@/components/settings/cloud/cloudUi';
import { useAppStore } from '@/store/app/appStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import ipc from '@/lib/ipc';
import type { McpConnectionView } from '../../../shared/mcp/types';
import { tr, trc } from '../../../shared/i18n';
import ConnectionList from './ConnectionList';
import type { ConnectionAction } from './ConnectionCard';
import McpIntro, { McpIntroContent } from './McpIntro';
import McpLogsPanel from './McpLogsPanel';
import McpSettingsPanel from './McpSettingsPanel';
import { CopyButton, StatusDot } from './McpUi';
import ConnectDialog from './connect/ConnectDialog';
import EditPermissionsDialog from './connect/EditPermissionsDialog';
import InstallDialog from './connect/InstallDialog';
import { removeAgentConfig } from './connect/agentConfigActions';
import { revokeConnection, rotateConnectionToken } from './connect/connectionActions';
import { describeServerError } from './labels';
import { failureText, isMcpFail } from './mcpResult';
import { useMcpClients, useMcpConnections, useMcpStatus, useNow } from './useMcpStatus';

type DialogState =
  | { kind: 'connect' }
  | { kind: 'edit'; connection: McpConnectionView }
  | { kind: 'install'; connection: McpConnectionView; token: string | null }
  | null;

export type McpTab = 'connections' | 'logs' | 'settings' | 'intro';
const MCP_TABS: McpTab[] = ['connections', 'logs', 'settings', 'intro'];

/** The tab open last, kept while the app runs (like the Internet & Cloud page). */
let rememberedTab: McpTab = 'connections';

/** The scrolling page frame shared by every state. */
function PageFrame({ actions, children }: { actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="h-full overflow-y-auto">
      <SettingsPage
        title={tr('Kết nối AI Agent (MCP)')}
        description={tr('Cho Claude, ChatGPT, Gemini CLI, Cursor, VS Code… làm việc với Deplao.')}
        actions={actions}
      >
        {children}
      </SettingsPage>
    </div>
  );
}

export default function McpPage() {
  const employeeMode = useEmployeeStore((s) => s.mode) === 'employee';
  if (!ipc.mcp) {
    return (
      <PageFrame>
        <Notice tone="warning">{tr('Bản app này chưa có phần Kết nối AI Agent. Hãy cập nhật app lên bản mới.')}</Notice>
      </PageFrame>
    );
  }
  if (employeeMode) {
    return (
      <PageFrame>
        <Notice tone="info">{tr('Kết nối AI Agent chỉ dùng trên máy của chủ cửa hàng.')}</Notice>
      </PageFrame>
    );
  }
  return <McpPageBody />;
}

function McpPageBody() {
  const showNotification = useAppStore((s) => s.showNotification);
  const { status, error, loading, refresh, applyStatus } = useMcpStatus();
  const enabled = !!status?.enabled;
  const { connections, loaded, error: connectionsError, refresh: refreshConnections } = useMcpConnections(enabled);
  // The agents on this computer: a card whose agent has the "deplao" entry in its config offers "Gỡ khỏi <agent>".
  const clients = useMcpClients(enabled);
  const clientsRef = useRef(clients);
  clientsRef.current = clients;
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [logFilter, setLogFilter] = useState('');
  const [tab, setTabState] = useState<McpTab>(rememberedTab);

  const setTab = useCallback((next: string) => {
    const value = MCP_TABS.includes(next as McpTab) ? (next as McpTab) : 'connections';
    rememberedTab = value;
    setTabState(value);
  }, []);

  // A connection that was cut disappears from the list: its log filter must not keep pointing at it.
  useEffect(() => {
    if (logFilter && loaded && !connections.some((c) => c.id === logFilter)) setLogFilter('');
  }, [logFilter, loaded, connections]);

  const setEnabled = async (next: boolean, thenConnect = false) => {
    if (busy || !ipc.mcp) return;
    setBusy(true);
    try {
      const res = await ipc.mcp.setEnabled(next);
      if (isMcpFail(res)) {
        showNotification(res.error || tr('Chưa đổi được. Thử lại nhé.'), 'error');
      } else {
        applyStatus(res.status);
        // Just switched on from the intro: show the agents, not the intro again.
        if (next && !enabled) setTab('connections');
        if (next && thenConnect && res.status.running) setDialog({ kind: 'connect' });
      }
    } catch (e) {
      showNotification(failureText(e, tr('Chưa đổi được. Thử lại nhé.')), 'error');
    } finally {
      setBusy(false);
    }
  };

  const onAction = useCallback(async (action: ConnectionAction, connection: McpConnectionView) => {
    switch (action) {
      case 'reinstall':
        setDialog({ kind: 'install', connection, token: null });
        break;
      case 'edit':
        setDialog({ kind: 'edit', connection });
        break;
      case 'rotate': {
        const result = await rotateConnectionToken(connection);
        if (result) {
          void refreshConnections();
          setDialog({ kind: 'install', connection: result.connection, token: result.token });
        }
        break;
      }
      case 'logs':
        setLogFilter(connection.id);
        setTab('logs');
        break;
      case 'unconfigure':
        // The list of agents reloads by itself when the entry is gone (notifyClientsChanged).
        await removeAgentConfig(connection.clientId, clientsRef.current.find((c) => c.id === connection.clientId)?.configFile);
        break;
      case 'revoke':
        if (await revokeConnection(connection)) {
          void refreshConnections();
          void refresh();
        }
        break;
    }
  }, [refreshConnections, refresh, setTab]);

  const closeDialog = useCallback(() => setDialog(null), []);
  const openConnect = useCallback(() => setDialog({ kind: 'connect' }), []);

  // First load: nothing to show yet.
  if (!status && loading) {
    return <PageFrame><div className="flex justify-center py-16"><CloudSpinner className="size-5" /></div></PageFrame>;
  }
  if (!status) {
    return (
      <PageFrame>
        <Notice
          tone="destructive"
          action={<Button variant="secondary" size="sm" onClick={() => { void refresh(); }}>{tr('Thử lại')}</Button>}
        >
          {describeServerError(error?.code, error?.message || '')}
        </Notice>
      </PageFrame>
    );
  }

  const retentionDays = Number(status.settings.mcp_log_retention_days) || 30;

  return (
    <PageFrame
      actions={(
        <Switch
          checked={enabled}
          disabled={busy}
          onCheckedChange={(next) => { void setEnabled(next); }}
          label={tr('Bật MCP')}
        />
      )}
    >
      {!enabled ? (
        <McpIntro existingConnections={status.connections} busy={busy} onEnable={(connect) => { void setEnabled(true, connect); }} />
      ) : (
        <div className="space-y-5">
          {status.error && (
            <Notice
              tone="destructive"
              title={tr('MCP chưa chạy')}
              action={(
                <>
                  {status.error.code === 'PORT_IN_USE' && tab !== 'settings' && (
                    <Button variant="secondary" size="sm" onClick={() => setTab('settings')}>{tr('Đổi cổng')}</Button>
                  )}
                  <Button variant="secondary" size="sm" loading={busy} onClick={() => { void setEnabled(true); }}>{tr('Thử lại')}</Button>
                </>
              )}
            >
              {describeServerError(status.error.code, status.error.message, status.port)}
            </Notice>
          )}

          <Tabs value={tab} onValueChange={setTab}>
            <TabsList aria-label={tr('Kết nối AI Agent')}>
              <TabsTrigger value="connections" icon={<LinkIcon />} count={connections.length > 0 ? connections.length : undefined}>
                {trc('tab trang Kết nối AI', 'Kết nối')}
              </TabsTrigger>
              <TabsTrigger value="logs" icon={<ActivityIcon />}>{tr('Nhật ký')}</TabsTrigger>
              <TabsTrigger value="settings" icon={<SettingsIcon />}>{tr('Cài đặt')}</TabsTrigger>
              <TabsTrigger value="intro" icon={<SparklesIcon />}>{tr('Giới thiệu')}</TabsTrigger>
            </TabsList>

            <TabsContent value="connections" className="mt-5 space-y-5">
              {!status.error && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border/60 bg-card px-4 py-3">
                  <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <StatusDot tone={status.running ? 'green' : 'grey'} />
                    {status.running ? tr('Đang chạy') : tr('Đang bật')}
                  </span>
                  <code className="min-w-0 truncate rounded-md bg-muted px-2 py-1 font-mono text-xs text-foreground" title={status.url}>{status.url}</code>
                  <CopyButton value={status.url} />
                </div>
              )}
              <ConnectionList
                connections={connections}
                loaded={loaded}
                error={connectionsError}
                running={status.running}
                now={now}
                clients={clients}
                onConnect={openConnect}
                onAction={onAction}
                onRetry={() => { void refreshConnections(); }}
              />
            </TabsContent>

            <TabsContent value="logs" className="mt-5">
              <McpLogsPanel
                connections={connections}
                filterId={logFilter}
                onFilterChange={setLogFilter}
                retentionDays={retentionDays}
                enabled={enabled}
              />
            </TabsContent>

            <TabsContent value="settings" className="mt-5">
              <McpSettingsPanel
                status={status}
                onStatus={applyStatus}
                onRevokedAll={() => { void refreshConnections(); void refresh(); }}
              />
            </TabsContent>

            <TabsContent value="intro" className="mt-5">
              <McpIntroContent
                cta={<Button disabled={!status.running} onClick={openConnect}>{tr('Kết nối AI agent…')}</Button>}
              />
            </TabsContent>
          </Tabs>
        </div>
      )}

      {dialog?.kind === 'connect' && (
        <ConnectDialog
          open
          onClose={closeDialog}
          status={status}
          existingNames={connections.map((c) => c.name)}
          connectionCount={connections.length}
          onCreated={() => { void refreshConnections(); void refresh(); }}
        />
      )}
      {dialog?.kind === 'edit' && (
        <EditPermissionsDialog
          open
          connection={dialog.connection}
          onClose={closeDialog}
          onSaved={() => { void refreshConnections(); }}
        />
      )}
      {dialog?.kind === 'install' && (
        <InstallDialog
          open
          connection={dialog.connection}
          token={dialog.token}
          status={status}
          onClose={closeDialog}
          onChanged={() => { void refreshConnections(); }}
        />
      )}
    </PageFrame>
  );
}
