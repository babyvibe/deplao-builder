/** HRM → Nhân sự (employees): stat cards, flat employee table, role tree dialog, add / edit dialog. */
import React, { useEffect, useMemo, useState } from 'react';
import { useErpEmployeeStore } from '@/store/erp/erpEmployeeStore';
import { useErpPermissions, useCurrentEmployeeId } from '@/hooks/erp/useErpContext';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useAppStore } from '@/store/app/appStore';
import ipc from '@/lib/ipc';
import DataAccessor from '@/lib/data/DataAccessor';
import { withErpDeniedNotice } from '@/store/erp/erpStoreHelpers';
import { useFrameRem } from '@/hooks/layout/useFrameRem';
import { ConfirmDialog } from '../shared/ErpDialogs';
import {
  Badge, Button, Dialog, DropdownMenu, DropdownMenuItem, DialogBody, DialogClose, DialogDescription, DialogHeader, DialogTitle, EmptyState, Tooltip,
} from '@/components/ui';
import { CalendarIcon, ClockIcon, EditIcon, MoreHorizontalIcon, PlusIcon, TrashIcon, UsersIcon } from '@/components/common/icons';
import { parseErpPermissionOverridesFromExtraJson } from '../../../../models/erp/Permission';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import EmployeeEditorDialog from './EmployeeEditorDialog';
import {
  PersonCell, ROLE_TREE_ORDER, RoleBadge, STICKY_END, StatCard, TD, TH, TableFrame,
  countEnabledVisibleModules, getResolvedProfileRole, getRoleLabel, getRoleVariant,
} from './hrmShared';

interface Props {
  /** Open the "add employee" dialog right away (quick action from another screen). */
  openCreate?: boolean;
  onCreateConsumed?: () => void;
}

