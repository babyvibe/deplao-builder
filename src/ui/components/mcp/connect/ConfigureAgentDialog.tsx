/**
 * "Ghi cấu hình vào <agent>?": the confirmation before Deplao edits a file that belongs to another program. It names the file,
 * says the old one is kept as <name>.deplao-backup and that only the "deplao" entry is added (or replaced), and tells the person
 * to restart the agent. While it writes the button keeps its text and shows a spinner; a failure stays in the dialog, with the
 * way out (paste the config by hand, the steps are on the page behind).
 * ConfigureAgentDialogView draws it from plain props; ConfigureAgentDialog owns the saving state and makes the call.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui';
import type { McpAgent } from '../../../../shared/mcp/clientCatalog';
import type { McpClientDetect } from '../../../../shared/mcp/types';
import { tr } from '../../../../shared/i18n';
import { fileNameOf, restartHint, writeAgentConfig } from './agentConfigActions';

export interface ConfigureAgentDialogViewProps {
  open: boolean;
  agent: McpAgent;
  /** The agent as found on this computer: its config file ("~" for the home folder) and whether it already has the entry. */
  detect: McpClientDetect;
  /** Writing: the main button keeps its text and shows a spinner, nothing closes the dialog. */
  saving: boolean;
  /** Why the last try failed (a sentence, no path, no token). */
  error: string | null;
  onClose: () => void;
  onSave: () => void;
}

export function ConfigureAgentDialogView({ open, agent, detect, saving, error, onClose, onSave }: ConfigureAgentDialogViewProps) {
  const file = detect.configFile || '';
  const configured = detect.configured === true;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!next && !saving) onClose(); }}
      closeOnOverlay={!saving}
      closeOnEscape={!saving}
      size="md"
    >
      <DialogHeader>
        <DialogTitle>{tr('Ghi cấu hình vào {{name}}?', { name: agent.name })}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        <div className="flex flex-col gap-3">
          <p className="text-sm text-foreground">
            {configured
              ? tr('Tệp cấu hình của {{name}} đã có mục "deplao". Deplao thay mục đó bằng token mới, các mục khác giữ nguyên.', { name: agent.name })
              : tr('Deplao thêm mục "deplao" vào tệp cấu hình của {{name}}, các mục khác giữ nguyên.', { name: agent.name })}
          </p>
          {file && (
            <code className="block break-all rounded-lg bg-muted px-3 py-2 font-mono text-13 text-foreground" title={file}>{file}</code>
          )}
          <p className="text-13 text-muted-foreground">
            {/* Not configured yet: the file may not exist, and a new file has no old copy. */}
            {file
              ? (configured
                ? tr('Bản cũ của tệp được lưu cạnh nó với tên {{backup}}.', { backup: `${fileNameOf(file)}.deplao-backup` })
                : tr('Nếu tệp đã có, bản cũ được lưu cạnh nó với tên {{backup}}.', { backup: `${fileNameOf(file)}.deplao-backup` }))
              : (configured
                ? tr('Bản cũ của tệp được lưu cạnh nó với đuôi .deplao-backup.')
                : tr('Nếu tệp đã có, bản cũ được lưu cạnh nó với đuôi .deplao-backup.'))}
          </p>
          <p className="text-13 text-muted-foreground">{restartHint(agent.id, agent.name)}</p>
          {error && (
            <div role="alert" className="flex flex-col gap-1">
              <p className="text-13 text-destructive">{error}</p>
              <p className="text-13 text-muted-foreground">{tr('Bạn vẫn nối được bằng cách dán cấu hình theo các bước trong hướng dẫn.')}</p>
            </div>
          )}
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" disabled={saving} onClick={onClose}>{tr('Huỷ')}</Button>
        <Button autoFocus loading={saving} onClick={onSave}>{tr('Ghi cấu hình')}</Button>
      </DialogFooter>
    </Dialog>
  );
}

export interface ConfigureAgentDialogProps {
  open: boolean;
  agent: McpAgent;
  /** The agent as found on this computer. */
  detect: McpClientDetect;
  /** The token of the connection, put into the entry. It is sent to the main process once and never shown here. */
  token: string;
  onClose: () => void;
  /** The entry is written. `client` is the agent's new state. */
  onWritten: (client: McpClientDetect | undefined) => void;
}

export default function ConfigureAgentDialog({ open, agent, detect, token, onClose, onWritten }: ConfigureAgentDialogProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    const result = await writeAgentConfig(agent.id, token);
    if (!alive.current) return;
    setSaving(false);
    if (result.ok) onWritten(result.client);
    else setError(result.message);
  };

  return (
    <ConfigureAgentDialogView
      open={open}
      agent={agent}
      detect={detect}
      saving={saving}
      error={error}
      onClose={onClose}
      onSave={() => { void save(); }}
    />
  );
}
