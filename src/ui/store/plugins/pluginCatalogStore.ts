/**
 * pluginCatalogStore: the app store (catalog of Deplao apps on GitHub) as seen by the Apps page, plus the one install
 * flow shared by every way of installing (store, GitHub link, .zip, dev folder). Use selectors when reading.
 */
import { create } from 'zustand';
import ipc, { PluginInstallPreview, StoreApp, StoreProgress } from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { usePluginStore } from '@/store/plugins/pluginStore';
import { tr } from '../../../shared/i18n';

export const EMPTY_STORE_APPS: StoreApp[] = [];
const EMPTY_PROGRESS: Record<string, StoreProgress> = {};

export type HubView = 'installed' | 'store';

export type InstallModal =
  | { kind: 'install'; preview: PluginInstallPreview }
  | { kind: 'credentials'; name: string; apiKey: string; secret: string; baseUrl: string }
  /** Shown after an install when the app has its own page, so the user can open it right away. */
  | { kind: 'done'; name: string; pluginId: string }
  | null;

interface CatalogStore {
  apps: StoreApp[];
  loading: boolean;
  loaded: boolean;
  error: string | null;
  /** Epoch ms until which GitHub refuses requests (rate limit), 0 when not limited. */
  rateLimitedUntil: number;
  /** Download progress per app id (or "owner/repo" for a GitHub link). */
  progress: Record<string, StoreProgress>;
  view: HubView | null;
  /** App whose store detail is open. */
  focusId: string | null;
  /** Id being downloaded, or 'pick-zip' / 'pick-dev' while a file picker is open. */
  busyId: string | null;
  modal: InstallModal;
  githubDialogOpen: boolean;

  load: (refresh?: boolean) => Promise<void>;
  setView: (view: HubView) => void;
  setFocusId: (id: string | null) => void;
  setGithubDialogOpen: (open: boolean) => void;
  setModal: (modal: InstallModal) => void;
  install: (id: string) => Promise<void>;
  /** Returns an error text (already translated) when the link is refused, null otherwise. */
  installRepo: (repo: string) => Promise<string | null>;
  pick: (kind: 'zip' | 'dev') => Promise<void>;
}

const notify = (msg: string, kind: 'success' | 'error' | 'info' | 'warning' = 'info') => useAppStore.getState().showNotification(msg, kind);

export const usePluginCatalogStore = create<CatalogStore>((set, get) => ({
  apps: EMPTY_STORE_APPS,
  loading: false,
  loaded: false,
  error: null,
  rateLimitedUntil: 0,
  progress: EMPTY_PROGRESS,
  view: null,
  focusId: null,
  busyId: null,
  modal: null,
  githubDialogOpen: false,

  load: async (refresh = false) => {
    if (!ipc.plugins || get().loading) return;
    set({ loading: true });
    try {
      const res = await ipc.plugins.storeList(refresh);
      if (res.success) {
        set({
          apps: res.apps || EMPTY_STORE_APPS,
          error: res.catalogError || null,
          rateLimitedUntil: res.rateLimitedUntil || 0,
          loaded: true,
        });
      } else {
        set({ error: res.error || tr('Không tải được Kho ứng dụng'), loaded: true });
      }
    } catch (e: any) {
      set({ error: e?.message || tr('Không tải được Kho ứng dụng'), loaded: true });
    } finally {
      set({ loading: false });
    }
  },

  setView: (view) => set({ view }),
  setFocusId: (focusId) => set({ focusId }),
  setGithubDialogOpen: (githubDialogOpen) => set({ githubDialogOpen }),
  setModal: (modal) => set({ modal }),

  install: async (id) => {
    if (get().busyId) return;
    set({ busyId: id });
    try {
      const res = await ipc.plugins!.storeInstall(id);
      if (!res.success || !res.preview) { notify(res.error || tr('Không tải được ứng dụng'), 'error'); return; }
      set({ modal: { kind: 'install', preview: res.preview } });
    } catch (e: any) {
      notify(e?.message || tr('Không tải được ứng dụng'), 'error');
    } finally {
      set(s => ({ busyId: null, progress: dropKey(s.progress, id) }));
    }
  },

  installRepo: async (repo) => {
    if (get().busyId) return null;
    set({ busyId: repo });
    try {
      const res = await ipc.plugins!.storeInstallRepo(repo);
      if (!res.success || !res.preview) return res.error || tr('Không tải được ứng dụng');
      set({ modal: { kind: 'install', preview: res.preview }, githubDialogOpen: false });
      return null;
    } catch (e: any) {
      return e?.message || tr('Không tải được ứng dụng');
    } finally {
      set(s => ({ busyId: null, progress: dropKey(s.progress, repo) }));
    }
  },

  pick: async (kind) => {
    if (get().busyId) return;
    set({ busyId: `pick-${kind}` });
    try {
      const res = kind === 'zip' ? await ipc.plugins!.pickZip() : await ipc.plugins!.pickDevFolder();
      if (!res.success) { notify(res.error || tr('Gói ứng dụng không hợp lệ'), 'error'); return; }
      if (!res.canceled && res.preview) set({ modal: { kind: 'install', preview: res.preview } });
    } finally {
      set({ busyId: null });
    }
  },
}));

function dropKey(map: Record<string, StoreProgress>, key: string): Record<string, StoreProgress> {
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
}

let wired = false;

/** Listens for download progress and app changes (idempotent, returns the unsubscribe). */
export function initPluginCatalogStore(): () => void {
  if (wired || !ipc.plugins) return () => undefined;
  wired = true;
  const offProgress = ipc.on?.('plugins:storeProgress', (p: StoreProgress) => {
    if (p?.id) usePluginCatalogStore.setState(s => ({ progress: { ...s.progress, [p.id]: p } }));
  });
  // Installed state in the catalog follows installs / uninstalls from anywhere.
  const offChanged = ipc.on?.('plugins:changed', () => { if (usePluginCatalogStore.getState().loaded) void usePluginCatalogStore.getState().load(); });
  return () => {
    wired = false;
    offProgress?.();
    offChanged?.();
  };
}

/** Opens "Ứng dụng, API & Webhook" on the store view; with an app id, its detail drawer is open too. */
export function openPluginStore(appId?: string): void {
  const app = useAppStore.getState();
  app.setPluginHubSection('plugins');
  app.setPluginHubTab('installed');
  app.openPluginHub();
  const cat = usePluginCatalogStore.getState();
  cat.setView('store');
  cat.setFocusId(appId ?? null);
  void cat.load();
}

/** Refreshes the installed list and the catalog after an install. */
export function reloadAfterInstall(): void {
  void usePluginStore.getState().load();
  void usePluginCatalogStore.getState().load();
}
