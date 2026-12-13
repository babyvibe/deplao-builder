import React, { useEffect, useMemo, useState } from 'react';
import ReactFlow, { Background, Controls, MiniMap, MarkerType } from 'reactflow';
import 'reactflow/dist/style.css';
import { v4 as uuidv4 } from 'uuid';
import { Channel, getChannelLabel } from '../../../../configs/channels/channelConfig';
import {
  WORKFLOW_TEMPLATES,
  TEMPLATE_CATEGORIES,
  instantiateTemplate,
  WorkflowTemplate,
  TemplateCategory,
} from './workflowTemplates';
import { INTEGRATION_TEMPLATES } from './integrationTemplates';
import { TELEGRAM_BOT_TEMPLATES } from './telegramBotTemplates';
import { nodeTypeGroup, getNodeLabel, GROUP_COLORS } from '../nodes/workflowConfig';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { TriggerNode, ActionNode, LogicNode, DataNode, OutputNode, IntegrationNode } from '../nodes/WorkflowNodes';
import ipc from '../../../lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { PackageIcon, SearchIcon, SunIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { BrandLogo } from '@/components/common/brand/BrandLogo';
import { Button, Checkbox, Dialog, Input } from '@/components/ui';
import { ChannelFilterSelect, type ChannelFilterValue } from '../../common/channels/ChannelFilterSelect';
import AccountMultiDropdown from '@/components/common/accounts/AccountMultiDropdown';
import type { AccountInfo } from '@/store/accounts/accountStore';


const nodeTypes = {
  trigger: TriggerNode,
  action: ActionNode,
  logic: LogicNode,
  data: DataNode,
  output: OutputNode,
  integration: IntegrationNode,
};

// Merge templates: keep the existing templates + add the new integration templates
const ALL_TEMPLATES = [...WORKFLOW_TEMPLATES, ...INTEGRATION_TEMPLATES, ...TELEGRAM_BOT_TEMPLATES];

interface PageAccount {
  zalo_id: string;
  full_name: string;
  avatar_url: string;
  phone?: string;
  channel?: string;
}

interface Props {
  onBack: () => void;
  onEdit: (id: string) => void;
}

// ── Difficulty badge ───────────────────────────────────────────────────────────
function DifficultyBadge({ level }: { level: 'easy' | 'medium' | 'advanced' }) {
  const cfg = {
    easy:     { label: tr('Dễ'),       color: 'bg-green-500/20 text-green-400 border-green-500/30' },
    medium:   { label: tr('Trung bình'), color: 'bg-amber-500/20 text-amber-400 border-amber-500/30' },
    advanced: { label: tr('Nâng cao'),  color: 'bg-red-500/20 text-red-400 border-red-500/30' },
  }[level];
  return (
    <span className={`text-10 px-2 py-0.5 rounded-full border font-medium ${cfg.color}`}>
      {cfg.label}
    </span>
  );
}

