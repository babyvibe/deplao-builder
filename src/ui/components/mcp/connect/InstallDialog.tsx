/**
 * Install guide of an existing connection ("Hướng dẫn cài lại") and the new token after "Tạo lại token".
 * The first one has no token (it was shown once, when the connection was made): the guide prints a placeholder and offers a new token.
 */
import React, { useRef, useState } from 'react';
import { Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui';
import { showConfirm } from '@/components/common/ConfirmDialog';
import type { McpConnectionView, McpStatus } from '../../../../shared/mcp/types';
import { tr } from '../../../../shared/i18n';
import InstallPanel from './InstallPanel';
import { rotateConnectionToken } from './connectionActions';

export interface InstallDialogProps {
  open: boolean;
  connection: McpConnectionView;
  /** The token to print, or null for a re-install (placeholder + "Tạo lại token"). */
  token: string | null;
  status: McpStatus;
  onClose: () => void;
  /** A new token was made: the list should refresh. */
  onChanged: () => void;
}

export default function InstallDialog({ open, connection, token: initialToken, status, onClose, onChanged }: InstallDialogProps) {
  const [token, setToken] = useState<string | null>(initialToken);
  // Bumped after a new token: the panel starts waiting for the agent again.
  const [round, setRound] = useState(0);
  const [since, setSince] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);
  const [seen, setSeen] = useState(false);
  const busy = useRef(false);

  const rotate = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const result = await rotateConnectionToken(connection);
      if (!result) return;
      setToken(result.token);
      setCopied(false);
      setSeen(false);
      setSince(Date.now());
      setRound((n) => n + 1);
      onChanged();
    } finally {
      busy.current = false;
    }
  };

  const requestClose = async () => {
    if (token && !copied && !seen) {
      const ok = await showConfirm({
        title: tr('Đóng khi chưa lưu token?'),
        message: tr('Token chỉ hiện một lần. Đóng bây giờ thì bạn phải tạo lại token mới nối được agent.'),
        confirmText: tr('Vẫn đóng'),
        cancelText: tr('Quay lại'),
        variant: 'warning',
      });
      if (!ok) return;
    }
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) void requestClose(); }} size="lg">
      <DialogHeader>
        <div className="min-w-0">
          <DialogTitle>{token ? tr('Token mới') : tr('Hướng dẫn cài lại')}</DialogTitle>
          <DialogDescription>{connection.name}</DialogDescription>
        </div>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        <InstallPanel
          key={round}
          agentId={connection.clientId}
          token={token}
          status={status}
          connectionId={connection.id}
          since={since}
          onCopied={() => setCopied(true)}
          onSeen={() => setSeen(true)}
          onRotate={() => { void rotate(); }}
        />
      </DialogBody>
      <DialogFooter>
        <Button onClick={() => { void requestClose(); }}>{tr('Xong')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
