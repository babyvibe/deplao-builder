/**
 * "AI được dùng gì?" form: toolsets with their write switches, send mode, accounts, expiry and connection name, all in view
 * (nothing folded away). Shared by step 2 of the connect dialog and the Sửa quyền dialog. State lives in the parent
 * (formModel.ts); a new connection starts with everything on and the person unticks what this agent should not do.
 */
import React, { useId } from 'react';
import { Checkbox, FormField, Input, RadioGroup, Select } from '@/components/ui';
import AccountMultiDropdown from '@/components/common/accounts/AccountMultiDropdown';
import { InfoIcon } from '@/components/common/icons';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { tr, trc } from '../../../../shared/i18n';
import {
  MCP_TOOLSETS, type McpErpRole, type McpSendMode, type McpToolsetId, type McpWritePermissions,
} from '../../../../shared/mcp/types';
import { erpRoleLabel, expiryChoices, sendModeChoices, toolsetLabel, toolsetWriteKeys, toolsetWriteSwitches } from '../labels';
import { NAME_MAX, type PermissionsFormErrors, type PermissionsFormState } from './formModel';

function toolsetDescription(id: McpToolsetId): string {
  switch (id) {
    case 'chat': return tr('Đọc hội thoại, tìm tin nhắn, soạn nháp trả lời.');
    case 'contacts': return tr('Tìm và xem hồ sơ khách hàng.');
    case 'shop': return tr('Tra giá, tồn kho, đơn hàng, tiền đã về từ phần mềm bạn đã kết nối. Đọc thông tin shop đã viết cho trợ lý AI. Chỉ xem.');
    case 'erp': return tr('Xem công việc và lịch hẹn.');
    case 'workflow': return tr('Xem danh sách workflow.');
    case 'reports': return tr('Xem báo cáo số liệu.');
  }
}

export interface PermissionsFormProps {
  value: PermissionsFormState;
  onChange: (patch: Partial<PermissionsFormState>) => void;
  accounts: AccountInfo[];
  errors: PermissionsFormErrors;
  /** Focus target for "first field with an error". */
  nameRef?: React.Ref<HTMLInputElement>;
  toolsetsRef?: React.Ref<HTMLDivElement>;
  onNameBlur?: () => void;
  /** Edit dialog: adds "Giữ nguyên" to the expiry list. */
  allowKeepExpiry?: boolean;
  /** Edit dialog: what the expiry is now, shown under the field. */
  currentExpiryText?: string;
  /** Placeholder of the name field: the agent name. */
  agentName: string;
  /** First connection ever: one line saying where the chat content goes. */
  showProviderNote?: boolean;
}

