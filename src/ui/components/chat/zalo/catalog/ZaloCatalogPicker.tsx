/**
 * "Sản phẩm" (Products) button on the compose toolbar (ZL-04, only Zalo Business accounts): pick a category, search products, send into the
 * conversation as a catalog.zalo.me link with the name + price. Select several → sent one by one, at least 2 s apart.
 * "Quản lý" (Manage) opens the window to add / edit / delete categories and products.
 */
import React from 'react';
import ipc from '@/lib/ipc';
import { useAppStore } from '@/store/app/appStore';
import { foldSearchText } from '../../../../../shared/chat/searchFold';
import {
  ZALO_PRODUCT_SEND_GAP_MS, formatProductPrice, productShareText, type ZaloCatalog, type ZaloProduct,
} from '../../../../../shared/zalo/zaloCatalog';
import { catalogAuth, loadCatalogs, loadProducts } from './zaloCatalogData';
import ZaloCatalogManager from './ZaloCatalogManager';
import { tr } from '../../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import {
  Button, Dialog, DialogClose, DialogFooter, DialogHeader, DialogTitle, Input, Select,
} from '@/components/ui';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export default function ZaloCatalogPicker({ accountId, threadId, threadType, onClose }: {
  accountId: string;
  threadId: string;
  threadType: number;
  onClose: () => void;
}) {
  const showNotification = useAppStore((s) => s.showNotification);
  const [catalogs, setCatalogs] = React.useState<ZaloCatalog[] | null>(null);
  const [catalogId, setCatalogId] = React.useState('');
  const [products, setProducts] = React.useState<ZaloProduct[]>([]);
  const [hasMore, setHasMore] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState('');
  const [query, setQuery] = React.useState('');
  const [selected, setSelected] = React.useState<string[]>([]);
  const [sending, setSending] = React.useState<{ done: number; total: number } | null>(null);
  const [managing, setManaging] = React.useState(false);
  const cancelled = React.useRef(false);

  const refreshCatalogs = React.useCallback(async (force = false) => {
    setError('');
    try {
      const items = await loadCatalogs(accountId, force);
      setCatalogs(items);
      setCatalogId((current) => (items.some((c) => c.id === current) ? current : (items.find((c) => c.isDefault) || items[0])?.id || ''));
    } catch (err: any) {
      setCatalogs([]);
      setError(err?.message || tr('Không đọc được danh mục'));
    }
  }, [accountId]);

  React.useEffect(() => {
    cancelled.current = false;
    void refreshCatalogs(false);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => { cancelled.current = true; document.removeEventListener('keydown', onKey); };
  }, [refreshCatalogs, onClose]);

  const refreshProducts = React.useCallback(async (opts: { force?: boolean; more?: boolean } = {}) => {
    if (!catalogId) { setProducts([]); setHasMore(false); return; }
    setLoading(true);
    setError('');
    try {
      const res = await loadProducts(accountId, catalogId, opts);
      setProducts(res.items);
      setHasMore(res.hasMore);
    } catch (err: any) {
      setError(err?.message || tr('Không đọc được sản phẩm'));
    } finally {
      setLoading(false);
    }
  }, [accountId, catalogId]);

  React.useEffect(() => { setSelected([]); void refreshProducts(); }, [refreshProducts]);

  const folded = foldSearchText(query.trim());
  const visible = folded ? products.filter((p) => foldSearchText(`${p.name} ${p.description}`).includes(folded)) : products;
  const toggle = (id: string) => setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const sendLinks = async (items: Array<{ url: string; text: string }>) => {
    if (items.length === 0 || sending) return;
    setSending({ done: 0, total: items.length });
    let sent = 0;
    try {
      for (let i = 0; i < items.length && !cancelled.current; i++) {
        if (i > 0) await sleep(ZALO_PRODUCT_SEND_GAP_MS);
        const res = await ipc.zalo?.sendLink({ auth: catalogAuth(accountId), url: items[i].url, message: items[i].text, threadId, type: threadType });
        if (!res?.success) throw new Error(res?.error || tr('Zalo từ chối gửi'));
        sent++;
        setSending({ done: sent, total: items.length });
      }
      showNotification(sent > 1 ? tr('Đã gửi {{sent}} sản phẩm', { sent }) : tr('Đã gửi sản phẩm'), 'success');
      onClose();
    } catch (err: any) {
      showNotification(tr('Đã gửi {{sent}}/{{count}} — {{v1}}', { sent, count: items.length, v1: err?.message || tr('lỗi gửi') }), 'error');
      setSending(null);
    }
  };

  const sendSelected = () => sendLinks(
    selected.map((id) => products.find((p) => p.id === id)).filter((p): p is ZaloProduct => !!p && !!p.url)
      .map((p) => ({ url: p.url, text: productShareText(p) })),
  );
  const activeCatalog = catalogs?.find((c) => c.id === catalogId);

  if (managing) {
    return (
      <ZaloCatalogManager accountId={accountId} initialCatalogId={catalogId}
        onClose={() => { setManaging(false); void refreshCatalogs(true); void refreshProducts({ force: true }); }} />
    );
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} size="md" className="max-h-[80vh] max-w-lg">
        <DialogHeader className="border-b border-border px-4 py-3">
          <DialogTitle className="flex-1 text-sm font-semibold">{tr('Gửi sản phẩm (Zalo Business)')}</DialogTitle>
          <Button type="button" variant="outline" size="sm" onClick={() => setManaging(true)}>{tr('Quản lý')}</Button>
          <DialogClose aria-label={tr('Đóng')} />
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
          <Select value={catalogId} onChange={(e) => setCatalogId(e.target.value)} aria-label={tr('Danh mục')}
 wrapperClassName="min-w-0 flex-1">
            {(catalogs || []).map((c) => <option key={c.id} value={c.id}>{c.name}{c.isDefault ? tr(' (mặc định)') : ''} · {c.totalProduct}</option>)}
          </Select>
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr('Tìm sản phẩm...')}
            className="min-w-0 flex-1" />
        </div>

        <div className="min-h-[11.25rem] flex-1 overflow-y-auto p-3">
          {error && <p role="alert" className="mb-2 text-xs text-destructive">{error}</p>}
          {catalogs === null || (loading && products.length === 0) ? (
            <p className="py-6 text-center text-xs text-muted-foreground">{tr('Đang đọc từ Zalo...')}</p>
          ) : catalogs.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">{tr('Chưa có danh mục — bấm "Quản lý" để tạo.')}</p>
          ) : visible.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">{query ? tr('Không có sản phẩm khớp') : tr('Danh mục chưa có sản phẩm')}</p>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {visible.map((p) => {
                const on = selected.includes(p.id);
                return (
                  <button key={p.id} type="button" onClick={() => toggle(p.id)} aria-pressed={on}
                    className={`overflow-hidden rounded-xl border text-left transition-colors ${on ? 'border-blue-500 ring-1 ring-blue-500' : 'border-border hover:border-border-strong'}`}>
                    <div className="aspect-square w-full bg-muted">
                      {p.photos[0] && <img src={p.photos[0]} alt="" loading="lazy" className="h-full w-full object-cover" />}
                    </div>
                    <div className="p-2">
                      <p className="line-clamp-2 text-xs font-medium text-foreground">{p.name}</p>
                      <p className="mt-0.5 text-xs text-blue-500">{formatProductPrice(p.price, p.currency)}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
          {hasMore && !query && (
            <button type="button" disabled={loading} onClick={() => void refreshProducts({ more: true })}
              className="mt-3 w-full rounded-lg py-1.5 text-xs text-blue-500 hover:bg-muted disabled:opacity-50">{tr('Tải thêm')}</button>
          )}
        </div>

        <DialogFooter className="items-center gap-2 border-t border-border px-4 py-3">
          {activeCatalog?.url && (
            <Button type="button" variant="ghost" size="sm" disabled={!!sending} onClick={() => void sendLinks([{ url: activeCatalog.url, text: activeCatalog.name }])}>{tr('Gửi cả danh mục')}</Button>
          )}
          <p className="flex-1 text-11 text-muted-foreground">
            {sending ? tr('Đang gửi {{done}}/{{total}}...', { done: sending.done, total: sending.total }) : selected.length > 1 ? tr('Gửi lần lượt, cách nhau 2 giây') : ''}
          </p>
          <Button type="button" disabled={selected.length === 0 || !!sending} onClick={() => void sendSelected()}>
            {trx('Gửi{{v1}}', { v1: selected.length > 0 ? ` (${selected.length})` : '' })}
          </Button>
        </DialogFooter>
    </Dialog>
  );
}
