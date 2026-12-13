/** Action area of an app in the store: install / update / open, with a thin progress bar while downloading. */
import React from 'react';
import type { StoreApp } from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { usePluginStore } from '@/store/plugins/pluginStore';
import { Badge, Button } from '@/components/ui';
import { CheckIcon, DownloadIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import { useStoreInstall } from './useStoreInstall';
import { progressPercent } from './storeUi';

export default function StoreAppAction({ app, className }: { app: StoreApp; className?: string }) {
  const { install, busyId, progress } = useStoreInstall();
  const pages = usePluginStore(s => s.contributions.pages);
  const openPluginPage = useAppStore(s => s.openPluginPage);
  const downloading = busyId === app.id;
  const pct = progressPercent(progress[app.id]);
  const page = pages.find(pg => pg.pluginId === app.id);

  if (app.state === 'dev') return <p className={className ?? 'text-xs text-muted-foreground'}>{tr('Bản đang phát triển')}</p>;
  if (app.state === 'unavailable') return <p className={className ?? 'text-xs text-muted-foreground'}>{app.reason || tr('Chưa có bản phát hành')}</p>;

  if (app.state === 'installed') {
    return (
      <div className="flex items-center gap-2">
        <Badge variant="success"><CheckIcon className="size-3" />{tr('Đã cài')}</Badge>
        {page && (
          <Button variant="outline" size="sm" onClick={e => { e.stopPropagation(); openPluginPage(app.id, page.id); }}>{tr('Mở')}</Button>
        )}
      </div>
    );
  }

  const label = app.state === 'update' ? tr('Cập nhật lên {{version}}', { version: app.latest?.version || '' }) : tr('Cài');
  return (
    <div className="flex flex-col gap-1.5">
      <Button
        size="sm"
        className="w-full"
        loading={downloading}
        disabled={!!busyId && !downloading}
        leftIcon={downloading ? undefined : <DownloadIcon className="size-4" />}
        onClick={e => { e.stopPropagation(); void install(app.id); }}
      >
        {label}
      </Button>
      {downloading && (
        <div className="flex items-center gap-2">
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100}>
            <div className={pct === null ? 'h-full w-full animate-pulse bg-primary/60' : 'h-full bg-primary'} style={pct === null ? undefined : { width: `${pct}%` }} />
          </div>
          {pct !== null && <span className="text-11 tabular-nums text-muted-foreground">{pct}%</span>}
        </div>
      )}
    </div>
  );
}