// ── Template Card ──────────────────────────────────────────────────────────────
function TemplateCard({
  tpl,
  onPreview,
  onInstall,
}: {
  tpl: WorkflowTemplate;
  onPreview: () => void;
  onInstall: () => void;
}) {
  const cat = TEMPLATE_CATEGORIES.find(c => c.key === tpl.category);

  return (
    <div className="bg-card border border-border/80 rounded-2xl p-5 hover:border-input transition-colors group relative flex flex-col">
      {/* Channel badge */}
      {(tpl.channel === CHANNEL.FACEBOOK) && (
        <div className="absolute top-3 right-3 flex items-center gap-1 text-10 px-1.5 py-0.5 rounded-full bg-[#1877F2]/10 border border-[#1877F2]/30 text-[#1877F2] font-medium">
          <span className="w-1 h-1 rounded-full bg-[#1877F2]" />
          Facebook
        </div>
      )}
      {(tpl.channel === CHANNEL.TELEGRAM_USER || tpl.channel === CHANNEL.TELEGRAM_BOT) && (
        <div className="absolute top-3 right-3 flex items-center gap-1 text-10 px-1.5 py-0.5 rounded-full bg-[#0088CC]/10 border border-[#0088CC]/30 text-[#0088CC] font-medium">
          <span className="w-1 h-1 rounded-full bg-[#0088CC]" />
          {tpl.channel === CHANNEL.TELEGRAM_BOT ? 'Telegram Bot' : 'Telegram'}
        </div>
      )}

      {/* Header */}
      <div className="flex items-start gap-3 mb-3">
        {tpl.brand ? <BrandLogo brand={tpl.brand} size={44} className="rounded-xl" /> : (
        <div className="w-11 h-11 rounded-xl bg-card border border-border flex items-center justify-center text-xl flex-shrink-0">
          {tpl.icon}
        </div>
        )}
        <div className="flex-1 min-w-0">
          <h3 className="text-foreground font-semibold text-sm leading-tight mb-1 truncate">{tpl.name}</h3>
          <div className="flex items-center gap-2 flex-wrap">
            {cat && (
              <span className={`text-10 px-2 py-0.5 rounded-full text-foreground/80 font-medium flex ${cat.color}`}>
                {cat.icon} {cat.label}
              </span>
            )}
            <DifficultyBadge level={tpl.difficulty} />
          </div>
        </div>
      </div>

      {/* Description */}
      <p className="text-muted-foreground text-xs leading-relaxed mb-3 flex-1 line-clamp-3">{tpl.description}</p>

      {/* Stats */}
      <div className="flex items-center gap-3 text-11 text-muted-foreground mb-4">
        <span className="flex items-center gap-1">
          <svg width="0.6875rem" height="0.6875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>
          {trx('{{count}} bước', { count: tpl.nodes.length })}
        </span>
        <span className="flex items-center gap-1">
          <svg width="0.6875rem" height="0.6875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          {trx('{{count}} kết nối', { count: tpl.edges.length })}
        </span>
      </div>

      {/* Tags */}
      <div className="flex flex-wrap gap-1.5 mb-4">
        {tpl.tags.slice(0, 4).map(tag => (
          <span key={tag} className="text-10 px-2 py-0.5 rounded-md bg-card border border-border/60 text-muted-foreground">
            {tag}
          </span>
        ))}
      </div>

      {/* Actions */}
      <div className="flex gap-2 mt-auto">
        <button
          onClick={onPreview}
          className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 bg-card hover:bg-muted border border-border text-foreground/80 text-xs font-medium rounded-xl transition-colors press"
        >
          <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>
          </svg>
          {tr('Xem trước')}
        </button>
        <button
          onClick={onInstall}
          className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium rounded-xl transition-colors press"
        >
          <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
          </svg>
          {tr('Cài đặt')}
        </button>
      </div>
    </div>
  );
}