export default function PermissionsForm({
  value, onChange, accounts, errors, nameRef, toolsetsRef, onNameBlur,
  allowKeepExpiry, currentExpiryText, agentName, showProviderNote,
}: PermissionsFormProps) {
  const ids = useId();
  const toolsetsLabelId = `${ids}-toolsets`;
  const sendLabelId = `${ids}-send`;
  const nameId = `${ids}-name`;
  const expiryId = `${ids}-expiry`;
  const erpRoleId = `${ids}-erp-role`;

  const chatOn = value.toolsets.includes('chat');
  const allAccountIds = accounts.map((a) => a.zalo_id);
  const allSelected = allAccountIds.length > 0 && allAccountIds.every((id) => value.accountIds.includes(id));

  const toggleToolset = (id: McpToolsetId, on: boolean) => {
    const next = MCP_TOOLSETS.filter((t) => (t === id ? on : value.toolsets.includes(t)));
    // A group switched on comes with all of its rights (like a new connection); switched off, its rights go too, so they
    // cannot come back on silently later.
    const write: McpWritePermissions = { ...value.write };
    for (const key of toolsetWriteKeys(id)) write[key] = on;
    onChange({ toolsets: next, write });
  };

  const setWrite = (key: keyof McpWritePermissions, on: boolean) => {
    onChange({ write: { ...value.write, [key]: on } });
  };

  const expiryOptions = expiryChoices();

  return (
    <>
      <div ref={toolsetsRef} role="group" aria-labelledby={toolsetsLabelId} className="flex flex-col gap-2">
        <div className="flex flex-col gap-0.5">
          <p id={toolsetsLabelId} className="text-sm font-medium text-foreground">{tr('AI được dùng gì?')}</p>
          <p className="text-13 text-muted-foreground">{tr('Bật sẵn tất cả. Bỏ chọn những gì agent này không cần.')}</p>
        </div>
        {MCP_TOOLSETS.map((id) => {
          const on = value.toolsets.includes(id);
          const switches = toolsetWriteSwitches(id);
          return (
            <div key={id} className="flex flex-col gap-2">
              <Checkbox
                checked={on}
                onCheckedChange={(next) => toggleToolset(id, next)}
                label={toolsetLabel(id)}
                description={toolsetDescription(id)}
              />
              {on && (switches.length > 0 || id === 'erp') && (
                <div className="ml-7 flex flex-col gap-3 border-l border-border pl-4">
                  {switches.map((item) => (
                    <Checkbox
                      key={item.key}
                      checked={!!value.write[item.key]}
                      onCheckedChange={(next) => setWrite(item.key, next)}
                      label={item.label}
                      description={item.description || undefined}
                    />
                  ))}
                  {id === 'erp' && (
                    <FormField label={tr('Vai trò trong Quản lý công việc')} htmlFor={erpRoleId}>
                      <Select id={erpRoleId} value={value.erpRole} onChange={(e) => onChange({ erpRole: e.target.value as McpErpRole })}>
                        {(['manager', 'member', 'guest'] as McpErpRole[]).map((role) => (
                          <option key={role} value={role}>{erpRoleLabel(role)}</option>
                        ))}
                      </Select>
                    </FormField>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {errors.toolsets && <p role="alert" className="text-13 text-destructive">{errors.toolsets}</p>}
      </div>

      <div role="group" aria-labelledby={sendLabelId} className="flex flex-col gap-2">
        <p id={sendLabelId} className="text-sm font-medium text-foreground">{tr('AI gửi tin nhắn thế nào?')}</p>
        <RadioGroup
          value={value.sendMode}
          onChange={(mode) => onChange({ sendMode: mode as McpSendMode })}
          options={sendModeChoices().map((c) => ({ value: c.value, label: c.label, description: c.description }))}
        />
        {!chatOn && (
          <p className="text-13 text-muted-foreground">{tr('Nhóm Chat đang tắt nên mục này chưa có tác dụng.')}</p>
        )}
      </div>

      <FormField
        label={tr('Tài khoản AI được dùng')}
        hint={accounts.length > 0 && allSelected ? tr('Tài khoản thêm sau này cũng được dùng.') : undefined}
      >
        {accounts.length === 0 ? (
          <p className="text-13 text-muted-foreground">{tr('Chưa có tài khoản nào. Thêm tài khoản chat rồi AI mới có gì để xem.')}</p>
        ) : (
          <AccountMultiDropdown
            accounts={accounts}
            selectedIds={value.accountIds}
            onChange={(next) => onChange({ accountIds: next })}
            fullWidth
            minSelected={1}
            allLabel={tr('Tất cả tài khoản')}
          />
        )}
      </FormField>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(14rem,1fr))] gap-x-4 gap-y-[1.375rem]">
        <FormField label={tr('Tên kết nối')} htmlFor={nameId} error={errors.name} className="min-w-0">
          <Input
            id={nameId}
            ref={nameRef}
            value={value.name}
            limit={NAME_MAX}
            placeholder={agentName}
            onChange={(e) => onChange({ name: e.target.value })}
            onBlur={onNameBlur}
          />
        </FormField>
        <FormField label={trc('ô chọn hạn dùng của kết nối', 'Hết hạn')} htmlFor={expiryId} hint={currentExpiryText} className="min-w-0">
          <Select id={expiryId} value={value.expiry} onChange={(e) => onChange({ expiry: e.target.value })}>
            {allowKeepExpiry && <option value="keep">{tr('Giữ nguyên')}</option>}
            {expiryOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </FormField>
      </div>

      {showProviderNote && (
        <p className="flex items-start gap-2 text-13 text-muted-foreground">
          <InfoIcon className="mt-0.5 size-3.5 shrink-0" />
          <span>{tr('Nội dung chat sẽ được gửi tới nhà cung cấp AI bạn chọn.')}</span>
        </p>
      )}
    </>
  );
}
