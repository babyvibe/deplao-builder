/**
 * State, validation and conversion of the "AI được làm gì?" form (step 2 of the connect dialog and the Sửa quyền dialog).
 * Pure functions: the React parts live in PermissionsForm.tsx.
 */
import { tr } from '../../../../shared/i18n';
import {
  MCP_DEFAULT_WRITE,
  MCP_TOOLSETS,
  MCP_WRITE_KEYS,
  type McpConnectionInput,
  type McpConnectionView,
  type McpErpRole,
  type McpSendMode,
  type McpToolsetId,
  type McpWritePermissions,
} from '../../../../shared/mcp/types';
import { expiryChoices, toolsetWriteKeys } from '../labels';

/** Longest connection name the server accepts. */
export const NAME_MAX = 100;

export interface PermissionsFormState {
  name: string;
  sendMode: McpSendMode;
  /** Accounts the agent may use. All accounts selected is sent as null ("every account, also future ones"). */
  accountIds: string[];
  toolsets: McpToolsetId[];
  write: McpWritePermissions;
  erpRole: McpErpRole;
  /** 'never' | '30' | '90' | '365', or 'keep' in the edit dialog (leave the expiry as it is). */
  expiry: string;
}

export interface PermissionsFormErrors {
  name?: string;
  toolsets?: string;
}

/** Every write switch on. */
export function fullWrite(): McpWritePermissions {
  const write = { ...MCP_DEFAULT_WRITE };
  for (const key of MCP_WRITE_KEYS) write[key] = true;
  return write;
}

/**
 * Defaults of a new connection made in the dialog: full access. Every toolset and every write switch on, every account, no
 * expiry, and messages go out at once ("Gửi ngay"). What the AI creates (workflows, campaigns) still stays off until the
 * person turns it on. The person picks "Hỏi trước khi gửi" or unticks what this agent should not do.
 */
export function defaultFormState(name: string, allAccountIds: string[]): PermissionsFormState {
  return {
    name,
    sendMode: 'direct',
    accountIds: allAccountIds,
    toolsets: [...MCP_TOOLSETS],
    write: fullWrite(),
    erpRole: 'manager',
    expiry: 'never',
  };
}

/** Form values of an existing connection. Account ids that no longer exist are dropped; null (every account) = all of them. */
export function formStateFromConnection(c: McpConnectionView, allAccountIds: string[]): PermissionsFormState {
  const known = new Set(allAccountIds);
  return {
    name: c.name,
    sendMode: c.sendMode,
    accountIds: c.accountIds === null ? allAccountIds : c.accountIds.filter((id) => known.has(id)),
    toolsets: MCP_TOOLSETS.filter((id) => c.toolsets.includes(id)),
    write: { ...MCP_DEFAULT_WRITE, ...c.write },
    erpRole: c.erpRole,
    expiry: 'keep',
  };
}

export function validateForm(form: PermissionsFormState): PermissionsFormErrors {
  const errors: PermissionsFormErrors = {};
  const name = form.name.trim();
  if (!name) errors.name = tr('Đặt tên cho kết nối này.');
  else if (name.length > NAME_MAX) errors.name = tr('Tên tối đa {{max}} ký tự.', { max: NAME_MAX });
  if (form.toolsets.length === 0) errors.toolsets = tr('Chọn ít nhất một nhóm công cụ.');
  return errors;
}

export function hasErrors(errors: PermissionsFormErrors): boolean {
  return !!(errors.name || errors.toolsets);
}

/** Selected accounts as the contract wants them: null when the person picked every account (or there is none to pick). */
export function accountsForSave(selected: string[], allAccountIds: string[]): string[] | null {
  if (allAccountIds.length === 0) return null;
  const chosen = new Set(selected.filter((id) => allAccountIds.includes(id)));
  return allAccountIds.every((id) => chosen.has(id)) ? null : allAccountIds.filter((id) => chosen.has(id));
}

/** Write switches only count for toolsets that are on. */
function effectiveWrite(form: PermissionsFormState): McpWritePermissions {
  const write: McpWritePermissions = { ...MCP_DEFAULT_WRITE };
  for (const id of form.toolsets) {
    for (const key of toolsetWriteKeys(id)) write[key] = !!form.write[key];
  }
  return write;
}

function orderedToolsets(form: PermissionsFormState): McpToolsetId[] {
  return MCP_TOOLSETS.filter((id) => form.toolsets.includes(id));
}

function expiryToMs(expiry: string, now: number): number | null {
  const choice = expiryChoices().find((c) => c.value === expiry);
  return choice && choice.days ? now + choice.days * 86_400_000 : null;
}

/** Body of mcp:connections:create. */
export function formToInput(form: PermissionsFormState, allAccountIds: string[], clientId: string, now: number = Date.now()): McpConnectionInput {
  return {
    name: form.name.trim(),
    clientId,
    toolsets: orderedToolsets(form),
    write: effectiveWrite(form),
    sendMode: form.sendMode,
    accountIds: accountsForSave(form.accountIds, allAccountIds),
    erpRole: form.erpRole,
    rateLimitPerMin: 0,
    expiresAt: expiryToMs(form.expiry, now),
  };
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

/** Only the fields that differ from `original`. An empty object means nothing changed. */
export function formToPatch(
  form: PermissionsFormState,
  original: McpConnectionView,
  allAccountIds: string[],
  now: number = Date.now(),
): Partial<McpConnectionInput> {
  const patch: Partial<McpConnectionInput> = {};
  const name = form.name.trim();
  if (name !== original.name) patch.name = name;

  const toolsets = orderedToolsets(form);
  if (!sameSet(toolsets, original.toolsets)) patch.toolsets = toolsets;

  const write = effectiveWrite(form);
  if ((Object.keys(write) as (keyof McpWritePermissions)[]).some((k) => write[k] !== !!original.write[k])) patch.write = write;

  if (form.sendMode !== original.sendMode) patch.sendMode = form.sendMode;

  const accountIds = accountsForSave(form.accountIds, allAccountIds);
  const before = original.accountIds;
  const accountsChanged = accountIds === null || before === null ? accountIds !== before : !sameSet(accountIds, before);
  if (accountsChanged) patch.accountIds = accountIds;

  if (form.erpRole !== original.erpRole) patch.erpRole = form.erpRole;
  if (form.expiry !== 'keep') {
    const expiresAt = expiryToMs(form.expiry, now);
    if (expiresAt !== original.expiresAt) patch.expiresAt = expiresAt;
  }
  return patch;
}