export default function HrmEmployeesTab({ openCreate, onCreateConsumed }: Props) {
  const perms = useErpPermissions();
  const currentEmployeeId = useCurrentEmployeeId();
  const showNotification = useAppStore(s => s.showNotification);
  const {
    profiles, departments, positions, myLeaves, pendingLeaves, loadProfiles, loadDepartments, loadPositions, loadMyLeaves, loadPendingLeaves, upsertProfile,
  } = useErpEmployeeStore();
  const { employees, loadEmployees } = useEmployeeStore();
  const isEmployeeMode = useEmployeeStore(s => s.mode === 'employee');
  const [editorState, setEditorState] = useState<{ employee?: any | null; profile?: any | null } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [roleTreeOpen, setRoleTreeOpen] = useState(false);
  // Layout follows the width of this frame, not the screen: wide >= 56rem, medium 36-56rem, narrow < 36rem
  const [frameRef, frameRem] = useFrameRem<HTMLDivElement>();
  const wide = frameRem >= 56;
  const narrow = frameRem < 36;

  const canManageEmployees = perms.can('employee.edit_others');
  const canManageDepartments = perms.can('department.manage');
  const canApprove = perms.can('leave.approve');

  useEffect(() => {
    loadProfiles(); loadDepartments(); loadPositions(); loadEmployees(); loadMyLeaves();
    if (canApprove) loadPendingLeaves();
  }, [canApprove]);

  useEffect(() => {
    if (!openCreate) return;
    if (canManageEmployees) setEditorState({ employee: null, profile: null });
    onCreateConsumed?.();
  }, [openCreate]);

  const getEmpName = (id: string) =>
    id === 'boss' ? 'Boss' : employees.find((e: any) => e.employee_id === id)?.display_name || id || '-';

  const getDeptName = (id: number | null | undefined) =>
    id ? (departments.find(d => d.id === id)?.name || '-') : '-';

  const rows = useMemo(() => {
    const byId = new Map<string, any>();
    for (const employee of employees) {
      byId.set(employee.employee_id, {
        employee,
        profile: profiles.find(p => p.employee_id === employee.employee_id) ?? null,
      });
    }
    for (const profile of profiles) {
      if (!byId.has(profile.employee_id)) byId.set(profile.employee_id, { employee: null, profile });
    }
    return Array.from(byId.values()).sort((a, b) => {
      const aName = (a.employee?.display_name || a.profile?.employee_id || '').toLowerCase();
      const bName = (b.employee?.display_name || b.profile?.employee_id || '').toLowerCase();
      return aName.localeCompare(bName, 'vi');
    });
  }, [employees, profiles]);

  // Leave figures come from the leave lists the user can see (own requests + the approval queue).
  const today = new Date().toISOString().slice(0, 10);
  const onLeaveCount = useMemo(() => {
    const ids = new Set<string>();
    for (const leave of [...myLeaves, ...pendingLeaves] as any[]) {
      if (leave.status === 'approved' && leave.start_date <= today && leave.end_date >= today) ids.add(leave.requester_id);
    }
    return ids.size;
  }, [myLeaves, pendingLeaves, today]);
  const pendingCount = canApprove ? pendingLeaves.length : (myLeaves as any[]).filter(leave => leave.status === 'pending').length;

  const roleTree = useMemo(() => {
    return ROLE_TREE_ORDER.map(role => {
      const members = rows
        .map(({ employee, profile }) => {
          if (getResolvedProfileRole(employee, profile) !== role) return null;
          const deptName = getDeptName(profile?.department_id);
          return {
            id: employee?.employee_id || profile?.employee_id,
            departmentId: profile?.department_id ?? 'unassigned',
            departmentName: deptName === '-' ? tr('Chưa gán phòng ban') : deptName,
            name: employee?.display_name || getEmpName(profile?.employee_id),
            username: employee?.username || '',
            positionName: positions.find(x => x.id === profile?.position_id)?.name || tr('Chưa gán chức vụ'),
            hasAccount: !!employee,
            moduleCount: countEnabledVisibleModules(employee),
            actionOverrideCount: Object.keys(parseErpPermissionOverridesFromExtraJson(profile?.extra_json)).length,
          };
        })
        .filter(Boolean) as RoleTreeMember[];

      const departmentMap = new Map<number | 'unassigned', { id: number | 'unassigned'; name: string; members: RoleTreeMember[] }>();
      for (const member of members) {
        const current = departmentMap.get(member.departmentId) || { id: member.departmentId, name: member.departmentName, members: [] };
        current.members.push(member);
        departmentMap.set(member.departmentId, current);
      }
      return {
        role,
        label: getRoleLabel(role),
        count: members.length,
        departments: Array.from(departmentMap.values())
          .sort((a, b) => a.name.localeCompare(b.name, 'vi'))
          .map(department => ({ ...department, members: [...department.members].sort((a, b) => a.name.localeCompare(b.name, 'vi')) })),
      };
    }).filter(branch => branch.count > 0);
  }, [departments, positions, rows, employees]);

  const handleDeleteEmployee = async (row: any) => {
    const employeeId = row.employee?.employee_id || row.profile?.employee_id;
    if (!employeeId) return;
    try {
      // Employee accounts are managed only by the owner (IPC employee:* on the employee machine runs against the local DB), so here employees only
      // delete ERP profiles (REST → owner)
      if (isEmployeeMode && !row.profile) {
        showNotification(tr('Chỉ Boss xoá được tài khoản nhân viên'), 'error');
        return;
      }
      if (row.employee && !isEmployeeMode) {
        const res = await ipc.employee?.delete?.(employeeId);
        if (!res?.success) {
          showNotification(res?.error || tr('Không thể xóa nhân viên'), 'error');
          return;
        }
      }
      if (row.profile) {
        const res: any = withErpDeniedNotice(await DataAccessor.erpDeleteProfile(employeeId));
        if (res && !res.success) {
          showNotification(res.error || tr('Không thể xóa hồ sơ ERP'), 'error');
          return;
        }
      }
      await Promise.all([loadEmployees(), loadProfiles()]);
      showNotification(tr('Đã xóa nhân viên khỏi ERP'), 'success');
    } catch (error: any) {
      showNotification(error?.message || tr('Xóa nhân viên thất bại'), 'error');
    }
  };

  const saveEditor = async ({ employeeId, employeePatch, profilePatch, modulePermissionsPatch, shouldCreateAccount, shouldUpdateAccount }: any) => {
    let resolvedEmployeeId = employeeId;
    if (isEmployeeMode) {
      // Employee machine: accounts / module permissions are managed only by the owner (IPC employee:* here runs against the local DB): only save
      // the ERP profile to the owner (REST, the owner checks edit rights / role changes)
      if (shouldCreateAccount || !resolvedEmployeeId) {
        showNotification(tr('Chỉ Boss tạo được tài khoản nhân viên mới'), 'error');
        return;
      }
      const saved = await upsertProfile(resolvedEmployeeId, profilePatch);
      if (!saved.success) {
        showNotification(saved.error || tr('Không lưu được hồ sơ'), 'error');
        return;
      }
      await Promise.all([loadEmployees(), loadProfiles()]);
      setEditorState(null);
      return;
    }
    if (shouldCreateAccount) {
      const created = await ipc.employee?.create?.(employeePatch);
      if (!created?.success || !created?.employee?.employee_id) {
        showNotification(created?.error || tr('Không thể tạo nhân sự'), 'error');
        return;
      }
      resolvedEmployeeId = created.employee.employee_id;
    } else if (resolvedEmployeeId && shouldUpdateAccount && employeePatch) {
      const updated = await ipc.employee?.update?.(resolvedEmployeeId, employeePatch);
      if (!updated?.success) {
        showNotification(updated?.error || tr('Không thể cập nhật tài khoản'), 'error');
        return;
      }
    }
    if (resolvedEmployeeId) {
      if (modulePermissionsPatch && (shouldCreateAccount || shouldUpdateAccount)) {
        const permissionRes = await ipc.employee?.setPermissions?.(resolvedEmployeeId, modulePermissionsPatch);
        if (permissionRes && !permissionRes.success) {
          showNotification(permissionRes.error || tr('Không thể cập nhật quyền module'), 'error');
          return;
        }
      }
      await upsertProfile(resolvedEmployeeId, profilePatch);
      await Promise.all([loadEmployees(), loadProfiles()]);
    }
    setEditorState(null);
  };

  const withoutProfile = employees.filter((e: any) => !profiles.find(p => p.employee_id === e.employee_id)).slice(0, 20);

  return (
    <div ref={frameRef} className="space-y-6">
      <div className={frameRem >= 40 ? 'grid grid-cols-3 gap-3' : 'grid grid-cols-1 gap-3'}>
        <StatCard icon={<UsersIcon className="size-4" />} label={tr('Tổng nhân sự')} value={rows.length} iconClassName="text-primary" />
        <StatCard icon={<CalendarIcon className="size-4" />} label={tr('Đang nghỉ phép')} value={onLeaveCount} iconClassName="text-info" />
        <StatCard icon={<ClockIcon className="size-4" />} label={tr('Đơn chờ duyệt')} value={pendingCount} iconClassName="text-warning" />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">{trx('Danh sách nhân sự ({{count}})', { count: rows.length })}</h3>
          <p className="text-13 text-muted-foreground">{trx('Dữ liệu tài khoản đồng bộ trực tiếp với mục <0>Cài đặt → Nhân viên</0>; ERP chỉ bổ sung hồ sơ nội bộ.', { 0: <span className="text-foreground/80" /> })}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => setRoleTreeOpen(true)}>{trx('Cây theo role ({{count}})', { count: roleTree.length })}</Button>
          {canManageEmployees && (
            <Button leftIcon={<PlusIcon className="size-4" />} onClick={() => setEditorState({ employee: null, profile: null })}>{tr('Thêm nhân viên…')}</Button>
          )}
        </div>
      </div>

      <TableFrame minWidth={wide ? '46rem' : '0rem'}>
        <thead className="border-b border-border">
          <tr>
            <th className={TH}>{tr('Tài khoản')}</th>
            {!narrow && <th className={TH}>{tr('Phòng ban')}</th>}
            {wide && <th className={TH}>{tr('Chức vụ')}</th>}
            {wide && <th className={TH}>{tr('SĐT')}</th>}
            {!narrow && <th className={TH}>{tr('Role')}</th>}
            <th className={`${TH} ${STICKY_END} w-px`}><span className="sr-only">{tr('Thao tác')}</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map(({ employee, profile }) => {
            const name = employee?.display_name || getEmpName(profile?.employee_id);
            const canEdit = !!((canManageEmployees || profile?.employee_id === currentEmployeeId) && (employee || profile));
            const role = getResolvedProfileRole(employee, profile);
            const positionName = positions.find(x => x.id === profile?.position_id)?.name || '-';
            const phone = profile?.phone || '-';
            // Compact layouts fold the hidden columns into one muted line under the name
            const extra = wide ? '' : [...(narrow ? [getDeptName(profile?.department_id)] : []), positionName, phone].filter(part => part && part !== '-').join(' · ');
            return (
              <tr key={employee?.employee_id || profile?.employee_id} className="group text-foreground hover:bg-muted/40">
                <td className={`${TD} min-w-0`}>
                  <PersonCell name={name} caption={employee?.username ? `@${employee.username}` : tr('Chưa có tài khoản đăng nhập')} />
                  {extra && <p className="mt-1 pl-11 text-13 text-muted-foreground">{extra}</p>}
                  <div className="mt-1 flex flex-wrap gap-1 pl-11 empty:hidden">
                    {narrow && <RoleBadge role={role} />}
                    {employee?.role === 'boss' && <Badge size="sm" variant="warning">Boss</Badge>}
                    {employee && !employee.is_active && <Badge size="sm" variant="destructive" dot>{tr('Vô hiệu')}</Badge>}
                    {!profile && <Badge size="sm" variant="warning" dot>{tr('Thiếu hồ sơ ERP')}</Badge>}
                  </div>
                </td>
                {!narrow && <td className={TD}>{getDeptName(profile?.department_id)}</td>}
                {wide && <td className={TD}>{positionName}</td>}
                {wide && <td className={TD}>{phone}</td>}
                {!narrow && (
                  <td className={TD}>
                    <RoleBadge role={role} />
                    <p className="mt-1 text-13 text-muted-foreground">
                      {trx('{{moduleCount}} module · {{actionOverrideCount}} action riêng', {
                        moduleCount: countEnabledVisibleModules(employee),
                        actionOverrideCount: Object.keys(parseErpPermissionOverridesFromExtraJson(profile?.extra_json)).length,
                      })}
                    </p>
                  </td>
                )}
                <td className={`${TD} ${STICKY_END} group-hover:bg-muted text-right`}>
                  {wide ? (
                    <div className="flex items-center justify-end gap-1">
                      {canEdit && (
                        <Tooltip content={tr('Sửa nhân sự')}>
                          <Button size="icon-sm" variant="ghost" aria-label={tr('Sửa nhân sự')} onClick={() => setEditorState({ employee, profile })}><EditIcon className="size-4" /></Button>
                        </Tooltip>
                      )}
                      {canManageEmployees && (
                        <Tooltip content={tr('Xóa nhân sự')}>
                          <Button size="icon-sm" variant="ghost" className="text-destructive" aria-label={tr('Xóa nhân sự')} onClick={() => setDeleteTarget({ employee, profile })}><TrashIcon className="size-4" /></Button>
                        </Tooltip>
                      )}
                    </div>
                  ) : (canEdit || canManageEmployees) && (
                    <DropdownMenu
                      align="end"
                      trigger={<Button size="icon-sm" variant="ghost" aria-label={tr('Thao tác')}><MoreHorizontalIcon className="size-4" /></Button>}
                    >
                      {canEdit && <DropdownMenuItem icon={<EditIcon className="size-4" />} onSelect={() => setEditorState({ employee, profile })}>{tr('Sửa nhân sự')}</DropdownMenuItem>}
                      {canManageEmployees && <DropdownMenuItem destructive icon={<TrashIcon className="size-4" />} onSelect={() => setDeleteTarget({ employee, profile })}>{tr('Xóa nhân sự')}</DropdownMenuItem>}
                    </DropdownMenu>
                  )}
                </td>
              </tr>
            );
          })}
          {rows.length === 0 && (
            <tr><td colSpan={6}><EmptyState compact icon={<UsersIcon className="size-6" />} title={tr('Chưa có nhân sự nào')} /></td></tr>
          )}
        </tbody>
      </TableFrame>

      {/* Quick "add missing ERP profiles" section */}
      {canManageDepartments && withoutProfile.length > 0 && (
        <div className="space-y-3">
          <h4 className="text-13 font-medium text-muted-foreground">{tr('Tạo hồ sơ ERP cho nhân viên đã có tài khoản')}</h4>
          <div className="flex flex-wrap gap-2">
            {withoutProfile.map((e: any) => (
              <Button key={e.employee_id} size="sm" variant="secondary" leftIcon={<PlusIcon className="size-3.5" />} onClick={() => setEditorState({ employee: e, profile: null })}>
                {e.display_name}
              </Button>
            ))}
          </div>
        </div>
      )}

      <Dialog open={roleTreeOpen} onOpenChange={open => { if (!open) setRoleTreeOpen(false); }} size="xl" className="max-w-5xl">
        <DialogHeader>
          <div className="min-w-0">
            <DialogTitle>{tr('Biểu đồ cây theo role')}</DialogTitle>
            <DialogDescription>{tr('Hiển thị cấu trúc role ERP → phòng ban → từng nhân sự để rà nhanh phân tầng nhân sự.')}</DialogDescription>
          </div>
          <DialogClose />
        </DialogHeader>
        <DialogBody>
          <RoleTreePanel roleTree={roleTree} />
        </DialogBody>
      </Dialog>

      {editorState && (
        <EmployeeEditorDialog
          employee={editorState.employee}
          profile={editorState.profile ?? (editorState.employee ? profiles.find(p => p.employee_id === editorState.employee.employee_id) : null)}
          departments={departments}
          positions={positions}
          canManageEmployees={canManageEmployees}
          onClose={() => setEditorState(null)}
          onSave={saveEditor}
        />
      )}
      {deleteTarget && (
        <ConfirmDialog
          message={tr('Xóa nhân viên "{{v1}}" khỏi hệ thống?', { v1: deleteTarget.employee?.display_name || deleteTarget.profile?.employee_id || deleteTarget.employee?.employee_id })}
          confirmLabel={tr('Xoá')}
          onConfirm={async () => {
            await handleDeleteEmployee(deleteTarget);
            setDeleteTarget(null);
          }}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}

interface RoleTreeMember {
  id: string;
  departmentId: number | 'unassigned';
  departmentName: string;
  name: string;
  username: string;
  positionName: string;
  hasAccount: boolean;
  moduleCount: number;
  actionOverrideCount: number;
}

function RoleTreePanel({ roleTree }: { roleTree: any[] }) {
  if (roleTree.length === 0) {
    return <EmptyState compact icon={<UsersIcon className="size-6" />} title={tr('Chưa có dữ liệu role để dựng cây nhân sự')} />;
  }
  return (
    <div className="space-y-4">
      <p className="text-right text-13 text-muted-foreground">{trx('{{count}} nhánh role đang có dữ liệu', { count: roleTree.length })}</p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-4">
        {roleTree.map(branch => (
          <div key={branch.role} className="rounded-xl border border-border bg-card p-6">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-13 text-muted-foreground">{tr('Role ERP')}</p>
                <p className="text-sm font-semibold text-foreground">{branch.label}</p>
              </div>
              <Badge size="sm" variant={getRoleVariant(branch.role)}>{trx('{{count}} nhân sự', { count: branch.count })}</Badge>
            </div>

            <div className="space-y-4">
              {branch.departments.map((department: any) => (
                <div key={`${branch.role}-${department.id}`} className="relative border-l border-border pl-4">
                  <span className="absolute -left-1 top-1.5 size-2 rounded-full bg-primary" />
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-medium text-foreground">{department.name}</p>
                    <Badge size="sm">{department.members.length}</Badge>
                  </div>
                  <div className="mt-2 space-y-2">
                    {department.members.map((member: any) => (
                      <div key={member.id} className="rounded-lg border border-border px-4 py-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-foreground">{member.name}</p>
                            <p className="truncate text-13 text-muted-foreground">
                              {member.username ? `@${member.username}` : tr('Chưa có tài khoản')} · {member.positionName}
                            </p>
                          </div>
                          {!member.hasAccount && <Badge size="sm" variant="warning">{tr('Thiếu tài khoản')}</Badge>}
                        </div>
                        <p className="mt-1 text-13 text-subtle-foreground">
                          {trx('{{moduleCount}} module · {{actionOverrideCount}} action riêng', { moduleCount: member.moduleCount, actionOverrideCount: member.actionOverrideCount })}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
