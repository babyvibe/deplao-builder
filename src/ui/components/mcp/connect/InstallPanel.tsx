/**
 * "Cài vào <agent>": what to paste into the agent (command, config or fields, always with the connection's token),
 * the one-time token, and a line that turns green when the agent makes its first call.
 * Above the steps sits the one-tap install when the agent has one: "Mở <agent> để cài" (install link, needs the token) or
 * "Tải gói cho Claude Desktop" (the .mcpb package, never holds a token); the steps stay as the way in by hand.
 * An agent found on this computer also gets "Ghi cấu hình vào <agent>": Deplao writes the entry into the agent's own config
 * file (the confirmation dialog names the file), which needs the token, so it is only offered while the token is known. On a
 * re-install (no token) the "Tạo lại token" notice says that a new token lets Deplao write the file.
 * Used by step 3 of the connect dialog and by the re-install / new token dialog.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import { CheckCircleIcon, DownloadIcon, ExternalLinkIcon } from '@/components/common/icons';
import { Notice } from '@/components/settings/settingsUi';
import { CloudSpinner } from '@/components/settings/cloud/cloudUi';
import { cn } from '@/lib/cn';
import {
  MCP_SERVER_NAME,
  MCP_TOKEN_PLACEHOLDER,
  detectMcpOs,
  getMcpAgentOrOther,
  type McpInstallContext,
} from '../../../../shared/mcp/clientCatalog';
import type { McpStatus } from '../../../../shared/mcp/types';
import { tr } from '../../../../shared/i18n';
import { CodeBlock, CopyButton, FieldRow } from '../McpUi';
import { useConnectionSeen, useMcpClients } from '../useMcpStatus';
import ConfigureAgentBlock from './ConfigureAgentBlock';
import { hasConfigWriter, writeConfigIsPrimary } from './agentConfigActions';
import {
  installLinkFor,
  openInstallLink,
  saveClaudeDesktopPackage,
  type InstallActionResult,
} from './installActions';

export interface InstallPanelProps {
  /** Agent the connection was made for (catalog id). */
  agentId: string;
  /** null = not known any more (re-install): the guide shows a placeholder and offers a new token. */
  token: string | null;
  status: McpStatus;
  /** Connection to watch for its first call. Omit to hide the waiting line. */
  connectionId?: string | null;
  /** Epoch ms: only calls after this count as "connected". */
  since: number;
  /** Any copy button in the panel was pressed (the token is in the clipboard). */
  onCopied?: () => void;
  /** The agent made its first call. */
  onSeen?: () => void;
  /** Re-install without a token: the "Tạo lại token" button. */
  onRotate?: () => void;
}

