import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useChatStore } from '@/store/chat/chatStore';
import { useShallow } from 'zustand/react/shallow';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore, CachedGroupInfo, GroupMember } from '@/store/app/appStore';
import DataAccessor, { isReadFailure, readFailureMessage } from '@/lib/data/DataAccessor';
import { useEmployeeResync } from '@/hooks/accounts/useEmployeeResync';
import { LOCAL_PIN_CHANGED_EVENT } from '@/lib/chat/realtime/relayUiEvents';
import ipc, { buildZaloAuth } from '@/lib/ipc';
import { AddMemberToGroupModal } from './GroupModals';
import ForumTopicsPanel from '../telegram/forum/ForumTopicsPanel';
import { UserProfilePopup } from '../../common/profile/UserProfilePopup';
import { showConfirm } from '../../common/ConfirmDialog';
import { extractApiError } from '@/lib/app/apiError';
import GroupAvatar from '../../common/avatars/GroupAvatar';
import MediaSection, { MediaDetailPanel, MediaTab } from '../info/MediaSection';
import { GroupActionSection } from '../info/ConversationActions';
import { syncZaloGroups, MemberPlaceholder } from '@/lib/zalo/zaloGroupUtils';
import { getCapability, type Channel, type ChannelCapability } from '../../../../configs/channels/channelConfig';
import { CHANNEL, isZalo as isZaloCh, isTelegram as isTelegramCh, isFacebook as isFacebookCh, isWhatsApp as isWhatsAppCh, isInstagram as isInstagramCh, isNonZalo } from '@/lib/channels/channelHelper';
import WaGroupManagePanel from '../whatsapp/WaGroupManagePanel';
import IgGroupManagePanel from '../instagram/IgGroupManagePanel';
import { syncIgMute, syncIgUnmute } from '../instagram/igChatState';
import { syncWaMute, syncWaUnmute } from '../whatsapp/waChatState';
import { syncFacebookMute } from '@/lib/chat/facebook/facebookThreadSync';
import { Spinner } from '@/components/common/PageLoading';
import * as channelIpc from '@/lib/channels/channelIpc';
import { getAdapter } from '@/lib/channels/adapters/registry';
import TelegramManagePanel from '../telegram/manage/TelegramManagePanel';
import { TelegramMemberMenu, useTelegramMemberActions } from '../telegram/manage/TelegramMemberMenu';
import { useTelegramManage } from '@/hooks/telegram/useTelegramManage';
import ZaloAutoDeleteSection from '../zalo/ZaloAutoDeleteSection';
import { useGroupMemberSync } from '@/hooks/chat/useGroupMemberSync';
import { useHiddenScanConsent } from '@/lib/crm/hiddenScanConsent';
import { ArrowDownIcon, ArrowUpIcon, BellIcon, BellOffIcon, CloseIcon, PushPinIcon, SettingsIcon, TrashIcon, UserIcon, UsersIcon } from '@/components/common/icons';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import {
  GROUP_MEMBERS_PAGE_SIZE, MEMBERS_SYNC_SPINNER_MAX_MS, appendMemberPage, groupMembersApiSyncedAt, joinGroupMembersApiSync,
  markGroupMembersApiSynced, markGroupMembersSessionSynced, memberFromRow, shouldSyncGroupMembers,
  mergeGroupMembers, withLiveMemberInfo,
} from '@/lib/chat/members/groupMembersPanel';
import { groupAdminRole, groupOwnerRole, groupRoleKind, groupRoleLabel, myGroupRoleKind } from '../../../../shared/chat/groupMemberRoles';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import { PendingMembersSection, PendingPanel, fetchPendingMembers } from './GroupPendingMembers';
import { tr, trc } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { scalePx } from '@/lib/app/uiScale';
import {
  Button, Dialog, DialogBody, DialogClose, DialogFooter, DialogHeader, DialogTitle, Input, Switch,
} from '@/components/ui';


/** 'telegramRequests' = the management screen, straight at the people waiting to join. */
type PanelView = 'info' | 'members' | 'manage' | 'media' | 'pending' | 'topics' | 'telegramRequests';

/** Settings of a Telegram group for this panel: read once the group stays open, again after five minutes; people asking to join arrive live. */
const TELEGRAM_MANAGE_READ = { maxAgeMs: 5 * 60_000, delayMs: 800 };

function formatTelegramMemberStatus(member: GroupMember): string {
  if (member.statusText === 'Đang online') return member.statusText;
  if (member.lastSeenAt) {
    const elapsed = Math.max(0, Math.floor(Date.now() / 1000) - member.lastSeenAt);
    if (elapsed < 60) return tr('Vừa hoạt động');
    if (elapsed < 3600) return tr('Hoạt động {{v1}} phút trước', { v1: Math.floor(elapsed / 60) });
    if (elapsed < 86400) return tr('Hoạt động {{v1}} giờ trước', { v1: Math.floor(elapsed / 3600) });
    return tr('Hoạt động {{v1}} ngày trước', { v1: Math.floor(elapsed / 86400) });
  }
  return member.statusText || '';
}

/**
 * Pinned in app, per account: the last successful read (module-level, kept across opening and closing the panel). A failed read
 * (employee mode: Boss connection lost) reuses this set instead of treating the conversation as "not pinned".
 */
const lastLocalPins = new Map<string, Set<string>>();

/**
 * Group members from DB into the cache (only when the cache is still empty, e.g. a load that failed when the conversation opened because the connection was lost).
 * On a failed read → keep the cache as it is (do not replace it with empty).
 */
async function loadGroupMembersFromDB(accountId: string, groupId: string): Promise<void> {
  const res: any = await DataAccessor.getGroupMembers({ zaloId: accountId, groupId });
  if (isReadFailure(res)) {
    console.warn('[GroupInfoPanel] Không tải được thành viên nhóm:', readFailureMessage(res));
    return;
  }
  const rows: any[] = (res?.members ?? []).filter((m: any) => String(m?.member_id ?? '').trim());
  if (!rows.length) return;
  const app = useAppStore.getState();
  const current = app.groupInfoCache?.[accountId]?.[groupId];
  if (current?.members?.length) return; // already set by another source (ChatWindow / manual refresh) while waiting
  const contact = useChatStore.getState().contacts[accountId]?.find(c => c.contact_id === groupId);
  const members: GroupMember[] = rows.map((m: any) => ({
    userId: String(m.member_id).trim(),
    displayName: m.display_name || '',
    avatar: m.avatar || '',
    role: m.role ?? 0,
  }));
  app.setGroupInfo(accountId, groupId, {
    ...current,
    groupId,
    name: current?.name || contact?.display_name || groupId,
    avatar: current?.avatar || contact?.avatar_url || '',
    memberCount: Math.max(Number(current?.memberCount || 0), members.length),
    members,
    creatorId: current?.creatorId || '',
    adminIds: current?.adminIds || [],
    fetchedAt: Date.now(),
  });
}

/** Group owner / deputy (Telegram: creator / admin). Role is read per channel (shared/chat/groupMemberRoles). */
const canManageGroup = (groupInfo: CachedGroupInfo | null, myId: string | null, channel?: string | null) =>
  myGroupRoleKind(groupInfo, myId, channel) !== 'member';

function muteUntilToDuration(until: number): number | string {
  if (until === 0) return -1;
  const remainSec = Math.round((until - Date.now()) / 1000);
  if (Math.abs(remainSec - 3600) <= 300) return 3600;
  if (Math.abs(remainSec - 14400) <= 300) return 14400;
  const t = new Date(until);
  if (t.getHours() === 8 && t.getMinutes() === 0) return 'until8AM';
  return remainSec > 0 ? remainSec : -1;
}

const MUTE_OPTIONS = [
  { label: tr('Trong 1 giờ'),              until: () => Date.now() + 60 * 60 * 1000 },
  { label: tr('Trong 4 giờ'),              until: () => Date.now() + 4 * 60 * 60 * 1000 },
  { label: tr('Cho đến 8:00 AM'),          until: () => { const d = new Date(); d.setDate(d.getDate() + (d.getHours() >= 8 ? 1 : 0)); d.setHours(8,0,0,0); return d.getTime(); } },
  { label: tr('Cho đến khi được mở lại'),  until: () => 0 },
];

