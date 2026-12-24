import React, { useCallback, useEffect, useRef, useState } from 'react';
import DataAccessor, { isReadFailure, readFailureMessage } from '@/lib/data/DataAccessor';
import { useEmployeeResync } from '@/hooks/accounts/useEmployeeResync';
import { relayEventAccount } from '@/lib/chat/realtime/relayUiEvents';
import ipc, { buildZaloAuth } from '@/lib/ipc';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { callApi, extractApiError } from '@/lib/app/apiError';
import { showConfirm } from '../../common/ConfirmDialog';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { CHANNEL, isZalo } from '@/lib/channels/channelHelper';
import { AlertIcon, ImageIcon, PlayIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { rem } from '@/lib/app/uiScale';
import { Textarea, Input, Button, Dialog, DialogHeader, DialogTitle, DialogBody, DialogFooter, isInLayerAbove } from '@/components/ui';
import { useOverlayMotion } from '@/components/ui/dialog';
import { addMissingQuickMessages, saveLocalQuickMessage, type QuickMessageKeywordOwner } from '@/lib/chat/composer/quickMessageSave';


// ─── Types ────────────────────────────────────────────────────────────────────
export type LocalMediaFile = {
  path: string;
  type: 'image' | 'video';
};

export type QuickMessage = {
  id: number;
  keyword: string;
  type?: number;
  createdTime?: number;
  lastModified?: number;
  message: { title: string; params?: string | null };
  media: {
    items: {
      type: number; photoId: number; title: string;
      width: number; height: number; previewThumb: string;
      rawUrl: string; thumbUrl: string; normalUrl: string; hdUrl: string;
    }[];
  } | null;
  // local-only fields
  _local?: boolean;
  _localMedia?: LocalMediaFile[];   // local file paths for images/videos
  createdAt?: number;
  updatedAt?: number;
};

export type QuickMessageMode = 'zalo' | 'local';

/** What the dialog hands over to save. Zalo mode: mediaPath (one picture); local mode: localFiles, or the pictures synced from Zalo. */
type QuickMessageForm = {
  keyword: string;
  title: string;
  mediaPath?: string;
  localFiles?: LocalMediaFile[];
  zaloMedia?: QuickMessage['media'];
};

// ─── Zalo API cache (1h TTL) ──────────────────────────────────────────────────
const CACHE_TTL = 60 * 60 * 1000;
const zaloCache: Record<string, { data: QuickMessage[]; ts: number }> = {};

export async function fetchZaloQuickMessages(auth: any, accountId: string, force = false): Promise<QuickMessage[]> {
  const now = Date.now();
  if (!force && zaloCache[accountId] && now - zaloCache[accountId].ts < CACHE_TTL) {
    return zaloCache[accountId].data;
  }
  const res = await ipc.zalo?.getQuickMessageList({ auth });
  if (res?.success) {
    const items: QuickMessage[] = res.response?.items || [];
    zaloCache[accountId] = { data: items, ts: now };
    return items;
  }
  const errMsg = extractApiError(res, tr('Không thể lấy danh sách tin nhắn nhanh từ Zalo'));
  if (zaloCache[accountId]?.data?.length) {
    console.warn('[QuickMessage] Dùng cache cũ:', errMsg);
    return zaloCache[accountId].data;
  }
  throw new Error(errMsg);
}

export function invalidateZaloQuickMessageCache(accountId: string) {
  delete zaloCache[accountId];
}

// ─── Local DB helpers ─────────────────────────────────────────────────────────
export function filterActiveQuickMessages<T extends { isActive?: boolean }>(items: T[]): T[] {
  return items.filter(r => r.isActive !== false);
}

export async function fetchLocalQuickMessages(zaloId: string): Promise<QuickMessage[]> {
  const res = await DataAccessor.getLocalQuickMessages({ zaloId });
  // A read error (employee mode: BOSS connection lost) ≠ "không có tin nhắn nhanh" (no quick messages): throws → the caller keeps the current list
  // (previously returned [] → a reload triggered by an event / reconnect wiped the list in the composer)
  if (isReadFailure(res)) throw new Error(readFailureMessage(res));
  if (!res?.success) return [];
  return filterActiveQuickMessages(res.items || []).map((r: any) => {
    const mediaObj = r.media || null;
    const localFiles: LocalMediaFile[] | undefined =
      mediaObj?.localFiles?.length ? mediaObj.localFiles : undefined;
    return {
      id: r.id,
      keyword: r.keyword,
      message: { title: r.title },
      // keep Zalo-style media if present (synced items), null otherwise for local-created
      media: localFiles ? null : mediaObj,
      _local: true,
      _localMedia: localFiles,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  });
}

// ─── Unified fetch (mode-aware) ───────────────────────────────────────────────
export async function fetchQuickMessages(auth: any, accountId: string, mode: QuickMessageMode, force = false): Promise<QuickMessage[]> {
  if (mode === 'local') return fetchLocalQuickMessages(accountId);
  return fetchZaloQuickMessages(auth, accountId, force);
}

// ─── Mode persistence (localStorage per accountId) ───────────────────────────
function getStoredMode(accountId: string): QuickMessageMode {
  try { return (localStorage.getItem(`qm_mode_${accountId}`) as QuickMessageMode) || 'local'; } catch { return 'local'; }
}
function setStoredMode(accountId: string, mode: QuickMessageMode) {
  try { localStorage.setItem(`qm_mode_${accountId}`, mode); } catch {}
}

// ─── Edit/Create Dialog ───────────────────────────────────────────────────────
function QuickMessageDialog({
  initial,
  onClose,
  onSave,
  mode,
}: {
  initial?: QuickMessage;
  onClose: () => void;
  /** Resolves to the message that already has the keyword when nothing was saved because of it (local mode). */
  onSave: (form: QuickMessageForm, overwrite: boolean) => Promise<QuickMessageKeywordOwner | void>;
  mode: QuickMessageMode;
}) {
  const [keyword, setKeyword] = useState(initial?.keyword || '');
  const [title, setTitle] = useState(initial?.message?.title || '');
  // Zalo mode: single image path
  const [mediaPath, setMediaPath] = useState<string | undefined>(undefined);
  const [mediaPreview, setMediaPreview] = useState<string | undefined>(
    initial?.media?.items?.[0]?.thumbUrl || initial?.media?.items?.[0]?.normalUrl || undefined
  );
  // Local mode: multiple media files
  const [localMediaFiles, setLocalMediaFiles] = useState<LocalMediaFile[]>(
    initial?._localMedia || []
  );
  // Local mode: pictures of a message synced from Zalo, kept until removed or replaced by local files (same rule as Settings)
  const [zaloMedia, setZaloMedia] = useState<QuickMessage['media']>(initial?.media?.items?.length ? initial.media : null);
  const keptZaloMedia = localMediaFiles.length ? null : zaloMedia;
  const zaloThumb = keptZaloMedia?.items?.[0];
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [takenBy, setTakenBy] = useState<QuickMessageKeywordOwner | null>(null);
  const keywordRef = useRef<HTMLInputElement>(null);
  const { showNotification } = useAppStore();

  // ── Zalo mode: single image ────────────────────────────────────────────────
  const handlePickImage = async () => {
    const result = await ipc.file?.openDialog({
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'] }],
      multiSelect: false,
    });
    if (result?.canceled || !result?.filePaths?.length) return;
    const fp: string = result.filePaths[0];
    setMediaPath(fp);
    setMediaPreview(toLocalMediaUrl(fp));
  };
  const handleRemoveImage = () => { setMediaPath(undefined); setMediaPreview(undefined); };

  // ── Local mode: multiple images ────────────────────────────────────────────
  const handlePickLocalImages = async () => {
    const result = await ipc.file?.openDialog({
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'] }],
      multiSelect: true,
    });
    if (result?.canceled || !result?.filePaths?.length) return;
    const newFiles: LocalMediaFile[] = result.filePaths.map((p: string) => ({ path: p, type: 'image' as const }));
    setLocalMediaFiles(prev => {
      // deduplicate by path
      const existing = new Set(prev.map(f => f.path));
      return [...prev, ...newFiles.filter(f => !existing.has(f.path))];
    });
  };

  // ── Local mode: multiple videos ────────────────────────────────────────────
  const handlePickLocalVideos = async () => {
    const result = await ipc.file?.openDialog({
      filters: [{ name: 'Videos', extensions: ['mp4', 'avi', 'mov', 'mkv', 'webm', 'm4v', '3gp'] }],
      multiSelect: true,
    });
    if (result?.canceled || !result?.filePaths?.length) return;
    const newFiles: LocalMediaFile[] = result.filePaths.map((p: string) => ({ path: p, type: 'video' as const }));
    setLocalMediaFiles(prev => {
      const existing = new Set(prev.map(f => f.path));
      return [...prev, ...newFiles.filter(f => !existing.has(f.path))];
    });
  };

  const handleRemoveLocalMedia = (path: string) => {
    setLocalMediaFiles(prev => prev.filter(f => f.path !== path));
  };

  const handleSave = async (overwrite = false) => {
    if (!keyword.trim() || !title.trim()) return;
    setSaving(true);
    setSaveError(null);
    try {
      const owner = await onSave({
        keyword: keyword.trim(), title: title.trim(), mediaPath,
        localFiles: localMediaFiles.length > 0 ? localMediaFiles : undefined, zaloMedia: keptZaloMedia,
      }, overwrite);
      if (owner) {
        setTakenBy(owner);
        keywordRef.current?.focus();
        return;
      }
      onClose();
    } catch (e: any) {
      const msg = extractApiError(e, e?.message || tr('Lưu thất bại'));
      setSaveError(msg);
      showNotification(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }} size="sm"
      dirty={!initial && (keyword !== '' || title !== '')}>
      <DialogHeader>
        <DialogTitle>
          {initial ? tr('Chỉnh sửa tin nhắn nhanh') : tr('Tạo tin nhắn nhanh')}
        </DialogTitle>
      </DialogHeader>
      <DialogBody>
          {/* Keyword */}
          <Input ref={keywordRef} autoFocus value={keyword} invalid={!!takenBy}
            onChange={e => { setKeyword(e.target.value.replace(/\s/g, '').slice(0, 20)); setTakenBy(null); }}
            placeholder="ten_phim_tat"
            leftIcon={<span className="font-bold text-foreground/80">/</span>}
            rightSlot={<span className="text-xs text-muted-foreground">{keyword.length}/20</span>}
          />
          {takenBy && (
            <div role="alert" className="flex flex-col items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3.5 py-3">
              <p className="text-13 font-medium text-foreground">
                <AlertIcon className="size-3.5 inline-block align-[-0.125em] mr-1.5 text-warning" />
                {takenBy.isActive
                  ? tr('Phím tắt /{{keyword}} đang dùng cho tin khác', { keyword: takenBy.keyword })
                  : tr('Phím tắt /{{keyword}} đang dùng cho một tin đã tắt', { keyword: takenBy.keyword })}
              </p>
              {takenBy.title && <p className="max-w-full text-13 text-foreground/80 line-clamp-2 [overflow-wrap:anywhere]">{takenBy.title}</p>}
              <Button variant="secondary" size="sm" disabled={saving} onClick={() => handleSave(true)}>{tr('Ghi đè bằng bản này')}</Button>
            </div>
          )}
          {/* Title */}
          <Textarea value={title} onChange={e => setTitle(e.target.value)}
            placeholder={tr('Nội dung tin nhắn nhanh...')} rows={4}
            className="w-full resize-none" />

          {/* ── Zalo mode: single image ── */}
          {mode === CHANNEL.ZALO && (
            mediaPreview ? (
              <div className="relative inline-block">
                <img src={mediaPreview} alt={tr('preview')} className="w-24 h-24 rounded-xl object-cover border border-input" />
                <button onClick={handleRemoveImage}
                  className="absolute -top-2 -right-2 w-6 h-6 bg-red-500 hover:bg-red-600 rounded-full flex items-center justify-center text-white text-xs font-bold shadow transition-colors press-sm">✕</button>
              </div>
            ) : (
              <button onClick={handlePickImage}
                className="self-start flex items-center gap-2 px-4 py-2 bg-muted hover:bg-accent border border-input rounded-xl text-sm text-foreground/80 hover:text-foreground transition-colors press">
                <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>
                </svg>
                {tr('Thêm ảnh')}
              </button>
            )
          )}

          {/* ── Local mode: multiple images + videos ── */}
          {mode === 'local' && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground font-medium">{tr('Media đính kèm')}</span>
                <span className="text-xs text-muted-foreground">{trx('({{count}} file)', { count: localMediaFiles.length + (zaloThumb ? 1 : 0) })}</span>
              </div>
              {/* Previews grid */}
              {(localMediaFiles.length > 0 || zaloThumb) && (
                <div className="flex flex-wrap gap-2">
                  {zaloThumb && (
                    <div className="relative group flex-shrink-0" title={tr('Ảnh đồng bộ từ Zalo')}>
                      <img src={zaloThumb.thumbUrl || zaloThumb.normalUrl} alt=""
                        className="w-20 h-20 rounded-xl object-cover border border-input" />
                      <span className="absolute bottom-1 left-1 text-9 bg-black/70 text-white px-1 py-0.5 rounded font-medium z-10">Zalo</span>
                      <button
                        onClick={() => setZaloMedia(null)}
                        className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 hover:bg-red-600 rounded-full flex items-center justify-center text-white text-xs font-bold shadow transition-colors z-20 opacity-0 group-hover:opacity-100 press-sm">✕</button>
                    </div>
                  )}
                  {localMediaFiles.map(f => {
                    const fileUrl = toLocalMediaUrl(f.path);
                    return (
                      <div key={f.path} className="relative group flex-shrink-0">
                        {f.type === 'image' ? (
                          <img src={fileUrl} alt=""
                            className="w-20 h-20 rounded-xl object-cover border border-input" />
                        ) : (
                          <div className="w-20 h-20 rounded-xl border border-input bg-muted flex flex-col items-center justify-center gap-1 overflow-hidden relative">
                            <video src={fileUrl} className="absolute inset-0 w-full h-full object-cover opacity-60" muted />
                            <div className="relative z-10 w-8 h-8 bg-black/60 rounded-full flex items-center justify-center">
                              <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="white">
                                <polygon points="5 3 19 12 5 21 5 3"/>
                              </svg>
                            </div>
                          </div>
                        )}
                        {/* Type badge */}
                        <span className="absolute bottom-1 left-1 text-9 bg-black/70 text-white px-1 py-0.5 rounded font-medium z-10">
                          {f.type === 'video' ? <>{trx('<0/> Video', { 0: <PlayIcon className="w-3 h-3 inline" /> })}</> : <>{trx('<0/> Ảnh', { 0: <ImageIcon className="w-3 h-3 inline" /> })}</>}
                        </span>
                        {/* Remove button */}
                        <button
                          onClick={() => handleRemoveLocalMedia(f.path)}
                          className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 hover:bg-red-600 rounded-full flex items-center justify-center text-white text-xs font-bold shadow transition-colors z-20 opacity-0 group-hover:opacity-100 press-sm">✕</button>
                      </div>
                    );
                  })}
                </div>
              )}
              {/* Pick buttons */}
              <div className="flex items-center gap-2 flex-wrap">
                <button onClick={handlePickLocalImages}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-muted hover:bg-accent border border-input rounded-lg text-xs text-foreground/80 hover:text-foreground transition-colors press">
                  <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>
                  </svg>
                  {tr('Thêm ảnh')}
                </button>
                <button onClick={handlePickLocalVideos}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-muted hover:bg-accent border border-input rounded-lg text-xs text-foreground/80 hover:text-foreground transition-colors press">
                  <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>
                  </svg>
                  {tr('Thêm video')}
                </button>
                {localMediaFiles.length > 0 && (
                  <button onClick={() => setLocalMediaFiles([])}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-red-900/40 hover:bg-red-900/60 border border-red-700/40 rounded-lg text-xs text-red-400 hover:text-red-300 transition-colors ml-auto press">
                    {tr('Xóa tất cả')}
                  </button>
                )}
              </div>
              <p className="text-11 text-muted-foreground leading-relaxed">
                {trx('Khi chọn tin nhắn nhanh này, ảnh/video sẽ được gửi tự động kèm theo nội dung.<0/>Thứ tự: Ảnh/video sẽ được gửi trước text', { 0: <br/> })}
              </p>
            </div>
          )}
          {saveError && (
            <p className="text-xs text-red-400 bg-red-900/20 border border-red-700/40 rounded-lg px-3 py-2 leading-relaxed">
              <AlertIcon className="size-3 inline-block align-[-0.125em] mr-1" />{saveError}
            </p>
          )}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>{tr('Hủy')}</Button>
        <Button onClick={() => handleSave()} loading={saving} disabled={!keyword.trim() || !title.trim()}>{tr('Lưu')}</Button>
      </DialogFooter>
    </Dialog>
  );
}

// ─── Sync Options Dropdown ────────────────────────────────────────────────────
function SyncDropdown({ onSync, syncing, anchorRef }: {
  onSync: (mode: 'replace' | 'merge') => void;
  syncing: boolean;
  anchorRef: React.RefObject<HTMLButtonElement>;
}) {
  const [open, setOpen] = useState(false);
  const menuMotionRef = useOverlayMotion('popover');
  const dropRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (dropRef.current && !dropRef.current.contains(e.target as Node) &&
          anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);

  return (
    <div className="relative flex items-center" ref={dropRef}>
      <button
        ref={anchorRef}
        disabled={syncing}
        onClick={() => setOpen(p => !p)}
        title={tr('Đồng bộ từ Zalo về Local')}
        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-foreground/80 hover:text-foreground bg-muted hover:bg-accent border border-input/60 transition-colors disabled:opacity-50 press"
      >
        {syncing
          ? <div className="w-3 h-3 border border-border-strong border-t-transparent rounded-full animate-spin" />
          : <svg width="0.6875rem" height="0.6875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 2v6h-6"/><path d="M3 12a9 9 0 0115-6.7L21 8"/><path d="M3 22v-6h6"/><path d="M21 12a9 9 0 01-15 6.7L3 16"/>
            </svg>
        }
        {tr('Đồng bộ')}
        <svg width="0.5625rem" height="0.5625rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <polyline points="6 9 12 15 18 9"/>
        </svg>
      </button>
      {open && !syncing && (
        <div ref={menuMotionRef} className="absolute top-full left-0 origin-top-left mb-1.5 bg-card border border-input rounded-xl shadow-2xl overflow-hidden min-w-[12.5rem]"
          style={{ zIndex: 10001 }}>
          <div className="px-3 py-2 border-b border-border">
            <p className="text-xs text-muted-foreground font-medium">{tr('Đồng bộ từ Zalo → Local')}</p>
          </div>
          <button
            onClick={() => { setOpen(false); onSync('replace'); }}
            className="w-full flex items-start gap-2.5 px-3 py-2.5 hover:bg-muted transition-colors text-left"
          >
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-orange-400 mt-0.5 flex-shrink-0">
              <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/>
              <path d="M10 11v6"/><path d="M14 11v6"/>
            </svg>
            <div>
              <p className="text-xs text-foreground font-medium">{tr('Thay thế')}</p>
              <p className="text-11 text-muted-foreground leading-snug">{tr('Xóa local cũ, dùng dữ liệu Zalo')}</p>
            </div>
          </button>
          <button
            onClick={() => { setOpen(false); onSync('merge'); }}
            className="w-full flex items-start gap-2.5 px-3 py-2.5 hover:bg-muted transition-colors text-left"
          >
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-green-400 mt-0.5 flex-shrink-0">
              <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
            <div>
              <p className="text-xs text-foreground font-medium">{tr('Thêm vào')}</p>
              <p className="text-11 text-muted-foreground leading-snug">{tr('Giữ local, bổ sung từ Zalo')}</p>
            </div>
          </button>
        </div>
      )}
    </div>
  );
}

// ─── Management Panel (small floating popup) ─────────────────────────────────
export function QuickMessageManagerPanel({ onClose, onSelect }: { onClose: () => void; onSelect?: (item: QuickMessage) => void }) {
  const { activeAccountId, getActiveAccount } = useAccountStore();
  const { showNotification } = useAppStore();

  const activeAccount = getActiveAccount();
  // Telegram/Bot quick messages are stored locally. Do not reuse the Zalo
  // per-account tab preference when a standalone non-Zalo account is active.
  const canUseZaloQuickMessages = isZalo(activeAccount?.channel);
  const [mode, setMode] = useState<QuickMessageMode>(() => canUseZaloQuickMessages ? getStoredMode(activeAccountId || '') : 'local');
  const [items, setItems] = useState<QuickMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [showDialog, setShowDialog] = useState(false);
  const [editItem, setEditItem] = useState<QuickMessage | undefined>(undefined);
  const panelRef = useRef<HTMLDivElement>(null);
  const syncBtnRef = useRef<HTMLButtonElement>(null);

  // ── Slide-up animation on mount (CSS transition) ──────────────────────────
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    requestAnimationFrame(() => requestAnimationFrame(() => setVisible(true)));
  }, []);

  useEffect(() => {
    if (!canUseZaloQuickMessages && mode !== 'local') setMode('local');
  }, [canUseZaloQuickMessages, mode]);

  // Close on outside click: not on a click in the create / edit form or the delete question on top of the panel
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (panelRef.current && panelRef.current.contains(e.target as Node)) return;
      if (isInLayerAbove(e.target, panelRef.current)) return;
      onClose();
    };
    const t = setTimeout(() => document.addEventListener('mousedown', handler), 200);
    return () => { clearTimeout(t); document.removeEventListener('mousedown', handler); };
  }, [onClose]);

  const getAuth = useCallback(() => {
    const account = getActiveAccount();
    if (!account) return null;
    return buildZaloAuth(account);
  }, [getActiveAccount]);

  const load = useCallback(async (force = false) => {
    if (!activeAccountId) return;
    if (!canUseZaloQuickMessages && mode === CHANNEL.ZALO) {
      setItems([]);
      return;
    }
    const auth = getAuth();
    if (!auth) return;
    setLoading(true);
    try {
      const data = await fetchQuickMessages(auth, activeAccountId, mode, force);
      setItems(data);
    } catch (e: any) {
      showNotification(extractApiError(e, tr('Lỗi tải tin nhắn nhanh')), 'error');
    } finally {
      setLoading(false);
    }
  }, [activeAccountId, canUseZaloQuickMessages, getAuth, mode, showNotification]);

  useEffect(() => { load(); }, [load]);

  // Silent reload (no spinner, an error keeps the list) when the Boss / another employee changes quick messages (relay
  // db:localQuickMessageChanged → 'ui:quickMessagesChanged') or the BOSS connection recovers. Zalo mode: the list comes
  // from Zalo, not from a local event.
  const refreshLocalSilently = useCallback(async () => {
    if (!activeAccountId || mode !== 'local') return;
    try {
      setItems(await fetchQuickMessages(null, activeAccountId, 'local'));
    } catch { /* keep the current list */ }
  }, [activeAccountId, mode]);
  useEffect(() => {
    const handler = (e: Event) => {
      const owner = relayEventAccount((e as CustomEvent).detail);
      if (owner && owner !== activeAccountId) return;
      void refreshLocalSilently();
    };
    window.addEventListener('ui:quickMessagesChanged', handler);
    return () => window.removeEventListener('ui:quickMessagesChanged', handler);
  }, [activeAccountId, refreshLocalSilently]);
  useEmployeeResync(refreshLocalSilently);

  const switchMode = (m: QuickMessageMode) => {
    if (m === CHANNEL.ZALO && !canUseZaloQuickMessages) return;
    setMode(m);
    if (activeAccountId) setStoredMode(activeAccountId, m);
  };

  const handleSync = async (syncMode: 'replace' | 'merge') => {
    if (!activeAccountId) return;
    const auth = getAuth();
    if (!auth) return;
    setSyncing(true);
    try {
      const zaloItems = await fetchZaloQuickMessages(auth, activeAccountId, true);
      if (zaloItems.length === 0) {
        showNotification(tr('Không có tin nhắn nhanh nào trên Zalo để đồng bộ'), 'warning');
        return;
      }
      const mapped = zaloItems.map(i => ({ keyword: i.keyword, title: i.message.title, media: i.media || undefined }));
      if (syncMode === 'replace') {
        await DataAccessor.bulkReplaceLocalQuickMessages({ zaloId: activeAccountId, items: mapped });
        showNotification(tr('Đã thay thế bằng {{count}} tin nhắn từ Zalo!', { count: zaloItems.length }), 'success');
      } else {
        const added = await addMissingQuickMessages(DataAccessor, activeAccountId, mapped);
        showNotification(added > 0
          ? tr('Đã thêm {{count}} tin nhắn từ Zalo vào Local!', { count: added })
          : tr('Local đã có đủ các tin này, không thêm tin nào'), 'success');
      }
      // Switch to local tab to show result
      switchMode('local');
    } catch (e: any) {
      showNotification(extractApiError(e, tr('Lỗi đồng bộ')), 'error');
    } finally {
      setSyncing(false);
    }
  };

  /** Local mode, for a new message and for the opened one (editItem). */
  const saveLocal = async (
    { keyword, title, localFiles, zaloMedia }: QuickMessageForm,
    overwrite: boolean,
    text: { failed: string; done: string },
  ): Promise<QuickMessageKeywordOwner | void> => {
    if (!activeAccountId) return;
    const { takenBy } = await callApi(
      () => saveLocalQuickMessage(DataAccessor, activeAccountId, {
        keyword, title, localFiles, zaloMedia,
        storedPaths: editItem?._localMedia?.map(f => f.path),
      }, { editingId: editItem?.id, overwrite }),
      text.failed
    );
    if (takenBy) return takenBy;
    await load(true);
    showNotification(text.done, 'success');
  };

  const handleCreate = async (form: QuickMessageForm, overwrite: boolean) => {
    const { keyword, title, mediaPath } = form;
    const auth = getAuth();
    if (!auth || !activeAccountId) return;
    if (mode === CHANNEL.ZALO && canUseZaloQuickMessages) {
      await callApi(
        () => ipc.zalo?.addQuickMessage({ auth, keyword, title, mediaPath }),
        tr('Tạo tin nhắn nhanh thất bại')
      );
      invalidateZaloQuickMessageCache(activeAccountId);
      await load(true);
      showNotification(tr('Đã tạo tin nhắn nhanh!'), 'success');
    } else {
      return saveLocal(form, overwrite, {
        failed: tr('Tạo tin nhắn nhanh local thất bại'),
        done: tr('Đã tạo tin nhắn nhanh local!'),
      });
    }
  };

  const handleUpdate = async (form: QuickMessageForm, overwrite: boolean) => {
    if (!editItem || !activeAccountId) return;
    const { keyword, title, mediaPath } = form;
    const auth = getAuth();
    if (!auth) return;
    if (mode === CHANNEL.ZALO && canUseZaloQuickMessages) {
      await callApi(
        () => ipc.zalo?.updateQuickMessage({ auth, keyword, title, mediaPath, itemId: editItem.id }),
        tr('Cập nhật tin nhắn nhanh thất bại')
      );
      invalidateZaloQuickMessageCache(activeAccountId);
      await load(true);
      showNotification(tr('Đã cập nhật!'), 'success');
    } else {
      return saveLocal(form, overwrite, {
        failed: tr('Cập nhật tin nhắn nhanh local thất bại'),
        done: tr('Đã cập nhật tin nhắn nhanh local!'),
      });
    }
  };

  const handleDelete = async (item: QuickMessage) => {
    if (!activeAccountId) return;
    const ok = await showConfirm({
      title: tr('Xóa tin nhắn nhanh "/{{keyword}}"?', { keyword: item.keyword }),
      message: tr('Hành động này không thể hoàn tác.'),
      confirmText: tr('Xóa'),
      variant: 'danger',
    });
    if (!ok) return;
    try {
      if (mode === CHANNEL.ZALO && canUseZaloQuickMessages) {
        const auth = getAuth();
        if (!auth) return;
        await callApi(
          () => ipc.zalo?.removeQuickMessage({ auth, itemIds: [item.id] }),
          tr('Xóa tin nhắn nhanh thất bại')
        );
        invalidateZaloQuickMessageCache(activeAccountId);
      } else {
        await callApi(
          () => DataAccessor.deleteLocalQuickMessage({ zaloId: activeAccountId, id: item.id }),
          tr('Xóa tin nhắn nhanh local thất bại')
        );
      }
      await load(true);
      showNotification(tr('Đã xóa!'), 'success');
    } catch (e: any) {
      showNotification(extractApiError(e, tr('Xóa thất bại')), 'error');
    }
  };

  return (
    <>
      {/* Floating popup - absolute, anchored to the relative wrapper in toolbar */}
      <div
        ref={panelRef}
        data-qm-panel
        className="fixed w-[22.5rem] max-h-[32.5rem] bg-card border border-input rounded-2xl shadow-2xl overflow-hidden flex flex-col z-[9999]"
        style={{
          left: '50%',
          bottom: rem(80),
          opacity: visible ? 1 : 0,
          transform: visible
            ? 'translateX(-50%) translateY(0)'
            : 'translateX(-50%) translateY(0.625rem)',
          transition: 'opacity 0.18s ease, transform 0.18s ease',
        }}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border flex-shrink-0">
          <span className="text-sm font-semibold text-foreground">{tr('Tin nhắn nhanh')}</span>
          <div className="flex items-center gap-2">
            {/* Mode toggle - hide Zalo tab for Facebook channel */}
            {canUseZaloQuickMessages && (
            <div className="flex items-center gap-0.5 p-0.5 bg-muted rounded-lg">
              <button
                onClick={() => switchMode('local')}
                title={tr('Local (không bị chặn)')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${mode === 'local' ? 'bg-green-600 text-white' : 'text-muted-foreground hover:text-foreground'} press`}
              >
                <svg width="0.6875rem" height="0.6875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>
                </svg>
                {tr('Local')}
              </button>
              <button
                onClick={() => switchMode('zalo')}
                title="Zalo API"
                className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${mode === CHANNEL.ZALO ? 'bg-blue-600 text-white' : 'text-muted-foreground hover:text-foreground'} press`}
              >
                <svg width="0.6875rem" height="0.6875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
                </svg>
                Zalo
              </button>
            </div>
            )}
            <button onClick={onClose}
              className="text-muted-foreground hover:text-foreground w-7 h-7 flex items-center justify-center rounded-lg hover:bg-muted transition-colors text-sm press-sm">✕</button>
          </div>
        </div>

        {/* Toolbar */}
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-border/60 flex-shrink-0 bg-card/80">
          <div className="flex items-center gap-2">
            {/* Sync button - only on Zalo tab, not for Facebook channel */}
            {mode === CHANNEL.ZALO && canUseZaloQuickMessages && (
              <SyncDropdown onSync={handleSync} syncing={syncing} anchorRef={syncBtnRef} />
            )}
            <button onClick={() => load(true)} disabled={loading} title={tr('Làm mới')}
              className="w-7 h-7 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-40 press-sm">
              <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={loading ? 'animate-spin' : ''}>
                <path d="M23 4v6h-6"/><path d="M1 20v-6h6"/>
                <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>
              </svg>
            </button>
          </div>
          <button
            onClick={() => { setEditItem(undefined); setShowDialog(true); }}
            className="flex items-center gap-1.5 text-xs text-blue-400 hover:text-blue-300 font-semibold transition-colors"
          >
            <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
            {tr('Tạo mới')}
          </button>
        </div>

        {/* Items list */}
        <div className="overflow-y-auto flex-1">
          {loading && items.length === 0 ? (
            <div className="flex items-center justify-center py-10">
              <div className="w-5 h-5 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" />
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-muted-foreground text-xs gap-2 px-4 text-center">
              <svg width="1.75rem" height="1.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-muted-foreground">
                <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>
              </svg>
              {tr('Chưa có tin nhắn nhanh nào.')}
              {mode === 'local' && canUseZaloQuickMessages && (
                <span className="text-muted-foreground">
                  {trx('Chuyển sang tab <0>Zalo</0> và nhấn <1>Đồng bộ</1> để import', { 0: <strong className="text-muted-foreground" />, 1: <strong className="text-muted-foreground" /> })}
                </span>
              )}
            </div>
          ) : (
            <div className="divide-y divide-border/50">
              {items.map(item => (
                <div
                  key={item.id}
                  onClick={() => { onSelect?.(item); onClose(); }}
                  className="flex items-start gap-3 px-4 py-3 hover:bg-muted/50 group transition-colors cursor-pointer"
                >
                  <div className="flex-1 min-w-0">
                    <span className="inline-block bg-muted text-foreground text-xs font-semibold px-2 py-0.5 rounded-md mb-1.5">/{item.keyword}</span>
                    {/* Zalo-style media thumbnail */}
                    {item.media?.items?.[0] && (
                      <img src={item.media.items[0].thumbUrl || item.media.items[0].normalUrl}
                        alt="" className="w-14 h-14 rounded-lg object-cover border border-input mb-1.5 block" />
                    )}
                    {/* Local media thumbnails */}
                    {item._localMedia && item._localMedia.length > 0 && (
                      <div className="flex flex-wrap gap-1 mb-1.5">
                        {item._localMedia.slice(0, 4).map((f, fi) => {
                          const fileUrl = toLocalMediaUrl(f.path);
                          return (
                            <div key={fi} className="relative w-12 h-12 rounded-lg overflow-hidden border border-input flex-shrink-0 bg-muted">
                              {f.type === 'image'
                                ? <img src={fileUrl} alt="" className="w-full h-full object-cover" />
                                : <div className="w-full h-full flex items-center justify-center">
                                    <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="white" className="opacity-80">
                                      <polygon points="5 3 19 12 5 21 5 3"/>
                                    </svg>
                                  </div>
                              }
                              {fi === 3 && item._localMedia!.length > 4 && (
                                <div className="absolute inset-0 bg-black/60 flex items-center justify-center text-white text-11 font-bold">
                                  +{item._localMedia!.length - 4}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <p className="text-sm text-foreground/80 leading-relaxed line-clamp-2">{item.message.title}</p>
                  </div>
                  <div className="flex items-center gap-0.5 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity pt-0.5">
                    <button
                      onClick={(e) => { e.stopPropagation(); setEditItem(item); setShowDialog(true); }}
                      title={tr('Chỉnh sửa')}
                      className="w-8 h-8 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors press-sm">
                      <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/>
                        <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/>
                      </svg>
                    </button>
                    <button
                      onClick={(e) => { e.stopPropagation(); handleDelete(item); }}
                      title={tr('Xóa')}
                      className="w-8 h-8 flex items-center justify-center rounded-lg text-muted-foreground hover:text-red-400 hover:bg-muted transition-colors press-sm">
                      <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/>
                        <path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 011-1h4a1 1 0 011 1v2"/>
                      </svg>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Mode hint footer */}
        <div className={`px-4 py-2.5 border-t border-border/60 flex-shrink-0 text-xs ${mode === 'local' ? 'text-green-400/70' : 'text-yellow-400/70'}`}>
          {!canUseZaloQuickMessages
            ? tr('✓ Local - tin nhắn nhanh nội bộ cho kênh này')
            : mode === 'local'
            ? tr('✓ Local - không bị Zalo chặn số lượng tin nhắn nhanh')
            : <><AlertIcon className="size-3 inline-block align-[-0.125em] mr-1" />{tr('Zalo API - có thể bị giới hạn nếu bạn không dùng gói trả phí của Zalo')}</>}
        </div>
      </div>

      {/* Edit/Create Dialog */}
      {showDialog && (
        <QuickMessageDialog
          initial={editItem}
          mode={canUseZaloQuickMessages ? mode : 'local'}
          onClose={() => { setShowDialog(false); setEditItem(undefined); }}
          onSave={editItem ? handleUpdate : handleCreate}
        />
      )}
    </>
  );
}

// ─── Quick Message Dropdown (shown when typing "/" at start of input) ─────────
/**
 * Shows exactly the messages it is given, in that order (matchQuickMessages): the text box takes the lit one by its position.
 * One row is lit at a time, moved by the arrow keys and by the pointer.
 */
export function QuickMessageDropdown({
  items,
  selectedIdx,
  onHover,
  onSelect,
  onManage,
}: {
  items: QuickMessage[];
  selectedIdx: number;
  onHover: (idx: number) => void;
  onSelect: (item: QuickMessage) => void;
  onManage: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.children[selectedIdx]?.scrollIntoView({ block: 'nearest' });
  }, [selectedIdx, items]);

  return (
    <div className="bg-card border border-input rounded-2xl shadow-2xl overflow-hidden"
      style={{ maxHeight: '20rem', display: 'flex', flexDirection: 'column' }}>
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-border flex-shrink-0">
        <span className="text-xs font-semibold text-foreground">{trx('Tin nhắn nhanh ({{count}})', { count: items.length })}</span>
        <button onMouseDown={e => { e.preventDefault(); onManage(); }}
          className="text-xs text-blue-400 hover:text-blue-300 font-semibold transition-colors">{tr('Quản lý')}</button>
      </div>

      {/* Items */}
      <div ref={listRef} className="overflow-y-auto flex-1">
        {items.length === 0 ? (
          <p className="text-xs text-muted-foreground text-center py-4">{tr('Không tìm thấy tin nhắn nhanh')}</p>
        ) : (
          items.map((item, idx) => (
            <button key={item.id} onMouseDown={e => { e.preventDefault(); if (e.button === 0) onSelect(item); }}
              // Not mouseenter: a pointer that only rests where the list opens must not change what Enter takes
              onMouseMove={() => onHover(idx)}
              className={`w-full text-left px-4 py-3 border-b border-border/40 last:border-0 ${idx === selectedIdx ? 'bg-accent' : ''}`}>
              <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <span className="inline-block bg-muted text-foreground text-xs font-semibold px-2 py-0.5 rounded-md mb-1">/{item.keyword}</span>
                  <p className="text-sm text-foreground/80 truncate leading-snug">{item.message.title}</p>
                  {/* Local media badge */}
                  {item._localMedia && item._localMedia.length > 0 && (
                    <div className="flex items-center gap-1 mt-1">
                      {item._localMedia.filter(f => f.type === 'image').length > 0 && (
                        <span className="inline-flex items-center gap-0.5 text-11 text-blue-400 bg-blue-900/30 px-1.5 py-0.5 rounded">
                          <svg width="0.5625rem" height="0.5625rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>
                          </svg>
                          {item._localMedia.filter(f => f.type === 'image').length} {tr('ảnh')}
                        </span>
                      )}
                      {item._localMedia.filter(f => f.type === 'video').length > 0 && (
                        <span className="inline-flex items-center gap-0.5 text-11 text-purple-400 bg-purple-900/30 px-1.5 py-0.5 rounded">
                          <svg width="0.5625rem" height="0.5625rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>
                          </svg>
                          {item._localMedia.filter(f => f.type === 'video').length} {tr('video')}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                {/* Zalo media thumb */}
                {item.media?.items?.[0] && (
                  <img src={item.media.items[0].thumbUrl || item.media.items[0].normalUrl}
                    alt="" className="w-10 h-10 rounded-lg object-cover border border-input flex-shrink-0" />
                )}
                {/* Local media first thumb */}
                {!item.media?.items?.[0] && item._localMedia?.[0]?.type === 'image' && (
                  <img src={toLocalMediaUrl(item._localMedia[0].path)}
                    alt="" className="w-10 h-10 rounded-lg object-cover border border-input flex-shrink-0" />
                )}
                {!item.media?.items?.[0] && item._localMedia?.[0]?.type === 'video' && (
                  <div className="w-10 h-10 rounded-lg border border-input bg-muted flex items-center justify-center flex-shrink-0">
                    <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="white" className="opacity-80">
                      <polygon points="5 3 19 12 5 21 5 3"/>
                    </svg>
                  </div>
                )}
              </div>
            </button>
          ))
        )}
      </div>

      {/* Hint */}
      <div className="px-4 py-2 border-t border-border flex-shrink-0 bg-card/80">
        <p className="text-xs text-muted-foreground">
          {trx('Gợi ý: Nhập <0>/</0> ở đầu ô chat để hiển thị danh sách tin nhắn nhanh.', { 0: <kbd className="bg-muted text-foreground/80 text-xs px-1.5 py-0.5 rounded" /> })}
        </p>
      </div>
    </div>
  );
}
