import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMenuPlacement } from '@/hooks/layout/useMenuPlacement';
import { compareMessagesChronologically, getMessageCacheKey, isMessageWindowDetached, useChatStore } from '@/store/chat/chatStore';
import { useChatDisplayStore } from '@/store/chat/chatDisplayStore';
import { useShallow } from 'zustand/react/shallow';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import ipc, { buildZaloAuth } from '@/lib/ipc';
import { openTelegramMiniApp } from '@/lib/chat/telegram/telegramMiniApp';
import { MESSAGE_LOAD_LIMIT, MESSAGE_RESTORE_LIMIT, MESSAGE_SEARCH_LIMIT, PAGE_SIZE, CONVERSATION_DISPLAY_STEP, INITIAL_LOADING_TIMEOUT_MS, LABELS_DEBOUNCE_MS } from '@/lib/chat/constants';
import DataAccessor, {
  isReadFailure, mergeAccountOnSuccess, nextConversationPaging, readFailureMessage, retryDelayMs,
  type ConversationPaging,
} from '@/lib/data/DataAccessor';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useEmployeeResync } from '@/hooks/accounts/useEmployeeResync';
import {
  Button, DateInput, Dialog, DialogBody, DialogClose, DialogHeader, DialogTitle, EmptyState, Input,
} from '@/components/ui';
import { clearRestoredThread, markThreadRestored } from '@/lib/chat/read/restoredThread';
import { getFilteredUnreadCount } from '@/lib/notifications/badgeUtils';
import { InviteToGroupModal } from '../groups/GroupModals';
import QuickActionsButton from '../quick/QuickActionsButton';
import ZaloHiddenMark from '../zalo/hidden/ZaloHiddenMark';
import { ZaloOnlineDot } from '../zalo/presence/ZaloOnlinePresence';
import { useZaloFriendOnlines } from '@/hooks/zalo/useZaloFriendOnlines';
import { ZALO_FRIEND_ONLINES_ENABLED } from '../../../../shared/zalo/zaloPresence';
import { showZaloPinDialog } from '../zalo/hidden/ZaloHiddenPinDialog';
import { setZaloConversationHidden, tryUnlockHiddenFromSearch, useHiddenAutoRelock } from '@/hooks/zalo/useZaloHidden';
import type { OpenQuickConversation } from '../quick/quickActions';
import { showConfirm, showConfirmChoice } from '../../common/ConfirmDialog';
import LabelPicker, { EditLabelsModal } from './LabelPicker';
import LabelFilterMenu from './LabelFilterMenu';
import AddFriendModal from '../../common/profile/AddFriendModal';
import ConversationGroupAvatar from './ConversationGroupAvatar';
import TelegramAvatarSlot from './TelegramAvatarSlot';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import { requestGroupAvatar } from '@/lib/chat/conversations/groupAvatarLoader';
import { requestTelegramUserAvatar } from '@/lib/chat/telegram/telegramAvatarLoader';
import { BellIcon, BellOffIcon, BoxIcon, EyeIcon, EyeOffIcon, CalendarIcon, ChatIcon, CheckCircleIcon, CheckIcon, CircleIcon, ClipboardListIcon, CloseIcon, CloudIcon, FileTextIcon, FolderIcon, GlobeIcon, ImageIcon, InboxIcon, LinkIcon, MessageCircleIcon, PluginIcon, StarIcon, TargetIcon, TrashIcon, UsersIcon } from '@/components/common/icons';
import { PreviewText } from '@/components/chat/messages/PreviewText';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import GlobalSearchPanel from './GlobalSearchPanel';
import StarredMessagesPanel from './StarredMessagesPanel';
import AutoMarkReadModal from './AutoMarkReadModal';
import { useAutoReadStore } from '@/store/chat/autoReadStore';
import { Popover } from '@/components/ui/popover';
import { useOverlayMotion } from '@/components/ui/dialog';
import { markConversationRead } from '@/lib/chat/read/markConversationRead';
import { useStarredStore } from '@/store/chat/starredStore';
import type { StarredItem } from '@/lib/chat/messages/starredMessages';
import { MY_DOCUMENTS_NAME, isMyDocumentsContact, isMyDocumentsThread, myDocumentsGroupSummary, myDocumentsThreadId, myDocumentsTitle, showsMyDocumentsIcon } from '@/lib/chat/zalo/myDocuments';
import MyDocumentsPanel, { type MyDocumentsPanelEntry } from './MyDocumentsPanel';
import { ConversationPinMarks, InAppPinIcon, MyDocumentsStar, PlatformPinIcon } from './ConversationPinMarks';
import NotesFilterMenuItem, { notesFilterLabel } from './NotesFilterMenuItem';
import {
  FILTER_MENU_CAPTION, FILTER_MENU_CHECK, FILTER_MENU_COUNT, FILTER_MENU_GROUP, FILTER_MENU_PANEL, FILTER_MENU_ROW,
  FILTER_MENU_ROW_ON, FILTER_MENU_TITLE,
} from './filterMenuStyles';
import { cn } from '@/lib/cn';
import { isSameMessagePage, mergeNewestPage } from '@/lib/chat/messages/messagePage';
import { NEWEST_WINDOW, prepareCachedForOpen, startOpenThreadRead } from '@/lib/chat/messages/openThreadPage';
import { openingUnreadCount, requestReadCheck } from '@/lib/chat/read/readProgress';
import { reloadNewestPage } from '@/lib/chat/realtime/messagesSyncedReload';
import { hiddenViewRows } from '@/lib/chat/zalo/hiddenView';
import { registerConversationOpener } from '@/lib/chat/conversations/openConversation';
import {
  activeMenuFilters, isConversationListFiltered, notesFilterKey, notesFilterQuery, othersFolderCount, toggleMenuFilter,
  type ConversationNotesFilter,
} from '@/lib/chat/conversations/conversationListFilters';
import { lookupZaloUserByPhone } from '@/lib/chat/zalo/zaloPhoneLookup';
import { isManuallyMarkedReplied, isUnrepliedConversation } from '../../../../shared/chat/replyState';
import { isTelegramProfileOnlyRow } from '../../../../shared/telegram/telegramConversationRows';
import { isFacebookProfileOnlyRow } from '../../../../shared/facebook/facebookConversationRows';
import { stripMessengerFormatting } from '../../../../shared/facebook/messengerFormatting';
import BulkMarkRepliedModal from './BulkMarkRepliedModal';
import {
  customDateRange, inConversationDateRange, toDateInputValue,
  type ConversationDateRange,
} from '@/lib/chat/conversations/conversationDateRange';
import useIsMobile from '@/hooks/layout/useIsMobile';
import ChannelBadge, { ChannelBadgeOverlay } from '../../common/avatars/ChannelBadge';
import { getCapability, channelSupports, getChannelLabel, getAvailableChannels, type Channel } from '@/../configs/channels/channelConfig';
import { extractUserProfile } from '../../../../utils/zalo/profileUtils';
import { refreshContactAlias } from '../../../hooks/chat/useZaloEvents';
import PageLoading from '@/components/common/PageLoading';
import { CHANNEL, isFacebook, isInstagram, isZalo, isNonZalo, isTelegram, isTelegramUser, isWhatsApp } from '@/lib/channels/channelHelper';
import { syncIgPin, syncIgMute, syncIgUnmute, acceptIgRequest, deleteIgChat } from '../instagram/igChatState';
import { syncWaArchive, syncWaMarkUnread, syncWaMute, syncWaPin, syncWaUnmute } from '../whatsapp/waChatState';
import { deleteFacebookThread, syncFacebookMute } from '@/lib/chat/facebook/facebookThreadSync';
import { getTelegramMembershipNotice, isTelegramNonMember } from '@/lib/telegram/telegramMembership';
import { getAdapter } from '@/lib/channels/adapters/registry';
import ForumTopicsPanel from '../telegram/forum/ForumTopicsPanel';
import { shouldCloseForumPanel } from '@/lib/chat/telegram/forumPanelState';
import { tr, appLocale, dateTimeFormat } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { scalePx } from '@/lib/app/uiScale';

interface LabelData { id: number; text: string; color: string; emoji: string; conversations: string[]; textKey?: string; offset?: number; createTime?: number; }
interface LocalLabelData {
  id: number;
  name: string;
  color: string;
  text_color?: string;
  emoji?: string;
  sort_order?: number;
  is_active?: number;
}
type LabelSource = 'local' | 'zalo';

function isPhoneNumber(s: string): boolean {
  return /^(\+84|0)\d{9,10}$/.test(s.trim().replace(/\s/g, ''));
}

type FilterType = 'all' | 'unread' | 'unreplied' | 'others' | 'label';

const MUTE_OPTIONS = [
  { label: tr('Trong 1 giờ'),              until: () => Date.now() + 60 * 60 * 1000 },
  { label: tr('Trong 4 giờ'),              until: () => Date.now() + 4 * 60 * 60 * 1000 },
  { label: tr('Cho đến 8:00 AM'),          until: () => { const d = new Date(); d.setDate(d.getDate() + (d.getHours() >= 8 ? 1 : 0)); d.setHours(8,0,0,0); return d.getTime(); } },
  { label: tr('Cho đến khi được mở lại'),  until: () => 0 },
];

/**
 * Convert epoch ms (from store) → MuteDuration or a number of seconds for the Zalo API.
 * until=0  → forever → -1
 * until>now ≈ 1h   → 3600
 * until>now ≈ 4h   → 14400
 * until=8AM target → "until8AM"
 * otherwise        → number of seconds left (rounded)
 */
function muteUntilToDuration(until: number): number | string {
  if (until === 0) return -1; // MuteDuration.FOREVER
  const remainMs = until - Date.now();
  const remainSec = Math.round(remainMs / 1000);
  // ±5 minutes tolerance
  if (Math.abs(remainSec - 3600) <= 300) return 3600;   // ONE_HOUR
  if (Math.abs(remainSec - 14400) <= 300) return 14400;  // FOUR_HOURS
  // Check "until8AM": if the target hour is 8
  const t = new Date(until);
  if (t.getHours() === 8 && t.getMinutes() === 0) return 'until8AM';
  return remainSec > 0 ? remainSec : -1;
}

/**
 * Switching back and forth between accounts: the account's secondary data (pins, mute / Other flags, Local labels, drafts) loaded
 * during this window is reused: each completed load is one rebuild of the whole list. Changes made in the meantime still arrive
 * through events (pins, labels, flags).
 */
const ACCOUNT_SIDE_DATA_TTL_MS = 60_000;

/** Shared empty pin set (keeps the same reference between renders, so useMemo does not run again for nothing). */
const EMPTY_THREAD_SET: Set<string> = new Set();
const EMPTY_PINNED_EXTRAS: any[] = [];
/** A DB-only filter (Has notes) while its first answer is on the way: nothing, not the unfiltered list. */
const NO_CONTACTS: any[] = [];

const INITIAL_CONVERSATION_PAGING: ConversationPaging = {
  nextOffset: PAGE_SIZE, hasMore: false, exhausted: false, failures: 0, failedPage: null,
};

function samePaging(a: ConversationPaging, b: ConversationPaging): boolean {
  return a.nextOffset === b.nextOffset && a.hasMore === b.hasMore && a.exhausted === b.exhausted
    && a.failures === b.failures && a.failedPage === b.failedPage;
}

/** Pin / unpin a conversation in the pin set of the exact account. */
function withThreadPinned(prev: Record<string, Set<string>>, zaloId: string, threadId: string, pinned: boolean) {
  const next = new Set(prev[zaloId] || []);
  if (pinned) next.add(threadId); else next.delete(threadId);
  return { ...prev, [zaloId]: next };
}

/**
 * Show a compact load error right in the list (employee mode: BOSS connection lost). Shown instead of "trống" (empty): a network error
 * must not look like there is no data.
 */
function LoadFailedNotice({ text, onRetry, busy }: { text: string; onRetry: () => void; busy?: boolean }) {
  return (
    <div role="status" className="flex items-center justify-center gap-2 px-3 py-2 text-xs text-muted-foreground">
      <span>{text}</span>
      <Button variant="link" size="sm" className="text-xs" onClick={onRetry} disabled={busy}>{tr('Thử lại')}</Button>
    </div>
  );
}

/** Facebook message saved empty (an old version could not read the Page's template / attachments): the bubble only shows the time. */
function isEmptyFacebookRow(m: any): boolean {
  if (!m || m.is_recalled) return false;
  const att = String(m.attachments ?? '').trim();
  return (!m.msg_type || m.msg_type === 'text') && !String(m.content || '').trim() && (!att || att === '[]' || att === 'null');
}

