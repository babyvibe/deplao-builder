/**
 * Settings → Internet & Cloud (server only): all Cloudflare configuration in one place, in 5 tabs (kit Tabs, underline):
 *  1. "Kết nối & Đồng bộ": the Cloudflare account card (connected: permission per feature + Manage; not connected: the 3-step Connect
 *     card), two area cards (Internet address · Data sync, a radio group) and the selected area below (AddressSection, or the
 *     sync overview: Storage card + Sync settings / Status / Usage cards).
 *  2. "Kho lưu" (storage picker + image/file options) · 3. "Mức sử dụng & Chi phí" · 4. "Nâng cao" · 5. "Nhật ký đồng bộ": all drawn by
 *     SyncSection with `view`, whatever area is selected.
 *  - State is read on open, every 15 s while the window is visible, and right away when main reports CLOUD_CHANGED_EVENT (bursts are merged).
 *    All state reads are local in main; Cloudflare calls (recheck, health) only run when the user clicks.
 *  - nav:settings { tab: 'cloud', subtab }: 'address' | 'sync' (old 'media' | 'db' → 'sync') open tab 1 with that area selected;
 *    'storage' | 'usage' | 'advanced' | 'log' open that tab. The tab and area last chosen are remembered until the app is closed.
 *  - Storage (R2 / Google Drive): storage.status() is read together with the connection (area 'connection'), set into StorageContext
 *    and passed down to SyncSection. Old app builds without storage → as before (R2).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '@/store/app/appStore';
import { showConfirm } from '@/components/common/ConfirmDialog';
import { BrandLogo } from '@/components/common/brand/BrandLogo';
import {
  BarChartIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  FileTextIcon,
  GlobeIcon,
  HardDriveIcon,
  KeyIcon,
  LinkIcon,
  RefreshIcon,
  SlidersIcon,
  UnlinkIcon,
} from '@/components/common/icons';
import {
  Badge,
  Button,
  Card,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type BadgeVariant,
} from '@/components/ui';
import { cn } from '@/lib/cn';
import { publishPublicAddresses } from '../../common/cloud/PublicAddressCard';
import type {
  CloudConnectionStatus,
  CloudStorageProvider,
  CloudStorageStatus,
  PublicAddress,
  SyncOverview,
  TunnelConfigView,
} from '../../../../shared/cloud/cloudContracts';
import AddressSection from './address/AddressSection';
import SyncSection from './sync/SyncSection';
import { ConnectCard } from './CloudConnect';
import { RestoreStateBanner } from './restore/RestoreStateBanner';
import { syncMediaHint, syncMeta } from './sync/syncHelpers';
import {
  CLOUD_AREAS,
  cloudApi,
  CloudSpinner,
  fmtDate,
  Notice,
  openExternalUrl,
  permissionOf,
  sectionTarget,
  StorageContext,
  toCloudSection,
  useCloudAction,
  useCloudChanged,
  useVisibleInterval,
  workersAccessLine,
  type CloudArea,
  type CloudPane,
  type CloudSection,
  type CloudTab,
} from './cloudUi';
import { SettingsPage } from '../settingsUi';
import { tr, appLocale } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

export type { CloudSection } from './cloudUi';

/** Initial data (test / pre-read). */
export interface CloudSnapshot {
  connection: CloudConnectionStatus | null;
  tunnelConfig: TunnelConfigView | null;
  addresses: PublicAddress[];
  /** Data sync (sync.get()). */
  sync: SyncOverview | null;
  /** Storage (storage.status()); null = unknown / old app build → R2 as before. */
  storage: CloudStorageStatus | null;
}

export interface CloudSettingsProps {
  /** Section to open by default (nav:settings { tab: 'cloud', subtab }): an area ('address' | 'sync') or a tab; also accepts the old ids 'media' / 'db' (→ 'sync'). */
  initialSubtab?: CloudSection | 'media' | 'db' | null;
  initial?: Partial<CloudSnapshot>;
}