// ── Preview Modal ──────────────────────────────────────────────────────────────
function PreviewModal({
  tpl,
  onClose,
  onInstall,
}: {
  tpl: WorkflowTemplate;
  onClose: () => void;
  onInstall: () => void;
}) {
  const { theme } = useAppStore();
  const isLight = theme === 'light';

  const rfNodes = useMemo(() => tpl.nodes.map(n => ({
    id: n.id,
    type: nodeTypeGroup(n.type),
    position: n.position,
    data: { ...n, label: n.label || getNodeLabel(n.type), config: n.config },
    selectable: false,
    draggable: false,
  })), [tpl]);

  const rfEdges = useMemo(() => tpl.edges.map(e => ({
    ...e,
    type: 'default',
    markerEnd: { type: MarkerType.ArrowClosed },
    style: { stroke: '#4b5563' },
  })), [tpl]);

  const cat = TEMPLATE_CATEGORIES.find(c => c.key === tpl.category);

  // count node types
  const nodeGroups = useMemo(() => {
    const counts: Record<string, number> = {};
    tpl.nodes.forEach(n => {
      const group = nodeTypeGroup(n.type);
      counts[group] = (counts[group] || 0) + 1;
    });
    return counts;
  }, [tpl]);

  const groupLabels: Record<string, string> = {
    trigger: 'Kích hoạt',
    action: 'Thao tác',
    logic: 'Logic',
    data: tr('Dữ liệu'),
    integration: tr('Tích hợp'),
    output: tr('Đầu ra'),
  };

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }} size="xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-border flex items-center gap-4 flex-shrink-0">
          {tpl.brand ? <BrandLogo brand={tpl.brand} size={48} className="rounded-xl" /> : (
          <div className="w-12 h-12 rounded-xl bg-card border border-border flex items-center justify-center text-2xl flex-shrink-0">
            {tpl.icon}
          </div>
          )}
          <div className="flex-1 min-w-0">
            <h2 className="text-foreground font-bold text-base">{tpl.name}</h2>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              {cat && (
                <span className={`text-11 px-2.5 py-0.5 rounded-full text-foreground/80 font-medium ${cat.color}`}>
                  {cat.icon} {cat.label}
                </span>
              )}
              <DifficultyBadge level={tpl.difficulty} />
              <span className="text-11 text-muted-foreground">{trx('{{count}} bước · {{count1}} kết nối', { count: tpl.nodes.length, count1: tpl.edges.length })}</span>
            </div>
          </div>
          <button
            onClick={onInstall}
            className="flex items-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium rounded-xl transition-colors flex-shrink-0 press"
          >
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
            {tr('Cài đặt workflow này')}
          </button>
          <button onClick={onClose} className="w-8 h-8 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors flex-shrink-0 press-sm">
            <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>

        {/* Body */}
        <div className="flex flex-1 overflow-hidden">
          {/* Flow preview */}
          <div className="flex-1 relative bg-background">
            <ReactFlow
              nodes={rfNodes}
              edges={rfEdges}
              nodeTypes={nodeTypes}
              fitView
              proOptions={{ hideAttribution: true }}
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable={false}
              panOnDrag={true}
              zoomOnScroll={true}
            >
              <Background color={isLight ? '#c8c2b8' : '#1f2937'} gap={20} />
              <Controls showInteractive={false} />
              <MiniMap
                  nodeColor={isLight ? '#9ca3af' : '#374151'}
                  maskColor={isLight ? 'rgba(200,194,184,0.45)' : 'rgba(17,24,39,0.7)'}
                  style={{ background: isLight ? '#ede9e3' : '#111827' }}
              />
            </ReactFlow>
          </div>

          {/* Info sidebar */}
          <div className="w-[17.5rem] border-l border-border overflow-y-auto flex-shrink-0 p-5 space-y-5">
            {/* Description */}
            <div>
              <h4 className="text-muted-foreground text-11 font-semibold uppercase tracking-wider mb-2">{tr('Mô tả')}</h4>
              <p className="text-foreground/80 text-xs leading-relaxed">{tpl.description}</p>
            </div>

            {/* Node breakdown */}
            <div>
              <h4 className="text-muted-foreground text-11 font-semibold uppercase tracking-wider mb-2">{tr('Thành phần')}</h4>
              <div className="space-y-1.5">
                {Object.entries(nodeGroups).map(([group, count]) => (
                  <div key={group} className="flex items-center gap-2">
                    <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: GROUP_COLORS[group] || '#6b7280' }} />
                    <span className="text-foreground/80 text-xs flex-1">{groupLabels[group] || group}</span>
                    <span className="text-muted-foreground text-xs">{count}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Steps */}
            <div>
              <h4 className="text-muted-foreground text-11 font-semibold uppercase tracking-wider mb-2">{tr('Các bước')}</h4>
              <div className="space-y-2">
                {tpl.nodes.map((n, i) => {
                  const group = nodeTypeGroup(n.type);
                  return (
                    <div key={n.id} className="flex items-start gap-2">
                      <div className="w-5 h-5 rounded-md flex items-center justify-center text-10 font-bold text-foreground flex-shrink-0 mt-0.5"
                        style={{ backgroundColor: GROUP_COLORS[group] || '#6b7280' }}>
                        {i + 1}
                      </div>
                      <div className="min-w-0">
                        <p className="text-foreground text-xs font-medium truncate">{n.label}</p>
                        <p className="text-muted-foreground text-10 truncate">{n.type}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Tags */}
            <div>
              <h4 className="text-muted-foreground text-11 font-semibold uppercase tracking-wider mb-2">{tr('Tags')}</h4>
              <div className="flex flex-wrap gap-1.5">
                {tpl.tags.map(tag => (
                  <span key={tag} className="text-10 px-2 py-0.5 rounded-md bg-card border border-border/60 text-muted-foreground">
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
    </Dialog>
  );
}

// ── Install Modal (page picker) ────────────────────────────────────────────────
function InstallModal({
  tpl,
  accounts,
  onClose,
  onDone,
}: {
  tpl: WorkflowTemplate;
  accounts: PageAccount[];
  onClose: () => void;
  onDone: (workflowId: string) => void;
}) {
  const { showNotification } = useAppStore();
  const channel = tpl.channel || CHANNEL.ZALO;
  const channelLabel = getChannelLabel(channel as Channel);
  const filteredAccounts = (() => {
    const ch = channel;
    if (ch === CHANNEL.ZALO) return accounts.filter(a => (a as any).channel === CHANNEL.ZALO || !(a as any).channel);
    // Facebook, Telegram User, Telegram Bot: exactly the template's channel (Telegram User nodes do not run on a Bot)
    return accounts.filter(a => (a as any).channel === ch);
  })();
  const [selectedPages, setSelectedPages] = useState<string[]>([]);
  const [wfName, setWfName] = useState(tpl.name);
  const [installing, setInstalling] = useState(false);
  const [openInEditor, setOpenInEditor] = useState(true);


  const handleInstall = async () => {
    setInstalling(true);
    try {
      const { nodes, edges } = instantiateTemplate(tpl);
      const workflowId = uuidv4();
      const res = await ipc.workflow?.save({
        channel,
        id: workflowId,
        name: wfName,
        description: tpl.description,
        enabled: false,
        pageIds: selectedPages,
        nodes,
        edges,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      if (res?.success) {
        showNotification(tr('Đã cài đặt "{{wfName}}" thành công!', { wfName }), 'success');
        onDone(openInEditor ? workflowId : '');
      } else {
        showNotification(res?.error || tr('Lỗi cài đặt workflow'), 'error');
      }
    } finally {
      setInstalling(false);
    }
  };

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }} size="sm" dirty={wfName !== tpl.name}>
        {/* Header */}
        <div className="px-5 py-4 border-b border-border flex items-center justify-between">
          <div className="flex items-center gap-3 min-w-0">
            {tpl.brand ? <BrandLogo brand={tpl.brand} size={36} className="rounded-xl" /> : (
            <div className="w-9 h-9 rounded-xl bg-card border border-border flex items-center justify-center text-lg flex-shrink-0">
              {tpl.icon}
            </div>
            )}
            <div className="min-w-0">
              <p className="text-foreground font-semibold text-sm truncate">{tr('Cài đặt workflow')}</p>
              <p className="text-muted-foreground text-11 truncate">{tpl.name}</p>
            </div>
          </div>
          <button onClick={onClose} className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors press-sm">
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Name */}
          <div>
            <label className="text-muted-foreground text-11 font-medium uppercase tracking-wider block mb-1.5">
              {tr('Tên workflow')}
            </label>
            <Input
              value={wfName}
              onChange={e => setWfName(e.target.value)}
              className="w-full"
              placeholder={tr('Nhập tên...')}
            />
          </div>

          {/* Page selection */}
          <div>
            <label className="text-muted-foreground text-11 font-medium uppercase tracking-wider block mb-1.5">
              {trx('Áp dụng cho tài khoản {{channelLabel}}', { channelLabel })}
            </label>
            {filteredAccounts.length === 0 ? (
              <div className="bg-card border border-border rounded-xl px-4 py-3 text-center">
                <p className="text-muted-foreground text-xs">{trx('Chưa có tài khoản {{channelLabel}} nào. Workflow sẽ chạy cho tất cả tài khoản {{channelLabel}}.', { channelLabel })}</p>
              </div>
            ) : (
              <AccountMultiDropdown
                accounts={filteredAccounts as AccountInfo[]}
                selectedIds={selectedPages.length > 0 ? selectedPages : filteredAccounts.map(acc => acc.zalo_id)}
                onChange={ids => setSelectedPages(ids.length >= filteredAccounts.length ? [] : ids)}
                allLabel={tr('Tất cả tài khoản {{channelLabel}}', { channelLabel })}
                minSelected={1}
                fullWidth
              />
            )}
            <p className="text-muted-foreground text-10 mt-1.5">
              {selectedPages.length === 0
                ? tr('⚠ Chưa chọn - workflow sẽ chạy cho TẤT CẢ tài khoản {{channelLabel}}', { channelLabel })
                : tr('✓ Sẽ áp dụng cho {{count}} tài khoản {{channelLabel}}', { count: selectedPages.length, channelLabel })}
            </p>
          </div>

          {/* Options */}
          <Checkbox checked={openInEditor} onCheckedChange={setOpenInEditor} label={tr('Mở trong trình chỉnh sửa sau khi cài đặt')} />

          {/* Info */}
          <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl px-4 py-3">
            <p className="text-blue-300 text-xs leading-relaxed">{trx('<0/> Workflow sẽ được tạo ở trạng thái <1>TẮT</1>. Hãy kiểm tra cấu hình và bật khi sẵn sàng.', { 0: <SunIcon className="w-4 h-4 inline" />, 1: <strong /> })}
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 pb-5 flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onClose}>{tr('Hủy')}</Button>
          <Button className="flex-1" onClick={handleInstall} disabled={installing || !wfName.trim()} loading={installing}>
            {tr('Cài đặt')}
          </Button>
        </div>
    </Dialog>
  );
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ── Main TemplateStore Component ──────────────────────────────────────────────
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export default function WorkflowTemplateStore({ onBack, onEdit }: Props) {
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<TemplateCategory | 'all'>('all');
  const [channelFilter, setChannelFilter] = useState<ChannelFilterValue>('all');
  const [previewTpl, setPreviewTpl] = useState<WorkflowTemplate | null>(null);
  const [installTpl, setInstallTpl] = useState<WorkflowTemplate | null>(null);
  const [accounts, setAccounts] = useState<PageAccount[]>([]);

  useEffect(() => {
    ipc.login?.getAccounts().then((res: any) => {
      if (res?.success) setAccounts((res.accounts || [])
        .map((a: any) => ({
        zalo_id: a.zalo_id,
        full_name: a.full_name || '',
        avatar_url: a.avatar_url || '',
        phone: a.phone || '',
        channel: a.channel || CHANNEL.ZALO,
      })));
    }).catch(() => {});
  }, []);

  const filtered = useMemo(() => {
    let list = ALL_TEMPLATES;

    if (activeCategory !== 'all') {
      list = list.filter(t => t.category === activeCategory);
    }

    if (channelFilter !== 'all') {
      // A template is installed on exactly one channel (no channel = Zalo), so it is listed under that channel only
      list = list.filter(t => (t.channel || CHANNEL.ZALO) === channelFilter);
    }

    if (search.trim()) {
      const q = search.toLowerCase().trim();
      list = list.filter(t =>
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.tags.some(tag => tag.toLowerCase().includes(q))
      );
    }

    return list;
  }, [search, activeCategory, channelFilter]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const cat of TEMPLATE_CATEGORIES) {
      counts[cat.key] = ALL_TEMPLATES.filter(t => t.category === cat.key).length;
    }
    return counts;
  }, []);

  const handleInstallDone = (workflowId: string) => {
    setInstallTpl(null);
    setPreviewTpl(null);
    if (workflowId) {
      onEdit(workflowId);
    } else {
      onBack();
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-6 py-5 border-b border-border flex-shrink-0">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <button onClick={onBack} className="text-muted-foreground hover:text-foreground text-sm flex items-center gap-1 transition-colors">
              <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polyline points="15 18 9 12 15 6"/>
              </svg>
              {tr('Quay lại')}
            </button>
            <div className="w-px h-5 bg-muted" />
            <div>
              <h1 className="text-foreground text-xl font-bold flex items-center gap-2">
                {trx('<0><1/></0> Kho Workflow mẫu', { 0: <span />, 1: <PackageIcon className="w-4 h-4" /> })}
              </h1>
              <p className="text-muted-foreground text-sm mt-0.5">{tr('Chọn workflow có sẵn, xem trước rồi cài đặt chỉ với 1 click')}</p>
            </div>
          </div>
          <div className="text-muted-foreground text-xs">
            {trx('{{count}} mẫu có sẵn', { count: ALL_TEMPLATES.length })}
          </div>
        </div>

        {/* Search + Category filter */}
        <div className="flex items-center gap-3 flex-wrap">
          {/* Search */}
          <div className="relative flex-1 min-w-[12.5rem] max-w-[25rem]">
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">
              <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
            </svg>
            <Input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={tr('Tìm kiếm mẫu workflow...')}
              className="w-full pl-9 pr-3"
            />
            {search && (
              <button onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground/80 transition-colors">
                <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
              </button>
            )}
          </div>

          {/* Category pills */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              onClick={() => setActiveCategory('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border flex ${
                activeCategory === 'all'
                  ? 'bg-blue-600/20 border-blue-500/50 text-blue-300'
                  : 'bg-card border-border text-muted-foreground hover:border-input hover:text-foreground/80'
              } press`}
            >
              {trx('Tất cả <0>({{count}})</0>', { 0: <span className="text-muted-foreground ml-1" />, count: ALL_TEMPLATES.length })}
            </button>
            {TEMPLATE_CATEGORIES.map(cat => (
              <button
                key={cat.key}
                onClick={() => setActiveCategory(cat.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border flex ${
                  activeCategory === cat.key
                    ? 'bg-blue-600/20 border-blue-500/50 text-blue-300'
                    : 'bg-card border-border text-muted-foreground hover:border-input hover:text-foreground/80'
                } press`}
              >
                {cat.icon} <span className="ml-2">{cat.label}</span> <span className="text-muted-foreground">({categoryCounts[cat.key] || 0})</span>
              </button>
            ))}
          </div>
        </div>

        {/* Channel filter */}
        <div className="mt-3">
          <ChannelFilterSelect value={channelFilter} onChange={setChannelFilter} wrapperClassName="w-52" />
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-6">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-16 h-16 rounded-2xl bg-card border border-border flex items-center justify-center mb-4 text-3xl"><SearchIcon className="w-4 h-4 inline" /> </div>
            <p className="text-foreground/80 font-semibold mb-1">{tr('Không tìm thấy mẫu nào')}</p>
            <p className="text-muted-foreground text-sm mb-4 max-w-xs">
              {tr('Thử tìm kiếm với từ khoá khác hoặc chọn danh mục khác.')}
            </p>
            <button onClick={() => { setSearch(''); setActiveCategory('all'); }}
              className="text-blue-400 text-xs hover:text-blue-300 transition-colors">
              {tr('Xóa bộ lọc')}
            </button>
          </div>
        ) : (
          <>

            {/* Template grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filtered.map(tpl => (
                <TemplateCard
                  key={tpl.id}
                  tpl={tpl}
                  onPreview={() => setPreviewTpl(tpl)}
                  onInstall={() => setInstallTpl(tpl)}
                />
              ))}
            </div>
          </>
        )}
      </div>

      {/* Preview Modal */}
      {previewTpl && (
        <PreviewModal
          tpl={previewTpl}
          onClose={() => setPreviewTpl(null)}
          onInstall={() => {
            setInstallTpl(previewTpl);
          }}
        />
      )}

      {/* Install Modal */}
      {installTpl && (
        <InstallModal
          tpl={installTpl}
          accounts={accounts}
          onClose={() => setInstallTpl(null)}
          onDone={handleInstallDone}
        />
      )}
    </div>
  );
}


