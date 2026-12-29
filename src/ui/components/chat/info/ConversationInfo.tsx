import React, { useEffect, useRef, useState } from 'react';
import { useChatStore } from '@/store/chat/chatStore';
import { useShallow } from 'zustand/react/shallow';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import DataAccessor, { isReadFailure } from '@/lib/data/DataAccessor';
import { LOCAL_PIN_CHANGED_EVENT } from '@/lib/chat/realtime/relayUiEvents';
import { useEmployeeResync } from '@/hooks/accounts/useEmployeeResync';
import ipc, { buildZaloAuth } from '@/lib/ipc';
import PhoneDisplay from '../../common/inputs/PhoneDisplay';
import { CreateGroupModal } from '../groups/GroupModals';
import GroupInfoPanel from '../groups/GroupInfoPanel';
import MediaSection, { MediaDetailPanel, MediaTab } from './MediaSection';
import PersonDetails from './PersonDetails';
import { UserActionSection } from './ConversationActions';
import { extractUserProfile } from '../../../../utils/zalo/profileUtils';
import { fetchAllAliases } from '@/lib/zalo/zaloAliasUtils';
import { Spinner } from '@/components/common/PageLoading';
import GroupAvatar from '../../common/avatars/GroupAvatar';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { getCapability, channelSupports, type Channel } from '../../../../configs/channels/channelConfig';
import { CHANNEL, isZalo as isZaloCh, isNonZalo, isFacebook, isFacebookPage, isTelegram as isTelegramCh, resolveChannel } from '@/lib/channels/channelHelper';
import { syncFacebookMute } from '@/lib/chat/facebook/facebookThreadSync';
import { fetchContactInfo } from '@/hooks/chat/useZaloEvents';
import { BellIcon, BellOffIcon, CloudIcon, PushPinIcon, UsersIcon } from '@/components/common/icons';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import ZaloPresenceLine from '../zalo/presence/ZaloPresenceLine';
import ZaloAutoDeleteSection from '../zalo/ZaloAutoDeleteSection';
import { FbpCustomerProfile } from '../facebookPage/FbpCustomerProfile';
import { FbpCustomerThreads } from '../facebookPage/comments/FbpCustomerThreads';
import { MY_DOCUMENTS_NAME, isMyDocumentsThread, isSavedMessagesAccount } from '@/lib/chat/zalo/myDocuments';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { Input } from '@/components/ui';

function muteUntilToDuration(until: number): number | string {
  if (until === 0) return -1;
  const remainSec = Math.round((until - Date.now()) / 1000);
  if (Math.abs(remainSec - 3600) <= 300) return 3600;
  if (Math.abs(remainSec - 14400) <= 300) return 14400;
  const t = new Date(until);
  if (t.getHours() === 8 && t.getMinutes() === 0) return 'until8AM';
  return remainSec > 0 ? remainSec : -1;
}



export default function ConversationInfo() {
  const { activeThreadId, activeThreadType, contacts } = useChatStore(useShallow(s => ({
    activeThreadId: s.activeThreadId, activeThreadType: s.activeThreadType, contacts: s.contacts,
  })));
  const { activeAccountId } = useAccountStore(useShallow(s => ({
    activeAccountId: s.activeAccountId,
  })));

  const contactList = activeAccountId ? (contacts[activeAccountId] || []) : [];
  const contact = contactList.find((c) => c.contact_id === activeThreadId);
  const isGroup = activeThreadType === 1 || contact?.contact_type === 'group';

  if (isGroup) return <GroupInfoPanel />;
  return <UserConversationInfo />;
}