// Tab and area currently selected, remembered until the app is closed (leaving the Settings tab and coming back still lands in the right place).
let rememberedTab: CloudTab = 'connect';
let rememberedPane: CloudPane = 'address';

/** Status read group: both main's 'media' and 'db' re-read the Data sync overview. */
type CloudLoad = 'connection' | 'tunnel' | 'sync';

function loadsFor(areas: CloudArea[]): CloudLoad[] {
  return Array.from(new Set(areas.map((area): CloudLoad => (area === 'media' || area === 'db' ? 'sync' : area))));
}

type Meta = { text: string; variant: BadgeVariant } | null;

function addressMeta(config: TunnelConfigView | null, addresses: PublicAddress[]): Meta {
  if (!config) return null;
  const enabled = addresses.filter(a => a.enabled);
  if (enabled.some(a => a.state === 'error')) return { text: tr('Có lỗi'), variant: 'destructive' };
  if (enabled.some(a => a.state === 'restarting')) return { text: tr('Đang chạy lại'), variant: 'warning' };
  if (config.mode === 'cloudflare_auto') {
    if (!config.auto) return { text: tr('Chưa cấu hình'), variant: 'default' };
    if (!enabled.length) return { text: tr('Đang tắt'), variant: 'default' };
    return { text: config.auto.layout === 'split' ? tr('Cố định · 3 tên') : tr('Cố định · 1 tên miền'), variant: 'success' };
  }
  if (!enabled.length) return { text: tr('Đang tắt'), variant: 'default' };
  if (config.mode === 'quick') return { text: tr('Địa chỉ tạm'), variant: 'warning' };
  const relay = addresses.find(a => a.service === 'relay');
  const label = config.mode === 'ngrok' ? 'ngrok' : tr('thủ công');
  return relay?.kind === 'temporary'
    ? { text: tr('Địa chỉ tạm · {{label}}', { label }), variant: 'warning' }
    : { text: tr('Cố định · {{label}}', { label }), variant: 'success' };
}

/**
 * Summary of the token's permissions + the issues to fix. When the storage is Google Drive, R2 permissions are no longer needed for Data sync
 * → no reminder.
 */
function connectionSummary(c: CloudConnectionStatus, now = Date.now(), provider: CloudStorageProvider = 'r2') {
  const zonesText = c.zones.length ? tr('tên miền {{v1}}', { v1: c.zones.map(z => z.name).join(', ') }) : tr('chưa có tên miền');
  const tunnel = permissionOf(c, 'tunnel');
  const r2 = provider === 'r2' ? permissionOf(c, 'r2') : null;
  const issues: Array<{ tone: 'warning' | 'destructive'; text: string }> = [];
  if (tunnel && !tunnel.ok) {
    issues.push({ tone: 'warning', text: tr('Địa chỉ cố định: thiếu {{v1}}', { v1: tunnel.missing?.length ? tunnel.missing.join(', ') : tr('quyền Cloudflare Tunnel, DNS') }) });
  }
  if (r2?.r2NotEnabled) {
    issues.push({ tone: 'warning', text: tr('Đồng bộ dữ liệu: tài khoản chưa bật R2 (Cloudflare → R2 Object Storage)') });
  } else if (r2 && !r2.ok) {
    issues.push({ tone: 'warning', text: tr('Đồng bộ dữ liệu: thiếu {{v1}}', { v1: r2.missing?.length ? r2.missing.join(', ') : tr('quyền Workers R2 Storage') }) });
  }
  if (c.tokenExpiresOn) {
    const exp = Date.parse(c.tokenExpiresOn);
    if (Number.isFinite(exp)) {
      const days = (exp - now) / 86_400_000;
      if (days < 0) issues.push({ tone: 'destructive', text: tr('Token đã hết hạn ngày {{v1}}, tạo token mới rồi bấm Quản lý → Đổi token.', { v1: fmtDate(exp) }) });
      else if (days <= 14) issues.push({ tone: 'warning', text: tr('Token hết hạn ngày {{v1}}.', { v1: fmtDate(exp) }) });
    }
  }
  if (c.lastError) issues.push({ tone: 'destructive', text: c.lastError });
  const allOk = !issues.length;
  const perms = provider === 'r2' ? 'Tunnel, DNS, R2' : 'Tunnel, DNS';
  const line = allOk ? tr('Token hợp lệ · đủ quyền {{perms}} · {{zonesText}}', { perms, zonesText }) : tr('Token hợp lệ · {{zonesText}}', { zonesText });
  const dot = issues.some(i => i.tone === 'destructive') ? 'bg-destructive' : allOk ? 'bg-success' : 'bg-warning';
  return { line, issues, dot };
}

