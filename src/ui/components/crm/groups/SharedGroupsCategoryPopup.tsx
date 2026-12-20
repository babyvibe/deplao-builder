import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  getSharedGroups,
  DEFAULT_CATEGORIES,
  type SharedGroupItem,
  type SharedGroupCategory,
} from '@/lib/crm/backendService';
import { tr, appLocale } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Dialog, Input } from '@/components/ui';
import { ClipboardListIcon, InboxIcon, SearchIcon as SearchLineIcon } from '@/components/common/icons';
import SharedGroupCategoryIcon from './SharedGroupCategoryIcon';

// ─── Icons ──────────────────────────────────────────────────────────────────

const SpinIcon = (
  <svg className="animate-spin" width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
    <path d="M21 12a9 9 0 1 1-6.219-8.56"/>
  </svg>
);

const CopyIcon = (
  <svg width="0.6875rem" height="0.6875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
  </svg>
);

const CheckSmallIcon = (
  <svg width="0.6875rem" height="0.6875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
    <polyline points="20 6 9 17 4 12"/>
  </svg>
);

const SearchIcon = (
  <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
  </svg>
);

const ShareIcon = (
  <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
    <circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/>
    <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>
  </svg>
);

const PrevIcon = (
  <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
    <polyline points="15 18 9 12 15 6"/>
  </svg>
);

const NextIcon = (
  <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
    <polyline points="9 18 15 12 9 6"/>
  </svg>
);

// ─── Types ──────────────────────────────────────────────────────────────────

interface SharedGroupsCategoryPopupProps {
  pageId: string;
  onClose: () => void;
  onShareGroup: () => void;
  onBulkImport?: () => void;
}

const PAGE_SIZE = 50;

