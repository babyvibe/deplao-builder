/**
 * LocalAiSuggestion: offers the app "Trợ lý AI trên máy" as a way to run Deplao's AI on the ChatGPT / Claude /
 * Google plan the user already has. The card walks through install -> turn on -> set up, and disappears once an assistant uses the app.
 * The install itself is the store flow (StoreInstallHost must be mounted by the page).
 */
import React, { useCallback, useEffect, useState } from 'react';
import ipc from '@/lib/ipc';
import { Button, Card } from '@/components/ui';
import { CloseIcon } from '@/components/common/icons';
import PluginAvatar from '@/components/plugins/hub/PluginAvatar';
import { useStoreInstall } from '@/components/plugins/store/useStoreInstall';
import { initPluginCatalogStore, openPluginStore, usePluginCatalogStore } from '@/store/plugins/pluginCatalogStore';
import { usePluginStore } from '@/store/plugins/pluginStore';
import { useAppStore } from '@/store/app/appStore';
import { LOCAL_AI_PLUGIN_ID } from '../../../../shared/plugins/pluginCatalog';
import { tr } from '../../../../shared/i18n';

const HIDDEN_KEY = 'deplao:localAiSuggestionHidden';

export type LocalAiState = 'unavailable' | 'install' | 'enable' | 'setup' | 'used';

interface AssistantRef { platform: string; baseUrl?: string | null }

/** State of the app for this machine plus the one action that moves it forward. */
export function useLocalAiApp(assistants: readonly AssistantRef[]) {
  const catalogLoaded = usePluginCatalogStore(s => s.loaded);
  const catalogApps = usePluginCatalogStore(s => s.apps);
  const catalogError = usePluginCatalogStore(s => s.error);
  const plugins = usePluginStore(s => s.plugins);
  const pages = usePluginStore(s => s.contributions.pages);
  const openPluginPage = useAppStore(s => s.openPluginPage);
  const showNotification = useAppStore(s => s.showNotification);
  const { install, busyId, progress } = useStoreInstall();
  const [enabling, setEnabling] = useState(false);

  useEffect(() => {
    if (!ipc.plugins) return;
    const off = initPluginCatalogStore();
    const cat = usePluginCatalogStore.getState();
    if (!cat.loaded) void cat.load();
    return off;
  }, []);

  // Apps do not run on employee machines or remote workspaces; the store list is refused there (with no bundled apps).
  const available = !!ipc.plugins && catalogLoaded && !(catalogError && catalogApps.length === 0);
  const plugin = plugins.find(p => p.id === LOCAL_AI_PLUGIN_ID);
  // Not installed: only offer the install when the store lists the app with a release to download.
  const catalogEntry = catalogApps.find(a => a.id === LOCAL_AI_PLUGIN_ID);
  const inUse = assistants.some(a => a.platform === 'plugin' && !!a.baseUrl && a.baseUrl.startsWith(`plugin://${LOCAL_AI_PLUGIN_ID}/`));

  let state: LocalAiState;
  if (!available) state = 'unavailable';
  else if (!plugin) state = catalogEntry && catalogEntry.state !== 'unavailable' ? 'install' : 'unavailable';
  else if (plugin.status !== 'enabled') state = 'enable';
  else if (!inUse) state = 'setup';
  else state = 'used';

  const downloading = busyId === LOCAL_AI_PLUGIN_ID;
  const p = progress[LOCAL_AI_PLUGIN_ID];
  const percent = downloading && p && p.total > 0 ? Math.min(100, Math.round((p.received / p.total) * 100)) : null;

  const run = useCallback(async () => {
    if (state === 'install') { await install(LOCAL_AI_PLUGIN_ID); return; }
    if (state === 'enable') {
      setEnabling(true);
      try {
        const res = await ipc.plugins!.enable(LOCAL_AI_PLUGIN_ID);
        if (!res.success) showNotification(res.error || tr('Không bật được ứng dụng'), 'error');
        await usePluginStore.getState().load();
      } catch (e: any) {
        showNotification(e?.message || tr('Không bật được ứng dụng'), 'error');
      } finally {
        setEnabling(false);
      }
      return;
    }
    if (state === 'setup') {
      const page = pages.find(pg => pg.pluginId === LOCAL_AI_PLUGIN_ID);
      if (page) openPluginPage(LOCAL_AI_PLUGIN_ID, page.id);
      else openPluginStore(LOCAL_AI_PLUGIN_ID);
    }
  }, [state, install, pages, openPluginPage, showNotification]);

  return { state, run, busy: downloading || enabling || (state === 'install' && !!busyId), percent, icon: plugin?.icon ?? null };
}

export function localAiActionLabel(state: LocalAiState, percent: number | null): string {
  if (state === 'install') return percent != null ? tr('Đang tải {{percent}}%', { percent }) : tr('Cài ứng dụng');
  if (state === 'enable') return tr('Bật ứng dụng');
  return tr('Mở ứng dụng để thiết lập');
}

function readHidden(): boolean {
  try { return localStorage.getItem(HIDDEN_KEY) === '1'; } catch { return false; }
}

export default function LocalAiSuggestion({ assistants }: { assistants: readonly AssistantRef[] }) {
  const [hidden, setHidden] = useState(readHidden);
  const { state, run, busy, percent, icon } = useLocalAiApp(assistants);

  if (hidden || state === 'unavailable' || state === 'used') return null;

  const hide = () => {
    try { localStorage.setItem(HIDDEN_KEY, '1'); } catch { /* storage unavailable: hide for this session only */ }
    setHidden(true);
  };

  return (
    <Card className="mb-4 p-5">
      <div className="flex items-start gap-4">
        <PluginAvatar id={LOCAL_AI_PLUGIN_ID} name={tr('Trợ lý AI trên máy')} icon={icon} size={44} rounded={12} />
        <div className="flex-1 min-w-0">
          <h2 className="text-sm font-semibold text-foreground">{tr('Dùng gói ChatGPT, Claude hoặc Google bạn đã có')}</h2>
          <p className="text-13 text-muted-foreground mt-1">
            {tr('Cài ứng dụng Trợ lý AI trên máy: trợ lý chạy bằng gói ChatGPT Plus / Pro, Claude Code hoặc Google Antigravity trên máy này, không cần API key, không trả tiền theo token.')}
          </p>
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <Button size="sm" loading={busy} onClick={() => void run()}>{localAiActionLabel(state, percent)}</Button>
            {state === 'install' && (
              <Button size="sm" variant="ghost" onClick={() => openPluginStore(LOCAL_AI_PLUGIN_ID)}>{tr('Xem trong Kho')}</Button>
            )}
          </div>
        </div>
        <Button size="icon-sm" variant="ghost" aria-label={tr('Ẩn gợi ý')} title={tr('Ẩn gợi ý')} onClick={hide}>
          <CloseIcon className="size-4" />
        </Button>
      </div>
    </Card>
  );
}
