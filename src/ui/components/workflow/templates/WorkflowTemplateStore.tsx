import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import ReactFlow, { Background, Controls, MiniMap, MarkerType } from 'reactflow';
import 'reactflow/dist/style.css';
import { v4 as uuidv4 } from 'uuid';
import { Channel, getChannelLabel } from '../../../../configs/channels/channelConfig';
import { TEMPLATE_CATEGORIES, instantiateTemplate, WorkflowTemplate } from './workflowTemplates';
import { STORE_TEMPLATES } from './storeTemplates';
import { nodeTypeGroup, getNodeLabel, GROUP_COLORS } from '../nodes/workflowConfig';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { TriggerNode, ActionNode, LogicNode, DataNode, OutputNode, IntegrationNode } from '../nodes/WorkflowNodes';
import ipc from '../../../lib/ipc';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/app/appStore';
import { AlertIcon, ArrowLeftIcon, CloseIcon, DashboardIcon, DownloadIcon, EyeIcon, PackageIcon, SearchIcon, SunIcon } from '@/components/common/icons';
import { tr, trc } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { BrandLogo } from '@/components/common/brand/BrandLogo';
import { Badge, Button, Checkbox, Dialog, EmptyState, Input, type BadgeVariant } from '@/components/ui';
import { ChannelFilterSelect, ChannelMark, type ChannelFilterValue } from '../../common/channels/ChannelFilterSelect';
import AccountMultiDropdown from '@/components/common/accounts/AccountMultiDropdown';
import type { AccountInfo } from '@/store/accounts/accountStore';
import {
  countByCategory,
  filterTemplates,
  templateChannel,
  templateDisplayName,
  type TemplateCategoryFilter,
} from '@/lib/workflow/templateStore';


const nodeTypes = {
  trigger: TriggerNode,
  action: ActionNode,
  logic: LogicNode,
  data: DataNode,
  output: OutputNode,
  integration: IntegrationNode,
};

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
const DIFFICULTY_VARIANT: Record<WorkflowTemplate['difficulty'], BadgeVariant> = {
  easy: 'success',
  medium: 'warning',
  advanced: 'destructive',
};

function DifficultyBadge({ level }: { level: WorkflowTemplate['difficulty'] }) {
  const label = {
    easy: trc('độ khó', 'Dễ'),
    medium: trc('độ khó', 'Trung bình'),
    advanced: trc('độ khó', 'Nâng cao'),
  }[level];
  return <Badge size="sm" variant={DIFFICULTY_VARIANT[level]}>{label}</Badge>;
}

/** Template icon tile, or the logo of the one brand it works with. */
function TemplateGlyph({ tpl, size }: { tpl: WorkflowTemplate; size: 40 | 48 }) {
  if (tpl.brand) return <BrandLogo brand={tpl.brand} size={size} className="flex-shrink-0 rounded-lg" />;
  return (
    <div className={cn(
      'flex flex-shrink-0 items-center justify-center rounded-lg bg-muted text-foreground/80',
      size === 40 ? 'size-10 text-lg' : 'size-12 text-2xl',
    )}>
      {tpl.icon}
    </div>
  );
}

// ── Template Card ──────────────────────────────────────────────────────────────
const TemplateCard = memo(function TemplateCard({
  tpl,
  showChannel,
  onPreview,
  onInstall,
}: {
  tpl: WorkflowTemplate;
  /** Channel logo in the corner: only while every channel is listed (a channel filter already says it). */
  showChannel: boolean;
  onPreview: (tpl: WorkflowTemplate) => void;
  onInstall: (tpl: WorkflowTemplate) => void;
}) {
  return (
    <article className="flex min-w-0 flex-col rounded-[0.875rem] border border-border bg-card p-4 shadow-card hover:border-border-strong">
      <div className="flex items-start gap-3">
        <TemplateGlyph tpl={tpl} size={40} />
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-foreground" title={tpl.name}>
            {templateDisplayName(tpl.name)}
          </h3>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <DifficultyBadge level={tpl.difficulty} />
            <span className="text-13 text-muted-foreground">{tr('{{count}} bước', { count: tpl.nodes.length })}</span>
          </div>
        </div>
        {showChannel && <ChannelMark channel={templateChannel(tpl)} size="md" />}
      </div>

      {/* The wrapper takes the spare height; the paragraph keeps its own height so the clamp hides the third line */}
      <div className="mt-3 flex-1">
        <p className="line-clamp-2 text-13 leading-relaxed text-muted-foreground">{tpl.description}</p>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        <Button variant="ghost" size="sm" leftIcon={<EyeIcon className="size-4" />} onClick={() => onPreview(tpl)}>
          {tr('Xem trước')}
        </Button>
        <Button variant="secondary" size="sm" leftIcon={<DownloadIcon className="size-4" />} onClick={() => onInstall(tpl)}>
          {trc('cài mẫu workflow', 'Cài đặt…')}
        </Button>
      </div>
    </article>
  );
});