export default function GroupInfoPanel() {
  const { activeThreadId, contacts } = useChatStore(useShallow(s => ({
    activeThreadId: s.activeThreadId, contacts: s.contacts,
  })));
  const { activeAccountId, getActiveAccount } = useAccountStore(useShallow(s => ({
    activeAccountId: s.activeAccountId, getActiveAccount: s.getActiveAccount, accounts: s.accounts,
  })));
  const { showNotification, setGroupInfo, setMuted, clearMuted, isMuted: isMutedFn, toggleConversationInfo } = useAppStore(useShallow(s => ({
    showNotification: s.showNotification, setGroupInfo: s.setGroupInfo, setMuted: s.setMuted,
    clearMuted: s.clearMuted, isMuted: s.isMuted, toggleConversationInfo: s.toggleConversationInfo,
    mutedThreads: s.mutedThreads,
  })));

  const [panelView, setPanelView] = useState<PanelView>('info');
  const [mediaTab, setMediaTab] = useState<MediaTab>('image');
  const [groupInfo, setLocalGroupInfo] = useState<CachedGroupInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [isPinned, setIsPinned] = useState(false);
  const [isLocalPinned, setIsLocalPinned] = useState(false);
  const [muteDropdownOpen, setMuteDropdownOpen] = useState(false);
  const [muteDropdownPos, setMuteDropdownPos] = useState<{ top: number; left: number } | null>(null);
  const [userProfilePopup, setUserProfilePopup] = useState<{ userId: string; x: number; y: number } | null>(null);
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [showRenameDialog, setShowRenameDialog] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);
  const muteRef = useRef<HTMLDivElement>(null);

  const contactList = activeAccountId ? (contacts[activeAccountId] || []) : [];
  const contact = contactList.find(c => c.contact_id === activeThreadId);
  const displayName = contact?.display_name || activeThreadId || '';
  const avatarUrl = contact?.avatar_url || '';

  // Channel capability
  const channelCap = getCapability((contact?.channel || CHANNEL.ZALO) as Channel);
  // Telegram channel (broadcast): "subscriber" instead of "member", "channel" instead of "group"
  const isTelegramChannel = isTelegramCh(channelCap.id)
    && ((contact as any)?.telegram_peer_type === 'channel' || (groupInfo as any)?.peerType === 'channel');
  const chatNoun = isTelegramChannel ? tr('kênh') : tr('nhóm');
  // One translated phrase per count, so languages with plurals ("1 member" / "3 members") read right
  const memberCountLabel = (count: number) => (isTelegramChannel
    ? tr('{{count}} người theo dõi', { count })
    : tr('{{count}} thành viên', { count }));

  const getAuth = () => {
    const acc = getActiveAccount();
    if (!acc) return null;
    return buildZaloAuth(acc, activeAccountId);
  };


  // Load pin status on thread change - only for Zalo (server-side pin sync)
  useEffect(() => {
    if (!activeThreadId || !channelCap.supportsPinConversation || channelCap.id !== CHANNEL.ZALO) return;
    setIsPinned(false);
    const auth = getAuth();
    if (!auth) return;
    ipc.zalo?.getPinConversations(auth).then((res: any) => {
      const convIds: string[] = res?.response?.conversations || [];
      setIsPinned(convIds.some((id: string) => id.replace(/^[ug]/, '') === activeThreadId));
    }).catch(() => {});
  }, [activeThreadId, channelCap.supportsPinConversation]);

  // Load local pin status: for FB and other channels without the Zalo pin API.
  // A failed read (employee mode: Boss connection lost) ≠ "not pinned": keep the pin flag currently shown for this conversation,
  // from the last successful read for the account (lastLocalPins).
  const localPinOwnerRef = useRef('');
  const reloadLocalPin = useCallback(async () => {
    if (!activeAccountId || !activeThreadId) return;
    const accountId = activeAccountId;
    const threadId = activeThreadId;
    const owner = `${accountId}:${threadId}`;
    const res: any = await DataAccessor.getLocalPinnedConversations({ zaloId: accountId }).catch(() => null);
    const current = useAccountStore.getState().activeAccountId === accountId && useChatStore.getState().activeThreadId === threadId;
    if (!current) return; // conversation changed while waiting
    if (!res || isReadFailure(res)) {
      if (res) console.warn('[GroupInfoPanel] Không tải được trạng thái ghim:', readFailureMessage(res));
      if (localPinOwnerRef.current === owner) return; // keep the pin flag currently shown for this conversation
      const known = lastLocalPins.get(accountId);
      localPinOwnerRef.current = known ? owner : '';
      setIsLocalPinned(known ? known.has(threadId) : false);
      return;
    }
    const pinned = new Set<string>((res?.threadIds || []).map((id: any) => String(id)));
    lastLocalPins.set(accountId, pinned);
    localPinOwnerRef.current = owner;
    setIsLocalPinned(pinned.has(threadId));
  }, [activeAccountId, activeThreadId]);

  useEffect(() => {
    void reloadLocalPin();
  }, [reloadLocalPin]);

  // Pin in app changed elsewhere (Boss / another employee / ConversationList: relay db:pinnedConversationChanged →
  // 'local-pin-changed' with threadId + isPinned): update the account memory and the open conversation's flag
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail?.zaloId || !detail.threadId || typeof detail.isPinned !== 'boolean') return;
      const accountId = String(detail.zaloId);
      const threadId = String(detail.threadId);
      const known = lastLocalPins.get(accountId);
      if (known) { if (detail.isPinned) known.add(threadId); else known.delete(threadId); }
      if (accountId === activeAccountId && threadId === activeThreadId) {
        localPinOwnerRef.current = `${accountId}:${threadId}`;
        setIsLocalPinned(detail.isPinned);
      }
    };
    window.addEventListener(LOCAL_PIN_CHANGED_EVENT, handler);
    return () => window.removeEventListener(LOCAL_PIN_CHANGED_EVENT, handler);
  }, [activeAccountId, activeThreadId]);

  // Employee mode: Boss connection restored → reload pin flags; group members from DB if the cache is still empty (a load when the conversation opened
  // failed). Does not call the Zalo API (fetchGroupInfo still runs only on manual refresh).
  useEmployeeResync(() => {
    const accountId = useAccountStore.getState().activeAccountId;
    const threadId = useChatStore.getState().activeThreadId;
    if (!accountId || !threadId) return;
    const tasks: Promise<unknown>[] = [reloadLocalPin()];
    if (!useAppStore.getState().groupInfoCache?.[accountId]?.[threadId]?.members?.length) {
      tasks.push(loadGroupMembersFromDB(accountId, threadId));
    }
    return Promise.allSettled(tasks);
  });


  // Close mute dropdown on outside click
  useEffect(() => {
    if (!muteDropdownOpen) return;
    const handler = (e: MouseEvent) => {
      if (muteRef.current && !muteRef.current.contains(e.target as Node)) setMuteDropdownOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [muteDropdownOpen]);

  const isMuted = activeAccountId && activeThreadId ? isMutedFn(activeAccountId, activeThreadId) : false;

  const handleTogglePin = async () => {
    if (!channelCap.supportsPinConversation || channelCap.id !== CHANNEL.ZALO) return;
    const auth = getAuth();
    if (!auth || !activeThreadId) return;
    try {
      await ipc.zalo?.setPinConversation({
        auth,
        conversations: [{ threadId: activeThreadId, type: 1 }],
        isPin: !isPinned,
      });
      setIsPinned(!isPinned);
      showNotification(isPinned ? tr('Đã bỏ ghim hội thoại') : tr('Đã ghim hội thoại'), 'success');
    } catch (e: any) {
      showNotification(extractApiError(e, tr('Ghim hội thoại thất bại')), 'error');
    }
  };

  const handleToggleLocalPin = async () => {
    if (!activeAccountId || !activeThreadId) return;
    const newVal = !isLocalPinned;
    try {
      const pinRes: any = await DataAccessor.setLocalPinnedConversation({ zaloId: activeAccountId, threadId: activeThreadId, isPinned: newVal });
      // Employee: Boss refuses or connection lost, returns success:false (does not throw)
      if (pinRes?.success === false) throw new Error(pinRes.error || tr('Không thể ghim hội thoại'));
      setIsLocalPinned(newVal);
      localPinOwnerRef.current = `${activeAccountId}:${activeThreadId}`;
      const known = lastLocalPins.get(activeAccountId);
      if (known) { if (newVal) known.add(activeThreadId); else known.delete(activeThreadId); }
      showNotification(newVal ? tr('Đã ghim trong app') : tr('Đã bỏ ghim khỏi app'), 'success');
    } catch (e: any) {
      showNotification(tr('Lỗi: {{v1}}', { v1: (e.message || tr('Không thể ghim hội thoại')) }), 'error');
    }
  };

  const handleMuteWithTime = (until: number) => {
    if (!activeAccountId || !activeThreadId) return;
    setMuted(activeAccountId, activeThreadId, until);
    showNotification(tr('Đã tắt thông báo'), 'success');
    setMuteDropdownOpen(false);
    if (isTelegramCh(channelCap.id)) {
      const muteUntil = until === 0 ? 2147483647 : Math.floor(until / 1000);
      ipc.telegramUser?.setDialogMute({ accountId: activeAccountId, chatId: activeThreadId, muteUntil })
        .then((res) => {
          if (!res?.success) showNotification(res?.error || tr('Không thể đồng bộ tắt thông báo với Telegram'), 'error');
        }).catch(() => showNotification(tr('Không thể đồng bộ tắt thông báo với Telegram'), 'error'));
      useChatStore.getState().updateContact(activeAccountId, {
        contact_id: activeThreadId, is_muted: until === 0 ? 1 : 0, mute_until: until === 0 ? 0 : until,
      } as any);
      return;
    }
    if (isFacebookCh(channelCap.id)) {
      syncFacebookMute(activeAccountId, activeThreadId, true, until).then(err => { if (err) showNotification(err, 'error'); });
      return;
    }
    if (isInstagramCh(channelCap.id)) {
      syncIgMute(activeAccountId, activeThreadId, until).then(err => { if (err) showNotification(tr('Không thể đồng bộ tắt thông báo với Instagram: {{v1}}', { v1: err }), 'error'); });
      return;
    }
    if (isWhatsAppCh(channelCap.id)) {
      syncWaMute(activeAccountId, activeThreadId, until).then(err => { if (err) showNotification(tr('Không thể đồng bộ tắt thông báo với WhatsApp: {{v1}}', { v1: err }), 'error'); });
      return;
    }
    // Call the Zalo sync API (fire-and-forget): Zalo only
    if (channelCap.supportsMuteSync && channelCap.id === CHANNEL.ZALO) {
      const auth = getAuth();
      if (auth) {
        const duration = muteUntilToDuration(until);
        ipc.zalo?.setMute({ auth, threadId: activeThreadId, threadType: 1, duration, action: 1 }).catch(() => {});
      }
    }
  };

  const handleUnmute = () => {
    if (!activeAccountId || !activeThreadId) return;
    clearMuted(activeAccountId, activeThreadId);
    if (isTelegramCh(channelCap.id)) {
      ipc.telegramUser?.setDialogMute({ accountId: activeAccountId, chatId: activeThreadId, muteUntil: 0 })
        .then((res) => {
          if (!res?.success) showNotification(res?.error || tr('Không thể đồng bộ bật thông báo với Telegram'), 'error');
        }).catch(() => showNotification(tr('Không thể đồng bộ bật thông báo với Telegram'), 'error'));
      useChatStore.getState().updateContact(activeAccountId, {
        contact_id: activeThreadId, is_muted: 0, mute_until: 0,
      } as any);
      return;
    }
    showNotification(tr('Đã bật thông báo'), 'success');
    if (isFacebookCh(channelCap.id)) {
      syncFacebookMute(activeAccountId, activeThreadId, false).then(err => { if (err) showNotification(err, 'error'); });
      return;
    }
    if (isInstagramCh(channelCap.id)) {
      syncIgUnmute(activeAccountId, activeThreadId).then(err => { if (err) showNotification(tr('Không thể đồng bộ bật thông báo với Instagram: {{v1}}', { v1: err }), 'error'); });
      return;
    }
    if (isWhatsAppCh(channelCap.id)) {
      syncWaUnmute(activeAccountId, activeThreadId).then(err => { if (err) showNotification(tr('Không thể đồng bộ bật thông báo với WhatsApp: {{v1}}', { v1: err }), 'error'); });
      return;
    }
    // Call the Zalo sync API (fire-and-forget): Zalo only
    if (channelCap.supportsMuteSync && channelCap.id === CHANNEL.ZALO) {
      const auth = getAuth();
      if (auth) {
        ipc.zalo?.setMute({ auth, threadId: activeThreadId, threadType: 1, action: 3 }).catch(() => {});
      }
    }
  };

  // Load group info on mount / thread change
  // Read from cache only (DB was already loaded by ChatWindow when the conversation was clicked)
  // Do NOT call the API on its own: fetchGroupInfo runs only when the user clicks the refresh button
  useEffect(() => {
    if (!activeThreadId || !activeAccountId) return;

    setPanelView('info');
    setAddMemberOpen(false);
    setLocalGroupInfo(null);

    // Read the cache right away
    const { groupInfoCache: cache } = useAppStore.getState();
    const cached = (cache[activeAccountId] || {})[activeThreadId];
    if (cached?.members?.length) {
      setLocalGroupInfo(cached);
      return;
    }

    // If not in the cache yet, poll briefly while ChatWindow finishes loading the DB (no API call)
    let attempts = 0;
    const poll = setInterval(() => {
      attempts++;
      const { groupInfoCache: c } = useAppStore.getState();
      const fresh = (c[activeAccountId] || {})[activeThreadId];
      if (fresh?.members?.length) {
        setLocalGroupInfo(fresh);
        clearInterval(poll);
        return;
      }
      if (attempts >= 5) clearInterval(poll); // stop after about 1 s, no API call
    }, 200);

    return () => clearInterval(poll);
  }, [activeThreadId, activeAccountId]);

  useEffect(() => {
    const openMembers = (event: Event) => {
      const detail = (event as CustomEvent).detail || {};
      if (String(detail.accountId) !== String(activeAccountId) || String(detail.chatId) !== String(activeThreadId)) return;
      // The list is read from DB; the panel calls the API itself if this is the first time opening the group's members
      setPanelView('members');
    };
    window.addEventListener('telegram:open-group-members', openMembers);
    return () => window.removeEventListener('telegram:open-group-members', openMembers);
  }, [activeAccountId, activeThreadId]);

  // Sync localGroupInfo from the cache once ChatWindow finishes populating it
  // (GroupInfoPanel may be showing while ChatWindow loads from DB asynchronously)
  const { groupInfoCache } = useAppStore(useShallow(s => ({
    groupInfoCache: s.groupInfoCache,
  })));
  useEffect(() => {
    if (!activeThreadId || !activeAccountId) return;
    const cached = (groupInfoCache[activeAccountId] || {})[activeThreadId];
    if (cached?.members?.length) {
      setLocalGroupInfo(prev => {
        // Only update if the cache is newer than the current data
        if (!prev || (cached.fetchedAt || 0) >= (prev.fetchedAt || 0)) return cached;
        return prev;
      });
    }
  }, [groupInfoCache, activeThreadId, activeAccountId]);

  /**
   * Call the API for group info + members (on refresh, or on first opening the "Members" panel). Members are MERGED into the DB /
   * cache, not replaced: the API returns fewer than the list already scanned / collected. `forceEnrich` (manual refresh, Zalo): re-fetch the
   * name / avatar of every member. Returns true when the member list was obtained.
   */
  const fetchGroupInfo = async (options: { forceEnrich?: boolean } = {}): Promise<boolean> => {
    if (!activeThreadId || !activeAccountId) return false;
    const ch = channelCap.id;
    // Facebook: Messenger sends the group name, picture and members (bridge thread info); main saves them to the DB
    if (isFacebookCh(ch)) {
      try {
        const res = await ipc.fb?.refreshGroupInfo({ accountId: activeAccountId, threadId: activeThreadId });
        if (!res?.success) return false;
        const current = useAppStore.getState().groupInfoCache?.[activeAccountId]?.[activeThreadId];
        useAppStore.getState().setGroupInfo(activeAccountId, activeThreadId, {
          ...(current || {}),
          groupId: activeThreadId,
          name: res.name || current?.name || displayName,
          avatar: res.avatarUrl || current?.avatar || avatarUrl || '',
          memberCount: res.memberCount || current?.memberCount || 0,
          members: current?.members || [],
          fetchedAt: Date.now(),
        });
        if (res.avatarUrl || res.name) {
          useChatStore.getState().updateContact(activeAccountId, {
            contact_id: activeThreadId,
            ...(res.avatarUrl ? { avatar_url: res.avatarUrl } : {}),
            ...(res.name ? { display_name: res.name } : {}),
          });
        }
        markGroupMembersApiSynced(activeAccountId, activeThreadId);
        return true;
      } catch {
        return false;
      }
    }

    // Telegram: use adapter to fetch group info
    if (isTelegramCh(ch)) {
      setLoading(true);
      let membersFetched = false;
      try {
        const adapter = getAdapter(ch);
        const res = await (adapter as any).getGroupInfo({ accountId: activeAccountId, threadId: activeThreadId });
        if (res?.success && res.info) {
          const entity = res.info.entity || res.info || {};
          const fullChat = res.info.full || res.info || {};
          const name = entity.title || entity.username || displayName;
          const memberCount = res.info.memberCount || fullChat.participantsCount || fullChat.memberCount || 0;
          const onlineCount = res.info.onlineCount || fullChat.onlineCount || 0;
          const telegramAvatarUrl = res.info.avatarUrl || avatarUrl || '';
          // Update contact
          useChatStore.getState().updateContact(activeAccountId, {
            contact_id: activeThreadId, display_name: name, avatar_url: telegramAvatarUrl, contact_type: 'group',
            telegram_peer_type: res.info.peerType || '', telegram_members_count: memberCount,
            telegram_online_count: onlineCount, telegram_can_send: res.info.canSend === false ? 0 : 1,
            telegram_send_reason: res.info.sendReason || '',
            telegram_membership_state: res.info.membershipState || 'member',
            telegram_join_action: res.info.joinAction || 'none',
          });
          DataAccessor.updateContactProfile({
            zaloId: activeAccountId, contactId: activeThreadId, displayName: name, avatarUrl: telegramAvatarUrl, contactType: 'group',
          }).catch(() => {});

          // Members: Telegram only returns about 200 recent people (main already saved them to DB) → MERGE with people collected from message history,
          // do not replace them (replacing would show ids again for people who had sent messages)
          const membersRes = await (adapter as any).getGroupMembers({ accountId: activeAccountId, threadId: activeThreadId });
          if (membersRes?.success && membersRes.members) {
            const fresh: GroupMember[] = membersRes.members.map((m: any) => ({
              userId: String(m.id || ''),
              displayName: [m.firstName, m.lastName].filter(Boolean).join(' ') || m.username || '',
              avatar: m.avatar || '',
              role: Number(m.role || 0),
              ...(m.username ? { username: m.username } : {}),
              status: m.status || '', statusText: m.statusText || '',
              lastSeenAt: m.lastSeenAt, onlineUntil: m.onlineUntil,
            }));
            const current = useAppStore.getState().groupInfoCache?.[activeAccountId]?.[activeThreadId];
            const members = mergeGroupMembers(current?.members, fresh);
            useAppStore.getState().setGroupInfo(activeAccountId, activeThreadId, {
              ...current,
              name, avatar: telegramAvatarUrl, members, fetchedAt: Date.now(),
              groupId: activeThreadId, memberCount: memberCount || Math.max(Number(current?.memberCount || 0), members.length),
              onlineCount, peerType: res.info.peerType,
              canSend: res.info.canSend, sendReason: res.info.sendReason,
              membershipState: res.info.membershipState, joinAction: res.info.joinAction,
              canManageTopics: res.info.canManageTopics,
            });
            markGroupMembersApiSynced(activeAccountId, activeThreadId);
            membersFetched = true;
          }
        }
      } catch {}
      setLoading(false);
      return membersFetched;
    }

    // Zalo: existing logic below
    // Guard: verify thread still belongs to current account at fetch time
    const currentContacts = useChatStore.getState().contacts[activeAccountId] || [];
    if (currentContacts.length > 0 && !currentContacts.some(c => c.contact_id === activeThreadId)) return false;
    const auth = getAuth();
    if (!auth) return false;

    // Capture to avoid stale closure in async callbacks
    const threadId = activeThreadId;
    const accountId = activeAccountId;

    setLoading(true);
    try {
      console.log('[GroupInfoPanel] fetchGroupInfo start, groupId=', threadId);

      // ── Step 1: getGroupInfo → name / avatar / member list ───────────────
      const res = await ipc.zalo?.getGroupInfo({ auth, groupId: threadId });
      if (res?.success === false) {
        showNotification(tr('Không thể tải thông tin nhóm: {{v1}}', { v1: (res?.error || tr('Lỗi không xác định')) }), 'error');
        return false;
      }

      const gridMap = res?.response?.gridInfoMap || res?.response?.changed_groups || {};
      const gData: any = gridMap[threadId] || (Object.values(gridMap)[0] as any);
      if (!gData) {
        showNotification(tr('Không lấy được thông tin nhóm, vui lòng thử lại'), 'error');
        return false;
      }

      const name: string     = gData.name || gData.nameChanged || displayName;
      const avatar: string   = gData.avt  || gData.fullAvt     || avatarUrl;
      const creatorId: string  = (gData.creatorId || gData.creator || '').replace(/_0$/, '');
      const adminIds: string[] = (gData.adminIds || gData.subAdmins || []).map((a: string) => a.replace(/_0$/, ''));
      const adminSet = new Set([creatorId, ...adminIds]);

      // Update contact display name / avatar immediately
      useChatStore.getState().updateContact(accountId, {
        contact_id: threadId, display_name: name, avatar_url: avatar, contact_type: 'group',
      });

      // Parse member IDs (same multi-source logic as before)
      const parseMemVerList = (list: string[]): string[] =>
        list.map(entry => {
          const lastUnder = entry.lastIndexOf('_');
          if (lastUnder <= 0) return entry;
          const possibleVer = entry.substring(lastUnder + 1);
          if (/^\d+$/.test(possibleVer) && possibleVer.length < entry.substring(0, lastUnder).length)
            return entry.substring(0, lastUnder);
          return entry;
        }).filter(Boolean);

      const currentMemMap = new Map<string, any>();
      for (const cm of (gData.currentMems || [])) {
        const id = String(cm?.id || '').replace(/_0$/, '').trim();
        if (id) currentMemMap.set(id, cm);
      }
      const memVerIds = parseMemVerList(gData.memVerList || []);

      // Merge ALL sources of member IDs instead of picking one
      const idsFromMemberIds: string[] = (gData.memberIds || []).map(id => String(id).replace(/_0$/, '').trim()).filter(id => /^\d+$/.test(id));
      const idsFromCurrentMems: string[] = Array.from(currentMemMap.keys()).filter(id => /^\d+$/.test(id));
      const idsFromMemVer: string[] = memVerIds.map(id => id.replace(/_0$/, '').trim()).filter(id => /^\d+$/.test(id));

      console.log('[GroupInfoPanel] Group sources - memberIds:', idsFromMemberIds.length,
        'currentMems:', idsFromCurrentMems.length,
        'memVerList:', idsFromMemVer.length,
        'hasMoreMember:', gData.hasMoreMember,
        'totalMember:', gData.totalMember,
        'lockViewMember:', gData.setting?.lockViewMember);

      const allRawIds = [...new Set([...idsFromMemberIds, ...idsFromCurrentMems, ...idsFromMemVer])];
      const memberIds: string[] = allRawIds;
      console.log('[GroupInfoPanel] memberIds union:', memberIds.length, 'first5:', memberIds.slice(0, 5));

      // Name / avatar already in DB (hidden-member scan, earlier sync): the placeholder would overwrite the whole row (INSERT OR REPLACE)
      // so it must carry them along. Before, an empty name was saved → the list lost names until each person was re-fetched
      const existingRes = await DataAccessor.getGroupMembers({ zaloId: accountId, groupId: threadId });
      const existingFailed = isReadFailure(existingRes);
      const existingById = new Map<string, any>(
        existingFailed ? [] : (existingRes?.members ?? []).map((m: any) => [String(m.member_id).trim(), m]),
      );

      // Zalo role: 2 = group owner, 1 = deputy (shared/chat/groupMemberRoles)
      const roleOf = (memberId: string) => (memberId === creatorId ? 2 : adminSet.has(memberId) ? 1 : 0);
      const contactMap = new Map((useChatStore.getState().contacts[accountId] || []).map(c => [c.contact_id, c]));
      const placeholders: MemberPlaceholder[] = memberIds.map(memberId => {
        const previous = existingById.get(memberId);
        const cm = currentMemMap.get(memberId);
        const c = contactMap.get(memberId);
        return {
          memberId,
          displayName: previous?.display_name || cm?.dName || cm?.zaloName || c?.display_name || '',
          avatar: previous?.avatar || cm?.avatar || c?.avatar_url || '',
          role: roleOf(memberId),
        };
      });

      // Cache: MERGE with the list already present (DB can have more than the API: groups that lock member viewing, hidden-member scan)
      const currentCache = useAppStore.getState().groupInfoCache?.[accountId]?.[threadId];
      const cacheMembers = mergeGroupMembers(currentCache?.members, placeholders.map(p => ({
        userId: p.memberId, displayName: p.displayName, avatar: p.avatar, role: p.role,
      })));
      const initialInfo: CachedGroupInfo = {
        ...currentCache,
        groupId: threadId, name, avatar,
        memberCount: gData.totalMember || Math.max(Number(currentCache?.memberCount || 0), memberIds.length),
        members: cacheMembers,
        creatorId, adminIds,
        settings: gData.setting,
        fetchedAt: Date.now(),
      };
      setLocalGroupInfo(initialInfo);
      setGroupInfo(accountId, threadId, initialInfo);

      if (memberIds.length === 0) return false;
      // Cannot read the existing list (employee lost the Boss connection): do not save, since saving now would blank the names already there
      if (existingFailed) {
        console.warn('[GroupInfoPanel] skip member save — cannot read existing members:', readFailureMessage(existingRes));
        showNotification(tr('Chưa lưu thành viên nhóm: không đọc được danh sách hiện có. Thử lại sau.'), 'warning');
        return false;
      }

      // Helper: reload enriched members from DB into cache
      const reloadFromDB = async () => {
        const dbRes = await DataAccessor.getGroupMembers({ zaloId: accountId, groupId: threadId });
        // Read failed (employee mode) → keep the member list already present (initialInfo / cache), do not replace it with empty
        if (isReadFailure(dbRes)) {
          console.warn('[GroupInfoPanel] Không tải được thành viên nhóm từ DB:', readFailureMessage(dbRes));
          return;
        }
        const rows: any[] = (dbRes?.members ?? []).filter((m: any) => /^\d+$/.test(m.member_id?.trim() ?? ''));
        if (rows.length === 0) return;
        const membersForCache: GroupMember[] = rows.map((m: any) => ({
          userId: m.member_id,
          displayName: m.display_name || '',
          avatar: m.avatar || '',
          role: m.role ?? 0,
        }));
        const existing = useAppStore.getState().groupInfoCache?.[accountId]?.[threadId];
        const updated: CachedGroupInfo = {
          ...(existing || initialInfo),
          // DB has everyone; keep the live status (online…) from the cache for people who appear in both
          members: mergeGroupMembers(existing?.members, membersForCache),
          memberCount: Math.max(existing?.memberCount || 0, membersForCache.length, gData.totalMember || 0),
          fetchedAt: Date.now(),
        };
        setLocalGroupInfo(updated);
        setGroupInfo(accountId, threadId, updated);
      };

      // ── Step 2: syncZaloGroups (single-group) enriches members ───────────
      // Passes pre-parsed memberIds + placeholders → _syncSingleGroup skips
      // the internal getGroupInfo call (no duplicate API request).
      await syncZaloGroups({
        activeAccountId: accountId,
        auth,
        groupId: threadId,
        memberIds,
        placeholders,
        // Manual refresh: re-fetch the name / avatar of everyone; first opening of the panel: only people with no name yet
        forceEnrich: !!options.forceEnrich,
        // Phase 1: placeholders (with the names already known) saved to DB - keep initialInfo in cache
        onPhase1Done: async () => { /* intentionally no cache update here */ },
        // Phase 2 complete: enriched data in DB → refresh cache
        onGroupEnriched: reloadFromDB,
      });
      markGroupMembersApiSynced(accountId, threadId);
      return true;
    } catch (e: any) {
      console.error('[GroupInfoPanel] fetchGroupInfo error:', e?.message);
      showNotification(tr('Không thể tải thông tin nhóm'), 'error');
      return false;
    } finally {
      setLoading(false);
    }
  };

  // Telegram group/channel/forum details need an explicit profile-photo fetch
  // when the dialog sync did not cache one yet.
  const telegramInfoRequestedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!activeAccountId || !activeThreadId || !isTelegramCh(channelCap.id)) return;
    const key = `${activeAccountId}_${activeThreadId}`;
    if (telegramInfoRequestedRef.current.has(key)) return;
    if (groupInfo?.avatar && groupInfo?.members?.length) return;
    telegramInfoRequestedRef.current.add(key);
    fetchGroupInfo();
  }, [activeAccountId, activeThreadId, channelCap.id]);

  // Load pending count for admins whenever groupInfo is refreshed (Zalo only: the API and the panel are Zalo's)
  useEffect(() => {
    if (!groupInfo || !activeThreadId || !activeAccountId) return;
    if (!channelCap.supportsPendingApproval) return;
    if (!canManageGroup(groupInfo, activeAccountId, channelCap.id)) return;
    const auth = getAuth();
    if (!auth) return;
    fetchPendingMembers(auth, activeThreadId, activeAccountId)
      .then((data) => setPendingCount(data.length))
      .catch(() => {});
  }, [groupInfo, activeThreadId, activeAccountId, channelCap.supportsPendingApproval]);

  // Telegram: how many people wait to join (null = this account does not approve them, or anyone may join)
  const telegramManage = useTelegramManage(
    { accountId: activeAccountId || '', chatId: activeThreadId || '', channel: channelCap.id },
    { ...TELEGRAM_MANAGE_READ, enabled: isTelegramCh(channelCap.id) && canManageGroup(groupInfo, activeAccountId, channelCap.id) },
  );
  const telegramRequests = telegramManage.manage && telegramManage.access?.joinRequests.show
    && (telegramManage.manage.joinRequest || telegramManage.manage.requestsPending > 0)
    ? telegramManage.manage.requestsPending : null;

  if (!activeThreadId) return null;

  const contactList2 = activeAccountId ? (contacts[activeAccountId] || []) : [];

  if (panelView === 'members') {
    return (
      <>
        <MembersPanel
          groupInfo={groupInfo}
          groupId={activeThreadId}
          onBack={() => setPanelView('info')}
          onRefresh={() => fetchGroupInfo({ forceEnrich: true })}
          onApiSync={() => fetchGroupInfo()}
          myAccountId={activeAccountId || ''}
          channelCap={channelCap}
          onShowProfile={(userId, x, y) => setUserProfilePopup({ userId, x, y })}
        />
        {userProfilePopup && (
          <UserProfilePopup
            userId={userProfilePopup.userId}
            anchorX={userProfilePopup.x}
            anchorY={userProfilePopup.y}
            contacts={contactList2}
            activeAccountId={activeAccountId || ''}
            activeThreadId={activeThreadId}
            onClose={() => setUserProfilePopup(null)}
          />
        )}
      </>
    );
  }

  if (panelView === 'manage') {
    return (
      <ManagePanel
        groupInfo={groupInfo}
        groupId={activeThreadId}
        onBack={() => setPanelView('info')}
        myAccountId={activeAccountId || ''}
        channel={contact?.channel || CHANNEL.ZALO}
      />
    );
  }

  if (panelView === 'telegramRequests' && isTelegramCh(channelCap.id)) {
    return (
      <TelegramManagePanel
        key={`${activeAccountId}:${activeThreadId}`}
        accountId={activeAccountId || ''}
        chatId={activeThreadId}
        channel={channelCap.id}
        initialPage="requests"
        onBack={() => setPanelView('info')}
      />
    );
  }

  if (panelView === 'media') {
    return (
      <MediaDetailPanel
        threadId={activeThreadId}
        activeAccountId={activeAccountId || ''}
        tab={mediaTab}
        onBack={() => setPanelView('info')}
      />
    );
  }

  if (panelView === 'pending' && channelCap.supportsPendingApproval) {
    return (
      <PendingPanel
        groupId={activeThreadId}
        myAccountId={activeAccountId || ''}
        onBack={() => setPanelView('info')}
        onCountChange={setPendingCount}
      />
    );
  }

  if (panelView === 'topics' && activeAccountId && activeThreadId) {
    return (
      <ForumTopicsPanel
        accountId={activeAccountId}
        chatId={activeThreadId}
        chatName={groupInfo?.name || displayName}
        onSelectTopic={(topicId, topicTitle, forumTopicId) => {
          useChatStore.getState().setMessages(activeAccountId, activeThreadId, []);
          useChatStore.setState({ activeTopicId: topicId, activeForumTopicId: forumTopicId || null, activeTopicTitle: topicTitle, messagesLoading: true });
          setPanelView('info');
        }}
        onBack={() => setPanelView('info')}
      />
    );
  }



  const showsPending = channelCap.supportsPendingApproval && !!groupInfo && canManageGroup(groupInfo, activeAccountId, channelCap.id);
  const pendingPeople = telegramRequests ?? pendingCount ?? 0;

  // ─── Main info view ───────────────────────────────────────────────────────
  return (
    <div className="w-72 h-full flex-shrink-0 bg-card border-l border-border flex flex-col overflow-y-auto">
      {/* Header - with close + refresh buttons */}
      <div className="flex items-center px-3 py-3 border-b border-border">
        <button
          title={tr('Đóng')}
          onClick={toggleConversationInfo}
          className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-muted text-muted-foreground hover:text-foreground transition-colors flex-shrink-0 press-sm"
        >
          <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
        <span className="flex-1 text-sm font-semibold text-foreground text-center">{trx('Thông tin {{chatNoun}}', { chatNoun })}</span>
        <button
          title={tr('Cập nhật thông tin nhóm')}
          onClick={() => { void fetchGroupInfo({ forceEnrich: true }); }}
          disabled={loading}
          className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors hover:bg-muted text-muted-foreground hover:text-foreground disabled:opacity-50 flex-shrink-0 press-sm"
        >
          <svg width="0.9375rem" height="0.9375rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            className={loading ? 'animate-spin' : ''}>
            <path d="M23 4v6h-6"/><path d="M1 20v-6h6"/>
            <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>
          </svg>
        </button>
      </div>

      {/* Group avatar + name */}
      <div className="flex flex-col items-center py-5 px-4 border-b border-border">
        <div className={`pv-avatar relative ${channelCap.supportsChangeGroupAvatar ? 'group cursor-pointer' : ''}`}
          onClick={channelCap.supportsChangeGroupAvatar ? handleChangeAvatar : undefined}
          title={channelCap.supportsChangeGroupAvatar ? tr('Đổi ảnh nhóm') : undefined}>
          <GroupAvatar avatarUrl={groupInfo?.avatar || avatarUrl} groupInfo={groupInfo} name={displayName} id={activeThreadId || undefined} size="lg" />
          {channelCap.supportsChangeGroupAvatar && (
          <div className="absolute inset-0 rounded-full bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
            <svg width="1.25rem" height="1.25rem" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2">
              <path d="M23 19a2 2 0 01-2 2H3a2 2 0 01-2-2V8a2 2 0 012-2h4l2-3h6l2 3h4a2 2 0 012 2z"/>
              <circle cx="12" cy="13" r="4"/>
            </svg>
          </div>
          )}
        </div>
        <div className="flex items-center gap-2 mt-3">
          <p className="pv-name text-foreground font-semibold text-base text-center">{groupInfo?.name || displayName}</p>
          {channelCap.supportsGroupRename && (
          <button onClick={() => startRenameGroup()} title={tr('Đổi tên nhóm')}
            className="text-muted-foreground hover:text-foreground transition-colors flex-shrink-0">
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
            </svg>
          </button>
          )}
        </div>
        {groupInfo && groupInfo.memberCount > 0 && (
          <p className="mt-1 text-muted-foreground text-xs">{memberCountLabel(groupInfo.memberCount)}</p>
        )}
      </div>

      {/* Action buttons */}
      <div className="grid grid-cols-4 gap-1 px-3 py-3 border-b border-border">
        {/* Mute with dropdown */}
        <div className="relative" ref={muteRef}>
          <GrpActionBtn
            icon={isMuted ? <BellIcon className="w-4 h-4" /> : <BellOffIcon className="w-4 h-4" />}
            label={isMuted ? tr('Bật thông báo') : tr('Tắt thông báo')}
            onClick={isMuted ? handleUnmute : () => {
              if (muteRef.current) {
                const rect = muteRef.current.getBoundingClientRect();
                setMuteDropdownPos({ top: rect.bottom + scalePx(4), left: Math.max(scalePx(4), rect.left - scalePx(60)) });
              }
              setMuteDropdownOpen(p => !p);
            }}
            active={isMuted}
          />
          {muteDropdownOpen && !isMuted && muteDropdownPos && (
            <div className="fixed z-50 bg-card border border-border rounded-xl shadow-2xl min-w-[13.125rem] py-1"
              style={{ top: muteDropdownPos.top, left: muteDropdownPos.left }}>
              {MUTE_OPTIONS.map(opt => (
                <button key={opt.label} onClick={() => handleMuteWithTime(opt.until())}
                  className="w-full flex items-center px-4 py-2.5 text-sm text-foreground/80 hover:bg-muted hover:text-foreground text-left transition-colors">
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
        {channelCap.supportsPinConversation && channelCap.id === CHANNEL.ZALO && (
          <GrpActionBtn icon={<PushPinIcon className="size-4" />} label={isPinned ? tr('Bỏ ghim') : tr('Ghim hội thoại')} onClick={handleTogglePin} active={isPinned} />
        )}
        {(!channelCap.supportsPinConversation || channelCap.id !== CHANNEL.ZALO) && (
          <GrpActionBtn icon={<PushPinIcon className="size-4" />} label={isLocalPinned ? tr('Bỏ ghim app') : tr('Ghim trong app')} onClick={handleToggleLocalPin} active={isLocalPinned} />
        )}
        {(channelCap.supportsInviteToGroup || isFacebookCh(channelCap.id)) && (
          <GrpActionBtn icon={<UsersIcon className="w-4 h-4" />} label={isTelegramChannel ? tr('Mời người theo dõi') : tr('Thêm thành viên')} onClick={() => setAddMemberOpen(true)} />
        )}
        {channelCap.supportsGroupManage && (
          <GrpActionBtn icon={<SettingsIcon className="w-4 h-4" />} label={tr('Quản lý {{chatNoun}}', { chatNoun })} onClick={() => setPanelView('manage')} />
        )}
      </div>

      {loading && (
        <div className="flex justify-center py-4">
          <Spinner size={5} />
        </div>
      )}

      {/* Member list section: shows the count only, click to see the details */}
      {groupInfo && (
        <button
          onClick={() => setPanelView('members')}
          className="w-full flex items-center justify-between px-4 py-3 border-b border-border hover:bg-muted/40 transition-colors group"
        >
          <div className="flex items-center gap-2 text-sm text-foreground">
            <svg width="0.9375rem" height="0.9375rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-muted-foreground">
              <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/>
              <path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75"/>
            </svg>
            <span>{memberCountLabel(groupInfo.memberCount || groupInfo.members?.length || 0)}</span>
          </div>
          <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-muted-foreground group-hover:text-foreground/80 transition-colors">
            <polyline points="9 18 15 12 9 6"/>
          </svg>
        </button>
      )}

      {/* People waiting to join: only for whoever may let them in */}
      {(showsPending || telegramRequests !== null) && (
        <button
          onClick={() => setPanelView(telegramRequests !== null ? 'telegramRequests' : 'pending')}
          className="w-full flex items-center justify-between px-4 py-3 border-b border-border hover:bg-muted/40 transition-colors group"
        >
          <div className="flex items-center gap-2 text-sm text-foreground">
            <svg width="0.9375rem" height="0.9375rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-yellow-400">
              <path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2"/>
              <circle cx="9" cy="7" r="4"/>
              <line x1="19" y1="8" x2="19" y2="14"/>
              <line x1="22" y1="11" x2="16" y2="11"/>
            </svg>
            <span>{isTelegramChannel ? tr('Chờ duyệt vào kênh') : tr('Chờ duyệt vào nhóm')}</span>
            {pendingPeople > 0 && (
              <span className="text-11 bg-yellow-500/20 text-yellow-400 px-1.5 py-0.5 rounded-full font-semibold">
                {pendingPeople}
              </span>
            )}
          </div>
          <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-muted-foreground group-hover:text-foreground/80 transition-colors">
            <polyline points="9 18 15 12 9 6"/>
          </svg>
        </button>
      )}

      {/* Telegram forum topics */}
      {isTelegramCh(channelCap.id) && Number((contact as any)?.is_forum) === 1 && (
      <button
          onClick={() => setPanelView('topics')}
          className="w-full flex items-center justify-between px-4 py-3 border-b border-border hover:bg-muted/40 transition-colors group"
      >
        <div className="flex items-center gap-2 text-sm text-foreground">
          <svg width="0.9375rem" height="0.9375rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-sky-400">
            <path d="M21 15a4 4 0 01-4 4H8l-5 3V7a4 4 0 014-4h10a4 4 0 014 4z"/>
          </svg>
          <span>{tr('Chủ đề')}</span>
        </div>
        <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-muted-foreground group-hover:text-foreground/80 transition-colors">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </button>
      )}

      {/* Group board is a Zalo feature; Telegram uses forum topics above. */}
      {channelCap.supportsGroupBoard && isZaloCh(channelCap.id) && (
      <button
          onClick={() => useAppStore.getState().setShowGroupBoard(true)}
          className="w-full flex items-center justify-between px-4 py-3 border-b border-border hover:bg-muted/40 transition-colors group"
      >
        <div className="flex items-center gap-2 text-sm text-foreground">
          <svg width="0.9375rem" height="0.9375rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-muted-foreground">
            <rect x="3" y="3" width="18" height="18" rx="2"/>
            <line x1="3" y1="9" x2="21" y2="9"/>
            <line x1="9" y1="21" x2="9" y2="9"/>
          </svg>
          <span>{tr('Bảng tin nhóm')}</span>
        </div>
        <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-muted-foreground group-hover:text-foreground/80 transition-colors">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
      </button>
      )}

      {/* Media tabs */}
      <MediaSection
        threadId={activeThreadId}
        onOpenDetail={(t) => { setMediaTab(t); setPanelView('media'); }}
      />

      {/* Actions: report, delete history, leave group */}
      <GroupActionSection
        groupId={activeThreadId}
        groupName={groupInfo?.name || displayName}
        isOwner={myGroupRoleKind(groupInfo, activeAccountId, channelCap.id) === 'owner'}
        channelCap={channelCap}
        onLeft={() => {
          if (activeAccountId) {
            useChatStore.getState().removeContact(activeAccountId, activeThreadId);
            useChatStore.getState().setActiveThread(null);
          }
        }}
      />

      {/* Add member modal */}
      {addMemberOpen && (
        <AddMemberToGroupModal
          groupId={activeThreadId}
          groupName={groupInfo?.name || displayName}
          channel={channelCap.id}
          existingMemberIds={groupInfo?.members?.map(m => m.userId) || []}
          onClose={() => setAddMemberOpen(false)}
          onAdded={fetchGroupInfo}
        />
      )}

      {/* User profile popup */}
      {userProfilePopup && (
        <UserProfilePopup
          userId={userProfilePopup.userId}
          anchorX={userProfilePopup.x}
          anchorY={userProfilePopup.y}
          contacts={contactList}
          activeAccountId={activeAccountId || ''}
          activeThreadId={activeThreadId}
          onClose={() => setUserProfilePopup(null)}
        />
      )}

      {/* Rename dialog */}
      {showRenameDialog && (
        <Dialog open onOpenChange={open => { if (!open) setShowRenameDialog(false); }} size="sm">
          <DialogHeader>
            <DialogTitle>{tr('Đổi tên nhóm')}</DialogTitle>
            <DialogClose />
          </DialogHeader>
          <DialogBody>
            <Input
              ref={renameInputRef}
              autoFocus
              value={renameValue}
              onChange={e => setRenameValue(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleRenameConfirm(); }}
              className="w-full"
              placeholder={tr('Nhập tên nhóm mới...')}
            />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setShowRenameDialog(false)}>{tr('Hủy')}</Button>
            <Button onClick={handleRenameConfirm}>{tr('Lưu')}</Button>
          </DialogFooter>
        </Dialog>
      )}
    </div>
  );

  async function handleChangeAvatar() {
    if (!activeThreadId || !activeAccountId) return;
    // Newer Electron drops File.path (the file input returns an empty path) → pick the image with the machine's file dialog
    const picked: any = await ipc.file?.openDialog({ filters: [{ name: tr('Ảnh'), extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
    const filePath = picked?.filePaths?.[0] || '';
    if (!filePath) return;
    // Telegram and Facebook change the picture through their channel adapter
    const telegramGroup = isTelegramCh(channelCap.id) || isFacebookCh(channelCap.id);
    const auth = telegramGroup ? null : getAuth();
    if (!telegramGroup && !auth) return;
    try {
      const res = telegramGroup
        ? await (getAdapter(channelCap.id) as any).setGroupAvatar({ accountId: activeAccountId, threadId: activeThreadId, photoPath: filePath })
        : await ipc.zalo?.changeGroupAvatar({ auth, avatarPath: filePath, groupId: activeThreadId });
      if (res?.success) { showNotification(tr('Đã đổi ảnh {{chatNoun}}', { chatNoun }), 'success'); fetchGroupInfo(); }
      else showNotification(extractApiError(res, tr('Đổi ảnh {{chatNoun}} thất bại', { chatNoun })), 'error');
    } catch (e: any) { showNotification(extractApiError(e, tr('Đổi ảnh {{chatNoun}} thất bại', { chatNoun })), 'error'); }
  }

  function startRenameGroup() {
    if (!channelCap.supportsGroupRename) return;
    setRenameValue(groupInfo?.name || displayName);
    setShowRenameDialog(true);
  }

  async function handleRenameConfirm() {
    const newName = renameValue.trim();
    if (!newName || !activeThreadId) return;
    setShowRenameDialog(false);
    channelIpc.changeGroupName(channelCap.id, { accountId: activeAccountId!, threadId: activeThreadId, name: newName })
      .then((res: any) => {
        if (res?.success) {
          showNotification(tr('Đã đổi tên nhóm'), 'success');
          setLocalGroupInfo(prev => prev ? { ...prev, name: newName } : prev);
          if (activeAccountId) {
            useChatStore.getState().updateContact(activeAccountId, { contact_id: activeThreadId, display_name: newName });
          }
        } else showNotification(extractApiError(res, tr('Đổi tên nhóm thất bại')), 'error');
      }).catch((e: any) => showNotification(extractApiError(e, tr('Đổi tên nhóm thất bại')), 'error'));
  }

}



// ─── GrpActionBtn ─────────────────────────────────────────────────────────────
function GrpActionBtn({ icon, label, onClick, active }: { icon: React.ReactNode; label: string; onClick: () => void; active?: boolean }) {
  return (
    <button onClick={onClick}
      className={`flex flex-col items-center gap-1 py-2 px-1 rounded-xl hover:bg-muted transition-colors text-center`}>
      <div className={`w-9 h-9 rounded-full flex items-center justify-center text-lg ${active ? 'bg-primary text-primary-foreground' : 'bg-accent'}`}>{icon}</div>
      <span className={`text-9 leading-tight ${active ? 'text-primary' : 'text-subtle-foreground'}`}>{label}</span>
    </button>
  );
}


// ─── MembersPanel ─────────────────────────────────────────────────────────────
/** First opening of the panel → the API is already running for this group (StrictMode / quick reopen does not call it twice). */

/**
 * Group members: read from DB by page, COMPLETE like the Group CRM (hidden-member scan, collected from Telegram message history,
 * earlier syncs); searched in DB, accent-insensitive. The API is only called when the panel is first opened for the group (merged into DB,
 * nobody removed) or when the user clicks refresh. Admin actions update the DB / cache in place instead of reloading the whole group via the API.
 */
function MembersPanel({ groupInfo, groupId, onBack, onRefresh, onApiSync, myAccountId, channelCap, onShowProfile }: {
  groupInfo: CachedGroupInfo | null;
  groupId: string;
  onBack: () => void;
  /** Manual refresh (API, re-fetch everyone's name). */
  onRefresh: () => Promise<boolean>;
  /** First-opening API sync for the panel (only fetches names still missing). */
  onApiSync: () => Promise<boolean>;
  myAccountId: string;
  channelCap?: ChannelCapability;
  onShowProfile?: (userId: string, x: number, y: number) => void;
}) {
  const channel = channelCap?.id || CHANNEL.ZALO;
  const reloadRef = useRef<() => Promise<void>>(async () => {});
  // ── Hidden-member scan is a Zalo-only capability ──────────────────────
  // Scan through the Deplao server, sending Zalo cookies to deplaoapp.com: only once the user has agreed (off by default). The reload button
  // only scans after agreement; until then show the "Quét đủ thành viên" (Scan all members) row (click → a dialog asks for consent before sending).
  const { syncMembers } = useGroupMemberSync({
    accountId: myAccountId,
    groupId,
    onMembersSynced: () => { void reloadRef.current(); },
  });
  const hiddenScanConsent = useHiddenScanConsent();
  const [hiddenScanning, setHiddenScanning] = useState(false);
  const { getActiveAccount } = useAccountStore(useShallow(s => ({
    getActiveAccount: s.getActiveAccount, accounts: s.accounts, activeAccountId: s.activeAccountId,
  })));
  const { showNotification } = useAppStore(useShallow(s => ({
    showNotification: s.showNotification,
  })));
  const userPresence = useChatStore(state => state.userPresence);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<GroupMember[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [leftTotal, setLeftTotal] = useState(0);
  const [firstMembersSync, setFirstMembersSync] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [apiSyncing, setApiSyncing] = useState(false);
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [ctxMember, setCtxMember] = useState<GroupMember | null>(null);
  const [ctxPos, setCtxPos] = useState<{ top: number; left: number } | null>(null);
  const [reloading, setReloading] = useState(false);
  const ctxRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<GroupMember[]>([]);
  rowsRef.current = rows;
  const seqRef = useRef(0);
  const loadingMoreRef = useRef(false);

  const isAdmin = canManageGroup(groupInfo, myAccountId, channel);
  const ownerRole = groupOwnerRole(channel);

  // Typing search: wait 250 ms after the last keystroke before querying the DB
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const fetchPage = useCallback((offset: number, limit: number) => DataAccessor.getGroupMembersPage({
    zaloId: myAccountId, groupId, query, limit, offset, ownerRole,
  }).catch((err: any) => ({ success: false as const, error: err?.message || String(err), members: [] as any[], total: 0 })), [myAccountId, groupId, query, ownerRole]);

  /** Re-read from the start: keep the number of people shown (max 500) so the list does not shrink or jump the scroll position. */
  const reloadList = useCallback(async () => {
    if (!myAccountId || !groupId) return;
    const seq = ++seqRef.current;
    const limit = Math.min(Math.max(rowsRef.current.length, GROUP_MEMBERS_PAGE_SIZE), 500);
    setListLoading(true);
    const res: any = await fetchPage(0, limit);
    if (seq !== seqRef.current) return;
    setListLoading(false);
    // Read failed (employee lost the Boss connection): keep the current list, show the error
    if (isReadFailure(res)) { setListError(readFailureMessage(res)); return; }
    setListError('');
    setRows((res.members || []).map(memberFromRow).filter((member: GroupMember) => member.userId));
    setTotal(Number(res.total) || 0);
    setLeftTotal(Number(res.leftTotal) || 0);
  }, [fetchPage, myAccountId, groupId]);
  reloadRef.current = reloadList;

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || total === null || rowsRef.current.length >= total) return;
    loadingMoreRef.current = true;
    const seq = seqRef.current; // a re-read from the start that is running, or one that runs later, will replace this result
    setListLoading(true);
    const res: any = await fetchPage(rowsRef.current.length, GROUP_MEMBERS_PAGE_SIZE);
    loadingMoreRef.current = false;
    if (seq !== seqRef.current) return;
    setListLoading(false);
    if (isReadFailure(res)) { setListError(readFailureMessage(res)); return; }
    setListError('');
    setRows(previous => appendMemberPage(previous, (res.members || []).map(memberFromRow)));
    setTotal(Number(res.total) || 0);
    setLeftTotal(Number(res.leftTotal) || 0);
  }, [fetchPage, total]);

  // Group / keyword changed → go to the first page (the old list stays visible until new results arrive; a group change clears it at once)
  const groupKey = `${myAccountId}:${groupId}`;
  const shownGroupRef = useRef(groupKey);
  useEffect(() => {
    if (shownGroupRef.current !== groupKey) {
      shownGroupRef.current = groupKey;
      setRows([]);
      setTotal(null);
      setLeftTotal(0);
    }
    rowsRef.current = [];
    scrollRef.current?.scrollTo({ top: 0 });
    void reloadList();
  }, [reloadList, groupKey]);

  // First time opening a group's members → call the API once (marked on success); after that read from DB only.
  // A sync already running for this group is awaited (joinGroupMembersApiSync), and the spinner has an upper limit.
  useEffect(() => {
    const apiCapable = isZaloCh(channel) || isTelegramCh(channel) || isFacebookCh(channel);
    if (!myAccountId || !groupId || !apiCapable || !shouldSyncGroupMembers(myAccountId, groupId, channel)) {
      setApiSyncing(false);
      setFirstMembersSync(false);
      return undefined;
    }
    // Telegram re-syncs on every open (main only marks who left during a sync); the first-sync note shows only with no mark at all.
    setFirstMembersSync(!groupMembersApiSyncedAt(myAccountId, groupId));
    const sync = joinGroupMembersApiSync(`${myAccountId}:${groupId}`, onApiSync);
    setApiSyncing(true);
    let mounted = true;
    const giveUp = setTimeout(() => { if (mounted) setApiSyncing(false); }, MEMBERS_SYNC_SPINNER_MAX_MS);
    void sync.finally(() => {
      markGroupMembersSessionSynced(myAccountId, groupId);
      clearTimeout(giveUp);
      if (!mounted) return;
      setApiSyncing(false);
      void reloadRef.current();
    });
    return () => {
      mounted = false;
      clearTimeout(giveUp);
    };
    // Per group only: onApiSync is a new function on every render
  }, [myAccountId, groupId, channel]); // eslint-disable-line react-hooks/exhaustive-deps

  // Group cache changed (sync finished, Telegram avatar just downloaded, someone joined / left…) → re-read from DB
  const fetchedAt = groupInfo?.fetchedAt || 0;
  const seenFetchedAtRef = useRef(fetchedAt);
  useEffect(() => {
    if (!fetchedAt || fetchedAt === seenFetchedAtRef.current) return;
    seenFetchedAtRef.current = fetchedAt;
    const timer = setTimeout(() => { void reloadRef.current(); }, 400);
    return () => clearTimeout(timer);
  }, [fetchedAt]);

  // Scroll near the bottom → next page; a loaded page that does not fill the frame → load more
  const onListScroll = () => {
    const el = scrollRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 320) void loadMore();
  };
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || total === null || rows.length >= total) return;
    if (el.scrollHeight - el.clientHeight < 320) void loadMore();
  }, [rows.length, total, loadMore]);

  const handleReload = async () => {
    if (reloading) return;
    setReloading(true);
    try {
      // Not agreed to the server scan → skip silently (do not ask on every reload), refresh only with the Zalo API on this machine
      if (isZaloCh(channel)) await syncMembers({ askConsent: false });
      await onRefresh();
      await reloadList();
    } finally {
      setReloading(false);
    }
  };

  useEffect(() => {
    if (!ctxMember) return;
    const h = (e: MouseEvent) => { if (ctxRef.current && !ctxRef.current.contains(e.target as Node)) setCtxMember(null); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [ctxMember]);

  const getAuth = () => {
    const acc = getActiveAccount();
    if (!acc) return null;
    return buildZaloAuth(acc, myAccountId);
  };

  const visibleRows = React.useMemo(() => withLiveMemberInfo(rows, groupInfo?.members), [rows, groupInfo?.members]);
  const getStatusText = (member: GroupMember) => {
    const live = userPresence[`${myAccountId}_${member.userId}`];
    if (live?.status === 'online') return 'Đang online';
    if (live?.lastSeen) return formatTelegramMemberStatus({ ...member, lastSeenAt: live.lastSeen, statusText: tr('Đã offline') });
    return formatTelegramMemberStatus(member);
  };

  /** Admin action succeeded → fix the DB + cache in place (the list is read from DB), without calling the API for the whole group again. */
  const applyMemberChange = async (member: GroupMember, change: { removed: true } | { role: number }) => {
    if ('removed' in change) {
      // Telegram keeps the row and marks the person left in main; deleting it here would hide "Đã rời nhóm".
      if (!isTelegramCh(channel)) {
        await DataAccessor.removeGroupMember({ zaloId: myAccountId, groupId, memberId: member.userId }).catch(() => {});
      }
    } else {
      await DataAccessor.upsertGroupMember({
        zaloId: myAccountId, groupId,
        member: { memberId: member.userId, displayName: member.displayName || '', avatar: member.avatar || '', role: change.role, username: member.username || '' },
      }).catch(() => {});
    }
    const app = useAppStore.getState();
    const cache = app.groupInfoCache?.[myAccountId]?.[groupId];
    if (cache) {
      const members = 'removed' in change
        ? cache.members.filter(item => item.userId !== member.userId)
        : cache.members.map(item => (item.userId === member.userId ? { ...item, role: change.role } : item));
      const adminRole = groupAdminRole(channel);
      const adminIds = 'removed' in change
        ? (cache.adminIds || []).filter(id => id !== member.userId)
        : change.role === adminRole
          ? Array.from(new Set([...(cache.adminIds || []), member.userId]))
          : (cache.adminIds || []).filter(id => id !== member.userId);
      app.setGroupInfo(myAccountId, groupId, {
        ...cache,
        members,
        adminIds,
        memberCount: 'removed' in change ? Math.max(0, Number(cache.memberCount || members.length + 1) - 1) : cache.memberCount,
        fetchedAt: Date.now(),
      });
    } else {
      void reloadList();
    }
    // Telegram: re-read so the person now comes back at the bottom marked "Đã rời nhóm" (no cache → already reloaded above).
    if ('removed' in change && isTelegramCh(channel) && cache) void reloadList();
  };

  // Telegram: what may be done with a member depends on the rights of this account, read from Telegram
  const isTelegram = isTelegramCh(channel);
  /** Telegram channel (broadcast): "người theo dõi" / "kênh" instead of "thành viên" / "nhóm" */
  const broadcast = isTelegram && (groupInfo as any)?.peerType === 'channel';
  const telegramManage = useTelegramManage({ accountId: myAccountId, chatId: groupId, channel }, { enabled: isTelegram });
  const telegramActions = useTelegramMemberActions(telegramManage, (member, change) => { void applyMemberChange(member, change); });

  const handleRemoveMember = async (member: GroupMember) => {
    const ok = await showConfirm({
      title: tr('Xóa {{v1}} khỏi nhóm?', { v1: member.displayName || member.userId }),
      message: tr('Thành viên sẽ bị xóa khỏi nhóm này.'),
      confirmText: tr('Xóa'),
      variant: 'danger',
    });
    if (!ok) return;
    const auth = getAuth();
    if (!auth) return;
    try {
      if (isNonZalo(channel)) {
        const adapter = getAdapter(channel);
        const res = await (adapter as any).removeMember({ accountId: myAccountId, threadId: groupId, userId: member.userId });
        if (res?.success) { showNotification(tr('Đã xóa thành viên'), 'success'); await applyMemberChange(member, { removed: true }); }
        else if (res?.code === 'NOT_PARTICIPANT') {
          showNotification(tr('{{name}} đã rời nhóm từ trước', { name: member.displayName || member.userId }), 'info');
          await applyMemberChange(member, { removed: true });
        }
        else showNotification(res?.error || tr('Xóa thành viên thất bại'), 'error');
      } else {
        const res = await ipc.zalo?.removeUserFromGroup({ auth, userId: member.userId, groupId });
        if (res?.success) { showNotification(tr('Đã xóa thành viên'), 'success'); await applyMemberChange(member, { removed: true }); }
        else showNotification(extractApiError(res, tr('Xóa thành viên thất bại')), 'error');
      }
    } catch (e: any) { showNotification(extractApiError(e, tr('Xóa thành viên thất bại')), 'error'); }
    setCtxMember(null);
  };

  const handleMakeDeputy = async (member: GroupMember) => {
    const auth = getAuth();
    if (!auth) return;
    const isDeputy = groupRoleKind(member.role, channel) === 'admin';
    const nextRole = isDeputy ? 0 : groupAdminRole(channel);
    try {
      if (isNonZalo(channel)) {
        const adapter = getAdapter(channel);
        const res = await (adapter as any).promoteMember({ accountId: myAccountId, threadId: groupId, userId: member.userId, isAdmin: !isDeputy });
        if (res?.success) { showNotification(isDeputy ? tr('Đã xóa quyền admin') : tr('Đã cấp quyền admin'), 'success'); await applyMemberChange(member, { role: nextRole }); }
        else showNotification(res?.error || tr('Thao tác thất bại'), 'error');
        setCtxMember(null);
        return;
      }
      const res = isDeputy
        ? await ipc.zalo?.removeGroupDeputy({ auth, userId: member.userId, groupId })
        : await ipc.zalo?.addGroupDeputy({ auth, userId: member.userId, groupId });
      if (res?.success) { showNotification(isDeputy ? tr('Đã xóa phó nhóm') : tr('Đã thêm phó nhóm'), 'success'); await applyMemberChange(member, { role: nextRole }); }
      else showNotification(extractApiError(res, tr('Thao tác thất bại')), 'error');
    } catch (e: any) { showNotification(extractApiError(e, tr('Thao tác thất bại')), 'error'); }
    setCtxMember(null);
  };

  const handleBlockMember = async (member: GroupMember) => {
    const ok = await showConfirm({
      title: tr('Chặn {{v1}} khỏi nhóm?', { v1: member.displayName || member.userId }),
      message: tr('Thành viên sẽ bị chặn và không thể tham gia nhóm này.'),
      confirmText: tr('Chặn'),
      variant: 'danger',
    });
    if (!ok) return;
    const auth = getAuth();
    if (!auth) return;
    try {
      if (isNonZalo(channel)) {
        const adapter = getAdapter(channel);
        const res = await (adapter as any).removeMember({ accountId: myAccountId, threadId: groupId, userId: member.userId });
        if (res?.success) { showNotification(tr('Đã chặn thành viên'), 'success'); await applyMemberChange(member, { removed: true }); }
        else if (res?.code === 'NOT_PARTICIPANT') {
          showNotification(tr('{{name}} đã rời nhóm từ trước', { name: member.displayName || member.userId }), 'info');
          await applyMemberChange(member, { removed: true });
        }
        else showNotification(res?.error || tr('Chặn thành viên thất bại'), 'error');
        setCtxMember(null);
        return;
      }
      const res = await ipc.zalo?.addGroupBlockedMember({ auth, userId: member.userId, groupId });
      if (res?.success) { showNotification(tr('Đã chặn thành viên'), 'success'); await applyMemberChange(member, { removed: true }); }
      else showNotification(extractApiError(res, tr('Chặn thành viên thất bại')), 'error');
    } catch (e: any) { showNotification(extractApiError(e, tr('Chặn thành viên thất bại')), 'error'); }
    setCtxMember(null);
  };

  const officialCount = Number(groupInfo?.memberCount || 0);
  const shownTotal = total ?? 0;
  const activeTotal = Math.max(0, shownTotal - leftTotal);
  const leftSuffix = !query && leftTotal > 0 ? ` · ${broadcast ? tr('{{count}} đã bỏ theo dõi', { count: leftTotal }) : tr('{{count}} đã rời nhóm', { count: leftTotal })}` : '';
  const shownCount = officialCount > activeTotal ? `${activeTotal} / ${officialCount}` : activeTotal;
  const countLabel = (query
    // While searching, people who left are still listed: count every match, not only the active ones
    ? tr('Kết quả tìm kiếm ({{shownTotal}})', { shownTotal })
    : broadcast ? tr('Người theo dõi ({{count}})', { count: shownCount }) : tr('Danh sách thành viên ({{v1}})', { v1: shownCount })) + leftSuffix;
  const hasMore = total !== null && rows.length < total;

  return (
    <div className="w-72 h-full flex-shrink-0 bg-card border-l border-border flex flex-col overflow-hidden">
      <div className="flex items-center gap-1 px-3 py-3 border-b border-border">
        <button onClick={onBack} className="p-1 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors flex-shrink-0 press-sm">
          <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
        <span className="text-sm font-semibold text-foreground flex-1 text-center">{broadcast ? tr('Người theo dõi') : tr('Thành viên')}</span>
        {/* Add member */}
        {((channelCap?.supportsInviteToGroup ?? true) || isFacebookCh(channelCap?.id)) && (
          <button
            title={broadcast ? tr('Mời người theo dõi') : tr('Thêm thành viên')}
            onClick={() => setAddMemberOpen(true)}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-muted text-muted-foreground hover:text-foreground transition-colors flex-shrink-0 press-sm"
          >
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/>
              <line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/>
            </svg>
          </button>
        )}

        {/* Reload member info (API) */}
        {(channelCap?.supportsGroupReload ?? true) && <button
          title={tr('Tải lại thành viên từ Zalo / Telegram')}
          onClick={handleReload}
          disabled={reloading || apiSyncing}
          className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-muted text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50 flex-shrink-0 press-sm"
        >
          <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            className={reloading || apiSyncing ? 'animate-spin' : ''}>
            <path d="M23 4v6h-6"/><path d="M1 20v-6h6"/>
            <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>
          </svg>
        </button>}
      </div>

      <div className="px-3 pb-2 pt-2">
        <Input value={search} onChange={e => setSearch(e.target.value)}
          placeholder={broadcast ? tr('Tìm người theo dõi...') : tr('Tìm thành viên...')}
          className="w-full" />
      </div>

      <div className="px-4 pb-1 flex items-center gap-2">
        <span className="text-xs text-muted-foreground font-medium flex-1 min-w-0 truncate">{countLabel}</span>
        {(listLoading || apiSyncing) && <Spinner size={3} />}
      </div>
      {apiSyncing && firstMembersSync && (
        <p className="px-4 pb-1 text-11 text-subtle-foreground">{tr('Đang đồng bộ thành viên lần đầu…')}</p>
      )}
      {/* Group hides its member list (Zalo returns only part of it) and the scan is not agreed to: offer the scan, ask before sending */}
      {isZaloCh(channel) && !hiddenScanConsent.granted && !query && total !== null && officialCount > activeTotal && (
        <div className="mx-3 mb-1 flex items-center gap-2 rounded-lg bg-muted px-2.5 py-1.5 text-11 text-muted-foreground">
          <span className="min-w-0 flex-1">{trx('Thiếu {{v1}} thành viên (nhóm ẩn danh sách)?', { v1: officialCount - activeTotal })}</span>
          <button
            type="button"
            disabled={hiddenScanning}
            onClick={async () => {
              setHiddenScanning(true);
              try { await syncMembers({ askConsent: true }); } finally { setHiddenScanning(false); }
            }}
            className="shrink-0 font-medium text-primary underline-offset-2 hover:underline disabled:opacity-50"
          >
            {hiddenScanning ? tr('Đang quét…') : tr('Quét đủ')}
          </button>
        </div>
      )}
      {listError && (
        <div className="mx-3 mb-1 flex items-center gap-2 rounded-lg bg-destructive/10 px-2.5 py-1.5 text-11 text-destructive">
          <span className="flex-1 min-w-0">{listError}</span>
          <button onClick={() => { void reloadList(); }} className="shrink-0 font-medium underline-offset-2 hover:underline">{tr('Thử lại')}</button>
        </div>
      )}

      <div ref={scrollRef} onScroll={onListScroll} className="flex-1 overflow-y-auto">
        {visibleRows.map(m => {
          const kind = groupRoleKind(m.role, channel);
          const hasLeft = !!m.leftAt;
          const statusText = hasLeft ? (broadcast ? tr('Đã bỏ theo dõi') : tr('Đã rời nhóm')) : getStatusText(m);
          const avatarSrc = m.avatar ? toLocalMediaUrl(m.avatar) : '';
          return (
            <div key={m.userId} className="flex items-center gap-2 px-3 py-2 hover:bg-muted transition-colors group">
              {/* Avatar - clickable */}
              <button
                onClick={(e) => onShowProfile?.(m.userId, e.clientX, e.clientY)}
                className={`pv-avatar flex-shrink-0 focus:outline-none hover:opacity-80 transition-opacity${hasLeft ? ' opacity-60' : ''}`}
              >
                {avatarSrc ? (
                  <img src={avatarSrc} alt="" loading="lazy" className="w-9 h-9 rounded-full object-cover"
                    onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                ) : (
                  <PeerInitials id={m.userId} name={m.displayName} className="w-9 h-9 text-xs" />
                )}
              </button>
              <div className={`flex-1 min-w-0${hasLeft ? ' opacity-60' : ''}`}>
                <p className="pv-name text-sm text-foreground truncate">{m.displayName || m.userId}</p>
                {statusText && (
                  <p className={`text-11 truncate ${!hasLeft && statusText === 'Đang online' ? 'text-green-400' : 'text-subtle-foreground'}`}>
                    {statusText === 'Đang online' ? tr('Đang online') : statusText}
                  </p>
                )}
                {!hasLeft && kind !== 'member' && (
                  <div className="flex items-center gap-1">
                    {kind === 'owner' && <span className="text-11 bg-yellow-600/30 text-yellow-400 px-1.5 rounded">{broadcast ? tr('Chủ kênh') : groupRoleLabel(kind, channel)}</span>}
                    {kind === 'admin' && <span className="text-11 bg-blue-600/30 text-blue-400 px-1.5 rounded">{groupRoleLabel(kind, channel)}</span>}
                  </div>
                )}
              </div>
              {isTelegram && !hasLeft && m.userId !== myAccountId && (
                <TelegramMemberMenu view={telegramManage} member={m}
                  onProfile={(x, y) => onShowProfile?.(m.userId, x, y)} onAction={telegramActions.run} />
              )}
              {/* Context menu - admin only, not for group owner or people who already left */}
              {!isTelegram && !hasLeft && isAdmin && (channelCap?.supportsGroupAdmin ?? true) && kind !== 'owner' && m.userId !== myAccountId && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    setCtxPos({ top: rect.top, left: rect.left - scalePx(196) });
                    setCtxMember(m);
                  }}
                  className="opacity-0 group-hover:opacity-100 p-1 rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground transition-[color,background-color,border-color,opacity] press-sm">
                  <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="currentColor">
                    <circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>
                  </svg>
                </button>
              )}
            </div>
          );
        })}
        {hasMore && (
          <div className="flex justify-center py-3">
            {listLoading
              ? <Spinner size={4} />
              : <button onClick={() => { void loadMore(); }} className="text-xs text-blue-500 hover:underline">{tr('Tải thêm thành viên')}</button>}
          </div>
        )}
        {total === 0 && !listLoading && !apiSyncing && (
          <p className="text-xs text-muted-foreground text-center py-8">{query ? tr('Không tìm thấy thành viên') : tr('Không có thành viên')}</p>
        )}
        {total === null && !listError && (
          <div className="flex justify-center py-8"><Spinner size={5} /></div>
        )}
      </div>

      {/* Context menu for admin actions */}
      {ctxMember && (
        <div ref={ctxRef}
          className="fixed z-50 bg-card border border-border rounded-xl shadow-2xl py-1 min-w-[11.25rem]"
          style={{ top: ctxPos?.top ?? 200, left: Math.max(4, ctxPos?.left ?? 200) }}>
          <div className="px-3 py-2 border-b border-border">
            <p className="text-sm text-foreground font-medium">{ctxMember.displayName || ctxMember.userId}</p>
          </div>
          <button onClick={() => { onShowProfile?.(ctxMember.userId, (ctxPos?.left ?? 0) + 200, ctxPos?.top ?? 0); setCtxMember(null); }}
            className="w-full flex items-center gap-2 px-3 py-2 text-sm text-foreground/80 hover:bg-muted hover:text-foreground text-left">{trx('<0/> Xem thông tin', { 0: <UserIcon className="w-4 h-4 inline" /> })}
          </button>
          <button onClick={() => handleMakeDeputy(ctxMember)}
            className="w-full flex items-center gap-2 px-3 py-2 text-sm text-foreground/80 hover:bg-muted hover:text-foreground text-left">
            {groupRoleKind(ctxMember.role, channel) === 'admin' ? <>{trx('<0/> Xóa phó nhóm', { 0: <ArrowDownIcon className="w-4 h-4 inline" /> })}</> : <>{trx('<0/> Đặt làm phó nhóm', { 0: <ArrowUpIcon className="w-4 h-4 inline" /> })}</>}
          </button>
          <button onClick={() => handleBlockMember(ctxMember)}
            className="w-full flex items-center gap-2 px-3 py-2 text-sm text-orange-400 hover:bg-muted text-left">{trx('<0/> Chặn khỏi nhóm', { 0: <CloseIcon className="w-4 h-4 inline" /> })}
          </button>
          <button onClick={() => handleRemoveMember(ctxMember)}
            className="w-full flex items-center gap-2 px-3 py-2 text-sm text-red-400 hover:bg-red-900/30 text-left">{trx('<0/> Xóa khỏi nhóm', { 0: <TrashIcon className="w-4 h-4 inline" /> })}
          </button>
          <button onClick={() => setCtxMember(null)}
            className="w-full flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground hover:bg-muted text-left">
            {tr('✕ Đóng')}
          </button>
        </div>
      )}

      {telegramActions.forms}

      {addMemberOpen && (
        <AddMemberToGroupModal
          groupId={groupId}
          groupName={groupInfo?.name || groupId}
          channel={channel}
          existingMemberIds={groupInfo?.members?.map(m => m.userId) || []}
          onClose={() => setAddMemberOpen(false)}
          onAdded={() => { void onApiSync().finally(() => { void reloadRef.current(); }); }}
        />
      )}
    </div>
  );
}

