/**
 * "Sửa quyền": the same form as step 2 of the connect dialog, filled with the connection's current values.
 * Saves only the fields that changed. When the tool list changes, says the agent has to be restarted to see it.
 */
import React, { useMemo, useRef, useState } from 'react';
import { Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import ipc from '@/lib/ipc';
import { getMcpAgentOrOther } from '../../../../shared/mcp/clientCatalog';
import type { McpConnectionView } from '../../../../shared/mcp/types';
import { formatDate, tr } from '../../../../shared/i18n';
import { failureText, isMcpFail } from '../mcpResult';
import PermissionsForm from './PermissionsForm';
import {
  formStateFromConnection,
  formToPatch,
  hasErrors,
  validateForm,
  type PermissionsFormErrors,
  type PermissionsFormState,
} from './formModel';

export interface EditPermissionsDialogProps {
  open: boolean;
  connection: McpConnectionView;
  onClose: () => void;
  /** Saved: the list should refresh. */
  onSaved: () => void;
}

export default function EditPermissionsDialog({ open, connection, onClose, onSaved }: EditPermissionsDialogProps) {
  const accounts = useAccountStore((s) => s.accounts);
  const allAccountIds = useMemo(() => accounts.map((a) => a.zalo_id), [accounts]);
  const agent = getMcpAgentOrOther(connection.clientId);

  const [form, setForm] = useState<PermissionsFormState>(() => formStateFromConnection(connection, allAccountIds));
  const [touched, setTouched] = useState(false);
  const [errors, setErrors] = useState<PermissionsFormErrors>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Set after a save that changed the tool list. */
  const [restartHint, setRestartHint] = useState(false);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const toolsetsRef = useRef<HTMLDivElement | null>(null);

  const patchForm = (patch: Partial<PermissionsFormState>) => {
    setTouched(true);
    const next = { ...form, ...patch };
    setForm(next);
    setErrors((prev) => {
      if (!prev.name && !prev.toolsets) return prev;
      const fresh = validateForm(next);
      return { name: prev.name ? fresh.name : undefined, toolsets: prev.toolsets ? fresh.toolsets : undefined };
    });
  };

  const save = async () => {
    if (saving || !ipc.mcp) return;
    const found = validateForm(form);
    setErrors(found);
    if (hasErrors(found)) {
      if (found.toolsets) toolsetsRef.current?.querySelector<HTMLElement>('[role="checkbox"]')?.focus();
      else nameRef.current?.focus();
      return;
    }
    const patch = formToPatch(form, connection, allAccountIds);
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await ipc.mcp.connectionsUpdate(connection.id, patch);
      if (isMcpFail(res)) {
        setError(res.error || tr('Chưa lưu được. Thử lại nhé.'));
      } else {
        onSaved();
        // The agent lists its tools once when it connects: a changed tool list shows after it restarts.
        if (patch.toolsets || patch.write || patch.sendMode) {
          setRestartHint(true);
        } else {
          useAppStore.getState().showNotification(tr('Đã lưu'), 'success');
          onClose();
        }
      }
    } catch (e) {
      setError(failureText(e, tr('Chưa lưu được. Thử lại nhé.')));
    } finally {
      setSaving(false);
    }
  };

  const currentExpiryText = connection.expiresAt
    ? tr('Hiện hết hạn vào {{when}}.', { when: formatDate(connection.expiresAt, { day: '2-digit', month: '2-digit', year: 'numeric' }) })
    : tr('Hiện không hết hạn.');

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }} size="lg" dirty={touched && !restartHint}>
      <DialogHeader>
        <div className="min-w-0">
          <DialogTitle>{tr('Sửa quyền')}</DialogTitle>
          <DialogDescription>{connection.name}</DialogDescription>
        </div>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        {restartHint ? (
          <Notice tone="success" title={tr('Đã lưu')}>
            {tr('Khởi động lại {{name}} để thấy công cụ mới.', { name: agent.name })}
          </Notice>
        ) : (
          <>
            {error && <Notice tone="destructive">{error}</Notice>}
            <PermissionsForm
              value={form}
              onChange={patchForm}
              accounts={accounts}
              errors={errors}
              nameRef={nameRef}
              toolsetsRef={toolsetsRef}
              onNameBlur={() => setErrors((prev) => ({ ...prev, name: validateForm(form).name }))}
              allowKeepExpiry
              currentExpiryText={currentExpiryText}
              agentName={agent.name}
            />
          </>
        )}
      </DialogBody>
      <DialogFooter>
        {restartHint ? (
          <Button onClick={onClose}>{tr('Xong')}</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={saving}>{tr('Huỷ')}</Button>
            <Button loading={saving} onClick={() => { void save(); }}>{tr('Lưu')}</Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}