/** One group of cards: the heading of its category and a grid that fits as many columns as the width allows. */
function TemplateSection({ id, icon, label, templates, showChannel, onPreview, onInstall }: {
  id: string;
  icon: React.ReactNode;
  label: string;
  templates: WorkflowTemplate[];
  showChannel: boolean;
  onPreview: (tpl: WorkflowTemplate) => void;
  onInstall: (tpl: WorkflowTemplate) => void;
}) {
  const headingId = `tpl-store-${id}`;
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
        <span aria-hidden="true" className="flex text-muted-foreground">{icon}</span>
        {label}
        <span className="text-13 font-normal tabular-nums text-subtle-foreground">{templates.length}</span>
      </h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-3">
        {templates.map(tpl => (
          <TemplateCard key={tpl.id} tpl={tpl} showChannel={showChannel} onPreview={onPreview} onInstall={onInstall} />
        ))}
      </div>
    </section>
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
    trigger: trc('nhóm node', 'Kích hoạt'),
    action: tr('Thao tác'),
    logic: 'Logic',
    data: tr('Dữ liệu'),
    integration: tr('Tích hợp'),
    output: tr('Đầu ra'),
  };

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }} size="xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-border flex items-center gap-4 flex-shrink-0">
          <TemplateGlyph tpl={tpl} size={48} />
          <div className="flex-1 min-w-0">
            <h2 className="text-foreground font-bold text-base">{tpl.name}</h2>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <ChannelMark channel={templateChannel(tpl)} size="sm" />
              {cat && (
                <span className="flex items-center gap-1.5 text-13 text-muted-foreground">
                  {cat.icon} {cat.label}
                </span>
              )}
              <DifficultyBadge level={tpl.difficulty} />
              <span className="text-13 text-muted-foreground">{trx('{{count}} bước · {{count1}} kết nối', { count: tpl.nodes.length, count1: tpl.edges.length })}</span>
            </div>
          </div>
          <Button className="flex-shrink-0" leftIcon={<DownloadIcon className="size-4" />} onClick={onInstall}>
            {trc('cài mẫu workflow', 'Cài đặt workflow này…')}
          </Button>
          <button onClick={onClose} aria-label={tr('Đóng')} className="w-8 h-8 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors flex-shrink-0 press-sm">
            <CloseIcon className="size-4" />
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
  const channel = templateChannel(tpl);
  const channelLabel = getChannelLabel(channel as Channel);
  const filteredAccounts = (() => {
    const ch = channel;
    if (ch === CHANNEL.ZALO) return accounts.filter(a => (a as any).channel === CHANNEL.ZALO || !(a as any).channel);
    // Other channels: exactly the template's channel (Telegram User nodes do not run on a Bot)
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
              <p className="text-foreground font-semibold text-sm truncate">{trc('cài mẫu workflow', 'Cài đặt workflow')}</p>
              <p className="text-muted-foreground text-11 truncate">{tpl.name}</p>
            </div>
          </div>
          <button onClick={onClose} aria-label={tr('Đóng')} className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors press-sm">
            <CloseIcon className="size-3.5" />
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
                ? <><AlertIcon className="size-3 inline-block align-[-0.125em] mr-1" />{tr('Chưa chọn - workflow sẽ chạy cho TẤT CẢ tài khoản {{channelLabel}}', { channelLabel })}</>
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
            {trc('cài mẫu workflow', 'Cài đặt')}
          </Button>
        </div>
    </Dialog>
  );
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ── Main TemplateStore Component ──────────────────────────────────────────────
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/** Categories on the left, cards of the chosen category on the right ("Tất cả" groups the cards by category). */
export default function WorkflowTemplateStore({ onBack, onEdit }: Props) {
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<TemplateCategoryFilter>('all');
  const [channelFilter, setChannelFilter] = useState<ChannelFilterValue>('all');
  const [previewTpl, setPreviewTpl] = useState<WorkflowTemplate | null>(null);
  const [installTpl, setInstallTpl] = useState<WorkflowTemplate | null>(null);
  const [accounts, setAccounts] = useState<PageAccount[]>([]);
  const listRef = useRef<HTMLDivElement>(null);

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

  // Counts follow the channel and the search, so the list shows where the matches are
  const counts = useMemo(() => countByCategory(STORE_TEMPLATES, { channel: channelFilter, search }), [channelFilter, search]);
  const visible = useMemo(
    () => filterTemplates(STORE_TEMPLATES, { category: activeCategory, channel: channelFilter, search }),
    [activeCategory, channelFilter, search],
  );
  const sections = useMemo(() => TEMPLATE_CATEGORIES
    .map(cat => ({ cat, templates: visible.filter(tpl => tpl.category === cat.key) }))
    .filter(section => section.templates.length > 0), [visible]);

  // A new category, channel or search starts at the top of the list
  useEffect(() => { listRef.current?.scrollTo({ top: 0 }); }, [activeCategory, channelFilter, search]);

  const showChannel = channelFilter === 'all';
  const navItems: { key: TemplateCategoryFilter; label: string; icon: React.ReactNode }[] = [
    { key: 'all', label: tr('Tất cả'), icon: <DashboardIcon className="w-4 h-4" /> },
    ...TEMPLATE_CATEGORIES,
  ];

  const clearFilters = () => {
    setSearch('');
    setChannelFilter('all');
    setActiveCategory('all');
  };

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
      {/* Title keeps at least 22rem; when the search and the channel filter do not fit beside it they wrap below */}
      <header className="flex flex-shrink-0 flex-wrap items-center gap-x-6 gap-y-3 border-b border-border px-6 py-4">
        <div className="flex min-w-0 flex-[1_1_22rem] items-center gap-3">
          <Button variant="ghost" size="sm" className="flex-shrink-0" leftIcon={<ArrowLeftIcon className="size-4" />} onClick={onBack}>
            {tr('Quay lại')}
          </Button>
          <span aria-hidden="true" className="h-5 w-px flex-shrink-0 bg-border" />
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-xl font-bold text-foreground">
              {trx('<0><1/></0> Kho Workflow mẫu', { 0: <span className="flex text-muted-foreground" />, 1: <PackageIcon className="size-5" /> })}
            </h1>
            <p className="mt-0.5 truncate text-sm text-muted-foreground">{tr('Chọn workflow có sẵn, xem trước rồi cài đặt chỉ với 1 click')}</p>
          </div>
        </div>
        <div className="flex min-w-0 flex-[1_1_auto] items-center justify-end gap-3">
          <Input
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape' && search) { e.preventDefault(); e.stopPropagation(); setSearch(''); }
            }}
            placeholder={tr('Tìm kiếm mẫu workflow...')}
            aria-label={tr('Tìm kiếm mẫu workflow...')}
            leftIcon={<SearchIcon className="size-4" />}
            rightSlot={search ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label={tr('Xoá tìm kiếm')}
                title={tr('Xoá tìm kiếm')}
                className="flex size-6 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
              >
                <CloseIcon className="size-3.5" />
              </button>
            ) : undefined}
            wrapperClassName="w-72 min-w-0"
          />
          <ChannelFilterSelect value={channelFilter} onChange={setChannelFilter} wrapperClassName="w-52 flex-shrink-0" />
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Categories */}
        <nav aria-label={tr('Danh mục')} className="flex w-60 max-w-[40%] flex-shrink-0 flex-col overflow-y-auto border-r border-border bg-card py-3">
          <p className="px-5 pb-2 pt-1 text-13 font-semibold text-muted-foreground">{tr('Danh mục')}</p>
          {navItems.map(item => {
            const active = activeCategory === item.key;
            const count = counts[item.key] || 0;
            return (
              <button
                key={item.key}
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => setActiveCategory(item.key)}
                className={cn(
                  'relative flex w-full items-center gap-2.5 px-5 py-2 text-left text-sm',
                  active ? 'bg-selected font-medium text-primary'
                    : count > 0 ? 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    : 'text-subtle-foreground hover:bg-muted',
                )}
              >
                {active && <span aria-hidden="true" className="absolute inset-y-1 left-0 w-[0.1875rem] rounded-r-full bg-primary" />}
                <span aria-hidden="true" className="flex flex-shrink-0">{item.icon}</span>
                <span className="min-w-0 flex-1 leading-snug">{item.label}</span>
                <span className={cn('flex-shrink-0 text-13 tabular-nums', active ? 'text-primary' : 'text-subtle-foreground')}>{count}</span>
              </button>
            );
          })}
        </nav>

        {/* Templates */}
        <div ref={listRef} className="min-w-0 flex-1 overflow-y-auto px-6 py-5">
          {visible.length === 0 ? (
            <EmptyState
              icon={<SearchIcon className="h-6 w-6" />}
              title={tr('Không tìm thấy mẫu nào')}
              description={counts.all > 0
                ? tr('Có {{count}} mẫu khớp ở danh mục khác.', { count: counts.all })
                : tr('Thử tìm kiếm với từ khoá khác hoặc chọn danh mục khác.')}
              action={counts.all > 0
                ? <Button variant="secondary" size="sm" onClick={() => setActiveCategory('all')}>{tr('Xem tất cả danh mục')}</Button>
                : <Button variant="secondary" size="sm" onClick={clearFilters}>{tr('Xóa bộ lọc')}</Button>}
            />
          ) : (
            <div className="space-y-8">
              {sections.map(({ cat, templates }) => (
                <TemplateSection
                  key={cat.key}
                  id={cat.key}
                  icon={cat.icon}
                  label={cat.label}
                  templates={templates}
                  showChannel={showChannel}
                  onPreview={setPreviewTpl}
                  onInstall={setInstallTpl}
                />
              ))}
            </div>
          )}
        </div>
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
