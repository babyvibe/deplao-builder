/** Right drawer with the details of an app in the store (like PluginDetail). */
import React, { useEffect } from 'react';
import type { StoreApp } from '@/lib/ipc';
import { CloseIcon, ExternalLinkIcon } from '@/components/common/icons';
import { Badge } from '@/components/ui';
import { useOverlayMotion } from '@/components/ui/dialog';
import { openExternalLink } from '@/lib/chat/links/externalLink';
import PluginAvatar from '../hub/PluginAvatar';
import StoreAppAction from './StoreAppAction';
import { formatPublished, formatSize, storeAppName, storeAppSummary, storeCategoryLabel } from './storeUi';
import { tr } from '../../../../shared/i18n';

export default function StoreAppDetail({ app, onClose }: { app: StoreApp; onClose: () => void }) {
  const motionRef = useOverlayMotion('drawer-right');
  const name = storeAppName(app);
  const latest = app.latest;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const published = latest ? formatPublished(latest.publishedAt) : '';
  const size = latest ? formatSize(latest.assetSize) : '';
  const repoUrl = `https://github.com/${app.repo}`;

  return (
    <div ref={motionRef} className="fixed inset-0 z-40 flex justify-end bg-black/40" onClick={onClose}>
      <aside
        data-overlay-panel
        className="h-full w-full max-w-[35rem] bg-background border-l border-border shadow-2xl flex flex-col"
        onClick={e => e.stopPropagation()}
        aria-label={tr('Chi tiết ứng dụng {{name}}', { name })}
      >
        <div className="px-5 pt-5 pb-4 border-b border-border space-y-4">
          <div className="flex items-start gap-4">
            <PluginAvatar id={app.id} name={name} icon={app.iconData} size={56} rounded={16} />
            <div className="flex-1 min-w-0">
              <p className="text-lg font-semibold text-foreground truncate">{name}</p>
              <p className="text-xs text-subtle-foreground truncate">{app.author ? `${app.author} · ` : ''}{latest ? `v${latest.version}` : tr('Chưa có bản phát hành')}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {app.category && <Badge size="sm">{storeCategoryLabel(app.category)}</Badge>}
                {app.installed && <Badge size="sm" variant="success">{tr('Đang dùng v{{version}}', { version: app.installed.version })}</Badge>}
              </div>
            </div>
            <button type="button" onClick={onClose} title={tr('Đóng')} className="size-8 rounded-lg flex items-center justify-center text-muted-foreground hover:bg-card hover:text-foreground press-sm">
              <CloseIcon className="size-4" />
            </button>
          </div>
          <div className="max-w-xs"><StoreAppAction app={app} /></div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
          <p className="text-sm text-foreground/90 leading-relaxed">{storeAppSummary(app)}</p>

          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
            <dt className="text-subtle-foreground">{tr('Mã nguồn')}</dt>
            <dd className="min-w-0">
              <button type="button" onClick={() => openExternalLink(repoUrl)} className="inline-flex max-w-full items-center gap-1 text-primary hover:underline" title={tr('Mở trong trình duyệt')}>
                <span className="truncate">github.com/{app.repo}</span><ExternalLinkIcon className="size-3 shrink-0" />
              </button>
            </dd>
            {published && (<><dt className="text-subtle-foreground">{tr('Ngày phát hành')}</dt><dd className="text-foreground/90">{published}</dd></>)}
            {size && (<><dt className="text-subtle-foreground">{tr('Dung lượng')}</dt><dd className="text-foreground/90">{size}</dd></>)}
          </dl>

          {latest && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold text-foreground">{tr('Có gì mới trong bản {{version}}', { version: latest.version })}</h3>
              {latest.notes.trim()
                ? <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-card px-3 py-2 font-sans text-xs leading-relaxed text-muted-foreground">{latest.notes}</pre>
                : <p className="text-xs text-subtle-foreground">{tr('Bản phát hành chưa có ghi chú.')}</p>}
            </section>
          )}

          <p className="text-xs text-subtle-foreground">{tr('Tải từ GitHub. Trước khi cài, Deplao cho bạn xem quyền ứng dụng xin.')}</p>
        </div>
      </aside>
    </div>
  );
}
