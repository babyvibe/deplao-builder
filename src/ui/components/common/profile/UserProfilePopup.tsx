/**
 * UserProfilePopup - user info popup
 * Reusable: can be used in ChatWindow, FriendList, Dashboard, ...
 */
import React from 'react';
import { useOverlayMotion } from '@/components/ui/dialog';
import { useChatStore } from '@/store/chat/chatStore';
import { useAppStore } from '@/store/app/appStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import ipc, { buildZaloAuth } from '@/lib/ipc'
import DataAccessor from '@/lib/data/DataAccessor';;
import { channelSupports, type Channel } from '@/../configs/channels/channelConfig';
import { CHANNEL, isZalo, isFacebook, isTelegram, isNonZalo } from '@/lib/channels/channelHelper';
import { isFbpCommentThread } from '../../../../shared/facebookPage/ids';
import PhoneDisplay from '../inputs/PhoneDisplay';
import GroupAvatarCommon from '../avatars/GroupAvatar';
import { FBUserProfilePopup } from './FBUserProfilePopup';
import { TelegramUserProfilePopup } from './TelegramUserProfilePopup';
import { Button, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Textarea } from '@/components/ui';
import { Spinner } from '@/components/common/PageLoading';
import PeerInitials from '../avatars/PeerInitials';
import ZaloPresenceLine from '../../chat/zalo/presence/ZaloPresenceLine';
import { isMyDocumentsThread } from '@/lib/chat/zalo/myDocuments';
import { openConversation } from '@/lib/chat/conversations/openConversation';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { rem, scalePx } from '@/lib/app/uiScale';

// ─── ActionRow ────────────────────────────────────────────────────────────────
export function ActionRow({ icon, label, onClick, textColor = 'text-foreground/80' }: {
  icon: React.ReactNode; label: string; onClick: () => void; textColor?: string;
}) {
  return (
    <button onClick={onClick}
      className={`w-full flex items-center gap-3 px-4 py-2.5 hover:bg-muted/50 transition-colors text-left ${textColor}`}>
      <span className="flex-shrink-0 text-muted-foreground">{icon}</span>
      <span className="text-sm">{label}</span>
      <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="ml-auto text-muted-foreground flex-shrink-0">
        <polyline points="9 18 15 12 9 6"/>
      </svg>
    </button>
  );
}

