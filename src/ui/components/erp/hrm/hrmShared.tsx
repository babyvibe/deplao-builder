/**
 * HRM shared pieces: module / role constants, lookup helpers, and small flat building blocks
 * (page header, stat card, initials tile, filter bar, table frame).
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { Badge, type BadgeVariant } from '@/components/ui';
import { BotIcon, ChartIcon, ChatIcon, LightningIcon, LinkIcon, TrendingUpIcon, UserIcon } from '@/components/common/icons';
import {
  ERP_PERMISSIONS,
  parseErpPermissionOverridesFromExtraJson,
  type ErpPermissionAction,
  type ErpPermissionOverrideMode,
} from '../../../../models/erp/Permission';
import { tr, appLocale } from '../../../../shared/i18n';

export const EMPLOYEE_MODULES = [
  { key: 'chat', label: tr('Chat'), icon: <ChatIcon className="size-4" />, desc: tr('Gửi / nhận tin nhắn') },
  { key: 'crm', label: 'CRM', icon: <ChartIcon className="size-4" />, desc: tr('Quản lý khách hàng') },
  { key: 'workflow', label: 'Workflow', icon: <LightningIcon className="size-4" />, desc: tr('Tự động hoá') },
  { key: 'integration', label: tr('Tích hợp'), icon: <LinkIcon className="size-4" />, desc: tr('POS / Shipping / dịch vụ ngoài') },
  { key: 'analytics', label: tr('Thống kê'), icon: <TrendingUpIcon className="size-4" />, desc: tr('Báo cáo phân tích') },
  { key: 'ai_assistant', label: 'AI', icon: <BotIcon className="size-4" />, desc: tr('Trợ lý AI') },
  { key: 'settings_accounts', label: tr('QL tài khoản Zalo'), icon: <UserIcon className="size-4" />, desc: tr('Phần cài đặt tài khoản') },
  { key: 'settings_employees', label: tr('QL nhân viên'), icon: <UserIcon className="size-4" />, desc: tr('Phần cài đặt nhân viên') },
] as const;

const EMPLOYEE_MODULE_KEYS = new Set<string>(EMPLOYEE_MODULES.map(module => module.key));

export const ERP_ROLE_OPTIONS = [
  { value: 'member', label: tr('Member') },
  { value: 'admin', label: tr('Admin') },
  { value: 'manager', label: tr('Manager') },
  { value: 'owner', label: tr('Owner') },
  { value: 'guest', label: tr('Guest') },
] as const;

export const ROLE_TREE_ORDER = ['owner', 'admin', 'manager', 'member', 'guest', 'unassigned'] as const;

export function getRoleVariant(role?: string | null): BadgeVariant {
  return role === 'owner' ? 'destructive'
    : role === 'manager' ? 'warning'
    : role === 'admin' ? 'primary'
    : role === 'member' ? 'info'
    : 'default';
}

export function getRoleLabel(role?: string | null) {
  return role === 'owner' ? 'Owner'
    : role === 'admin' ? 'Admin'
    : role === 'manager' ? 'Manager'
    : role === 'member' ? 'Member'
    : role === 'guest' ? 'Guest'
    : tr('Chưa gán role');
}

export function RoleBadge({ role }: { role?: string | null }) {
  return <Badge size="sm" variant={getRoleVariant(role)}>{getRoleLabel(role)}</Badge>;
}

export function getResolvedProfileRole(employee: any, profile: any) {
  if (profile?.erp_role) return profile.erp_role;
  if (employee?.role === 'boss') return 'owner';
  if (profile) return 'member';
  return 'unassigned';
}

export function buildEmployeeModulePermissionMap(employee: any | null | undefined) {
  const result: Record<string, boolean> = {};
  EMPLOYEE_MODULES.forEach(module => { result[module.key] = false; });
  for (const permission of employee?.permissions || []) result[permission.module] = !!permission.can_access;
  return result;
}

export function countEnabledVisibleModules(employee: any | null | undefined) {
  return (employee?.permissions || []).filter((permission: any) => permission.can_access && EMPLOYEE_MODULE_KEYS.has(permission.module)).length;
}

export interface EmployeeMeta {
  employeeId: string;
  name: string;
  username: string;
  departmentId: number | null;
  departmentName: string;
  positionId: number | null;
  positionName: string;
  role: string;
}

export function buildEmployeeMetaMap(employees: any[], profiles: any[], departments: any[], positions: any[]) {
  const ids = new Set<string>();
  employees.forEach(employee => ids.add(employee.employee_id));
  profiles.forEach(profile => ids.add(profile.employee_id));

  const next = new Map<string, EmployeeMeta>();
  for (const employeeId of ids) {
    const employee = employees.find(item => item.employee_id === employeeId) ?? null;
    const profile = profiles.find(item => item.employee_id === employeeId) ?? null;
    const departmentId = profile?.department_id ?? null;
    const positionId = profile?.position_id ?? null;
    next.set(employeeId, {
      employeeId,
      name: employee?.display_name || (employeeId === 'boss' ? 'Boss' : employeeId),
      username: employee?.username || '',
      departmentId,
      departmentName: departmentId ? (departments.find((item: any) => item.id === departmentId)?.name || '-') : tr('Chưa gán phòng ban'),
      positionId,
      positionName: positionId ? (positions.find((item: any) => item.id === positionId)?.name || '-') : tr('Chưa gán chức vụ'),
      role: getResolvedProfileRole(employee, profile),
    });
  }
  return next;
}

export function matchEmployeeMeta(
  meta: { departmentId: number | null; positionId: number | null; role: string } | undefined,
  filters: { departmentId: string; positionId: string; role: string },
) {
  if (filters.departmentId && String(meta?.departmentId ?? '') !== filters.departmentId) return false;
  if (filters.positionId && String(meta?.positionId ?? '') !== filters.positionId) return false;
  return !filters.role || (meta?.role ?? 'unassigned') === filters.role;
}

export function formatDateCell(ts?: number | null) {
  if (!ts) return '-';
  return new Date(ts).toLocaleDateString(appLocale());
}

export function buildActionPermissionState(profile: any | null | undefined): Record<ErpPermissionAction, 'inherit' | ErpPermissionOverrideMode> {
  const overrides = parseErpPermissionOverridesFromExtraJson(profile?.extra_json);
  const next = {} as Record<ErpPermissionAction, 'inherit' | ErpPermissionOverrideMode>;
  for (const action of Object.keys(ERP_PERMISSIONS) as ErpPermissionAction[]) {
    next[action] = overrides[action] ?? 'inherit';
  }
  return next;
}

/** Focus the first invalid field by element id (validation on save). */
export function focusField(id?: string) {
  if (!id) return;
  requestAnimationFrame(() => document.getElementById(id)?.focus());
}

