import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import DataAccessor, { isReadFailure } from '@/lib/data/DataAccessor';
import ipc from '@/lib/ipc';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { useCRMStore } from '@/store/crm/crmStore';
import { useEmployeeResync } from '@/hooks/accounts/useEmployeeResync';
import { readOutcome } from '@/lib/crm/loadFailure';
import { rem } from '@/lib/app/uiScale';
import CampaignCreateModal from '@/components/crm/campaigns/CampaignCreateModal';
import AddToContactsModal from '@/components/crm/contacts/AddToContactsModal';
import LoadFailedNotice from '@/components/crm/LoadFailedNotice';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { groupRoleKind } from '../../../../shared/chat/groupMemberRoles';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Button, Dialog, Input } from '@/components/ui';

/** Page size of the member list read from the DB. */
const PAGE_SIZE = 100;
/** Batch size when "Tất cả" is resolved to real ids for an action. */
const RESOLVE_BATCH = 500;
const SEARCH_DEBOUNCE_MS = 250;
/** Above this many loaded rows a network refresh only merges the first page by id instead of re-reading everything. */
const RELOAD_MERGE_MAX = 1000;

/** Channels are broadcast/news feeds, not CRM groups with a member list. */
const TELEGRAM_MEMBER_GROUP_TYPES = new Set(['basic_group', 'supergroup', 'forum']);
/** Channels whose CRM group view is a DB view (Telegram user / bot, WhatsApp, Instagram). */
export type GroupTabChannel = 'telegram_user' | 'telegram_bot' | 'whatsapp' | 'instagram';

const isTelegramMemberGroup = (contact: any) => {
  const peerType = String(contact?.telegram_peer_type || '');
  // Keep legacy rows with no stored peer type until the user refreshes them.
  return !peerType || TELEGRAM_MEMBER_GROUP_TYPES.has(peerType);
};
const isMemberGroup = (contact: any, channel: GroupTabChannel) => channel === 'whatsapp' || channel === 'instagram' || isTelegramMemberGroup(contact);

/** Channel name in the labels of this view. */
function channelName(channel: GroupTabChannel): string {
  return channel === 'whatsapp' ? 'WhatsApp' : channel === 'instagram' ? 'Instagram' : 'Telegram';
}

interface TgMember {
  id: string;
  name: string;
  username: string;
  phone: string;
  avatar: string;
  role: number;
  left: boolean;
}

/** Selection that does not need every row in memory: `all` = every row of `query`, minus `excluded`. */
interface Selection {
  all: boolean;
  query: string;
  excluded: Set<string>;
  /** Individually picked members (kept with their data: the page may be reloaded by a search). */
  picked: Map<string, TgMember>;
}
const emptySelection = (): Selection => ({ all: false, query: '', excluded: new Set(), picked: new Map() });

function normalisePageRow(row: any): TgMember {
  const id = String(row.member_id || row.memberId || row.id || '');
  const username = row.username || '';
  return {
    id,
    name: row.display_name || row.displayName || username || id,
    username,
    phone: row.phone || '',
    avatar: row.avatar || row.avatar_url || '',
    role: Number(row.role || 0),
    left: row.left_at != null && Number(row.left_at) > 0,
  };
}

/** Role label under the channel's convention: Telegram / WhatsApp 1 = creator, 2 = admin; Instagram 1 = admin. */
function roleLabel(role: number, channel?: GroupTabChannel) {
  if (channel === 'instagram') return { text: tr('Quản trị viên'), kind: 'admin' as const };
  const kind = groupRoleKind(role, 'telegram_user');
  if (kind === 'owner') return { text: tr('Trưởng nhóm'), kind };
  return { text: tr('Phó nhóm'), kind };
}

function Avatar({ src, name, size = 36 }: { src?: string; name: string; size?: number }) {
  const [err, setErr] = useState(false);
  const initials = (name || '?').charAt(0).toUpperCase();
  const avatarUrl = src ? toLocalMediaUrl(src) : '';
  if (avatarUrl && !err) {
    return (
      <img src={avatarUrl} alt={name} loading="lazy" style={{ width: rem(size), height: rem(size) }}
        className="rounded-full object-cover flex-shrink-0"
        onError={() => setErr(true)} />
    );
  }
  return (
    <div style={{ width: rem(size), height: rem(size), fontSize: rem(size * 0.38) }}
      className="rounded-full bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center text-white font-bold flex-shrink-0">
      {initials}
    </div>
  );
}

const RefreshIcon = (
  <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
    <polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-4.97"/>
  </svg>
);
const SpinIcon = (
  <svg className="animate-spin" width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
    <path d="M21 12a9 9 0 1 1-6.219-8.56"/>
  </svg>
);