/** Strip Vietnamese diacritics for search */
function removeDiacritics(str: string): string {
  return str.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function SharedGroupsCategoryPopup({ pageId, onClose, onShareGroup, onBulkImport }: SharedGroupsCategoryPopupProps) {
  const [allGroups, setAllGroups] = useState<SharedGroupItem[]>([]);
  const [categories, setCategories] = useState<SharedGroupCategory[]>([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [totalCount, setTotalCount] = useState(0);

  // ── Copy link handler ─────────────────────────────────────────────────────
  const handleCopyLink = useCallback(async (group: SharedGroupItem) => {
    const link = group.groupLink || `https://zalo.me/g/${group.groupId}`;
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = link;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }
    setCopiedId(group.shareId);
    setTimeout(() => setCopiedId(null), 2000);
  }, []);

  // ── Load groups (server-side pagination + category filter) ──────────────────
  const loadGroups = useCallback(async (categoryId?: number | null, page?: number) => {
    setLoading(true);
    try {
      const res = await getSharedGroups({
        pageId,
        categoryId: categoryId ?? undefined,
        page: page ?? 1,
        limit: PAGE_SIZE,
      });
      if (res.success) {
        setAllGroups(res.items);
        setCategories(res.categories);
        setTotalCount(res.pagination?.total ?? res.items.length);
      }
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [pageId]);

  // Initial load
  useEffect(() => { loadGroups(); }, [loadGroups]);

  // ── Search (client-side on current page) ───────────────────────────────────
  const filteredGroups = useMemo(() => {
    let items = allGroups;
    if (searchText.trim()) {
      const q = removeDiacritics(searchText.toLowerCase());
      items = items.filter(g =>
        removeDiacritics(g.groupName.toLowerCase()).includes(q) ||
        g.groupId.includes(q) ||
        removeDiacritics(g.submittedBy.toLowerCase()).includes(q) ||
        (g.submittedByUid && g.submittedByUid.includes(q))
      );
    }
    return items;
  }, [allGroups, searchText]);

  // ── Pagination ────────────────────────────────────────────────────────────
  const totalPages = Math.ceil(totalCount / PAGE_SIZE);
  const pagedGroups = filteredGroups; // API already returns one page

  // Reset page when category changes → refetch from server
  const handleCategoryChange = (catId: number | null) => {
    setSelectedCategoryId(catId);
    setCurrentPage(1);
    loadGroups(catId, 1);
  };

  // Page change → refetch from server
  const handlePageChange = (page: number) => {
    setCurrentPage(page);
    loadGroups(selectedCategoryId, page);
  };

  const selectedCategory = categories.find(c => c.id === selectedCategoryId);
  const totalGroups = totalCount || categories.reduce((sum, c) => sum + (c.count ?? 0), 0);

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }} size="xl" className="w-[45rem] h-[33.75rem] max-h-[90vh] flex-row overflow-hidden p-0">

        {/* ── Left: Category List ─────────────────────────────────────── */}
        <div className="w-52 flex-shrink-0 border-r border-border flex flex-col">
          {/* Header */}
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-foreground">{tr('Nhóm chung')}</h3>
              <p className="text-11 text-muted-foreground mt-0.5">{trx('{{totalGroups}} nhóm', { totalGroups })}</p>
            </div>
            <button onClick={onClose} className="text-subtle-foreground hover:text-foreground/80 transition-colors p-1">
              <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>

          {/* Category list */}
          <div className="flex-1 overflow-y-auto py-1">
            {/* "Tất cả" (All) */}
            <button onClick={() => handleCategoryChange(null)}
              className={`w-full flex items-center gap-2.5 px-4 py-2.5 text-left transition-colors
                ${selectedCategoryId === null
                  ? 'bg-green-500/10 border-r-2 border-green-500 text-foreground'
                  : 'text-foreground hover:bg-muted hover:text-foreground'}`}>
              <ClipboardListIcon className="size-[1.125rem] shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-medium">{tr('Tất cả')}</p>
              </div>
              <span className={`text-10 font-medium px-1.5 py-0.5 rounded-full
                ${selectedCategoryId === null ? 'bg-green-500/10 text-green-400' : 'bg-muted text-foreground'}`}>
                {totalGroups}
              </span>
            </button>

            {/* Divider */}
            <div className="mx-4 my-1 border-t border-border/50" />

            {loading && !selectedCategoryId && (
              <div className="flex items-center justify-center py-6 text-muted-foreground text-xs gap-2">
                {SpinIcon}
              </div>
            )}
            {categories.map(cat => {
              const isActive = selectedCategoryId === cat.id;
              return (
                <button key={cat.id} onClick={() => handleCategoryChange(cat.id)}
                  className={`w-full flex items-center gap-2.5 px-4 py-2.5 text-left transition-colors
                    ${isActive
                      ? 'bg-green-500/10 border-r-2 border-green-500 text-foreground'
                      : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'}`}>
                  <SharedGroupCategoryIcon id={cat.id} className="size-[1.125rem] shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium truncate">{cat.name}</p>
                  </div>
                  <span className={`text-10 font-medium px-1.5 py-0.5 rounded-full
                    ${isActive ? 'bg-green-500/20 text-green-400' : 'bg-muted text-foreground/80'}`}>
                    {cat.count ?? 0}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Share group button */}
          <div className="px-3 py-3 border-t border-border flex gap-2">
            {/*{onBulkImport && (*/}
            {/*  <button onClick={onBulkImport}*/}
            {/*    className="press flex-1 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg transition-colors flex items-center justify-center gap-1.5">*/}
            {/*    <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">*/}
            {/*      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>*/}
            {/*      <polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>*/}
            {/*    </svg>*/}
            {/* Bulk import */}
            {/*  </button>*/}
            {/*)}*/}
            <button onClick={onShareGroup}
              className="press flex-1 py-2 bg-green-600 hover:bg-green-700 text-white text-xs font-semibold rounded-lg transition-colors flex items-center justify-center gap-1.5">
              {trx('{{ShareIcon}} Chia sẻ nhóm', { ShareIcon })}
            </button>
          </div>
        </div>

        {/* ── Right: Group List ───────────────────────────────────────── */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Header + Search */}
          <div className="px-4 py-3 border-b border-border space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                {selectedCategory ? (
                  <>
                    <SharedGroupCategoryIcon id={selectedCategory.id} className="size-4 shrink-0" />
                    {selectedCategory.name}
                  </>
                ) : (
                  <>
                    <ClipboardListIcon className="size-4 shrink-0" />
                    {tr('Tất cả nhóm')}
                  </>
                )}
              </h3>
              <span className="text-11 text-muted-foreground">{trx('{{count}} kết quả', { count: filteredGroups.length })}</span>
            </div>
            <div className="relative">
              <div className="absolute left-3 top-1/2 -translate-y-1/2 text-subtle-foreground">{SearchIcon}</div>
              <Input controlSize="sm" type="text" value={searchText} onChange={e => setSearchText(e.target.value)}
                placeholder={tr('Tìm theo tên nhóm, ID, người chia sẻ...')}
                className="w-full pl-9 pr-3" />
            </div>
          </div>

          {/* Group list */}
          <div className="flex-1 overflow-y-auto">
            {loading && (
              <div className="flex items-center justify-center py-12 text-muted-foreground text-sm gap-2">
                {trx('{{SpinIcon}} Đang tải...', { SpinIcon })}
              </div>
            )}

            {!loading && pagedGroups.length === 0 && (
              <div className="flex flex-col items-center justify-center h-full px-6 text-center">
                <div className="mb-2 text-subtle-foreground">{searchText ? <SearchLineIcon className="size-8" /> : <InboxIcon className="size-8" />}</div>
                <p className="text-sm text-muted-foreground">
                  {searchText ? tr('Không tìm thấy nhóm') : tr('Chưa có nhóm nào')}
                </p>
                {!searchText && (
                  <button onClick={onShareGroup}
                    className="mt-3 px-4 py-1.5 bg-green-600 hover:bg-green-700 text-white text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 press">
                    {trx('{{ShareIcon}} Chia sẻ nhóm đầu tiên', { ShareIcon })}
                  </button>
                )}
              </div>
            )}

            {!loading && pagedGroups.length > 0 && (
              <div className="p-2 space-y-1">
                {pagedGroups.map(group => (
                  <div key={group.shareId}
                    className="flex items-center gap-3 p-2.5 rounded-xl hover:bg-muted/50 transition-colors">

                    {/* Avatar */}
                    {group.groupAvatar ? (
                      <img src={group.groupAvatar} alt={group.groupName}
                        className="w-9 h-9 rounded-lg object-cover flex-shrink-0" />
                    ) : (
                      <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-purple-500 to-blue-600 flex items-center justify-center text-white font-bold text-xs flex-shrink-0">
                        {(group.groupName || '?').charAt(0).toUpperCase()}
                      </div>
                    )}

                    {/* Info */}
                    <div className="flex-1 min-w-0">
                      <p className="text-13 text-foreground font-medium truncate">{group.groupName}</p>
                      <p className="text-11 text-muted-foreground mt-0.5">
                        {trx('{{v1}} thành viên', { v1: group.memberCount.toLocaleString(appLocale()) })}
                      </p>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        {group.submittedByAvatar ? (
                          <img src={group.submittedByAvatar} alt={group.submittedBy}
                            className="w-3.5 h-3.5 rounded-full object-cover flex-shrink-0" />
                        ) : (
                          <div className="w-3.5 h-3.5 rounded-full bg-accent flex items-center justify-center text-7 text-foreground/80 flex-shrink-0">
                            {(group.submittedBy || '?').charAt(0).toUpperCase()}
                          </div>
                        )}
                        <span className="text-10 text-subtle-foreground truncate">{group.submittedBy}</span>
                        {group.submittedByUid && (
                          <span className="text-10 text-subtle-foreground">· {group.submittedByUid}</span>
                        )}
                      </div>
                    </div>

                    {/* Actions — use group */}
                    <div className="flex-shrink-0">
                      <button onClick={() => handleCopyLink(group)}
                        className={`px-2.5 py-1.5 text-10 font-medium rounded-md transition-colors flex items-center justify-center gap-1 whitespace-nowrap
                          ${copiedId === group.shareId
                            ? 'bg-green-600 text-white'
                            : 'bg-blue-600 hover:bg-blue-700 text-white'} press`}>
                        {copiedId === group.shareId ? <>{trx('{{CheckSmallIcon}} Đã copy', { CheckSmallIcon })}</> : <>{trx('{{CopyIcon}} Copy link', { CopyIcon })}</>}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="px-4 py-2.5 border-t border-border flex items-center justify-between">
              <span className="text-11 text-subtle-foreground">
                {trx('Trang {{currentPage}}/{{totalPages}} · {{totalCount}} nhóm', { currentPage, totalPages, totalCount })}
              </span>
              <div className="flex items-center gap-1">
                <button onClick={() => handlePageChange(Math.max(1, currentPage - 1))}
                  disabled={currentPage <= 1}
                  className="w-7 h-7 rounded-md bg-muted hover:bg-accent disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center text-foreground/80 transition-colors press-sm">
                  {PrevIcon}
                </button>
                {/* Page numbers */}
                {Array.from({ length: Math.min(totalPages, 5) }, (_, i) => {
                  let page: number;
                  if (totalPages <= 5) {
                    page = i + 1;
                  } else if (currentPage <= 3) {
                    page = i + 1;
                  } else if (currentPage >= totalPages - 2) {
                    page = totalPages - 4 + i;
                  } else {
                    page = currentPage - 2 + i;
                  }
                  return (
                    <button key={page} onClick={() => handlePageChange(page)}
                      className={`w-7 h-7 rounded-md text-11 font-medium transition-colors
                        ${currentPage === page
                          ? 'bg-green-600 text-white'
                          : 'bg-muted text-muted-foreground hover:bg-accent'} press-sm`}>
                      {page}
                    </button>
                  );
                })}
                <button onClick={() => handlePageChange(Math.min(totalPages, currentPage + 1))}
                  disabled={currentPage >= totalPages}
                  className="w-7 h-7 rounded-md bg-muted hover:bg-accent disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center text-foreground/80 transition-colors press-sm">
                  {NextIcon}
                </button>
              </div>
            </div>
          )}
        </div>
    </Dialog>
  );
}
