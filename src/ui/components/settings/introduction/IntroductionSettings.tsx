import React, { useState, useEffect } from 'react';
import { BookIcon, BotIcon, BugIcon, ChartIcon, ChatIcon, CloudIcon, CoffeeIcon, CreditCardIcon, FileTextIcon, FolderIcon, HomeIcon, LightningIcon, LockIcon, PackageIcon, PhoneIcon, PluginIcon, ShoppingCartIcon, SmartphoneIcon, TrendingUpIcon, UserIcon, UsersIcon } from '@/components/common/icons';
import { OverviewPanel } from './OverviewPanel';
import { MultiAccountPanel } from './MultiAccountPanel';
import { MessagingPanel } from './MessagingPanel';
import { HistorySyncPanel } from './HistorySyncPanel';
import { ErpPanel } from './ErpPanel';
import { CrmPanel } from './CrmPanel';
import { WorkflowPanel } from './WorkflowPanel';
import { IntegrationPOSPanel } from './IntegrationPOSPanel';
import { IntegrationPaymentPanel } from './IntegrationPaymentPanel';
import { IntegrationShippingPanel } from './IntegrationShippingPanel';
import { AppsApiPanel } from './AppsApiPanel';
import { McpPanel } from './McpPanel';
import { AIAssistantPanel } from './AIAssistantPanel';
import { AnalyticsPanel } from './AnalyticsPanel';
import { DashboardPanel } from './DashboardPanel';
import { SecurityPanel } from './SecurityPanel';
import { EmployeesPanel } from './EmployeesPanel';
import { CloudPanel } from './CloudPanel';
import { PolicyPanel } from './PolicyPanel';
import { CallRecordingPolicyPanel } from './CallRecordingPolicyPanel';
import { BugReportPanel } from './BugReportPanel';
import { DonateCoffeePanel } from './DonateCoffeePanel';
import { SettingsPage } from '../settingsUi';
import { McpIcon } from '@/components/mcp/McpIcon';
import { tr } from '../../../../shared/i18n';

type FeatureId =
  | 'overview'
  | 'dashboard'
  | 'multiAccount'
  | 'messaging'
  | 'history-sync'
  | 'crm'
  | 'workflow'
  | 'integration-pos'
  | 'integration-payment'
  | 'integration-shipping'
  | 'apps-api'
  | 'mcp'
  | 'ai-assistant'
  | 'analytics'
  | 'erp'
  | 'employees'
  | 'cloud'
  | 'security'
  | 'policy'
  | 'call-policy'
  | 'bugreport'
  | 'donate';

interface Feature {
  id: FeatureId;
  icon: React.ReactNode;
  label: string;
}

const FEATURES: Feature[] = [
  { id: 'overview',     icon: <HomeIcon className="w-4 h-4" />, label: tr('Tổng quan') },
  { id: 'dashboard',    icon: <ChartIcon className="w-4 h-4" />, label: tr('Dashboard') },
  { id: 'multiAccount', icon: <UserIcon className="w-4 h-4" />, label: tr('Đa tài khoản') },
  { id: 'messaging',    icon: <ChatIcon className="w-4 h-4" />, label: tr('Quản lý tin nhắn') },
  { id: 'history-sync', icon: <SmartphoneIcon className="w-4 h-4" />, label: tr('Đồng bộ tin nhắn cũ') },
  { id: 'crm',          icon: <UsersIcon className="w-4 h-4" />, label: tr('CRM & Khách hàng') },
  { id: 'workflow',     icon: <LightningIcon className="w-4 h-4" />, label: tr('Workflow tự động') },
  { id: 'integration-pos', icon: <ShoppingCartIcon className="w-4 h-4" />, label: tr('Tích hợp POS') },
  { id: 'integration-payment', icon: <CreditCardIcon className="w-4 h-4" />, label: tr('Tích hợp thanh toán') },
  { id: 'integration-shipping', icon: <PackageIcon className="w-4 h-4" />, label: tr('Tích hợp vận chuyển') },
  { id: 'apps-api',     icon: <PluginIcon className="w-4 h-4" />, label: tr('Ứng dụng, API & Webhook') },
  { id: 'mcp',          icon: <McpIcon className="w-4 h-4" />, label: tr('Kết nối AI Agent (MCP)') },
  { id: 'ai-assistant', icon: <BotIcon className="w-4 h-4" />, label: tr('Trợ lý AI') },
  { id: 'analytics',    icon: <TrendingUpIcon className="w-4 h-4" />, label: tr('Báo cáo & Phân tích') },
  { id: 'erp',          icon: <FolderIcon className="w-4 h-4" />, label: tr('ERP quản trị nội bộ') },
  { id: 'employees',    icon: <UserIcon className="w-4 h-4" />, label: tr('Cài đặt nhân viên & workspace') },
  { id: 'cloud',        icon: <CloudIcon className="w-4 h-4" />, label: tr('Internet & Cloud') },
  { id: 'security',     icon: <LockIcon className="w-4 h-4" />, label: tr('Bảo mật & Dữ liệu') },
  { id: 'policy',       icon: <FileTextIcon className="w-4 h-4" />, label: tr('Chính sách pháp lý') },
  { id: 'call-policy',  icon: <PhoneIcon className="w-4 h-4" />, label: tr('Chính sách ghi âm cuộc gọi') },
  { id: 'bugreport',    icon: <BugIcon className="w-4 h-4" />, label: tr('Hướng dẫn báo lỗi') },
  { id: 'donate',       icon: <CoffeeIcon className="w-4 h-4" />, label: tr('Donate & Ủng hộ') },
];

