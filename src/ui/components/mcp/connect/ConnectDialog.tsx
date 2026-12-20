/**
 * "Kết nối AI agent": 3 steps in one dialog (design.md 6.3).
 *   1. Chọn AI agent (grid of tiles)
 *   2. Cho phép AI làm gì (send mode, accounts, Nâng cao)
 *   3. Cài vào <agent> (paste command / JSON, one-time token, waits for the first call)
 * The connection is created when step 2 is submitted; its token is shown on step 3 and never again.
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui';
import { Notice } from '@/components/settings/settingsUi';
import { showConfirm } from '@/components/common/ConfirmDialog';
import { useAccountStore } from '@/store/accounts/accountStore';
import ipc from '@/lib/ipc';
import {
  MCP_SERVER_NAME,
  detectMcpOs,
  getMcpAgent,
  uniqueConnectionName,
} from '../../../../shared/mcp/clientCatalog';
import type { McpConnectionView, McpStatus } from '../../../../shared/mcp/types';
import { tr, trc } from '../../../../shared/i18n';
import { Stepper } from '../McpUi';
import { failureText, isMcpFail } from '../mcpResult';
import { useMcpClients } from '../useMcpStatus';
import AgentStep from './AgentStep';
import InstallPanel from './InstallPanel';
import PermissionsForm from './PermissionsForm';
import {
  defaultFormState,
  formToInput,
  hasErrors,
  validateForm,
  type PermissionsFormErrors,
  type PermissionsFormState,
} from './formModel';

type Step = 0 | 1 | 2;

interface Created {
  connection: McpConnectionView;
  token: string;
}

export interface ConnectDialogProps {
  open: boolean;
  onClose: () => void;
  status: McpStatus;
  /** Names of the connections that exist, to keep the default name unique. */
  existingNames: string[];
  /** Connections that exist (0 = first one: shows the "content goes to the AI provider" line). */
  connectionCount: number;
  /** Called once the connection exists (the list behind the dialog should refresh). */
  onCreated: () => void;
}

