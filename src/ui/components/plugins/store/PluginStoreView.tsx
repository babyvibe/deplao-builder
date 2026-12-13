/** "Kho ứng dụng" view of the Apps page: grid of store apps, the catalog error / rate limit banner, and the detail drawer. */
import React, { useEffect, useMemo } from 'react';
import { usePluginCatalogStore } from '@/store/plugins/pluginCatalogStore';
import { AlertIcon } from '@/components/common/icons';
import { Button } from '@/components/ui';
import { rem } from '@/lib/app/uiScale';
import StoreAppCard from './StoreAppCard';
import StoreAppDetail from './StoreAppDetail';
import { storeAppName, storeAppSummary } from './storeUi';
import { appLocale, tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';

const GRID_STYLE: React.CSSProperties = { gridTemplateColumns: `repeat(auto-fill, minmax(min(${rem(270)}, 100%), 1fr))` };

export default function PluginStoreView({ query }: { query: string }) {
  const apps = usePluginCatalogStore(s => s.apps);
  const loaded = usePluginCatalogStore(s => s.loaded);
  const loading = usePluginCatalogStore(s => s.loading);
  const error = usePluginCatalogStore(s => s.error);
  const rateLimitedUntil = usePluginCatalogStore(s => s.rateLimitedUntil);
  const focusId = usePluginCatalogStore(s => s.focusId);
  const setFocusId = usePluginCatalogStore(s => s.setFocusId);
  const load = usePluginCatalogStore(s => s.load);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return apps;
    return apps.filter(a => `${storeAppName(a)} ${storeAppSummary(a)} ${a.author || ''} ${a.id}`.toLowerCase().includes(q));
  }, [apps, query]);
  const focused = focusId ? apps.find(a => a.id === focusId) || null : null;
  const limited = rateLimitedUntil > Date.now();

  return (
    <div className="space-y-4">
      {(limited || error) && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-warning/30 bg-warning/10 px-4 py-3">
          <AlertIcon className="size-4 shrink-0 text-warning" />
          <p className="min-w-0 flex-1 text-sm text-foreground/90">
            {limited
              ? tr('GitHub tạm giới hạn lượt tải. Thử lại sau {{time}}.', { time: new Date(rateLimitedUntil).toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit' }) })
              : error}
          </p>
          <Button variant="outline" size="sm" loading={loading} onClick={() => void load(true)}>{tr('Thử lại')}</Button>
        </div>
      )}

      {!loaded ? (
        <div className="grid gap-4" style={GRID_STYLE} aria-busy="true">
          {[0, 1, 2].map(i => (
            <div key={i} className="rounded-2xl border border-border bg-card p-4 space-y-3 animate-pulse">
              <div className="flex items-start gap-3">
                <div className="size-12 rounded-[0.875rem] bg-muted" />
                <div className="flex-1 space-y-2 pt-1"><div className="h-3 w-2/3 rounded bg-muted" /><div className="h-2.5 w-1/3 rounded bg-muted" /></div>
              </div>
              <div className="space-y-2"><div className="h-2.5 rounded bg-muted" /><div className="h-2.5 w-5/6 rounded bg-muted" /><div className="h-2.5 w-2/3 rounded bg-muted" /></div>
              <div className="h-9 rounded-lg bg-muted" />
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <p className="text-sm text-subtle-foreground">
          {query.trim() ? trx('Không có ứng dụng khớp "{{query}}".', { query }) : tr('Kho chưa có ứng dụng nào.')}
        </p>
      ) : (
        <div className="grid gap-4" style={GRID_STYLE}>
          {filtered.map(app => <StoreAppCard key={app.id} app={app} onDetail={() => setFocusId(app.id)} />)}
        </div>
      )}

      {focused && <StoreAppDetail app={focused} onClose={() => setFocusId(null)} />}
    </div>
  );
}