export default function InstallPanel({ agentId, token, status, connectionId, since, onCopied, onSeen, onRotate }: InstallPanelProps) {
  // "Dùng mục Khác" on an unavailable agent swaps the guide only; the connection keeps its agent id.
  const [guideAgentId, setGuideAgentId] = useState(agentId);
  const agent = getMcpAgentOrOther(guideAgentId);
  const connectedAgent = getMcpAgentOrOther(agentId);

  const ctx = useMemo<McpInstallContext>(() => ({
    url: status.url,
    token,
    serverName: MCP_SERVER_NAME,
    stdioBridge: status.stdioBridge,
    os: detectMcpOs(typeof navigator === 'undefined' ? '' : navigator.userAgent),
  }), [status.url, status.stdioBridge, token]);
  const guide = useMemo(() => agent.buildGuide(ctx), [agent, ctx]);

  const seen = useConnectionSeen(connectionId, since);
  const onSeenRef = useRef(onSeen);
  onSeenRef.current = onSeen;
  useEffect(() => { if (seen) onSeenRef.current?.(); }, [seen]);

  const swapTo = guide.unavailable?.fallbackAgentId;
  const usable = !guide.unavailable;

  // The agent as found on this computer (its config file, whether it already has the entry). The write button needs the token,
  // so without one (re-install) the notice at the bottom only says that a new token lets Deplao write the file.
  const clients = useMcpClients(usable);
  const detect = clients.find((client) => client.id === agent.id);
  const offersWrite = usable && !!token && hasConfigWriter(detect);
  // Deplao could write this agent's config, but the agent is not on this computer yet. Said only for agents whose main way in
  // is that write; the others have their install link or package above. The list reloads when the window gets the focus
  // back, so the button appears once the agent is installed and opened.
  const notFound = usable && !!token && !!detect && detect.autoConfig === true && !detect.installed && writeConfigIsPrimary(agent.id);
  // Re-install without the token, of an agent whose file Deplao can write: a new token brings the write button back.
  const writableLater = usable && !token && hasConfigWriter(detect) && !detect.configError;

  // One-tap install. An install link carries the token, so it is only offered while the token is known; the package never
  // holds one, so it is offered whenever the guide is usable (the bridge is packaged with this build).
  const installLink = useMemo(() => (usable ? installLinkFor(agent, ctx) : null), [usable, agent, ctx]);
  const offersPackage = usable && agent.kind === 'mcpb';
  const [opening, setOpening] = useState(false);
  const [openResult, setOpenResult] = useState<InstallActionResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveResult, setSaveResult] = useState<InstallActionResult | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const openAgent = async () => {
    if (opening) return;
    setOpening(true);
    setOpenResult(null);
    const result = await openInstallLink(agent, ctx);
    if (!alive.current) return;
    setOpening(false);
    setOpenResult(result);
    // The link took the token to the agent: as good as a copy, so closing the dialog needs no "chưa lưu token" question.
    if (result.ok) onCopied?.();
  };

  const savePackage = async () => {
    if (saving) return;
    setSaving(true);
    setSaveResult(null);
    const result = await saveClaudeDesktopPackage();
    if (!alive.current) return;
    setSaving(false);
    setSaveResult(result);
  };
  const openFailed = !!openResult && !openResult.ok;

  return (
    <div className="flex flex-col gap-5">
      <h3 className="text-base font-semibold text-foreground">{guide.title}</h3>

      {guide.unavailable && (
        <Notice
          tone="info"
          action={swapTo ? (
            <Button variant="secondary" size="sm" onClick={() => setGuideAgentId(swapTo)}>
              {tr('Xem mục Khác')}
            </Button>
          ) : undefined}
        >
          {guide.unavailable.message}
        </Notice>
      )}

      {installLink && (
        <div className="flex flex-col gap-2">
          <Button
            className="self-start"
            loading={opening}
            leftIcon={<ExternalLinkIcon className="size-4" />}
            onClick={() => { void openAgent(); }}
          >
            {tr('Mở {{name}} để cài', { name: agent.name })}
          </Button>
          <p role={openFailed ? 'alert' : undefined} className={cn('text-13', openFailed ? 'text-destructive' : 'text-muted-foreground')}>
            {openFailed ? openResult.message : tr('Không thấy {{name}} mở? Làm theo các bước bên dưới.', { name: agent.name })}
          </p>
        </div>
      )}

      {offersPackage && (
        <div className="flex flex-col gap-2">
          <Button
            className="self-start"
            loading={saving}
            leftIcon={<DownloadIcon className="size-4" />}
            onClick={() => { void savePackage(); }}
          >
            {tr('Tải gói cho Claude Desktop')}
          </Button>
          {saveResult && (
            <p
              role={saveResult.ok ? 'status' : 'alert'}
              className={cn('text-13', saveResult.ok ? 'text-foreground' : 'text-destructive')}
            >
              {saveResult.message}
            </p>
          )}
        </div>
      )}

      {offersWrite && (
        // The token is in the file the moment it is written: as good as a copy, so closing the dialog needs no "chưa lưu token" question.
        <ConfigureAgentBlock agent={agent} detect={detect} token={token} onWritten={onCopied} />
      )}

      {notFound && (
        <p className="text-13 text-muted-foreground">
          {tr('Chưa thấy {{name}} trên máy này. Cài và mở {{name}} một lần rồi quay lại, Deplao sẽ ghi cấu hình giúp bạn.', { name: agent.name })}
        </p>
      )}

      {guide.steps.length > 0 && (
        <ol className="flex flex-col gap-5">
          {guide.steps.map((step, index) => (
            <li key={index} className="flex gap-3">
              <span className="mt-px flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">
                {index + 1}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-2.5">
                <p className="text-sm text-foreground [overflow-wrap:anywhere]">{step.text}</p>
                {step.code && <CodeBlock code={step.code.code} label={step.code.label} onCopied={onCopied} />}
                {step.fields?.map((field) => (
                  <FieldRow key={`${field.label}:${field.value}`} label={field.label} value={field.value} onCopied={onCopied} />
                ))}
                {/* Hints can hold a long path with no spaces (the Microsoft Store folder of Claude Desktop): let it wrap. */}
                {step.hint && <p className="text-13 text-muted-foreground [overflow-wrap:anywhere]">{step.hint}</p>}
              </div>
            </li>
          ))}
        </ol>
      )}

      {usable && token && (
        <div className="flex flex-col gap-2 rounded-xl border border-border/60 bg-card p-4">
          <p className="text-sm font-medium text-foreground">{tr('Token chỉ hiện một lần')}</p>
          <p className="text-13 text-muted-foreground">
            {tr('Token là mã bí mật để agent vào được Deplao. Hãy sao chép ngay, đóng hộp thoại này rồi sẽ không xem lại được.')}
          </p>
          <FieldRow label={tr('Token')} value={token} onCopied={onCopied} />
        </div>
      )}

      {usable && !token && (
        <Notice
          tone="info"
          action={onRotate ? <Button variant="secondary" size="sm" onClick={onRotate}>{tr('Tạo lại token')}</Button> : undefined}
        >
          {writableLater
            ? tr('Token chỉ hiện một lần lúc tạo. Bấm Tạo lại token để Deplao ghi cấu hình vào {{name}} giúp bạn (token cũ sẽ ngừng dùng được).', { name: agent.name })
            : tr('Token chỉ hiện một lần lúc tạo, nên các đoạn trên đang ghi {{placeholder}}. Cần token mới thì bấm Tạo lại token (token cũ sẽ ngừng dùng được).', { placeholder: MCP_TOKEN_PLACEHOLDER })}
        </Notice>
      )}

      {usable && connectionId && (
        <p role="status" aria-live="polite" className={seen ? 'flex items-center gap-2 text-sm font-medium text-success' : 'flex items-center gap-2 text-sm text-muted-foreground'}>
          {seen ? <CheckCircleIcon className="size-4 shrink-0" /> : <CloudSpinner className="size-4 shrink-0" />}
          <span>
            {seen
              ? (seen.version
                ? tr('{{name}} đã kết nối ({{version}})', { name: connectedAgent.name, version: seen.version })
                : tr('{{name}} đã kết nối', { name: connectedAgent.name }))
              : tr('Đang chờ {{name}} kết nối…', { name: connectedAgent.name })}
          </span>
        </p>
      )}

      {usable && guide.notes.length > 0 && (
        <ul className="flex list-disc flex-col gap-1 pl-5 text-13 text-muted-foreground">
          {guide.notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}

      {usable && (
        <div className="flex flex-wrap items-center gap-2 text-13 text-muted-foreground">
          <span>{tr('Thử hỏi {{name}}:', { name: connectedAgent.name })}</span>
          <span className="text-foreground">{`“${guide.sampleQuestion}”`}</span>
          <CopyButton value={guide.sampleQuestion} />
        </div>
      )}
    </div>
  );
}