export default function ConnectDialog({ open, onClose, status, existingNames, connectionCount, onCreated }: ConnectDialogProps) {
  const accounts = useAccountStore((s) => s.accounts);
  const allAccountIds = useMemo(() => accounts.map((a) => a.zalo_id), [accounts]);
  const clients = useMcpClients(open);

  const [step, setStep] = useState<Step>(0);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [form, setForm] = useState<PermissionsFormState>(() => defaultFormState('', allAccountIds));
  const [formTouched, setFormTouched] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);
  const [errors, setErrors] = useState<PermissionsFormErrors>({});
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [agentSeen, setAgentSeen] = useState(false);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const toolsetsRef = useRef<HTMLDivElement | null>(null);

  const agent = getMcpAgent(agentId);

  // "Claude Desktop" with no stdio bridge to put in its config yet: say so on step 1, before the person goes on.
  const unavailable = useMemo(() => {
    if (!agent) return null;
    const guide = agent.buildGuide({
      url: status.url,
      token: null,
      serverName: MCP_SERVER_NAME,
      stdioBridge: status.stdioBridge,
      os: detectMcpOs(typeof navigator === 'undefined' ? '' : navigator.userAgent),
    });
    return guide.unavailable ?? null;
  }, [agent, status.url, status.stdioBridge]);

  const pickAgent = useCallback((id: string) => {
    setAgentId(id);
    setAgentError(null);
    // The default name follows the agent until the person types their own.
    if (!nameTouched) {
      const picked = getMcpAgent(id);
      if (picked) setForm((f) => ({ ...f, name: uniqueConnectionName(picked.name, existingNames) }));
    }
  }, [nameTouched, existingNames]);

  const patchForm = useCallback((patch: Partial<PermissionsFormState>) => {
    setFormTouched(true);
    if (patch.name !== undefined) setNameTouched(true);
    const next = { ...form, ...patch };
    setForm(next);
    // Clear an error as soon as its field is valid again; never raise a new one while the person is typing.
    setErrors((prev) => {
      if (!prev.name && !prev.toolsets) return prev;
      const fresh = validateForm(next);
      return { name: prev.name ? fresh.name : undefined, toolsets: prev.toolsets ? fresh.toolsets : undefined };
    });
  }, [form]);

  const goNext = () => {
    if (!agent) {
      setAgentError(tr('Chọn một AI agent để tiếp tục.'));
      return;
    }
    setStep(1);
  };

  const focusFirstError = (found: PermissionsFormErrors) => {
    if (found.toolsets) {
      toolsetsRef.current?.querySelector<HTMLElement>('[role="checkbox"]')?.focus();
    } else if (found.name) {
      nameRef.current?.focus();
    }
  };

  const submit = async () => {
    if (!agent || saving || !ipc.mcp) return;
    const found = validateForm(form);
    setErrors(found);
    if (hasErrors(found)) {
      focusFirstError(found);
      return;
    }
    setSaving(true);
    setSubmitError(null);
    try {
      const res = await ipc.mcp.connectionsCreate(formToInput(form, allAccountIds, agent.id));
      if (isMcpFail(res)) {
        setSubmitError(res.error || tr('Chưa tạo được kết nối. Thử lại nhé.'));
      } else {
        setCreated({ connection: res.connection, token: res.token });
        setStep(2);
        onCreated();
      }
    } catch (e) {
      setSubmitError(failureText(e, tr('Chưa tạo được kết nối. Thử lại nhé.')));
    } finally {
      setSaving(false);
    }
  };

  const requestClose = async () => {
    // The token is shown once: closing before it was copied (or before the agent connected) loses it.
    if (step === 2 && created && !tokenCopied && !agentSeen) {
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

  const stepLabels = [tr('Chọn AI'), tr('Quyền'), trc('bước kết nối MCP', 'Cài đặt')];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => { if (!next) void requestClose(); }}
      size="lg"
      dirty={step === 1 && formTouched}
    >
      <DialogHeader>
        <DialogTitle>{tr('Kết nối AI agent')}</DialogTitle>
        <div className="flex items-center gap-3">
          <Stepper steps={stepLabels} current={step} />
          <DialogClose />
        </div>
      </DialogHeader>

      <DialogBody>
        {step === 0 && (
          <AgentStep selectedId={agentId} onSelect={pickAgent} clients={clients} error={agentError} unavailable={unavailable} />
        )}

        {step === 1 && agent && (
          <>
            {submitError && <Notice tone="destructive">{submitError}</Notice>}
            <PermissionsForm
              value={form}
              onChange={patchForm}
              accounts={accounts}
              errors={errors}
              nameRef={nameRef}
              toolsetsRef={toolsetsRef}
              onNameBlur={() => { setErrors((prev) => ({ ...prev, name: validateForm(form).name })); }}
              agentName={agent.name}
              showProviderNote={connectionCount === 0}
            />
          </>
        )}

        {step === 2 && created && agent && (
          <InstallPanel
            agentId={agent.id}
            token={created.token}
            status={status}
            connectionId={created.connection.id}
            since={created.connection.createdAt}
            onCopied={() => setTokenCopied(true)}
            onSeen={() => setAgentSeen(true)}
          />
        )}
      </DialogBody>

      <DialogFooter>
        {step === 0 && (
          <>
            <Button variant="secondary" onClick={() => { void requestClose(); }}>{tr('Huỷ')}</Button>
            <Button onClick={goNext}>{tr('Tiếp')}</Button>
          </>
        )}
        {step === 1 && (
          <>
            <Button variant="secondary" onClick={() => setStep(0)} disabled={saving}>{tr('Quay lại')}</Button>
            <Button loading={saving} onClick={() => { void submit(); }}>{tr('Tạo kết nối')}</Button>
          </>
        )}
        {step === 2 && <Button onClick={() => { void requestClose(); }}>{tr('Xong')}</Button>}
      </DialogFooter>
    </Dialog>
  );
}