// ─── UserProfilePopup ─────────────────────────────────────────────────────────
export function UserProfilePopup({ userId, anchorX, anchorY, contacts, activeAccountId, activeThreadId, onClose }: {
  userId: string; anchorX: number; anchorY: number;
  contacts: any[]; activeAccountId: string; activeThreadId: string | null;
  onClose: () => void;
}) {
  const showNotification = useAppStore((state) => state.showNotification);
  const overlayRef = React.useRef<HTMLDivElement>(null);
  const motionRef = useOverlayMotion('popover', overlayRef);

  const [userInfo, setUserInfo] = React.useState<any>(null);
  const [loading, setLoading] = React.useState(true);
  const [confirmAction, setConfirmAction] = React.useState<string | null>(null);
  const [isBlocked, setIsBlocked] = React.useState(false);
  const [mutualGroups, setMutualGroups] = React.useState<{ groupId: string; name: string; avatar: string }[]>([]);
  const [mutualGroupsLoading, setMutualGroupsLoading] = React.useState(true);
  const [showGroups, setShowGroups] = React.useState(false);
  const [editingAlias, setEditingAlias] = React.useState(false);
  const [aliasValue, setAliasValue] = React.useState('');
  const aliasInputRef = React.useRef<HTMLInputElement>(null);

  // ── Image lightbox ─────────────────────────────────────────────────────
  const [imageViewer, setImageViewer] = React.useState<{ url: string; label: string } | null>(null);
  // Add-friend compose opens in a Dialog from "Kết bạn…"; the state sits here so the Escape handler can see it.
  const FRIEND_MSG_MAX = 200;
  const [friendCompose, setFriendCompose] = React.useState(false);
  const initialFriendMsg = tr('Xin chào! Mình muốn kết bạn với bạn.');
  const [friendMsg, setFriendMsg] = React.useState(initialFriendMsg);
  const [friendMsgError, setFriendMsgError] = React.useState<string | null>(null);
  const [sendingFriendReq, setSendingFriendReq] = React.useState(false);

  const isInGroup = !!(activeThreadId && /^-?\d{15,}$/.test(activeThreadId));

  // ── Route Facebook contacts to FBUserProfilePopup ────────────────────────────
  const contactChannel = contacts.find(c => c.contact_id === userId)?.channel || '';
  const accountObj = useAccountStore.getState().accounts.find(a => a.zalo_id === activeAccountId);
  const isFacebookChannel = isFacebook(contactChannel) || isFacebook(accountObj?.channel);
  if (isFacebookChannel) {
    return (
      <FBUserProfilePopup
        userId={userId}
        anchorX={anchorX}
        anchorY={anchorY}
        contacts={contacts}
        activeAccountId={activeAccountId}
        activeThreadId={activeThreadId}
        onClose={onClose}
      />
    );
  }

  if (isTelegram(contactChannel) || isTelegram(accountObj?.channel)) {
    const activeConversation = activeThreadId
      ? contacts.find(item => String(item.contact_id) === String(activeThreadId))
      : null;
    const telegramGroupId = activeConversation?.contact_type === 'group'
      || String(activeConversation?.contact_type) === '1'
      || String(activeThreadId || '').startsWith('-')
      ? activeThreadId
      : null;
    return (
      <TelegramUserProfilePopup
        userId={userId}
        anchorX={anchorX}
        anchorY={anchorY}
        contacts={contacts}
        activeAccountId={activeAccountId}
        activeThreadId={telegramGroupId}
        onClose={onClose}
      />
    );
  }

  // Channel capabilities for gating features
  const effectiveChannel: Channel = (accountObj?.channel || contactChannel || CHANNEL.ZALO) as Channel;
  const channelCap = {
    supportsFriendRequest: channelSupports(effectiveChannel, 'supportsFriendRequest'),
    supportsMutualGroups: channelSupports(effectiveChannel, 'supportsMutualGroups'),
    supportsBusinessCard: channelSupports(effectiveChannel, 'supportsBusinessCard'),
    // This popup's block call is Zalo's: other channels keep their own popups
    supportsBlock: isZalo(effectiveChannel) && channelSupports(effectiveChannel, 'supportsBlock'),
    supportsReport: channelSupports(effectiveChannel, 'supportsReport'),
    supportsRemoveFriend: channelSupports(effectiveChannel, 'supportsRemoveFriend'),
    supportsAlias: channelSupports(effectiveChannel, 'supportsAlias'),
  };

  React.useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (friendCompose || confirmAction) return; // an open Dialog closes itself
        if (imageViewer) { setImageViewer(null); }
        else if (showGroups) setShowGroups(false);
        else onClose();
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose, showGroups, imageViewer, friendCompose, confirmAction]);

  const getAuth = React.useCallback(async () => {
    const accRes = await ipc.login?.getAccounts();
    const acc = accRes?.accounts?.find((a: any) => a.zalo_id === activeAccountId) || accRes?.accounts?.[0];
    if (!acc) throw new Error('No account');
    return buildZaloAuth(acc, activeAccountId);
  }, [activeAccountId]);

  // Load user info
  React.useEffect(() => {
    const contactInfo = contacts.find(c => c.contact_id === userId);
    if (contactInfo) {
      setUserInfo({ ...contactInfo });
      setAliasValue(contactInfo.display_name || '');
    }
    // Only fetch from Zalo API if the active account is Zalo
    const activeAccount = activeAccountId
      ? useAccountStore.getState().accounts.find(a => a.zalo_id === activeAccountId)
      : null;
    const isZaloAccount = isZalo(activeAccount?.channel)
      && isZalo(contactInfo?.channel);
    if (!isZaloAccount) {
      setLoading(false);
      return;
    }
    const load = async () => {
      setLoading(true);
      try {
        // Only call Zalo API for Zalo accounts
        const accountChannel = accountObj?.channel || CHANNEL.ZALO;
        if (isNonZalo(accountChannel)) {
          setLoading(false);
          return;
        }

        const auth = await getAuth();
        const res = await ipc.zalo?.getUserInfo({ auth, userId });
        if (res?.success && res.response) {
          const raw = res.response;
          const profile: any = raw.changed_profiles?.[userId];
          if (!profile) return;
          const apiAlias: string = profile.friendAlias || profile.alias || profile.nickName || '';
          const contactAlias = contactInfo?.alias || '';
          const resolvedAlias = apiAlias || contactAlias;
          const realName = profile.displayName || profile.zaloName || userId;
          const u = {
            display_name: realName,
            alias: resolvedAlias,
            avatar_url: profile.avatar || '',
            cover_url: profile.bgavatar || profile.cover || '',
            bio: profile.status || '',
            gender: profile.gender,
            dob: profile.dob,
            sdob: profile.sdob || '',
            phone: profile.phoneNumber || '',
            isFr: profile.isFr,
            isBlocked: profile.isBlocked,
            zaloName: profile.zaloName || '',
          };
          setUserInfo(u);
          setAliasValue(resolvedAlias);
          setIsBlocked(!!profile.isBlocked);
          if (resolvedAlias && activeAccountId) {
            useChatStore.getState().updateContact(activeAccountId, { contact_id: userId, alias: resolvedAlias });
            DataAccessor.setContactAlias({ zaloId: activeAccountId, contactId: userId, alias: resolvedAlias }).catch(() => {});
          }
        }
      } catch {}
      setLoading(false);
    };
    load();
  }, [userId, activeAccountId]);

  // Load mutual groups - only for Zalo accounts
  React.useEffect(() => {
    setMutualGroupsLoading(true);
    setMutualGroups([]);
    const contactChannel = contacts.find(c => c.contact_id === userId)?.channel || CHANNEL.ZALO;
    if (!channelSupports(contactChannel as Channel, 'supportsMutualGroups')) { setMutualGroupsLoading(false); return; }
    const loadGroups = async () => {
      try {
        const auth = await getAuth();
        const res = await ipc.zalo?.getRelatedFriendGroup({ auth, userId });
        if (res?.success && res.response) {
          const raw = res.response;
          let groupIds: string[] = [];
          if (raw.groupRelateds && typeof raw.groupRelateds === 'object') {
            const val = raw.groupRelateds[userId] || raw.groupRelateds['all'];
            if (Array.isArray(val)) groupIds = val;
            else if (val && typeof val === 'object') groupIds = Object.keys(val);
            else {
              const firstVal = Object.values(raw.groupRelateds)[0];
              if (Array.isArray(firstVal)) groupIds = firstVal;
              else if (firstVal && typeof firstVal === 'object') groupIds = Object.keys(firstVal as object);
            }
          } else if (Array.isArray(raw.groupIds)) {
            groupIds = raw.groupIds;
          } else if (Array.isArray(raw)) {
            groupIds = raw;
          }

          if (groupIds.length > 0) {
            const getGroupMeta = (gid: string): { name: string; avatar: string } => {
              const cached = useAppStore.getState().groupInfoCache?.[activeAccountId]?.[gid];
              if (cached?.name) return { name: cached.name, avatar: cached.avatar || '' };
              const allContacts = useChatStore.getState().contacts[activeAccountId] || [];
              const gc = allContacts.find((c: any) => c.contact_id === String(gid));
              if (gc?.display_name && gc.display_name !== gid) return { name: gc.display_name, avatar: gc.avatar_url || '' };
              const gc2 = contacts.find((c: any) => c.contact_id === String(gid));
              if (gc2?.display_name && gc2.display_name !== gid) return { name: gc2.display_name, avatar: gc2.avatar_url || '' };
              return { name: '', avatar: '' };
            };

            const parseMemVerList = (list: string[]): string[] =>
              list.map((entry: string) => {
                const lastUnder = entry.lastIndexOf('_');
                if (lastUnder <= 0) return entry;
                const possibleVer = entry.substring(lastUnder + 1);
                if (/^\d+$/.test(possibleVer) && possibleVer.length < entry.substring(0, lastUnder).length) {
                  return entry.substring(0, lastUnder);
                }
                return entry;
              }).filter(Boolean);

            const groups: { groupId: string; name: string; avatar: string }[] = groupIds.map((gid: string) => ({
              groupId: String(gid),
              ...getGroupMeta(String(gid)),
            }));
            setMutualGroups([...groups]);

            const missing = groups.filter(g => !g.name || /^\d+$/.test(g.name));
            if (missing.length > 0) {
              const updated = [...groups];
              await Promise.allSettled(
                missing.map(async (g) => {
                  try {
                    const infoRes = await ipc.zalo?.getGroupInfo({ auth, groupId: g.groupId });
                    if (!infoRes?.success || !infoRes.response) return;
                    const gridMap = infoRes.response.gridInfoMap || infoRes.response.changed_groups || {};
                    const gi: any = gridMap[g.groupId] || gridMap[`g${g.groupId}`] || (Object.values(gridMap)[0] as any);
                    if (!gi) return;
                    const groupName: string = gi.name || gi.nameChanged || g.groupId;
                    const groupAvt: string = gi.avt || gi.fullAvt || gi.avatar || '';
                    const creatorId: string = String(gi.creatorId || gi.creator || '');
                    const adminIds: string[] = (gi.adminIds || gi.subAdmins || gi.admins || []).map(String);
                    const idx = updated.findIndex(x => x.groupId === g.groupId);
                    if (idx !== -1) updated[idx] = { ...updated[idx], name: groupName, avatar: groupAvt };
                    const currentMemMap = new Map<string, any>();
                    for (const cm of (gi.currentMems || [])) { if (cm?.id) currentMemMap.set(String(cm.id), cm); }
                    const rawMemberIds: string[] = gi.memberIds?.length
                      ? gi.memberIds.map(String)
                      : currentMemMap.size > 0 ? Array.from(currentMemMap.keys()) : parseMemVerList(gi.memVerList || []);
                    let members = rawMemberIds.map((uid: string) => {
                      const cm = currentMemMap.get(uid);
                      return { memberId: uid, displayName: cm?.dName || cm?.zaloName || '', avatar: cm?.avatar || '', role: uid === creatorId ? 1 : adminIds.includes(uid) ? 2 : 0 };
                    });
                    if (rawMemberIds.length > 0) {
                      try {
                        const membRes = await ipc.zalo?.getGroupMembersInfo({ auth, groupId: g.groupId, memberIds: rawMemberIds });
                        const profiles: Record<string, any> = membRes?.response?.profiles || {};
                        if (Object.keys(profiles).length > 0) {
                          members = rawMemberIds.map((uid: string) => {
                            const m = profiles[uid] || {};
                            const cm = currentMemMap.get(uid);
                            return { memberId: uid, displayName: m.displayName || m.zaloName || cm?.dName || '', avatar: m.avatar || cm?.avatar || '', role: uid === creatorId ? 1 : adminIds.includes(uid) ? 2 : 0 };
                          });
                        }
                      } catch {}
                    }
                    DataAccessor.updateContactProfile({ zaloId: activeAccountId, contactId: g.groupId, displayName: groupName, avatarUrl: groupAvt, phone: '', contactType: 'group' }).catch(() => {});
                    if (members.length) DataAccessor.saveGroupMembers({ zaloId: activeAccountId, groupId: g.groupId, members }).catch(() => {});
                    useAppStore.getState().setGroupInfo(activeAccountId, g.groupId, {
                      groupId: g.groupId, name: groupName, avatar: groupAvt,
                      memberCount: gi.totalMember || members.length,
                      members: members.map(m => ({ userId: m.memberId, displayName: m.displayName, avatar: m.avatar, role: m.role })),
                      creatorId, adminIds, settings: gi.setting, fetchedAt: Date.now(),
                    });
                    useChatStore.getState().updateContact(activeAccountId, { contact_id: g.groupId, display_name: groupName, avatar_url: groupAvt, contact_type: 'group' });
                  } catch (err: any) { console.warn(`[MutualGroups] failed for ${g.groupId}:`, err?.message); }
                })
              );
              setMutualGroups([...updated]);
            }
          }
        }
      } catch {}
      setMutualGroupsLoading(false);
    };
    loadGroups();
  }, [userId, activeAccountId]);

  // Display values: alias first
  const name = userInfo?.alias || userInfo?.display_name || userId;
  const realName = userInfo?.display_name || userId;
  const avatar = userInfo?.avatar_url || '';
  const cover = userInfo?.cover_url || '';
  const bio = userInfo?.bio || '';
  const isFriend = !!(userInfo?.isFr === 1 || userInfo?.isFriend || userInfo?.is_friend);
  const isMe = userId === activeAccountId;
  // Zalo access status (ZL-01): only for 1:1 Zalo users, not yourself / My Documents
  const presenceAccount = useAccountStore.getState().accounts.find((a) => a.zalo_id === activeAccountId);
  const presenceContact = contacts.find((c) => c.contact_id === userId);
  const presenceEnabled = !isMe && !!presenceAccount && isZalo(presenceAccount.channel) && isZalo(presenceContact?.channel)
    && presenceContact?.contact_type !== 'group' && !isMyDocumentsThread(presenceAccount as any, userId);

  const formatGender = (g: number | undefined) => {
    if (g === undefined || g === null) return null;
    return g === 1 ? tr('Nữ') : g === 0 ? 'Nam' : null;
  };

  const formatDob = () => {
    if (userInfo?.sdob && userInfo.sdob !== '00/00/0000') return userInfo.sdob;
    if (userInfo?.dob && userInfo.dob > 0) {
      const d = new Date(userInfo.dob * 1000);
      return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
    }
    return '**/**/****';
  };

  // Message right away in the quick message popup (without leaving the current screen); the popup has a button to open the full conversation
  const handleOpenChat = () => {
    useAppStore.getState().openQuickChat({
      zaloId: activeAccountId,
      target: {
        userId, displayName: userInfo?.alias || userInfo?.display_name || userId,
        avatarUrl: userInfo?.avatar_url || '', threadType: 0, phone: userInfo?.phone || '',
      },
    });
    onClose();
  };

  // ── Add-friend inline compose ──────────────────────────────────────────

  const handleAddFriend = () => setFriendCompose(true);

  // Length is checked on send and on leaving the field, not while typing.
  const checkFriendMsg = (text: string): boolean => {
    if (text.length > FRIEND_MSG_MAX) {
      setFriendMsgError(tr('Lời nhắn tối đa {{max}} ký tự.', { max: FRIEND_MSG_MAX }));
      return false;
    }
    setFriendMsgError(null);
    return true;
  };

  const doSendFriendRequest = async () => {
    if (!isZalo(effectiveChannel)) return; // Zalo-only call: WhatsApp / Instagram have no handler here yet
    if (!checkFriendMsg(friendMsg)) return;
    try {
      setSendingFriendReq(true);
      const auth = await getAuth();
      await ipc.zalo?.sendFriendRequest({ auth, userId, msg: friendMsg.trim() || tr('Xin chào!') });
      setUserInfo((p: any) => ({ ...p, isFr: 1 }));
      setFriendCompose(false);
      showNotification(tr('Đã gửi lời mời kết bạn!'), 'success');
    } catch (e: any) {
      showNotification(tr('Gửi lời mời thất bại: {{v1}}', { v1: (e?.message || e) }), 'error');
    } finally {
      setSendingFriendReq(false);
    }
  };

  const handleShareCard = async () => {
    if (!isZalo(effectiveChannel)) return; // Zalo-only call: WhatsApp / Instagram have no handler here yet
    if (!activeThreadId) return;
    try {
      const auth = await getAuth();
      await ipc.zalo?.sendCard({ auth, threadId: activeThreadId, type: isInGroup ? 1 : 0, options: { userId } });
      showNotification(tr('Đã chia sẻ danh thiếp'), 'success');
      onClose();
    } catch (e: any) { showNotification(tr('Thất bại: {{message}}', { message: e.message }), 'error'); }
  };

  const handleToggleBlock = async () => {
    if (!isZalo(effectiveChannel)) return; // Zalo-only call: WhatsApp / Instagram have no handler here yet
    try {
      const auth = await getAuth();
      if (isBlocked) {
        await ipc.zalo?.unblockUser({ auth, userId });
        setIsBlocked(false);
        showNotification(tr('Đã bỏ chặn {{name}}', { name }), 'success');
      } else {
        await ipc.zalo?.blockUser({ auth, userId });
        setIsBlocked(true);
        showNotification(tr('Đã chặn {{name}}', { name }), 'success');
      }
    } catch (e: any) { showNotification(tr('Thất bại: {{message}}', { message: e.message }), 'error'); }
  };

  const handleReport = async () => {
    if (!isZalo(effectiveChannel)) return; // Zalo-only call: WhatsApp / Instagram have no handler here yet
    try {
      const auth = await getAuth();
      await (ipc.zalo as any)?.reportUser?.({ auth, userId, reason: 0 });
      showNotification(tr('Đã báo cáo {{name}}', { name }), 'success');
      onClose();
    } catch (e: any) { showNotification(tr('Thất bại: {{message}}', { message: e.message }), 'error'); }
  };

  const handleUnfriend = async () => {
    if (!isZalo(effectiveChannel)) return; // Zalo-only call: WhatsApp / Instagram have no handler here yet
    try {
      const auth = await getAuth();
      await (ipc.zalo as any)?.deleteFriend?.({ auth, userId })
        ?? await (ipc.zalo as any)?.unfriend?.({ auth, userId });
      setUserInfo((p: any) => ({ ...p, isFr: 0 }));
      showNotification(tr('Đã xoá bạn bè {{name}}', { name }), 'success');
      setConfirmAction(null);
    } catch (e: any) { showNotification(tr('Thất bại: {{message}}', { message: e.message }), 'error'); }
  };

  const handleSaveAlias = async () => {
    if (!aliasValue.trim()) return;
    try {
      const trimmed = aliasValue.trim();
      // Only call Zalo API for Zalo accounts
      if (isZalo(effectiveChannel)) {
        const auth = await getAuth();
        await ipc.zalo?.changeFriendAlias({ auth, alias: trimmed, friendId: userId });
      }
      setUserInfo((p: any) => ({ ...p, alias: trimmed }));
      if (activeAccountId) {
        useChatStore.getState().updateContact(activeAccountId, { contact_id: userId, alias: trimmed });
        DataAccessor.setContactAlias({ zaloId: activeAccountId, contactId: userId, alias: trimmed }).catch(() => {});
      }
      showNotification(tr('Đã cập nhật tên gợi nhớ'), 'success');
    } catch (e: any) { showNotification(tr('Thất bại: {{message}}', { message: e.message }), 'error'); }
    setEditingAlias(false);
  };

  const modalW = 320;
  // Popup sizes are px at the 16 px root; the clamp math uses the current root size (scalePx).
  const left = Math.max(scalePx(8), Math.min(anchorX + scalePx(12), window.innerWidth - scalePx(modalW) - scalePx(8)));
  const topPos = Math.max(scalePx(8), Math.min(anchorY - scalePx(60), window.innerHeight - scalePx(600)));

  // ── Mutual groups sub-view ──────────────────────────────────────────────────
  if (showGroups) {
    return (
      <div ref={motionRef} className="fixed inset-0 z-[200]"
        onClick={(e) => { if (e.target === overlayRef.current) setShowGroups(false); }}>
        <div data-overlay-panel style={{ position: 'absolute', left, top: topPos, width: rem(modalW) }}
          className="bg-popover rounded-2xl shadow-2xl border border-border/60 overflow-hidden flex flex-col max-h-[70vh]"
          onClick={e => e.stopPropagation()}>
          <div className="flex items-center gap-2 px-4 py-3 border-b border-border/60">
            <button onClick={() => setShowGroups(false)} className="text-muted-foreground hover:text-foreground transition-colors">
              <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <h3 className="text-foreground font-semibold text-sm">{trx('Nhóm chung ({{count}})', { count: mutualGroups.length })}</h3>
          </div>
          <div className="flex-1 overflow-y-auto">
            {mutualGroupsLoading && mutualGroups.length === 0 && (
              <div className="flex items-center justify-center py-8">
                <Spinner size={5} />
              </div>
            )}
            {mutualGroups.map(g => (
              <button key={g.groupId} onClick={() => {
                openConversation({ accountId: activeAccountId, threadId: g.groupId, threadType: 1, info: { display_name: g.name, avatar_url: g.avatar } });
                onClose();
              }}
                className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-muted/50 transition-colors text-left">
                <GroupAvatarCommon name={g.name || g.groupId} avatarUrl={g.avatar} size="sm" />
                <span className="text-sm text-foreground truncate flex-1">{g.name || g.groupId}</span>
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
      </div>
    );
  }

  return (
    <div ref={motionRef} className="fixed inset-0 z-[200]"
      onClick={(e) => { if (e.target === overlayRef.current) onClose(); }}>
      <div data-overlay-panel style={{ position: 'absolute', left, top: topPos, width: rem(modalW) }}
        className="bg-popover rounded-2xl shadow-2xl border border-border/60 overflow-hidden flex flex-col max-h-[90vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}>

        {/* Cover */}
        <div className="relative h-28 bg-gradient-to-br from-blue-800 via-indigo-800 to-purple-900 flex-shrink-0">
          {cover && (
            <button
              className="absolute inset-0 w-full h-full focus:outline-none group"
              onClick={() => setImageViewer({ url: cover, label: tr('Ảnh bìa') })}
              title={tr('Xem ảnh bìa')}
            >
              <img src={cover} alt="" className="w-full h-full object-cover group-hover:brightness-90 transition-[filter]"
                onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />
              <span className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                <span className="bg-black/50 rounded-full p-1.5">
                  <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2">
                    <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
                    <line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/>
                  </svg>
                </span>
              </span>
            </button>
          )}
          <div className="absolute inset-0 bg-black/20 pointer-events-none" />
          <button onClick={onClose}
            className="absolute top-2.5 right-2.5 w-7 h-7 bg-black/50 hover:bg-black/70 rounded-full flex items-center justify-center text-white transition-colors z-10 press-sm">
            <svg width="0.6875rem" height="0.6875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>

        {/* Avatar + Name */}
        <div className="relative px-4 pb-0">
          <div className="absolute -top-10 left-4">
            {avatar ? (
              <button
                className="relative focus:outline-none group"
                onClick={() => setImageViewer({ url: avatar, label: tr('Ảnh đại diện') })}
                title={tr('Xem ảnh đại diện')}
              >
                <img src={avatar} alt={name} className="w-20 h-20 rounded-full object-cover border-4 border-border group-hover:brightness-90 transition-[filter]" />
                <span className="absolute inset-0 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                  <span className="bg-black/50 rounded-full p-1">
                    <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2">
                      <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
                      <line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/>
                    </svg>
                  </span>
                </span>
              </button>
            ) : (
              <PeerInitials id={userId} name={name} fallback="U" className="w-20 h-20 border-4 border-border text-2xl" />
            )}
          </div>
          <div className="pl-24 pt-2 pb-3 min-w-0">
            {loading && !userInfo ? (
              <div className="h-8 flex items-center">
                <Spinner size={4} />
              </div>
            ) : editingAlias ? (
              <div className="flex items-center gap-1">
                <Input controlSize="sm" ref={aliasInputRef} value={aliasValue}
                  onChange={e => setAliasValue(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleSaveAlias(); if (e.key === 'Escape') setEditingAlias(false); }}
                  className="flex-1 min-w-0"
                  autoFocus
                />
                <button onClick={handleSaveAlias} className="text-blue-400 hover:text-blue-300 p-1">
                  <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="20 6 9 17 4 12"/></svg>
                </button>
                <button onClick={() => setEditingAlias(false)} className="text-muted-foreground hover:text-foreground/80 p-1">
                  <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 min-w-0">
                <p className="text-foreground font-bold text-base leading-tight truncate">{name}</p>
                {!isMe && (
                  <button onClick={() => { setEditingAlias(true); setTimeout(() => aliasInputRef.current?.select(), 50); }}
                    title={tr('Đặt tên gợi nhớ')}
                    className="text-muted-foreground hover:text-blue-400 transition-colors flex-shrink-0">
                    <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/>
                      <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/>
                    </svg>
                  </button>
                )}
              </div>
            )}
            {userInfo?.alias && realName && userInfo.alias !== realName && (
              <p className="text-muted-foreground text-xs truncate mt-0.5">({realName})</p>
            )}
            {userInfo?.zaloName && userInfo.zaloName !== name && userInfo.zaloName !== realName && (
              <p className="text-muted-foreground text-xs truncate mt-0.5">{userInfo.zaloName}</p>
            )}
            <ZaloPresenceLine accountId={activeAccountId} userId={userId} enabled={presenceEnabled} className="mt-1" />
          </div>
        </div>

        {/* Primary actions. Not for somebody who comments under a post: what is written to that conversation is public. */}
        {!isMe && !isFbpCommentThread(userId) && (
          <div className="px-4 pb-3">
            <div className="flex gap-2">
              {!isFriend && channelCap.supportsFriendRequest && (
                <button onClick={handleAddFriend}
                  className="press flex-1 bg-muted hover:bg-accent text-foreground text-xs py-2 rounded-xl font-semibold transition-colors flex items-center justify-center gap-1.5">
                  <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M16 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="8.5" cy="7" r="4"/>
                    <line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/>
                  </svg>
                  {tr('Kết bạn…')}
                </button>
              )}
              <button onClick={handleOpenChat}
                className="press flex-1 bg-blue-600 hover:bg-blue-700 text-white text-xs py-2 rounded-xl font-semibold transition-colors flex items-center justify-center gap-1.5">
                <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z"/>
                </svg>
                {tr('Nhắn tin')}
              </button>
            </div>
          </div>
        )}

        <div className="h-px bg-muted/60" />

        {/* Personal info */}
        <div className="px-4 py-3">
          <p className="text-xs font-semibold text-foreground/80 mb-2">{tr('Thông tin cá nhân')}</p>
          <div className="space-y-2">
            {bio && (
              <div className="flex gap-3 text-xs">
                <span className="text-muted-foreground w-20 flex-shrink-0">{tr('Bio')}</span>
                <span className="text-foreground/80 break-words flex-1">{bio}</span>
              </div>
            )}
            <div className="flex gap-3 text-xs">
              <span className="text-muted-foreground w-20 flex-shrink-0">{tr('Giới tính')}</span>
              <span className="text-foreground/80">{formatGender(userInfo?.gender) ?? '**'}</span>
            </div>
            <div className="flex gap-3 text-xs">
              <span className="text-muted-foreground w-20 flex-shrink-0">{tr('Ngày sinh')}</span>
              <span className="text-foreground/80">{formatDob()}</span>
            </div>
            <div className="flex gap-3 text-xs">
              <span className="text-muted-foreground w-20 flex-shrink-0">{tr('Điện thoại')}</span>
              <span className={userInfo?.phone ? 'text-blue-400' : 'text-muted-foreground'}>
                {userInfo?.phone
                  ? <PhoneDisplay phone={userInfo.phone} className="text-xs text-blue-400" />
                  : '**********'}
              </span>
            </div>
          </div>
        </div>

        <div className="h-px bg-muted/60" />

        {/* Action list */}
        <div className="py-1">
          {channelCap.supportsMutualGroups && (
            <ActionRow
              icon={<svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/></svg>}
              label={mutualGroupsLoading ? tr('Nhóm chung (đang tải...)') : tr('Nhóm chung{{v1}}', { v1: mutualGroups.length > 0 ? ` (${mutualGroups.length})` : ' (0)' })}
              onClick={() => !mutualGroupsLoading && setShowGroups(true)}
              textColor={mutualGroupsLoading ? 'text-muted-foreground' : 'text-foreground/80'}
            />
          )}
          {!isInGroup && activeThreadId && !isMe && channelCap.supportsBusinessCard && (
            <ActionRow
              icon={<svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="2" y="4" width="20" height="16" rx="2"/><circle cx="9" cy="12" r="2"/><path d="M13 12h4M13 16h4"/></svg>}
              label={tr('Chia sẻ danh thiếp')}
              onClick={handleShareCard}
            />
          )}
          {!isMe && channelCap.supportsBlock && (
            <ActionRow
              icon={<svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>}
              label={isBlocked ? tr('Bỏ chặn tin nhắn và cuộc gọi') : tr('Chặn tin nhắn và cuộc gọi')}
              onClick={handleToggleBlock}
              textColor={isBlocked ? 'text-orange-400' : 'text-foreground/80'}
            />
          )}
          {!isMe && channelCap.supportsReport && (
            <ActionRow
              icon={<svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>}
              label={tr('Báo xấu')}
              onClick={handleReport}
            />
          )}
          {isFriend && !isMe && channelCap.supportsRemoveFriend && (
            <ActionRow
              icon={<svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M16 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="23" y1="11" x2="17" y2="11"/></svg>}
              label={tr('Xoá khỏi danh sách bạn bè')}
              onClick={() => setConfirmAction('unfriend')}
              textColor="text-red-400"
            />
          )}
        </div>
      </div>

      {/* Add-friend compose */}
      <Dialog
        open={friendCompose}
        onOpenChange={(next) => { if (!next && !sendingFriendReq) setFriendCompose(false); }}
        size="sm"
        dirty={friendMsg !== initialFriendMsg}
      >
        <DialogHeader>
          <div className="min-w-0">
            <DialogTitle>{tr('Kết bạn')}</DialogTitle>
            <DialogDescription>{trx('Soạn lời mời kết bạn gửi đến <0>{{name}}</0>', { 0: <span className="text-foreground font-medium" />, name })}</DialogDescription>
          </div>
          <DialogClose />
        </DialogHeader>
        <DialogBody>
          <Textarea
            value={friendMsg}
            onChange={e => { setFriendMsg(e.target.value); if (friendMsgError) setFriendMsgError(null); }}
            onBlur={() => { checkFriendMsg(friendMsg); }}
            onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doSendFriendRequest(); } }}
            rows={3}
            limit={FRIEND_MSG_MAX}
            invalid={!!friendMsgError}
            autoFocus
            className="w-full resize-none"
            placeholder={tr('Lời nhắn kết bạn...')}
          />
          {friendMsgError ? <p role="alert" className="text-xs text-destructive">{friendMsgError}</p> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => setFriendCompose(false)} disabled={sendingFriendReq}>{tr('Huỷ')}</Button>
          <Button loading={sendingFriendReq} onClick={doSendFriendRequest}>{tr('Gửi lời mời')}</Button>
        </DialogFooter>
      </Dialog>

      {/* Confirm unfriend */}
      <Dialog open={confirmAction === 'unfriend'} onOpenChange={(next) => { if (!next) setConfirmAction(null); }} size="sm">
        <DialogHeader>
          <DialogTitle>{tr('Xoá bạn bè?')}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <p className="text-sm text-muted-foreground">{trx('Bạn có chắc muốn xoá <0>{{name}}</0> khỏi danh sách bạn bè?', { 0: <span className="text-foreground font-medium" />, name })}</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => setConfirmAction(null)}>{tr('Huỷ')}</Button>
          <Button variant="destructive" onClick={handleUnfriend}>{tr('Xoá')}</Button>
        </DialogFooter>
      </Dialog>
      {/* ── Image lightbox ────────────────────────────────────────────── */}
      {imageViewer && (
        <div
          className="fixed inset-0 z-[99999] flex flex-col items-center justify-center bg-black/90 animate-in fade-in duration-150"
          onClick={() => setImageViewer(null)}
        >
          {/* Header */}
          <div className="absolute top-0 left-0 right-0 flex items-center justify-between px-5 py-3 bg-gradient-to-b from-black/70 to-transparent z-10">
            <span className="text-white text-sm font-medium">{imageViewer.label}</span>
            <button
              onClick={() => setImageViewer(null)}
              className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/25 flex items-center justify-center text-white transition-colors press-sm"
            >
              <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>
          {/* Image */}
          <img
            src={imageViewer.url}
            alt={imageViewer.label}
            className="max-w-[90vw] max-h-[85vh] object-contain rounded-lg shadow-2xl"
            onClick={e => e.stopPropagation()}
          />
          {/* Hint */}
          <p className="absolute bottom-4 text-foreground/40 text-xs">{tr('Nhấn bên ngoài hoặc Esc để đóng')}</p>
        </div>
      )}
    </div>
  );
}

