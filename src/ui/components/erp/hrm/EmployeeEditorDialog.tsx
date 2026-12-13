/**
 * Add / edit employee dialog: login account, ERP profile, module permissions and per-action ERP overrides.
 * Validates on blur and on save; the first invalid field gets the focus.
 */
import React, { useState } from 'react';
import {
  Badge, Button, Checkbox, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, FormField, Input, Select,
} from '@/components/ui';
import {
  ERP_PERMISSION_GROUPS,
  ERP_PERMISSION_META,
  ERP_PERMISSIONS,
  stringifyErpPermissionOverridesToExtraJson,
  type ErpPermissionAction,
  type ErpPermissionOverrideMode,
  type ErpPermissionOverrides,
} from '../../../../models/erp/Permission';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import {
  EMPLOYEE_MODULES, ERP_ROLE_OPTIONS, buildActionPermissionState, buildEmployeeModulePermissionMap, focusField, getRoleLabel,
} from './hrmShared';

type FieldErrors = Partial<Record<'display_name' | 'username' | 'password' | 'email', string>>;

const FIELD_ORDER: Array<keyof FieldErrors> = ['display_name', 'username', 'password', 'email'];
const fieldId = (name: string) => `erp-hrm-emp-${name}`;
const SECTION_TITLE = 'text-13 font-semibold uppercase tracking-wide text-muted-foreground';

