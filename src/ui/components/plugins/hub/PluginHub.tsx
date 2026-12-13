/**
 * PluginHub - the "Ứng dụng, API & Webhook" (Apps, API & Webhook) page (Tools → Apps, API & Webhook): everything that exposes Deplao to the outside, in one place.
 *  - Apps (plugins): grid of installed apps, each tile has Open / On; click a tile → detail drawer (intro, settings, logs, uninstall);
 *    the "Phát triển ứng dụng" (App development) button (next to "Cài ứng dụng" (Install app)) opens a drawer: add dev folder, steps, API/SDK docs.
 *  - API (previously under Settings → API): server, remote access, API keys, logs, advanced settings.
 *  - Webhook: incoming data (previously under Settings → Webhooks) and outgoing events (previously the Webhook tab of the API).
 * Apps come from the store (GitHub releases), a GitHub link, a .zip or a dev folder; all go through one permission review screen (InstallDialog in StoreInstallHost).
 */
import React, { useEffect, useMemo, useState } from 'react';
import ipc, { PluginInfo, PluginUiContribution, StoreApp } from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { usePluginStore } from '@/store/plugins/pluginStore';
import { initPluginCatalogStore, usePluginCatalogStore } from '@/store/plugins/pluginCatalogStore';
import { Spinner } from '@/components/common/PageLoading';
import { BookIcon, CloseIcon, FileIcon, KeyIcon, MoreHorizontalIcon, PluginIcon, PlusIcon, SearchIcon, SettingsIcon, StoreIcon, TerminalIcon, WebhookIcon } from '@/components/common/icons';
import { Badge, Button, DropdownMenu, DropdownMenuItem, Input, SegmentedControl } from '@/components/ui';
import { useOverlayMotion } from '@/components/ui/dialog';
import { cn } from '@/lib/cn';
import { markFeatureSeen, useFeatureSeen } from '@/lib/app/settingsSeenTabs';
import ApiSettings from '@/components/settings/api/ApiSettings';
import WebhooksSection from '@/components/settings/api/WebhooksSection';
import PluginAvatar from './PluginAvatar';
import PluginDetail from './PluginDetail';
import PluginDevPanel, { openDocs } from './PluginDevPanel';
import PluginLimitsDialog from './PluginLimitsDialog';
import { RUNTIME } from './pluginUi';
import PluginStoreView from '../store/PluginStoreView';
import StoreInstallHost from '../store/StoreInstallHost';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { rem } from '@/lib/app/uiScale';

/** What the app can do: chip on the tile. */
export function pluginFeatures(p: PluginInfo): string[] {
  const c = p.manifest.contributes || {};
  const out: string[] = [];
  if (c.pages?.length) out.push(tr('Trang riêng'));
  if (c.chatPanels?.length) out.push('Panel chat');
  if (c.composerButtons?.length) out.push(tr('Nút soạn tin'));
  if (c.workflowNodes?.length || c.triggers?.length) out.push('Workflow');
  if (c.routes?.length) out.push('API');
  if (c.schedules?.length) out.push(tr('Chạy định kỳ'));
  return out;
}

type HubSection = 'plugins' | 'api' | 'webhooks';