// ─── UserConversationInfo ─────────────────────────────────────────────────────
function UserConversationInfo() {
  const { activeThreadId, activeThreadType, contacts, updateContact } = useChatStore(useShallow(s => ({
    activeThreadId: s.activeThreadId, activeThreadType: s.activeThreadType, contacts: s.contacts,
    updateContact: s.updateContact,
  })));
  const { activeAccountId, getActiveAccount } = useAccountStore(useShallow(s => ({
    activeAccountId: s.activeAccountId, getActiveAccount: s.getActiveAccount, accounts: s.accounts,
  })));
  const { showNotification, setMuted, clearMuted, isMuted: isMutedFn } = useAppStore(useShallow(s => ({
    showNotification: s.showNotification, setMuted: s.setMuted, clearMuted: s.clearMuted, isMuted: s.isMuted,
    mutedThreads: s.mutedThreads,
  })));

  const [isPinned, setIsPinned] = useState(false);
  const [isLocalPinned, setIsLocalPinned] = useState(false);
  const [editingAlias, setEditingAlias] = useState(false);
  const [aliasValue, setAliasValue] = useState('');
  const [hovering, setHovering] = useState(false);
  const [muteDropdownOpen, setMuteDropdownOpen] = useState(false);
  const [muteDropdownPos, setMuteDropdownPos] = useState<{ top: number; left: number } | null>(null);
  const muteRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(false);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [mediaDetailTab, setMediaDetailTab] = useState<MediaTab | null>(null);
  const [showMutualGroups, setShowMutualGroups] = useState(false);
  const [mutualGroups, setMutualGroups] = useState<{ groupId: string; name: string; avatar: string }[]>([]);
  const [mutualGroupsLoading, setMutualGroupsLoading] = useState(false);
  // isFriendDB: checked directly from the friends table in the DB (more reliable than contact.is_friend)
  const [isFriendDB, setIsFriendDB] = useState<boolean | null>(null);
  const [aliasRefreshing, setAliasRefreshing] = useState(false);
  const contactList = activeAccountId ? (contacts[activeAccountId] || []) : [];
  const contact = contactList.find((c) => c.contact_id === activeThreadId);
  // The real channel of the conversation (resolveChannel): a Telegram / Facebook account → that account's channel, even when the old row says
  // 'zalo', or the pinned conversation is not yet in the store
  const activeAccount = getActiveAccount();
  const effectiveChannel = resolveChannel(contact, activeAccount);
  const channelCap = getCapability(effectiveChannel);
  const effectiveChannelCap = channelCap;
  // Real Zalo 1:1 conversation (not a group / yourself / My Documents): access status (ZL-01), auto-delete messages (ZL-05)
  const zaloDirect = isZaloCh(effectiveChannel) && !!activeAccountId && !!activeThreadId
    && contact?.contact_type !== 'group' && activeThreadId !== activeAccountId
    && !isMyDocumentsThread((activeAccount || {}) as any, activeThreadId);
  // Telegram: Saved Messages (the conversation with yourself) carries your own name + image → My Documents + cloud, as in Zalo
  const savedMessages = isSavedMessagesAccount(activeAccount as any) && isMyDocumentsThread(activeAccount as any, activeThreadId);
  const canEditAlias = channelCap.supportsAlias && !savedMessages;
  // Display: prefer alias → display_name
  const displayName = savedMessages ? MY_DOCUMENTS_NAME : (contact?.alias || contact?.display_name || activeThreadId || '');
  const avatarUrl = savedMessages ? '' : (contact?.avatar_url || '');

  // Check the friends table every time the thread changes
  useEffect(() => {
    setIsFriendDB(null);
    if (!activeAccountId || !activeThreadId) return;
    DataAccessor.isFriend({ zaloId: activeAccountId, userId: activeThreadId })
      // A read error (employee: Boss connection lost) ≠ "not a friend": use the flag on the conversation, as on an IPC error
      .then((res: any) => setIsFriendDB(isReadFailure(res) ? !!(contact?.is_friend) : !!res?.isFriend))
      .catch(() => setIsFriendDB(!!(contact?.is_friend)));
  }, [activeAccountId, activeThreadId]);
  // Initialize aliasValue from the alias (not display_name) when the thread changes
  useEffect(() => {
    setAliasValue(contact?.alias || '');
  }, [activeThreadId, contact?.alias]);

  const getAuth = () => {
    const acc = getActiveAccount();
    if (!acc) return null;
    return buildZaloAuth(acc, activeAccountId);
  };

  // Load pin status on mount / thread change
  useEffect(() => {
    if (!activeAccountId || !activeThreadId) return;
    loadPinStatus();
    // Always load local pin status regardless of channel
    DataAccessor.getLocalPinnedConversations({ zaloId: activeAccountId })
      .then((res: any) => setIsLocalPinned((res?.threadIds || []).includes(activeThreadId)))
      .catch(() => {});
  }, [activeAccountId, activeThreadId]);

  // The in-app pin of the open conversation changed elsewhere (Boss / another employee / ConversationList: relay
  // db:pinnedConversationChanged → 'local-pin-changed' with threadId + isPinned)
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail || typeof detail.isPinned !== 'boolean') return;
      if (String(detail.zaloId || '') !== String(activeAccountId || '') || String(detail.threadId || '') !== String(activeThreadId || '')) return;
      setIsLocalPinned(detail.isPinned);
    };
    window.addEventListener(LOCAL_PIN_CHANGED_EVENT, handler);
    return () => window.removeEventListener(LOCAL_PIN_CHANGED_EVENT, handler);
  }, [activeAccountId, activeThreadId]);

  // Employee mode: Boss connection restored → re-read the in-app pin flag (a change made while the connection was lost has no event).
  // A read error or the conversation changed → keep the flag currently shown.
  useEmployeeResync(() => {
    const accountId = useAccountStore.getState().activeAccountId;
    const threadId = useChatStore.getState().activeThreadId;
    if (!accountId || !threadId) return;
    return DataAccessor.getLocalPinnedConversations({ zaloId: accountId }).then((res: any) => {
      if (isReadFailure(res)) return;
      if (useAccountStore.getState().activeAccountId !== accountId || useChatStore.getState().activeThreadId !== threadId) return;
      setIsLocalPinned((res?.threadIds || []).map(String).includes(String(threadId)));
    }).catch(() => {});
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

  // ── Auto-fetch user info when opening a conversation that has no info yet ──────────
  useEffect(() => {
    if (!activeAccountId || !activeThreadId) return;
    if (activeThreadType === 1) return; // Group - not applicable

    const ctList = useChatStore.getState().contacts[activeAccountId] || [];
    const ct = ctList.find((c) => c.contact_id === activeThreadId);
    if (!ct) return;

    const channel = ct.channel || CHANNEL.ZALO;
    const hasRealName = !!(ct.display_name && ct.display_name !== activeThreadId && !/^\d+$/.test(ct.display_name));
    const hasAvatar = !!ct.avatar_url;
    if (hasRealName && hasAvatar) return; // Already has enough info

    setLoading(true);
    if (isZaloCh(channel)) {
      // Use fetchContactInfo, which has a 7-day cache and alias handling
      fetchContactInfo(activeAccountId, activeThreadId)
        .finally(() => setLoading(false))
        .catch(() => {});
    } else if (isFacebook(channel)) {
      Promise.all([
        ipc.fb?.getUserInfoFacebook({ accountId: activeAccountId, userId: activeThreadId }) || Promise.resolve(null),
        /^\d+$/.test(activeThreadId)
          ? (ipc.fb?.refreshContactAvatar({ accountId: activeAccountId, userId: activeThreadId }) || Promise.resolve(null))
          : Promise.resolve(null),
      ])
        .then(([infoRes, avatarRes]) => {
          if (infoRes?.success && (infoRes.name || infoRes.avatarUrl)) {
            const patch: any = { contact_id: activeThreadId, channel: 'facebook' };
            if (infoRes.name) patch.display_name = infoRes.name;
            if (infoRes.avatarUrl) patch.avatar_url = infoRes.avatarUrl;
            useChatStore.getState().updateContact(activeAccountId!, patch);
          }
          if (avatarRes?.success && avatarRes.avatarUrl) {
            useChatStore.getState().updateContact(activeAccountId!, {
              contact_id: activeThreadId,
              avatar_url: avatarRes.avatarUrl,
            });
          }
        })
        .catch(() => {})
        .finally(() => setLoading(false));
    } else if (isTelegramCh(channel)) {
      // Telegram: contact info comes from MTProto/Bot API during message sync
      setLoading(false);
    } else {
      setLoading(false);
    }
  }, [activeAccountId, activeThreadId, activeThreadType]);

  const loadPinStatus = async () => {
    if (!channelCap.supportsPinConversation) return;
    // Only Zalo has server-side pin sync
    if (isNonZalo(effectiveChannel)) return;
    const auth = getAuth();
    if (!auth) return;
    try {
      const res = await ipc.zalo?.getPinConversations(auth);
      const convIds: string[] = res?.response?.conversations || [];
      setIsPinned(convIds.some((id: string) => id.replace(/^[ug]/, '') === activeThreadId));
    } catch {}
  };

  const handleRefresh = async () => {
    if (loading) return;
    setLoading(true);
    try {
      // Pin status only for Zalo
      if (isZaloCh(effectiveChannel)) await loadPinStatus();
      // Fetch fresh user profile via API if supported (Zalo only)
      const ch = effectiveChannel as Channel;
      if (activeAccountId && activeThreadId && channelSupports(ch, 'supportsAlias') && isZaloCh(ch)) {
        const auth = getAuth();
        if (auth) {
          try {
            const res = await ipc.zalo?.getUserInfo({ auth, userId: activeThreadId });
            const profile = res?.response?.changed_profiles?.[activeThreadId]
              || res?.response?.data?.[activeThreadId];
            if (profile) {
              const { displayName: newName, avatar: newAvatar, phone: newPhone, gender, birthday, alias: newAlias } = extractUserProfile(profile);
              // Only patch fields that have actual values - never spread undefined
              const patch: any = { contact_id: activeThreadId };
              if (newName) patch.display_name = newName;
              if (newAvatar) patch.avatar_url = newAvatar;
              if (newPhone) patch.phone = newPhone;
              if (newAlias) patch.alias = newAlias;
              if (gender !== null) patch.gender = gender;
              if (birthday) patch.birthday = birthday;
              if (newName || newAvatar || newPhone || newAlias || gender !== null || birthday) {
                updateContact(activeAccountId, patch);
                await DataAccessor.updateContactProfile({
                  zaloId: activeAccountId, contactId: activeThreadId,
                  displayName: newName, avatarUrl: newAvatar, phone: newPhone,
                  gender, birthday,
                });
                // Save the alias to the DB (its own field, does not overwrite display_name)
                if (newAlias) {
                  DataAccessor.setContactAlias({
                    zaloId: activeAccountId,
                    contactId: activeThreadId,
                    alias: newAlias,
                  }).catch(() => {});
                }
              }
            }
          } catch {}
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const handleMuteWithTime = (until: number) => {
    if (!activeAccountId || !activeThreadId) return;
    setMuted(activeAccountId, activeThreadId, until);
    showNotification(tr('Đã tắt thông báo'), 'success');
    setMuteDropdownOpen(false);
    if (isFacebook(effectiveChannel)) {
      syncFacebookMute(activeAccountId, activeThreadId, true, until).then(err => { if (err) showNotification(err, 'error'); });
      return;
    }
    // Call the sync API on the server (fire-and-forget): Zalo only
    if (channelCap.supportsMuteSync && isZaloCh(effectiveChannel)) {
      const auth = getAuth();
      if (auth) {
        const duration = muteUntilToDuration(until);
        ipc.zalo?.setMute({ auth, threadId: activeThreadId, threadType: 0, duration, action: 1 }).catch(() => {});
      }
    }
  };

  const handleUnmute = () => {
    if (!activeAccountId || !activeThreadId) return;
    clearMuted(activeAccountId, activeThreadId);
    showNotification(tr('Đã bật thông báo'), 'success');
    if (isFacebook(effectiveChannel)) {
      syncFacebookMute(activeAccountId, activeThreadId, false).then(err => { if (err) showNotification(err, 'error'); });
      return;
    }
    // Call the sync API on the server (fire-and-forget): Zalo only
    if (channelCap.supportsMuteSync && isZaloCh(effectiveChannel)) {
      const auth = getAuth();
      if (auth) {
        ipc.zalo?.setMute({ auth, threadId: activeThreadId, threadType: 0, action: 3 }).catch(() => {});
      }
    }
  };

  const handleTogglePin = async () => {
    if (!activeThreadId) return;
    // Non-Zalo channels OR channels without server pin: use local pin only
    if (isNonZalo(effectiveChannel) || !effectiveChannelCap.supportsPinConversation) {
      // FB / non-Zalo: use local pin only
      if (!activeAccountId) return;
      const newVal = !isLocalPinned;
      const pinRes: any = await DataAccessor.setLocalPinnedConversation({ zaloId: activeAccountId, threadId: activeThreadId, isPinned: newVal });
      // Employee: Boss refuses or connection lost → show the error, keep the old state
      if (pinRes?.success === false) {
        showNotification(tr('Không {{v1}} được: {{v2}}', { v1: newVal ? 'ghim' : tr('bỏ ghim'), v2: pinRes.error || tr('lỗi không xác định') }), 'error');
        return;
      }
      setIsLocalPinned(newVal);
      showNotification(newVal ? tr('Đã ghim trong app') : tr('Đã bỏ ghim khỏi app'), 'success');
      return;
    }
    const auth = getAuth();
    if (!auth) return;
    try {
      await ipc.zalo?.setPinConversation({
        auth,
        conversations: [{ threadId: activeThreadId, type: activeThreadType }],
        isPin: !isPinned,
      });
      setIsPinned(!isPinned);
      showNotification(isPinned ? tr('Đã bỏ ghim hội thoại') : tr('Đã ghim hội thoại'), 'success');
    } catch (e: any) {
      showNotification(tr('Lỗi: {{message}}', { message: e.message }), 'error');
    }
  };

  const handleSaveAlias = async () => {
    if (!activeThreadId) return;
    try {
      const trimmed = aliasValue.trim();
      // Channels with API alias support: sync to server. Others: save locally only.
      if (isZaloCh(effectiveChannel) && channelSupports(effectiveChannel, 'supportsAlias')) {
        const auth = getAuth();
        if (auth) {
          const res = await ipc.zalo?.changeFriendAlias({ auth, alias: trimmed, friendId: activeThreadId });
          if (res && !res.success && res.error) {
            showNotification(tr('Lỗi cập nhật biệt danh: {{error}}', { error: res.error }), 'error');
            return;
          }
        }
      }
      // Telegram/Facebook: save locally only (no server alias API)
      if (isNonZalo(effectiveChannel) && channelSupports(effectiveChannel, 'supportsAlias')) {
        // Telegram User supports editing contacts but no IPC wired yet — save locally
      }
      // Always save alias locally to DB
      if (activeAccountId) {
        useChatStore.getState().updateContact(activeAccountId, {
          contact_id: activeThreadId,
          alias: trimmed,
        });
        DataAccessor.setContactAlias({
          zaloId: activeAccountId,
          contactId: activeThreadId,
          alias: trimmed,
        }).catch(() => {});
      }
      showNotification(tr('Đã cập nhật biệt danh'), 'success');
      setEditingAlias(false);
    } catch (e: any) {
      showNotification(tr('Lỗi: {{message}}', { message: e.message }), 'error');
    }
  };

  /** Reload the alias + user info from the API: save all aliases + update the current conversation's info. */
  const handleRefreshAlias = async () => {
    if (!activeThreadId || !activeAccountId) return;
    setAliasRefreshing(true);
    try {
      if (isZaloCh(effectiveChannel) && channelSupports(effectiveChannel, 'supportsAlias')) {
        const auth = getAuth();
        if (!auth) return;
        // 1. Update all aliases from fetchAllAliases (paginated, count=200)
        const aliasItems = await fetchAllAliases(auth);
        for (const item of aliasItems) {
          if (item.alias && item.userId) {
            updateContact(activeAccountId, { contact_id: item.userId, alias: item.alias });
            DataAccessor.setContactAlias({ zaloId: activeAccountId, contactId: item.userId, alias: item.alias }).catch(() => {});
          }
        }
        // 2. Fetch the full profile (name, avatar, phone) for the current conversation
        const infoRes = await ipc.zalo?.getUserInfo({ auth, userId: activeThreadId });
        const rawProfile = infoRes?.response?.changed_profiles?.[activeThreadId]
          || infoRes?.response?.data?.[activeThreadId];
        if (rawProfile) {
          const { displayName: newName, avatar: newAvatar, phone: newPhone, gender, birthday, alias: newAlias } = extractUserProfile(rawProfile);
          const patch: any = { contact_id: activeThreadId };
          if (newName) patch.display_name = newName;
          if (newAvatar) patch.avatar_url = newAvatar;
          if (newPhone) patch.phone = newPhone;
          if (newAlias) patch.alias = newAlias;
          if (gender !== null) patch.gender = gender;
          if (birthday) patch.birthday = birthday;
          if (Object.keys(patch).length > 1) {
            updateContact(activeAccountId, patch);
            await DataAccessor.updateContactProfile({
              zaloId: activeAccountId, contactId: activeThreadId,
              displayName: newName, avatarUrl: newAvatar, phone: newPhone,
              gender, birthday,
            });
            if (newAlias) {
              DataAccessor.setContactAlias({ zaloId: activeAccountId, contactId: activeThreadId, alias: newAlias }).catch(() => {});
            }
          }
        }
      } else if (isFacebook(effectiveChannel)) {
        // Facebook only (other channels have no profile-HTML refresh): refresh the user info from the profile HTML + reload the alias from DB
        // FB: refresh the name + avatar from the profile HTML
        const fbRes = await ipc.fb?.getUserInfoFacebook({ accountId: activeAccountId, userId: activeThreadId });
        if (fbRes?.success && (fbRes.name || fbRes.avatarUrl)) {
          const patch: any = { contact_id: activeThreadId };
          if (fbRes.name) patch.display_name = fbRes.name;
          if (fbRes.avatarUrl) patch.avatar_url = fbRes.avatarUrl;
          if (Object.keys(patch).length > 1) updateContact(activeAccountId, patch);
        }
      }
    } catch {} finally {
      setAliasRefreshing(false);
    }
  };

  // Load mutual groups when the sub-panel opens
  const handleOpenMutualGroups = () => {
    if (!channelCap.supportsMutualGroups) return;
    setShowMutualGroups(true);
    if (mutualGroups.length > 0) return;
    if (!activeAccountId || !activeThreadId) return;
    // Only Zalo has mutual groups API wired
    if (isNonZalo(effectiveChannel)) { setMutualGroupsLoading(false); return; }
    const acc = getActiveAccount();
    if (!acc) return;
    const auth = buildZaloAuth(acc, activeAccountId);
    setMutualGroupsLoading(true);
    ipc.zalo?.getRelatedFriendGroup({ auth, userId: activeThreadId })
      .then((res: any) => {
        if (!res?.success || !res.response) return;
        const raw = res.response;
        let groupIds: string[] = [];
        if (raw.groupRelateds && typeof raw.groupRelateds === 'object') {
          const val = raw.groupRelateds[activeThreadId] || raw.groupRelateds['all'];
          if (Array.isArray(val)) groupIds = val;
          else if (val && typeof val === 'object') groupIds = Object.keys(val);
          else {
            const firstVal = Object.values(raw.groupRelateds)[0];
            if (Array.isArray(firstVal)) groupIds = firstVal as string[];
          }
        } else if (Array.isArray(raw.groupIds)) {
          groupIds = raw.groupIds;
        } else if (Array.isArray(raw)) {
          groupIds = raw;
        }
        const allContacts = useChatStore.getState().contacts[activeAccountId] || [];
        const groups = groupIds.map((gid: string) => {
          const cached = useAppStore.getState().groupInfoCache?.[activeAccountId]?.[gid];
          if (cached?.name) return { groupId: String(gid), name: cached.name, avatar: cached.avatar || '' };
          const gc = allContacts.find((c: any) => c.contact_id === String(gid));
          return { groupId: String(gid), name: gc?.display_name || '', avatar: gc?.avatar_url || '' };
        });
        setMutualGroups(groups);
      })
      .catch(() => {})
      .finally(() => setMutualGroupsLoading(false));
  };

  const isMuted = activeAccountId && activeThreadId ? isMutedFn(activeAccountId, activeThreadId) : false;

  // Mutual groups sub-panel
  if (showMutualGroups && activeThreadId) {
    return (
      <div className="w-72 h-full flex-shrink-0 bg-card border-l border-border flex flex-col overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-3 border-b border-border">
          <button onClick={() => setShowMutualGroups(false)}
            className="p-1 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors press-sm">
            <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polyline points="15 18 9 12 15 6"/>
            </svg>
          </button>
          <span className="text-sm font-semibold text-foreground flex-1 text-center pr-6">
            {trx('Nhóm chung ({{count}})', { count: mutualGroups.length })}
          </span>
        </div>
        <div className="flex-1 overflow-y-auto">
          {mutualGroupsLoading && mutualGroups.length === 0 && (
            <div className="flex items-center justify-center py-10">
              <Spinner size={5} />
            </div>
          )}
          {mutualGroups.map(g => (
            <button key={g.groupId}
              onClick={() => { useChatStore.getState().setActiveThread(g.groupId, 1); setShowMutualGroups(false); }}
              className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-muted/50 transition-colors text-left">
              <span className="pv-avatar flex-shrink-0">
                <GroupAvatar
                  id={g.groupId}
                  name={g.name || g.groupId}
                  avatarUrl={g.avatar}
                  groupInfo={useAppStore.getState().groupInfoCache?.[activeAccountId || '']?.[g.groupId] || null}
                  size="sm"
                />
              </span>
              <span className="pv-name text-sm text-foreground truncate flex-1">{g.name || g.groupId}</span>
              <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-muted-foreground flex-shrink-0">
                <polyline points="9 18 15 12 9 6"/>
              </svg>
            </button>
          ))}
          {!mutualGroupsLoading && mutualGroups.length === 0 && (
            <p className="text-xs text-muted-foreground text-center py-8">{tr('Không có nhóm chung')}</p>
          )}
        </div>
      </div>
    );
  }

  // Media detail: replaces the whole panel
  if (mediaDetailTab !== null && activeThreadId) {
    return (
      <MediaDetailPanel
        threadId={activeThreadId}
        activeAccountId={activeAccountId || ''}
        tab={mediaDetailTab}
        onBack={() => setMediaDetailTab(null)}
      />
    );
  }

  const isFriend = isFriendDB !== null
    ? isFriendDB
    : !!(contact?.is_friend || contact?.isFr === 1);

  // @ts-ignore
  // @ts-ignore
  return (
    <>
    <div className="w-72 h-full flex-shrink-0 bg-card border-l border-border flex flex-col overflow-y-auto">
      {/* Header */}
      <div className="flex items-center px-4 py-3 border-b border-border">
        <span className="flex-1 text-sm font-semibold text-foreground text-center">{tr('Thông tin liên hệ')}</span>
        {(channelCap.supportsAlias || channelCap.supportsPinConversation) && (
        <button title={tr('Cập nhật thông tin')} onClick={handleRefresh} disabled={loading}
          className="w-8 h-8 rounded-lg flex items-center justify-center transition-colors hover:bg-muted text-muted-foreground hover:text-foreground disabled:opacity-50 flex-shrink-0 press-sm">
          <svg width="0.9375rem" height="0.9375rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            className={loading ? 'animate-spin' : ''}>
            <path d="M23 4v6h-6"/><path d="M1 20v-6h6"/>
            <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>
          </svg>
        </button>
        )}
      </div>

      {/* Loading overlay */}
      {loading && (
        <div className="flex-1 flex items-center justify-center py-20">
          <div className="flex flex-col items-center gap-3">
            <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
            <span className="text-xs text-muted-foreground">{tr('Đang tải thông tin...')}</span>
          </div>
        </div>
      )}

      {!loading && (
      <>
      {/* Avatar + name */}
      <div className="flex flex-col items-center py-6 px-4 border-b border-border">
        {savedMessages ? (
          <div className="w-16 h-16 rounded-full flex items-center justify-center bg-gradient-to-br from-sky-400 to-blue-600 mb-3" style={{ color: '#fff' }}>
            <CloudIcon className="w-8 h-8" />
          </div>
        ) : avatarUrl ? (
          <img src={toLocalMediaUrl(avatarUrl)} alt={displayName} className="pv-avatar w-16 h-16 rounded-full object-cover mb-3" />
        ) : (
          <PeerInitials id={activeThreadId} name={displayName} fallback="U" className="pv-avatar w-16 h-16 text-xl mb-3" />
        )}
        {editingAlias ? (
          <div className="flex items-center gap-2 mt-2 w-full px-2">
            <Input controlSize="sm" value={aliasValue} onChange={e => setAliasValue(e.target.value)}
              className="flex-1 text-center"
              placeholder={tr('Nhập biệt danh...')} autoFocus
              onKeyDown={e => { if (e.key === 'Enter') handleSaveAlias(); if (e.key === 'Escape') setEditingAlias(false); }} />
            <button onClick={handleSaveAlias} className="px-2 py-1 bg-blue-600 rounded-lg text-xs text-white hover:bg-blue-700 flex-shrink-0 press">{tr('Lưu')}</button>
            <button onClick={() => setEditingAlias(false)} className="px-2 py-1 bg-muted rounded-lg text-xs text-foreground/80 hover:bg-accent flex-shrink-0 press">✕</button>
          </div>
        ) : (
          <div className={`group flex items-center gap-1.5 mt-1 ${canEditAlias ? 'cursor-pointer' : ''}`}
            onMouseEnter={() => canEditAlias && setHovering(true)} onMouseLeave={() => setHovering(false)}
            onClick={() => { if (!canEditAlias) return; setAliasValue(contact?.alias || ''); setEditingAlias(true); }}>
            <p className="pv-name text-foreground font-semibold text-base text-center">{displayName}</p>
            {channelCap.supportsAlias && isZaloCh(effectiveChannel) && (
              <button
                title={tr('Cập nhật thông tin + tên gợi nhớ')}
                onClick={(e) => { e.stopPropagation(); handleRefreshAlias(); }}
                className="text-muted-foreground hover:text-foreground transition-colors flex-shrink-0"
                disabled={aliasRefreshing}
              >
                <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                  className={aliasRefreshing ? 'animate-spin' : ''}>
                  <path d="M23 4v6h-6"/><path d="M1 20v-6h6"/>
                  <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>
                </svg>
              </button>
            )}
            {canEditAlias && (
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              className={`text-foreground/80 transition-opacity flex-shrink-0 ${hovering ? 'opacity-100' : 'opacity-0'}`}>
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
            </svg>
            )}
          </div>
        )}
        {contact?.alias && contact?.display_name && contact.alias !== contact.display_name && (
          <p className="pv-name text-muted-foreground text-xs mt-0.5 text-center">({contact.display_name})</p>
        )}
        {contact?.phone && (
          <p className="pv-name text-muted-foreground text-xs mt-0.5">
            <PhoneDisplay phone={contact.phone} className="text-muted-foreground text-xs" showIcon={true} />
          </p>
        )}
        <ZaloPresenceLine accountId={activeAccountId} userId={activeThreadId} enabled={zaloDirect} className="mt-1" />
      </div>

      {/* Phone, birthday, gender: edited in place. A key of its own: with the same one as the list below, React keeps the last customer's form */}
      {activeAccountId && activeThreadId && (
        <PersonDetails key={`details_${activeAccountId}_${activeThreadId}`} accountId={activeAccountId} threadId={activeThreadId} contact={contact} />
      )}

      {/* Action buttons */}
      <div className="flex justify-around py-3 border-b border-border relative">
        {/* Mute with time picker dropdown */}
        <div className="relative" ref={muteRef}>
          <UserActionBtn
            icon={isMuted ? <BellIcon className="w-4 h-4" /> : <BellOffIcon className="w-4 h-4" />}
            label={isMuted ? tr('Bật thông báo') : tr('Tắt thông báo')}
            onClick={isMuted ? handleUnmute : () => {
              if (muteRef.current) {
                const rect = muteRef.current.getBoundingClientRect();
                setMuteDropdownPos({ top: rect.bottom + 4, left: Math.max(4, rect.left - 60) });
              }
              setMuteDropdownOpen(p => !p);
            }}
            active={isMuted}
          />
          {muteDropdownOpen && !isMuted && muteDropdownPos && (
            <div className="fixed z-50 bg-card border border-border rounded-xl shadow-2xl min-w-[13.125rem] py-1"
              style={{ top: muteDropdownPos.top, left: muteDropdownPos.left }}>
              {[
                { label: tr('Trong 1 giờ'),             until: () => Date.now() + 60 * 60 * 1000 },
                { label: tr('Trong 4 giờ'),             until: () => Date.now() + 4 * 60 * 60 * 1000 },
                { label: tr('Cho đến 8:00 AM'),         until: () => { const d = new Date(); d.setDate(d.getDate() + (d.getHours() >= 8 ? 1 : 0)); d.setHours(8,0,0,0); return d.getTime(); } },
                { label: tr('Cho đến khi được mở lại'), until: () => 0 },
              ].map(opt => (
                <button key={opt.label} onClick={() => handleMuteWithTime(opt.until())}
                  className="w-full flex items-center px-4 py-2.5 text-sm text-foreground/80 hover:bg-muted hover:text-foreground text-left transition-colors">
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
        {effectiveChannelCap.supportsPinConversation && isZaloCh(effectiveChannel) && (
          <UserActionBtn icon={<PushPinIcon className="size-4" />} label={isPinned ? tr('Bỏ ghim') : tr('Ghim hội thoại')} onClick={handleTogglePin} active={isPinned} />
        )}
        {(!effectiveChannelCap.supportsPinConversation || isNonZalo(effectiveChannel)) && (
          <UserActionBtn icon={<PushPinIcon className="size-4" />} label={isLocalPinned ? tr('Bỏ ghim app') : tr('Ghim trong app')} onClick={handleTogglePin} active={isLocalPinned} />
        )}
        {channelCap.supportsCreateGroup && (
          <UserActionBtn icon={<UsersIcon className="w-4 h-4" />} label={tr('Tạo nhóm')} onClick={() => setCreateGroupOpen(true)} />
        )}
      </div>


      {/* Auto-delete messages on Zalo (ZL-05): Deplao still keeps the messages */}
      {zaloDirect && activeAccountId && activeThreadId && (
        <div className="border-b border-border">
          <ZaloAutoDeleteSection accountId={activeAccountId} threadId={activeThreadId} isGroup={false} bordered={false} />
        </div>
      )}

      {/* Facebook Page: the customer's profile and ads, their comments under other posts, and the Messenger chat */}
      {isFacebookPage(effectiveChannel) && activeAccountId && activeThreadId && (
        <React.Fragment key={`page_${activeAccountId}_${activeThreadId}`}>
          <FbpCustomerProfile accountId={activeAccountId} threadId={activeThreadId} adIds={contact?.ad_ids} />
          <FbpCustomerThreads accountId={activeAccountId} threadId={activeThreadId} />
        </React.Fragment>
      )}

      {/* Shared media / file / link section */}
      {activeThreadId && (
        <MediaSection
          threadId={activeThreadId}
          onOpenDetail={(t) => setMediaDetailTab(t)}
        />
      )}

      {/* User actions: mutual groups, block, report, remove friend, delete history */}
      {activeThreadId && (
        <UserActionSection
          userId={activeThreadId}
          userName={displayName}
          isFriend={isFriend}
          onMutualGroupsOpen={handleOpenMutualGroups}
          channelCap={channelCap}
          onFriendRemoved={() => {
            setIsFriendDB(false);
            if (activeAccountId) {
              useChatStore.getState().updateContact(activeAccountId, { contact_id: activeThreadId, is_friend: 0 });
            }
          }}
        />
      )}


      {/* Create group modal */}
      {createGroupOpen && activeThreadId && (
        <CreateGroupModal preSelected={[activeThreadId]} onClose={() => setCreateGroupOpen(false)} />
      )}
      </>
      )}
    </div>
    </>
  );
}

function UserActionBtn({ icon, label, onClick, active }: { icon: React.ReactNode; label: string; onClick: () => void; active?: boolean }) {
  return (
    <button onClick={onClick}
      className="flex flex-col items-center gap-1 py-2 px-1 rounded-xl hover:bg-muted transition-colors text-center"
      title={label}
    >
      <div className={`w-9 h-9 rounded-full flex items-center justify-center text-lg ${active ? 'bg-primary text-primary-foreground' : 'bg-muted'}`}>{icon}</div>
      <span className={`text-9 leading-tight ${active ? 'text-primary' : 'text-muted-foreground'}`}>{label}</span>
    </button>
  );
}