// ─── ManagePanel ──────────────────────────────────────────────────────────────
export function ManagePanel({ groupInfo, groupId, onBack, myAccountId, asModal, channel }: {
  groupInfo: CachedGroupInfo | null;
  groupId: string;
  onBack: () => void;
  myAccountId: string;
  asModal?: boolean;
  channel?: string;
}) {
  const { getActiveAccount, activeAccountId } = useAccountStore(useShallow(s => ({
    getActiveAccount: s.getActiveAccount, activeAccountId: s.activeAccountId, accounts: s.accounts,
  })));
  const { showNotification } = useAppStore(useShallow(s => ({
    showNotification: s.showNotification,
  })));
  const [settings, setSettings] = useState<Record<string, any>>(groupInfo?.settings || {});
  const [groupLink, setGroupLink] = useState<string>('');
  const [loadingLink, setLoadingLink] = useState(false);

  // Zalo: 2 = group owner, 1 = deputy; Telegram is the reverse: always read through shared/chat/groupMemberRoles
  const myRoleKind = myGroupRoleKind(groupInfo, myAccountId, channel);
  const isAdmin = myRoleKind !== 'member';
  const isOwner = myRoleKind === 'owner';

  const getAuth = () => {
    const acc = getActiveAccount();
    if (!acc) return null;
    return buildZaloAuth(acc, activeAccountId);
  };

  const ch = channel || CHANNEL.ZALO;
  const isZalo = isZaloCh(ch);
  const isTelegram = isTelegramCh(ch);

  /** Extract link from various API response shapes */
  const extractLink = (res: any): string =>
    res?.response?.data?.link
    || res?.response?.link
    || res?.response?.data?.info?.group_link
    || res?.response?.info?.group_link
    || '';

  // Auto-load the group link on mount. The other channels read theirs in their own panel: never ask the Zalo API for it
  useEffect(() => {
    if (!groupId || isTelegram || isWhatsAppCh(ch) || isInstagramCh(ch)) return;
    setLoadingLink(true);
    const auth = getAuth();
    if (!auth) { setLoadingLink(false); return; }
    ipc.zalo?.getGroupLinkDetail({ auth, groupId })
      .then((res: any) => {
        const link = extractLink(res);
        if (link) setGroupLink(link);
      })
      .catch(() => {})
      .finally(() => setLoadingLink(false));
  }, [groupId]);

  // Listen for new_link event to update link in real-time
  useEffect(() => {
    const unsub = ipc.on('event:groupEvent', (data: any) => {
      if (data.groupId !== groupId || data.eventType !== 'new_link') return;
      const d = data.data?.data || data.data || {};
      const link = d.link || d.inviteLink || d.groupLink || d.linkJoin || d.info?.group_link || '';
      if (link) setGroupLink(link);
    });
    return () => unsub();
  }, [groupId]);

  useEffect(() => {
    if (groupInfo?.settings) setSettings(groupInfo.settings);
  }, [groupInfo]);

  const handleToggleSetting = async (key: string, current: any) => {
    if (!isZalo) { showNotification(tr('Tính năng chưa hỗ trợ cho kênh này'), 'info'); return; }
    const auth = getAuth();
    if (!auth) return;
    const newVal = current ? 0 : 1;
    const oldSettings = { ...settings };           // snapshot BEFORE toggle for EventBroadcaster seed
    const newSettings = { ...settings, [key]: newVal };
    setSettings(newSettings);
    try {
      const res = await ipc.zalo?.updateGroupSettings({
        auth,
        settings: JSON.stringify(newSettings),
        groupId,
        oldSettings: JSON.stringify(oldSettings),  // seed cache so update_setting event can show text
      });
      if (!res?.success) {
        setSettings(oldSettings); // revert
        showNotification(tr('Lỗi cập nhật cài đặt'), 'error');
      }
    } catch { setSettings(oldSettings); }
  };

  const handleGetGroupLink = async () => {
    setLoadingLink(true);
    try {
      const auth = getAuth();
      if (!auth) { setLoadingLink(false); return; }
      const res = await ipc.zalo?.getGroupLinkDetail({ auth, groupId });
      const link = extractLink(res);
      if (link) { setGroupLink(link); }
      else {
        const enRes = await ipc.zalo?.enableGroupLink({ auth, groupId });
        const newLink = extractLink(enRes);
        setGroupLink(newLink || tr('Không lấy được link'));
      }
    } catch (e: any) { showNotification(extractApiError(e, tr('Lấy link nhóm thất bại')), 'error'); }
    finally { setLoadingLink(false); }
  };

  const handleDisable = async () => {
    const auth = getAuth();
    if (!auth) return;
    try {
      await ipc.zalo?.disableGroupLink({ auth, groupId });
      setGroupLink('');
      showNotification(tr('Đã tắt link nhóm'), 'success');
    } catch {}
  };

  const handleDisperseGroup = async () => {
    const ok = await showConfirm({
      title: tr('Giải tán nhóm này?'),
      message: tr('Hành động này không thể hoàn tác. Toàn bộ thành viên sẽ bị xóa khỏi nhóm.'),
      confirmText: tr('Giải tán'),
      variant: 'danger',
    });
    if (!ok) return;
    const auth = getAuth();
    if (!auth) return;
    try {
      const res = await ipc.zalo?.disperseGroup({ auth, groupId });
      if (res?.success) {
        showNotification(tr('Đã giải tán nhóm'), 'success');
        if (activeAccountId) {
          const chatState = useChatStore.getState();
          chatState.removeContact(activeAccountId, groupId);
          chatState.setActiveThread(null);
        }
        onBack();
      } else {
        showNotification(extractApiError(res, tr('Giải tán nhóm thất bại')), 'error');
      }
    } catch (e: any) { showNotification(extractApiError(e, tr('Giải tán nhóm thất bại')), 'error'); }
  };

  if (isInstagramCh(ch)) {
    return <IgGroupManagePanel accountId={myAccountId} groupId={groupId} onBack={onBack} asModal={asModal} />;
  }
  if (isWhatsAppCh(ch)) {
    return <WaGroupManagePanel accountId={myAccountId} groupId={groupId} onBack={onBack} asModal={asModal} isAdminHint={isAdmin} />;
  }

  if (isTelegram) {
    return <TelegramManagePanel key={`${myAccountId}:${groupId}`} accountId={myAccountId} chatId={groupId} channel={ch} onBack={onBack} asModal={asModal} />;
  }

  const SETTINGS_LIST = isZalo ? [
    { key: 'blockName',       label: tr('Thay đổi tên & ảnh đại diện của nhóm'),                   inverted: true  },
    { key: 'setTopicOnly',    label: tr('Ghim tin nhắn, ghi chú, bình chọn lên đầu hội thoại'),    inverted: true  },
    { key: 'lockCreatePost',  label: tr('Tạo mới ghi chú, nhắc hẹn'),                              inverted: true  },
    { key: 'lockCreatePoll',  label: tr('Tạo mới bình chọn'),                                      inverted: true  },
    { key: 'lockSendMsg',     label: tr('Gửi tin nhắn'),                                           inverted: true  },
  ] : [];

  return (
    <div className={asModal ? 'flex flex-col w-full h-full overflow-y-auto' : 'w-72 h-full flex-shrink-0 bg-card border-l border-border flex flex-col overflow-y-auto'}>
      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-3 border-b border-border">
        <button onClick={onBack} className="p-1 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground press-sm">
          <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
        <span className="text-sm font-semibold text-foreground flex-1 text-center pr-6">{tr('Quản lý nhóm')}</span>
      </div>

      {/* Member permissions + settings — Zalo only */}
      {isZalo && getCapability(ch as Channel).supportsGroupLock && (
      <>
      <div className="px-4 py-3">
        {!isAdmin && (
          <p className="text-xs text-orange-400 mb-2 flex items-center gap-1">
            <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
            {tr('Bạn không có quyền thay đổi cài đặt nhóm')}
          </p>
        )}
        <p className="text-xs text-muted-foreground mb-3 font-medium">{tr('Cho phép các thành viên trong nhóm:')}</p>
        <div className="space-y-3">
          {SETTINGS_LIST.map(s => {
            const val = settings[s.key];
            const isOn = s.inverted ? !val : !!val;
            return (
              <div key={s.key} className="flex items-center justify-between gap-2">
                <span className={`text-sm flex-1 leading-tight ${isAdmin ? 'text-foreground/80' : 'text-muted-foreground'}`}>{s.label}</span>
                <Switch
                  checked={isOn}
                  onCheckedChange={() => isAdmin && handleToggleSetting(s.key, val)}
                  disabled={!isAdmin}
                  aria-label={s.label}
                  className="flex-shrink-0"
                />
              </div>
            );
          })}
        </div>
      </div>

      <div className="border-t border-border px-4 py-3 space-y-2">
        <p className="text-xs text-muted-foreground font-medium mb-2">{tr('Chế độ phê duyệt thành viên mới')}</p>
        <div className="flex items-center justify-between">
          <span className={`text-sm ${isAdmin ? 'text-foreground/80' : 'text-muted-foreground'}`}>{tr('Bật phê duyệt')}</span>
          <Switch
            checked={!!settings.joinAppr}
            onCheckedChange={() => isAdmin && handleToggleSetting('joinAppr', settings.joinAppr)}
            disabled={!isAdmin}
            aria-label={tr('Bật phê duyệt')}
          />
        </div>
        <div className="flex items-center justify-between">
          <span className={`text-sm ${isAdmin ? 'text-foreground/80' : 'text-muted-foreground'}`}>{tr('Đánh dấu tin nhắn từ trưởng/phó nhóm')}</span>
          <Switch
            checked={!!settings.signAdminMsg}
            onCheckedChange={() => isAdmin && handleToggleSetting('signAdminMsg', settings.signAdminMsg)}
            disabled={!isAdmin}
            aria-label={tr('Đánh dấu tin nhắn từ trưởng/phó nhóm')}
          />
        </div>
        <div className="flex items-center justify-between">
          <span className={`text-sm ${isAdmin ? 'text-foreground/80' : 'text-muted-foreground'}`}>{tr('Cho phép thành viên mới đọc tin nhắn gần nhất')}</span>
          <Switch
            checked={!!settings.enableMsgHistory}
            onCheckedChange={() => isAdmin && handleToggleSetting('enableMsgHistory', settings.enableMsgHistory)}
            disabled={!isAdmin}
            aria-label={tr('Cho phép thành viên mới đọc tin nhắn gần nhất')}
          />
        </div>
      </div>
      </>
      )}

      {/* Pending join requests: visible to admins when joinAppr is on */}
      <PendingMembersSection groupId={groupId} isAdmin={isAdmin} channel={channel || CHANNEL.ZALO} accountId={myAccountId} />

      {/* Auto-delete messages on Zalo (ZL-05): Deplao still keeps the messages */}
      {isZalo && myAccountId && groupId && (
        <ZaloAutoDeleteSection accountId={myAccountId} threadId={groupId} isGroup />
      )}

      {/* Group link */}
      {getCapability(ch as Channel).supportsGroupLink && <div className="border-t border-border px-4 py-3 space-y-2">
        <p className="text-xs text-muted-foreground font-medium">{tr('Link tham gia nhóm')}</p>
        {groupLink ? (
          <div className="flex items-center gap-2">
            <Input controlSize="sm" value={groupLink} readOnly className="flex-1 truncate" />
            <button onClick={() => { navigator.clipboard.writeText(groupLink); showNotification(tr('Đã sao chép link'), 'success'); }}
              className="text-xs bg-blue-600 hover:bg-blue-700 text-white px-2 py-1 rounded-lg press">{tr('Sao chép')}</button>
            <button onClick={handleDisable} className="text-xs bg-muted hover:bg-accent text-foreground/80 px-2 py-1 rounded-lg press">{trc('nút', 'Tắt')}</button>
          </div>
        ) : (
          <button onClick={handleGetGroupLink} disabled={loadingLink}
            className="w-full py-2 rounded-xl bg-muted hover:bg-accent text-sm text-foreground/80 flex items-center justify-center gap-2">
            {loadingLink ? (
              <Spinner size={4} />
            ) : (
              <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"/>
                <path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/>
              </svg>
            )}
            {tr('Cho phép dùng link tham gia nhóm')}
          </button>
        )}
      </div>}

      {/* Danger zone - owner only, Zalo only */}
      {isOwner && isZalo && (
        <div className="border-t border-border px-4 py-3 mt-auto space-y-2">
          <button
            onClick={() => setPanelViewBlocked()}
            className="w-full flex items-center gap-2 px-3 py-2.5 rounded-xl bg-muted hover:bg-accent text-sm text-foreground/80 transition-colors press">
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/>
              <line x1="20" y1="8" x2="14" y2="14"/>
            </svg>
            {tr('Chặn khỏi nhóm')}
          </button>
          <button
            onClick={handleDisperseGroup}
            className="w-full py-2.5 rounded-xl bg-red-900/30 hover:bg-red-900/50 text-sm text-red-400 font-medium border border-red-800/50 transition-colors">
            {tr('Giải tán nhóm')}
          </button>
        </div>
      )}
    </div>
  );

  function setPanelViewBlocked() {
    showNotification(tr('Chức năng xem danh sách bị chặn'), 'info');
  }
}
