import React, { useState, useCallback, useMemo } from 'react';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { reportBrokenAvatar } from '@/lib/contacts/contactRefresh';
import type { CRMContact } from '@/store/crm/crmStore';
import type { ContactTypeFilter, GenderFilter, BirthdayFilter } from '@/store/crm/crmStore';
import type { LabelData } from '@/store/app/appStore';
import { useAppStore } from '@/store/app/appStore';
import type { LocalLabelItem } from '@/components/common/inputs/LocalLabelSelector';
import ZaloLabelBadge from '../tags/ZaloLabelBadge';
import { UserProfilePopup } from '@/components/common/profile/UserProfilePopup';
import PhoneDisplay from '@/components/common/inputs/PhoneDisplay';
import GroupAvatar from '@/components/common/avatars/GroupAvatar';
import PageLoading from '@/components/common/PageLoading';
import { EditIcon, GhostIcon, PhoneIcon, UserCheckIcon, UsersIcon } from '@/components/common/icons';
import { CHANNEL } from '@/lib/channels/channelHelper';
import type { Channel } from '../../../../configs/channels/channelConfig';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import { tr, appLocale } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Button, DropdownMenu, DropdownMenuItem, MultiSelect, Select, Input, type MultiSelectItem } from '@/components/ui';
import LabelMultiSelect from '@/components/common/labels/LabelMultiSelect';



/** Pagination bar with page numbers + jump-to-page + page size selector */
function PaginationBar({ page, totalPages, total, pageSize, onPageChange, onPageSizeChange }: {
  page: number; totalPages: number; total: number; pageSize: number;
  onPageChange: (p: number) => void;
  onPageSizeChange?: (size: number) => void;
}) {
  const [jumpInput, setJumpInput] = useState('');
  const [showJump, setShowJump] = useState(false);

  // Generate page numbers to display: always show first, last, current ± 2
  const getPageNumbers = (): (number | '...')[] => {
    if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i);
    const pages: (number | '...')[] = [0];
    const start = Math.max(1, page - 1);
    const end = Math.min(totalPages - 2, page + 1);
    if (start > 1) pages.push('...');
    for (let i = start; i <= end; i++) pages.push(i);
    if (end < totalPages - 2) pages.push('...');
    pages.push(totalPages - 1);
    return pages;
  };

  const handleJump = () => {
    const p = parseInt(jumpInput, 10);
    if (!isNaN(p) && p >= 1 && p <= totalPages) {
      onPageChange(p - 1);
      setJumpInput('');
      setShowJump(false);
    }
  };

  return (
    <div className="flex items-center justify-between px-4 py-2 border-t border-border flex-shrink-0">
      <div className="flex items-center gap-2">
        <span className="text-11 text-subtle-foreground">{trx('{{v1}} liên hệ', { v1: total.toLocaleString(appLocale()) })}</span>
        {onPageSizeChange && (
          <Select controlSize="sm"
            value={pageSize}
            onChange={e => onPageSizeChange(Number(e.target.value))}
>
            {[50, 100, 200, 500].map(s => (
              <option key={s} value={s}>{tr('{{s}}/trang', { s })}</option>
            ))}
          </Select>
        )}
      </div>
      <div className="flex items-center gap-1">
        <button disabled={page === 0} onClick={() => onPageChange(0)}
          className="px-1.5 py-1 rounded bg-muted text-xs text-foreground/80 hover:bg-accent disabled:opacity-30 press">«</button>
        <button disabled={page === 0} onClick={() => onPageChange(page - 1)}
          className="px-1.5 py-1 rounded bg-muted text-xs text-foreground/80 hover:bg-accent disabled:opacity-30 press">‹</button>

        {getPageNumbers().map((p, i) =>
          p === '...' ? (
            <button key={`e${i}`} onClick={() => setShowJump(v => !v)}
              className="px-1.5 py-1 text-xs text-subtle-foreground hover:text-foreground/80 cursor-pointer">…</button>
          ) : (
            <button key={p} onClick={() => onPageChange(p)}
              className={`min-w-7 px-1.5 py-1 rounded text-xs font-medium transition-colors ${
                p === page
                  ? 'bg-blue-600 text-white'
                  : 'bg-muted text-foreground/80 hover:bg-accent'
              } press`}>{p + 1}</button>
          )
        )}

        <button disabled={page >= totalPages - 1} onClick={() => onPageChange(page + 1)}
          className="px-1.5 py-1 rounded bg-muted text-xs text-foreground/80 hover:bg-accent disabled:opacity-30 press">›</button>
        <button disabled={page >= totalPages - 1} onClick={() => onPageChange(totalPages - 1)}
          className="px-1.5 py-1 rounded bg-muted text-xs text-foreground/80 hover:bg-accent disabled:opacity-30 press">»</button>

        {showJump && (
          <div className="flex items-center gap-1 ml-2">
            <Input controlSize="sm"
              value={jumpInput}
              onChange={e => setJumpInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleJump(); }}
              placeholder="Trang..."
              className="w-14 text-center"
              autoFocus
            />
            <button onClick={handleJump}
              className="px-2 py-1 rounded bg-blue-600 text-xs text-white hover:bg-blue-700 press">{tr('Đến')}</button>
          </div>
        )}
      </div>
      <span className="text-11 text-subtle-foreground">{trx('Trang {{v1}}/{{totalPages}}', { v1: page + 1, totalPages })}</span>
    </div>
  );
}

