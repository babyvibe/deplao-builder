/** One app in the store grid: same family as PluginTile. Click opens the detail drawer; the action area installs. */
import React from 'react';
import type { StoreApp } from '@/lib/ipc';
import PluginAvatar from '../hub/PluginAvatar';
import StoreAppAction from './StoreAppAction';
import { storeAppName, storeAppSummary, storeCategoryLabel } from './storeUi';
import { tr } from '../../../../shared/i18n';

export default function StoreAppCard({ app, onDetail }: { app: StoreApp; onDetail: () => void }) {
  const name = storeAppName(app);
  const version = app.latest?.version;
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onDetail}
      onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget) onDetail(); }}
      className="min-w-0 rounded-2xl border border-border bg-card p-4 flex flex-col gap-3 hover:border-primary/50 transition-colors cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="flex items-start gap-3">
        <PluginAvatar id={app.id} name={name} icon={app.iconData} size={48} rounded={14} />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-foreground truncate" title={name}>{name}</p>
          <p className="text-11 text-subtle-foreground truncate">{app.author ? `${app.author} · ` : ''}{version ? `v${version}` : tr('Chưa có bản phát hành')}</p>
          {app.category && <span className="mt-1 inline-block max-w-full truncate rounded-full bg-muted px-2 py-0.5 text-10 text-foreground/80">{storeCategoryLabel(app.category)}</span>}
        </div>
      </div>
      <p className="text-xs text-muted-foreground leading-relaxed line-clamp-3 min-h-[3.2em]">{storeAppSummary(app)}</p>
      <div className="mt-auto pt-1" onClick={e => e.stopPropagation()}>
        <StoreAppAction app={app} />
      </div>
    </div>
  );
}