const SECTIONS: Array<{ id: CloudPane; icon: React.ReactNode; title: string; desc: string }> = [
  { id: 'address', icon: <GlobeIcon />, title: tr('Địa chỉ Internet'), desc: tr('Cho nhân viên ở xa, API, thanh toán và webhook') },
  { id: 'sync', icon: <RefreshIcon />, title: tr('Đồng bộ dữ liệu'), desc: tr('Sao lưu tin nhắn, danh bạ, ảnh, file lên R2 hoặc Google Drive; khôi phục khi đổi máy') },
];

function safe<T>(p: Promise<T> | undefined): Promise<T | null> {
  return Promise.resolve(p).then(v => v ?? null, () => null);
}

export default function CloudSettings({ initialSubtab, initial }: CloudSettingsProps) {
  const setView = useAppStore(s => s.setView);
  const { busy, run } = useCloudAction();
  const api = cloudApi();

  const initialTarget = (() => {
    const first = toCloudSection(initialSubtab);
    return first ? sectionTarget(first) : null;
  })();
  const [tab, setTabState] = useState<CloudTab>(() => initialTarget?.tab ?? rememberedTab);
  const [section, setSectionState] = useState<CloudPane>(() => initialTarget?.pane ?? rememberedPane);
  const setTab = useCallback((next: CloudTab) => {
    rememberedTab = next;
    setTabState(next);
  }, []);
  const setSection = useCallback((next: CloudPane) => {
    rememberedPane = next;
    setSectionState(next);
  }, []);
  /** Open the tab / area a nav id points to. */
  const goTo = useCallback((id: CloudSection) => {
    const target = sectionTarget(id);
    setTab(target.tab);
    if (target.pane) setSection(target.pane);
  }, [setTab, setSection]);
  useEffect(() => {
    const next = toCloudSection(initialSubtab);
    if (next) goTo(next);
  }, [initialSubtab, goTo]);
  useEffect(() => {
    const onNav = (e: Event) => {
      const detail = (e as CustomEvent).detail || {};
      const next = detail.tab === 'cloud' ? toCloudSection(detail.subtab) : null;
      if (next) goTo(next);
    };
    window.addEventListener('nav:settings', onNav);
    return () => window.removeEventListener('nav:settings', onNav);
  }, [goTo]);

  const [loaded, setLoaded] = useState(initial?.connection !== undefined);
  const [connection, setConnection] = useState<CloudConnectionStatus | null>(initial?.connection ?? null);
  const [tunnelConfig, setTunnelConfig] = useState<TunnelConfigView | null>(initial?.tunnelConfig ?? null);
  const [addresses, setAddresses] = useState<PublicAddress[]>(initial?.addresses ?? []);
  const [sync, setSync] = useState<SyncOverview | null>(initial?.sync ?? null);
  const [storage, setStorage] = useState<CloudStorageStatus | null>(initial?.storage ?? null);
  const [editingToken, setEditingToken] = useState(false);
  const connectRef = useRef<HTMLDivElement | null>(null);

  /** Storage (old app build without storage → keep null = R2 as before). */
  const loadStorage = useCallback(async () => {
    const cf = cloudApi();
    if (typeof cf?.storage?.status !== 'function') return;
    const res = await safe(cf.storage.status());
    if (res?.success && res.storage) setStorage(res.storage);
  }, []);

  const load = useCallback(async (what: CloudLoad) => {
    const cf = cloudApi();
    if (!cf) return;
    if (what === 'connection') {
      // Storage changes come in the same 'connection' group (main reports when the storage or the Google login changes).
      const [res] = await Promise.all([safe(cf.status()), loadStorage()]);
      if (res?.success && res.connection) setConnection(res.connection);
    } else if (what === 'tunnel') {
      const [cfg, addr] = await Promise.all([safe(cf.tunnel.getConfig()), safe(cf.tunnel.addresses())]);
      if (cfg?.success && cfg.config) setTunnelConfig(cfg.config);
      if (addr?.success && Array.isArray(addr.addresses)) {
        setAddresses(addr.addresses);
        publishPublicAddresses(addr.addresses);
      }
    } else if (typeof cf.sync?.get === 'function') {
      const res = await safe(cf.sync.get());
      if (res?.success && res.overview) setSync(res.overview);
    }
  }, [loadStorage]);

  const refresh = useCallback(async (areas: CloudArea[] = CLOUD_AREAS) => {
    await Promise.all(loadsFor(areas).map(load));
    setLoaded(true);
  }, [load]);

  useEffect(() => { void refresh(); }, [refresh]);
  useVisibleInterval(() => { void refresh(); }, 15_000, !!api);
  useCloudChanged(areas => { void refresh(areas); });

  const scrollToConnect = useCallback(() => {
    setTab('connect'); // the account card / Connect card lives in the first tab
    if (connection?.connected) setEditingToken(true);
    window.setTimeout(() => {
      connectRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      connectRef.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
    }, 50);
  }, [connection?.connected, setTab]);

  const recheck = async () => {
    const res = await run('recheck', () => cloudApi()?.recheck(), tr('Đã kiểm tra lại token'));
    if (res?.connection) setConnection(res.connection);
    if (res) {
      void loadStorage(); // Whether R2 is ready changes with the token's permissions
      void refresh(['tunnel', 'media', 'db']);
    }
  };

  const disconnect = async () => {
    const ok = await showConfirm({
      title: tr('Ngắt kết nối Cloudflare?'),
      message: storage?.provider === 'gdrive'
        ? tr('Địa chỉ cố định trên máy này sẽ dừng; đồng bộ dữ liệu lên Google Drive vẫn chạy. Dữ liệu đã có trên Cloudflare vẫn giữ nguyên.')
        : tr('Địa chỉ cố định và đồng bộ dữ liệu trên máy này sẽ dừng. Dữ liệu đã có trên Cloudflare vẫn giữ nguyên.'),
      confirmText: tr('Ngắt kết nối'),
      variant: 'danger',
    });
    if (!ok) return;
    if (await run('disconnect', () => cloudApi()?.disconnect(), tr('Đã ngắt kết nối Cloudflare'))) void refresh();
  };

  const onConnected = (next: CloudConnectionStatus) => {
    setConnection(next);
    setEditingToken(false);
    void refresh();
  };

  const pageDescription = storage?.provider === 'gdrive'
    ? tr('Địa chỉ cố định cho nhân viên và đối tác trên Cloudflare, lưu media và sao lưu lên Google Drive của bạn')
    : tr('Địa chỉ cố định cho nhân viên và đối tác, lưu media, sao lưu trên Cloudflare, Google Drive của bạn');

  if (!api) {
    return (
      <SettingsPage title={tr('Internet & Cloud')} description={pageDescription} width="wide">
      <div className="space-y-5">
        <Notice tone="warning" title={tr('Bản app này chưa có tính năng Cloudflare')}>
          <p>{tr('Cập nhật Deplao lên bản mới nhất để dùng địa chỉ cố định, lưu media và sao lưu lên Cloudflare.')}</p>
        </Notice>
      </div>
      </SettingsPage>
    );
  }

  const connected = !!connection?.connected;
  const brokenToken = !connected && !!connection?.accountId;
  const metas: Record<CloudPane, Meta> = {
    address: addressMeta(tunnelConfig, addresses),
    sync: syncMeta(connection, sync, Date.now(), storage),
  };
  // "ảnh 614/24.625" (images 614/24.625) next to the Data sync label while images are included.
  const hints: Partial<Record<CloudPane, string | null>> = { sync: syncMediaHint(sync) };

  let strip: React.ReactNode;
  if (!loaded) {
    strip = (
      <Card className="flex items-center gap-2 p-6 text-13 text-muted-foreground">
        {trx('<0/> Đang đọc trạng thái Cloudflare…', { 0: <CloudSpinner className="h-3.5 w-3.5" /> })}
      </Card>
    );
  } else if (connected && !editingToken) {
    const summary = connectionSummary(connection!, Date.now(), storage?.provider ?? 'r2');
    // Worker + D1 for apps: not required → an info line only, it does not change the color dot / connection issues.
    const workersLine = workersAccessLine(connection);
    strip = (
      <Card className="flex flex-wrap items-center gap-4 p-6" title={connection!.checkedAt ? tr('Kiểm tra lúc {{v1}}', { v1: new Date(connection!.checkedAt).toLocaleString(appLocale()) }) : undefined}>
        <BrandLogo brand="cloudflare" size={48} />
        <div className="min-w-0 flex-1 basis-56 space-y-0.5">
          <p className="flex items-center gap-2 text-15 font-semibold text-foreground">
            <span className={cn('size-2.5 flex-shrink-0 rounded-full', summary.dot)} aria-hidden="true" />
            <span className="min-w-0 break-words">
              {trx('Cloudflare đã kết nối{{v1}}', { v1: connection!.accountName ? ` · ${connection!.accountName}` : '' })}
            </span>
          </p>
          <p className="text-13 text-muted-foreground">{summary.line}</p>
          {summary.issues.map(issue => (
            <p key={issue.text} className={cn('text-13', issue.tone === 'destructive' ? 'text-destructive' : 'text-warning')}>{issue.text}</p>
          ))}
          {workersLine && <p className="text-13 text-muted-foreground">{workersLine.text}</p>}
        </div>
        <DropdownMenu
          align="end"
          trigger={(
            <Button variant="outline" loading={busy === 'recheck' || busy === 'disconnect'} rightIcon={<ChevronDownIcon className="h-4 w-4" />}>
              {tr('Quản lý')}
            </Button>
          )}
        >
          <DropdownMenuItem icon={<RefreshIcon />} onSelect={() => void recheck()}>{tr('Kiểm tra lại token')}</DropdownMenuItem>
          <DropdownMenuItem icon={<KeyIcon />} onSelect={() => setEditingToken(true)}>{tr('Đổi token')}</DropdownMenuItem>
          <DropdownMenuItem icon={<ExternalLinkIcon />} onSelect={() => openExternalUrl(connection!.accountId ? `https://dash.cloudflare.com/${connection!.accountId}` : 'https://dash.cloudflare.com/')}>
            {tr('Mở Cloudflare')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem destructive icon={<UnlinkIcon />} onSelect={() => void disconnect()}>{tr('Ngắt kết nối')}</DropdownMenuItem>
        </DropdownMenu>
      </Card>
    );
  } else {
    strip = (
      <div ref={connectRef} className="space-y-3">
        {brokenToken && !editingToken && (
          <Notice tone="destructive" title={tr('Token Cloudflare không còn dùng được')}>
            <p>{trx('{{v1}} Dán token mới để các tính năng chạy lại.', { v1: connection?.lastError || tr('Token đã bị thu hồi hoặc hết hạn.') })}</p>
          </Notice>
        )}
        <ConnectCard
          title={connected ? tr('Đổi token Cloudflare') : tr('Kết nối Cloudflare')}
          initialAccountId={connection?.accountId ?? ''}
          onConnected={onConnected}
          onCancel={connected ? () => setEditingToken(false) : undefined}
        />
      </div>
    );
  }

  const loading = !loaded && !tunnelConfig && !sync;
  const syncProps = {
    connection,
    storage,
    onStorage: setStorage,
    overview: sync,
    onOverview: setSync,
    onRefresh: () => void refresh(['db']),
    onConnect: scrollToConnect,
    onRecheck: () => void recheck(),
    rechecking: busy === 'recheck',
    showRestoreBanner: false,
    onOpenTab: (view: 'overview' | CloudTab) => setTab(view === 'overview' ? 'connect' : view as CloudTab),
  };
  const TABS: Array<{ id: CloudTab; icon: React.ReactNode; title: string }> = [
    { id: 'connect', icon: <LinkIcon />, title: tr('Kết nối & Đồng bộ') },
    { id: 'storage', icon: <HardDriveIcon />, title: tr('Kho lưu') },
    { id: 'usage', icon: <BarChartIcon />, title: tr('Mức sử dụng & Chi phí') },
    { id: 'advanced', icon: <SlidersIcon />, title: tr('Nâng cao') },
    { id: 'log', icon: <FileTextIcon />, title: tr('Nhật ký đồng bộ') },
  ];
  const spinner = <div className="flex justify-center py-12"><CloudSpinner className="h-5 w-5" /></div>;

  const page = (
    <SettingsPage title={tr('Internet & Cloud')} description={pageDescription} width="wide">
    <div className="space-y-5">
      <RestoreStateBanner onOpenAccounts={() => setView('dashboard')} />

      <Tabs value={tab} onValueChange={value => setTab(value as CloudTab)}>
        <TabsList aria-label={tr('Các phần của trang')} className="mb-5">
          {TABS.map(item => (
            <TabsTrigger key={item.id} value={item.id} icon={item.icon} className="h-10">{item.title}</TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="connect" className="space-y-5">
          {strip}

          <div role="radiogroup" aria-label={tr('Phần của trang')} className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-4">
            {SECTIONS.map(sec => {
              const active = section === sec.id;
              const meta = metas[sec.id];
              const hint = hints[sec.id];
              return (
                <button
                  key={sec.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-value={sec.id}
                  onClick={() => setSection(sec.id)}
                  className={cn('press-lg',
                    'group relative flex items-start gap-4 rounded-xl border p-6 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active ? 'border-primary bg-primary/5' : 'border-border bg-card hover:border-primary/40',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="flex size-12 flex-shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground [&>svg]:size-6"
                  >
                    {sec.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-15 font-semibold text-foreground">
                      {sec.title}
                      {meta && <Badge size="sm" dot variant={meta.variant}>{meta.text}</Badge>}
                      {hint && <span className="text-13 font-normal tabular-nums text-muted-foreground">{hint}</span>}
                    </span>
                    <span className="mt-1 block text-13 leading-relaxed text-muted-foreground">{sec.desc}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {loading ? spinner : section === 'address' ? (
            <AddressSection
              connection={connection}
              config={tunnelConfig}
              addresses={addresses}
              onTunnelChange={patch => {
                if (patch.config) setTunnelConfig(patch.config);
                if (patch.addresses) setAddresses(patch.addresses);
              }}
              onRefresh={() => void refresh(['tunnel'])}
              onConnect={scrollToConnect}
              onRecheck={() => void recheck()}
              rechecking={busy === 'recheck'}
            />
          ) : (
            <SyncSection {...syncProps} view="overview" />
          )}
        </TabsContent>

        {(['storage', 'usage', 'advanced', 'log'] as const).map(id => (
          <TabsContent key={id} value={id}>
            {loading ? spinner : <SyncSection {...syncProps} view={id} />}
          </TabsContent>
        ))}
      </Tabs>
    </div>
    </SettingsPage>
  );

  // Storage for every piece below (SyncSection, the file cleanup dialog, the restore wizard opened from this page…).
  return <StorageContext.Provider value={storage}>{page}</StorageContext.Provider>;
}
