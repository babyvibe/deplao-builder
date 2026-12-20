import { useCallback, useEffect, useState } from 'react';
import ipc from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useFeatureVisibilityStore } from '@/store/app/featureVisibilityStore';
import { useErpPermissions } from '@/hooks/erp/useErpContext';
import { hasUnseenSettingsTabs, markFeatureSeen, useFeatureSeen } from '@/lib/app/settingsSeenTabs';
import { tr } from '../../../../shared/i18n';

type ViewId = Parameters<ReturnType<typeof useAppStore.getState>['setView']>[0];

export interface MainNavItem {
  id: string;
  /** NavIcon name */
  icon: string;
  label: string;
  active: boolean;
  onSelect: () => void;
  dot?: boolean;
}

export type MainNavEntry =
  | ({ kind: 'item' } & MainNavItem)
  | { kind: 'group'; id: string; icon: string; label: string; active: boolean; dot: boolean; items: MainNavItem[] };

/** Main menu entries (permissions, feature visibility and "new" dots applied), shared by the left rail and the full view's top bar. */
export function useMainNav(): MainNavEntry[] {
  const view = useAppStore(s => s.view);
  const setView = useAppStore(s => s.setView);
  const openPluginHub = useAppStore(s => s.openPluginHub);
  const crmRequestUnseenByAccount = useAppStore(s => s.crmRequestUnseenByAccount);
  const previewEmployeeId = useEmployeeStore(s => s.previewEmployeeId);
  const empMode = useEmployeeStore(s => s.mode);
  // Subscribe so the menu re-renders when permissions / employees list changes
  const empPermissions = useEmployeeStore(s => s.permissions);
  const employees = useEmployeeStore(s => s.employees);
  const featureVisibility = useFeatureVisibilityStore(state => state.enabled);

  const hasPerm = useCallback((module: string) => {
    if (module === 'dashboard') return true;

    // Boss preview mode: use previewed employee's permissions
    if (empMode !== 'employee' && previewEmployeeId) {
      const emp = employees.find((e: any) => e.employee_id === previewEmployeeId);
      const perm = emp?.permissions?.find((p: any) => p.module === module);
      return perm ? !!perm.can_access : false;
    }

    // Boss/standalone has full access
    if (empMode !== 'employee') return true;

    // Real employee mode
    return !!empPermissions[module];
  }, [empMode, previewEmployeeId, employees, empPermissions]);
  // ERP-specific permission check (role-based, independent from Zalo ACL).
  const { can: canErp } = useErpPermissions();
  const canErpAccess = canErp('erp.access');

  const hasNewCRMRequests = Object.values(crmRequestUnseenByAccount || {}).some(Boolean);

  // Red dot for CRM → Groups → Scan members (not viewed yet)
  const hasScanNewDot = (() => {
    try { return localStorage.getItem('scanTabSeen') !== 'true'; } catch { return false; }
  })();

  // Red dot on the Settings button - turned off once the user has seen all the important tabs
  const [hasNewSettings, setHasNewSettings] = useState(() => hasUnseenSettingsTabs());
  useEffect(() => {
    const handler = () => setHasNewSettings(hasUnseenSettingsTabs());
    window.addEventListener('settings:tabSeen', handler);
    return () => window.removeEventListener('settings:tabSeen', handler);
  }, []);

  // "mới" (new) red dot on Tools → Apps, API & Webhook: turned off once the Apps page has been opened (view 'plugin')
  // and the "API" and "Webhook" sections on that page have been seen (PluginHub marks 'api' / 'webhooks').
  const pluginsSeen = useFeatureSeen('plugins');
  const apiSeen = useFeatureSeen('api');
  const webhooksSeen = useFeatureSeen('webhooks');
  useEffect(() => {
    if (view === 'plugin') markFeatureSeen('plugins');
  }, [view]);
  // Same for Tools → Kết nối AI Agent (MCP): the dot goes away once its page has been opened.
  const mcpSeen = useFeatureSeen('mcp');
  useEffect(() => {
    if (view === 'mcp') markFeatureSeen('mcp');
  }, [view]);

  const go = (id: ViewId) => () => setView(id);
  const entries: MainNavEntry[] = [];

  if (featureVisibility.dashboard) entries.push({ kind: 'item', id: 'dashboard', icon: 'dashboard', label: tr('Dashboard'), active: view === 'dashboard', onSelect: go('dashboard') });
  if (featureVisibility.chat && hasPerm('chat')) entries.push({ kind: 'item', id: 'chat', icon: 'chat', label: tr('Chat'), active: view === 'chat', onSelect: go('chat') });
  if (featureVisibility.crm && hasPerm('crm')) entries.push({ kind: 'item', id: 'crm', icon: 'crm', label: 'CRM', active: view === 'crm', onSelect: go('crm'), dot: hasNewCRMRequests || hasScanNewDot });
  if (featureVisibility.analytics && hasPerm('analytics')) entries.push({ kind: 'item', id: 'analytics', icon: 'analytics', label: tr('Báo cáo'), active: view === 'analytics', onSelect: go('analytics') });

  // Tools: Workflow, Integrations, Task management (ERP) and Apps are grouped under one entry.
  // ERP gated by module permission AND ERP RBAC (`erp.access`); fine-grained writes enforced via
  // `useErpPermissions().can(...)` + IPC middleware `withErpAuth`.
  const toolItems: MainNavItem[] = [
    ...(featureVisibility.workflow && hasPerm('workflow') ? [{ id: 'workflow', icon: 'workflow', label: tr('Workflow (n8n)'), active: view === 'workflow', onSelect: go('workflow') }] : []),
    ...(featureVisibility.integration && hasPerm('integration') ? [{ id: 'integration', icon: 'integration', label: tr('Tích hợp'), active: view === 'integration', onSelect: go('integration') }] : []),
    ...(featureVisibility.erp && hasPerm('erp') && canErpAccess ? [{ id: 'erp', icon: 'erp', label: tr('Quản lý công việc'), active: view === 'erp', onSelect: go('erp') }] : []),
    ...(featureVisibility.plugins && empMode !== 'employee' && ipc.plugins ? [{ id: 'plugin', icon: 'plugin', label: tr('Ứng dụng, API & Webhook'), active: view === 'plugin', onSelect: openPluginHub, dot: !pluginsSeen || !apiSeen || !webhooksSeen }] : []),
    ...(featureVisibility.mcp && empMode !== 'employee' && ipc.mcp ? [{ id: 'mcp', icon: 'mcp', label: tr('Kết nối AI Agent (MCP)'), active: view === 'mcp', onSelect: go('mcp'), dot: !mcpSeen }] : []),
  ];
  if (toolItems.length > 0) {
    entries.push({
      kind: 'group', id: 'tools', icon: 'tools', label: tr('Công cụ'),
      active: toolItems.some(i => i.active), dot: toolItems.some(i => i.dot), items: toolItems,
    });
  }

  if (featureVisibility.settings) entries.push({ kind: 'item', id: 'settings', icon: 'settings', label: tr('Cài đặt'), active: view === 'settings', onSelect: go('settings'), dot: hasNewSettings });

  return entries;
}
