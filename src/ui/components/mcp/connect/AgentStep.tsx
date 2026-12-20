/**
 * Step 1 of the connect dialog: "Bạn dùng AI nào?". A self-fitting grid of agent tiles (logo, name, small labels).
 * Agents found on this machine come first and say "Có trên máy"; agents that need an Internet address are listed
 * apart, greyed out, with "Sắp có". An agent found here whose config Deplao writes itself says "Một chạm" instead of
 * "Dán lệnh" / "Dán cấu hình".
 */
import React from 'react';
import { Badge, Button, ChoiceCardGroup } from '@/components/ui';
import type { BadgeVariant } from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import { cn } from '@/lib/cn';
import { MCP_AGENTS, type McpAgent, type McpAgentBadge } from '../../../../shared/mcp/clientCatalog';
import type { McpClientDetect } from '../../../../shared/mcp/types';
import { tr } from '../../../../shared/i18n';
import { AgentLogo } from '../McpUi';
import { hasConfigWriter, writeConfigIsPrimary } from './agentConfigActions';

function badgeInfo(badge: McpAgentBadge): { label: string; variant: BadgeVariant } {
  switch (badge) {
    case 'one_tap': return { label: tr('Một chạm'), variant: 'primary' };
    case 'paste_command': return { label: tr('Dán lệnh'), variant: 'default' };
    case 'paste_config': return { label: tr('Dán cấu hình'), variant: 'default' };
    case 'needs_internet': return { label: tr('Cần địa chỉ Internet'), variant: 'warning' };
    case 'coming_soon': return { label: tr('Sắp có'), variant: 'info' };
  }
}

/** Usable agents (installed ones first, "Khác" last, catalog order otherwise) and the disabled ones. */
export function splitAgents(clients: McpClientDetect[]): { usable: McpAgent[]; soon: McpAgent[] } {
  const installed = new Set(clients.filter((c) => c.installed).map((c) => c.id));
  const rank = (agent: McpAgent) => (agent.kind === 'other' ? 2 : installed.has(agent.id) ? 0 : 1);
  const usable = MCP_AGENTS
    .filter((a) => !a.disabled)
    .map((agent, index) => ({ agent, index }))
    .sort((a, b) => rank(a.agent) - rank(b.agent) || a.index - b.index)
    .map((x) => x.agent);
  return { usable, soon: MCP_AGENTS.filter((a) => a.disabled) };
}

function AgentTile({ agent, selected, tabbable, detect, onSelect }: {
  agent: McpAgent;
  selected: boolean;
  tabbable: boolean;
  detect?: McpClientDetect;
  onSelect?: () => void;
}) {
  const disabled = !!agent.disabled;
  const badges: { key: string; label: string; variant: BadgeVariant }[] = [];
  if (detect?.configured) badges.push({ key: 'configured', label: tr('Đã cài Deplao'), variant: 'success' });
  else if (detect?.installed) badges.push({ key: 'installed', label: tr('Có trên máy'), variant: 'success' });
  // Found here, and writing its config file is this agent's main way in: one tap ("Ghi cấu hình"), nothing to paste.
  const writesConfig = hasConfigWriter(detect) && !detect.configError && writeConfigIsPrimary(agent.id);
  for (const b of agent.badges) {
    const shown: McpAgentBadge = writesConfig && (b === 'paste_command' || b === 'paste_config') ? 'one_tap' : b;
    if (!badges.some((x) => x.key === shown)) badges.push({ key: shown, ...badgeInfo(shown) });
  }

  return (
    <button
      type="button"
      role={disabled ? undefined : 'radio'}
      aria-checked={disabled ? undefined : selected}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      tabIndex={disabled ? -1 : tabbable ? 0 : -1}
      onClick={onSelect}
      className={cn(
        'press flex min-w-0 flex-col items-start gap-2.5 rounded-xl border border-input bg-field p-3.5 text-left',
        'transition-[border-color,box-shadow] duration-150',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-card',
        selected ? 'border-primary ring-2 ring-primary/20' : !disabled && 'hover:border-border-strong',
        disabled && 'cursor-not-allowed opacity-[0.55]',
      )}
    >
      <span className="flex w-full min-w-0 items-center gap-3">
        <AgentLogo agentId={agent.id} size={36} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{agent.name}</span>
      </span>
      {badges.length > 0 && (
        <span className="flex flex-wrap gap-1">
          {badges.map((b) => <Badge key={b.key} size="sm" variant={b.variant}>{b.label}</Badge>)}
        </span>
      )}
    </button>
  );
}

const GRID = 'grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3';

export default function AgentStep({ selectedId, onSelect, clients, error, unavailable }: {
  selectedId: string | null;
  onSelect: (id: string) => void;
  clients: McpClientDetect[];
  /** "Chọn một AI agent để tiếp tục." after pressing Tiếp with nothing chosen. */
  error?: string | null;
  /** The chosen agent cannot be installed yet (Claude Desktop without the stdio bridge): say so and offer the generic option. */
  unavailable?: { message: string; fallbackAgentId: string } | null;
}) {
  const { usable, soon } = splitAgents(clients);
  const detectById = new Map(clients.map((c) => [c.id, c]));
  // One tile is in the Tab order: the selected one, or the first when nothing is chosen yet.
  const tabStopId = selectedId && usable.some((a) => a.id === selectedId) ? selectedId : usable[0]?.id;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm font-medium text-foreground">{tr('Bạn dùng AI nào?')}</p>
      <ChoiceCardGroup aria-label={tr('Bạn dùng AI nào?')} className={GRID}>
        {usable.map((agent) => (
          <AgentTile
            key={agent.id}
            agent={agent}
            selected={agent.id === selectedId}
            tabbable={agent.id === tabStopId}
            detect={detectById.get(agent.id)}
            onSelect={() => onSelect(agent.id)}
          />
        ))}
      </ChoiceCardGroup>
      {error && <p role="alert" className="text-13 text-destructive">{error}</p>}
      {unavailable && (
        <Notice
          tone="info"
          action={(
            <Button variant="secondary" size="sm" onClick={() => onSelect(unavailable.fallbackAgentId)}>
              {tr('Chọn mục Khác')}
            </Button>
          )}
        >
          {unavailable.message}
        </Notice>
      )}
      {soon.length > 0 && (
        <div className="flex flex-col gap-2.5">
          <p className="text-13 text-muted-foreground">{tr('Dùng qua Internet, sẽ có ở bản cập nhật sau')}</p>
          <div className={cn('grid', GRID)}>
            {soon.map((agent) => <AgentTile key={agent.id} agent={agent} selected={false} tabbable={false} />)}
          </div>
        </div>
      )}
    </div>
  );
}