export default function ConversationList() {
  // Only subscribe to the fields the list uses: `useChatStore()` without a selector makes the whole list (up to 200 rows) render
  // again on every message / typing / seen event of every conversation → scrolling and switching conversations stutter.
  const {
    contacts, setActiveThread, activeThreadId, activeThreadType, activeTopicId, setMessages, updateContact, clearUnread,
    removeContact, drafts, draftTimestamps, syncRepliedState, saveAccountThread,
  } = useChatStore(useShallow(s => ({
    contacts: s.contacts, setActiveThread: s.setActiveThread, activeThreadId: s.activeThreadId,
    activeThreadType: s.activeThreadType, activeTopicId: s.activeTopicId, setMessages: s.setMessages,
    updateContact: s.updateContact, clearUnread: s.clearUnread, removeContact: s.removeContact, drafts: s.drafts,
    draftTimestamps: s.draftTimestamps, syncRepliedState: s.syncRepliedState, saveAccountThread: s.saveAccountThread,
    // Read with getState() in JSX (only the loading indicator) → it must still re-render when it changes
    conversationsLoading: s.conversationsLoading,
  })));

  // Debug: log when contacts change
  const prevCountRef = useRef(0);
  useEffect(() => {
    if (activeAccountId) {
      const c = contacts[activeAccountId];
      const count = c?.length || 0;
      if (count !== prevCountRef.current) {
        console.log(`[ConversationList] 📋 contacts[${activeAccountId}] ${prevCountRef.current} → ${count} items`, count > 0 ? `sample: ${c[0]?.display_name || ''} keys=${Object.keys(c[0]||{}).join(',')}` : '(empty)');
        prevCountRef.current = count;
      }
    }
  });
  const { activeAccountId, accounts: allAccountsList, setActiveAccount } = useAccountStore(useShallow(s => ({
    activeAccountId: s.activeAccountId, accounts: s.accounts, setActiveAccount: s.setActiveAccount,
  })));
  const activeAccountObj = allAccountsList.find(a => a.zalo_id === activeAccountId);
  // groupInfoCache is NOT read here: each group avatar reads its own part (ConversationGroupAvatar); previously every time
  // a group finished loading its avatar / members, the whole list was rebuilt.
  const { labels: allLabels, setLabels, showNotification, setMuted, clearMuted, isMuted: isMutedFn, setGroupInfo,
    othersConversations: allOthers, loadFlags, addToOthers, removeFromOthers,
    mergedInboxMode, mergedInboxAccounts, mergedInboxFilterAccount, setMobileShowChat,
    hiddenConversations: hiddenAccounts, hiddenUnlocked } = useAppStore(useShallow(s => ({
    labels: s.labels, setLabels: s.setLabels, showNotification: s.showNotification, setMuted: s.setMuted,
    clearMuted: s.clearMuted, isMuted: s.isMuted, setGroupInfo: s.setGroupInfo,
    othersConversations: s.othersConversations, loadFlags: s.loadFlags, addToOthers: s.addToOthers,
    removeFromOthers: s.removeFromOthers, mergedInboxMode: s.mergedInboxMode, mergedInboxAccounts: s.mergedInboxAccounts,
    mergedInboxFilterAccount: s.mergedInboxFilterAccount, setMobileShowChat: s.setMobileShowChat,
    // isMuted() reads mutedThreads → the mute icon must update when it changes
    mutedThreads: s.mutedThreads,
    hiddenConversations: s.hiddenConversations, hiddenUnlocked: s.hiddenUnlocked,
  })));
  // Zalo PIN-hidden conversations (ZL-03): hidden + the account is locked → not shown; hide again automatically when switching accounts / after 5 minutes
  const hiddenLocked = useCallback((zaloId: string | null | undefined, contactId: string) =>
    !!zaloId && !!hiddenAccounts[zaloId]?.has(contactId) && !hiddenUnlocked[zaloId], [hiddenAccounts, hiddenUnlocked]);
  useHiddenAutoRelock(activeAccountId, mergedInboxMode);
  // Green dot for Zalo friends who are online (ZL-01 phase 2): the account being viewed / the Zalo accounts of the merged inbox
  useZaloFriendOnlines((mergedInboxMode ? mergedInboxAccounts : [activeAccountId || ''])
    .filter((id) => !!id && isZalo(allAccountsList.find((a) => a.zalo_id === id)?.channel)));
  useEffect(() => {
    // A hidden conversation is open and the account gets locked again → close the conversation (so the content does not stay on screen)
    if (activeThreadId && activeAccountId && hiddenLocked(activeAccountId, activeThreadId)) setActiveThread(null);
  }, [activeThreadId, activeAccountId, hiddenLocked, setActiveThread]);
  // Local labels work across every channel. Remote Zalo labels must not be
  // shown or loaded while viewing a standalone Telegram/Facebook inbox.
  const canUseZaloLabelFilter = mergedInboxMode || isZalo(activeAccountObj?.channel);
  const isMobile = useIsMobile();

  const [search, setSearch] = useState('');
  const [searchPanelOpen, setSearchPanelOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [phoneResult, setPhoneResult] = useState<any>(null);
  const [phoneSearching, setPhoneSearching] = useState(false);
  /** Phone number waiting for the account to be chosen for the search (merged-inbox mode, no filter chosen yet) */
  const [phoneSearchPendingPhone, setPhoneSearchPendingPhone] = useState<string | null>(null);
  /** The latest phone lookup: an older lookup's late result (the user kept typing / closed it) must not show again. */
  const phoneSearchSeqRef = useRef(0);
  const [addFriendModal, setAddFriendModal] = useState<{ userId: string; displayName: string; avatar: string } | null>(null);
  const [sendingFriendReq, setSendingFriendReq] = useState(false);
  const [filter, setFilter] = useState<FilterType>('all');
  /** Filter by the date range of the last message (⋮ menu), used together with every other filter. */
  const [dateRange, setDateRange] = useState<ConversationDateRange | null>(null);
  // "Có ghi chú" (Has notes), optionally by when the notes were written; the DB filters it (crm_notes)
  const [notesFilter, setNotesFilter] = useState<ConversationNotesFilter | null>(null);
  const notesKey = notesFilterKey(notesFilter);
  // A note saved or deleted anywhere (Boss, employees) while the notes filter is on: read the list again
  const [notesVersion, setNotesVersion] = useState(0);
  useEffect(() => {
    if (!notesFilter) return;
    const onNoteChanged = () => setNotesVersion((v) => v + 1);
    window.addEventListener('ui:noteChanged', onNoteChanged);
    return () => window.removeEventListener('ui:noteChanged', onNoteChanged);
  }, [notesFilter]);
  const [customRangeOpen, setCustomRangeOpen] = useState(false);
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [channelFilter, setChannelFilter] = useState<Channel | 'all'>('all');
  const [filterLabelIds, setFilterLabelIds] = useState<number[]>([]);
  const [filterLabelSource, setFilterLabelSource] = useState<LabelSource>('local');
  const [filterLabelMode, setFilterLabelMode] = useState<'all' | 'any'>('all'); // 'all' = AND, 'any' = OR
  const [filterDropdownOpen, setFilterDropdownOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  // Motion for the ⋮ menu (ref set below); the hook must run on every render
  const moreMenuMotionRef = useOverlayMotion('popover');
  // Zalo pins / in-app pins per ACCOUNT: a failed load keeps the old pin set of that exact account (previously
  // was replaced with an empty set, and switching accounts also carried the previous account's pin set over).
  const [zaloPinsByAccount, setZaloPinsByAccount] = useState<Record<string, Set<string>>>({});
  const [localPinsByAccount, setLocalPinsByAccount] = useState<Record<string, Set<string>>>({});
  // Pinned conversations sit on a later page (the list is paged by last message time) → loaded by id separately, KEPT OUT of the store:
  // paging computes the offset from the number of conversations in the store; adding them there would make the later pages skip conversations.
  const [pinnedExtrasByAccount, setPinnedExtrasByAccount] = useState<Record<string, any[]>>({});
  const pinnedExtrasRequestedRef = useRef(new Set<string>());
  const pinnedThreads = (activeAccountId && zaloPinsByAccount[activeAccountId]) || EMPTY_THREAD_SET;
  const localPinnedThreads = (activeAccountId && localPinsByAccount[activeAccountId]) || EMPTY_THREAD_SET;
  // "Tin đánh dấu" (Marked messages) (⋮ menu) replaces the conversation list while open
  const [starredPanelOpen, setStarredPanelOpen] = useState(false);
  // "Tự động đánh dấu đã đọc" (Auto mark as read) (⋮ menu → Auto)
  const [autoReadOpen, setAutoReadOpen] = useState(false);
  // "Đánh dấu đã trả lời hàng loạt" (Bulk mark as replied) (⋮ menu → Auto)
  const [bulkRepliedOpen, setBulkRepliedOpen] = useState(false);
  const autoReadProgress = useAutoReadStore(s => (s.job.status === 'running' ? `${s.job.done}/${s.job.total}` : ''));
  const [failedAvatars, setFailedAvatars] = useState<Set<string>>(() => new Set());
  const [ctxMenu, setCtxMenu] = useState<{ contactId: string; zaloId: string; x: number; y: number } | null>(null);
  const [labelPickerId, setLabelPickerId] = useState<string | null>(null);
  const [muteSubmenuId, setMuteSubmenuId] = useState<string | null>(null);
  const [labelsVersion, setLabelsVersion] = useState(0);
  const [inlineLabelPicker, setInlineLabelPicker] = useState<{ contactId: string; zaloId: string; x: number; y: number } | null>(null);
  const [localLabelsByAccount, setLocalLabelsByAccount] = useState<Record<string, LocalLabelData[]>>({});
  const [localLabelThreadMapByAccount, setLocalLabelThreadMapByAccount] = useState<Record<string, Record<string, number[]>>>({});
  /** Account whose most recent Local labels load failed (an empty label list ≠ "no labels yet") */
  const [localLabelsFailed, setLocalLabelsFailed] = useState<Record<string, boolean>>({});
  const [inviteContactId, setInviteContactId] = useState<string | null>(null);
  const [editLabelsOpen, setEditLabelsOpen] = useState(false);
  const [editLabelsZaloId, setEditLabelsZaloId] = useState<string | null>(null);
  const [editLabelsPickerOpen, setEditLabelsPickerOpen] = useState(false);
  const [syncingLabels, setSyncingLabels] = useState(false);
  // Forum topics state
  const [forumChatId, setForumChatId] = useState<string | null>(null);
  const [forumChatName, setForumChatName] = useState('');
  const [forumAccountId, setForumAccountId] = useState<string | null>(null);

  // Topics can be turned off on Telegram at any time (event:forumTopicsChanged
  // or a background recheck). The open panel then closes by itself and the
  // group stays on screen as a normal chat: activeTopicId is null, so every
  // message of the group is shown.
  const forumContactIsForum = useChatStore((s) => {
    if (!forumAccountId || !forumChatId) return undefined;
    return (s.contacts[forumAccountId] || []).find((c) => String(c.contact_id) === String(forumChatId))?.is_forum;
  });
  // Close the panel and drop any open topic: with activeTopicId null the chat
  // window loads and shows every message of the group.
  const closeForumPanel = useCallback((chatId: string) => {
    setForumChatId(null);
    setForumAccountId(null);
    if (useChatStore.getState().activeThreadId === chatId) {
      useChatStore.setState({ activeTopicId: null, activeForumTopicId: null, activeTopicTitle: null });
    }
  }, []);

  useEffect(() => {
    if (forumChatId && forumAccountId && shouldCloseForumPanel(forumContactIsForum)) {
      closeForumPanel(forumChatId);
    }
  }, [forumChatId, forumAccountId, forumContactIsForum, closeForumPanel]);

  const handleForumNotForum = useCallback(() => {
    if (!forumAccountId || !forumChatId) return;
    useChatStore.getState().updateContact(forumAccountId, { contact_id: forumChatId, is_forum: 0 } as any);
    closeForumPanel(forumChatId);
    showNotification(tr('Nhóm này đã tắt chủ đề'), 'info');
  }, [forumAccountId, forumChatId, closeForumPanel, showNotification]);
  // Merged inbox (no account filter): My Documents lists of the accounts, opened from the shared "My Documents" row
  const [myDocsPanelOpen, setMyDocsPanelOpen] = useState(false);
  const ctxRef = useRef<HTMLDivElement>(null);
  // ⋯ / right-click menu of a conversation: kept inside the window (opens above the point when its items do not fit below)
  const ctxMenuStyle = useMenuPlacement(ctxRef, ctxMenu?.x ?? 0, ctxMenu?.y ?? 0, [ctxMenu?.contactId, ctxMenu?.zaloId]);
  // Its mute sub-menu opens to the left / upward when there is no room on the right / below
  const muteRowRef = useRef<HTMLDivElement>(null);
  const muteSubmenuRef = useRef<HTMLDivElement>(null);
  const [muteSubmenuSide, setMuteSubmenuSide] = useState({ left: false, up: false });
  useLayoutEffect(() => {
    const row = muteRowRef.current;
    const submenu = muteSubmenuRef.current;
    if (!muteSubmenuId || !row || !submenu) return;
    const rect = row.getBoundingClientRect();
    const next = {
      left: rect.right + submenu.offsetWidth + scalePx(8) > window.innerWidth,
      up: rect.top + submenu.offsetHeight + scalePx(8) > window.innerHeight,
    };
    setMuteSubmenuSide(prev => (prev.left === next.left && prev.up === next.up ? prev : next));
  }, [muteSubmenuId]);
  const filterRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  // Prevents the activeAccountId useEffect from overriding a manual merged-mode selection
  const isManualSelectingRef = React.useRef(false);
  const isEmp = useEmployeeStore(s => s.mode === 'employee');
  // Open conversation → "Thêm lịch hẹn" (Add appointment) (quick action) attaches an appointment to this conversation.
  const activeThreadContact = activeAccountId && activeThreadId
    ? (contacts[activeAccountId] || []).find(c => c.contact_id === activeThreadId)
    : undefined;
  const activeThreadName = activeThreadContact?.alias || activeThreadContact?.display_name || activeThreadId || '';
  const quickActiveThread = useMemo(
    () => (activeThreadId ? { id: activeThreadId, name: activeThreadName } : null),
    [activeThreadId, activeThreadName],
  );

  const effectiveFilterLabelSource: LabelSource = canUseZaloLabelFilter ? filterLabelSource : 'local';
  useEffect(() => {
    if (!canUseZaloLabelFilter && filterLabelSource !== 'local') {
      setFilterLabelSource('local');
      setFilterLabelIds([]);
    }
  }, [canUseZaloLabelFilter, filterLabelSource]);

  /** Loading state for the initial fetch: avoids showing the empty state before there is data */
  const [initialLoading, setInitialLoading] = useState(true);

  /** Proxy Zalo API calls through Boss in employee mode */
  const zaloApi = useCallback(async (method: string, params: any) => {
    if (isEmp) {
      // The conversation's account (buildZaloAuth → auth.accountId) before the account being viewed: the merged list covers several accounts
      const zaloId = params.auth?.zaloId || params.auth?.accountId || params.zaloId || activeAccountId || '';
      return ipc.employee?.proxyAction(`zalo:${method}`, {
        ...params,
        auth: { zaloId },
      });
    }
    const m = (ipc.zalo as any)?.[method];
    return m?.(params);
  }, [isEmp, activeAccountId]);

  // ── Pagination: fixed at 200 conversations per page, infinite scroll ──────
  const [displayCount, setDisplayCount] = useState(CONVERSATION_DISPLAY_STEP);
  // Server-side paging (offset / more / done) + repeated load errors. An error keeps the offset + hasMore so it can be retried
  // (backoff / "Thử lại" (Retry) / reconnect); it stops for good only when the server says there is no more.
  const [paging, setPaging] = useState<ConversationPaging>(INITIAL_CONVERSATION_PAGING);
  const conversationHasMore = paging.hasMore;
  const conversationNextOffset = paging.nextOffset;
  const conversationExhausted = paging.exhausted;
  const [conversationLoadingMore, setConversationLoadingMore] = useState(false);

  // ── DB-level filtered contacts (faster than filtering in memory) ──────
  const [dbFilteredContacts, setDbFilteredContacts] = useState<any[] | null>(null);
  // The filtered list is a DB snapshot. Re-read it whenever the Others flags
  // reload (they reload after every Telegram/Zalo contact refresh), so a newly
  // archived or brand-new conversation shows up without switching tabs.
  const othersSnapshotKey = mergedInboxMode ? allOthers : allOthers[activeAccountId || ''];
  useEffect(() => {
    const hasFilter = channelFilter !== 'all' || !!search || filter === 'unread' || filter === 'others'
      || filter === 'unreplied' || !!dateRange || !!notesFilter;
    if (!hasFilter) { setDbFilteredContacts(null); return; }

    let cancelled = false;
    const filterOpts = {
      channel: channelFilter !== 'all' ? channelFilter : undefined,
      search: search || undefined,
      unreadOnly: filter === 'unread' ? true : undefined,
      othersOnly: filter === 'others' ? true : undefined,
      excludeOthers: filter !== 'others' ? true : undefined,
      // Unreplied: a 1:1 conversation whose latest real message is from the other person (shared/chat/replyState, computed in the DB)
      unrepliedOnly: filter === 'unreplied' ? true : undefined,
      fromTs: dateRange?.fromTs,
      toTs: dateRange?.toTs,
      ...notesFilterQuery(notesFilter),
    };

    // DataAccessor: Boss / standalone reads this machine's DB (IPC), employees read Boss's DB (REST). Previously it called IPC directly, so
    // on an employee machine every filter returned an empty list
    if (mergedInboxMode && mergedInboxAccounts.length > 0) {
      // Merged mode: query the DB for each account, then merge
      Promise.all(
        mergedInboxAccounts.map(zaloId =>
          DataAccessor.getContactsFiltered({ zaloId, ...filterOpts })
            .then((r) => (r?.success ? (r.contacts || []) : null))
            .catch(() => null)
        )
      ).then((results) => {
        if (cancelled) return;
        // Every account read failed (employee lost the Boss connection): keep the list on screen, do not replace it with an empty list
        if (results.every((items) => items === null)) return;
        const merged = results.flatMap((items) => items || []);
        // Dedup by contact_id (keep the latest)
        const seen = new Map<string, any>();
        for (const c of merged) {
          const key = `${c.owner_zalo_id}_${c.contact_id}`;
          if (!seen.has(key)) seen.set(key, c);
        }
        setDbFilteredContacts(Array.from(seen.values()));
      });
    } else if (activeAccountId) {
      // Single mode: query the DB for the current account (read error → keep the list on screen)
      DataAccessor.getContactsFiltered({ zaloId: activeAccountId, ...filterOpts })
        .then((res) => {
          if (!cancelled && res?.success && Array.isArray(res.contacts)) {
            setDbFilteredContacts(res.contacts);
          }
        }).catch(() => {});
    }

    return () => { cancelled = true; };
  }, [activeAccountId, mergedInboxMode, mergedInboxAccounts.join(','), channelFilter, search, filter, othersSnapshotKey, dateRange?.fromTs, dateRange?.toTs, notesKey, notesVersion]);

  // A filtered DB query is a snapshot. Selection immediately clears unread in
  // the Zustand store, so overlay the live item before rendering; otherwise a
  // conversation in "Khác" (Other) keeps its 99+ badge until a tab change re-runs the
  // database query.
  const dbFilteredContactsWithLiveState = useMemo(() => {
    if (!dbFilteredContacts) return null;
    // Map by account (keep the first element, like .find): previously each conversation's .find() scanned the whole contact list,
    // and re-ran on every incoming message while filtering
    const liveByOwner = new Map<string, Map<string, any>>();
    const getLive = (ownerId: string, contactId: string) => {
      let byId = liveByOwner.get(ownerId);
      if (!byId) {
        byId = new Map();
        for (const item of contacts[ownerId] || []) {
          if (!byId.has(item.contact_id)) byId.set(item.contact_id, item);
        }
        liveByOwner.set(ownerId, byId);
      }
      return byId.get(contactId);
    };
    return dbFilteredContacts.map((contact) => {
      const ownerId = contact.owner_zalo_id || activeAccountId;
      const live = ownerId ? getLive(ownerId, contact.contact_id) : undefined;
      return live ? { ...contact, ...live } : contact;
    });
  }, [dbFilteredContacts, contacts, activeAccountId]);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  // Group avatars only load when the row enters the viewport (+240px before / after scrolling): one observer for the whole list
  const [listContainerEl, setListContainerEl] = useState<HTMLDivElement | null>(null);
  const setListContainer = useCallback((el: HTMLDivElement | null) => {
    listContainerRef.current = el;
    setListContainerEl(el);
  }, []);
  const [groupAvatarObserver, setGroupAvatarObserver] = useState<IntersectionObserver | null>(null);
  useEffect(() => {
    if (!listContainerEl || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target as HTMLElement;
        observer.unobserve(el);
        // Group rows (all channels) and Telegram 1:1 rows without an avatar share this observer
        if (el.dataset.tgAvatarUser) requestTelegramUserAvatar(el.dataset.tgAvatarAccount || '', el.dataset.tgAvatarUser);
        else requestGroupAvatar(el.dataset.avatarAccount || '', el.dataset.avatarGroup || '');
      }
    }, { root: listContainerEl, rootMargin: '240px 0px' });
    setGroupAvatarObserver(observer);
    return () => {
      observer.disconnect();
      setGroupAvatarObserver(null);
    };
  }, [listContainerEl]);
  const sentinelRef = useRef<HTMLDivElement>(null);

  // ── Scroll position per list ─────────────────────────────────────────
  // A list = account (or merged inbox) + folder / filter / label / channel. Switching to another list and back: go back to
  // the same place; a new list opens from the top. Previously the scroll element kept the scrollTop of the previous list while the row count
  // went back to 60 → the browser clamped it down to the END of the new list ("jumped to the bottom"); the merged inbox even did this every time it opened
  // conversations of another account (switching the open account changes the row count to 60).
  const listBaseKey = [
    mergedInboxMode ? `merged:${mergedInboxFilterAccount || ''}` : `acc:${activeAccountId || ''}`,
    filter, filterLabelIds.join(','), channelFilter, dateRange ? `${dateRange.fromTs}-${dateRange.toTs}` : '', notesKey,
  ].join('|');
  const listViewKey = search ? `${listBaseKey}|q:${search}` : listBaseKey;
  const listViewStateRef = useRef(new Map<string, { top: number; count: number }>());
  const listViewKeyRef = useRef(listViewKey);
  const lastListScrollTopRef = useRef(0);
  const displayCountRef = useRef(displayCount);
  displayCountRef.current = displayCount;
  const pendingListScrollRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const prevKey = listViewKeyRef.current;
    if (prevKey === listViewKey) return;
    // Search results are temporary: their position is not remembered
    if (!prevKey.includes('|q:')) {
      listViewStateRef.current.set(prevKey, { top: lastListScrollTopRef.current, count: displayCountRef.current });
    }
    listViewKeyRef.current = listViewKey;
    const saved = listViewKey.includes('|q:') ? undefined : listViewStateRef.current.get(listViewKey);
    setDisplayCount(Math.max(CONVERSATION_DISPLAY_STEP, saved?.count || 0));
    pendingListScrollRef.current = saved && saved.top > 0 ? saved.top : null;
    const el = listContainerRef.current;
    if (el) el.scrollTop = 0;
    lastListScrollTopRef.current = 0;
  }, [listViewKey]);

  // Go back to the old place once the list has built enough rows (a list filtered from the DB can arrive a few frames later)
  useLayoutEffect(() => {
    const target = pendingListScrollRef.current;
    const el = listContainerRef.current;
    if (target == null || !el) return;
    if (el.scrollHeight - el.clientHeight >= target) {
      el.scrollTop = target;
      lastListScrollTopRef.current = target;
      pendingListScrollRef.current = null;
    }
  });

  const handleListScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const top = event.currentTarget.scrollTop;
    lastListScrollTopRef.current = top;
    // The user scrolls on their own while waiting for the restore → stop restoring
    if (top > 0 && pendingListScrollRef.current != null && Math.abs(top - pendingListScrollRef.current) > 2) {
      pendingListScrollRef.current = null;
    }
  }, []);
  const loadMoreConversationsRef = useRef<() => void>(() => {});
  const pagingAccountRef = useRef(activeAccountId);

  // Paging when the account / filter changes (the number of rows built per list: see listViewKey above)
  useEffect(() => {
    const accountChanged = pagingAccountRef.current !== activeAccountId;
    pagingAccountRef.current = activeAccountId;
    setPaging(prev => {
      // Only the filter changed: the FIRST page load that just failed must still be retried → keep the error count
      const next = !accountChanged && prev.failedPage === 'first'
        ? { ...INITIAL_CONVERSATION_PAGING, failures: prev.failures, failedPage: prev.failedPage }
        : INITIAL_CONVERSATION_PAGING;
      return samePaging(prev, next) ? prev : next;
    });
  }, [activeAccountId, filter, filterLabelIds, search, mergedInboxFilterAccount, channelFilter]);

  useEffect(() => {
    if (!activeAccountId || mergedInboxMode || conversationExhausted) return;
    const count = contacts[activeAccountId]?.length || 0;
    if (count >= PAGE_SIZE) {
      setPaging(prev => {
        const nextOffset = Math.max(prev.nextOffset, count);
        return nextOffset === prev.nextOffset && prev.hasMore ? prev : { ...prev, nextOffset, hasMore: true };
      });
    }
  }, [activeAccountId, contacts, mergedInboxMode, conversationExhausted]);

  const loadMoreConversations = useCallback(async () => {
    if (!activeAccountId || mergedInboxMode || conversationLoadingMore || !conversationHasMore) return;
    const accountId = activeAccountId;
    setConversationLoadingMore(true);
    let result: Awaited<ReturnType<typeof DataAccessor.getConversations>> | null = null;
    try {
      result = await DataAccessor.getConversations(accountId, PAGE_SIZE, conversationNextOffset);
      const items = !isReadFailure(result) && Array.isArray(result?.items) ? result.items : [];
      if (items.length > 0) {
        // Read the list AFTER loading finishes: conversations / new messages that arrived while waiting are not overwritten
        const current = useChatStore.getState().contacts[accountId] || [];
        const seen = new Set(current.map((contact) => contact.contact_id));
        const merged = [
          ...current,
          ...items.filter((contact: any) => !seen.has(contact.contact_id)),
        ];
        useChatStore.getState().setContacts(accountId, merged);
      }
    } catch (err) {
      console.warn('[ConversationList] Failed to load more contacts:', err);
      result = null;
    } finally {
      setConversationLoadingMore(false);
    }
    if (isReadFailure(result)) {
      console.warn(`[ConversationList] Không tải được thêm hội thoại (${accountId}): ${readFailureMessage(result)}`);
    }
    // Account changed while waiting → the paging already belongs to the new account
    if (useAccountStore.getState().activeAccountId !== accountId) return;
    // Error: keep the offset + hasMore (no longer "give up" for good after one error)
    setPaging(prev => nextConversationPaging(prev, result, 'more'));
  }, [activeAccountId, mergedInboxMode, conversationHasMore, conversationLoadingMore, conversationNextOffset]);

  loadMoreConversationsRef.current = loadMoreConversations;

  /**
   * First page of conversations for `zaloId`: the top of the list comes from the server, and the part already loaded after it is kept.
   * `updatePaging`: the first load / a retry of the first load (resets the paging); a refresh on reconnect only merges.
   * Error → keep the current list, record the error so that "Thử lại" (Retry) can run (it no longer becomes "Không có hội thoại" (No conversations)).
   */
  const loadFirstConversationPage = async (zaloId: string, updatePaging: boolean): Promise<void> => {
    if (useChatStore.getState().conversationsLoading[zaloId]) return;
    useChatStore.getState().setConversationsLoading(zaloId, true);
    try {
      let result: Awaited<ReturnType<typeof DataAccessor.getConversations>> | null = null;
      try {
        result = await DataAccessor.getConversations(zaloId, PAGE_SIZE, 0);
      } catch (err) {
        console.warn('[ConversationList] Failed to load contacts:', err);
      }
      const applyPaging = updatePaging && useAccountStore.getState().activeAccountId === zaloId;
      if (applyPaging) setPaging(prev => nextConversationPaging(prev, result, 'first'));
      if (!result || isReadFailure(result)) {
        if (result) console.warn(`[ConversationList] Không tải được hội thoại (${zaloId}): ${readFailureMessage(result)}`);
        // Remove the loading skeleton: show "Không tải được - Thử lại" (Could not load - Retry) (retries itself with backoff / on reconnect)
        if (applyPaging) setInitialLoading(false);
        return;
      }
      const items = Array.isArray(result.items) ? result.items : [];
      if (items.length) {
        const existing = useChatStore.getState().contacts[zaloId] || [];
        const seen = new Set(items.map((contact: any) => contact.contact_id));
        const merged = [
          ...items,
          ...existing.filter((contact) => !seen.has(contact.contact_id)),
        ];
        useChatStore.getState().setContacts(zaloId, merged);
        console.log(`[ConversationList] Loaded ${items.length} contacts for ${zaloId} via DataAccessor`);
      } else if (applyPaging) {
        console.warn(`[ConversationList] No contacts returned for ${zaloId}`);
        // Clear the initial loading right after loading finishes with no data
        setInitialLoading(false);
      }
    } finally {
      useChatStore.getState().setConversationsLoading(zaloId, false);
    }
  };

  /** Retry the conversation load that just failed: the "Thử lại" (Retry) button, backoff, BOSS connection recovers. */
  const retryConversationLoad = () => {
    const accountId = useAccountStore.getState().activeAccountId;
    if (!accountId || mergedInboxMode) return;
    if (paging.failedPage === 'more') loadMoreConversationsRef.current();
    else void loadFirstConversationPage(accountId, true);
  };
  const retryConversationLoadRef = useRef(retryConversationLoad);
  retryConversationLoadRef.current = retryConversationLoad;

  // Automatically retry the failed page: 2 s → 4 → 8 → 16 → 30 s (5 times); after that wait for a scroll / "Thử lại" (Retry) / reconnect
  useEffect(() => {
    if (paging.failures === 0 || mergedInboxMode) return;
    const delay = retryDelayMs(paging.failures);
    if (delay == null) return;
    const timer = setTimeout(() => retryConversationLoadRef.current(), delay);
    return () => clearTimeout(timer);
  }, [paging.failures, mergedInboxMode, activeAccountId]);

  const labels: LabelData[] = activeAccountId ? (allLabels[activeAccountId] || []) : [];
  const othersConversations: Set<string> = activeAccountId ? (allOthers[activeAccountId] || new Set()) : new Set();
  const localLabels: LocalLabelData[] = mergedInboxMode
    ? (() => {
        // Merge local labels from all accounts in merged mode, dedup by name
        const seen = new Map<string, LocalLabelData>();
        for (const zaloId of mergedInboxAccounts) {
          for (const lbl of (localLabelsByAccount[zaloId] || [])) {
            if (!seen.has(lbl.name)) seen.set(lbl.name, lbl);
          }
        }
        return Array.from(seen.values());
      })()
    : (activeAccountId ? (localLabelsByAccount[activeAccountId] || []) : []);

  const loadLocalLabelsForAccount = async (zaloId: string) => {
    try {
      const [labelsRes, threadsRes] = await Promise.all([
        DataAccessor.getLocalLabels({ zaloId }),
        DataAccessor.getLocalLabelThreads({ zaloId }),
      ]);
      const failed = isReadFailure(labelsRes) || isReadFailure(threadsRes);
      setLocalLabelsFailed(prev => (!!prev[zaloId] === failed ? prev : { ...prev, [zaloId]: failed }));
      // Error → keep the account's current labels / label assignment (previously replaced with an empty list: the labels disappeared from the list)
      setLocalLabelsByAccount(prev => mergeAccountOnSuccess(prev, zaloId, labelsRes, () => (labelsRes?.labels || [])
        .filter((l: any) => (l?.is_active ?? 1) === 1)
        .sort((a: any, b: any) => {
          const sa = Number(a?.sort_order ?? 0);
          const sb = Number(b?.sort_order ?? 0);
          if (sa !== sb) return sa - sb;
          return String(a?.name || '').localeCompare(String(b?.name || ''));
        })));
      setLocalLabelThreadMapByAccount(prev => mergeAccountOnSuccess(prev, zaloId, threadsRes, () => {
        const map: Record<string, number[]> = {};
        (threadsRes?.threads || []).forEach((row: any) => {
          const tid = String(row.thread_id || '');
          if (!tid) return;
          if (!map[tid]) map[tid] = [];
          map[tid].push(Number(row.label_id));
        });
        return map;
      }));
    } catch {}
  };

  const localLabelsLoadFailed = mergedInboxMode
    ? mergedInboxAccounts.some(id => localLabelsFailed[id])
    : !!(activeAccountId && localLabelsFailed[activeAccountId]);
  const reloadVisibleLocalLabels = () => {
    const ids = mergedInboxMode ? mergedInboxAccounts : (activeAccountId ? [activeAccountId] : []);
    ids.forEach(id => { loadLocalLabelsForAccount(id).catch(() => {}); });
  };

  /** In-app pins of `zaloId`: a read error keeps the current pin set. */
  const reloadLocalPins = (zaloId: string) => {
    DataAccessor.getLocalPinnedConversations({ zaloId }).then((res: any) => {
      setLocalPinsByAccount(prev => mergeAccountOnSuccess(prev, zaloId, res, () => new Set<string>(res?.threadIds || [])));
    }).catch(() => {});
  };

  /** Zalo pins (getPinConversations) of the Zalo account: an error response keeps the current pin set. */
  const reloadZaloPins = (zaloId: string, auth: any) => {
    // getPinConversations returns { conversations: string[], version: number }
    // where each ID is prefixed with 'u' (user) or 'g' (group)
    zaloApi('getPinConversations', { auth }).then((res: any) => {
      const convIds = res?.response?.conversations;
      if (!Array.isArray(convIds)) return;
      setZaloPinsByAccount(prev => ({ ...prev, [zaloId]: new Set(convIds.map((id: string) => String(id).replace(/^[ug]/, ''))) }));
    }).catch(() => {});
  };

  /** Telegram pinned chats (main list, Telegram's order) of the account: an error keeps the current pin set. */
  const reloadTelegramPins = (zaloId: string) => {
    ipc.telegramUser?.getPinnedDialogs({ accountId: zaloId }).then((res) => {
      if (!res?.success || !Array.isArray(res.pinnedIds)) return;
      setZaloPinsByAccount(prev => ({ ...prev, [zaloId]: new Set<string>(res.pinnedIds!.map(String)) }));
    }).catch(() => {});
  };

  // Most recent secondary data load per account (per list lifecycle: reopening the list reloads it)
  const sideDataLoadedAtRef = useRef(new Map<string, number>());

  // Load labels, pinned, and others conversations when account changes
  useEffect(() => {
    if (!activeAccountId) return;
    const acc = useAccountStore.getState().getActiveAccount();
    if (!acc) return;
    const isZaloChannel = isZalo(acc.channel);
    const auth = buildZaloAuth(acc, activeAccountId);

    // Zalo-only APIs: labels, pin conversations
    if (isZaloChannel) {
      // Labels: use a 12h cache, do not call the API on every tab switch (always call: get the label version of THIS account)
      useAppStore.getState().fetchLabelsWithCache(activeAccountId, auth).then(({ version }) => {
        setLabelsVersion(version);
      }).catch(() => {});
    }

    // Switching back and forth constantly: pins / flags / Local labels / drafts just loaded → reuse them, no longer query and rebuild the list
    const loadedAt = sideDataLoadedAtRef.current.get(activeAccountId) || 0;
    if (Date.now() - loadedAt < ACCOUNT_SIDE_DATA_TTL_MS) return;
    sideDataLoadedAtRef.current.set(activeAccountId, Date.now());
    if (isZaloChannel) reloadZaloPins(activeAccountId, auth);
    else if (isTelegramUser(acc.channel)) reloadTelegramPins(activeAccountId);

    // Load local pinned conversations from DB
    reloadLocalPins(activeAccountId);

    // Load mute + others flags from DB into store cache
    loadFlags(activeAccountId);
    loadLocalLabelsForAccount(activeAccountId).catch(() => {});
    // Load drafts from DB into store for this account
    useChatStore.getState().loadDrafts(activeAccountId).catch(() => {});
  }, [activeAccountId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Load contacts khi chua co (dac biet employee mode qua REST API) ──
  // Khi doi workspace tu BOSS → Employee, App.tsx khong load contacts ma
  // de ConversationList tu load. Neu contacts rong → fetch tu DataAccessor.
  useEffect(() => {
    if (!activeAccountId) return;
    const currentContacts = useChatStore.getState().contacts[activeAccountId] || [];
    if (currentContacts.length > 0) {
      setPaging(prev => {
        const hasMore = currentContacts.length >= PAGE_SIZE && !prev.exhausted;
        return prev.nextOffset === currentContacts.length && prev.hasMore === hasMore
          ? prev
          : { ...prev, nextOffset: currentContacts.length, hasMore };
      });
      // A Telegram event can create one in-memory contact before the initial
      // database hydration runs. Do not treat that partial cache as a complete
      // standalone inbox, otherwise the remaining saved conversations never
      // reach the list after an app restart.
      if (conversationExhausted || currentContacts.length >= PAGE_SIZE) return;
    }
    void loadFirstConversationPage(activeAccountId, true);
  }, [activeAccountId, isEmp, conversationExhausted]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Clear initial loading when contacts load for the first time ───────────────────
  // In employee mode with high ping, avoid showing the empty state before the fetch finishes
  useEffect(() => {
    if (!activeAccountId) {
      setInitialLoading(true);
      return;
    }
    // If contacts already have data → initial load complete
    if ((contacts[activeAccountId]?.length || 0) > 0) {
      setInitialLoading(false);
      return;
    }
    // Safety fallback: clear after 8s
    const timeout = setTimeout(() => setInitialLoading(false), INITIAL_LOADING_TIMEOUT_MS);
    return () => clearTimeout(timeout);
  }, [activeAccountId, contacts]);

  // Watch contacts for the current account: clear the initial loading when the data arrives
  useEffect(() => {
    if (!activeAccountId || !initialLoading) return;
    if ((contacts[activeAccountId]?.length || 0) > 0) {
      setInitialLoading(false);
    }
  }, [activeAccountId, contacts, initialLoading]);

  // Reload local labels when toggled from MessageInput, ChatHeader, CRM, etc., and when Boss / another employee changes them
  // (relay db:localLabelChanged / db:localLabelThreadChanged → useZaloEvents re-emits them as window events)
  useEffect(() => {
    const isVisibleAccount = (zaloId: string) => zaloId === activeAccountId || (mergedInboxMode && mergedInboxAccounts.includes(zaloId));
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const zaloId = detail?.zaloId;
      if (zaloId) {
        loadLocalLabelsForAccount(zaloId).catch(() => {});
      } else {
        // The shared label definition changes (not tied to an account) → every account being shown (including the merged inbox)
        reloadVisibleLocalLabels();
      }
    };
    window.addEventListener('local-labels-changed', handler);
    // Also reload when label-thread assignments change (assign/remove/bulkAssign): the exact account of the event
    const handleThreadLabelsChanged = (e: Event) => {
      const owner = String((e as CustomEvent).detail?.ownerZaloId || '');
      if (owner && !isVisibleAccount(owner)) return; // accounts not shown: reload when opened
      const target = owner || activeAccountId;
      if (target) loadLocalLabelsForAccount(target).catch(() => {});
    };
    window.addEventListener('ui:threadLabelsChanged', handleThreadLabelsChanged);
    return () => {
      window.removeEventListener('local-labels-changed', handler);
      window.removeEventListener('ui:threadLabelsChanged', handleThreadLabelsChanged);
    };
  }, [activeAccountId, contacts, mergedInboxMode, mergedInboxAccounts.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  // Listen for Ctrl+K from MessageInput → focus conversation search
  useEffect(() => {
    const handler = () => {
      setSearchPanelOpen(true);
      setTimeout(() => searchInputRef.current?.focus(), 50);
    };
    window.addEventListener('focus:conversationSearch', handler);
    return () => window.removeEventListener('focus:conversationSearch', handler);
  }, []);

  // Refresh local pinned threads when the pin state changes: Ctrl+P (MessageInput: only zaloId → read again) or relay
  // db:pinnedConversationChanged (useZaloEvents: has threadId + isPinned → apply directly, no asking Boss again; echoes
  // of my own actions / pins from ConversationInfo, GroupInfoPanel also arrive here)
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const zaloId = detail?.zaloId ? String(detail.zaloId) : '';
      if (!zaloId) return;
      const threadId = detail?.threadId ? String(detail.threadId) : '';
      if (threadId && typeof detail?.isPinned === 'boolean') {
        const pinned: boolean = detail.isPinned;
        setLocalPinsByAccount(prev => {
          const current = prev[zaloId];
          // Account has not loaded pins yet (loaded when opened) / state unchanged → keep the same object (no re-render)
          if (!current || current.has(threadId) === pinned) return prev;
          return withThreadPinned(prev, zaloId, threadId, pinned);
        });
        return;
      }
      if (zaloId === activeAccountId) reloadLocalPins(zaloId);
    };
    window.addEventListener('local-pin-changed', handler);
    return () => window.removeEventListener('local-pin-changed', handler);
  }, [activeAccountId, contacts]); // eslint-disable-line react-hooks/exhaustive-deps

  // Telegram pinned chats changed (pinned on another device, or a pin from here read back in Telegram's order): main sends the list
  useEffect(() => ipc.on?.('db:unreadChanged', (data: any) => {
    if (data?.source !== 'telegram_pins' || !data?.zaloId || !Array.isArray(data?.pinnedIds)) return;
    const zaloId = String(data.zaloId);
    setZaloPinsByAccount(prev => ({ ...prev, [zaloId]: new Set<string>(data.pinnedIds.map(String)) }));
  }), []);

  useEffect(() => {
    if (!mergedInboxMode) return;
    mergedInboxAccounts.forEach((zaloId) => {
      loadLocalLabelsForAccount(zaloId).catch(() => {});
    });
  }, [mergedInboxMode, mergedInboxAccounts.join(',')]);

  // Group avatars: loaded by the visible row (ConversationGroupAvatar → groupAvatarLoader), not by scanning the whole account.

  // Background fetch group info for groups without real names
  // Runs only once when activeAccountId changes: do NOT depend on contacts
  // so that the API is not called constantly on every new message
  const groupNamesFetchedAtRef = useRef(new Map<string, number>());
  useEffect(() => {
    if (!activeAccountId) return;
    const acc = useAccountStore.getState().getActiveAccount();
    if (!acc) return;
    // Guard: fetch group info only for Zalo accounts
    if (isNonZalo(acc.channel)) return;
    // Switching back and forth between accounts: this account's group names were already asked within 10 minutes → skip
    const fetchedAt = groupNamesFetchedAtRef.current.get(activeAccountId) || 0;
    if (Date.now() - fetchedAt < 10 * 60_000) return;
    groupNamesFetchedAtRef.current.set(activeAccountId, Date.now());
    const auth = buildZaloAuth(acc, activeAccountId);

    // Short delay so contacts have time to load from the DB
    const timer = setTimeout(async () => {
      const accountContacts = useChatStore.getState().contacts[activeAccountId] || [];

      // Only fetch groups that really have no name yet (the name is a numeric ID or empty)
      const groupsNeedingInfo = accountContacts.filter(c => {
        if (c.contact_type !== 'group') return false;
        const name = c.display_name || '';
        // Has a real name → skip
        return !(name && name !== c.contact_id && !/^\d+$/.test(name));

      }).slice(0, 15); // Batch limit to avoid too many requests

      if (groupsNeedingInfo.length === 0) return;

      const groupIds = groupsNeedingInfo.map(c => c.contact_id);
      try {
        const res = await ipc.zalo?.getGroupInfo({ auth, groupId: groupIds });
        const gridMap = res?.response?.gridInfoMap || res?.response?.changed_groups || {};
        for (const [gId, gData] of Object.entries(gridMap) as [string, any][]) {
          const name: string = gData.name || gData.nameChanged || gId;
          const avatar: string = gData.avt || gData.fullAvt || '';
          const adminIds: string[] = gData.adminIds || gData.subAdmins || [];
          const creatorId: string = gData.creatorId || gData.creator || '';

          // Update the contact with contact_type = 'group'
          updateContact(activeAccountId, { contact_id: gId, display_name: name, avatar_url: avatar, contact_type: 'group' });
          DataAccessor.updateContactProfile({
            zaloId: activeAccountId,
            contactId: gId,
            displayName: name,
            avatarUrl: avatar,
            phone: '',
            contactType: 'group'  // ← FIX
          }).catch(() => {});

          // Parse and save members if there are any: only when the DB does not have them yet (avoid overwriting on every account switch)
          const rawMembers: any[] = gData.memVerList || gData.memberList || gData.members || gData.currentMems || [];
          // memVerList can be an array of strings "uid_version" or an array of objects
          const members = rawMembers.map((m: any) => {
            let memberId: string;
            if (typeof m === 'string') {
              memberId = m.replace(/_\d+$/, '');
            } else {
              memberId = String(m.id || m.userId || m.uid || m.memberId || '');
            }
            return {
              memberId,
              displayName: (typeof m === 'object' ? (m.dName || m.displayName || m.name || '') : ''),
              avatar: (typeof m === 'object' ? (m.avt || m.avatar || '') : ''),
              role: memberId === creatorId ? 1 : adminIds.includes(memberId) ? 2 : 0,
            };
          }).filter((m: any) => m.memberId);

          if (members.length > 0) {
            // Check the DB first: if it already has members, skip
            const existingMembers = await DataAccessor.getGroupMembers({ zaloId: activeAccountId, groupId: gId }).catch(() => null);
            if (!existingMembers?.members?.length) {
              DataAccessor.saveGroupMembers({ zaloId: activeAccountId, groupId: gId, members }).catch(() => {});
            }
          }

          setGroupInfo(activeAccountId, gId, {
            groupId: gId,
            name,
            avatar,
            memberCount: gData.totalMember || members.length,
            members: members.map((m: any) => ({
              userId: m.memberId,
              displayName: m.displayName,
              avatar: m.avatar,
              role: m.role,
            })),
            creatorId,
            adminIds,
            settings: gData.setting || {},
            fetchedAt: Date.now(),
          });
        }
      } catch (err: any) {
        console.warn('[ConversationList] batch getGroupInfo error:', err?.message);
      }
    }, 1500); // 1.5 s delay so contacts have time to load

    return () => clearTimeout(timer);
  }, [activeAccountId]); // Do NOT add contacts to the deps!

  // Close context menu and dropdowns on outside click
  useEffect(() => {
    if (!ctxMenu && !moreMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (ctxMenu && ctxRef.current && !ctxRef.current.contains(e.target as Node)) {
        setCtxMenu(null); setLabelPickerId(null); setMuteSubmenuId(null);
      }
      if (moreMenuOpen && moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [ctxMenu, moreMenuOpen]);

  const accountContacts = activeAccountId ? (contacts[activeAccountId] || []) : [];
  // Do not count unread of conversations in the "Khác" folder
  const unreadCount = accountContacts.reduce((s, c) => {
    if (othersConversations.has(c.contact_id)) return s;
    if (hiddenAccounts[activeAccountId || '']?.has(c.contact_id)) return s; // hidden conversations: not counted as unread
    return s + (c.unread_count > 0 ? 1 : 0);
  }, 0);
  // Separate unread for the "Khác" folder: only used to show the red dot
  const othersUnreadCount = accountContacts.reduce((s, c) => {
    if (!othersConversations.has(c.contact_id) || isTelegramNonMember(c)) return s;
    return s + (c.unread_count > 0 ? 1 : 0);
  }, 0);
  // Number of conversations in "Khác (lưu trữ)" (Other (archived)): by the flag in the DB (including pages not loaded yet). Previously it only counted the loaded part (menu 172,
  // label when the folder is opened 183)
  const othersCount = useMemo(() => othersFolderCount(
    mergedInboxMode ? (mergedInboxFilterAccount ? [mergedInboxFilterAccount] : mergedInboxAccounts) : [activeAccountId || ''],
    allOthers,
    hiddenLocked,
  ), [mergedInboxMode, mergedInboxFilterAccount, mergedInboxAccounts, activeAccountId, allOthers, hiddenLocked]);

  // Zalo "My Documents": Zalo's existing conversation, synced with Zalo (ID = loginInfo.send2me_id, NOT the UID of
  // me). As in Zalo: always at the top of the account's list, cannot be unpinned.
  // Rarely gets new messages, so it is usually on a later page → loaded by id like a pinned conversation (does not build any conversation itself).
  // Telegram: Saved Messages (the conversation with yourself) is also My Documents. The merged inbox without an account filter: 1 shared
  // "My Documents" row at the top, click to pick the account, like a topic of a forum group (MyDocumentsPanel).
  const accountOf = useCallback(
    (accountId?: string | null) => allAccountsList.find(a => a.zalo_id === accountId),
    [allAccountsList],
  );
  const activeMyDocsId = myDocumentsThreadId(activeAccountObj);

  // Zalo pins + on-machine pins + My Documents of the account being viewed (does not apply to the merged inbox)
  const pinnedIdsKey = useMemo(() => {
    if (!activeAccountId || mergedInboxMode) return '';
    const ids = new Set<string>([...pinnedThreads, ...localPinnedThreads]);
    if (activeMyDocsId) ids.add(activeMyDocsId);
    return [...ids].filter(Boolean).sort().join(',');
  }, [activeAccountId, mergedInboxMode, pinnedThreads, localPinnedThreads, activeMyDocsId]);
  const loadedContactCount = activeAccountId ? (contacts[activeAccountId]?.length || 0) : 0;
  const pinnedExtrasRef = useRef(pinnedExtrasByAccount);
  pinnedExtrasRef.current = pinnedExtrasByAccount;
  /** Load by id, separately, the conversations that are not in any page loaded so far (DB, no Zalo call). */
  const requestPinnedExtras = useCallback((accountId: string, ids: string[]) => {
    const loaded = new Set((useChatStore.getState().contacts[accountId] || []).map((contact) => contact.contact_id));
    const fetched = new Set((pinnedExtrasRef.current[accountId] || []).map((contact: any) => contact.contact_id));
    const missing = ids.filter((id) => id && !loaded.has(id) && !fetched.has(id));
    if (missing.length === 0) return;
    // Each set of ids is asked only once (an id not in the DB is dropped); a read error → allow asking again next time
    const requestKey = `${accountId}|${missing.join(',')}`;
    if (pinnedExtrasRequestedRef.current.has(requestKey)) return;
    pinnedExtrasRequestedRef.current.add(requestKey);
    DataAccessor.getConversationsByIds(accountId, missing).then((result: any) => {
      if (!result?.success) {
        pinnedExtrasRequestedRef.current.delete(requestKey);
        return;
      }
      const items: any[] = Array.isArray(result.items) ? result.items : [];
      if (items.length === 0) return;
      setPinnedExtrasByAccount((prev) => {
        const byId = new Map((prev[accountId] || []).map((contact: any) => [contact.contact_id, contact]));
        for (const contact of items) byId.set(contact.contact_id, contact);
        return { ...prev, [accountId]: [...byId.values()] };
      });
    }).catch(() => { pinnedExtrasRequestedRef.current.delete(requestKey); });
  }, []);
  useEffect(() => {
    if (!activeAccountId || !pinnedIdsKey) return;
    requestPinnedExtras(activeAccountId, pinnedIdsKey.split(','));
  }, [activeAccountId, pinnedIdsKey, loadedContactCount, requestPinnedExtras]);
  // Merged inbox: My Documents / Saved Messages of each account being merged
  const mergedMyDocsKey = useMemo(() => {
    if (!mergedInboxMode) return '';
    return mergedInboxAccounts
      .map((accountId) => {
        const threadId = myDocumentsThreadId(accountOf(accountId));
        return threadId ? `${accountId}:${threadId}` : '';
      })
      .filter(Boolean)
      .join(',');
  }, [mergedInboxMode, mergedInboxAccounts, accountOf]);
  useEffect(() => {
    if (!mergedMyDocsKey) return;
    for (const pair of mergedMyDocsKey.split(',')) {
      const [accountId, threadId] = pair.split(':');
      requestPinnedExtras(accountId, [threadId]);
    }
  }, [mergedMyDocsKey, requestPinnedExtras]);

  // Hidden conversations (ZL-03): type the exact PIN → the list ONLY includes that account's hidden conversations (as in Zalo), not mixed with the normal conversations;
  // hidden conversations not in any loaded page are loaded by id (DB, no Zalo call).
  const hiddenViewAccounts = useMemo(
    () => (mergedInboxMode ? mergedInboxAccounts : [activeAccountId || ''])
      .filter((id) => !!id && !!hiddenUnlocked[id] && (hiddenAccounts[id]?.size || 0) > 0),
    [mergedInboxMode, mergedInboxAccounts, activeAccountId, hiddenUnlocked, hiddenAccounts],
  );
  const hiddenViewKey = hiddenViewAccounts
    .map((id) => `${id}:${Array.from(hiddenAccounts[id] || []).sort().join('|')}`)
    .join(',');
  useEffect(() => {
    for (const id of hiddenViewAccounts) requestPinnedExtras(id, Array.from(hiddenAccounts[id] || []));
  }, [hiddenViewKey, requestPinnedExtras]); // eslint-disable-line react-hooks/exhaustive-deps
  const hiddenViewContacts = useMemo(
    () => (hiddenViewAccounts.length > 0 ? hiddenViewRows(hiddenViewAccounts, hiddenAccounts, pinnedExtrasByAccount, contacts) : null),
    [hiddenViewAccounts, hiddenAccounts, pinnedExtrasByAccount, contacts],
  );
  const relockHiddenView = useCallback(() => {
    for (const id of hiddenViewAccounts) useAppStore.getState().setHiddenUnlocked(id, false);
  }, [hiddenViewAccounts]);

  // "Tất cả" (All) = the full list: lit only when no filter is applied; click to clear all filters (tab, label, ⋮ menu: Other / Unreplied /
  // date range / channel) and exit viewing hidden conversations. Previously it only changed the tab: date range / channel filters were kept.
  const listFilterState = { filter, dateRange, notes: notesFilter, channel: channelFilter, hiddenView: !!hiddenViewContacts };
  const listFiltered = isConversationListFiltered(listFilterState);
  const menuFilters = activeMenuFilters(listFilterState);
  const showAllConversations = useCallback(() => {
    setFilter('all');
    setFilterLabelIds([]);
    setDateRange(null);
    setCustomRangeOpen(false);
    setNotesFilter(null);
    setChannelFilter('all');
    setFilterDropdownOpen(false);
    setMoreMenuOpen(false);
    relockHiddenView();
  }, [relockHiddenView]);

  // The displayed list = the loaded pages + pinned conversations loaded separately (not in any loaded page, still pinned)
  const pinnedExtras = (activeAccountId && pinnedExtrasByAccount[activeAccountId]) || EMPTY_PINNED_EXTRAS;
  const accountContactsWithPinned = useMemo(() => {
    if (pinnedExtras.length === 0) return accountContacts;
    const loaded = new Set(accountContacts.map((contact) => contact.contact_id));
    const extras = pinnedExtras.filter((contact: any) => !loaded.has(contact.contact_id) && (
      pinnedThreads.has(contact.contact_id) || localPinnedThreads.has(contact.contact_id)
      || isMyDocumentsContact(contact, activeAccountObj)
    ));
    return extras.length > 0 ? [...accountContacts, ...extras] : accountContacts;
  }, [accountContacts, pinnedExtras, pinnedThreads, localPinnedThreads, activeAccountObj]);

  // ── Filtered list: use the DB result when there is a filter, memory filter as fallback ──
  const filtered = useMemo(() => {
    // Prefer the DB-filtered result (fast, already filtered by channel / search / unread / others at the DB level). When there is no DB filter → the list
    // is in memory right away (the snapshot from the old filter still arrives until the effect runs → the list flashes empty)
    const hasDbFilter = channelFilter !== 'all' || !!search || filter === 'unread' || filter === 'others'
      || filter === 'unreplied' || !!dateRange || !!notesFilter;
    const rawSource = (hasDbFilter ? dbFilteredContactsWithLiveState : null) ?? (notesFilter ? NO_CONTACTS : accountContactsWithPinned);
    // Safety: always remove conversations in "Khác" when not on the "Khác" tab
    const source = (filter === 'others'
      ? rawSource.filter(c => othersConversations.has(c.contact_id))
      : rawSource.filter(c => !othersConversations.has(c.contact_id)))
      .filter(c => !hiddenLocked(c.owner_zalo_id || activeAccountId, c.contact_id))
      // Telegram people saved only for their name / avatar are not conversations (Telegram does not list them); a search still finds them
      .filter(c => !!search || (!isTelegramProfileOnlyRow(c) && !isFacebookProfileOnlyRow(c))
        || pinnedThreads.has(c.contact_id) || localPinnedThreads.has(c.contact_id));

    // Label filter in memory (DB does not support it yet). Unreplied: the DB already filtered it, re-apply on live state (just replied → remove at once)
    const preFiltered = (filter === 'label' || filter === 'unreplied')
      ? source.filter((c) => {
          if (filter === 'unreplied') return isUnrepliedConversation(c);
          // label filter
          if (effectiveFilterLabelSource === 'local') {
            const threadMap = localLabelThreadMapByAccount[activeAccountId || ''] || {};
            const threadLabelIds = threadMap[c.contact_id] || [];
            if (filterLabelIds.length > 0) {
              return filterLabelMode === 'all'
                ? filterLabelIds.every(id => threadLabelIds.includes(id))
                : filterLabelIds.some(id => threadLabelIds.includes(id));
            }
            return threadLabelIds.length > 0;
          } else {
            const isGroupC = c.contact_type === 'group';
            const labelCId = isGroupC ? `g${c.contact_id}` : c.contact_id;
            if (filterLabelIds.length > 0) {
              const matchFn = (id: number) => {
                const lbl = labels.find(l => l.id === id);
                return lbl ? (lbl.conversations.includes(labelCId) || lbl.conversations.includes(c.contact_id)) : false;
              };
              return filterLabelMode === 'all'
                ? filterLabelIds.every(matchFn)
                : filterLabelIds.some(matchFn);
            }
            return labels.some(l => l.conversations.includes(labelCId) || l.conversations.includes(c.contact_id));
          }
        })
      : source;

    // The DB snapshot can be stale after opening a conversation. Reapply the
    // unread predicate against live store state so both standard and Others
    // views react in the same render as clearUnread().
    const liveFiltered = (filter === 'unread' || dateRange)
      ? preFiltered.filter(c => (filter !== 'unread' || c.unread_count > 0) && inConversationDateRange(c.last_message_time, dateRange))
      : preFiltered;

    // Telegram: pinned chats in Telegram's order (the pin set keeps it); Zalo pins by last message as before
    const pinOrder = isTelegramUser(activeAccountObj?.channel)
      ? new Map([...pinnedThreads].map((id, index) => [id, index] as const))
      : null;
    // Sort key computed once per conversation (same order): previously each comparison rebuilt the string + looked up a Set
    const sortKeys = new Map<any, { md: number; lp: number; p: number; pr: number; out: number; hasDraft: boolean; draftTs: number; time: number }>();
    for (const c of liveFiltered) {
      const draftKey = `${activeAccountId}_${c.contact_id}`;
      sortKeys.set(c, {
        md: isMyDocumentsContact(c, activeAccountObj) ? 1 : 0,
        lp: localPinnedThreads.has(c.contact_id) ? 1 : 0,
        p: pinnedThreads.has(c.contact_id) ? 1 : 0,
        pr: pinOrder?.get(c.contact_id) ?? 0,
        out: filter === 'others' && isTelegramNonMember(c) ? 1 : 0,
        hasDraft: c.contact_id !== activeThreadId && !!drafts[draftKey],
        draftTs: draftTimestamps[draftKey] || 0,
        time: c.last_message_time || 0,
      });
    }
    return liveFiltered.sort((a, b) => {
      const ka = sortKeys.get(a)!, kb = sortKeys.get(b)!;
      if (ka.md !== kb.md) return kb.md - ka.md;
      if (ka.lp !== kb.lp) return kb.lp - ka.lp;
      if (ka.p !== kb.p) return kb.p - ka.p;
      if (ka.p && ka.pr !== kb.pr) return ka.pr - kb.pr;
      // Groups/channels the account is no longer in never update; keep them
      // below the archived conversations, under their own heading.
      if (filter === 'others' && ka.out !== kb.out) return ka.out - kb.out;
      if (ka.hasDraft !== kb.hasDraft) return ka.hasDraft ? -1 : 1;
      if (ka.hasDraft && kb.hasDraft) return kb.draftTs - ka.draftTs;
      return kb.time - ka.time;
    });
  }, [dbFilteredContactsWithLiveState, accountContactsWithPinned, filter, othersConversations, hiddenLocked, filterLabelIds, effectiveFilterLabelSource, filterLabelMode, labels, localLabelThreadMapByAccount, activeAccountId, localPinnedThreads, pinnedThreads, activeThreadId, drafts, draftTimestamps, activeAccountObj, dateRange, notesFilter, channelFilter, search]);

  // The first Zalo label (in the account's label order) of each conversation: computed once when labels change, instead of every row
  // scanning all labels × the conversation list of the label on every render
  const firstZaloLabelIndex = useMemo(() => {
    const index = new Map<string, Map<string, { label: LabelData; order: number }>>();
    for (const [zaloId, accountLabels] of Object.entries(allLabels)) {
      const byConversation = new Map<string, { label: LabelData; order: number }>();
      (accountLabels || []).forEach((label, order) => {
        for (const conversationId of label.conversations || []) {
          if (!byConversation.has(conversationId)) byConversation.set(conversationId, { label, order });
        }
      });
      index.set(zaloId, byConversation);
    }
    return index;
  }, [allLabels]);

  const nonMemberSectionIndex = filter === 'others' && !mergedInboxMode
    ? filtered.findIndex(contact => isTelegramNonMember(contact))
    : -1;

  // ── Merged inbox mode: merge contacts from all selected accounts ──────────
  const mergedContacts = useMemo(() => {
    if (!mergedInboxMode) return null;
    const result: import('@/store/chat/chatStore').ContactItem[] = [];
    for (const zaloId of mergedInboxAccounts) {
      const acctContacts = contacts[zaloId] || [];
      result.push(...acctContacts);
      // My Documents on a page not loaded yet (loaded by id)
      const account = accountOf(zaloId);
      for (const extra of pinnedExtrasByAccount[zaloId] || []) {
        if (isMyDocumentsContact(extra, account) && !acctContacts.some(c => c.contact_id === extra.contact_id)) result.push(extra);
      }
    }
    // Draft priority: conversations with drafts sort to top; skip draft for the currently active thread.
    // Key computed once per conversation (same order): the merged list may have several thousand items, re-sorting on every message.
    const sortKeys = new Map<any, { md: number; hasDraft: boolean; draftTs: number; time: number }>();
    for (const c of result) {
      const draftKey = `${c.owner_zalo_id}_${c.contact_id}`;
      sortKeys.set(c, {
        md: isMyDocumentsContact(c, accountOf(c.owner_zalo_id)) ? 1 : 0,
        hasDraft: c.contact_id !== activeThreadId && !!drafts[draftKey],
        draftTs: draftTimestamps[draftKey] || 0,
        time: c.last_message_time || 0,
      });
    }
    result.sort((a, b) => {
      const ka = sortKeys.get(a)!, kb = sortKeys.get(b)!;
      if (ka.md !== kb.md) return kb.md - ka.md;
      if (ka.hasDraft !== kb.hasDraft) return ka.hasDraft ? -1 : 1;
      if (ka.hasDraft && kb.hasDraft) return kb.draftTs - ka.draftTs;
      return kb.time - ka.time;
    });
    return result;
  }, [mergedInboxMode, mergedInboxAccounts, contacts, drafts, draftTimestamps, activeThreadId, accountOf, pinnedExtrasByAccount]);

  // Merge labels from all accounts in merged mode: same name → merged into 1
  const mergedLabels = useMemo(() => {
    if (!mergedInboxMode) return null;
    const seen = new Map<string, LabelData>();
    for (const zaloId of mergedInboxAccounts) {
      const acctLabels = allLabels[zaloId] || [];
      for (const lbl of acctLabels) {
        if (!seen.has(lbl.text)) {
          seen.set(lbl.text, { ...lbl });
        }
      }
    }
    return Array.from(seen.values());
  }, [mergedInboxMode, mergedInboxAccounts, allLabels]);

  const filteredMerged = useMemo(() => {
    if (!mergedContacts) return null;
    // Prefer the DB-filtered result when there is a filter
    const hasFilter = channelFilter !== 'all' || !!search || filter === 'unread' || filter === 'others'
      || filter === 'unreplied' || !!dateRange || !!notesFilter;
    const rawSource = (hasFilter && dbFilteredContactsWithLiveState) ? dbFilteredContactsWithLiveState : (notesFilter ? NO_CONTACTS : mergedContacts);

    // Account filter (from the sidebar). No filter: each account's My Documents are grouped into 1 shared row at the top of the list
    const accountFiltered = mergedInboxFilterAccount
      ? rawSource.filter(c => c.owner_zalo_id === mergedInboxFilterAccount)
      : rawSource.filter(c => !isMyDocumentsContact(c, accountOf(c.owner_zalo_id)));

    // Others safety filter
    const source = (filter === 'others'
      ? accountFiltered.filter(c => {
          const ownerOthers = (allOthers[c.owner_zalo_id!] || new Set()) as Set<string>;
          return ownerOthers.has(c.contact_id) && !hiddenLocked(c.owner_zalo_id, c.contact_id);
        })
      : accountFiltered.filter(c => {
          const ownerOthers = (allOthers[c.owner_zalo_id!] || new Set()) as Set<string>;
          return !ownerOthers.has(c.contact_id) && !hiddenLocked(c.owner_zalo_id, c.contact_id);
        }))
      // Telegram people saved only for their name / avatar are not conversations; a search still finds them
      .filter(c => !!search || (!isTelegramProfileOnlyRow(c) && !isFacebookProfileOnlyRow(c)));

    const unreadFiltered = (filter === 'unread' || dateRange)
      ? source.filter(c => (filter !== 'unread' || c.unread_count > 0) && inConversationDateRange(c.last_message_time, dateRange))
      : source;

    // Label filter (memory, because the DB does not support cross-account labels yet)
    if (filter === 'label') {
      return unreadFiltered.filter(c => {
        if (effectiveFilterLabelSource === 'local') {
          const threadMap = localLabelThreadMapByAccount[c.owner_zalo_id!] || {};
          const threadLabelIds = threadMap[c.contact_id] || [];
          if (filterLabelIds.length > 0) {
            return filterLabelMode === 'all'
              ? filterLabelIds.every(id => threadLabelIds.includes(id))
              : filterLabelIds.some(id => threadLabelIds.includes(id));
          }
          return threadLabelIds.length > 0;
        } else {
          const ownerLabels: LabelData[] = allLabels[c.owner_zalo_id!] || [];
          const isGroupC = c.contact_type === 'group';
          const labelCId = isGroupC ? `g${c.contact_id}` : c.contact_id;
          if (filterLabelIds.length > 0) {
            const matchFn = (id: number) => {
              const selectedText = mergedLabels?.find(l => l.id === id)?.text;
              const matchingLabels = selectedText != null
                ? ownerLabels.filter(l => l.text === selectedText)
                : ownerLabels.filter(l => l.id === id);
              return matchingLabels.some(l => l.conversations.includes(labelCId) || l.conversations.includes(c.contact_id));
            };
            return filterLabelMode === 'all'
              ? filterLabelIds.every(matchFn)
              : filterLabelIds.some(matchFn);
          }
          return ownerLabels.some(l => l.conversations.includes(labelCId) || l.conversations.includes(c.contact_id));
        }
      });
    }

    // Unreplied: a 1:1 conversation whose latest real message is from the other person (both read and unread count)
    if (filter === 'unreplied') {
      return unreadFiltered.filter(c => isUnrepliedConversation(c));
    }

    return unreadFiltered;
  }, [mergedContacts, dbFilteredContactsWithLiveState, mergedInboxFilterAccount, channelFilter, search, filter, filterLabelIds, allOthers, hiddenLocked, allLabels, mergedLabels, effectiveFilterLabelSource, filterLabelMode, localLabelThreadMapByAccount, dateRange, notesFilter, accountOf]);

  const mergedUnreadCount = mergedContacts
    ? mergedContacts.reduce((s, c) => {
        const ownerOthers = (allOthers[c.owner_zalo_id!] || new Set()) as Set<string>;
        if (ownerOthers.has(c.contact_id)) return s;
        return s + (c.unread_count > 0 ? 1 : 0);
      }, 0) : 0;

  const mergedOthersUnreadCount = mergedContacts
    ? mergedContacts.reduce((s, c) => {
        const ownerOthers = (allOthers[c.owner_zalo_id!] || new Set()) as Set<string>;
        if (!ownerOthers.has(c.contact_id) || isTelegramNonMember(c)) return s;
        return s + (c.unread_count > 0 ? 1 : 0);
      }, 0) : 0;

  // The list being drawn: if viewing hidden conversations (exact PIN typed) → only hidden conversations; otherwise the normal list
  const listItems = hiddenViewContacts ?? (mergedInboxMode ? (filteredMerged ?? []) : filtered);

  // ── Merged inbox without an account filter: the accounts' My Documents (by the channel filter) are grouped into 1 shared row ──
  const myDocsGrouped = mergedInboxMode && !mergedInboxFilterAccount;
  const myDocsEntries = useMemo(() => {
    const entries: Array<{ account: any; threadId: string; contact: import('@/store/chat/chatStore').ContactItem | null }> = [];
    if (!myDocsGrouped) return entries;
    for (const accountId of mergedInboxAccounts) {
      const account = accountOf(accountId);
      if (!account || (channelFilter !== 'all' && (account.channel || CHANNEL.ZALO) !== channelFilter)) continue;
      const knownId = myDocumentsThreadId(account);
      const loaded = contacts[accountId] || [];
      // Besides the loaded pages, take the copy loaded by id (mergedMyDocsKey); Zalo does not know send2me_id yet → matched by avatar
      const contact = (knownId
        ? loaded.find(c => c.contact_id === knownId) || (pinnedExtrasByAccount[accountId] || []).find((c: any) => c.contact_id === knownId)
        : loaded.find(c => isMyDocumentsContact(c, account))) || null;
      const threadId = knownId || contact?.contact_id || '';
      if (threadId) entries.push({ account, threadId, contact });
    }
    return entries;
  }, [myDocsGrouped, mergedInboxAccounts, accountOf, channelFilter, contacts, pinnedExtrasByAccount]);
  const myDocsSummary = useMemo(() => myDocumentsGroupSummary(myDocsEntries.map(entry => entry.contact)), [myDocsEntries]);
  // The shared row only appears in the "Tất cả" (All) list (not when searching / filtering by date / viewing hidden conversations), like an account's My Documents
  const showMyDocsRow = myDocsGrouped && myDocsEntries.length > 0 && !hiddenViewContacts
    && filter === 'all' && !search.trim() && !dateRange && !notesFilter;
  const myDocsActiveEntry = myDocsEntries.find(entry => entry.account.zalo_id === activeAccountId && entry.threadId === activeThreadId);
  useEffect(() => {
    if (!myDocsGrouped) setMyDocsPanelOpen(false);
  }, [myDocsGrouped]);

  // Is the infinite-scroll sentinel visible: the observer must be attached again when the sentinel appears AFTER the first render
  // (the list finishes loading / a failed page is retried): previously it was only attached when the panel, filter or account changed.
  const showConversationSentinel = displayCount < listItems.length
    || (!hiddenViewContacts && !mergedInboxMode && conversationHasMore);

  // Infinite scroll: IntersectionObserver on the sentinel element
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const container = listContainerRef.current;
    if (!sentinel || !container) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setDisplayCount(prev => prev + CONVERSATION_DISPLAY_STEP);
          loadMoreConversationsRef.current();
        }
      },
      // Load more before the scroll reaches the end of the list (avoids stuttering while scrolling)
      { root: container, threshold: 0.1, rootMargin: '0px 0px 600px 0px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [searchPanelOpen, filter, activeAccountId, showConversationSentinel]); // re-attach when the panel / filter / account / sentinel changes

  // ── Employee mode: BOSS connection recovers → reload what is on screen (errors during the disconnect were
  // keeping the old data, now refreshed): flags + labels (appStore), Local labels, pins, conversations, and the messages of the open conversation if
  // the previous load failed (empty).
  useEmployeeResync(async () => {
    const accountId = useAccountStore.getState().activeAccountId;
    const ids = mergedInboxMode && mergedInboxAccounts.length > 0 ? mergedInboxAccounts : (accountId ? [accountId] : []);
    if (ids.length === 0) return;
    const tasks: Promise<unknown>[] = [useAppStore.getState().reloadEmployeeData(ids)];
    for (const id of ids) {
      tasks.push(loadLocalLabelsForAccount(id));
      const isActiveList = !mergedInboxMode && id === accountId;
      const listEmpty = !(useChatStore.getState().contacts[id]?.length);
      // First page: reload (if the first load failed / the list is empty → reset the paging; otherwise only merge, keeping what was loaded)
      tasks.push(loadFirstConversationPage(id, isActiveList && (paging.failedPage === 'first' || listEmpty)));
      // The next page just failed → retry right away
      if (isActiveList && paging.failedPage === 'more') loadMoreConversationsRef.current();
    }
    if (accountId) {
      reloadLocalPins(accountId);
      const acc = useAccountStore.getState().getActiveAccount();
      if (acc && isZalo(acc.channel)) reloadZaloPins(accountId, buildZaloAuth(acc, accountId));
      // Open conversation → the page with the newest messages, merged into memory (lib/chat/realtime/messagesSyncedReload): Boss's copy wins for
      // recalls / reactions / edits made during the disconnect, older loaded messages and messages being sent stay. After a long disconnect / Boss
      // restarted (catch-up cannot replay) the missed messages only come back through here: previously the open conversation was missing messages
      // until it was reopened.
      const chat = useChatStore.getState();
      const threadId = chat.activeThreadId;
      if (threadId && !chat.activeTopicId) tasks.push(reloadNewestPage(accountId, threadId));
    }
    await Promise.allSettled(tasks);
  });


  /** Hide the phone number search result (X button, delete / close the search box, type again); a search that is still running is ignored later. */
  const clearPhoneSearch = () => {
    phoneSearchSeqRef.current += 1;
    setPhoneResult(null);
    setPhoneSearching(false);
    setPhoneSearchPendingPhone(null);
  };

  // ── Helper: actually search for the phone number with the account already determined ──────────────────
  const doPhoneSearch = async (acc: import('@/store/accounts/accountStore').AccountInfo, phone: string) => {
    if (!channelSupports((acc.channel || CHANNEL.ZALO) as Channel, 'supportsCRMSearch')) { setPhoneResult({ _notFound: true }); setPhoneSearching(false); return; }
    const seq = ++phoneSearchSeqRef.current;
    setPhoneSearching(true); setPhoneResult(null);
    try {
      // Share the lookup with GlobalSearchPanel (same number): do not call Zalo's findUser twice
      const result = await lookupZaloUserByPhone(acc, phone);
      if (seq === phoneSearchSeqRef.current) setPhoneResult(result);
    } catch {} finally { if (seq === phoneSearchSeqRef.current) setPhoneSearching(false); }
  };

  // Handle search input change
  const handleSearchChange = async (value: string) => {
    setSearch(value); clearPhoneSearch();
    // Type exactly the 4-digit PIN → unlock the Zalo hidden conversations (ZL-03); a wrong PIN is still a normal search (no message)
    if (/^\d{4}$/.test(value.trim())) {
      void tryUnlockHiddenFromSearch(value, mergedInboxMode ? mergedInboxAccounts : [activeAccountId]).then((ok) => {
        if (!ok || (searchInputRef.current?.value || '').trim() !== value.trim()) return;
        setSearch(''); clearPhoneSearch(); setSearchPanelOpen(false); searchInputRef.current?.blur();
      });
    }
    // Auto-close search panel when input is completely cleared
    if (!value.trim()) {
      setSearchPanelOpen(false);
      return;
    }
    // Auto-open search panel when typing (new behavior)
    if (value.trim()) {
      setSearchPanelOpen(true);
    }
    if (!isPhoneNumber(value)) return;

    // ── Merged inbox mode, no account filter chosen → show the account picker ──
    // (Phone search in GlobalSearchPanel handles this internally now)
    if (mergedInboxMode && !mergedInboxFilterAccount) {
      setPhoneSearchPendingPhone(value.trim());
      return;
    }

    // Determine the account to search with
    let acc: import('@/store/accounts/accountStore').AccountInfo | undefined;
    if (mergedInboxMode && mergedInboxFilterAccount) {
      acc = useAccountStore.getState().accounts.find(a => a.zalo_id === mergedInboxFilterAccount);
    } else {
      acc = useAccountStore.getState().getActiveAccount();
    }
    if (!acc) return;
    await doPhoneSearch(acc, value);
  };

  // Ref to debounce the labels load: do not call it more than once per hour
  const lastLabelsFetchRef = useRef<number>(0);
  const loadLabelsIfStale = async () => {
    if (!activeAccountId) return;
    const acc = useAccountStore.getState().getActiveAccount();
    if (!acc || !channelSupports(acc.channel || CHANNEL.ZALO, 'supportsLabel')) return; // Labels are Zalo-only
    const now = Date.now();
    if (now - lastLabelsFetchRef.current < LABELS_DEBOUNCE_MS) return;
    lastLabelsFetchRef.current = now;
    const auth = buildZaloAuth(acc, activeAccountId);
    try {
      const res = await zaloApi('getLabels', { auth });
      if (res?.response?.labelData) {
        setLabels(activeAccountId, res.response.labelData);
        setLabelsVersion(res.response.version || 0);
      }
    } catch {}
  };

  /** Check whether a contact has only a UID and no real name yet (because getUserInfo is flaky) */
  const isUidOnlyName = (c: { display_name?: string; alias?: string; contact_id: string } | undefined): boolean => {
    if (!c) return true;
    if (c.alias) return false;
    const dn = c.display_name || '';
    return !dn || dn === c.contact_id || /^\d{8,15}$/.test(dn);
  };

  const handleSelect = async (contactId: string, threadType: number, overrideZaloId?: string) => {
    // Read activeAccountId directly from the store, to avoid a stale closure
    const currentAccountId = useAccountStore.getState().activeAccountId || activeAccountId;
    const zaloId = overrideZaloId || currentAccountId;
    if (!zaloId) {
      console.warn(`[ConversationList] handleSelect: no zaloId (activeAccountId=${currentAccountId})`);
      return;
    }

    setForumChatId(null);
    setForumAccountId(null);
    // The conversation on screen clicked again: the list stays where the user is reading (not placed again, not replaced)
    const before = useChatStore.getState();
    const reopening = before.activeThreadId === contactId && !before.activeTopicId
      && (useAccountStore.getState().activeAccountId || activeAccountId) === zaloId;
    // Opened on purpose (also when it is the conversation the account switch brought back)
    clearRestoredThread();
    // Clear topic state so that re-selecting the same forum group shows the topic panel
    useChatStore.setState({ activeTopicId: null, activeForumTopicId: null, activeTopicTitle: null });

    // Telegram Forum: NON-BLOCKING check — open chat first, check forum in background
    const accChannel = useAccountStore.getState().accounts.find(a => a.zalo_id === zaloId)?.channel || CHANNEL.ZALO;
    const selectedContact = (contacts[zaloId] || []).find(c => c.contact_id === contactId);
    // Opening another conversation (not My Documents) → close the merged inbox's My Documents list
    if (!isMyDocumentsThread(accountOf(zaloId), contactId, selectedContact?.avatar_url)) setMyDocsPanelOpen(false);
    const isTgGroup = threadType === 1 && isTelegramUser(selectedContact?.channel || accChannel);

    // The messages on this machine are asked for BEFORE any other command: main handles IPC in order (SQLite is synchronous), so write commands
    // must not cut ahead of the read. With unread messages, like Telegram: the window around the first unread one, the list placed at the
    // "Tin nhắn chưa đọc" divider and read as the user scrolls (useReadProgress); otherwise the newest page. Messages already in memory
    // show right away when the newest page opens (cut back to it so the first draw does not build hundreds of rows).
    const messageKey = getMessageCacheKey(zaloId, contactId);
    const openingContact = (useChatStore.getState().contacts[zaloId] || []).find(c => c.contact_id === contactId) || selectedContact;
    const openingUnread = reopening ? 0 : openingUnreadCount(openingContact);
    if (!reopening) prepareCachedForOpen(zaloId, contactId, openingUnread);
    const messagesRequest = startOpenThreadRead(zaloId, contactId, openingUnread);

    // Always open chat first (non-blocking) — clear topic state
    useChatStore.setState({
      activeThreadId: contactId,
      activeThreadType: threadType,
      activeTopicId: null,
      activeForumTopicId: null,
      activeTopicTitle: null,
      messagesLoading: true,
    });
    if (isMobile) setMobileShowChat(true);
    // Read state (DB, list, @ flag, badge, the platform: Telegram ReadHistory, Facebook receipt, Zalo "đã xem") is decided by the chat
    // window once the list is placed (useReadProgress): the newest message on screen → everything read, reported at once as before;
    // opened at the first unread message → read as far as the user scrolls. The conversation on screen clicked again: checked now.
    if (reopening) requestReadCheck({ opened: true });
    if (!overrideZaloId) loadLabelsIfStale();

    // Forum check: DB first → API if null
    if (isTgGroup) {
      const contact = selectedContact;
      const cachedIsForum = contact?.is_forum; // null = not checked yet, 0 = not forum, 1 = forum

      if (Number(cachedIsForum) === 1) {
        // Already known forum → show panel immediately
        setForumChatId(contactId);
        setForumChatName(contact?.display_name || contactId);
        setForumAccountId(zaloId);
      }
      // Revalidate every group in the background, cached forums included: the
      // group may have turned topics off on Telegram since the last sync. A
      // forum can also be enabled after the first sync, so a cached `0` must
      // not hide topics.
      (async () => {
        try {
          const adapter = (await import('@/lib/channels/adapters/registry')).getAdapter('telegram_user');
          // The main process checks its authoritative Telegram peer registry
          // first and heals a stale contacts.is_forum flag when necessary.
          const forumRes = await (adapter as any).isForum({ accountId: zaloId, threadId: contactId, forceApi: false });
          const current = useChatStore.getState();
          const stillSelected = current.activeThreadId === contactId
            && useAccountStore.getState().activeAccountId === zaloId;
          if (!stillSelected) return;
          if (forumRes?.success && forumRes.isForum) {
            // Update contact in store
            useChatStore.getState().updateContact(zaloId, { contact_id: contactId, is_forum: 1 } as any);
            // A cached forum already had its panel opened above: do not reopen
            // it after the user pressed back.
            if (Number(cachedIsForum) !== 1) {
              setForumChatId(contactId);
              setForumChatName(contact?.display_name || contactId);
              setForumAccountId(zaloId);
            }
          } else if (forumRes?.success) {
            useChatStore.getState().updateContact(zaloId, { contact_id: contactId, is_forum: 0 } as any);
            // Topics are off: back to the normal chat, showing every message.
            closeForumPanel(contactId);
          }
        } catch {}
      })();
    }

    // Load messages (skip if forum detected later)
    // (Forum check runs in background above — if detected, forumChatId will be set)

    try {
    const opened = await messagesRequest;
    const dbMessages = opened.rows;
    if (dbMessages.length > 0) {
      // Build lookup map for reply_to_id → original message content
      const msgLookup = new Map<string, { content: string; type: string }>();
      for (const m of dbMessages) {
        msgLookup.set(m.msg_id, { content: m.content || '', type: m.msg_type || 'text' });
      }
      const missingLookup: Array<{ msg: any; replyToId: string }> = [];
      const mapped = dbMessages.map((m: any) => {
        // Telegram quote repair is thread-scoped and may require MTProto. The
        // generic account-wide lookup below can collide on channel msg IDs.
        if (m.channel !== 'telegram_user' && m.reply_to_id && !m.quote_data) {
          const orig = msgLookup.get(m.reply_to_id);
          if (orig) {
            return { ...m, quote_data: JSON.stringify({ msgId: m.reply_to_id, msg: orig.content || '', senderId: '', msgType: orig.type || 'text' }) };
          }
          // Original not in loaded batch - defer async DB lookup
          missingLookup.push({ msg: m, replyToId: m.reply_to_id });
          return m;
        }
        return m;
      });
      const page = [...mapped].reverse();
      const current = useChatStore.getState().messages[messageKey];
      if (reopening) {
        // Clicked again while on screen: a slice scrolled through unread messages stays; a list at the newest messages takes the page in
        // (older pages already loaded stay)
        if (!isMessageWindowDetached(zaloId, contactId)) {
          const merged = mergeNewestPage(current || [], page, MESSAGE_LOAD_LIMIT, compareMessagesChronologically);
          if (!isSameMessagePage(current, merged)) setMessages(zaloId, contactId, merged);
        }
      } else if (opened.atUnread || !isSameMessagePage(current, page)) {
        // Memory already holds this page (reopening the conversation just viewed) → keep the old array, no need to redraw every message right after it appears
        setMessages(zaloId, contactId, page, null, { window: opened.window });
      }
      // Async fixup: batch query DB for original messages not in the loaded batch
      if (missingLookup.length > 0) {
        (async () => {
          try {
            const replyIds = [...new Set(missingLookup.map(item => item.replyToId))];
            const batchRes = await DataAccessor.getMessagesByIds({ zaloId, msgIds: replyIds });
            const origMsgs = batchRes?.messages || [];
            const origMap = new Map<string, any>();
            for (const m of origMsgs) origMap.set(m.msg_id, m);

            const store = useChatStore.getState();
            const key = `${zaloId}_${contactId}`;
            let msgs = store.messages[key];
            if (!msgs) return;
            let changed = false;
            const updated = msgs.slice();
            for (const item of missingLookup) {
              const origMsg = origMap.get(item.replyToId);
              if (!origMsg?.msg_type && !origMsg?.content) continue;
              const idx = updated.findIndex((m2: any) => m2.msg_id === item.msg.msg_id);
              if (idx >= 0 && !(updated[idx] as any).quote_data) {
                updated[idx] = {
                  ...updated[idx],
                  quote_data: JSON.stringify({
                    msgId: item.replyToId,
                    msg: origMsg.content || '',
                    senderId: '',
                    msgType: origMsg.msg_type || 'text',
                  }),
                };
                changed = true;
              }
            }
            if (changed) store.setMessages(zaloId, contactId, updated);
          } catch {}
        })();
      }
      // Sync is_replied based on the actual latest message
      syncRepliedState(zaloId, contactId, zaloId);
      // Facebook: empty messages in the newest page (templates / attachments that an old version could not read) → reload the newest page via the
      // bridge (the DB save fixes exactly those empty rows), then patch those messages. Only when there are empty rows, so it costs no network on every open.
      const emptyFbIds = isFacebook(accChannel) ? dbMessages.filter(isEmptyFacebookRow).map((m: any) => String(m.msg_id)) : [];
      if (emptyFbIds.length > 0) {
        void (async () => {
          try {
            const res: any = await ipc.fb?.fetchOlderMessages({ accountId: zaloId!, threadId: contactId });
            if (!res?.success || !(res.stored > 0)) return;
            const fixed = await DataAccessor.getMessagesByIds({ zaloId: zaloId!, msgIds: emptyFbIds });
            for (const row of fixed?.messages || []) {
              if (isEmptyFacebookRow(row)) continue;
              useChatStore.getState().patchMessage(zaloId!, contactId, row.msg_id, {
                content: row.content, msg_type: row.msg_type, attachments: row.attachments, is_recalled: row.is_recalled,
              } as any);
            }
          } catch { /* retry on the next open */ }
        })();
      }
    } else {
      // Employee mode: load from the REST API via DataAccessor
      const isEmp = useEmployeeStore.getState().mode === 'employee';
      if (isEmp) {
        try {
          const result = await DataAccessor.getMessages({ zaloId: zaloId!, threadId: contactId, limit: MESSAGE_LOAD_LIMIT });
          const msgs = result?.items || [];
          console.log(`[ConversationList] handleSelect: loaded ${msgs.length} msgs from REST for ${contactId}`);
          if (msgs.length > 0) {
            setMessages(zaloId!, contactId, [...msgs].reverse());
          }
        } catch (err) {
          console.warn(`[ConversationList] handleSelect REST error:`, err);
        }
      } else {
        // Boss / standalone: fallback, use DataAccessor (-> IPC -> DB)
        console.log(`[ConversationList] handleSelect: boss mode, loading from IPC...`);
        try {
          const result = await DataAccessor.getMessages({ zaloId: zaloId!, threadId: contactId, limit: MESSAGE_LOAD_LIMIT });
          const msgs = result?.items || [];
          if (msgs.length > 0) {
            setMessages(zaloId!, contactId, [...msgs].reverse());
          } else {
            console.warn(`[ConversationList] handleSelect: no messages found in DB for ${contactId}`);
            // For Telegram: try to get messages from API when DB is empty
            if (isTelegramUser(accChannel)) {
              try {
                const tgRes = await ipc.telegramUser?.getMessages({ accountId: zaloId!, chatId: contactId, limit: MESSAGE_LOAD_LIMIT });
                if (tgRes?.success && tgRes.messages?.length) {
                  setMessages(zaloId!, contactId, [...tgRes.messages].reverse());
                  // Update contact last_message/last_message_time from newest message
                  const newest = tgRes.messages[0];
                  if (newest) {
                    const content = newest.content || '';
                    const preview = content.length > 80 ? content.substring(0, 80) + '...' : content;
                    useChatStore.getState().updateContact(zaloId!, {
                      contact_id: contactId,
                      last_message: preview,
                      last_message_time: newest.timestamp || Date.now(),
                    });
                  }
                }
              } catch (tgErr) {
                console.warn(`[ConversationList] Telegram getMessages fallback error:`, tgErr);
              }
            } else if (isFacebook(accChannel)) {
              // The initial Facebook refresh persists bridge history. This
              // fallback covers a thread opened before that background sync
              // reaches it; regular chats are available through GraphQL.
              try {
                // Newest page: a conversation with no messages on this machine yet is the anchor for FetchMessagesTask → main fetches via GraphQL
                // (source 'graphql', once tried it is not called again); the bridge is not running / old version → the old GraphQL path. The conversation
                // is end-to-end encrypted: Facebook does not allow old messages to be downloaded.
                const bridgeRes: any = await ipc.fb?.fetchOlderMessages({ accountId: zaloId!, threadId: contactId });
                const fbRes: any = bridgeRes?.success || bridgeRes?.code === 'E2EE' || bridgeRes?.source === 'graphql'
                  ? bridgeRes
                  : await ipc.fb?.fetchThreadMessages({ accountId: zaloId!, threadId: contactId, limit: MESSAGE_LOAD_LIMIT });
                if (fbRes?.success) {
                  const refreshed = await DataAccessor.getMessages({
                    zaloId: zaloId!, threadId: contactId, limit: MESSAGE_LOAD_LIMIT,
                  });
                  const refreshedMessages = refreshed?.messages || refreshed?.items || [];
                  if (refreshedMessages.length > 0) {
                    setMessages(zaloId!, contactId, [...refreshedMessages].reverse());
                  }
                }
              } catch (fbErr) {
                console.warn(`[ConversationList] Facebook history fallback error:`, fbErr);
              }
            }
          }
        } catch (err) {
          console.warn(`[ConversationList] handleSelect error:`, err);
        }
      }
    }
    } catch (err) {
      console.warn(`[ConversationList] handleSelect error:`, err);
    } finally {
      useChatStore.getState().setMessagesLoading(false);
    }

    // Auto-fetch the contact info if it only has a UID and no real name yet (fire-and-forget)
    if (threadType === 0) {
      const contacts = useChatStore.getState().contacts[zaloId!] || [];
      const contact = contacts.find(c => c.contact_id === contactId);
      if (isUidOnlyName(contact)) {
        const acc = overrideZaloId
          ? useAccountStore.getState().accounts.find(a => a.zalo_id === zaloId)
          : useAccountStore.getState().getActiveAccount();
        if (acc && isZalo(acc.channel)) {
          const auth = buildZaloAuth(acc, zaloId || activeAccountId);
          ipc.zalo?.getUserInfo({ auth, zaloId, userId: contactId })
            .then((res: any) => {
              const rawProfile = res?.response?.changed_profiles?.[contactId]
                || res?.response?.data?.[contactId];
              if (!rawProfile) return;
              const { displayName, avatar, phone, gender, birthday, alias } = extractUserProfile(rawProfile);
              if (!displayName) return;
              const patch: any = { contact_id: contactId, display_name: displayName };
              if (avatar) patch.avatar_url = avatar;
              if (phone) patch.phone = phone;
              if (alias) patch.alias = alias;
              useChatStore.getState().updateContact(zaloId!, patch);
              DataAccessor.updateContactProfile({
                zaloId: zaloId!, contactId, displayName, avatarUrl: avatar, phone, gender, birthday,
              }).catch(() => {});
              if (alias) {
                DataAccessor.setContactAlias({ zaloId: zaloId!, contactId, alias }).catch(() => {});
              }
            })
            .catch(() => {});
        }
        // Telegram: fetch user profile if name is missing
        if (acc && isTelegramUser(acc.channel)) {
          ipc.telegramUser?.getUserProfile({ accountId: zaloId!, userId: contactId })
            .then((res: any) => {
              if (!res?.success || !res.profile) return;
              const profile = res.profile;
              const displayName = profile.displayName || [profile.firstName, profile.lastName].filter(Boolean).join(' ') || '';
              if (!displayName) return;
              const patch: any = { contact_id: contactId, display_name: displayName };
              // The Telegram profile returns the image in avatarUrl (previously read the wrong `avatar` field, so it never had an image)
              const avatarUrl = profile.avatarUrl || profile.avatar || '';
              if (avatarUrl) patch.avatar_url = avatarUrl;
              if (profile.username) patch.username = profile.username;
              useChatStore.getState().updateContact(zaloId!, patch);
              DataAccessor.updateContactProfile({
                zaloId: zaloId!, contactId, displayName, avatarUrl,
              }).catch(() => {});
            })
            .catch(() => {});
        }
      }
      // Daily alias background refresh for contacts that already have a real name
      if (!isUidOnlyName(contact)) {
        refreshContactAlias(zaloId!, contactId);
      }
    }
  };

  const handleOpenPhoneResult = (user: any) => {
    // In merged-inbox mode, use the _searchZaloId attached during the search
    const targetZaloId = user._searchZaloId || activeAccountId;
    if (!targetZaloId) return;
    updateContact(targetZaloId, { contact_id: user.uid, display_name: user.display_name || user.zalo_name || user.uid, avatar_url: user.avatar || '', contact_type: 'user' });
    if (mergedInboxMode && user._searchZaloId && user._searchZaloId !== activeAccountId) {
      // Switch to the right account before opening the conversation
      isManualSelectingRef.current = true;
      setActiveAccount(user._searchZaloId);
      handleSelect(user.uid, 0, user._searchZaloId);
    } else {
      handleSelect(user.uid, 0);
    }
    clearPhoneSearch(); setSearch('');
  };

  // When switching accounts: restore the thread being viewed for that account (or clear it if there is none yet)
  // isManualSelectingRef: stops the effect from overriding a manual pick in merged-inbox mode
  // ONLY restore the UI state: do NOT send a read receipt (handleSelect sends the read receipt)
  useEffect(() => {
    if (isManualSelectingRef.current) {
      isManualSelectingRef.current = false;
      return;
    }
    if (!activeAccountId) { setActiveThread(null); return; }
    const saved = useChatStore.getState().perAccountThread[activeAccountId];
    if (saved?.threadId) {
      // Shown at its newest messages, as before (not opened at the first unread message: it is not being read); a slice left
      // detached in memory is dropped so the list is placed once
      prepareCachedForOpen(activeAccountId, saved.threadId, 0, MESSAGE_RESTORE_LIMIT);
      // Restore UI state only — no read receipt to server
      useChatStore.setState({
        activeThreadId: saved.threadId,
        activeThreadType: saved.threadType,
        activeTopicId: null,
        activeForumTopicId: null,
        activeTopicTitle: null,
        messagesLoading: true,
      });
      // Shown, not opened: new messages in it stay unread until the user opens it or uses the chat area (restoredThread)
      markThreadRestored(activeAccountId, saved.threadId);
      // Load messages from DB
      DataAccessor.getMessages({ zaloId: activeAccountId, threadId: saved.threadId, limit: MESSAGE_RESTORE_LIMIT, offset: 0 }).then((res: any) => {
        const msgs = res?.items || res?.messages || [];
        if (msgs.length > 0) {
          useChatStore.getState().setMessages(activeAccountId, saved.threadId, [...msgs].reverse(), null, { window: NEWEST_WINDOW });
        }
        useChatStore.getState().setMessagesLoading(false);
      }).catch(() => { useChatStore.getState().setMessagesLoading(false); });
    } else {
      setActiveThread(null);
    }
}, [activeAccountId]);


  /** Select a conversation in merged-inbox mode: automatically switches the account */
  const handleMergedClick = async (contact: import('@/store/chat/chatStore').ContactItem) => {
    const zaloId = contact.owner_zalo_id;
    if (!zaloId) return;
    // Save the current thread before switching
    if (activeAccountId && activeThreadId) {
      saveAccountThread(activeAccountId, activeThreadId, activeThreadType);
    }
    // Mark a manual pick so the effect does not override it
    isManualSelectingRef.current = true;
    // Switch account: zustand updates synchronously
    setActiveAccount(zaloId);
    const threadType = contact.contact_type === 'group' ? 1 : 0;
    await handleSelect(contact.contact_id, threadType, zaloId);
    setFilterDropdownOpen(false);
  };

  /** After a quick action (create / join a group, add a friend) finishes → open the conversation, switching account if the action used another account. */
  const openQuickActionConversation: OpenQuickConversation = (accountId, threadId, threadType, info) => {
    if (!accountId || !threadId) return;
    const existing = (useChatStore.getState().contacts[accountId] || []).find(c => c.contact_id === threadId);
    updateContact(accountId, {
      contact_id: threadId,
      ...(info?.display_name && isUidOnlyName(existing) ? { display_name: info.display_name } : {}),
      ...(info?.avatar_url && !existing?.avatar_url ? { avatar_url: info.avatar_url } : {}),
      ...(info?.channel ? { channel: info.channel as Channel } : {}),
      ...(existing ? {} : { contact_type: threadType === 1 ? 'group' : 'user', last_message_time: Date.now() }),
    });
    setSearchPanelOpen(false);
    if (accountId !== useAccountStore.getState().activeAccountId) {
      if (activeAccountId && activeThreadId) saveAccountThread(activeAccountId, activeThreadId, activeThreadType);
      isManualSelectingRef.current = true;
      setActiveAccount(accountId);
      void handleSelect(threadId, threadType, accountId);
    } else {
      void handleSelect(threadId, threadType);
    }
  };
  // "Nhắn tin" (Message) of the user profile, shared groups, etc. (lib/chat/conversations/openConversation) opens the conversation exactly as clicking in the list does
  const openQuickActionConversationRef = useRef(openQuickActionConversation);
  openQuickActionConversationRef.current = openQuickActionConversation;
  useEffect(() => registerConversationOpener((request) => {
    openQuickActionConversationRef.current(request.accountId, request.threadId, request.threadType, request.info);
  }), []);


  const handleTogglePin = async (contactId: string, threadType: number) => {
    const acc = useAccountStore.getState().getActiveAccount(); if (!acc) return;
    const wasPinned = pinnedThreads.has(contactId);
    if (!channelSupports(acc.channel || CHANNEL.ZALO, 'supportsPinConversation')) {
      await handleToggleLocalPin(contactId);
      return;
    }
    // WhatsApp: the pin goes to the phone (app state), never through the Zalo API
    if (isWhatsApp(acc.channel)) {
      // WhatsApp keeps the pin in the local pin table (the service writes it from the chatState event)
      const waWasPinned = localPinnedThreads.has(contactId);
      const err = await syncWaPin(acc.zalo_id, contactId, !waWasPinned);
      if (err) {
        showNotification(tr('Lỗi ghim: {{v1}}', { v1: err }), 'error');
      } else {
        setLocalPinsByAccount(prev => withThreadPinned(prev, acc.zalo_id, contactId, !waWasPinned));
        showNotification(waWasPinned ? tr('Đã bỏ ghim hội thoại') : tr('Đã ghim hội thoại'), 'success');
      }
      setCtxMenu(null);
      return;
    }
    // Instagram: the pin is kept in the local pin table (the service writes it), never through the Zalo API
    if (isInstagram(acc.channel)) {
      const igWasPinned = localPinnedThreads.has(contactId);
      const err = await syncIgPin(acc.zalo_id, contactId, !igWasPinned);
      if (err) {
        showNotification(tr('Lỗi ghim: {{v1}}', { v1: err }), 'error');
      } else {
        setLocalPinsByAccount(prev => withThreadPinned(prev, acc.zalo_id, contactId, !igWasPinned));
        showNotification(igWasPinned ? tr('Đã bỏ ghim hội thoại') : tr('Đã ghim hội thoại'), 'success');
      }
      setCtxMenu(null);
      return;
    }
    // Telegram: sync the pin to the Telegram server
    if (isTelegramUser(acc.channel)) {
      const result = await ipc.telegramUser?.setDialogPin({ accountId: acc.zalo_id, chatId: contactId, pinned: !wasPinned });
      if (result?.success) {
        setZaloPinsByAccount(prev => withThreadPinned(prev, acc.zalo_id, contactId, !wasPinned));
        showNotification(wasPinned ? tr('Đã bỏ ghim hội thoại') : tr('Đã ghim hội thoại'), 'success');
      } else {
        showNotification(tr('Lỗi ghim: {{v1}}', { v1: (result?.error || tr('Không thể ghim')) }), 'error');
      }
      setCtxMenu(null);
      return;
    }
    const auth = buildZaloAuth(acc, activeAccountId);
    const result = await zaloApi('setPinConversation', { auth, conversations: [{ threadId: contactId, type: threadType }], isPin: !wasPinned });
    if (result?.success) {
      setZaloPinsByAccount(prev => withThreadPinned(prev, acc.zalo_id, contactId, !wasPinned));
      showNotification(wasPinned ? tr('Đã bỏ ghim hội thoại') : tr('Đã ghim hội thoại'), 'success');
    } else {
      showNotification(tr('Lỗi ghim: {{v1}}', { v1: (result?.error || tr('Không thể ghim')) }), 'error');
    }
    setCtxMenu(null);
  };

  // ─── Auto mark as read: scope = the account being viewed (or the merged-inbox accounts) of the channel being filtered ──
  const autoReadAccountIds = React.useMemo(() => {
    const base = mergedInboxMode && mergedInboxAccounts.length ? mergedInboxAccounts : (activeAccountId ? [activeAccountId] : []);
    return base.filter(id => channelFilter === 'all' || (allAccountsList.find(a => a.zalo_id === id)?.channel || CHANNEL.ZALO) === channelFilter);
  }, [mergedInboxMode, mergedInboxAccounts, activeAccountId, channelFilter, allAccountsList]);
  const autoReadScopeLabel = React.useMemo(() => {
    if (autoReadAccountIds.length === 0) return tr('không có tài khoản phù hợp kênh đang lọc');
    const names = autoReadAccountIds.map(id => {
      const account = allAccountsList.find(a => a.zalo_id === id);
      return account?.full_name || (account as any)?.display_name || id;
    });
    const channelPart = channelFilter !== 'all' ? tr(' · kênh {{v1}}', { v1: getChannelLabel(channelFilter as Channel) }) : '';
    return (names.length <= 2 ? names.join(', ') : tr('{{count}} tài khoản', { count: names.length })) + channelPart;
  }, [autoReadAccountIds, allAccountsList, channelFilter]);

  // ─── Marked messages ──────────────────────────────────────────────────────────
  const starredAccountIds = React.useMemo(
    () => (mergedInboxMode && mergedInboxAccounts.length ? mergedInboxAccounts : (activeAccountId ? [activeAccountId] : [])),
    [mergedInboxMode, mergedInboxAccounts, activeAccountId],
  );
  // Number of marked messages in the panel's scope: merged inbox → all accounts being merged (or the account being filtered)
  const starredCountIds = React.useMemo(() => {
    if (mergedInboxMode && mergedInboxFilterAccount && starredAccountIds.includes(mergedInboxFilterAccount)) {
      return [mergedInboxFilterAccount];
    }
    return starredAccountIds;
  }, [mergedInboxMode, mergedInboxFilterAccount, starredAccountIds]);
  const starredCount = useStarredStore(s => starredCountIds.reduce((sum, id) => sum + (s.keys[id]?.size || 0), 0));
  useEffect(() => {
    for (const id of starredCountIds) void useStarredStore.getState().load(id);
  }, [starredCountIds]);

  /** Open the conversation of a marked message, then jump to the message (ChatWindow waits for the conversation to load before jumping). */
  const openStarredMessage = (item: StarredItem) => {
    if (item.ownerId && item.ownerId !== activeAccountId) {
      isManualSelectingRef.current = true;
      setActiveAccount(item.ownerId);
      handleSelect(item.threadId, item.threadType, item.ownerId);
    } else if (item.threadId !== activeThreadId) {
      handleSelect(item.threadId, item.threadType);
    }
    window.dispatchEvent(new CustomEvent('chat:jumpToMessage', {
      detail: { accountId: item.ownerId || activeAccountId, threadId: item.threadId, messageId: item.msgId },
    }));
  };

  const handleToggleLocalPin = async (contactId: string) => {
    const zId = activeAccountId; if (!zId) return;
    const wasPinned = localPinnedThreads.has(contactId);
    const res: any = await DataAccessor.setLocalPinnedConversation({ zaloId: zId, threadId: contactId, isPinned: !wasPinned });
    setCtxMenu(null);
    // Employee: Boss rejects it / the connection is lost → show an error, do not change the pin state in the UI (previously it always reported success)
    if (res?.success === false) {
      showNotification(tr('Không {{v1}} được: {{v2}}', { v1: wasPinned ? tr('bỏ ghim') : 'ghim', v2: res.error || tr('lỗi không xác định') }), 'error');
      return;
    }
    setLocalPinsByAccount(prev => withThreadPinned(prev, zId, contactId, !wasPinned));
    showNotification(wasPinned ? tr('Đã bỏ ghim khỏi app') : tr('Đã ghim trong app'), 'success');
  };

  const handleMute = (contactId: string, until: number, overrideZaloId?: string) => {
    const zId = overrideZaloId || activeAccountId;
    if (!zId) return;
    setMuted(zId, contactId, until);
    showNotification(tr('Đã tắt thông báo'), 'success');
    setMuteSubmenuId(null); setCtxMenu(null);
    const accObj = useAccountStore.getState().accounts.find(a => a.zalo_id === zId);
    if (accObj && isTelegramUser(accObj.channel)) {
      const muteUntil = until === 0 ? 2147483647 : Math.floor(until / 1000);
      ipc.telegramUser?.setDialogMute({ accountId: zId, chatId: contactId, muteUntil })
        .then(res => { if (!res?.success) showNotification(res?.error || tr('Không thể đồng bộ tắt thông báo với Telegram'), 'error'); })
        .catch(() => showNotification(tr('Không thể đồng bộ tắt thông báo với Telegram'), 'error'));
      useChatStore.getState().updateContact(zId, { contact_id: contactId, is_muted: until === 0 ? 1 : 0, mute_until: until === 0 ? 0 : until } as any);
      return;
    }
    if (accObj && isFacebook(accObj.channel)) {
      syncFacebookMute(zId, contactId, true, until).then(err => { if (err) showNotification(err, 'error'); });
      return;
    }
    if (accObj && isInstagram(accObj.channel)) {
      syncIgMute(zId, contactId, until).then(err => { if (err) showNotification(tr('Không thể đồng bộ tắt thông báo với Instagram: {{v1}}', { v1: err }), 'error'); });
      return;
    }
    if (accObj && isWhatsApp(accObj.channel)) {
      syncWaMute(zId, contactId, until).then(err => { if (err) showNotification(tr('Không thể đồng bộ tắt thông báo với WhatsApp: {{v1}}', { v1: err }), 'error'); });
      return;
    }
    if (!accObj || !channelSupports(accObj.channel || CHANNEL.ZALO, 'supportsMuteSync')) return;
    const auth = buildZaloAuth(accObj);
    const contact = (useChatStore.getState().contacts[zId] || []).find(c => c.contact_id === contactId);
    const threadType = contact?.contact_type === 'group' ? 1 : 0;
    const duration = muteUntilToDuration(until);
    zaloApi('setMute', { auth, threadId: contactId, threadType, duration, action: 1 }).catch(() => {});
  };

  const handleUnmute = (contactId: string, overrideZaloId?: string) => {
    const zId = overrideZaloId || activeAccountId;
    if (!zId) return;
    clearMuted(zId, contactId);
    showNotification(tr('Đã bật thông báo'), 'success');
    setMuteSubmenuId(null); setCtxMenu(null);
    const accObj2 = useAccountStore.getState().accounts.find(a => a.zalo_id === zId);
    if (accObj2 && isTelegramUser(accObj2.channel)) {
      ipc.telegramUser?.setDialogMute({ accountId: zId, chatId: contactId, muteUntil: 0 })
        .then(res => { if (!res?.success) showNotification(res?.error || tr('Không thể đồng bộ bật thông báo với Telegram'), 'error'); })
        .catch(() => showNotification(tr('Không thể đồng bộ bật thông báo với Telegram'), 'error'));
      useChatStore.getState().updateContact(zId, { contact_id: contactId, is_muted: 0, mute_until: 0 } as any);
      return;
    }
    if (accObj2 && isFacebook(accObj2.channel)) {
      syncFacebookMute(zId, contactId, false).then(err => { if (err) showNotification(err, 'error'); });
      return;
    }
    if (accObj2 && isInstagram(accObj2.channel)) {
      syncIgUnmute(zId, contactId).then(err => { if (err) showNotification(tr('Không thể đồng bộ bật thông báo với Instagram: {{v1}}', { v1: err }), 'error'); });
      return;
    }
    if (accObj2 && isWhatsApp(accObj2.channel)) {
      syncWaUnmute(zId, contactId).then(err => { if (err) showNotification(tr('Không thể đồng bộ bật thông báo với WhatsApp: {{v1}}', { v1: err }), 'error'); });
      return;
    }
    if (!accObj2 || !channelSupports((accObj2.channel || CHANNEL.ZALO) as Channel, 'supportsMuteSync')) return;
    const auth = { cookies: accObj2.cookies, imei: accObj2.imei, userAgent: accObj2.user_agent };
    const contact = (useChatStore.getState().contacts[zId] || []).find(c => c.contact_id === contactId);
    const threadType = contact?.contact_type === 'group' ? 1 : 0;
    zaloApi('setMute', { auth, threadId: contactId, threadType, action: 3 }).catch(() => {});
  };

  // Hide / unhide a Zalo conversation with a PIN (ZL-03): synced with Zalo; no PIN yet → the PIN setup box comes first
  const handleSetHidden = async (contactId: string, zaloId: string, isGroup: boolean, hidden: boolean) => {
    setCtxMenu(null);
    if (!zaloId) return;
    const res = await setZaloConversationHidden(zaloId, contactId, isGroup, hidden,
      () => showZaloPinDialog({ accountId: zaloId, mode: 'setup' }));
    if (!res.ok) {
      if (res.error) showNotification(res.error, 'error');
      return;
    }
    showNotification(hidden ? tr('Đã ẩn hội thoại — gõ mã PIN vào ô tìm kiếm để xem lại') : tr('Đã bỏ ẩn hội thoại'), 'success');
  };

  const handleMoveToOthers = (contactId: string, overrideZaloId?: string) => {
    const zId = overrideZaloId || activeAccountId;
    if (!zId) return;
    addToOthers(zId, contactId);
    setMuted(zId, contactId, 0);
    showNotification(tr('Đã chuyển vào Khác (lưu trữ) — không phát âm thanh, không hiện thông báo'), 'success');
    setCtxMenu(null);
    // Update the taskbar badge: the conversation is now in "Khác" (Other), so it is no longer counted
    ipc.app?.setBadge(getFilteredUnreadCount());
    const accObj = useAccountStore.getState().accounts.find(a => a.zalo_id === zId);
    if (!accObj) return;
    const ch = (accObj.channel || CHANNEL.ZALO) as Channel;
    // Telegram: sync the archive + mute to the Telegram server
    if (isTelegramUser(ch)) {
      ipc.telegramUser?.setDialogArchived({ accountId: zId, chatId: contactId, archived: true }).catch(() => {});
      ipc.telegramUser?.setDialogMute({ accountId: zId, chatId: contactId, muteUntil: 2147483647 }).catch(() => {});
      useChatStore.getState().updateContact(zId, { contact_id: contactId, telegram_folder_id: 1, telegram_archived: 1 });
      return;
    }
    // Messenger has no "Khác" folder: muting it there keeps the phone quiet as well
    if (isFacebook(ch)) {
      syncFacebookMute(zId, contactId, true, 0).catch(() => {});
      return;
    }
    // WhatsApp: "Khác" is its archive (the archive flag is kept in contacts.telegram_archived)
    if (isWhatsApp(ch)) {
      useChatStore.getState().updateContact(zId, { contact_id: contactId, telegram_archived: 1 });
      syncWaArchive(zId, contactId, true).then(err => { if (err) showNotification(tr('Không thể đồng bộ lưu trữ với WhatsApp: {{v1}}', { v1: err }), 'error'); });
      return;
    }
    // Only Zalo has a server-side mute wired here (WhatsApp / Instagram add theirs later; never use the Zalo API for them)
    if (!isZalo(ch) || !channelSupports(ch, 'supportsMuteSync')) return;
    const auth = buildZaloAuth(accObj);
    const contact = (useChatStore.getState().contacts[zId] || []).find(c => c.contact_id === contactId);
    const threadType = contact?.contact_type === 'group' ? 1 : 0;
    zaloApi('setMute', { auth, threadId: contactId, threadType, duration: -1, action: 1 }).catch(() => {});
  };

  const handleRemoveFromOthers = (contactId: string, overrideZaloId?: string) => {
    const zId = overrideZaloId || activeAccountId;
    if (!zId) return;
    removeFromOthers(zId, contactId);
    clearMuted(zId, contactId);
    showNotification(tr('Đã chuyển về danh sách chính và bật thông báo'), 'success');
    // Update the taskbar badge: the conversation is back in the main list
    ipc.app?.setBadge(getFilteredUnreadCount());
    setCtxMenu(null);
    const accObj2 = useAccountStore.getState().accounts.find(a => a.zalo_id === zId);
    if (!accObj2) return;
    const ch2 = (accObj2.channel || CHANNEL.ZALO) as Channel;
    // Telegram: sync the unarchive + unmute to the Telegram server
    if (isTelegramUser(ch2)) {
      ipc.telegramUser?.setDialogArchived({ accountId: zId, chatId: contactId, archived: false }).catch(() => {});
      ipc.telegramUser?.setDialogMute({ accountId: zId, chatId: contactId, muteUntil: 0 }).catch(() => {});
      useChatStore.getState().updateContact(zId, { contact_id: contactId, telegram_folder_id: 0, telegram_archived: 0 });
      return;
    }
    if (isFacebook(ch2)) {
      syncFacebookMute(zId, contactId, false).catch(() => {});
      return;
    }
    if (isInstagram(ch2)) {
      // A message request moves to the main inbox on Instagram too; other conversations only change folder in Deplao
      const igContact = (useChatStore.getState().contacts[zId] || []).find(c => c.contact_id === contactId);
      if (Number((igContact as any)?.fb_request) === 1) {
        void acceptIgRequest(zId, contactId).then(err => {
          if (err) showNotification(tr('Không chấp nhận được tin nhắn chờ: {{v1}}', { v1: err }), 'error');
          else useChatStore.getState().updateContact(zId, { contact_id: contactId, fb_request: 0, is_in_others: 0 } as any);
        });
      }
      return;
    }
    if (isWhatsApp(ch2)) {
      useChatStore.getState().updateContact(zId, { contact_id: contactId, telegram_archived: 0 });
      void syncWaArchive(zId, contactId, false).then(err => { if (err) showNotification(tr('Không thể đồng bộ lưu trữ với WhatsApp: {{v1}}', { v1: err }), 'error'); });
      void syncWaUnmute(zId, contactId);
      return;
    }
    if (!isZalo(ch2) || !channelSupports(ch2, 'supportsMuteSync')) return;
    const auth2 = { cookies: accObj2.cookies, imei: accObj2.imei, userAgent: accObj2.user_agent };
    const contact = (useChatStore.getState().contacts[zId] || []).find(c => c.contact_id === contactId);
    const threadType = contact?.contact_type === 'group' ? 1 : 0;
    zaloApi('setMute', { auth: auth2, threadId: contactId, threadType, action: 3 }).catch(() => {});
  };

  /** Mark a conversation as replied / not replied (does not send a message): saved in the DB, other machines update via db:replyStateChanged. */
  const handleMarkReplied = async (contactId: string, replied: boolean, overrideZaloId?: string) => {
    const zaloId = overrideZaloId || activeAccountId;
    setCtxMenu(null);
    if (!zaloId) return;
    const res = await DataAccessor.markConversationsReplied({ zaloId, contactIds: [contactId], replied });
    if (!res.success) {
      showNotification(res.error || tr('Không cập nhật được trạng thái trả lời'), 'error');
      return;
    }
    useChatStore.getState().applyReplyStates(zaloId, res.items);
    if (!replied && res.items[0]?.is_replied === 1) showNotification(tr('Tin cuối là của bạn nên hội thoại vẫn là đã trả lời'), 'info');
  };

  const handleMarkRead = async (contactId: string, asRead: boolean, overrideZaloId?: string) => {
    const zId = overrideZaloId || activeAccountId;
    if (!zId) return;
    const accObj = useAccountStore.getState().accounts.find(a => a.zalo_id === zId);
    const isZaloAcc = accObj && isZalo(accObj.channel);
    const auth = (isZaloAcc && accObj) ? buildZaloAuth(accObj) : null;
    const contact = (contacts[zId] || []).find(c => c.contact_id === contactId);
    const threadType = contact?.contact_type === 'group' ? 1 : 0;

    if (asRead) {
      // App (DB + store, including the @ flag) first, then the platform: Zalo seen + remove the unread mark, Telegram ReadHistory + @ / reaction, Facebook
      void markConversationRead({ accountId: zId, threadId: contactId, threadType });
    } else {
      // Kept in the DB on every channel (stays after a restart, a read on the phone or my own message); Zalo also marks it on Zalo
      useChatStore.getState().updateContact(zId, { contact_id: contactId, unread_count: Math.max(1, contact?.unread_count || 0), marked_unread: 1 });
      DataAccessor.setMarkedUnread({ zaloId: zId, contactId }).catch(() => {});
      if (accObj && isWhatsApp(accObj.channel)) void syncWaMarkUnread(zId, contactId, true);
      if (auth) zaloApi('addUnreadMark', { auth, threadId: contactId, type: threadType }).catch(() => {});
    }
    setCtxMenu(null);
  };

  const handleAssignLabel = async (contactId: string, labelId: number, overrideZaloId?: string) => {
    const zId = overrideZaloId || activeAccountId;
    const accObj = useAccountStore.getState().accounts.find(a => a.zalo_id === zId);
    if (!accObj || !zId) return;
    if (!channelSupports(accObj.channel || CHANNEL.ZALO, 'supportsLabel')) {
      showNotification(tr('Nhãn Zalo không khả dụng cho kênh Facebook'), 'warning');
      return;
    }
    const auth = buildZaloAuth(accObj);

    // Use 'g' prefix for groups - consistent with Zalo's label API
    const contact = (contacts[zId] || []).find(c => c.contact_id === contactId);
    const isGroupContact = contact?.contact_type === 'group';
    const labelContactId = isGroupContact ? `g${contactId}` : contactId;

    // Helper: fetch latest labels from server
    const fetchFreshLabels = async (): Promise<{ labels: any[]; version: number } | null> => {
      const res = await zaloApi('getLabels', { auth });
      if (res?.response?.labelData) return { labels: res.response.labelData, version: res.response.version || 0 };
      return null;
    };

    // Helper: build updated label list (single label per contact)
    const buildUpdated = (base: any[], alreadyAssigned: boolean) =>
      base.map(l => {
        if (l.id === labelId) {
          const filtered = l.conversations.filter((c: string) => c !== labelContactId && c !== contactId);
          return { ...l, conversations: alreadyAssigned ? filtered : [...filtered, labelContactId] };
        }
        return { ...l, conversations: l.conversations.filter((c: string) => c !== labelContactId && c !== contactId) };
      });

    // Fetch fresh state
    let freshLabels = allLabels[zId] || []; let freshVersion = labelsVersion;
    const fresh = await fetchFreshLabels().catch(() => null);
    if (fresh) { freshLabels = fresh.labels; freshVersion = fresh.version; setLabels(zId, freshLabels); setLabelsVersion(freshVersion); }

    const target = freshLabels.find(l => l.id === labelId); if (!target) return;
    const alreadyHas = target.conversations.includes(labelContactId) || target.conversations.includes(contactId);
    let updated = buildUpdated(freshLabels, alreadyHas);

    // Try update; if Outdated, re-fetch and retry once
    const labelDiffs = [{
      threadId: contactId, threadType: isGroupContact ? 1 : 0,
      labelId: target.id, labelText: target.text || '', labelColor: target.color || '', labelEmoji: target.emoji || '',
      action: alreadyHas ? 'removed' as const : 'assigned' as const,
    }];
    let result = await zaloApi('updateLabels', { auth, labelData: updated, version: freshVersion, labelDiffs });

    if (!result?.success && result?.error?.includes('Outdated')) {
      const retried = await fetchFreshLabels().catch(() => null);
      if (retried) {
        freshLabels = retried.labels; freshVersion = retried.version;
        const retryTarget = freshLabels.find(l => l.id === labelId);
        const retryAlreadyHas = (retryTarget?.conversations.includes(labelContactId) || retryTarget?.conversations.includes(contactId)) ?? false;
        updated = buildUpdated(freshLabels, retryAlreadyHas);
        const retryDiffs = [{
          threadId: contactId, threadType: isGroupContact ? 1 : 0,
          labelId: target.id, labelText: target.text || '', labelColor: target.color || '', labelEmoji: target.emoji || '',
          action: retryAlreadyHas ? 'removed' as const : 'assigned' as const,
        }];
        result = await zaloApi('updateLabels', { auth, labelData: updated, version: freshVersion, labelDiffs: retryDiffs });
      }
    }

    if (!result?.success) {
      showNotification(tr('Lỗi: {{v1}}', { v1: (result?.error || tr('Không thể cập nhật nhãn')) }), 'error');
      setLabelPickerId(null); setCtxMenu(null);
      return;
    }

    // Apply to local state
    const newVersion = result?.response?.version ?? freshVersion;
    setLabels(zId, updated);
    setLabelsVersion(newVersion);
    showNotification(alreadyHas ? tr('Đã gỡ nhãn') : tr('Đã gán nhãn "{{text}}"', { text: target.text }), 'success');
    setLabelPickerId(null); setCtxMenu(null); setInlineLabelPicker(null); setInlineLabelPicker(null);
  };

  const handleDeleteConversation = async (contactId: string, overrideZaloId?: string) => {
    setCtxMenu(null);
    const zId = overrideZaloId || activeAccountId;
    if (!zId) return;
    const accObj = useAccountStore.getState().accounts.find(a => a.zalo_id === zId);
    // Deplao deletes its own copy; the conversation is deleted on Zalo / Messenger too only when the box is ticked
    const platformName = accObj && isZalo(accObj.channel) ? 'Zalo' : accObj && isFacebook(accObj.channel) ? 'Messenger' : accObj && isInstagram(accObj.channel) ? 'Instagram' : '';
    const dialog = {
      title: tr('Xóa hội thoại này?'),
      message: tr('Toàn bộ tin nhắn sẽ bị xóa khỏi ứng dụng và không thể khôi phục.'),
      confirmText: tr('Xóa'),
      variant: 'danger' as const,
    };
    let alsoOnPlatform = false;
    if (platformName) {
      const choice = await showConfirmChoice({
        ...dialog,
        option: {
          label: tr('Xóa cả trên {{platform}}', { platform: platformName }),
          hint: tr('Chỉ xóa ở tài khoản này, người kia vẫn còn tin nhắn'),
        },
      });
      if (!choice.ok) return;
      alsoOnPlatform = choice.checked;
    } else if (!(await showConfirm(dialog))) {
      return;
    }

    const contact = (contacts[zId] || []).find(c => c.contact_id === contactId);
    const threadType = contact?.contact_type === 'group' ? 1 : 0;

    if (alsoOnPlatform && accObj && isZalo(accObj.channel)) {
      try {
        const auth = buildZaloAuth(accObj);
        const msgRes = await DataAccessor.getMessages({ zaloId: zId, threadId: contactId, limit: 1 });
        const lastMsg = msgRes?.messages?.[0];
        if (lastMsg) {
          const lastMessage = {
            ownerId: String(lastMsg.sender_id || ''),
            cliMsgId: String(lastMsg.cli_msg_id || lastMsg.msg_id || ''),
            globalMsgId: String(lastMsg.msg_id || ''),
          };
          await ipc.zalo?.deleteChat({ auth, lastMessage, threadId: contactId, type: threadType });
        }
      } catch {}
    }
    // Facebook: delete it from the Messenger inbox too (the other people keep it); Deplao deletes its copy either way
    if (alsoOnPlatform && accObj && isFacebook(accObj.channel)) {
      const err = await deleteFacebookThread(zId, contactId);
      if (err) showNotification(err, 'warning');
    }

    // Instagram: delete it from the Instagram inbox too (the other people keep it); Deplao deletes its copy either way
    if (alsoOnPlatform && accObj && isInstagram(accObj.channel)) {
      const err = await deleteIgChat(zId, contactId);
      if (err) showNotification(err, 'warning');
    }

    await DataAccessor.deleteConversation({ zaloId: zId, contactId });
    removeContact(zId, contactId);
    if (activeThreadId === contactId) setActiveThread(null);
    showNotification(tr('Đã xóa hội thoại'), 'success');
  };

  // Pre-compute context menu to avoid IIFE inside JSX
  const ctxZaloId = ctxMenu?.zaloId || activeAccountId || '';
  const ctxContact = ctxMenu ? (contacts[ctxZaloId] || accountContacts).find(c => c.contact_id === ctxMenu.contactId) : undefined;
  const ctxMenuEl = ctxMenu && ctxContact ? (() => {
    const contact = ctxContact;
    const threadType = contact.contact_type === 'group' ? 1 : 0;
    const isPinned = pinnedThreads.has(contact.contact_id);
    const isLocalPinned = localPinnedThreads.has(contact.contact_id);
    const ctxChannelCap = getCapability((contact.channel || CHANNEL.ZALO) as Channel);
    const isMuted = isMutedFn(ctxZaloId, contact.contact_id);
    const hasUnread = contact.unread_count > 0;
    const ctxOthers: Set<string> = (allOthers[ctxZaloId] || new Set()) as Set<string>;
    const ctxHidden = !!hiddenAccounts[ctxZaloId]?.has(contact.contact_id);
    const ctxLabels: LabelData[] = allLabels[ctxZaloId] || [];
    // My Documents: Zalo always pinned at the top, cannot be unpinned / moved into "Khác" (Other) / invited into a group
    const ctxIsMyDocs = isMyDocumentsContact(contact, accountOf(ctxZaloId));
    return (
      <div ref={ctxRef} className="fixed z-50 bg-card border border-border rounded-xl shadow-2xl py-1 min-w-[11.875rem]"
        style={ctxMenuStyle}>
        <CtxItem icon={hasUnread ? <CheckIcon className="w-4 h-4" /> : <CircleIcon className="w-4 h-4" />} label={hasUnread ? tr('Đánh dấu đã đọc') : tr('Đánh dấu chưa đọc')} onClick={() => handleMarkRead(contact.contact_id, hasUnread, ctxZaloId)} />
        {/* Replied / not replied (1:1, does not send a message): if the customer writes again, it becomes not replied again */}
        {threadType === 0 && isUnrepliedConversation(contact) && (
          <CtxItem icon={<ChatIcon className="w-4 h-4" />} label={tr('Đánh dấu đã trả lời')} onClick={() => handleMarkReplied(contact.contact_id, true, ctxZaloId)} />
        )}
        {threadType === 0 && isManuallyMarkedReplied(contact) && (
          <CtxItem icon={<ChatIcon className="w-4 h-4" />} label={tr('Đánh dấu chưa trả lời')} onClick={() => handleMarkReplied(contact.contact_id, false, ctxZaloId)} />
        )}

        {/* Mute sub-menu */}
        <div ref={muteRowRef} className="relative"
          onMouseEnter={() => setMuteSubmenuId(contact.contact_id)}
          onMouseLeave={() => setMuteSubmenuId(null)}>
          {isMuted ? (
            <CtxItem icon={<BellIcon className="w-4 h-4" />} label={tr('Bật thông báo')} onClick={() => handleUnmute(contact.contact_id, ctxZaloId)} />
          ) : (
            <CtxItem icon={<BellOffIcon className="w-4 h-4" />} label={tr('Tắt thông báo')} hasArrow onClick={() => {}} />
          )}
          {!isMuted && muteSubmenuId === contact.contact_id && (
            <div ref={muteSubmenuRef} className={`absolute ${muteSubmenuSide.left ? 'right-full' : 'left-full'} ${muteSubmenuSide.up ? 'bottom-0' : 'top-0'} bg-card border border-border rounded-xl shadow-xl min-w-[12.5rem] py-1 z-50`}>
              {MUTE_OPTIONS.map(opt => (
                <button key={opt.label} onClick={() => handleMute(contact.contact_id, opt.until(), ctxZaloId)}
                  className="w-full flex items-center px-4 py-2 text-sm text-foreground/80 hover:bg-muted hover:text-foreground text-left transition-colors">
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {ctxChannelCap.supportsPinConversation && !ctxIsMyDocs && (
          <CtxItem icon={<PlatformPinIcon />} label={((isWhatsApp(contact.channel) || isInstagram(contact.channel)) ? isLocalPinned : isPinned) ? tr('Bỏ ghim ({{v1}})', { v1: isWhatsApp(contact.channel) ? 'WhatsApp' : isInstagram(contact.channel) ? 'Instagram' : isTelegramUser(contact.channel) ? 'Telegram' : 'Zalo' }) : tr('Ghim (đồng bộ {{v1}})', { v1: isWhatsApp(contact.channel) ? 'WhatsApp' : isInstagram(contact.channel) ? 'Instagram' : isTelegramUser(contact.channel) ? 'Telegram' : 'Zalo' })} onClick={() => handleTogglePin(contact.contact_id, threadType)} />
        )}
        {!ctxIsMyDocs && !isWhatsApp(contact.channel) && !isInstagram(contact.channel) && (
          <CtxItem icon={<InAppPinIcon />} label={isLocalPinned ? tr('Bỏ ghim trong app') : tr('Ghim trong app')} onClick={() => handleToggleLocalPin(contact.contact_id)} />
        )}
        {!ctxIsMyDocs && isZalo(contact.channel) && (ctxHidden ? (
          <CtxItem icon={<EyeIcon className="w-4 h-4" />} label={tr('Bỏ ẩn hội thoại')} onClick={() => void handleSetHidden(contact.contact_id, ctxZaloId, contact.contact_type === 'group', false)} />
        ) : (
          <CtxItem icon={<EyeOffIcon className="w-4 h-4" />} label={tr('Ẩn hội thoại (mã PIN)')} onClick={() => void handleSetHidden(contact.contact_id, ctxZaloId, contact.contact_type === 'group', true)} />
        ))}
        {ctxIsMyDocs ? null : ctxOthers.has(contact.contact_id) ? (
          <CtxItem icon={<InboxIcon className="w-4 h-4" />} label={tr('Đưa về danh sách chính')} onClick={() => handleRemoveFromOthers(contact.contact_id, ctxZaloId)} />
        ) : (
          <div className="flex items-center">
            <button
              onClick={() => handleMoveToOthers(contact.contact_id, ctxZaloId)}
              className="flex-1 flex items-center gap-2 px-3 py-1.5 text-sm text-foreground/80 hover:bg-muted hover:text-foreground text-left transition-colors"
            >
              <span><BoxIcon className="w-4 h-4" /></span>
              <span>{tr('Chuyển vào Khác (lưu trữ)')}</span>
            </button>
            <div className="relative group pr-2">
              <span className="w-4 h-4 rounded-full border border-border-strong text-muted-foreground hover:border-gray-300 hover:text-foreground/80 flex items-center justify-center text-xs cursor-default select-none transition-colors">
                ?
              </span>
              <div className="absolute right-0 bottom-full mb-1 w-64 bg-popover border border-input rounded-lg shadow-xl p-3 text-xs text-foreground/80 leading-relaxed z-[60] hidden group-hover:block pointer-events-none">
                <p>{trx('Nơi <0>lưu trữ</0> hội thoại không quan trọng: có tin mới vẫn nhận nhưng <1>không phát âm thanh</1>, <2>không hiện thông báo</2> và không tính vào số chưa đọc. Hội thoại Telegram đã lưu trữ (Archived) cũng nằm ở đây.', { 0: <span className="font-medium text-foreground" />, 1: <span className="text-yellow-400 font-medium" />, 2: <span className="text-yellow-400 font-medium" /> })}</p>
              </div>
            </div>
          </div>
        )}

        {contact.contact_type !== 'group' && ctxChannelCap.supportsInviteToGroup && !ctxIsMyDocs && (
          <>
            <div className="border-t border-border my-1" />
            <CtxItem icon={<UsersIcon className="w-4 h-4" />} label={tr('Mời vào nhóm')} onClick={() => { setCtxMenu(null); setInviteContactId(contact.contact_id); }} />
          </>
        )}
        <div className="border-t border-border my-1" />
        <div className="flex items-center">
          <CtxItem icon={<TrashIcon className="w-4 h-4" />} label={tr('Xóa hội thoại')} onClick={() => handleDeleteConversation(contact.contact_id, ctxZaloId)} danger />
          <div className="relative group pr-2">
              <span className="w-4 h-4 rounded-full border border-border-strong text-muted-foreground hover:border-gray-300 hover:text-foreground/80 flex items-center justify-center text-xs cursor-default select-none transition-colors">
                ?
              </span>
            <div className="absolute right-0 bottom-full mb-1 w-64 bg-popover border border-input rounded-lg shadow-xl p-3 text-xs text-foreground/80 leading-relaxed z-[60] hidden group-hover:block pointer-events-none">
              <p>{trx('Chỉ xoá dữ liệu <0>trên app này</0>', { 0: <span className="text-yellow-400 font-medium" /> })}</p>
            </div>
          </div>
        </div>
      </div>
    );
  })() : null;

  // Telegram keeps the topic list at full width while the selected topic is
  // open; collapsing it into an icon rail loses titles and selection context.
  if (forumChatId && forumAccountId && (!isMobile || !activeTopicId)) {
    return (
      <div className={`${isMobile ? 'w-full' : 'w-full'} border-r border-border flex-shrink-0`}>
        <ForumTopicsPanel
          accountId={forumAccountId}
          chatId={forumChatId}
          chatName={forumChatName}
          activeTopicId={activeTopicId}
          compact={false}
          onNotForum={handleForumNotForum}
          onSelectTopic={(topicId, topicTitle, forumTopicId, topMessageId) => {
            useChatStore.getState().setMessages(forumAccountId, forumChatId, [], topicId);
            useChatStore.setState({
              activeThreadId: forumChatId,
              activeThreadType: 1,
              activeTopicId: topicId,
              activeForumTopicId: forumTopicId || topicId,
              activeTopicTitle: topicTitle,
              messagesLoading: true,
            });
            // Mark as read — local DB + Telegram (per-topic via ReadDiscussion)
            DataAccessor.markAsRead({ zaloId: forumAccountId, contactId: forumChatId }).catch(() => {});
            clearUnread(forumAccountId, forumChatId);
            // Send a read receipt for a specific topic (messages.ReadDiscussion)
            // topMessageId = ID of the newest message in the topic → used as readMaxId
            if (!useChatDisplayStore.getState().hideSeen) void import('@/lib/channels/adapters/registry')
              .then(({ getAdapter }) => (getAdapter('telegram_user') as any).markTopicAsRead({
                accountId: forumAccountId, threadId: forumChatId, topicId, topMessageId,
              }))
              .catch(() => {});
          }}
          onBack={() => { setForumChatId(null); setForumAccountId(null); }}
        />
      </div>
    );
  }

  // Merged inbox: each account's My Documents listed like the forum topics: pick an account → open its My Documents
  if (myDocsPanelOpen && myDocsGrouped) {
    return (
      <div className="w-full border-r border-border flex-shrink-0">
        <MyDocumentsPanel
          entries={myDocsEntries.map(({ account, threadId, contact }): MyDocumentsPanelEntry => ({
            accountId: account.zalo_id,
            accountName: account.full_name || account.zalo_id,
            accountAvatar: account.avatar_url || '',
            channel: (account.channel || CHANNEL.ZALO) as Channel,
            threadId,
            preview: listPreview(contact?.last_message, account.channel),
            timeLabel: contact?.last_message_time ? formatTime(contact.last_message_time) : '',
            unread: Number(contact?.unread_count) || 0,
          }))}
          activeKey={myDocsActiveEntry ? `${myDocsActiveEntry.account.zalo_id}:${myDocsActiveEntry.threadId}` : null}
          onSelect={(entry) => {
            void handleMergedClick({ owner_zalo_id: entry.accountId, contact_id: entry.threadId, contact_type: 'user' } as import('@/store/chat/chatStore').ContactItem);
          }}
          onBack={() => setMyDocsPanelOpen(false)}
        />
      </div>
    );
  }

  // The X button hides the Zalo phone search result (searching / not found / user found / choose an account to search with)
  const phoneSearchDismiss = (
    <button
      type="button"
      onClick={clearPhoneSearch}
      title={tr('Ẩn kết quả tìm kiếm')}
      aria-label={tr('Ẩn kết quả tìm kiếm')}
      className="p-1 rounded-lg flex items-center justify-center flex-shrink-0 text-muted-foreground hover:text-foreground hover:bg-accent transition-colors press-sm"
    >
      <CloseIcon className="w-4 h-4" />
    </button>
  );

  return (
    <div className={`flex flex-col h-full bg-card relative w-full`}>
      {/* Search row - Zalo style */}
      <div className="px-2 pt-2 pb-1 border-b border-border flex items-center gap-1.5">
        {/* Search input wrapper */}
        <div className={`flex items-center gap-2 bg-muted/60 border rounded-full px-3 py-1.5 transition-colors flex-1 min-w-0 ${searchPanelOpen ? 'border-blue-500 bg-muted' : 'border-input hover:border-border-strong'}`}>
          {/* Magnifier that is also the Zalo hidden conversation mark (ZL-03): red = there are hidden conversations (click = read them again from Zalo); viewing → click to hide again */}
          <ZaloHiddenMark accountIds={mergedInboxMode ? mergedInboxAccounts : [activeAccountId]} onFocusSearch={() => searchInputRef.current?.focus()} />
          {/* Borderless kit Input: the pill above is the visible control */}
          <Input
            ref={searchInputRef}
            type="text"
            value={search}
            onChange={e => handleSearchChange(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') { setSearchPanelOpen(false); setSearch(''); searchInputRef.current?.blur(); } }}
            placeholder={tr('Tìm kiếm...')}
            className="h-auto flex-1 min-w-0 border-0 bg-transparent px-0 py-0 shadow-none hover:border-0 focus-visible:border-0 focus-visible:ring-0"
          />
          {search && (
            <button
              onClick={() => { setSearch(''); clearPhoneSearch(); setSearchPanelOpen(false); searchInputRef.current?.blur(); }}
              className="w-4 h-4 rounded-full bg-accent hover:bg-gray-400 flex items-center justify-center text-gray-900 flex-shrink-0 transition-colors press-sm"
            >
              <svg width="0.5rem" height="0.5rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          )}
        </div>
        {/* Close button when search is active */}
        {searchPanelOpen ? (
          <button
            onClick={() => { setSearchPanelOpen(false); setSearch(''); clearPhoneSearch(); searchInputRef.current?.blur(); }}
            className="text-sm text-blue-400 hover:text-blue-300 flex-shrink-0 font-medium transition-colors"
          >
            {tr('Đóng')}
          </button>
        ) : (
          <QuickActionsButton activeThread={quickActiveThread} onOpenConversation={openQuickActionConversation} />
        )}
      </div>

      {/* GlobalSearchPanel - fills remaining space below search bar when active */}
      {searchPanelOpen && (
        <div className="flex-1 overflow-hidden relative">
          <GlobalSearchPanel
            query={search}
            activeAccountId={activeAccountId}
            contacts={mergedInboxMode && mergedContacts ? mergedContacts : accountContacts}
            allAccounts={allAccountsList}
            mergedInboxMode={mergedInboxMode}
            mergedInboxAccounts={mergedInboxAccounts}
            onSelectConversation={(contactId, threadType, overrideZaloId, userInfo) => {
              // If there is userInfo from a phone / username search → update the contact before opening the conversation
              if (userInfo) {
                const targetZaloId = overrideZaloId || activeAccountId;
                if (targetZaloId) {
                  updateContact(targetZaloId, {
                    contact_id: contactId,
                    display_name: userInfo.display_name,
                    avatar_url: userInfo.avatar_url,
                    contact_type: 'user',
                    ...(userInfo.channel ? { channel: userInfo.channel as Channel } : {}),
                  });
                }
              }
              if (overrideZaloId && overrideZaloId !== activeAccountId) {
                isManualSelectingRef.current = true;
                setActiveAccount(overrideZaloId);
                handleSelect(contactId, threadType, overrideZaloId);
              } else {
                handleSelect(contactId, threadType);
              }
              setSearchPanelOpen(false);
              setSearch('');
              searchInputRef.current?.blur();
            }}
            onSelectMessage={async (msg) => {
              const threadType = msg.thread_type ?? 0;
              // Merged inbox: the message may belong to another account than the active one → open it in that account
              const owner = msg.owner_zalo_id ? String(msg.owner_zalo_id) : '';
              const activeNow = useAccountStore.getState().activeAccountId || activeAccountId;
              handleSelect(msg.thread_id, threadType, owner && owner !== activeNow ? owner : undefined);
              setSearchPanelOpen(false);
              setSearch('');
              searchInputRef.current?.blur();

              // Helper: highlight + scroll to element
              const scrollAndHighlight = (el: HTMLElement) => {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                el.classList.add('ring-2', 'ring-yellow-400', 'ring-opacity-75');
                setTimeout(() => el.classList.remove('ring-2', 'ring-yellow-400', 'ring-opacity-75'), 2500);
              };

              // Wait for handleSelect to load initial messages
              await new Promise(r => setTimeout(r, 400));
              const el = document.getElementById(`msg-${msg.msg_id}`);
              if (el) {
                scrollAndHighlight(el);
                return;
              }

              // Message not in initial page - load messages around its timestamp
              const zaloId = msg.owner_zalo_id || activeAccountId;
              if (!zaloId || !msg.thread_id || !msg.timestamp) return;
              try {
                const aroundRes = await DataAccessor.getMessagesAround({
                  zaloId,
                  threadId: msg.thread_id,
                  timestamp: Number(msg.timestamp),
                  limit: MESSAGE_SEARCH_LIMIT,
                });
                const aroundMsgs = aroundRes?.messages;
                if (!aroundMsgs?.length) return;

                // A slice around the result: scrolling down loads the newer messages (useNewerMessages)
                setMessages(zaloId, msg.thread_id, aroundMsgs, null, { window: { hasNewer: true } });

                // Wait for React to render, then scroll
                await new Promise<void>(resolve => {
                  requestAnimationFrame(() => {
                    requestAnimationFrame(() => resolve());
                  });
                });

                const el2 = document.getElementById(`msg-${msg.msg_id}`);
                if (el2) {
                  scrollAndHighlight(el2);
                }
              } catch (err) {
                console.error('[onSelectMessage] Failed to load messages around target:', err);
              }
            }}
          />
        </div>
      )}

      {/* Marked messages: replaces the tab area + conversation list */}
      {!searchPanelOpen && starredPanelOpen && (
        <StarredMessagesPanel
          accountIds={starredAccountIds}
          showChannel={mergedInboxMode}
          onOpen={openStarredMessage}
          onClose={() => setStarredPanelOpen(false)}
        />
      )}

      {/* Filter tabs + contact list: hidden when global search / Marked messages is open */}
      {!searchPanelOpen && !starredPanelOpen && (<>
      <div className="flex border-b border-border relative">
        <TabBtn label={tr('Tất cả')} active={!listFiltered} onClick={showAllConversations} />
        <TabBtn label={tr('Chưa đọc')} active={filter === 'unread'} onClick={() => { setFilter('unread'); setFilterLabelIds([]); setFilterDropdownOpen(false); setMoreMenuOpen(false); }} badge={mergedInboxMode ? mergedUnreadCount : unreadCount} />

        {/* Labels tab (Local + Zalo) */}
        <div className="flex-1 relative" ref={filterRef}>
          <TabBtn
            label={tr('Nhãn')}
            active={filter === 'label'}
            onClick={() => {
              setMoreMenuOpen(false);
              if (filter !== 'label') { setFilter('label'); setFilterDropdownOpen(true); }
              else { setFilterDropdownOpen(p => !p); }
            }}
            fullWidth
          />
          <Popover
            open={filter === 'label' && filterDropdownOpen}
            onOpenChange={setFilterDropdownOpen}
            anchorRef={filterRef}
            placement="bottom-start"
            maxHeight={576}
            className="flex flex-col"
          >
              <LabelFilterMenu
                source={effectiveFilterLabelSource}
                canUseZalo={canUseZaloLabelFilter}
                onSourceChange={(next) => { setFilterLabelSource(next); setFilterLabelIds([]); }}
                mode={filterLabelMode}
                onModeChange={setFilterLabelMode}
                labels={effectiveFilterLabelSource === 'local'
                  ? localLabels.map(l => ({ id: l.id, name: l.name, color: l.color }))
                  : (mergedInboxMode ? mergedLabels! : labels).map(l => ({ id: l.id, name: l.text, color: l.color }))}
                selectedIds={filterLabelIds}
                onToggle={(id) => setFilterLabelIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]))}
                onShowAll={() => { setFilterLabelIds([]); setFilterDropdownOpen(false); }}
                onDone={() => setFilterDropdownOpen(false)}
                localLoadFailed={localLabels.length === 0 && localLabelsLoadFailed}
                onRetryLocal={reloadVisibleLocalLabels}
                zaloSyncing={syncingLabels}
                onSyncZalo={async () => {
                  if (syncingLabels) return;
                  setSyncingLabels(true);
                  try {
                    if (mergedInboxMode) {
                      for (const zaloId of mergedInboxAccounts) {
                        const accObj = useAccountStore.getState().accounts.find(a => a.zalo_id === zaloId);
                        if (!accObj || !channelSupports((accObj.channel || CHANNEL.ZALO) as Channel, 'supportsLabel')) continue;
                        const auth = buildZaloAuth(accObj);
                        const res = await zaloApi('getLabels', { auth });
                        if (res?.response?.labelData) setLabels(zaloId, res.response.labelData);
                      }
                      showNotification(tr('Đã cập nhật nhãn cho tất cả tài khoản'), 'success');
                    } else {
                      const acc = useAccountStore.getState().getActiveAccount();
                      if (!acc || !activeAccountId) return;
                      const auth = buildZaloAuth(acc, activeAccountId);
                      const res = await zaloApi('getLabels', { auth });
                      if (res?.response?.labelData) {
                        setLabels(activeAccountId, res.response.labelData);
                        setLabelsVersion(res.response.version || 0);
                        showNotification(tr('Đã cập nhật danh sách nhãn'), 'success');
                      }
                    }
                  } catch { showNotification(tr('Lỗi cập nhật nhãn'), 'error'); }
                  finally { setSyncingLabels(false); }
                }}
                onEditZalo={() => {
                  setFilterDropdownOpen(false);
                  if (mergedInboxMode) setEditLabelsPickerOpen(true);
                  else setEditLabelsZaloId(activeAccountId);
                }}
              />
          </Popover>
        </div>

        {/* Three-dot menu: Other (archived), Unreplied, date range, Marked messages, Auto, Channel */}
        <div className="flex-shrink-0 relative" ref={moreMenuRef}>
          <button
            onClick={() => {
              setFilterDropdownOpen(false);
              setMoreMenuOpen(p => !p);
            }}
            className={`h-10 px-3 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors ${(menuFilters.length > 0 || moreMenuOpen) ? 'bg-muted text-foreground' : ''}`}
            title={tr('Bộ lọc khác')}
          >
            <div className="relative">
              <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="12" cy="5" r="2"/>
                <circle cx="12" cy="12" r="2"/>
                <circle cx="12" cy="19" r="2"/>
              </svg>
              {(mergedInboxMode ? mergedOthersUnreadCount : othersUnreadCount) > 0 && filter !== 'others' && (
                <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-red-500 flex-shrink-0" />
              )}
            </div>
          </button>

          {/* z-50: the menu floats above the chat frame on the right, including the channel post comments (z-30 overlay) */}
          {moreMenuOpen && (
            <div ref={moreMenuMotionRef} className={cn('absolute top-full left-0 z-50 mt-1 min-w-[13.125rem] origin-top-left', FILTER_MENU_PANEL)}>
              {/* Other (archived) at the top: click again while viewing = back to the main list */}
              <button
                onClick={() => {
                  setFilter(prev => toggleMenuFilter(prev, 'others'));
                  setFilterLabelIds([]);
                  setMoreMenuOpen(false);
                }}
                title={filter === 'others' ? tr('Bấm để về danh sách chính') : undefined}
                className={cn(FILTER_MENU_ROW, filter === 'others' && FILTER_MENU_ROW_ON)}
              >
                <span><BoxIcon className="w-4 h-4" /></span>
                <span>{tr('Khác (lưu trữ)')}</span>
                {othersCount > 0 && <span className={FILTER_MENU_COUNT}>{othersCount}</span>}
                {filter === 'others' && <CheckIcon className={FILTER_MENU_CHECK} />}
                <div className="relative group pr-2">
                  <span className="w-4 h-4 rounded-full border border-border-strong text-muted-foreground hover:border-gray-300 hover:text-foreground/80 flex items-center justify-center text-xs cursor-default select-none transition-colors">
                    ?
                  </span>
                    <div className="absolute right-0 top-full mb-1 w-64 bg-popover border border-input rounded-lg shadow-xl p-3 text-13 text-foreground/80 leading-relaxed z-[60] hidden group-hover:block pointer-events-none">
                      <p>{trx('Nơi <0>lưu trữ</0> hội thoại không quan trọng: có tin mới vẫn nhận nhưng <1>không phát âm thanh</1>, <2>không hiện thông báo</2> và không tính vào số chưa đọc. Hội thoại Telegram đã lưu trữ (Archived) cũng nằm ở đây.', { 0: <span className="font-medium text-foreground" />, 1: <span className="text-yellow-400 font-medium" />, 2: <span className="text-yellow-400 font-medium" /> })}</p>
                    </div>
                </div>
              </button>

              {/* Unreplied: a 1:1 conversation whose latest real message is from the other person (both read and unread count) */}
              <button
                onClick={() => {
                  setFilter(prev => toggleMenuFilter(prev, 'unreplied'));
                  setFilterLabelIds([]);
                  setMoreMenuOpen(false);
                }}
                className={cn(FILTER_MENU_ROW, filter === 'unreplied' && FILTER_MENU_ROW_ON)}
                title={tr('Hội thoại 1:1 mà tin nhắn cuối là của khách — đã đọc hay chưa đều tính')}
              >
                <span><ChatIcon className="w-4 h-4" /></span>
                <span>{tr('Chưa trả lời')}</span>
                {filter === 'unreplied' && <CheckIcon className={FILTER_MENU_CHECK} />}
              </button>

              {/* By the date range of the last message: one item, opens the From / To boxes (used together with every other filter) */}
              <div className={cn('flex items-center rounded-lg', dateRange && FILTER_MENU_ROW_ON)}>
                <button
                  onClick={() => {
                    if (!customRangeOpen) {
                      const today = toDateInputValue(Date.now());
                      setCustomFrom(dateRange ? toDateInputValue(dateRange.fromTs) : today);
                      setCustomTo(dateRange ? toDateInputValue(dateRange.toTs) : today);
                    }
                    setCustomRangeOpen(open => !open);
                  }}
                  className={cn(FILTER_MENU_ROW, 'flex-1')}
                >
                  <span><CalendarIcon className="w-4 h-4" /></span>
                  <span className="truncate">{dateRange ? tr('Khoảng ngày: {{label}}', { label: dateRange.label }) : tr('Theo khoảng ngày…')}</span>
                  {dateRange && <CheckIcon className={FILTER_MENU_CHECK} />}
                </button>
                {dateRange && (
                  <button
                    type="button"
                    onClick={() => { setDateRange(null); setCustomRangeOpen(false); }}
                    title={tr('Bỏ lọc ngày')}
                    aria-label={tr('Bỏ lọc ngày')}
                    className="flex items-center self-stretch rounded-lg px-2 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <CloseIcon className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {customRangeOpen && (
                <div className="px-3 pb-2 pt-1 space-y-1.5">
                  <label className={cn('flex items-center gap-2', FILTER_MENU_CAPTION)}>
                    <span className="w-10 flex-shrink-0">{tr('Từ')}</span>
                    <DateInput controlSize="sm" value={customFrom} max={customTo || undefined} onChange={(e) => setCustomFrom(e.target.value)}
                      className="flex-1 min-w-0 px-2" />
                  </label>
                  <label className={cn('flex items-center gap-2', FILTER_MENU_CAPTION)}>
                    <span className="w-10 flex-shrink-0">{tr('Đến')}</span>
                    <DateInput controlSize="sm" value={customTo} min={customFrom || undefined} onChange={(e) => setCustomTo(e.target.value)}
                      className="flex-1 min-w-0 px-2" />
                  </label>
                  <div className="flex justify-end">
                    <Button
                      variant="link"
                      size="sm"
                      disabled={!customFrom && !customTo}
                      onClick={() => {
                        const range = customDateRange(customFrom, customTo);
                        if (!range) return;
                        setDateRange(range);
                        setCustomRangeOpen(false);
                        setMoreMenuOpen(false);
                      }}
                    >
                      {tr('Áp dụng')}
                    </Button>
                  </div>
                </div>
              )}

              {/* Has notes: conversations with a note saved in Deplao, optionally by when the notes were written */}
              <NotesFilterMenuItem value={notesFilter} onChange={setNotesFilter} onDone={() => setMoreMenuOpen(false)} />

              {/* Marked messages (like Zalo) */}
              <button
                onClick={() => { setStarredPanelOpen(true); setMoreMenuOpen(false); }}
                className={FILTER_MENU_ROW}
              >
                <span className="text-yellow-500"><StarIcon className="w-4 h-4" /></span>
                <span>{tr('Tin đánh dấu')}</span>
                {starredCount > 0 && <span className={FILTER_MENU_COUNT}>{starredCount}</span>}
              </button>

              {/* Auto */}
              <div className={FILTER_MENU_GROUP}>
                <div role="presentation" className={FILTER_MENU_TITLE}>{tr('Tự động')}</div>
                <button
                  onClick={() => { setAutoReadOpen(true); setMoreMenuOpen(false); }}
                  className={FILTER_MENU_ROW}
                >
                  <span><CheckCircleIcon className="w-4 h-4" /></span>
                  <span>{tr('Tự động đánh dấu đã đọc')}</span>
                  {autoReadProgress && <span className="ml-auto text-xs tabular-nums text-primary" title={tr('Đang chạy')}>{autoReadProgress}</span>}
                </button>
                <button
                  onClick={() => { setBulkRepliedOpen(true); setMoreMenuOpen(false); }}
                  className={FILTER_MENU_ROW}
                >
                  <span><ChatIcon className="w-4 h-4" /></span>
                  <span>{tr('Đánh dấu đã trả lời hàng loạt')}</span>
                </button>
              </div>

              {/* Channel filter submenu */}
              <div className={FILTER_MENU_GROUP}>
                <div role="presentation" className={FILTER_MENU_TITLE}>{tr('Kênh')}</div>
                {(['all', ...getAvailableChannels()] as Array<Channel | 'all'>).map(ch => (
                  <button
                    key={ch}
                    onClick={() => { setChannelFilter(ch as any); setMoreMenuOpen(false); }}
                    className={cn(FILTER_MENU_ROW, channelFilter === ch && FILTER_MENU_ROW_ON)}
                  >
                    <span>{ch === 'all' ? <GlobeIcon className="w-4 h-4" /> : <ChannelBadge channel={ch as Channel} size="sm" />}</span>
                    <span>{ch === 'all' ? tr('Tất cả kênh') : getChannelLabel(ch as Channel)}</span>
                    {channelFilter === ch && <CheckIcon className={FILTER_MENU_CHECK} />}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Viewing hidden conversations (exact PIN typed): only hidden conversations, click ✕ to hide them again */}
      {hiddenViewContacts && (
        <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-border text-11">
          <span className="inline-flex items-center gap-1 rounded-full bg-red-500/10 text-red-500 px-2 py-0.5" title={tr('Chỉ hiện hội thoại ẩn (đã nhập đúng mã PIN)')}>
            {trx('<0/>Hội thoại ẩn', { 0: <EyeOffIcon className="w-3 h-3" /> })}
            <button type="button" onClick={relockHiddenView} title={tr('Ẩn lại')} aria-label={tr('Ẩn lại hội thoại ẩn')} className="hover:opacity-70">
              <CloseIcon className="w-3 h-3" />
            </button>
          </span>
          <span className="ml-auto text-muted-foreground tabular-nums">{trx('{{v1}} hội thoại', { v1: hiddenViewContacts.length.toLocaleString(appLocale()) })}</span>
        </div>
      )}

      {/* Filters on from the ⋮ menu: Other / Unreplied / date range / channel; click ✕ to remove each one, "Tất cả" (All) removes all */}
      {!hiddenViewContacts && menuFilters.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 py-1.5 border-b border-border text-11">
          {filter === 'others' && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 text-primary px-2 py-0.5" title={tr('Đang xem hội thoại đã lưu trữ')}>
              {trx('<0/>Khác (lưu trữ)', { 0: <BoxIcon className="w-3 h-3" /> })}
              <button type="button" onClick={() => setFilter('all')} title={tr('Về danh sách chính')} aria-label={tr('Về danh sách chính')} className="hover:opacity-70">
                <CloseIcon className="w-3 h-3" />
              </button>
            </span>
          )}
          {filter === 'unreplied' && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 text-primary px-2 py-0.5">
              {tr('Chưa trả lời')}
              <button type="button" onClick={() => setFilter('all')} title={tr('Bỏ lọc')} aria-label={tr('Bỏ lọc Chưa trả lời')} className="hover:opacity-70">
                <CloseIcon className="w-3 h-3" />
              </button>
            </span>
          )}
          {dateRange && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 text-primary px-2 py-0.5">
              <CalendarIcon className="w-3 h-3" />
              {dateRange.label}
              <button type="button" onClick={() => setDateRange(null)} title={tr('Bỏ lọc ngày')} aria-label={tr('Bỏ lọc ngày')} className="hover:opacity-70">
                <CloseIcon className="w-3 h-3" />
              </button>
            </span>
          )}
          {notesFilter && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 text-primary px-2 py-0.5">
              <FileTextIcon className="w-3 h-3" />
              {notesFilterLabel(notesFilter)}
              <button type="button" onClick={() => setNotesFilter(null)} title={tr('Bỏ lọc ghi chú')} aria-label={tr('Bỏ lọc ghi chú')} className="hover:opacity-70">
                <CloseIcon className="w-3 h-3" />
              </button>
            </span>
          )}
          {channelFilter !== 'all' && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 text-primary px-2 py-0.5">
              <ChannelBadge channel={channelFilter as Channel} size="sm" />
              {getChannelLabel(channelFilter as Channel)}
              <button type="button" onClick={() => setChannelFilter('all')} title={tr('Bỏ lọc kênh')} aria-label={tr('Bỏ lọc kênh')} className="hover:opacity-70">
                <CloseIcon className="w-3 h-3" />
              </button>
            </span>
          )}
          <span className="ml-auto text-muted-foreground tabular-nums">
            {trx('{{v1}} hội thoại', { v1: (mergedInboxMode ? (filteredMerged?.length ?? 0) : filtered.length).toLocaleString(appLocale()) })}
          </span>
        </div>
      )}

      {/* Merged inbox: an account must be chosen to search for a phone number on Zalo */}
      {phoneSearchPendingPhone && !phoneSearching && !phoneResult && (
        <div className="border-b border-border bg-card px-3 py-2">
          <div className="flex items-start gap-2 mb-2">
            <p className="flex-1 min-w-0 text-xs text-yellow-400 flex items-center gap-1">
              <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
              {trx('Chọn tài khoản để tìm <0>{{phoneSearchPendingPhone}}</0>:', { 0: <span className="text-foreground font-medium" />, phoneSearchPendingPhone })}
            </p>
            {phoneSearchDismiss}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {mergedInboxAccounts.map(zaloId => {
              const acc = allAccountsList.find(a => a.zalo_id === zaloId);
              if (!acc) return null;
              return (
                <button
                  key={zaloId}
                  onClick={async () => {
                    setPhoneSearchPendingPhone(null);
                    await doPhoneSearch(acc, phoneSearchPendingPhone!);
                  }}
                  className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-muted hover:bg-accent text-xs text-foreground transition-colors press"
                >
                  {acc.avatar_url
                    ? <img src={acc.avatar_url} alt="" className="w-5 h-5 rounded-full object-cover flex-shrink-0" />
                    : <div className="w-5 h-5 rounded-full bg-blue-600 flex items-center justify-center text-white text-9 font-bold flex-shrink-0">{(acc.full_name || zaloId).charAt(0).toUpperCase()}</div>
                  }
                  <span className="truncate max-w-20">{acc.full_name || acc.phone || zaloId}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Phone search result */}
      {(phoneSearching || phoneResult) && (
        <div className="border-b border-border bg-card px-3 py-2">
          {phoneSearching ? (
            <div className="flex items-center gap-2">
              <p className="flex-1 text-xs text-muted-foreground">{tr('Đang tìm...')}</p>
              {phoneSearchDismiss}
            </div>
          ) : phoneResult ? (
            phoneResult._notFound ? (
              <div className="flex items-center gap-2">
                <p className="flex-1 min-w-0 text-xs text-muted-foreground">{tr('Không tìm thấy người dùng với số này hoặc người dùng đã chặn tìm kiếm với người lạ')}</p>
                {phoneSearchDismiss}
              </div>
            ) : (
            <div className="flex items-center gap-2">
              {phoneResult.avatar ? <img src={toLocalMediaUrl(phoneResult.avatar)} alt="" className="w-9 h-9 rounded-full object-cover flex-shrink-0" />
                : <PeerInitials id={phoneResult.uid} name={phoneResult.display_name || phoneResult.zalo_name} fallback="U" className="w-9 h-9 text-xs" />}
              <div className="flex-1 min-w-0">
                <p className="text-sm text-foreground truncate">{phoneResult.display_name || phoneResult.zalo_name}</p>
                {phoneResult.isBlocked === 1 ? <p className="text-xs text-red-400">{trx('<0/> Đã chặn', { 0: <CloseIcon className="w-4 h-4 inline" /> })}</p>
                  : phoneResult.isFr === 1 ? <p className="text-xs text-green-400">{tr('✓ Bạn bè')}</p>
                  : phoneResult._sentRequest ? <p className="text-xs text-yellow-400">{tr('✓ Đã gửi lời mời')}</p>
                  : <p className="text-xs text-muted-foreground">{tr('Chưa kết bạn')}</p>}
              </div>
              <div className="flex gap-1 flex-shrink-0">
                {phoneResult.isBlocked !== 1 && phoneResult.isFr !== 1 && !phoneResult._sentRequest && (
                  <button
                    onClick={() => setAddFriendModal({ userId: phoneResult.uid, displayName: phoneResult.display_name || phoneResult.zalo_name || phoneResult.uid, avatar: phoneResult.avatar || '' })}
                    className="bg-blue-600 hover:bg-blue-700 text-white text-xs px-2 py-1 rounded-lg press">
                    {tr('+ Kết bạn')}
                  </button>
                )}
                <button onClick={() => handleOpenPhoneResult(phoneResult)} className="bg-muted hover:bg-accent text-foreground text-xs px-2 py-1 rounded-lg press-sm"><ChatIcon className="w-4 h-4" /></button>
                {phoneSearchDismiss}
              </div>
            </div>
            )
          ) : null}
        </div>
      )}

      {/* Contact list */}
      <div className="flex-1 overflow-y-auto relative" ref={setListContainer} onScroll={handleListScroll}>
        {/* Merged inbox: 1 shared My Documents row, click to pick an account (MyDocumentsPanel) */}
        {showMyDocsRow && (() => {
          const latestEntry = myDocsSummary.latest ? myDocsEntries.find(entry => entry.contact === myDocsSummary.latest) : undefined;
          const latestTime = Number(myDocsSummary.latest?.last_message_time) || 0;
          return (
            <div
              className={`group/conv relative w-full flex items-center gap-3 px-3 py-2.5 hover:bg-muted transition-colors cursor-pointer max-h-20 min-h-20 ${myDocsActiveEntry ? 'bg-selected hover:bg-selected' : ''}`}
              onClick={() => { setMyDocsPanelOpen(true); setFilterDropdownOpen(false); }}>
              <div className="relative flex-shrink-0"><MyDocumentsIcon /></div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-1">
                  <span className={`text-sm text-foreground truncate flex items-center gap-1 ${myDocsSummary.unread > 0 ? 'font-semibold' : 'font-medium'}`}>
                    <MyDocumentsStar />
                    <span className="truncate">{MY_DOCUMENTS_NAME}</span>
                  </span>
                  {latestTime > 0 && <span className="flex-shrink-0 text-xs text-muted-foreground whitespace-nowrap">{formatTime(latestTime)}</span>}
                </div>
                <div className="flex items-center justify-between gap-1 mt-1">
                  <span className="text-sm text-muted-foreground truncate">
                    {latestEntry
                      ? <><span className="text-foreground/80">{latestEntry.account.full_name || latestEntry.account.zalo_id}: </span><PreviewText text={formatLastMessage(myDocsSummary.latest?.last_message)} /></>
                      : tr('{{count}} tài khoản', { count: myDocsEntries.length })}
                  </span>
                  {myDocsSummary.unread > 0 && (
                    <span className="flex-shrink-0 bg-primary text-primary-foreground text-10 font-medium leading-none tabular-nums rounded-full h-[1.125rem] min-w-[1.125rem] px-1.5 inline-flex items-center justify-center">
                      {myDocsSummary.unread > 99 ? '99+' : myDocsSummary.unread}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
        {initialLoading && activeAccountId && accountContacts.length === 0 ? (
          <PageLoading variant="skeleton" skeletonVariant="table" />
        ) : listItems.length === 0 && showMyDocsRow ? null : listItems.length === 0 ? (
          useChatStore.getState().conversationsLoading[activeAccountId || ''] ? (
            <div className="flex flex-col items-center justify-center h-full text-muted-foreground text-sm gap-2">
              <span className="w-5 h-5 border-2 border-border-strong border-t-transparent rounded-full animate-spin" />
              <p>{tr('Đang tải hội thoại...')}</p>
            </div>
          ) : !mergedInboxMode && paging.failures > 0 && accountContacts.length === 0 ? (
            // A load error (BOSS connection lost…) ≠ "không có hội thoại" (no conversations): retries itself with backoff / on reconnect
            <EmptyState
              compact
              className="h-full"
              title={tr('Không tải được hội thoại')}
              description={tr('Danh sách sẽ tự tải lại khi kết nối ổn định.')}
              action={<Button variant="outline" size="sm" onClick={retryConversationLoad}>{tr('Thử lại')}</Button>}
            />
          ) : (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground text-sm"><p>{tr('Không có hội thoại')}</p></div>
          )
        ) : listItems.slice(0, displayCount).map((contact, index) => {
          const threadType = contact.contact_type === 'group' ? 1 : 0;
          const membershipNotice = getTelegramMembershipNotice(contact);
          const startsNonMemberSection = !hiddenViewContacts && index === nonMemberSectionIndex;
          const contactZaloId = contact.owner_zalo_id || activeAccountId || '';
          const isPinned = pinnedThreads.has(contact.contact_id);
          const isLocalPinned = localPinnedThreads.has(contact.contact_id);
          const isMuted = contactZaloId ? isMutedFn(contactZaloId, contact.contact_id) : false;
          const isGroupC = contact.contact_type === 'group';
          const labelCId = isGroupC ? `g${contact.contact_id}` : contact.contact_id;
          // The row only uses the first label (in the account's label order) → look it up in the prebuilt index
          const labelIndex = firstZaloLabelIndex.get(contactZaloId);
          const labelByGroupId = labelIndex?.get(labelCId);
          const labelByContactId = labelIndex?.get(contact.contact_id);
          const firstLabelEntry = labelByGroupId && labelByContactId
            ? (labelByGroupId.order <= labelByContactId.order ? labelByGroupId : labelByContactId)
            : (labelByGroupId || labelByContactId);
          const contactLabels: LabelData[] = firstLabelEntry ? [firstLabelEntry.label] : [];
          // Local labels for this thread
          const threadLocalLabelIds = (localLabelThreadMapByAccount[contactZaloId] || {})[contact.contact_id] || [];
          const threadLocalLabelsArr = threadLocalLabelIds
            .map(lid => (localLabelsByAccount[contactZaloId] || []).find(l => l.id === lid))
            .filter(Boolean) as LocalLabelData[];
          // Owner account badge (only in merged-inbox mode)
          const ownerAcc = mergedInboxMode ? allAccountsList.find(a => a.zalo_id === contact.owner_zalo_id) : null;
          const contactAccount = accountOf(contactZaloId);
          // My Documents always pinned at the top, like Zalo (the merged inbox without an account filter: a shared row, not drawn here)
          const isMyDocs = isMyDocumentsContact(contact, contactAccount);
          return (
            <React.Fragment key={`${contact.owner_zalo_id}_${contact.contact_id}`}>
            {startsNonMemberSection && (
              <div
                className="px-3 pt-3 pb-1 text-11 font-semibold uppercase tracking-wide text-subtle-foreground"
                title={tr('Telegram không gửi tin nhắn của nhóm/kênh bạn không còn tham gia')}
              >
                {tr('Không còn là thành viên · không đồng bộ realtime')}
              </div>
            )}
            {/* content-visibility: rows scrolled out of view skip style / layout / paint (80 px placeholder = the row height;
                `auto` keeps a row's last real height). Safe here because the row menu and label picker render outside the rows. */}
            <div
              className={`group/conv pv-reveal relative w-full flex items-center gap-3 px-3 py-2.5 hover:bg-muted transition-colors cursor-pointer [content-visibility:auto] [contain-intrinsic-size:auto_5rem] ${threadLocalLabelsArr.length > 0 ? 'min-h-[4.5rem]' : 'max-h-20 min-h-20'} ${activeThreadId === contact.contact_id && activeAccountId === contact.owner_zalo_id ? 'bg-selected hover:bg-selected' : ''}`}
              onClick={() => { if (mergedInboxMode) { handleMergedClick(contact); } else { handleSelect(contact.contact_id, threadType, contact.owner_zalo_id || activeAccountId); setFilterDropdownOpen(false); } }}
              onContextMenu={(e) => {
                // Right-click opens the row menu, like the ⋯ button
                e.preventDefault();
                setCtxMenu({ contactId: contact.contact_id, zaloId: contactZaloId, x: e.clientX, y: e.clientY });
                setLabelPickerId(null); setMuteSubmenuId(null);
              }}>
              <div className="pv-avatar relative flex-shrink-0">
                {isMyDocs && showsMyDocumentsIcon(contactAccount, contact.avatar_url, failedAvatars.has(contact.contact_id)) ? (
                  <MyDocumentsIcon />
                ) : threadType === 1 ? (
                  <ConversationGroupAvatar
                    accountId={contactZaloId}
                    groupId={contact.contact_id}
                    avatarUrl={contact.avatar_url}
                    name={contact.alias || contact.display_name}
                    observer={groupAvatarObserver}
                    channel={contact.channel || contactAccount?.channel}
                  />
                ) : contact.avatar_url && !failedAvatars.has(contact.contact_id) ? (
                  <img src={toLocalMediaUrl(contact.avatar_url)} alt="" loading="lazy" decoding="async" className="w-10 h-10 rounded-full object-cover"
                    onError={() => {
                      setFailedAvatars(prev => new Set(prev).add(contact.contact_id));
                      // Retry the avatar for both Zalo + Facebook
                      const ownerId = contact.owner_zalo_id || activeAccountId;
                      if (ownerId) {
                        import('@/lib/contacts/avatarRetry').then(({ handleAvatarError }) =>
                          handleAvatarError({ ownerId, contactId: contact.contact_id, channel: contact.channel || CHANNEL.ZALO })
                        ).then(newUrl => {
                          if (newUrl) {
                            updateContact(ownerId, { contact_id: contact.contact_id, avatar_url: newUrl });
                            setFailedAvatars(prev => { const next = new Set(prev); next.delete(contact.contact_id); return next; });
                          }
                        }).catch(() => {});
                      }
                    }} />
                ) : !contact.avatar_url && !isMyDocs && isTelegramUser(contact.channel || contactAccount?.channel) ? (
                  // A new Telegram account has no avatars yet: the row asks for its photo when it comes into view
                  <TelegramAvatarSlot accountId={contactZaloId} userId={contact.contact_id} observer={groupAvatarObserver}>
                    <PeerInitials id={contact.contact_id} name={contact.alias || contact.display_name} className="w-10 h-10 text-sm" />
                  </TelegramAvatarSlot>
                ) : (
                  <PeerInitials id={contact.contact_id} name={contact.alias || contact.display_name} className="w-10 h-10 text-sm" />
                )}
                {/* Zalo friends who are online (merged inbox: top-right corner; the bottom corner is the account badge); temporarily off: see ZALO_FRIEND_ONLINES_ENABLED */}
                {ZALO_FRIEND_ONLINES_ENABLED && threadType === 0 && !isMyDocs && isZalo(contact.channel || contactAccount?.channel) && (
                  <ZaloOnlineDot accountId={contactZaloId} userId={contact.contact_id}
                    className={mergedInboxMode ? '-top-0.5 -right-0.5' : 'bottom-0 right-0'} />
                )}
                {/* Account badge: only shown in merged-inbox mode */}
                {mergedInboxMode && ownerAcc && (
                  <div className="absolute -bottom-1.5 -right-1.5 w-5 h-5 rounded-full border border-border overflow-hidden z-10 flex-shrink-0" title={ownerAcc.full_name || ownerAcc.zalo_id}>
                    {ownerAcc.avatar_url
                      ? <img src={ownerAcc.avatar_url} alt="" className="w-full h-full object-cover" />
                      : <div className="w-full h-full bg-purple-600 flex items-center justify-center text-white text-6 font-bold">{(ownerAcc.full_name || ownerAcc.zalo_id).charAt(0).toUpperCase()}</div>
                    }
                  </div>
                )}
                {/* Channel badge overlay: shown in merged-inbox mode */}
                {mergedInboxMode && (
                  <div className="absolute top-1 left-1 z-10">
                    <ChannelBadgeOverlay channel={(contact.channel || CHANNEL.ZALO) as Channel} size="sm" />
                  </div>
                )}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-sm font-medium text-foreground truncate flex items-center gap-1">
                    {isMyDocs
                      ? <MyDocumentsStar />
                      : <ConversationPinMarks channel={contact.channel || contactAccount?.channel} platformPinned={isPinned} localPinned={isLocalPinned} />}
                    <span className="pv-name truncate">{isMyDocs ? myDocumentsTitle(contact, contactAccount) : (contact.alias || contact.display_name || contact.contact_id)}</span>
                    {membershipNotice && (
                      <span
                        className="flex-shrink-0 rounded px-1.5 py-0.5 text-10 font-medium leading-none bg-amber-500/15 text-amber-400"
                        title={membershipNotice.description}
                      >
                        {membershipNotice.label}
                      </span>
                    )}
                  </span>
                  {/* Fixed-width slot: always reserve space to prevent layout shift on hover */}
                  <div className="flex-shrink-0 w-14 flex items-center justify-end gap-1">
                    {/* On hover: the ⋯ button replaces the time (CSS group-hover: a hover state would re-render the whole list on every mouse move) */}
                    {/* 2rem × 1.75rem hit area; the negative margin keeps the line 1rem tall, so the row does not move on hover */}
                    <button onClick={(e) => { e.stopPropagation(); setCtxMenu({ contactId: contact.contact_id, zaloId: contactZaloId, x: e.clientX, y: e.clientY }); setLabelPickerId(null); }}
                      title={tr('Tuỳ chọn')} aria-label={tr('Tuỳ chọn')}
                      className="hidden group-hover/conv:flex w-8 h-7 -my-1.5 items-center justify-center rounded-md hover:bg-accent text-muted-foreground hover:text-foreground press-sm">
                      {/* Horizontal 3-dot (⋯) */}
                      <svg width="1.125rem" height="1.125rem" viewBox="0 0 24 24" fill="currentColor">
                        <circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>
                      </svg>
                    </button>
                    {contact.last_message_time ? (
                      <span className="text-xs text-muted-foreground whitespace-nowrap group-hover/conv:hidden">{formatTime(contact.last_message_time)}</span>
                    ) : null}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-1 mt-1">
                  <span className="text-sm text-muted-foreground truncate flex items-center gap-1">
                    {/* Zalo label icon before lastMessage */}
                    {contactLabels.length > 0 && (
                      <span
                        className="inline-flex items-center justify-center w-4 h-4 rounded flex-shrink-0"
                        style={{ backgroundColor: contactLabels[0].color || '#3b82f6' }}
                        title={contactLabels[0].text}
                      >
                        <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="white" stroke="none"><path d="M20.59 13.41l-7.17 7.17a2 2 0 01-2.83 0L2 12V2h10l8.59 8.59a2 2 0 010 2.82z"/><circle cx="7" cy="7" r="1.5"/></svg>
                      </span>
                    )}
                    <span className="pv-preview truncate">
                      {(() => {
                        const draftKey = `${contactZaloId}_${contact.contact_id}`;
                        const draftText = contact.contact_id !== activeThreadId ? drafts[draftKey] : undefined;
                        if (draftText) {
                          return <><span className="text-red-400">{tr('Chưa gửi:')} </span><span className="text-muted-foreground">{draftText}</span></>;
                        }
                        const preview = listPreview(contact.last_message, contact.channel);
                        if (preview) return <PreviewText text={preview} />;
                        return contact.phone ? `${contact.phone}` : '';
                      })()}
                    </span>
                  </span>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    {isMuted && <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-muted-foreground"><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>}
                    {contact.has_main_app === 1 && isTelegramUser(contact.channel) && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          // The bot's main app, opened inside the app like Telegram (lib/chat/telegram/telegramMiniApp)
                          openTelegramMiniApp({
                            accountId: contact.owner_zalo_id, botId: contact.contact_id, peerId: contact.contact_id, kind: 'main',
                            botName: contact.alias || contact.display_name || undefined,
                          });
                        }}
                        // A filled pill like Telegram's chat list, same green as the composer's main app button
                        className="text-xs font-semibold leading-none px-2.5 py-1 rounded-full bg-green-600 hover:bg-green-500 text-white-important transition-colors"
                      >
                        {tr('Open')}
                      </button>
                    )}
                    {!membershipNotice && contact.has_mention === 1 && contact.unread_count > 0 && (
                      <span className="bg-cyan-600 text-white-important text-10 rounded-full w-4 h-4 flex items-center justify-center font-bold">@</span>
                    )}
                    {/* A left group's unread count is frozen from when the account was in it. */}
                    {!membershipNotice && contact.unread_count > 0
                      ? <span className="bg-primary text-primary-foreground text-10 font-medium leading-none tabular-nums rounded-full h-[1.125rem] min-w-[1.125rem] px-1.5 inline-flex items-center justify-center">{contact.unread_count > 99 ? '99+' : contact.unread_count}</span>
                      : contact.is_replied === 1
                        ? (
                          /* Double-checkmark icon for "đã trả lời" (replied) */
                          <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-blue-400"><polyline points="9 17 4 12 9 7"></polyline><path d="M20 18v-2a4 4 0 0 0-4-4H4"></path></svg>
                        )
                        : null
                    }
                  </div>
                </div>
                {/* Local labels: pill tags on conversation item */}
                {threadLocalLabelsArr.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 mt-1.5">
                    {threadLocalLabelsArr.map(label => (
                      <span key={label.id}
                        className="inline-flex items-center gap-0.5 px-2 py-1 rounded-full text-11 flex-shrink-0 max-w-40 leading-none"
                        style={{ backgroundColor: label.color || '#3b82f6', color: label.text_color || '#ffffff' }}
                        title={label.name}
                      >
                        <span className="truncate">{label.name}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
            </React.Fragment>
          );
        })}
        {/* The next page (or the first page once a few conversations are shown) failed to load: keep the list, show a compact message + retry */}
        {!mergedInboxMode && paging.failures > 0 && accountContacts.length > 0 && (
          <LoadFailedNotice
            text={paging.failedPage === 'more' ? tr('Không tải được thêm hội thoại') : tr('Không tải được hội thoại mới nhất')}
            onRetry={retryConversationLoad}
            busy={conversationLoadingMore}
          />
        )}
        {/* Sentinel element for infinite scroll */}
        {showConversationSentinel && (
          <div ref={sentinelRef} className="h-1 w-full" />
        )}
      </div>
      </>)} {/* end !searchPanelOpen */}

      {/* Inline label picker (click on label tag) */}
      {!searchPanelOpen && inlineLabelPicker && (
        <InlineLabelPickerPopup
          contactId={inlineLabelPicker.contactId}
          x={inlineLabelPicker.x}
          y={inlineLabelPicker.y}
          labels={allLabels[inlineLabelPicker.zaloId] || labels}
          onAssign={(labelId) => handleAssignLabel(inlineLabelPicker.contactId, labelId, inlineLabelPicker.zaloId)}
          onClose={() => setInlineLabelPicker(null)}
          onEditLabels={() => { setInlineLabelPicker(null); setEditLabelsZaloId(inlineLabelPicker.zaloId); }}
          onSync={async () => {
            const zId = inlineLabelPicker.zaloId;
            setSyncingLabels(true);
            try {
              const accObj = useAccountStore.getState().accounts.find(a => a.zalo_id === zId);
              if (!accObj) return;
              const auth = buildZaloAuth(accObj);
              const res = await zaloApi('getLabels', { auth });
              if (res?.response?.labelData) {
                setLabels(zId, res.response.labelData);
                setLabelsVersion(res.response.version || 0);
                showNotification(tr('Đã cập nhật nhãn'), 'success');
              }
            } catch { showNotification(tr('Lỗi cập nhật nhãn'), 'error'); }
            finally { setSyncingLabels(false); }
          }}
          syncingLabels={syncingLabels}
        />
      )}

      {/* Context menu */}
      {ctxMenuEl}

      {autoReadOpen && (
        <AutoMarkReadModal
          accountIds={autoReadAccountIds}
          scopeLabel={autoReadScopeLabel}
          onClose={() => setAutoReadOpen(false)}
        />
      )}
      {bulkRepliedOpen && (
        <BulkMarkRepliedModal
          accountIds={autoReadAccountIds}
          scopeLabel={autoReadScopeLabel}
          onClose={() => setBulkRepliedOpen(false)}
        />
      )}

      {/* Modals */}
      {inviteContactId && (
        <InviteToGroupModal
          contactId={inviteContactId}
          contactName={accountContacts.find(c => c.contact_id === inviteContactId)?.display_name}
          onClose={() => setInviteContactId(null)} />
      )}
      {editLabelsOpen && (
        <EditLabelsModal
          labels={labels}
          labelsVersion={labelsVersion}
          onClose={() => setEditLabelsOpen(false)}
          onSave={(newLabels, newVersion) => {
            setLabels(activeAccountId!, newLabels);
            setLabelsVersion(newVersion);
          }}
        />
      )}
      {editLabelsZaloId && (
        <EditLabelsModal
          labels={allLabels[editLabelsZaloId] || []}
          labelsVersion={labelsVersion}
          overrideZaloId={editLabelsZaloId}
          onClose={() => setEditLabelsZaloId(null)}
          onSave={(newLabels, newVersion) => {
            setLabels(editLabelsZaloId, newLabels);
            setLabelsVersion(newVersion);
          }}
        />
      )}
      {/* Account picker for editing labels in merged mode */}
      <Dialog open={editLabelsPickerOpen} onOpenChange={setEditLabelsPickerOpen} size="sm" className="w-72 max-w-[96vw]">
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">{tr('Chọn trang để chỉnh sửa nhãn')}</DialogTitle>
          <DialogClose />
        </DialogHeader>
        <DialogBody className="px-0 py-2">
              {mergedInboxAccounts.map(zaloId => {
                const acc = allAccountsList.find(a => a.zalo_id === zaloId);
                const accLabels = allLabels[zaloId] || [];
                return (
                  <button key={zaloId}
                    onClick={() => { setEditLabelsPickerOpen(false); setEditLabelsZaloId(zaloId); }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-muted text-left transition-colors"
                  >
                    {acc?.avatar_url
                      ? <img src={acc.avatar_url} alt="" className="w-8 h-8 rounded-full object-cover flex-shrink-0" />
                      : <div className="w-8 h-8 rounded-full bg-blue-600 flex items-center justify-center text-white text-xs font-bold flex-shrink-0">{(acc?.full_name || zaloId).charAt(0).toUpperCase()}</div>
                    }
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-foreground truncate">{acc?.full_name || zaloId}</p>
                      <p className="text-muted-foreground text-12">{acc?.phone || zaloId}</p>
                      <p className="text-xs text-muted-foreground">{trx('{{count}} nhãn', { count: accLabels.length })}</p>
                    </div>
                    <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-muted-foreground flex-shrink-0">
                      <polyline points="9 18 15 12 9 6"/>
                    </svg>
                  </button>
                );
              })}
        </DialogBody>
      </Dialog>

      {/* Add-friend compose modal */}
      {addFriendModal && (
        <AddFriendModal
          displayName={addFriendModal.displayName}
          avatar={addFriendModal.avatar}
          sending={sendingFriendReq}
          onConfirm={async (msg) => {
            const acc = useAccountStore.getState().getActiveAccount();
            if (!acc) return;
            // Only supported for Zalo
            if (isNonZalo(acc.channel)) {
              showNotification(tr('Tính năng chưa hỗ trợ cho kênh này'), 'warning');
              setAddFriendModal(null);
              return;
            }
            setSendingFriendReq(true);
            try {
              await ipc.zalo?.sendFriendRequest({
                auth: buildZaloAuth(acc),
                userId: addFriendModal.userId,
                msg,
              });
              setPhoneResult((p: any) => p?.uid === addFriendModal.userId ? { ...p, _sentRequest: true } : p);
              setAddFriendModal(null);
            } catch (err: any) {
              showNotification(tr('Gửi lời mời thất bại: {{v1}}', { v1: (err?.message || err) }), 'error');
            } finally {
              setSendingFriendReq(false);
            }
          }}
          onClose={() => !sendingFriendReq && setAddFriendModal(null)}
        />
      )}
    </div>
  );
}

function TabBtn({ label, active, onClick, badge, fullWidth }: { label: string; active: boolean; onClick: () => void; badge?: number; fullWidth?: boolean }) {
  return (
    <button onClick={onClick} className={`${fullWidth ? 'w-full' : 'flex-1'} h-10 flex items-center justify-center text-sm font-medium transition-colors whitespace-nowrap px-3 ${active ? 'text-blue-400 border-b-2 border-blue-400' : 'text-muted-foreground hover:text-foreground/80'}`}>
      {label}
      {badge !== undefined && badge > 0 && <span className="ml-1 bg-blue-600 text-white text-9 rounded-full px-1.5 min-w-4 text-center">{badge > 99 ? '99+' : badge}</span>}
    </button>
  );
}

function CtxItem({ icon, label, onClick, hasArrow, danger }: { icon: React.ReactNode; label: string; onClick: () => void; hasArrow?: boolean; danger?: boolean }) {
  return (
    <button onClick={onClick} className={`w-full flex items-center gap-2 px-3 py-2 text-sm text-left transition-colors ${danger ? 'text-red-400 hover:bg-red-900/30 hover:text-red-300' : 'text-foreground/80 hover:bg-muted hover:text-foreground'}`}>
      <span className="w-4 text-center flex-shrink-0 text-base">{icon}</span>
      <span className="flex-1">{label}</span>
      {hasArrow && <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="9 18 15 12 9 6"/></svg>}
    </button>
  );
}

/** My Documents image when Zalo has no folder image (Telegram always uses it): a cloud on a blue background. */
function MyDocumentsIcon() {
  return (
    <div className="w-10 h-10 rounded-full flex items-center justify-center bg-gradient-to-br from-sky-400 to-blue-600" style={{ color: '#fff' }} title={MY_DOCUMENTS_NAME}>
      <CloudIcon className="w-5 h-5" />
    </div>
  );
}

/** List preview of a conversation; Messenger formatting marks are dropped so the line reads clean (the bubble shows the formatting). */
function listPreview(msg: string | undefined, channel?: string | null): string {
  const text = formatLastMessage(msg);
  return isFacebook(channel) ? stripMessengerFormatting(text) : text;
}

function formatLastMessage(msg: string | undefined): string {
  if (!msg) return '';
  if (!msg.startsWith('{')) {
    // Handle legacy "text[Type]" format stored from old Zalo API responses
    // e.g. "0[Hình ảnh]" (empty text + image) or "Hello[Hình ảnh]" (text + image)
    const bracketMatch = msg.match(/^(.*?)\[([^\]]+)\]$/);
    if (bracketMatch) {
      const textPart = bracketMatch[1];
      const typePart = bracketMatch[2];
      // Return the text part if it's meaningful (not empty / "0" / "null")
      if (textPart && textPart !== '0' && textPart !== 'null' && textPart.trim()) return textPart;
      // Otherwise map type label to emoji label
      const typeMap: Record<string, string> = {
        'Hình ảnh': tr('🖼 Hình ảnh'),
        'Video': '🎥 Video',
        'Sticker': tr('🎭 Nhãn dán'),
        'GIF': '🎬 GIF',
        'File': 'File: ',
        'Giọng nói': tr('🎙 Tin nhắn thoại'),
        'Âm thanh': tr('🎙 Tin nhắn thoại'),
      };
      return typeMap[typePart] ?? `[${typePart}]`;
    }
    return msg;
  }
  try {
    const p = JSON.parse(msg);
    const mt = (p?.msgType || '').toLowerCase();
    // chat.recommended with a call action (recommened.calltime / recommened.misscall)
    const action = String(p?.action || '');
    if (action === 'recommened.misscall') return tr('📵 Cuộc gọi nhỡ');
    if (action === 'recommened.calltime') {
      const params = (() => { try { const pr = p?.params; return typeof pr === 'string' ? JSON.parse(pr) : (pr || {}); } catch { return {}; } })();
      const secs = params.duration || 0;
      if (secs > 0) {
        const m = Math.floor(secs / 60), s = secs % 60;
        return tr('Cuộc gọi ({{v1}}{{s}}s)', { v1: m > 0 ? `${m}p ` : '', s });
      }
      return tr('📞 Cuộc gọi');
    }
    // Handle chat.recommended messages
    if (action.startsWith('recommened.') || action.startsWith('chat.recommended')) {
      const params = (() => { try { const pr = p?.params; return typeof pr === 'string' ? JSON.parse(pr) : (pr || {}); } catch { return {}; } })();

      // Link preview (recommened.link) - show media title prominently
      if (action === 'recommened.link') {
        const mediaTitle = params.mediaTitle || params.src || '';
        // Only show title, not description (matching Zalo's conversation list style)
        if (mediaTitle) {
          return mediaTitle;
        }
        // Fallback to URL hostname if no title
        const href = p?.href || p?.title || '';
        if (href && href.includes('://')) {
          try {
            const url = new URL(href);
            return `Link: ${url.hostname}`;
          } catch { }
        }
        return 'Link: ';
      }

      // Other recommended messages (text suggestions, etc.)
      const textContent = params.content || params.message || params.text || p?.content || p?.msg;
      if (textContent && typeof textContent === 'string' && textContent.trim()) {
        return textContent;
      }
      return tr('[Tin nhắn gợi ý]');
    }
    // Call messages (legacy format)
    if (mt.includes('call') || p?.call_id || p?.callId || p?.callType !== undefined) {
      if (p?.missed || p?.status === 2) return tr('📵 Cuộc gọi nhỡ');
      const secs = p?.duration || p?.call_duration;
      if (secs) {
        const m = Math.floor(secs / 60), s = secs % 60;
        return tr('Cuộc gọi ({{v1}}{{s}}s)', { v1: m > 0 ? `${m}p ` : '', s });
      }
      return tr('📞 Cuộc gọi');
    }
    // Voice / audio messages
    if (mt.includes('voice') || mt.includes('audio')) {
      const secs = p?.duration || 0;
      return tr('🎙 Tin nhắn thoại{{v1}}', { v1: secs ? ` (${secs}s)` : '' });
    }
    // Sticker
    if (mt.includes('sticker') || p?.sticker_id || p?.stickerId) {
      return tr('🎭 Nhãn dán');
    }
    // GIF
    if (mt.includes('gif')) {
      return '🎬 GIF';
    }
    // Video
    if (mt.includes('video')) {
      return '🎥 Video';
    }
    // File with title - only when msgType is file OR content has file-specific fields
    if (mt.includes('file') || mt === 'share.file') return p?.title ? `File: ${p.title}` : 'File: ';
    // Location
    if (mt === 'chat.location.new') {
      const desc = p?.description || '';
      return desc ? `📍 ${desc}` : tr('📍 [Vị trí]');
    }
    // Parse params for further checks
    const par = (() => { try { return typeof p?.params === 'string' ? JSON.parse(p.params) : (p?.params || {}); } catch { return {}; } })();
    // File heuristic: title + file-specific fields
    if (p?.title && (par?.fileSize || par?.fileExt || par?.fileUrl || p?.normalUrl || p?.fileUrl)) return `File: ${p.title}`;
    // Image (by URL fields) - but prefer text content if the message has both
    if (p?.href || par?.hd || par?.rawUrl || p?.thumb) {
      const textContent = (typeof p?.content === 'string' ? p.content : null) || (typeof p?.msg === 'string' ? p.msg : null);
      if (textContent && textContent.trim() && textContent !== '0' && textContent !== 'null') return textContent;
      return tr('🖼 Hình ảnh');
    }
    // title without file markers → plain text (reminder, link preview, etc.)
    if (p?.title && typeof p.title === 'string') return p.title;
    // Wrapped text
    if (p?.content && typeof p.content === 'string') return p.content;
    if (p?.msg && typeof p.msg === 'string') return p.msg;
    return tr('[Đính kèm]');
  } catch {}
  return msg;
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  // Cached formatters: every row formats its time on every render of the list
  if (days === 0) return dateTimeFormat(LIST_TIME).format(date);
  if (days === 1) return tr('Hôm qua');
  if (days < 7) return tr('{{days}} ngày', { days });
  return dateTimeFormat(LIST_DAY_MONTH).format(date);
}
const LIST_TIME: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
const LIST_DAY_MONTH: Intl.DateTimeFormatOptions = { day: '2-digit', month: '2-digit' };


// ─── InlineLabelPickerPopup ───────────────────────────────────────────────────
function InlineLabelPickerPopup({ contactId, x, y, labels, onAssign, onClose, onEditLabels, onSync, syncingLabels }: {
  contactId: string;
  x: number;
  y: number;
  labels: LabelData[];
  onAssign: (labelId: number) => void;
  onClose: () => void;
  onEditLabels?: () => void;
  onSync?: () => void;
  syncingLabels?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const keyHandler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handler);
      document.addEventListener('keydown', keyHandler);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('keydown', keyHandler);
    };
  }, [onClose]);

  // Determine if contact is a group by looking at label conversations prefixed with 'g'
  const isGroup = labels.some(l =>
    l.conversations.includes(`g${contactId}`) && !l.conversations.includes(contactId)
  ) || labels.some(l => l.conversations.includes(`g${contactId}`));

  const top = Math.min(y + scalePx(4), window.innerHeight - (labels.length * scalePx(36) + scalePx(80)));
  const left = Math.min(x, window.innerWidth - scalePx(200));

  return (
    <div
      ref={ref}
      className="fixed z-[200] bg-card border border-border rounded-xl shadow-2xl min-w-[11.5625rem]"
      style={{ top: Math.max(8, top), left: Math.max(8, left) }}
    >
      <p className="text-11 text-muted-foreground px-3 pt-1.5 pb-1 font-medium uppercase tracking-wide">{tr('Nhãn')}</p>
      <LabelPicker
        labels={labels}
        activeThreadId={contactId}
        isGroup={isGroup}
        onToggleLabel={(label) => onAssign(label.id)}
        onEditLabels={onEditLabels}
        onSync={onSync}
        syncingLabels={syncingLabels}
      />
    </div>
  );
}

// ─── EditLabelsModal is now exported from LabelPicker.tsx ────────────────────