/** One member row. Memoised: a page load or an avatar patch re-renders only rows whose props changed. */
const MemberRow = memo(function MemberRow({ member, selected, onToggle, channel }: {
  member: TgMember; selected: boolean; onToggle: (member: TgMember) => void; channel: GroupTabChannel;
}) {
  const rl = member.role > 0 ? roleLabel(member.role, channel) : null;
  return (
    <button onClick={() => onToggle(member)}
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 3.5rem' }}
      className={`w-full mb-1 px-3 py-2.5 flex gap-3 items-center text-left rounded-xl border transition-colors select-none
        ${selected ? 'bg-blue-500/15 border-blue-500/30' : 'border-transparent hover:bg-card/60'}`}>
      <span className={`w-4 h-4 rounded flex items-center justify-center flex-shrink-0 border transition-colors
        ${selected ? 'bg-blue-600 border-blue-600 text-white' : 'border-input bg-card'}`}>
        {selected && <svg width="0.625rem" height="0.625rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><polyline points="20 6 9 17 4 12"/></svg>}
      </span>
      <Avatar src={member.avatar} name={member.name} size={32} />
      <span className="min-w-0 flex-1">
        <span className="block text-xs truncate font-medium text-foreground">{member.name}</span>
        <span className="block text-10 text-muted-foreground mt-0.5 truncate">
          {[member.username ? '@' + member.username : member.id, member.phone].filter(Boolean).join(' · ')}
        </span>
      </span>
      {member.left && (
        <span className="text-10 font-medium px-2 py-0.5 rounded-full flex-shrink-0 border border-border text-muted-foreground">
          {tr('Đã rời')}
        </span>
      )}
      {rl && (
        <span className={`text-10 font-medium px-2 py-0.5 rounded-full flex-shrink-0 border
          ${rl.kind === 'owner' ? 'border-yellow-500/30 text-yellow-400' : 'border-blue-500/30 text-blue-400'}`}>
          {rl.text}
        </span>
      )}
    </button>
  );
});

const displayName = (member: TgMember) => member.name || member.username || member.id;

/** Telegram deliberately gets a compact CRM group view. The Zalo-only hidden
 * member scan has no Telegram API equivalent, so it does not leak here.
 * Members are read from the DB page by page, so a group of thousands stays fast. */
export default function TelegramGroupMembersTab({ channel }: { channel: GroupTabChannel }) {
  const name = channelName(channel);
  const activeAccountId = useAccountStore(s => s.activeAccountId);
  const setGroupCount = useCRMStore(s => s.setGroupCount);
  const showNotification = useAppStore(s => s.showNotification);
  const [groups, setGroups] = useState<any[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rows, setRows] = useState<TgMember[]>([]);
  const [total, setTotal] = useState(0);
  /** Member count of the whole group (total with an empty search). */
  const [groupTotal, setGroupTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshingGroups, setRefreshingGroups] = useState(false);
  /** Telegram refresh (network) in progress. */
  const [memberLoading, setMemberLoading] = useState(false);
  /** A DB page read in progress. */
  const [pageLoading, setPageLoading] = useState(false);
  const [remoteSearching, setRemoteSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [memberQuery, setMemberQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selection, setSelection] = useState<Selection>(emptySelection);
  const [resolving, setResolving] = useState(false);
  const [showCampaignPicker, setShowCampaignPicker] = useState(false);
  const [showCreateCampaign, setShowCreateCampaign] = useState(false);
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [pickedCampaignId, setPickedCampaignId] = useState<number | null>(null);
  const [addingToCampaign, setAddingToCampaign] = useState(false);
  const [addContacts, setAddContacts] = useState<any[] | null>(null);

  // ── A read from BOSS failed (employee: lost connection): keep the current data of the exact account / group, show "Thử lại" (Retry) ──
  const [groupsLoadFailed, setGroupsLoadFailed] = useState(false);
  const [membersLoadFailed, setMembersLoadFailed] = useState(false);
  const [campaignsLoadFailed, setCampaignsLoadFailed] = useState(false);
  const [campaignsLoading, setCampaignsLoading] = useState(false);
  /** Owner of the data on screen: group = `account:channel`, campaign = the account. */
  const groupsOwnerRef = useRef<string | null>(null);
  const campaignsOwnerRef = useRef<string | null>(null);
  // Only the latest read is written to state (another group selected / account changed / new search while waiting)
  const groupsSeqRef = useRef(0);
  const membersSeqRef = useRef(0);
  const campaignsSeqRef = useRef(0);
  const rowsRef = useRef<TgMember[]>(rows);
  rowsRef.current = rows;
  const totalRef = useRef(0);
  totalRef.current = total;
  const debouncedQueryRef = useRef('');
  debouncedQueryRef.current = debouncedQuery;
  const pageBusyRef = useRef(false);
  const lastLoadedQueryRef = useRef('');
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const loadGroups = useCallback(async () => {
    if (!activeAccountId) return;
    const owner = `${activeAccountId}:${channel}`;
    const seq = ++groupsSeqRef.current;
    setLoading(true);
    try {
      const res = await DataAccessor.getConversations(activeAccountId, 999, 0);
      if (seq !== groupsSeqRef.current) return; // a newer read exists
      if (isReadFailure(res)) {
        // Error → keep the list (and the selected group) of the exact account; drop it for another account
        if (readOutcome(true, groupsOwnerRef.current, owner) === 'clear') {
          groupsOwnerRef.current = owner;
          setGroups([]);
          setSelectedId(null);
          setRows([]);
          setSelection(emptySelection());
        }
        setGroupsLoadFailed(true);
        return;
      }
      const all = (res as any)?.items || [];
      const next = all.filter((c: any) => c.contact_type === 'group' && c.channel === channel && isMemberGroup(c, channel));
      groupsOwnerRef.current = owner;
      setGroups(next);
      setGroupCount(next.length);
      setGroupsLoadFailed(false);
      if (selectedId && !next.some((g: any) => g.contact_id === selectedId)) setSelectedId(null);
    } catch (err) {
      console.warn('[TelegramGroupMembersTab] loadGroups error:', err);
      if (seq === groupsSeqRef.current) setGroupsLoadFailed(true);
    } finally {
      if (seq === groupsSeqRef.current) setLoading(false);
    }
  }, [activeAccountId, channel, selectedId, setGroupCount]);

  // Account / channel changed: drop the previous account's group + members at once (so nothing is selected / acted on by mistake while loading)
  const viewOwner = `${activeAccountId || ''}:${channel}`;
  const viewOwnerRef = useRef(viewOwner);
  useEffect(() => {
    if (viewOwnerRef.current === viewOwner) return;
    viewOwnerRef.current = viewOwner;
    groupsSeqRef.current++; membersSeqRef.current++;
    pageBusyRef.current = false;
    groupsOwnerRef.current = null;
    setGroups([]); setSelectedId(null); setRows([]); setTotal(0); setGroupTotal(null); setSelection(emptySelection());
    setGroupsLoadFailed(false); setMembersLoadFailed(false);
  }, [viewOwner]);

  useEffect(() => { loadGroups(); }, [loadGroups]);

  /**
   * Resolve only a bounded batch of rows without avatars. This is intentionally
   * not a whole-account scan: Telegram photo downloads are costly and can make
   * the MTProto connection unstable on large accounts.
   */
  const refreshGroupsAndMissingAvatars = useCallback(async () => {
    if (!activeAccountId || refreshingGroups) return;
    if (channel !== 'telegram_user') {
      await loadGroups();
      return;
    }
    setRefreshingGroups(true);
    try {
      const res = await DataAccessor.getConversations(activeAccountId, 999, 0);
      if (isReadFailure(res)) {
        // Error → keep the list on screen (before, it was replaced with empty), do not scan avatars based on an empty list
        setGroupsLoadFailed(true);
        return;
      }
      const all = (res as any)?.items || [];
      const initialGroups = all.filter((contact: any) => contact.contact_type === 'group' && contact.channel === channel && isMemberGroup(contact, channel));
      const candidates = initialGroups.filter((group: any) =>
        !group.telegram_peer_type || (!group.avatar_url && !group.avatar)
      ).slice(0, 12);
      const excludedChannelIds = new Set<string>();
      const avatarByGroupId = new Map<string, string>();

      for (const group of candidates) {
        const infoRes = await (ipc.telegramUser as any)?.getGroupInfo({ accountId: activeAccountId, chatId: group.contact_id });
        if (!infoRes?.success) continue;
        if (infoRes.info?.peerType === 'channel') {
          excludedChannelIds.add(String(group.contact_id));
          continue;
        }
        if (infoRes.info?.avatarUrl) avatarByGroupId.set(String(group.contact_id), infoRes.info.avatarUrl);
      }

      const next = initialGroups.filter((group: any) => !excludedChannelIds.has(String(group.contact_id))).map((group: any) => ({
        ...group,
        avatar_url: avatarByGroupId.get(String(group.contact_id)) || group.avatar_url || '',
      }));
      groupsOwnerRef.current = `${activeAccountId}:${channel}`;
      setGroups(next);
      setGroupCount(next.length);
      setGroupsLoadFailed(false);
      if (selectedId && !next.some((group: any) => group.contact_id === selectedId)) {
        setSelectedId(null);
        setRows([]);
        setSelection(emptySelection());
      }
      const message = [
        avatarByGroupId.size ? tr('đã cập nhật {{count}} avatar', { count: avatarByGroupId.size }) : '',
        excludedChannelIds.size ? tr('đã loại {{count}} kênh tin tức', { count: excludedChannelIds.size }) : '',
      ].filter(Boolean).join(', ');
      if (message) showNotification(tr('{{name}} Nhóm: {{message}}', { name, message }), 'success');
    } finally { setRefreshingGroups(false); }
  }, [activeAccountId, channel, refreshingGroups, selectedId, setGroupCount, showNotification, loadGroups]);

  /** Read one page from the DB: `reset` = page 1 (replaces the list), otherwise append the next page. */
  const loadPage = useCallback(async (groupId: string, text: string, reset: boolean) => {
    // The bot has no member list; the other channels read it from the DB (WhatsApp / Instagram fill it as the chats sync)
    if (!activeAccountId || channel === 'telegram_bot') return;
    if (!reset && pageBusyRef.current) return;
    const seq = reset ? ++membersSeqRef.current : membersSeqRef.current;
    pageBusyRef.current = true;
    setPageLoading(true);
    try {
      const offset = reset ? 0 : rowsRef.current.length;
      let res: any;
      try {
        res = await DataAccessor.getGroupMembersPage({
          zaloId: activeAccountId, groupId, query: text, limit: PAGE_SIZE, offset, ownerRole: 1,
        });
      } catch (err: any) {
        res = { success: false, error: err?.message };
      }
      if (seq !== membersSeqRef.current) return; // another group / search was selected meanwhile
      if (isReadFailure(res)) { setMembersLoadFailed(true); return; }
      setMembersLoadFailed(false);
      const page = ((res?.members || []) as any[]).map(normalisePageRow).filter(member => member.id);
      const count = Number(res?.total) || 0;
      setTotal(count);
      if (!text) setGroupTotal(count);
      if (reset) {
        setRows(page);
      } else if (page.length) {
        setRows(previous => {
          const seen = new Set(previous.map(member => member.id));
          return [...previous, ...page.filter(member => !seen.has(member.id))];
        });
      }
    } finally {
      if (seq === membersSeqRef.current) { pageBusyRef.current = false; setPageLoading(false); }
    }
  }, [activeAccountId, channel]);

  /**
   * After a network refresh: re-read the range already loaded and replace it in place (same order, same search), so the
   * scroll position and the loaded pages stay. With a very long list only the total is updated and the first page is merged by id.
   */
  const reloadLoaded = useCallback(async (groupId: string, text: string) => {
    if (!activeAccountId) return;
    const seq = membersSeqRef.current;
    const count = rowsRef.current.length;
    if (count === 0) { await loadPage(groupId, text, true); return; }
    const merge = count > RELOAD_MERGE_MAX;
    const wanted = merge ? PAGE_SIZE : count;
    const fresh: TgMember[] = [];
    let totalCount = 0;
    try {
      while (fresh.length < wanted) {
        const limit = Math.min(RESOLVE_BATCH, wanted - fresh.length);
        const res: any = await DataAccessor.getGroupMembersPage({
          zaloId: activeAccountId, groupId, query: text, limit, offset: fresh.length, ownerRole: 1,
        });
        if (seq !== membersSeqRef.current) return;
        if (isReadFailure(res)) return; // keep what is on screen
        totalCount = Number(res?.total) || 0;
        const batch = ((res?.members || []) as any[]).map(normalisePageRow).filter(member => member.id);
        fresh.push(...batch);
        if (batch.length < limit) break;
      }
    } catch { return; }
    if (seq !== membersSeqRef.current) return;
    setTotal(totalCount);
    if (!text) setGroupTotal(totalCount);
    setRows(previous => {
      if (merge) {
        const byId = new Map(fresh.map(member => [member.id, member]));
        return previous.map(member => byId.get(member.id) || member);
      }
      // Pages appended while reading stay after the replaced range
      const seen = new Set(fresh.map(member => member.id));
      return [...fresh, ...previous.slice(count).filter(member => !seen.has(member.id))];
    });
  }, [activeAccountId, loadPage]);

  /** Telegram refresh (group info + the first 200 members). The service saves them into the DB, then page 1 is reloaded. */
  const refreshFromTelegram = useCallback(async (groupId: string) => {
    if (!activeAccountId || channel !== 'telegram_user') return;
    const seq = membersSeqRef.current;
    setMemberLoading(true);
    try {
      const [groupInfo, memberRes] = await Promise.all([
        (ipc.telegramUser as any)?.getGroupInfo({ accountId: activeAccountId, chatId: groupId }),
        (ipc.telegramUser as any)?.getGroupMembers({ accountId: activeAccountId, chatId: groupId, limit: 200 }),
      ]);
      if (seq !== membersSeqRef.current) return;
      if (groupInfo?.success && groupInfo.info?.avatarUrl) {
        setGroups(previous => previous.map(group => group.contact_id === groupId
          ? { ...group, avatar_url: groupInfo.info.avatarUrl }
          : group));
      }
      if (groupInfo?.success && groupInfo.info?.peerType === 'channel') {
        setGroups(previous => {
          const next = previous.filter(group => group.contact_id !== groupId);
          setGroupCount(next.length);
          return next;
        });
        setSelectedId(null);
        setRows([]);
        setMembersLoadFailed(false);
        showNotification(tr('Đây là kênh tin tức Telegram, không có danh sách thành viên để quản lý.'), 'info');
        return;
      }
      if (memberRes?.success) {
        await reloadLoaded(groupId, debouncedQueryRef.current);
      } else if (!rowsRef.current.length) {
        showNotification(memberRes?.error || tr('Không thể tải thành viên nhóm'), 'error');
      }
    } finally {
      if (seq === membersSeqRef.current) setMemberLoading(false);
    }
  }, [activeAccountId, channel, reloadLoaded, setGroupCount, showNotification]);

  const selectGroup = useCallback((groupId: string) => {
    membersSeqRef.current++;
    pageBusyRef.current = false;
    setSelectedId(groupId);
    setRows([]);
    setTotal(0);
    setGroupTotal(null);
    setMembersLoadFailed(false);
    setSelection(emptySelection());
    setMemberQuery('');
    setDebouncedQuery('');
    debouncedQueryRef.current = '';
    lastLoadedQueryRef.current = '';
    setMemberLoading(false);
    // DB page first (instant), then the network refresh in the background
    void loadPage(groupId, '', true).then(() => refreshFromTelegram(groupId));
  }, [loadPage, refreshFromTelegram]);

  // Search: debounced, matched in the DB (accent-insensitive). A new search drops an "all" selection (it was for the old text).
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(memberQuery.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [memberQuery]);

  useEffect(() => {
    // selectGroup already loaded page 1 for the empty query
    if (lastLoadedQueryRef.current === debouncedQuery) return;
    lastLoadedQueryRef.current = debouncedQuery;
    if (!selectedId) return;
    if (selectionRef.current.all) setSelection(emptySelection());
    let cancelled = false;
    void (async () => {
      await loadPage(selectedId, debouncedQuery, true);
      if (cancelled || !debouncedQuery || channel !== 'telegram_user' || !activeAccountId) return;
      // Nothing in the DB: ask Telegram once (large groups keep only part of the list), then reload page 1
      if (totalRef.current > 0) return;
      setRemoteSearching(true);
      try {
        const res = await (ipc.telegramUser as any)?.searchGroupMembers({ accountId: activeAccountId, chatId: selectedId, query: debouncedQuery });
        if (!cancelled && res?.success && Number(res.found) > 0) await loadPage(selectedId, debouncedQuery, true);
      } catch { /* best effort */ } finally {
        setRemoteSearching(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQuery]);

  // Next page when the sentinel near the end of the list scrolls into view
  const hasMore = rows.length < total;
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = scrollerRef.current;
    if (!sentinel || !root || !hasMore || !selectedId) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadPage(selectedId, debouncedQueryRef.current, false);
    }, { root, rootMargin: '0px 0px 400px 0px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, rows.length, selectedId, loadPage, pageLoading]);

  // Patch the loaded row as the Telegram main process finishes downloading each photo into the local cache.
  // Updates are collected by id and applied once per animation frame.
  useEffect(() => {
    const pending = new Map<string, string>();
    let frame = 0;
    const flush = () => {
      frame = 0;
      const updates = new Map(pending);
      pending.clear();
      setRows(previous => {
        let next: TgMember[] | null = null;
        for (let i = 0; i < previous.length; i++) {
          const avatar = updates.get(previous[i].id);
          if (!avatar) continue;
          if (!next) next = previous.slice();
          next[i] = { ...previous[i], avatar };
        }
        return next || previous;
      });
    };
    const off = ipc.on('event:groupMemberAvatar', (data: any) => {
      if (data?.zaloId !== activeAccountId || String(data?.groupId) !== String(selectedId) || !data?.avatar) return;
      pending.set(String(data.memberId), data.avatar);
      if (!frame) frame = requestAnimationFrame(flush);
    });
    return () => { off?.(); if (frame) cancelAnimationFrame(frame); };
  }, [activeAccountId, selectedId]);

  const toggleMember = useCallback((member: TgMember) => setSelection(previous => {
    if (previous.all) {
      const excluded = new Set(previous.excluded);
      excluded.has(member.id) ? excluded.delete(member.id) : excluded.add(member.id);
      return { ...previous, excluded };
    }
    const picked = new Map(previous.picked);
    picked.has(member.id) ? picked.delete(member.id) : picked.set(member.id, member);
    return { ...previous, picked };
  }), []);

  const selectedCount = selection.all ? Math.max(0, total - selection.excluded.size) : selection.picked.size;
  const allSelected = selection.all && selection.excluded.size === 0;
  const toggleAll = () => setSelection(allSelected
    ? emptySelection()
    : { all: true, query: debouncedQuery, excluded: new Set(), picked: new Map() });

  /** Turn the selection into members. With "all" the ids are read from the DB in batches of 500. */
  const resolveSelected = useCallback(async (): Promise<TgMember[]> => {
    const current = selectionRef.current;
    if (!current.all) return Array.from(current.picked.values());
    if (!activeAccountId || !selectedId) return [];
    const out: TgMember[] = [];
    for (let offset = 0; ; offset += RESOLVE_BATCH) {
      const res: any = await DataAccessor.getGroupMembersPage({
        zaloId: activeAccountId, groupId: selectedId, query: current.query, limit: RESOLVE_BATCH, offset, ownerRole: 1,
      });
      if (isReadFailure(res)) throw new Error(res?.error || tr('Không thể tải thành viên nhóm'));
      const batch = ((res?.members || []) as any[]).map(normalisePageRow).filter(member => member.id);
      for (const member of batch) if (!current.excluded.has(member.id)) out.push(member);
      if (batch.length < RESOLVE_BATCH || offset + RESOLVE_BATCH >= (Number(res?.total) || 0)) break;
    }
    return out;
  }, [activeAccountId, selectedId]);

  // Campaigns for the picker window: error → keep the list of the exact account + show the error; another account's list is dropped
  const loadPickerCampaigns = useCallback(async (): Promise<boolean> => {
    if (!activeAccountId) return false;
    const accountId = activeAccountId;
    const seq = ++campaignsSeqRef.current;
    setCampaignsLoading(true);
    let res: any;
    try {
      res = await DataAccessor.getCRMCampaigns({ zaloId: accountId });
    } catch (err: any) {
      res = { success: false, error: err?.message };
    }
    if (seq !== campaignsSeqRef.current) return false;
    setCampaignsLoading(false);
    if (res?.success) {
      campaignsOwnerRef.current = accountId;
      setCampaigns((res.campaigns || []).filter((campaign: any) => campaign.status !== 'done' && campaign.channel === channel));
      setCampaignsLoadFailed(false);
      return true;
    }
    if (isReadFailure(res)) {
      if (readOutcome(true, campaignsOwnerRef.current, accountId) === 'clear') {
        campaignsOwnerRef.current = accountId;
        setCampaigns([]);
      }
      setCampaignsLoadFailed(true);
    }
    return false;
  }, [activeAccountId, channel]);

  const openCampaignPicker = useCallback(async () => {
    if (!activeAccountId || selectedCount === 0) return;
    await loadPickerCampaigns();
    setPickedCampaignId(null);
    setShowCampaignPicker(true);
  }, [activeAccountId, selectedCount, loadPickerCampaigns]);

  const handleAddToCampaign = useCallback(async () => {
    if (!activeAccountId || !pickedCampaignId || selectedCount === 0) return;
    setAddingToCampaign(true);
    try {
      const members = await resolveSelected();
      const contacts = members.map(member => ({ contactId: member.id, displayName: displayName(member), avatar: member.avatar || '' }));
      const res = await DataAccessor.addCampaignContacts({ zaloId: activeAccountId, campaignId: pickedCampaignId, contacts });
      if (res?.success === false) throw new Error(res.error || tr('Không thể thêm vào chiến dịch'));
      showNotification(tr('Đã thêm {{count}} thành viên vào chiến dịch', { count: contacts.length }), 'success');
      setShowCampaignPicker(false);
      setSelection(emptySelection());
    } catch (err: any) {
      showNotification(err?.message || tr('Không thể thêm vào chiến dịch'), 'error');
    } finally { setAddingToCampaign(false); }
  }, [activeAccountId, pickedCampaignId, selectedCount, resolveSelected, showNotification]);

  const openAddToContacts = useCallback(async () => {
    if (selectedCount === 0 || resolving) return;
    setResolving(true);
    try {
      const members = await resolveSelected();
      setAddContacts(members.map(member => ({ contactId: member.id, displayName: displayName(member), avatar: member.avatar || '', phone: member.phone || '' })));
    } catch (err: any) {
      showNotification(err?.message || tr('Không thể tải thành viên nhóm'), 'error');
    } finally { setResolving(false); }
  }, [selectedCount, resolving, resolveSelected, showNotification]);

  const handleCreateCampaign = useCallback(async (data: any) => {
    if (!activeAccountId) return;
    const res = await DataAccessor.saveCRMCampaign({ zaloId: activeAccountId, campaign: { ...data, channel } });
    if (res?.success === false) throw new Error(res.error || tr('Không thể tạo chiến dịch'));
    if (await loadPickerCampaigns() && res?.id) setPickedCampaignId(res.id);
  }, [activeAccountId, channel, loadPickerCampaigns]);

  // ── Employee mode: BOSS connection restored → reload the group list; members / campaigns only if they failed last time
  // (the DB page read does not call Telegram).
  useEmployeeResync(() => Promise.allSettled([
    loadGroups(),
    selectedId && membersLoadFailed ? loadPage(selectedId, debouncedQuery, true) : Promise.resolve(),
    showCampaignPicker && campaignsLoadFailed ? loadPickerCampaigns() : Promise.resolve(false),
  ]));

  const visibleGroups = groups.filter(g => (g.display_name || g.contact_id).toLowerCase().includes(query.toLowerCase()));
  const selectedGroup = groups.find(g => g.contact_id === selectedId);
  const headerCount = groupTotal ?? total;
  const rowSelected = (id: string) => selection.all ? !selection.excluded.has(id) : selection.picked.has(id);
  const listBusy = pageLoading || remoteSearching;

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden">
      {/* ── Left: Groups ──────────────────────────────────────────────────── */}
      <aside className="w-80 flex-shrink-0 border-r border-border flex flex-col bg-card">
        <div className="px-4 pt-4 pb-3 border-b border-border flex items-start gap-2 flex-shrink-0">
          <div className="flex-1 min-w-0">
            <h3 className="text-sm font-semibold text-foreground">{tr('Danh sách nhóm')}</h3>
            <p className="text-11 text-muted-foreground mt-0.5">
              {groups.length > 0 ? tr('{{count}} nhóm {{name}} đã đồng bộ', { count: groups.length, name }) : tr('Nhóm {{name}} đã đồng bộ', { name })}
            </p>
          </div>
          <button onClick={refreshGroupsAndMissingAvatars} disabled={loading || refreshingGroups}
            title={tr('Tải lại nhóm và avatar còn thiếu')}
            className="flex items-center justify-center w-8 h-8 rounded-lg border border-input text-foreground/80 hover:text-foreground hover:border-border-strong hover:bg-card disabled:opacity-50 transition-colors flex-shrink-0 press-sm">
            {loading || refreshingGroups ? SpinIcon : RefreshIcon}
          </button>
        </div>

        <div className="px-3 py-2.5 border-b border-border/60 flex-shrink-0">
          <div className="relative">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/>
            </svg>
            <Input controlSize="sm" value={query} onChange={e => setQuery(e.target.value)} placeholder={tr('Tìm nhóm {{name}}...', { name })}
              className="w-full pl-8 pr-3" />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2 py-2 space-y-1">
          {groupsLoadFailed && groups.length > 0 && (
            <LoadFailedNotice className="justify-start px-1" text={tr('Không tải được danh sách nhóm mới nhất')}
              onRetry={loadGroups} busy={loading || refreshingGroups} />
          )}
          {visibleGroups.map(g => {
            const active = selectedId === g.contact_id;
            return (
              <button key={g.contact_id} onClick={() => selectGroup(g.contact_id)}
                className={`w-full text-left px-2.5 py-2 rounded-xl flex items-center gap-2.5 transition-colors border
                  ${active ? 'bg-blue-500/15 border-blue-500/40' : 'border-transparent hover:bg-card/70'}`}>
                <Avatar src={g.avatar_url || g.avatar} name={g.display_name || g.contact_id} size={34} />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs truncate font-medium text-foreground">
                    {g.display_name || g.contact_id}
                  </span>
                  <span className="block text-10 text-muted-foreground mt-0.5 truncate">
                    {g.telegram_peer_type === 'forum' ? tr('Diễn đàn')
                      : g.telegram_peer_type === 'supergroup' ? tr('Siêu nhóm')
                      : g.telegram_peer_type === 'basic_group' ? tr('Nhóm')
                      : channel === 'telegram_user' || channel === 'telegram_bot' ? tr('Nhóm Telegram') : tr('Nhóm')}
                  </span>
                </span>
              </button>
            );
          })}
          {!loading && visibleGroups.length === 0 && (groupsLoadFailed && groups.length === 0 ? (
            <LoadFailedNotice className="p-5" text={tr('Không tải được danh sách nhóm')} onRetry={loadGroups} busy={refreshingGroups} />
          ) : (
            <p className="p-5 text-center text-xs text-muted-foreground leading-relaxed">
              {tr('Chưa có nhóm {{name}} đã đồng bộ.', { name })}
            </p>
          ))}
        </div>
      </aside>

      {/* ── Right: Members ────────────────────────────────────────────────── */}
      <section className="flex-1 min-w-0 flex flex-col">
        {!selectedId ? (
          <div className="m-auto text-center text-muted-foreground">
            <p className="text-sm">{tr('Chọn một nhóm để xem CRM nhóm')}</p>
            <p className="text-xs mt-1">{tr('Chỉ hiển thị nhóm đã có trong dữ liệu {{name}}.', { name })}</p>
          </div>
        ) : channel === 'telegram_bot' ? (
          <div className="m-auto text-center text-muted-foreground max-w-sm">
            <p className="text-sm">{tr('Telegram Bot không có danh sách thành viên đầy đủ.')}</p>
            <p className="text-xs mt-1">{tr('Bot API chỉ cho phép campaign tới chat mà bot đã nhận được hoặc nhóm bot đang tham gia.')}</p>
          </div>
        ) : (
          <>
            {/* Members header */}
            <div className="px-5 py-3.5 border-b border-border flex items-center gap-3 flex-shrink-0">
              <Avatar
                src={selectedGroup?.avatar_url || selectedGroup?.avatar}
                name={selectedGroup?.display_name || selectedId}
                size={38}
              />
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-foreground truncate">
                  {selectedGroup?.display_name || selectedId}
                </h3>
                <p className="text-11 text-muted-foreground mt-0.5">
                  {headerCount > 0 ? tr('{{count}} thành viên', { count: headerCount }) : tr('Chưa có dữ liệu thành viên')}
                </p>
              </div>
              <Button variant="outline" size="sm" className="flex-shrink-0" onClick={() => (channel === 'whatsapp' || channel === 'instagram' ? void loadPage(selectedId, memberQuery.trim(), true) : refreshFromTelegram(selectedId))}
                loading={memberLoading} title={tr('Tải lại thành viên')}
                leftIcon={<svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-4.97"/></svg>}>
                {memberLoading ? tr('Đang tải...') : tr('Tải lại')}
              </Button>
            </div>

            {/* Toolbar */}
            <div className="px-5 py-2.5 border-b border-border/60 flex items-center gap-2.5 flex-shrink-0">
              <div className="relative flex-1 min-w-0">
                <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/>
                </svg>
                <Input controlSize="sm" value={memberQuery} onChange={event => setMemberQuery(event.target.value)} placeholder={tr('Tìm thành viên...')}
                  className="w-full pl-8 pr-3" />
              </div>
              {total > 0 && (
                <Button variant={allSelected ? 'secondary' : 'outline'} size="sm" className="flex-shrink-0" onClick={toggleAll}
                  leftIcon={allSelected
                    ? <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="20 6 9 17 4 12"/></svg>
                    : <svg className="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><rect x="3" y="3" width="18" height="18" rx="2"/><polyline points="9 11 12 14 22 4"/></svg>}>
                  {allSelected ? tr('Bỏ chọn') : trx('Tất cả ({{count}})', { count: total })}
                </Button>
              )}
            </div>

            {/* Members list */}
            <div ref={scrollerRef} className="flex-1 overflow-y-auto px-3 py-2">
              {membersLoadFailed && rows.length > 0 && !listBusy && (
                <LoadFailedNotice className="justify-start px-2" text={tr('Không tải được thành viên đã lưu — danh sách có thể thiếu')}
                  onRetry={() => loadPage(selectedId, debouncedQuery, true)} />
              )}
              {listBusy && rows.length === 0 ? (
                <p className="p-5 text-xs text-muted-foreground">{tr('Đang tải thành viên…')}</p>
              ) : rows.length === 0 && membersLoadFailed ? (
                <LoadFailedNotice className="p-5" text={tr('Không tải được danh sách thành viên')} onRetry={() => loadPage(selectedId, debouncedQuery, true)} />
              ) : rows.length === 0 ? (
                <p className="p-5 text-center text-xs text-muted-foreground">
                  {memberLoading ? tr('Đang tải thành viên…') : tr('Không tìm thấy thành viên.')}
                </p>
              ) : (
                <div>
                  {rows.map(member => (
                    <MemberRow key={member.id} member={member} selected={rowSelected(member.id)} onToggle={toggleMember} channel={channel} />
                  ))}
                </div>
              )}
              {hasMore && (
                <div ref={sentinelRef} className="px-3 py-3 text-center text-11 text-muted-foreground">
                  {pageLoading ? tr('Đang tải thêm…') : ''}
                </div>
              )}
            </div>

            {/* ── Bottom action bar ───────────────────────────────────────── */}
            <div className="border-t border-input px-5 py-3 flex flex-wrap items-center gap-3 bg-card/95 backdrop-blur flex-shrink-0">
              <span className="text-xs text-muted-foreground flex-1 min-w-0">
                {selectedCount ? (
                  <>{trx('Đã chọn <0>{{count}}</0> thành viên', { 0: <span className="text-blue-400 font-medium" />, count: selectedCount })}</>
                ) : tr('Chọn thành viên để thao tác')}
              </span>
              <button onClick={openCampaignPicker} disabled={!selectedCount}
                className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors ${
                  selectedCount
                    ? 'bg-blue-600 hover:bg-blue-700 text-white'
                    : 'bg-muted text-subtle-foreground cursor-not-allowed'
                } press`}>
                <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>
                {tr('Thêm vào chiến dịch')}
              </button>
              <button onClick={openAddToContacts} disabled={!selectedCount || resolving}
                className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors ${
                  selectedCount
                    ? 'bg-green-600 hover:bg-green-700 text-white'
                    : 'bg-muted text-subtle-foreground cursor-not-allowed'
                } press`}>
                {resolving ? SpinIcon : <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><path d="M20 8v6M23 11h-6"/></svg>}
                {tr('Thêm vào liên hệ')}
              </button>
            </div>
          </>
        )}
      </section>
      {showCampaignPicker && !showCreateCampaign && (
        <Dialog open onOpenChange={open => { if (!open) setShowCampaignPicker(false); }} size="sm" className="w-80 p-5">
            <div className="mb-3 flex items-center justify-between"><h3 className="text-sm font-semibold text-foreground">{tr('Thêm vào chiến dịch')}</h3><button onClick={() => setShowCreateCampaign(true)} className="text-xs text-blue-400 hover:text-blue-300">{tr('+ Tạo mới')}</button></div>
            <p className="mb-3 text-xs text-muted-foreground">{tr('Chỉ hiển thị chiến dịch {{name}} của tài khoản này.', { name })}</p>
            {campaignsLoadFailed && campaigns.length > 0 && (
              <LoadFailedNotice className="justify-start px-0 pt-0" text={tr('Không tải được danh sách chiến dịch mới nhất')}
                onRetry={loadPickerCampaigns} busy={campaignsLoading} />
            )}
            <div className="mb-4 max-h-52 space-y-1 overflow-y-auto">{campaigns.length ? campaigns.map(campaign => <button key={campaign.id} onClick={() => setPickedCampaignId(campaign.id)} className={`w-full rounded-lg border px-3 py-2 text-left text-xs ${pickedCampaignId === campaign.id ? 'border-blue-500 bg-blue-500/15 text-foreground' : 'border-input text-foreground/80 hover:border-border-strong'}`}>{campaign.name}</button>) : campaignsLoadFailed ? <LoadFailedNotice className="py-4" text={tr('Không tải được danh sách chiến dịch')} onRetry={loadPickerCampaigns} busy={campaignsLoading} /> : <p className="py-4 text-center text-xs text-muted-foreground">{tr('Chưa có chiến dịch {{name}}.', { name })}</p>}</div>
            <div className="flex gap-2"><Button variant="secondary" onClick={() => setShowCampaignPicker(false)} className="flex-1">{tr('Huỷ')}</Button><Button onClick={handleAddToCampaign} disabled={!pickedCampaignId || addingToCampaign} className="flex-1">{addingToCampaign ? tr('Đang thêm…') : tr('Thêm')}</Button></div>
        </Dialog>
      )}
      {showCreateCampaign && <CampaignCreateModal channel={channel} onClose={() => setShowCreateCampaign(false)} onSave={handleCreateCampaign} />}
      {addContacts && <AddToContactsModal
        contacts={addContacts}
        onClose={() => setAddContacts(null)}
        onDone={() => { setAddContacts(null); setSelection(emptySelection()); }}
      />}
    </div>
  );
}