export default function PluginHub() {
  const plugins = usePluginStore(s => s.plugins);
  const pages = usePluginStore(s => s.contributions.pages);
  const loaded = usePluginStore(s => s.loaded);
  const reload = usePluginStore(s => s.load);
  const openPluginPage = useAppStore(s => s.openPluginPage);
  const showNotification = useAppStore(s => s.showNotification);
  const tab = useAppStore(s => s.pluginHubTab);
  const setTab = useAppStore(s => s.setPluginHubTab);
  const section = useAppStore(s => s.pluginHubSection) ?? 'plugins';
  const setSection = useAppStore(s => s.setPluginHubSection);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const modal = usePluginCatalogStore(s => s.modal);
  const storeApps = usePluginCatalogStore(s => s.apps);
  const catalogLoad = usePluginCatalogStore(s => s.load);
  const storeView = usePluginCatalogStore(s => s.view);
  const setStoreView = usePluginCatalogStore(s => s.setView);
  const setFocusId = usePluginCatalogStore(s => s.setFocusId);
  const setGithubOpen = usePluginCatalogStore(s => s.setGithubDialogOpen);
  const pickFile = usePluginCatalogStore(s => s.pick);
  const catalogBusy = usePluginCatalogStore(s => s.busyId);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [limitsOpen, setLimitsOpen] = useState(false);
  const devMotionRef = useOverlayMotion('drawer-right');
  const [apiState, setApiState] = useState<{ running: boolean; port: number } | null>(null);
  const [webhookState, setWebhookState] = useState<{ inbound: number; outbound: number } | null>(null);

  // Small status on the API / Webhook cards: a few light IPC calls, re-read when that section changes.
  useEffect(() => {
    let alive = true;
    ipc.api?.status()
      .then(res => { if (alive && res?.success) setApiState({ running: !!res.server?.running, port: Number(res.server?.port) || 0 }); })
      .catch(() => undefined);
    Promise.all([
      ipc.tunnel?.status().catch(() => null),
      ipc.workflow?.getTunnelStatus().catch(() => null),
      ipc.api?.listWebhooks().catch(() => null),
    ]).then(([integration, workflow, hooks]) => {
      if (!alive) return;
      setWebhookState({
        inbound: (integration?.active ? 1 : 0) + (workflow?.success && workflow.tunnelActive ? 1 : 0),
        outbound: hooks?.success ? (hooks.webhooks || []).filter(h => h.active).length : 0,
      });
    });
    return () => { alive = false; };
  }, [section]);

  // The store listens for download progress and keeps the "update available" hints on installed apps fresh.
  useEffect(() => initPluginCatalogStore(), []);
  useEffect(() => { if (section === 'plugins') void catalogLoad(); }, [section, catalogLoad]);

  // API is a new feature, Webhook was just moved from Settings: red dot on the card (and on Tools in the rail) until it is opened for the first time.
  const apiSeen = useFeatureSeen('api');
  const webhooksSeen = useFeatureSeen('webhooks');
  useEffect(() => {
    if (section === 'api' || section === 'webhooks') markFeatureSeen(section);
  }, [section]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return plugins;
    return plugins.filter(p => `${p.name} ${p.manifest.description || ''} ${p.id}`.toLowerCase().includes(q));
  }, [plugins, query]);
  const detail = detailId ? plugins.find(p => p.id === detailId) || null : null;

  // Esc closes the top drawer first (app details, then the App development drawer); the settings dialog handles its own Esc.
  useEffect(() => {
    if (modal || limitsOpen || (!detailId && tab !== 'dev')) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (detailId) setDetailId(null);
      else setTab('installed');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, limitsOpen, detailId, tab, setTab]);
  const pagesOf = (id: string) => pages.filter(pg => pg.pluginId === id);

  // Default view: the store while nothing is installed, otherwise the installed apps.
  const view = storeView ?? (loaded && plugins.length === 0 ? 'store' : 'installed');
  const updateOf = (id: string): StoreApp | undefined => storeApps.find(a => a.id === id && a.state === 'update');
  const pick = (kind: 'zip' | 'dev') => { void pickFile(kind); };

  const enable = async (p: PluginInfo) => {
    setBusy(p.id);
    try {
      const res = await ipc.plugins!.enable(p.id);
      if (!res.success) showNotification(res.error || tr('Không bật được ứng dụng'), 'error');
      else showNotification(tr('Đã bật {{name}}', { name: p.name }), 'success');
    } finally {
      setBusy(null);
      reload();
    }
  };

  if (!ipc.plugins) return null;

  // Status ids stay Vietnamese (compared below); the badge shows the name in the UI language
  const WEBHOOK_STATUS_LABEL: Record<string, string> = {
    'Nhận + gửi': tr('Nhận + gửi'), 'Đang nhận': tr('Đang nhận'), 'Đang gửi': tr('Đang gửi'), 'Đang tắt': tr('Đang tắt'),
  };
  const webhookStatus = !webhookState ? null
    : webhookState.inbound && webhookState.outbound ? 'Nhận + gửi'
    : webhookState.inbound ? 'Đang nhận'
    : webhookState.outbound ? 'Đang gửi'
    : 'Đang tắt';
  const sections: Array<{ id: HubSection; icon: React.ReactNode; title: string; desc: string; meta: React.ReactNode; isNew?: boolean }> = [
    {
      id: 'plugins', icon: <PluginIcon />, title: tr('Ứng dụng'),
      desc: tr('Thêm tính năng chạy ngay trong Deplao: trang riêng, panel chat, node workflow…'),
      meta: <Badge size="sm" variant={plugins.length ? 'primary' : 'default'}>{plugins.length ? tr('{{count}} đã cài', { count: plugins.length }) : tr('Chưa cài')}</Badge>,
    },
    {
      id: 'api', icon: <KeyIcon />, title: 'API',
      desc: tr('Cho website, phần mềm, n8n… đọc dữ liệu và gửi tin qua Deplao'),
      meta: apiState
        ? <Badge size="sm" dot variant={apiState.running ? 'success' : 'default'}>{apiState.running ? tr('Đang chạy · {{port}}', { port: apiState.port }) : tr('Đang tắt')}</Badge>
        : null,
      isNew: !apiSeen,
    },
    {
      id: 'webhooks', icon: <WebhookIcon />, title: 'Webhook',
      desc: tr('Nhận dữ liệu từ hệ thống khác, báo sự kiện ra URL của bạn'),
      meta: webhookStatus
        ? <Badge size="sm" dot variant={webhookStatus === 'Đang tắt' ? 'default' : 'success'}>{WEBHOOK_STATUS_LABEL[webhookStatus]}</Badge>
        : null,
      isNew: !webhooksSeen,
    },
  ];

  return (
    <div className="flex-1 h-full overflow-y-auto">
      <div className="max-w-6xl mx-auto px-6 py-6 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-foreground flex items-center gap-2">{trx('<0/> Ứng dụng, API & Webhook', { 0: <PluginIcon className="w-5 h-5 text-primary" /> })}</h1>
            <p className="text-sm text-muted-foreground mt-1">{tr('Cài ứng dụng để thêm tính năng, kết nối website và phần mềm khác qua API và webhook.')}</p>
          </div>
          <div className="flex flex-wrap gap-1">
            {([['#overview', tr('Tài liệu API')], ['#guide/plugins', tr('Tài liệu phát triển ứng dụng')]] as const).map(([hash, label]) => (
              <Button key={hash} variant="ghost" size="sm" leftIcon={<BookIcon className="w-4 h-4" />} title={tr('Mở trong trình duyệt')} onClick={() => openDocs(hash, showNotification)}>
                {label} ↗
              </Button>
            ))}
          </div>
        </div>

        {/* Three sections of the page: big cards, the open section has a border + primary background */}
        <div role="tablist" aria-label={tr('Phần của trang')} className="grid gap-3 md:grid-cols-3">
          {sections.map(sec => {
            const active = section === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-value={sec.id}
                onClick={() => setSection(sec.id)}
                className={cn('press-lg', 
                  'group relative flex items-center gap-3 rounded-xl border-2 p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  active ? 'border-primary bg-primary/10 shadow-sm' : 'border-border bg-card hover:border-primary/40',
                )}
              >
                {sec.isNew && <span className="pointer-events-none absolute right-3 top-3 h-2 w-2 rounded-full bg-destructive" />}
                <span className={cn(
                  'flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl [&>svg]:h-5 [&>svg]:w-5',
                  active ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground group-hover:text-foreground',
                )}>
                  {sec.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={cn('flex flex-wrap items-center gap-2 text-15 font-semibold', active ? 'text-primary' : 'text-foreground')}>
                    {sec.title}{sec.meta}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{sec.desc}</span>
                </span>
              </button>
            );
          })}
        </div>

        {section === 'plugins' && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
            <SegmentedControl
              className="mr-auto max-w-full"
              value={view}
              onValueChange={setStoreView}
              items={[
                { value: 'installed', label: tr('Đã cài ({{count}})', { count: plugins.length }) },
                { value: 'store', label: tr('Kho ứng dụng'), icon: <StoreIcon className="size-4" /> },
              ]}
            />
            {(view === 'store' || plugins.length > 0) && (
              <div className="relative min-w-0">
                <SearchIcon className="w-4 h-4 text-subtle-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none z-10" />
                <Input value={query} onChange={e => setQuery(e.target.value)} placeholder={tr('Tìm ứng dụng…')} className="w-56 max-w-full pl-8" />
              </div>
            )}
            <Button variant="outline" leftIcon={<TerminalIcon className="w-4 h-4" />} title={tr('Thêm thư mục đang phát triển, hướng dẫn và tài liệu API')} onClick={() => setTab('dev')}>
              {tr('Phát triển ứng dụng')}
            </Button>
            <DropdownMenu
              align="end"
              trigger={<Button variant="outline" size="icon" aria-label={tr('Thêm tuỳ chọn')} title={tr('Thêm tuỳ chọn')}><MoreHorizontalIcon className="w-4 h-4" /></Button>}
            >
              <DropdownMenuItem icon={<FileIcon className="size-4" />} disabled={!!catalogBusy} onSelect={() => pick('zip')}>{tr('Cài từ file .zip…')}</DropdownMenuItem>
              <DropdownMenuItem icon={<PlusIcon className="size-4" />} disabled={!!catalogBusy} onSelect={() => setGithubOpen(true)}>{tr('Cài từ link GitHub…')}</DropdownMenuItem>
              <DropdownMenuItem icon={<SettingsIcon className="size-4" />} onSelect={() => setLimitsOpen(true)}>{tr('Giới hạn chung…')}</DropdownMenuItem>
            </DropdownMenu>
          </div>
        )}

        {section === 'api' ? (
          <ApiSettings />
        ) : section === 'webhooks' ? (
          <WebhooksSection />
        ) : (
        <>

        {view === 'store' ? (
          <PluginStoreView query={query} />
        ) : !loaded ? (
          <div className="flex justify-center py-16"><Spinner /></div>
        ) : plugins.length === 0 ? (
          <EmptyHub onStore={() => setStoreView('store')} onZip={() => pick('zip')} busy={!!catalogBusy} />
        ) : (
          <div className="grid gap-4" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(${rem(270)}, 100%), 1fr))` }}>
            {filtered.map(p => (
              <PluginTile
                key={p.id}
                plugin={p}
                pages={pagesOf(p.id)}
                busy={busy === p.id}
                updateVersion={updateOf(p.id)?.latest?.version}
                onOpen={pg => openPluginPage(p.id, pg.id)}
                onEnable={() => enable(p)}
                onDetail={() => setDetailId(p.id)}
                onUpdate={() => { setFocusId(p.id); setStoreView('store'); }}
              />
            ))}
            {!query && (
              <button
                type="button"
                onClick={() => setStoreView('store')}
                className="press-lg rounded-2xl border-2 border-dashed border-border hover:border-primary/60 text-muted-foreground hover:text-foreground min-h-[11.875rem] flex flex-col items-center justify-center gap-2 transition-colors"
              >
                <PlusIcon className="w-7 h-7" />
                <span className="text-sm font-medium">{tr('Thêm ứng dụng')}</span>
              </button>
            )}
            {filtered.length === 0 && <p className="text-sm text-subtle-foreground col-span-full">{trx('Không có ứng dụng khớp "{{query}}".', { query })}</p>}
          </div>
        )}
        </>
        )}
      </div>

      {limitsOpen && <PluginLimitsDialog onClose={() => setLimitsOpen(false)} />}

      {tab === 'dev' && (
        <div ref={devMotionRef} className="fixed inset-0 z-40 flex justify-end bg-black/40" onClick={() => setTab('installed')}>
          <aside
            data-overlay-panel
            className="h-full w-full max-w-[57.5rem] bg-background border-l border-border shadow-2xl flex flex-col"
            onClick={e => e.stopPropagation()}
            aria-label={tr('Phát triển ứng dụng')}
          >
            <div className="px-5 py-4 border-b border-border flex items-center gap-3">
              <span className="w-9 h-9 rounded-lg bg-primary/15 text-primary flex items-center justify-center"><TerminalIcon className="w-5 h-5" /></span>
              <div className="flex-1 min-w-0">
                <p className="text-lg font-semibold text-foreground">{tr('Phát triển ứng dụng')}</p>
                <p className="text-xs text-subtle-foreground">{tr('Thêm thư mục đang phát triển, các bước làm ứng dụng, tài liệu API và SDK')}</p>
              </div>
              <button type="button" onClick={() => setTab('installed')} title={tr('Đóng')} className="w-8 h-8 rounded-lg flex items-center justify-center text-muted-foreground hover:bg-card hover:text-foreground press-sm">
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5">
              <PluginDevPanel plugins={plugins} busy={!!busy} onAddDevFolder={() => pick('dev')} onOpenDetail={p => setDetailId(p.id)} />
            </div>
          </aside>
        </div>
      )}

      {detail && (
        <PluginDetail plugin={detail} pages={pagesOf(detail.id)} onClose={() => setDetailId(null)} onChanged={() => { reload(); }} />
      )}

      <StoreInstallHost />
    </div>
  );
}

export function PluginTile({ plugin: p, pages, busy, updateVersion, onOpen, onEnable, onDetail, onUpdate }: {
  plugin: PluginInfo;
  pages: PluginUiContribution[];
  busy: boolean;
  /** Newer version in the store, if any. */
  updateVersion?: string;
  onOpen: (page: PluginUiContribution) => void;
  onEnable: () => void;
  onDetail: () => void;
  onUpdate?: () => void;
}) {
  const enabled = p.status === 'enabled';
  const broken = p.status === 'invalid' || p.status === 'disabled_crash';
  const features = pluginFeatures(p);
  const c = p.manifest.contributes || {};
  const where = !pages.length && enabled
    ? [c.chatPanels?.length ? tr('màn chat') : '', (c.workflowNodes?.length || c.triggers?.length) ? 'Workflow' : ''].filter(Boolean).join(tr(' và '))
    : '';
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onDetail}
      onKeyDown={e => { if (e.key === 'Enter') onDetail(); }}
      className="rounded-2xl border border-border bg-card p-4 flex flex-col gap-3 hover:border-primary/50 transition-colors cursor-pointer text-left"
    >
      <div className="flex items-start gap-3">
        <PluginAvatar id={p.id} name={p.name} icon={p.icon} size={48} rounded={14} />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-foreground truncate" title={p.name}>{p.name}</p>
          <p className="text-11 text-subtle-foreground truncate">{p.manifest.author ? `${p.manifest.author} · ` : ''}v{p.version}{p.source_type === 'dev' ? tr(' · dev') : ''}</p>
          <div className="mt-1 flex items-center gap-1.5 text-11">
            <span className={`w-1.5 h-1.5 rounded-full ${enabled ? 'bg-success' : broken ? 'bg-destructive' : 'bg-accent'}`} />
            <span className={enabled ? 'text-success' : broken ? 'text-destructive' : 'text-muted-foreground'}>{enabled ? tr('Đang bật') : broken ? tr('Có lỗi') : tr('Đang tắt')}</span>
            <span className="text-subtle-foreground">·</span>
            <span className="text-muted-foreground">{RUNTIME[p.runtime].label}</span>
          </div>
          {updateVersion && onUpdate && (
            <button type="button" onClick={e => { e.stopPropagation(); onUpdate(); }} className="mt-1 text-11 font-medium text-primary hover:underline">
              {tr('Có bản {{version}}', { version: updateVersion })}
            </button>
          )}
        </div>
      </div>
      <p className="text-xs text-muted-foreground leading-relaxed line-clamp-3 min-h-[3.2em]">{p.manifest.description || tr('Không có mô tả.')}</p>
      {features.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {features.map(f => <span key={f} className="px-2 py-0.5 rounded-full text-10 bg-muted text-foreground/80">{f}</span>)}
        </div>
      )}
      <div className="mt-auto flex items-center gap-2 pt-1" onClick={e => e.stopPropagation()}>
        {enabled && pages.length > 0 && (
          <button type="button" onClick={() => onOpen(pages[0])} className="press flex-1 py-2 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground text-sm font-medium">
            {tr('Mở')}
          </button>
        )}
        {enabled && !pages.length && (
          <span className="flex-1 text-11 text-muted-foreground">{where ? tr('Dùng trong {{where}}', { where }) : tr('Đang chạy nền')}</span>
        )}
        {!enabled && (
          <button type="button" disabled={busy} onClick={onEnable} className="press flex-1 py-2 rounded-lg bg-muted hover:bg-accent text-foreground text-sm font-medium disabled:opacity-50">
            {busy ? tr('Đang bật…') : broken ? tr('Bật lại') : tr('Bật')}
          </button>
        )}
        <button type="button" onClick={onDetail} title={tr('Chi tiết, cài đặt, nhật ký')} className="w-9 h-9 rounded-lg bg-muted hover:bg-accent text-foreground/80 flex items-center justify-center press-sm">
          <SettingsIcon className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

function EmptyHub({ onStore, onZip, busy }: { onStore: () => void; onZip: () => void; busy: boolean }) {
  return (
    <div className="rounded-2xl border border-border bg-card px-6 py-14 text-center">
      <div className="mx-auto w-14 h-14 rounded-2xl bg-primary/15 text-primary flex items-center justify-center mb-4">
        <PluginIcon className="w-7 h-7" />
      </div>
      <p className="text-base font-semibold text-foreground">{tr('Chưa có ứng dụng nào')}</p>
      <p className="text-sm text-muted-foreground mt-1 max-w-md mx-auto">{tr('Vào Kho ứng dụng để cài ngay, hoặc cài từ file .zip do nhà cung cấp gửi.')}</p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <Button leftIcon={<StoreIcon className="size-4" />} onClick={onStore}>{tr('Xem Kho ứng dụng')}</Button>
        <Button variant="secondary" disabled={busy} onClick={onZip}>{tr('Cài từ file .zip')}</Button>
      </div>
    </div>
  );
}
