/**
 * "Ghi cấu hình vào <agent>" in the install guide: the button that lets Deplao put its entry into the agent's own config
 * file, the line under it, and the confirmation dialog it opens. Only drawn for an agent found on this computer, with a token to write.
 * Claude Code, Windsurf, Cline, Gemini CLI, Antigravity, Zed and ChatGPT have no install link, so the button is their main one; Claude
 * Desktop, Cursor, VS Code and LM Studio have "Mở … để cài" (or the package) and this is a quiet second way. A config file
 * Deplao will not touch (a symbolic link, bigger than 5 MB, not valid JSON or TOML) gets the reason instead of the button.
 * When such an agent (no other way in) is not found on this computer, InstallPanel says so in a line instead.
 */
import React, { useState } from 'react';
import { Button } from '@/components/ui';
import { CheckCircleIcon } from '@/components/common/icons';
import type { McpAgent } from '../../../../shared/mcp/clientCatalog';
import { configErrorText } from '../../../../shared/mcp/configTexts';
import type { McpClientDetect } from '../../../../shared/mcp/types';
import { tr } from '../../../../shared/i18n';
import ConfigureAgentDialog from './ConfigureAgentDialog';
import { restartHint, writeConfigIsPrimary } from './agentConfigActions';

/** The line under the button: what the button does, or (after a write) what to do next. */
export function ConfigureHint({ agent, detect, written }: { agent: McpAgent; detect: McpClientDetect; written: boolean }) {
  if (written) {
    return (
      <p role="status" className="flex items-start gap-2 text-13 font-medium text-success">
        <CheckCircleIcon className="mt-0.5 size-4 shrink-0" />
        <span>{`${tr('Đã ghi cấu hình vào {{name}}.', { name: agent.name })} ${restartHint(agent.id, agent.name)}`}</span>
      </p>
    );
  }
  return (
    <p className="text-13 text-muted-foreground">
      {detect.configured
        ? tr('{{name}} đã có mục "deplao". Ghi lại để dùng token này.', { name: agent.name })
        : tr('Deplao ghi sẵn vào tệp cấu hình của {{name}}, bạn không phải dán.', { name: agent.name })}
    </p>
  );
}

export default function ConfigureAgentBlock({ agent, detect, token, onWritten }: {
  agent: McpAgent;
  detect: McpClientDetect;
  token: string;
  /** The entry was written: the token is in the agent's file, as good as a copy. */
  onWritten?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [written, setWritten] = useState(false);
  const primary = writeConfigIsPrimary(agent.id);

  if (detect.configError) {
    return (
      <p className="text-13 text-muted-foreground">
        {`${configErrorText(detect.configError)} ${tr('Dán cấu hình theo các bước bên dưới.')}`}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <Button
        className="self-start"
        variant={primary ? 'primary' : 'ghost'}
        size={primary ? 'md' : 'sm'}
        onClick={() => setOpen(true)}
      >
        {tr('Ghi cấu hình vào {{name}}…', { name: agent.name })}
      </Button>
      <ConfigureHint agent={agent} detect={detect} written={written} />
      {open && (
        <ConfigureAgentDialog
          open
          agent={agent}
          detect={detect}
          token={token}
          onClose={() => setOpen(false)}
          onWritten={() => {
            setOpen(false);
            setWritten(true);
            onWritten?.();
          }}
        />
      )}
    </div>
  );
}