const PANEL_MAP = {
  overview:     OverviewPanel,
  dashboard:    DashboardPanel,
  multiAccount: MultiAccountPanel,
  messaging:    MessagingPanel,
  'history-sync': HistorySyncPanel,
  crm:          CrmPanel,
  workflow:     WorkflowPanel,
  'integration-pos': IntegrationPOSPanel,
  'integration-payment': IntegrationPaymentPanel,
  'integration-shipping': IntegrationShippingPanel,
  'apps-api':   AppsApiPanel,
  mcp:          McpPanel,
  'ai-assistant': AIAssistantPanel,
  analytics:    AnalyticsPanel,
  erp:          ErpPanel,
  employees:    EmployeesPanel,
  cloud:        CloudPanel,
  security:     SecurityPanel,
  policy:       PolicyPanel,
  'call-policy': CallRecordingPolicyPanel,
  bugreport:    BugReportPanel,
  donate:       DonateCoffeePanel,
} satisfies Record<FeatureId, React.FC>;

// ─── Main component ───────────────────────────────────────────────────────────

interface IntroductionSettingsProps {
  initialSubtab?: FeatureId;
  /** Element id to scroll to once the panel is shown (e.g. 'ship-nhanh'). */
  anchor?: string;
  /** Changes on every nav:settings event so clicking the same guide link again scrolls again. */
  anchorNonce?: number;
}

export default function IntroductionSettings({ initialSubtab, anchor, anchorNonce }: IntroductionSettingsProps = {}) {
  const [activeFeature, setActiveFeature] = useState<FeatureId>(initialSubtab || 'overview');
  const Panel = PANEL_MAP[activeFeature];

  // Scroll to the requested section (nav:settings { subtab, anchor }) after the panel renders.
  useEffect(() => {
    if (!anchor) return;
    const timer = window.setTimeout(() => {
      document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [activeFeature, anchor, anchorNonce]);

  // Listen for external subtab navigation events
  useEffect(() => {
    const handler = (e: Event) => {
      const { subtab } = (e as CustomEvent).detail || {};
      if (subtab && subtab in PANEL_MAP) {
        setActiveFeature(subtab as FeatureId);
      }
    };
    window.addEventListener('nav:intro-subtab', handler);
    return () => window.removeEventListener('nav:intro-subtab', handler);
  }, []);

  // Reset to initialSubtab when prop changes (e.g. parent re-renders with new event)
  useEffect(() => {
    if (initialSubtab && initialSubtab in PANEL_MAP) {
      setActiveFeature(initialSubtab);
    }
  }, [initialSubtab]);

  return (
    <SettingsPage title={tr('Giới thiệu & Hướng dẫn sử dụng')} description={tr('Deplao làm được gì và cách dùng từng tính năng.')} fill>
      <div className="flex min-h-0 flex-1 overflow-hidden rounded-xl border border-border/60 bg-card">
        {/* Left: list of items */}
        <nav aria-label={tr('Mục hướng dẫn')} className="flex w-52 flex-shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border/60 py-2">
          {FEATURES.map(f => {
            const active = activeFeature === f.id;
            return (
              <button
                key={f.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveFeature(f.id)}
                className={`relative flex w-full items-center gap-2.5 px-4 py-2 text-left text-13 transition-colors ${
                  active ? 'bg-selected font-medium text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                {active && <span aria-hidden="true" className="absolute inset-y-1 left-0 w-[0.1875rem] rounded-r-full bg-primary" />}
                <span className="flex-shrink-0 leading-none">{f.icon}</span>
                <span className="leading-tight">{f.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Right: content (scrolls by itself, the item list stays still) */}
        <div className="min-w-0 flex-1 overflow-y-auto px-6 py-5">
          <Panel />
        </div>
      </div>
    </SettingsPage>
  );
}