interface CRMContactListProps {
  contacts: CRMContact[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  selectedIds: Set<string>;
  activeContactId: string | null;
  allLabels: LabelData[];
  filterLabelIds: number[];
  filterLocalLabelIds: number[];
  filterContactTypes: ContactTypeFilter[];
  filterGender: GenderFilter;
  filterBirthday: BirthdayFilter;
  searchText: string;
  sortBy: 'name' | 'last_message';
  sortDir: 'asc' | 'desc';
  activeAccountId: string;
  channel?: Channel;
  localLabels?: LocalLabelItem[];
  localLabelThreadMap?: Record<string, number[]>;
  onSelectContact: (id: string) => void;
  onActivateContact: (id: string) => void;
  onSelectAll: () => void;
  onClearAll: () => void;
  onExportAll?: () => Promise<any[]>;
  onFilterChange: (f: any) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  onMessage?: (contact: CRMContact) => void;
  onImportPhones?: () => void;
}

/** Label filter: Deplao and Zalo labels in one list (tabs Tất cả / Deplao / Zalo, same names merged). */
function LabelFilterDropdown({ allLabels, filterLabelIds, filterLocalLabelIds, onChange, localLabels, supportsZaloLabels }: {
  allLabels: LabelData[];
  filterLabelIds: number[];
  filterLocalLabelIds: number[];
  onChange: (update: { filterLabelIds?: number[]; filterLocalLabelIds?: number[] }) => void;
  localLabels?: LocalLabelItem[];
  supportsZaloLabels: boolean;
}) {
  const deplaoLabels = useMemo(
    () => (localLabels ?? []).map(label => ({ id: label.id, name: label.name, color: label.color, emoji: label.emoji })),
    [localLabels],
  );
  const zaloLabels = useMemo(
    () => (supportsZaloLabels ? allLabels : []).map(label => ({ id: label.id, name: label.text, color: label.color, emoji: label.emoji })),
    [allLabels, supportsZaloLabels],
  );
  const value = useMemo(() => ({ deplao: filterLocalLabelIds, zalo: filterLabelIds }), [filterLocalLabelIds, filterLabelIds]);

  return (
    <LabelMultiSelect controlSize="sm" wrapperClassName="w-44" deplaoLabels={deplaoLabels} zaloLabels={zaloLabels}
      value={value} onChange={next => onChange({ filterLocalLabelIds: next.deplao, filterLabelIds: next.zalo })} />
  );
}

/** Contact type filter: several types at once. */
function ContactTypeFilterDropdown({ filterContactTypes, onChange, supportsFriendState }: {
  filterContactTypes: ContactTypeFilter[];
  onChange: (types: ContactTypeFilter[]) => void;
  supportsFriendState: boolean;
}) {
  const allOptions: MultiSelectItem<ContactTypeFilter>[] = [
    { value: 'friend', label: tr('Bạn bè'), icon: <UserCheckIcon className="size-4" /> },
    { value: 'non_friend', label: tr('Chưa là bạn bè'), icon: <GhostIcon className="size-4" /> },
    { value: 'group', label: tr('Nhóm'), icon: <UsersIcon className="size-4" /> },
    { value: 'has_phone', label: tr('Có SĐT'), icon: <PhoneIcon className="size-4" /> },
    { value: 'has_notes', label: tr('Có ghi chú'), icon: <EditIcon className="size-4" /> },
  ];
  const items = supportsFriendState
    ? allOptions
    : allOptions.filter(option => option.value !== 'friend' && option.value !== 'non_friend');

  return (
    <MultiSelect controlSize="sm" wrapperClassName="w-40" items={items} value={filterContactTypes}
      onChange={onChange} placeholder={tr('Loại')}
      summary={count => tr('Đã chọn {{count}} loại', { count })} />
  );
}

/** Gender filter. 'all' shows the placeholder, so the field name stays on the trigger until a choice is made. */
function GenderFilterDropdown({ value, onChange }: {
  value: GenderFilter;
  onChange: (v: GenderFilter) => void;
}) {
  return (
    <Select controlSize="sm" wrapperClassName="w-36" value={value === 'all' ? '' : value}
      onChange={e => onChange((e.target.value || 'all') as GenderFilter)} placeholder={tr('⚧ Giới tính')}>
      <option value="all">{tr('Tất cả')}</option>
      <option value="male">{tr('Nam')}</option>
      <option value="female">{tr('Nữ')}</option>
      <option value="unknown">{tr('Không xác định')}</option>
    </Select>
  );
}

/** Birthday filter, same placeholder rule as the gender filter. */
function BirthdayFilterDropdown({ value, onChange }: {
  value: BirthdayFilter;
  onChange: (v: BirthdayFilter) => void;
}) {
  return (
    <Select controlSize="sm" wrapperClassName="w-40" value={value === 'all' ? '' : value}
      onChange={e => onChange((e.target.value || 'all') as BirthdayFilter)} placeholder={tr('Sinh nhật')}>
      <option value="all">{tr('Tất cả')}</option>
      <option value="today">{tr('Hôm nay')}</option>
      <option value="this_week">{tr('Tuần này')}</option>
      <option value="this_month">{tr('Tháng này')}</option>
      <option value="has_birthday">{tr('Có ngày sinh')}</option>
      <option value="no_birthday">{tr('Chưa có')}</option>
    </Select>
  );
}

/** Sort: one choice per column and direction. */
function SortDropdown({ sortBy, sortDir, onChange }: {
  sortBy: string; sortDir: string;
  onChange: (sortBy: string, sortDir: string) => void;
}) {
  const OPTIONS = [
    { key: 'name:asc', label: tr('Tên A → Z') },
    { key: 'name:desc', label: tr('Tên Z → A') },
    { key: 'last_message:desc', label: tr('Tin nhắn gần nhất') },
  ];
  const current = `${sortBy}:${sortDir}`;

  return (
    <Select controlSize="sm" wrapperClassName="w-40" value={OPTIONS.some(o => o.key === current) ? current : ''}
      onChange={e => { const [sb, sd] = e.target.value.split(':'); onChange(sb, sd); }}
      placeholder={tr('Sắp xếp')}>
      {OPTIONS.map(opt => <option key={opt.key} value={opt.key}>{opt.label}</option>)}
    </Select>
  );
}

/** Actions menu: export and import, replaces the old Export CSV button. */
function ActionsDropdown({ total, exportingCSV, onExportCSV, onImportPhones }: {
  total: number;
  exportingCSV: boolean;
  onExportCSV: () => void;
  onImportPhones?: () => void;
}) {
  return (
    <DropdownMenu align="end" trigger={
      <Button variant="outline" size="sm" leftIcon={
        <svg width="0.6875rem" height="0.6875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <circle cx="12" cy="12" r="1"/><circle cx="12" cy="5" r="1"/><circle cx="12" cy="19" r="1"/>
        </svg>
      }>
        {tr('Thao tác')}
      </Button>
    }>
      <DropdownMenuItem
        disabled={total === 0 || exportingCSV}
        onSelect={onExportCSV}
        icon={exportingCSV ? (
          <svg className="animate-spin" width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path d="M21 12a9 9 0 1 1-6.219-8.56"/>
          </svg>
        ) : (
          <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
            <polyline points="7 10 12 15 17 10"/>
            <line x1="12" y1="15" x2="12" y2="3"/>
          </svg>
        )}>
        {exportingCSV ? tr('Đang xuất...') : tr('Xuất CSV ({{total}})', { total })}
      </DropdownMenuItem>
      {onImportPhones && (
        <DropdownMenuItem onSelect={onImportPhones} icon={
          <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-green-400">
            <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/>
            <line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/>
          </svg>
        }>
          {tr('Thêm liên hệ theo SĐT')}
        </DropdownMenuItem>
      )}
    </DropdownMenu>
  );
}

export default function CRMContactList({
  contacts, total, page, pageSize, loading, selectedIds, activeContactId,
  allLabels, filterLabelIds, filterLocalLabelIds, filterContactTypes, filterGender, filterBirthday, searchText, sortBy, sortDir,
  activeAccountId, channel = CHANNEL.ZALO, localLabels, localLabelThreadMap,
  onSelectContact, onActivateContact, onSelectAll, onClearAll,
  onExportAll,
  onFilterChange, onPageChange, onPageSizeChange, onMessage, onImportPhones,
}: CRMContactListProps) {
  const totalPages = Math.ceil(total / pageSize);
  const groupInfoCache = useAppStore(s => s.groupInfoCache);

  const [avatarPopup, setAvatarPopup] = useState<{ userId: string; x: number; y: number } | null>(null);
  const [exportingCSV, setExportingCSV] = useState(false);

  const fmt = (ts: number) => {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    if (d.getFullYear() === now.getFullYear())
      return d.toLocaleDateString(appLocale(), { day: '2-digit', month: '2-digit' });
    return d.toLocaleDateString(appLocale(), { day: '2-digit', month: '2-digit', year: '2-digit' });
  };

  function escapeCSV(val: any): string {
    const s = String(val ?? '');
    // Excel turns long numbers (phone numbers, UIDs) into scientific notation → force them to stay as text
    if (/^\d+$/.test(s) && s.length >= 5)
      return '="' + s + '"';
    if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r'))
      return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  const exportToCSV = useCallback(async () => {
    if (total === 0) return;
    setExportingCSV(true);
    try {
      // Fetch ALL contacts matching current filter (not just current page)
      const allContacts = onExportAll ? await onExportAll() : (contacts || []);
      if (!allContacts?.length) return;

      const headers = [tr('Tên hiển thị'), tr('Biệt danh'), tr('Điện thoại'), 'UID', tr('Loại'), tr('Bạn bè'), tr('Giới tính'), tr('Sinh nhật'), tr('Tin nhắn cuối'), tr('Ghi chú')];
      const rows = allContacts.map((c: any) => {
        const typeLabel = c.contact_type === 'group' ? tr('Nhóm') : c.is_friend === 1 ? tr('Bạn bè') : tr('Chưa là bạn bè');
        const genderLabel = c.gender === 0 ? 'Nam' : c.gender === 1 ? tr('Nữ') : '';
        return [
          escapeCSV(c.display_name || c.contact_id),
          escapeCSV(c.alias || ''),
          escapeCSV(c.phone || ''),
          escapeCSV(c.contact_id),
          escapeCSV(typeLabel),
          escapeCSV(c.is_friend === 1 ? tr('Có') : tr('Không')),
          escapeCSV(genderLabel),
          escapeCSV(c.birthday || ''),
          escapeCSV(c.last_message_time ? new Date(c.last_message_time).toLocaleString(appLocale()) : ''),
          escapeCSV(c.note_count || 0),
        ].join(',');
      });
      const csv = [headers.join(','), ...rows].join('\r\n');
      const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lien_he_${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } finally {
      setExportingCSV(false);
    }
  }, [contacts, total, onExportAll]);

  const getContactLabels = (contact: CRMContact): LabelData[] => {
    const contactId = contact.contact_id;
    const isGroup = contact.contact_type === 'group';
    const prefixedId = isGroup ? `g${contactId}` : contactId;
    return allLabels.filter(l =>
      l.conversations?.includes(contactId) ||
      (isGroup && l.conversations?.includes(prefixedId))
    );
  };

  const allSelected = contacts.length > 0 && contacts.every(c => selectedIds.has(c.contact_id));
  const isZalo = channel === CHANNEL.ZALO;

  // contacts mapped to the shape UserProfilePopup expects
  const contactsForPopup = contacts.map(c => ({
    contact_id: c.contact_id,
    display_name: c.display_name,
    alias: c.alias,
    avatar_url: c.avatar,
    phone: c.phone,
    channel: (c as any).channel,
  }));

  return (
    <div className="flex flex-col h-full bg-card">
      {/* Toolbar */}
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border flex-shrink-0">
        {/* Label dropdown filter (Local + Zalo) */}
        <LabelFilterDropdown
          allLabels={allLabels}
          filterLabelIds={filterLabelIds}
          filterLocalLabelIds={filterLocalLabelIds}
          onChange={update => onFilterChange({ ...update, page: 0 })}
          localLabels={localLabels}
          supportsZaloLabels={isZalo}
        />

        {/* Contact type multi-select filter */}
        <ContactTypeFilterDropdown
          filterContactTypes={filterContactTypes}
          onChange={types => onFilterChange({ filterContactTypes: types, page: 0 })}
          supportsFriendState={isZalo}
        />

        {/* Gender filter */}
        {isZalo && <GenderFilterDropdown
          value={filterGender}
          onChange={v => onFilterChange({ filterGender: v, page: 0 })}
        />}

        {/* Birthday filter */}
        {isZalo && <BirthdayFilterDropdown
          value={filterBirthday}
          onChange={v => onFilterChange({ filterBirthday: v, page: 0 })}
        />}

        {/* Sort dropdown (styled) */}
        <SortDropdown sortBy={sortBy} sortDir={sortDir} onChange={(sb, sd) => onFilterChange({ sortBy: sb, sortDir: sd, page: 0 })} />


        {/* Search */}
        <div className="relative flex-1 max-w-xs">
          <svg width="0.8125rem" height="0.8125rem" className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
               viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
          <Input controlSize="sm" value={searchText} onChange={e => onFilterChange({ searchText: e.target.value, page: 0 })}
                 placeholder={tr('Tên, SĐT, UID...')}
                 className="w-full pl-7 pr-3" />
        </div>

        <div className="flex-1"></div>

        {/* Actions dropdown (Export CSV + Import phone numbers) */}
        <ActionsDropdown
          total={total}
          exportingCSV={exportingCSV}
          onExportCSV={exportToCSV}
          onImportPhones={onImportPhones}
        />
      </div>

      {/* Table header */}
      <div className="flex items-center px-4 py-2 border-b border-border bg-muted/60 text-xs text-muted-foreground flex-shrink-0">
        {/* Per-page select button */}
        <button onClick={allSelected ? onClearAll : onSelectAll}
          className={`flex items-center gap-1 mr-3 px-2 py-0.5 rounded-md text-11 font-medium whitespace-nowrap flex-shrink-0 transition-colors border
            ${allSelected
              ? 'bg-selected border-primary/40 text-primary hover:bg-primary/20'
              : 'border-input text-muted-foreground hover:border-border-strong hover:text-foreground/80'} press`}>
          {allSelected ? (
            <>
              <svg width="0.5625rem" height="0.5625rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><polyline points="20 6 9 17 4 12"/></svg>
              {trx('Bỏ chọn ({{count}})', { count: contacts.length })}
            </>
          ) : (
            <>
              <svg width="0.5625rem" height="0.5625rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>
              {trx('Trang này ({{count}})', { count: contacts.length })}
            </>
          )}
        </button>
        <span className="w-8 flex-shrink-0" />
        <span className="flex-1 ml-2">{tr('Tên')}</span>
        <span className="w-16 flex-shrink-0 text-center">{tr('Giới tính')}</span>
        <span className="w-24 flex-shrink-0 text-center">{tr('Sinh nhật')}</span>
        <span className="w-28 flex-shrink-0 ">{tr('Điện thoại')}</span>
        <span className="w-20 flex-shrink-0 text-right">{tr('Tin nhắn')}</span>
      </div>


      {/* Rows */}
      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <PageLoading variant="skeleton" skeletonVariant="table" />
        ) : contacts.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
            <svg width="2.5rem" height="2.5rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="mb-3 opacity-40">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>
            </svg>
            <p className="text-sm">{tr('Không có liên hệ nào')}</p>
          </div>
        ) : (
          contacts.map(contact => {
            const name = contact.alias || contact.display_name || contact.contact_id;
            const isSelected = selectedIds.has(contact.contact_id);
            const isActive = activeContactId === contact.contact_id;
            const contactLabels = getContactLabels(contact);
            return (
              <div key={contact.contact_id}
                onClick={() => onActivateContact(contact.contact_id)}
                className={`flex items-center px-4 py-2.5 border-b border-border/50 cursor-pointer transition-colors group ${isActive ? 'bg-selected' : 'hover:bg-muted'}`}>
                {/* Styled checkbox */}
                <div
                  onClick={e => { e.stopPropagation(); onSelectContact(contact.contact_id); }}
                  className={`w-4 h-4 rounded flex items-center justify-center flex-shrink-0 border transition-colors mr-3 cursor-pointer
                    ${isSelected ? 'bg-blue-500 border-blue-500' : 'border-input bg-card group-hover:border-border-strong'}`}>
                  {isSelected && (
                    <svg width="0.625rem" height="0.625rem" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3">
                      <polyline points="20 6 9 17 4 12"/>
                    </svg>
                  )}
                </div>
                {/* Avatar - click opens UserProfilePopup */}
                <div className="w-8 h-8 flex-shrink-0 rounded-full overflow-hidden relative group/av cursor-pointer"
                  onClick={e => {
                    e.stopPropagation();
                    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    setAvatarPopup({ userId: contact.contact_id, x: rect.right + 8, y: rect.top });
                  }}>
                  {contact.contact_type === 'group' ? (
                    <GroupAvatar
                      id={contact.contact_id}
                      avatarUrl={contact.avatar}
                      groupInfo={(groupInfoCache[activeAccountId] || {})[contact.contact_id]}
                      name={name}
                      size="xs"
                    />
                  ) : (
                    <>
                      <PeerInitials id={contact.contact_id} name={name} fallback="U" className="absolute inset-0 w-full h-full text-xs" />
                      {contact.avatar && (
                        <img key={contact.avatar} src={toLocalMediaUrl(contact.avatar)} alt="" className="relative w-full h-full object-cover"
                          onError={(e) => { e.currentTarget.style.display = 'none'; reportBrokenAvatar(activeAccountId, contact.contact_id); }} />
                      )}
                    </>
                  )}
                  {/* hover overlay */}
                  <div className="absolute inset-0 bg-black/50 rounded-full flex items-center justify-center opacity-0 group-hover/av:opacity-100 transition-opacity">
                    <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2">
                      <circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/>
                    </svg>
                  </div>
                </div>
                {/* Name + Labels underneath */}
                <div className="flex-1 ml-2 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm text-foreground truncate font-medium">{name}</span>
                    {contact.contact_type === 'group'
                      ? <span className="text-9 text-purple-400 flex-shrink-0 bg-purple-400/10 px-1 rounded">{tr('nhóm')}</span>
                      : contact.is_friend === 1 && <span className="text-9 text-green-500 flex-shrink-0">●</span>}
                    {contact.note_count > 0 && <span className="text-12 text-yellow-500 flex-shrink-0"><EditIcon className="w-4 h-4" /></span>}
                  </div>
                  {contact.alias && contact.alias !== contact.display_name &&
                    <p className="text-11 text-muted-foreground truncate">{contact.display_name}</p>}
                  {/* Labels (Local + Zalo) under name */}
                  {(() => {
                    const threadLIds = localLabelThreadMap?.[contact.contact_id] || [];
                    const hasLabels = threadLIds.length > 0 || contactLabels.length > 0;
                    if (!hasLabels) return null;
                    return (
                      <div className="flex gap-1 flex-wrap mt-0.5">
                        {threadLIds.slice(0, 3).map(lid => {
                          const ll = localLabels?.find(l => l.id === lid);
                          if (!ll) return null;
                          return (
                            <span key={`ll-${lid}`}
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-9 font-medium max-w-20"
                              style={{ backgroundColor: ll.color || '#3b82f6', color: ll.text_color || '#fff' }}>
                              {ll.emoji && <span className="text-8">{ll.emoji}</span>}
                              <span className="truncate">{ll.name}</span>
                            </span>
                          );
                        })}
                        {contactLabels.slice(0, 3).map(l => <ZaloLabelBadge key={l.id} label={l} size="xs" />)}
                        {(threadLIds.length + contactLabels.length) > 3 && (
                          <span className="text-10 text-muted-foreground">+{threadLIds.length + contactLabels.length - 3}</span>
                        )}
                      </div>
                    );
                  })()}
                </div>
                {/* Gender column */}
                <span className="w-16 flex-shrink-0 hidden lg:block text-center">
                  {contact.gender === 0 && <span className="text-11 text-blue-400">{tr('♂ Nam')}</span>}
                  {contact.gender === 1 && <span className="text-11 text-pink-400">{tr('♀ Nữ')}</span>}
                </span>
                {/* Birthday column */}
                <span className="w-24 flex-shrink-0 hidden lg:block text-center text-11 text-muted-foreground">
                  {contact.birthday || ''}
                </span>
                {/* Phone */}
                <span className="w-28 flex-shrink-0 hidden md:block">
                  <PhoneDisplay phone={contact.phone} className="text-xs text-muted-foreground" />
                </span>
                {/* Message button + last message time */}
                <div className="w-20 flex-shrink-0 flex items-center justify-end gap-1">
                  {onMessage && (
                    <button
                      onClick={e => { e.stopPropagation(); onMessage(contact); }}
                      title={tr('Nhắn tin')}
                      className="p-1 rounded-md text-muted-foreground hover:text-blue-400 hover:bg-blue-500/10 transition-colors opacity-0 group-hover:opacity-100 press-sm">
                      <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
                      </svg>
                    </button>
                  )}
                  <span className="text-11 text-muted-foreground">{fmt(contact.last_message_time)}</span>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Pagination */}
      {totalPages > 1 && <PaginationBar page={page} totalPages={totalPages} total={total} pageSize={pageSize} onPageChange={onPageChange} onPageSizeChange={onPageSizeChange} />}

      {/* UserProfilePopup */}
      {avatarPopup && (
        <UserProfilePopup
          userId={avatarPopup.userId}
          anchorX={avatarPopup.x}
          anchorY={avatarPopup.y}
          contacts={contactsForPopup}
          activeAccountId={activeAccountId}
          activeThreadId={null}
          onClose={() => setAvatarPopup(null)}
        />
      )}
    </div>
  );
}