// ── Flat building blocks ─────────────────────────────────────────────────────

/** Page header: icon tile + title + subtitle on the left, actions on the right (wraps when narrow). */
export function HrmHeader({ icon, title, subtitle, actions }: { icon: React.ReactNode; title: string; subtitle: string; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-primary">{icon}</span>
        <div className="min-w-0">
          <h2 className="truncate text-15 font-semibold text-foreground">{title}</h2>
          <p className="truncate text-13 text-muted-foreground">{subtitle}</p>
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Neutral stat card: coloured icon only. */
export function StatCard({ icon, label, value, iconClassName }: { icon: React.ReactNode; label: string; value: number | string; iconClassName?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-xl border border-border bg-card p-6">
      <span className={`flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted ${iconClassName || 'text-primary'}`}>{icon}</span>
      <div className="min-w-0">
        <p className="line-clamp-2 text-13 text-muted-foreground">{label}</p>
        <p className="text-lg font-semibold leading-tight text-foreground">{value}</p>
      </div>
    </div>
  );
}

/** Round initials tile (neutral). */
export function PersonTile({ name }: { name: string }) {
  const initial = (name.trim().match(/[^\s@]/)?.[0] || '?').toUpperCase();
  return <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-13 font-medium text-foreground/80">{initial}</span>;
}

/** Card frame for tables: thin horizontal scrollbar and an edge fade while more content sits to the right. */
export function TableFrame({ children, minWidth = '40rem' }: { children: React.ReactNode; minWidth?: string }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [moreRight, setMoreRight] = useState(false);
  const update = () => {
    const el = scrollRef.current;
    if (el) setMoreRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 2);
  };
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="relative rounded-xl border border-border bg-card">
      <div ref={scrollRef} onScroll={update} className="overflow-x-auto rounded-xl [scrollbar-width:thin]">
        <table className="w-full text-sm" style={{ minWidth }}>{children}</table>
      </div>
      {moreRight && <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-8 rounded-r-xl bg-gradient-to-l from-card to-transparent" />}
    </div>
  );
}

/** Last column pinned to the right edge while the table scrolls sideways. */
export const STICKY_END = 'sticky right-0 bg-card';

export const TH = 'px-4 py-3 text-left text-13 font-medium text-muted-foreground';
export const TD = 'px-4 py-3 align-middle';

/** Wrapping filter row with a result counter on the right. */
export function FilterBar({ children, count }: { children: React.ReactNode; count?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {children}
      {count && <span className="ml-auto text-13 text-muted-foreground">{count}</span>}
    </div>
  );
}

export const FILTER_SELECT = 'w-44 max-w-full';

/** Two-line field value: name + muted caption. */
export function PersonCell({ name, caption }: { name: string; caption: string }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <PersonTile name={name} />
      <div className="min-w-0">
        <p className="truncate font-medium text-foreground">{name}</p>
        <p className="truncate text-13 text-muted-foreground">{caption}</p>
      </div>
    </div>
  );
}