export default function EmployeeEditorDialog({ employee, profile, departments, positions, canManageEmployees, onClose, onSave }: any) {
  const hasAccount = !!employee?.employee_id;
  const hasProfile = !!profile?.employee_id;
  const isEdit = hasAccount || hasProfile;
  const [accountForm, setAccountForm] = useState<any>({
    username: employee?.username || '',
    password: '',
    display_name: employee?.display_name || '',
    role: employee?.role || 'employee',
    is_active: employee?.is_active ?? 1,
  });
  const [profileForm, setProfileForm] = useState<any>(profile ?? { erp_role: employee?.role === 'boss' ? 'owner' : 'member' });
  const [modulePermissions, setModulePermissions] = useState<Record<string, boolean>>(() => buildEmployeeModulePermissionMap(employee));
  const [actionPermissions, setActionPermissions] = useState<Record<ErpPermissionAction, 'inherit' | ErpPermissionOverrideMode>>(() => buildActionPermissionState(profile));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);

  const effectiveRole = profileForm.erp_role ?? (accountForm.role === 'boss' ? 'owner' : 'member');
  const canConfigureModulePermissions = canManageEmployees && (hasAccount || !isEdit);

  const actionOverrides = Object.entries(actionPermissions).reduce((acc, [action, mode]) => {
    if (mode === 'allow' || mode === 'deny') acc[action as ErpPermissionAction] = mode;
    return acc;
  }, {} as ErpPermissionOverrides);

  // Snapshot of the form at open: the dialog asks before closing once something was changed.
  const [initialSnapshot] = useState(() => JSON.stringify([accountForm, profileForm, modulePermissions, actionPermissions]));
  const isDirty = JSON.stringify([accountForm, profileForm, modulePermissions, actionPermissions]) !== initialSnapshot;

  const check = (name: keyof FieldErrors): string => {
    const needsAccount = !isEdit;
    if (name === 'display_name') return accountForm.display_name.trim() ? '' : tr('Nhập tên hiển thị.');
    if (name === 'username') return needsAccount && !accountForm.username.trim() ? tr('Nhập tên đăng nhập.') : '';
    if (name === 'password') return needsAccount && !accountForm.password ? tr('Nhập mật khẩu.') : '';
    const email = String(profileForm.email ?? '').trim();
    return email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? tr('Email chưa đúng định dạng.') : '';
  };
  // Without an account (profile only) the display name is not editable, so it is not required.
  const applies = (name: keyof FieldErrors) => (name === 'email' ? true : (hasAccount || !isEdit));
  const blur = (name: keyof FieldErrors) => setErrors(current => ({ ...current, [name]: applies(name) ? check(name) : '' }));

  const submit = async () => {
    const next: FieldErrors = {};
    for (const name of FIELD_ORDER) {
      const message = applies(name) ? check(name) : '';
      if (message) next[name] = message;
    }
    setErrors(next);
    const first = FIELD_ORDER.find(name => next[name]);
    if (first) { focusField(fieldId(first)); return; }
    setSaving(true);
    try {
      await onSave({
        employeeId: employee?.employee_id ?? profile?.employee_id,
        employeePatch: hasAccount
          ? { display_name: accountForm.display_name, password: accountForm.password || undefined, role: accountForm.role, is_active: accountForm.is_active }
          : !isEdit
            ? { username: accountForm.username, password: accountForm.password, display_name: accountForm.display_name, role: accountForm.role }
            : undefined,
        modulePermissionsPatch: canConfigureModulePermissions
          ? EMPLOYEE_MODULES.map(module => ({ module: module.key, can_access: !!modulePermissions[module.key] }))
          : undefined,
        profilePatch: {
          ...profileForm,
          erp_role: effectiveRole,
          extra_json: stringifyErpPermissionOverridesToExtraJson(profileForm.extra_json ?? profile?.extra_json, actionOverrides),
        },
        shouldCreateAccount: !isEdit,
        shouldUpdateAccount: hasAccount,
      });
    } finally {
      setSaving(false);
    }
  };

  const grid = 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-x-4 gap-y-[1.375rem]';

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} size="xl" className="max-w-5xl" dirty={isDirty}>
      <DialogHeader>
        <DialogTitle>{isEdit ? tr('Cập nhật nhân sự') : tr('Thêm nhân sự mới')}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <DialogBody className="space-y-8">
        <section className="space-y-4">
          <h3 className={SECTION_TITLE}>{tr('Tài khoản')}</h3>
          <div className={grid}>
            <FormField label={tr('Tên hiển thị')} htmlFor={fieldId('display_name')} error={errors.display_name} required>
              <Input
                id={fieldId('display_name')}
                invalid={!!errors.display_name}
                disabled={!hasAccount && isEdit}
                value={accountForm.display_name}
                onChange={e => setAccountForm({ ...accountForm, display_name: e.target.value })}
                onBlur={() => blur('display_name')}
              />
            </FormField>
            <FormField label={tr('Tên đăng nhập')} htmlFor={fieldId('username')} error={errors.username} required={!isEdit}>
              <Input
                id={fieldId('username')}
                invalid={!!errors.username}
                disabled={isEdit}
                value={accountForm.username}
                onChange={e => setAccountForm({ ...accountForm, username: e.target.value })}
                onBlur={() => blur('username')}
              />
            </FormField>
            <FormField
              label={isEdit ? tr('Mật khẩu mới (bỏ trống để giữ nguyên)') : tr('Mật khẩu')}
              htmlFor={fieldId('password')}
              error={errors.password}
              required={!isEdit}
            >
              <Input
                id={fieldId('password')}
                type="password"
                invalid={!!errors.password}
                disabled={!hasAccount && isEdit}
                value={accountForm.password}
                onChange={e => setAccountForm({ ...accountForm, password: e.target.value })}
                onBlur={() => blur('password')}
              />
            </FormField>
            <FormField label={tr('Vai trò tài khoản')} htmlFor={fieldId('account-role')}>
              <Select id={fieldId('account-role')} disabled={!canManageEmployees} value={accountForm.role} onChange={e => setAccountForm({ ...accountForm, role: e.target.value })}>
                <option value="employee">{tr('Nhân viên')}</option>
                <option value="boss">Boss</option>
              </Select>
            </FormField>
            {isEdit && canManageEmployees && (
              <FormField label={tr('Trạng thái')} htmlFor={fieldId('active')}>
                <Select id={fieldId('active')} value={String(accountForm.is_active)} onChange={e => setAccountForm({ ...accountForm, is_active: Number(e.target.value) })}>
                  <option value="1">{tr('Đang hoạt động')}</option>
                  <option value="0">{tr('Vô hiệu')}</option>
                </Select>
              </FormField>
            )}
          </div>
          {!hasAccount && hasProfile && (
            <p className="text-13 text-warning">{tr('Hồ sơ ERP này chưa có tài khoản đăng nhập nên chưa thể gán quyền module Deplao.')}</p>
          )}
        </section>

        <section className="space-y-4">
          <h3 className={SECTION_TITLE}>{tr('Hồ sơ ERP')}</h3>
          <div className={grid}>
            <FormField label={tr('Phòng ban')} htmlFor={fieldId('dept')}>
              <Select id={fieldId('dept')} value={profileForm.department_id ?? ''} onChange={e => setProfileForm({ ...profileForm, department_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">{tr('- không -')}</option>
                {departments.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </FormField>
            <FormField label={tr('Chức vụ')} htmlFor={fieldId('pos')}>
              <Select id={fieldId('pos')} value={profileForm.position_id ?? ''} onChange={e => setProfileForm({ ...profileForm, position_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">{tr('- không -')}</option>
                {positions.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </FormField>
            <FormField label={tr('Role ERP')} htmlFor={fieldId('erp-role')}>
              <Select id={fieldId('erp-role')} disabled={!canManageEmployees} value={profileForm.erp_role ?? 'member'} onChange={e => setProfileForm({ ...profileForm, erp_role: e.target.value })}>
                {ERP_ROLE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </Select>
            </FormField>
            <FormField label={tr('SĐT')} htmlFor={fieldId('phone')}>
              <Input id={fieldId('phone')} inputMode="tel" value={profileForm.phone ?? ''} onChange={e => setProfileForm({ ...profileForm, phone: e.target.value })} />
            </FormField>
            <FormField label={tr('Email')} htmlFor={fieldId('email')} error={errors.email}>
              <Input
                id={fieldId('email')}
                inputMode="email"
                invalid={!!errors.email}
                value={profileForm.email ?? ''}
                onChange={e => setProfileForm({ ...profileForm, email: e.target.value })}
                onBlur={() => blur('email')}
              />
            </FormField>
          </div>
        </section>

        <section className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className={SECTION_TITLE}>{tr('Quyền module Deplao')}</h3>
              <p className="mt-1 text-13 text-muted-foreground">{tr('Áp dụng cho các module ngoài ERP khi nhân viên đăng nhập.')}</p>
            </div>
            {!canConfigureModulePermissions && <Badge size="sm">{tr('Chỉ quản lý mới được chỉnh')}</Badge>}
          </div>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-3">
            {EMPLOYEE_MODULES.map(module => (
              <div key={module.key} className="rounded-lg border border-border px-4 py-3">
                <Checkbox
                  disabled={!canConfigureModulePermissions}
                  checked={!!modulePermissions[module.key]}
                  onCheckedChange={() => setModulePermissions(current => ({ ...current, [module.key]: !current[module.key] }))}
                  label={module.label}
                  description={module.desc}
                />
              </div>
            ))}
          </div>
        </section>

        <section className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className={SECTION_TITLE}>{tr('Quyền action ERP')}</h3>
              <p className="mt-1 text-13 text-muted-foreground">{trx('Role hiện tại: <0>{{v1}}</0>. Có thể ghi đè riêng từng action.', { 0: <span className="text-foreground" />, v1: getRoleLabel(effectiveRole) })}</p>
            </div>
            {!canManageEmployees && <Badge size="sm">{tr('Chỉ quản lý mới được chỉnh')}</Badge>}
          </div>
          <div className="space-y-6">
            {ERP_PERMISSION_GROUPS.map(group => (
              <div key={group.id} className="space-y-3">
                <p className="text-13 font-medium text-foreground">{group.label}</p>
                <div className="divide-y divide-border rounded-lg border border-border">
                  {group.actions.map(action => {
                    const meta = ERP_PERMISSION_META[action];
                    const inheritedAllowed = ERP_PERMISSIONS[action].includes(effectiveRole);
                    return (
                      <div key={action} className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] items-center gap-x-4 gap-y-2 px-4 py-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-foreground">{meta.label}</p>
                          <p className="text-13 text-muted-foreground">{meta.description}</p>
                          <p className="text-13 text-subtle-foreground">{trx('Mặc định theo role: {{v1}} · Role được phép: {{v2}}', { v1: inheritedAllowed ? tr('Cho phép') : tr('Chặn'), v2: ERP_PERMISSIONS[action].join(', ') })}</p>
                        </div>
                        <Select
                          disabled={!canManageEmployees}
                          value={actionPermissions[action]}
                          aria-label={meta.label}
                          onChange={e => setActionPermissions(current => ({ ...current, [action]: e.target.value as 'inherit' | ErpPermissionOverrideMode }))}
                        >
                          <option value="inherit">{tr('Kế thừa role ({{v1}})', { v1: inheritedAllowed ? tr('Cho phép') : tr('Chặn') })}</option>
                          <option value="allow">{tr('Cho phép riêng')}</option>
                          <option value="deny">{tr('Chặn riêng')}</option>
                        </Select>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>
        {(employee?.employee_id || profile?.employee_id) && <p className="text-13 text-subtle-foreground">{trx('Employee ID: {{v1}}', { v1: employee?.employee_id || profile?.employee_id })}</p>}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>{tr('Huỷ')}</Button>
        <Button loading={saving} onClick={() => { void submit(); }}>{tr('Lưu')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
