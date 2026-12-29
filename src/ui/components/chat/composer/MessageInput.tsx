import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { pickGalleryThumb } from '@/lib/chat/media/mediaGallery';
import { isVideoType } from '@/lib/chat/messages/messageTypeUtils';
import { QuoteVideoMark } from '../messages/QuoteVideoMark';
import {
  focusComposerSoon, noteComposerPress, overlayOpen, rememberComposerBlur, returnComposerFocusAfterClick,
} from '@/lib/chat/composer/composerFocus';
import {useChatStore, type MessageItem} from '@/store/chat/chatStore';
import { useChatDisplayStore } from '@/store/chat/chatDisplayStore';
import { forgetReplyDraft, getReplyDraft, leaveReplyDraft, replyDraftKey } from '@/lib/chat/composer/replyDrafts';
import {
  appendComposerDraftImages, cleanDraftText, clearComposerDraft, composerDraftKey,
  getComposerDraft, leaveComposerDraft, prependComposerDraftImages, resolveTextToSave,
  type DraftFormatRange, type DraftMention,
} from '@/lib/chat/composer/composerDrafts';
import { isMovedThread } from '@/lib/chat/conversations/movedThreadIds';
import { EXTERNAL_DRAFT_EVENT, externalDraftTextForBox, type ExternalDraftDetail } from '@/lib/chat/composer/externalDraft';
import { isConversationTab } from '@/lib/chat/composer/conversationTab';
import { openConversation } from '@/lib/chat/conversations/openConversation';
import { fetchDroppedImages, isImageFile, readDropPayload, type DropPayload } from '@/lib/chat/media/dropFiles';
import ClipboardImageStrip, { type ClipboardImage } from './ClipboardImageStrip';
import ReplyingFromBar from './ReplyingFromBar';
import { useConversationNoteCount } from '@/hooks/chat/useConversationNoteCount';
import Logger from '../../../../utils/Logger';
import { useShallow } from 'zustand/react/shallow';
import {useAccountStore} from '@/store/accounts/accountStore';
import {useAppStore} from '@/store/app/appStore';
import {useEmployeeStore} from '@/store/employee/employeeStore';
import ipc, { buildZaloAuth } from '@/lib/ipc'
import { openTelegramMiniApp } from '@/lib/chat/telegram/telegramMiniApp';
import DataAccessor, { isReadFailure, readFailureMessage } from '@/lib/data/DataAccessor';
import { useEmployeeResync } from '@/hooks/accounts/useEmployeeResync';
import { useMentionMembers } from '@/hooks/chat/useMentionMembers';
import { botListKey, useBotCommandStore, type BotCommandItem } from '@/store/telegram/botCommandStore';
import { botCommandKeyAction, suggestBotCommands, typedBotCommand } from '@/lib/chat/telegram/botCommandSuggest';
import { listKeyAction, matchQuickMessages } from '@/lib/chat/composer/composerLists';
import { useAiReplySuggestions } from '@/hooks/chat/useAiReplySuggestions';
import { aiSuggestKindOf } from '@/lib/chat/composer/aiReplySuggestions';
import {
  EMPTY_THREAD_LOCAL_LABELS, nextThreadLocalLabels, sortActiveLocalLabels, threadLabelsKey, toLabelIdSet,
  type ThreadLocalLabelsState,
} from '@/lib/chat/chatLoadFailures';
import { relayEventAccount, THREAD_LABELS_CHANGED_EVENT, threadLabelsEventTouches } from '@/lib/chat/realtime/relayUiEvents';
import { messageQueue, generateTempId, extractMsgIdFromResponse } from '@/lib/chat/send/MessageQueue';
import { sendTextNow } from '@/lib/chat/send/sendTextNow';
import { Spinner } from '@/components/common/PageLoading';
import AccountAssignmentPopup from './AccountAssignmentPopup';
import AiSuggestionMenu from './AiSuggestionMenu';
import {SendCardModal} from '../groups/GroupModals';
import {CreatePollDialog} from '../polls/CreatePollDialog';
import BankCardModal from './BankCardModal';
import ZaloCatalogPicker from '../zalo/catalog/ZaloCatalogPicker';
import LibraryPickerModal from './LibraryPickerModal';
import ZaloStickerStore from './ZaloStickerStore';
import ZaloGifPanel from './ZaloGifPanel';
import FacebookStickerPicker, { FACEBOOK_LIKE_STICKER_ID, type FacebookStickerItem } from './FacebookStickerPicker';
import { zaloGifAnimated, zaloGifSendUrls, zaloGifThumb, type ZaloGif } from '@/lib/chat/zalo/zaloGifs';
import { mergeStickerSuggestions, zaloApiStickerSuggestions, zaloKeywordStickerSuggestions } from '@/lib/chat/zalo/zaloStickers';
import {
  fetchQuickMessages,
  invalidateZaloQuickMessageCache,
  QuickMessage,
  QuickMessageDropdown,
  QuickMessageManagerPanel,
} from './QuickMessageManager';
import ReminderPanel from '../reminders/ReminderPanel';
import { matchesShortcut } from '../../common/inputs/KeyboardShortcutInput';
import { getCapability } from '../../../../configs/channels/channelConfig';
import { isNonZalo, isTelegramBot, isTelegramUser, isTelegram, isFacebook, isZalo, isWhatsApp, isInstagram, isFacebookPage, CHANNEL, isTelegramForumGeneral, resolveChannel } from '@/lib/channels/channelHelper';
import { isTelegramQuotePlaceholder, telegramQuoteMedia } from '@/lib/chat/messages/messageParser';
import { getTelegramMembershipNotice } from '@/lib/telegram/telegramMembership';
import * as channelIpc from '../../../lib/channels/channelIpc';
import { waIpc, isWaFailure } from '@/lib/whatsapp/waIpc';
import { igIpc } from '@/lib/instagram/igIpc';
import { igFailure } from '../instagram/igFailure';
import { IG_TEXT_LIMIT, IG_MAX_EDITS, IG_EDIT_WINDOW_MS, igEditBlockedReason, igTextCounter, isIgTextTooLong } from '../instagram/igMessageView';
import { fbpTextCounter } from '../facebookPage/fbpMessageView';
import { commentCounter, isFbpCommentThread } from '@/lib/facebookPage/fbpComments';
import { fbpThreadKey, useFbpPostStore } from '@/store/facebookPage/fbpPostStore';
import { editComment } from '../facebookPage/comments/fbpCommentActions';
import { commentRefusal, saveCommentPictures, sendComments, sendInPrivate } from '../facebookPage/comments/fbpComposer';
import { FbpCommentComposerBar } from '../facebookPage/comments/FbpCommentComposerBar';
import { FBP_MAX_TEXT } from '../../../../shared/facebookPage/ids';
import { canEditWaMessage, waReadOnlyReason, WA_EDIT_WINDOW_MS, WA_TEXT_LIMIT } from '../whatsapp/waMessageView';
import { buildWaTextPayload, isWaTextTooLong } from '../whatsapp/waComposerPayload';
import { getAdapter } from '@/lib/channels/adapters/registry';
import { extractVideoThumbViaCanvas } from '@/lib/chat/media/videoUtils';
import { EMOJI_CATEGORIES, QUICK_EMOJIS } from '@/lib/chat/messages/emojiUtils';
import { PluginComposerButtonIcon, pluginComposerButtonKey, usePluginComposerButtons } from '@/components/plugins/contributions/PluginComposerButtons';
import MoreToolsMenu, { type MoreMenuTool } from './toolbar/MoreToolsMenu';
import ComposerToolbarSettings, { type ToolbarSettingsTool } from './toolbar/ComposerToolbarSettings';
import {
  BankCardGlyph, builtinComposerToolLook, CatalogGlyph, ContactCardGlyph, FileGlyph, FormatGlyph, ImageGlyph, LabelGlyph,
  LabelOffGlyph, MicGlyph, MoreGlyph, QuickMessageGlyph, StickerGlyph, VideoGlyph,
} from './toolbar/composerTools';
import {
  defaultComposerToolbarLayout, isPinTool, pinToolId, pluginToolId, resolveComposerToolbarLayout, sameComposerToolbarLayout,
  visibleComposerTools,
} from '@/lib/chat/composer/composerToolbarLayout';
import { useComposerToolbarStore } from '@/store/chat/composerToolbarStore';
import { PIN_ICON_IDS, renderPinIcon } from '@/components/integration/pinIcons';
import { isShipCustomerOrdersPin, ShipOrdersPinCount } from '@/components/integration/nhanhship/customer/ShipOrdersCount';
import { TelegramMediaPicker, lastTelegramPickerTab } from '../telegram/stickers/TelegramMediaPicker';
import { sendTelegramStickerItem, type TelegramStickerItem } from '@/lib/chat/telegram/telegramStickerStore';
import { AlertIcon, AwardIcon, BellIcon, BookmarkIcon, BotIcon, ChartIcon, ChatIcon, CheckIcon, ClipboardListIcon, ClockIcon, CreditCardIcon, DollarIcon, EditIcon, FileTextIcon, FolderIcon, GiftIcon, GlobeIcon, ImageIcon, KeyIcon, LightbulbIcon, LightningIcon, LinkIcon, PackageIcon, PinIcon, PluginIcon, RefreshIcon, SearchIcon, SettingsIcon, ShoppingCartIcon, SmartphoneIcon, SmileIcon, SparklesIcon, StarIcon, StickerIcon, StoreIcon, TagIcon, TargetIcon, ThumbsUpIcon, TrashIcon, TrendingUpIcon, TruckIcon, UserIcon } from '@/components/common/icons';
import { PreviewText } from '@/components/chat/messages/PreviewText';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import { ComposerTargetContext } from './composerTarget';
import { tr } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { rem, scalePx } from '@/lib/app/uiScale';
import { Input, isInLayerAbove } from '@/components/ui';

const NO_BOT_COMMANDS: BotCommandItem[] = [];

/** How long a just-picked Zalo sticker waits for its details to be cached before it shows in the chat. */
const STICKER_CACHE_WAIT_MS = 300;

/** Quote (quote payload) → id of the replied message, sent into the Telegram forum topic / comment thread. */
function quotedMessageId(payload?: string | null): string | undefined {
  if (!payload) return undefined;
  try {
    const quote = JSON.parse(payload);
    const id = String(quote?.msgId ?? quote?.msg_id ?? '');
    return /^\d+$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

interface LocalLabel {
  id: number;
  name: string;
  color: string;
  text_color?: string;
  emoji?: string;
  sort_order?: number;
  shortcut?: string;
}

/** Contact card suggestion state, used when a phone number starting with 0xx is detected in the input */
interface ContactCardSuggestion {
  userId: string;
  displayName: string;
  avatarUrl: string;
  phone: string;
}

// extractVideoThumbViaCanvas: imported from @/lib/chat/media/videoUtils
// EMOJI_CATEGORIES, QUICK_EMOJIS: imported from @/lib/chat/messages/emojiUtils

export default function MessageInput() {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [joiningTelegramGroup, setJoiningTelegramGroup] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [showStickerPicker, setShowStickerPicker] = useState(false);
  const [showSendCard, setShowSendCard] = useState(false);
  const [showBankCard, setShowBankCard] = useState(false);
  const [showCatalog, setShowCatalog] = useState(false);
  const [showCreatePoll, setShowCreatePoll] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  // ⋯ menu: the side it opens toward (the wider side of the toolbar); toolbar settings (gear in the menu)
  const [moreAlign, setMoreAlign] = useState<'left' | 'right'>('right');
  const [showToolbarSettings, setShowToolbarSettings] = useState(false);
  const [showFormatBar, setShowFormatBar] = useState(false);
  // Library picker
  const [showLibraryPicker, setShowLibraryPicker] = useState(false);
  const [libraryPickerType, setLibraryPickerType] = useState<'image' | 'video' | 'file' | 'all'>('all');
  // Format ranges: each entry = { start, len, st }, following the zca-js Style[] format
  const [fmtRanges, setFmtRanges] = useState<Array<{ start: number; len: number; st: string }>>([]);
  // Active formats at the cursor (to highlight the toolbar buttons)
  const [activeFmts, setActiveFmts] = useState<Set<string>>(new Set());
  // Quick message states
  const [quickMessages, setQuickMessages] = useState<QuickMessage[]>([]);
  const [showQuickDropdown, setShowQuickDropdown] = useState(false);
  const [quickFilter, setQuickFilter] = useState('');
  const [quickSelectedIdx, setQuickSelectedIdx] = useState(0);
  const [quickTriggerPos, setQuickTriggerPos] = useState(-1);
  const [showQuickManager, setShowQuickManager] = useState(false);
  const [showReminderPopup, setShowReminderPopup] = useState(false);
  // Bot commands menu state
  const [showBotMenu, setShowBotMenu] = useState(false);
  const [botCmdSelectedIdx, setBotCmdSelectedIdx] = useState(0);
  const botMenuRef = useRef<HTMLDivElement>(null);
  // Voice recording states
  const [isRecording, setIsRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingCancelledRef = useRef(false);
  // @ mention states
  const [mentionSearch, setMentionSearch] = useState('');
  const [showMentionDropdown, setShowMentionDropdown] = useState(false);
  const [mentionTriggerPos, setMentionTriggerPos] = useState(-1);
  const [mentionSelectedIdx, setMentionSelectedIdx] = useState(0);
  const [mentions, setMentions] = useState<Array<{ uid: string; pos: number; len: number; text: string }>>([]);
  // Clipboard images state: {id, dataUrl, blob}[]
  const [clipboardImages, setClipboardImages] = useState<ClipboardImage[]>([]);
  // Latest draft fields in refs so thread/account switches and unmount never read stale closures or detached DOM as empty
  const latestTextRef = useRef('');
  latestTextRef.current = text;
  const latestImagesRef = useRef<ClipboardImage[]>([]);
  latestImagesRef.current = clipboardImages;
  const latestMentionsRef = useRef<DraftMention[]>([]);
  latestMentionsRef.current = mentions;
  const latestFmtRangesRef = useRef<DraftFormatRange[]>([]);
  latestFmtRangesRef.current = fmtRanges;
  // Drag-and-drop state
  const [isDragging, setIsDragging] = useState(false);
  const dragCounterRef = useRef(0);
  // Local labels (the account's list + the labels attached to the conversation). A failed read (employee mode: BOSS connection lost)
  // keep the current labels of the same account / conversation instead of going empty, and show a compact "Thử lại" (Retry) on the label row.
  const [localLabelState, setLocalLabelState] = useState<ThreadLocalLabelsState<LocalLabel>>(EMPTY_THREAD_LOCAL_LABELS);
  const localLabels = localLabelState.labels;
  const threadLocalLabelIds = localLabelState.threadLabelIds;
  const localLabelsFailed = localLabelState.failed;
  const localLabelOwnerRef = useRef('');
  const [togglingLocalLabelId, setTogglingLocalLabelId] = useState<number | null>(null);
  // Pinned shortcut: id of shortcut whose icon edit picker is open
  const [pinnedEditIconId, setPinnedEditIconId] = useState<string | null>(null);
  // Pinned shortcut: id of shortcut whose right-click context menu is open
  const [pinnedCtxMenu, setPinnedCtxMenu] = useState<string | null>(null);
  // AI suggestions dropdown menu
  const [showAiMenu, setShowAiMenu] = useState(false);
  const [showAiAssignmentPopup, setShowAiAssignmentPopup] = useState(false);
  // Inline sticker suggestions (above input area)
  const [inlineStickerSuggestions, setInlineStickerSuggestions] = useState<any[]>([]);
  const inlineStickerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Keyboard shortcuts popup
  const [showShortcuts, setShowShortcuts] = useState(false);
  const shortcutsBtnRef = useRef<HTMLButtonElement>(null);

  // ─── Contact card suggestion (phone number 0xx detection) ────────────────────────────
  const [contactCardSuggestion, setContactCardSuggestion] = useState<ContactCardSuggestion | null>(null);
  const [contactCardLoading, setContactCardLoading] = useState(false);
  const contactCardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDetectedPhoneRef = useRef<string>('');

  const textareaRef = useRef<HTMLDivElement>(null);
  const mentionListRef = useRef<HTMLDivElement>(null);
  const emojiPickerRef = useRef<HTMLDivElement>(null);
  const stickerToolbarRef = useRef<HTMLDivElement>(null);
  const moreMenuBtnRef = useRef<HTMLButtonElement>(null);
  const aiMenuRef = useRef<HTMLDivElement>(null);
  const toolbarRowRef = useRef<HTMLDivElement>(null);
  const reminderBtnRef = useRef<HTMLButtonElement>(null);
  // Track IME composition state (Vietnamese, Chinese, etc.) to avoid
  // clearing input before compositionend on macOS
  const isComposingRef = useRef(false);
  // Flag to prevent compositionEnd/input from re-inserting text after send
  const justSentRef = useRef(false);
  // Track the previous plain text to compute the delta shift for fmtRanges
  const prevTextRef = useRef<string>('');
  // Track previous thread to save draft on switch
  const prevThreadRef = useRef<{ accountId: string; threadId: string } | null>(null);
  // Debounce timer for auto-saving draft while typing (~1s)
  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Selector: the composer (a large component) does not re-render for messages / typing / seen events of other conversations
  const { activeThreadId: storeThreadId, activeThreadType: storeThreadType, activeTopicId: storeTopicId, addMessage, removeMessage, replyTo, setReplyTo, editingMsg, setEditingMsg, markReplied, setDraft, clearDraft } = useChatStore(useShallow(s => ({
    activeThreadId: s.activeThreadId, activeThreadType: s.activeThreadType, activeTopicId: s.activeTopicId,
    addMessage: s.addMessage, removeMessage: s.removeMessage, replyTo: s.replyTo,
    setReplyTo: s.setReplyTo, editingMsg: s.editingMsg, setEditingMsg: s.setEditingMsg, markReplied: s.markReplied,
    setDraft: s.setDraft, clearDraft: s.clearDraft,
  })));
  const { activeAccountId: storeAccountId, getActiveAccount, accounts: allAccounts } = useAccountStore(useShallow(s => ({
    activeAccountId: s.activeAccountId, getActiveAccount: s.getActiveAccount, accounts: s.accounts,
  })));
  // Composer of the Telegram channel post comments: sends to the discussion group, topic = the root message (composerTarget.ts).
  // If absent → the open conversation / topic, as before.
  const composerTarget = React.useContext(ComposerTargetContext);
  const commentMode = composerTarget?.kind === 'telegramComments';
  const activeAccountId = composerTarget ? composerTarget.accountId : storeAccountId;
  const activeThreadId = composerTarget ? composerTarget.threadId : storeThreadId;
  const activeThreadType = composerTarget ? composerTarget.threadType : storeThreadType;
  const activeTopicId = composerTarget ? composerTarget.topicId : storeTopicId;
  // Comments of a customer under a post of a Facebook Page: what is sent here is public, or (privateTo = the comment) one message in private
  const commentThread = !composerTarget && isFbpCommentThread(activeThreadId);
  const privateTo = useFbpPostStore((s) => (commentThread && activeAccountId ? s.privateTo[fbpThreadKey(activeAccountId, activeThreadId!)] || '' : ''));
  // Notes saved for this conversation: their number shows on the composer's note button
  const conversationNotes = useConversationNoteCount(commentMode ? null : activeAccountId, commentMode ? null : activeThreadId);
  // Commands of the bot in this chat: the Menu button and the "/" suggestions
  const botKey = botListKey(activeAccountId, activeThreadId);
  const botCommands = useBotCommandStore((s) => s.lists[botKey]);
  const botCommandsLoading = useBotCommandStore((s) => !!s.reading[botKey]) && !botCommands;
  // The text of a message being edited is not a command being typed
  const commandText = editingMsg ? '' : text;
  const botSuggestions = showBotMenu ? suggestBotCommands(botCommands ?? NO_BOT_COMMANDS, commandText) : NO_BOT_COMMANDS;
  // While a command is typed the list goes away once nothing starts with it
  const botListShown = showBotMenu && (botSuggestions.length > 0 || botCommandsLoading || !commandText.startsWith('/'));
  // The lit row of a list is the one Enter takes, also after the list got shorter
  const botLitIdx = Math.min(botCmdSelectedIdx, botSuggestions.length - 1);
  const quickMatches = React.useMemo(
    () => (showQuickDropdown ? matchQuickMessages(quickMessages, quickFilter) : []), [showQuickDropdown, quickMessages, quickFilter],
  );
  const quickLitIdx = Math.min(quickSelectedIdx, quickMatches.length - 1);
  const showNotesPanel = useAppStore(s => s.showNotesPanel);
  const { showNotification, setGroupInfo, mergedInboxMode, toggleIntegrationQuickPanel, pinnedIntegrationShortcuts, unpinIntegrationShortcut, editPinnedShortcutIcon, openIntegrationPanelTo, isAiSuggestDisabled, aiSuggestKinds, aiSuggestCount } = useAppStore(useShallow(s => ({
    showNotification: s.showNotification, setGroupInfo: s.setGroupInfo, mergedInboxMode: s.mergedInboxMode,
    toggleIntegrationQuickPanel: s.toggleIntegrationQuickPanel, pinnedIntegrationShortcuts: s.pinnedIntegrationShortcuts,
    unpinIntegrationShortcut: s.unpinIntegrationShortcut, editPinnedShortcutIcon: s.editPinnedShortcutIcon,
    openIntegrationPanelTo: s.openIntegrationPanelTo,
    isAiSuggestDisabled: s.isAiSuggestDisabled, aiSuggestKinds: s.aiSuggestKinds, aiSuggestCount: s.aiSuggestCount,
    // Not used directly: turning suggestions on / off (all, per conversation / account) → re-render so isAiSuggestDisabled is recomputed
    aiSuggestionsEnabled: s.aiSuggestionsEnabled, aiSuggestDisabledThreads: s.aiSuggestDisabledThreads,
    aiSuggestDisabledAccounts: s.aiSuggestDisabledAccounts,
  })));
  // Info of the open group (members for @mention): does not re-render when another group updates
  const threadGroupInfo = useAppStore(s => (
    activeAccountId && activeThreadId ? s.groupInfoCache?.[activeAccountId]?.[activeThreadId] : undefined
  ));

  // Channel capability for active thread
  const storeContact = useChatStore(s => (s.contacts[activeAccountId || ''] || []).find(c => c.contact_id === activeThreadId));
  // Comments section: a discussion group not joined yet is not in the conversation list → the contact is given by the comments section
  const targetContact = storeContact ?? (composerTarget?.contact as unknown as typeof storeContact);
  // The real channel (resolveChannel): Telegram / Facebook accounts send through the account's own channel, including old rows that say 'zalo' or a conversation
  // not in the store yet (pinned conversation / My Documents loaded by id afterwards): never send through Zalo
  const accountChannel = allAccounts.find((a) => a.zalo_id === activeAccountId)?.channel;
  const activeContact = React.useMemo(() => {
    if (!isNonZalo(accountChannel)) return targetContact;
    const channel = resolveChannel(targetContact, { channel: accountChannel });
    if (targetContact) return targetContact.channel === channel ? targetContact : { ...targetContact, channel };
    return activeThreadId ? ({ contact_id: activeThreadId, channel } as NonNullable<typeof storeContact>) : undefined;
  }, [targetContact, accountChannel, activeThreadId]);
  // Draft: the comments section keeps its own draft (not mixed with the draft of the discussion group itself), and so does a private message:
  // what was written for one customer must never stand in the box that everybody can read
  const draftThreadId = commentMode && activeThreadId ? `${activeThreadId}#comments:${activeTopicId}` : privateTo ? `${activeThreadId}#private` : activeThreadId;
  const draftTargetRef = useRef({ accountId: activeAccountId, threadId: draftThreadId });
  draftTargetRef.current = { accountId: activeAccountId, threadId: draftThreadId };
  const channelCap = getCapability((activeContact?.channel || CHANNEL.ZALO) as any);
  // Only the "đã đóng" (closed) flag of the open topic: the topic list changes with every new message (forumTopicsLive), so the input is not re-rendered
  const activeTopicClosed = useChatStore(s => !!(activeAccountId && activeThreadId && activeTopicId
    && (s.forumTopics[`${activeAccountId}_${activeThreadId}`] || []).find((topic: any) =>
      String(topic.rootMessageId || topic.id) === String(activeTopicId))?.isClosed));

  // Employee mode: check permission to show/hide media features
  const empMode = useEmployeeStore(s => s.mode);
  const hasChatPermission = useEmployeeStore(s => s.mode !== 'employee' || !!s.permissions['chat']);
  // Ship Nhanh pins (Tạo vận đơn) only on machines allowed to use the integration module (the shop machine always is).
  const canUseIntegrations = useEmployeeStore(s => s.hasPermission('integration'));
  // Product catalog (ZL-04): Zalo Business accounts only
  const canSendProducts = channelCap.supportsProductCatalog && hasChatPermission
    && !!allAccounts.find((a) => a.zalo_id === activeAccountId)?.is_business;

  // Composer toolbar: the user's layout (⋯ menu → gear); plugin buttons are placed one by one like the other tools
  const composerToolbarSaved = useComposerToolbarStore(s => s.layout);
  const pluginButtons = usePluginComposerButtons(activeAccountId, activeThreadId);
  const integrationPanelOpen = useAppStore(s => s.showIntegrationQuickPanel);

  // state
  const [showLocalLabels, setShowLocalLabels] = useState(true);
  const [localLabelExpanded, setLocalLabelExpanded] = useState(false);
  const [localLabelCanExpand, setLocalLabelCanExpand] = useState(false);
  const labelRowRef = useRef<HTMLDivElement>(null);

  // measure the height to know whether it overflows
  useLayoutEffect(() => {
    const saved = localStorage.getItem('show_local_labels');
    if (saved !== null) setShowLocalLabels(saved === '1');

    const el = labelRowRef.current;
    if (!el) return;

    // One label row is 28px at the 16px root; scaled with the UI font size (scalePx) so it matches the rem rows
    const rowHeight = scalePx(28);
    const maxCollapsed = rowHeight * 2;

    // If scrollHeight > maxCollapsed => can expand
    setLocalLabelCanExpand(el.scrollHeight > maxCollapsed);
  }, [localLabels, threadLocalLabelIds]);

  // toggle handler
  const toggleLocalLabels = () => {
    setShowLocalLabels(prev => {
      const next = !prev;
      localStorage.setItem('show_local_labels', next ? '1' : '0');
      return next;
    });
  };

  // Open conversation: a late response from the previous conversation must not overwrite this conversation's labels
  localLabelOwnerRef.current = activeAccountId && activeThreadId ? threadLabelsKey(activeAccountId, activeThreadId) : '';

  const loadLocalLabelsForThread = useCallback(async () => {
    // Comments section: no Local labels (labels belong to the conversation)
    if (!activeAccountId || !activeThreadId || commentMode) {
      setLocalLabelState(EMPTY_THREAD_LOCAL_LABELS);
      return;
    }
    const accountId = activeAccountId;
    const threadId = activeThreadId;
    const [labelsRes, threadRes] = await Promise.all([
      DataAccessor.getLocalLabels({ zaloId: accountId }).catch(() => null),
      DataAccessor.getThreadLocalLabels({ zaloId: accountId, threadId }).catch(() => null),
    ]);
    if (localLabelOwnerRef.current !== threadLabelsKey(accountId, threadId)) return;
    const labelsOk = !!labelsRes && !isReadFailure(labelsRes);
    const threadOk = !!threadRes && !isReadFailure(threadRes);
    if (!labelsOk || !threadOk) {
      console.warn('[MessageInput] Không tải được Nhãn Local:', readFailureMessage(labelsOk ? threadRes : labelsRes) || 'lỗi không rõ');
    }
    // Error → keep the list of the same account / the labels already attached to the same conversation (a different conversation: "unknown", do not borrow)
    setLocalLabelState(prev => nextThreadLocalLabels(
      prev, accountId, threadId,
      labelsOk ? sortActiveLocalLabels<LocalLabel>(labelsRes?.labels) : null,
      threadOk ? toLabelIdSet(threadRes?.labels) : null,
    ));
  }, [activeAccountId, activeThreadId, commentMode]);

  // Employee mode: BOSS connection recovers → reload the Local labels of the open conversation
  useEmployeeResync(loadLocalLabelsForThread);

  // Local labels changed somewhere else (ChatHeader, CRM, Boss / another employee via relay) → reload the labels of the open conversation.
  // Previously the composer only loaded when the conversation changed, so labels someone else just added did not show.
  useEffect(() => {
    const handleLabels = (e: Event) => {
      const owner = relayEventAccount((e as CustomEvent).detail);
      if (!owner || owner === activeAccountId) void loadLocalLabelsForThread();
    };
    const handleThreadLabels = (e: Event) => {
      if (threadLabelsEventTouches((e as CustomEvent).detail, activeAccountId, activeThreadId)) void loadLocalLabelsForThread();
    };
    window.addEventListener('local-labels-changed', handleLabels);
    window.addEventListener(THREAD_LABELS_CHANGED_EVENT, handleThreadLabels);
    return () => {
      window.removeEventListener('local-labels-changed', handleLabels);
      window.removeEventListener(THREAD_LABELS_CHANGED_EVENT, handleThreadLabels);
    };
  }, [activeAccountId, activeThreadId, loadLocalLabelsForThread]);

  // ─── AI: listen for insert-to-chat events from AIQuickPanel ──────────────
  useEffect(() => {
    const handler = (e: Event) => {
      const text = (e as CustomEvent).detail?.text;
      if (text && textareaRef.current) {
        textareaRef.current.innerText = text;
        setText(text);
        prevTextRef.current = text;
        latestTextRef.current = text;
        const { accountId: aid, threadId: tid } = draftTargetRef.current;
        if (aid && tid && !useChatStore.getState().editingMsg) {
          if (draftSaveTimerRef.current) { clearTimeout(draftSaveTimerRef.current); draftSaveTimerRef.current = null; }
          const trimmed = cleanDraftText(text);
          if (trimmed) useChatStore.getState().setDraft(aid, tid, trimmed);
          else useChatStore.getState().clearDraft(aid, tid);
        }
      }
    };
    window.addEventListener('ai:insertToChat', handler);
    return () => window.removeEventListener('ai:insertToChat', handler);
  }, []);

  // ─── AI reply suggestions (hooks/chat/useAiReplySuggestions) ─────────────────
  // The bar only shows when suggestions exist from the account's "Gợi ý" (Suggest) assistant; while calling AI → a small spinner on the AI button in the toolbar
  // (previously the "Đang gợi ý…" (Suggesting…) bar appeared and vanished / changed height with every new message → the chat frame jumped).
  // Set in the AI button menu: conversation types that get suggestions (personal / group; Telegram also adds topics / channels / bots), number of suggestions, assistant.
  const aiSuggestKind = aiSuggestKindOf(activeContact, activeThreadType, activeTopicId);
  const aiSuggestOn = !commentMode && !!activeAccountId && !!activeThreadId
    && !isAiSuggestDisabled(activeAccountId, activeThreadId) && aiSuggestKinds[aiSuggestKind];
  const aiSuggest = useAiReplySuggestions({
    accountId: activeAccountId, threadId: activeThreadId, topicId: activeTopicId, enabled: aiSuggestOn, count: aiSuggestCount,
  });

  // ─── Outgoing typing event (debounced) ────────────────────────────────────
  // Following the standard of the big platforms (WhatsApp/Telegram):
  //   - Send a typing notification when typing starts (only once per 4 seconds)
  //   - Stop automatically after 6 seconds without typing
  const lastTypingSentRef = useRef<number>(0);
  const typingStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sendTypingEvent = useCallback(() => {
    // Comments section: "đang gõ" (typing) of the group shows on the main line of the discussion group → do not send
    if (!activeAccountId || !activeThreadId || commentMode) return;
    // Cài đặt → Hội thoại → Ẩn "Đang soạn tin"
    if (useChatDisplayStore.getState().hideTyping) return;
    const now = Date.now();
    // Throttle: send at most once per 4 seconds
    if (now - lastTypingSentRef.current < 4000) return;
    lastTypingSentRef.current = now;

    const account = getActiveAccount();
    if (!account) return;
    const channel = activeContact?.channel || CHANNEL.ZALO;
    if (!getCapability(channel as any).supportsTypingIndicator) {
      // channel has no typing indicator: nothing is sent
    } else if (isNonZalo(channel)) {
      channelIpc.sendTyping(channel as any, {
        accountId: activeAccountId,
        threadId: activeThreadId,
        isTyping: true,
        isGroup: activeThreadType === 1,
      }).catch(() => {});
    } else {
      const auth = buildZaloAuth(account);
      (ipc.zalo as any)?.sendTyping?.({ auth, threadId: activeThreadId, type: activeThreadType })?.catch?.(() => {});
    }

    // Reset stop timer
    if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
    typingStopTimerRef.current = setTimeout(() => {
      lastTypingSentRef.current = 0; // Reset so that the next typing sends again right away
    }, 6000);
  }, [activeAccountId, activeThreadId, activeThreadType, activeContact?.channel, getActiveAccount, commentMode]);

  // @ mentions (like Telegram): the list is read straight from the DB by page, with saved @usernames, scroll to load more; Telegram gets
  // recent members / searches by the typed text on Telegram when needed, then SAVES to the DB (hooks/chat/useMentionMembers). Previously: cache
  // groups of up to 50 people, plus every @ keystroke asked each person's @username through the API without saving. Telegram channels (broadcast) have none.
  const isGroupThread = activeThreadType === 1;
  const mentionEnabled = isGroupThread
    && !(isTelegramUser(activeContact?.channel) && activeContact?.telegram_peer_type === 'channel');
  const mentionList = useMentionMembers({
    open: showMentionDropdown && mentionEnabled,
    accountId: activeAccountId,
    groupId: activeThreadId,
    channel: activeContact?.channel,
    peerType: activeContact?.telegram_peer_type,
    memberCount: Number(activeContact?.telegram_members_count) || 0,
    query: mentionSearch,
    cachedMembers: isGroupThread ? threadGroupInfo?.members : undefined,
  });

  const filteredMentions = showMentionDropdown && mentionEnabled
    ? [
        // @all option cho groups (Zalo: uid='-1', Telegram: uid='all')
        ...((!mentionSearch || 'all'.includes(mentionSearch.toLowerCase()) || '@all'.includes(mentionSearch.toLowerCase()))
          ? [{ userId: isZalo(activeContact?.channel) ? '-1' : 'all', displayName: '@all', avatar: '', username: '' }]
          : []),
        ...mentionList.members.filter(member => String(member.userId) !== String(activeAccountId || '')),
      ]
    : [];
  const mentionListShown = showMentionDropdown && mentionEnabled && (filteredMentions.length > 0 || mentionList.syncing || mentionList.searching);
  const mentionLitIdx = Math.min(mentionSelectedIdx, filteredMentions.length - 1);

  // ↑ / ↓ in the @ list: keep the selected row in view (below the sticky header row)
  useEffect(() => {
    if (!showMentionDropdown) return;
    const item = mentionListRef.current?.querySelector<HTMLElement>(`[data-mention-idx="${mentionLitIdx}"]`);
    item?.scrollIntoView({ block: 'nearest' });
  }, [mentionLitIdx, showMentionDropdown]);

  // Both lists belong to the "/…" or "@…" being typed: once it left the box (sent, cleared, replaced) they must not come back over
  // another text, for example when a member search on Telegram answers late
  useLayoutEffect(() => {
    if (!text.startsWith('/')) setShowQuickDropdown(false);
    if (!text.includes('@')) setShowMentionDropdown(false);
  }, [text]);

  useEffect(() => {
    if (replyTo) textareaRef.current?.focus();
  }, [replyTo]);

  // The quote is PER conversation / forum topic: leaving a conversation stores it, coming back restores it (none → drop the quote
  // ). Previously the quote was one shared variable: switching to conversation B still kept the quote of A's message, and going back to A had lost it.
  const replyKey = replyDraftKey(activeAccountId, activeThreadId, activeTopicId);
  useLayoutEffect(() => {
    if (!replyKey) return undefined;
    const restored = getReplyDraft(replyKey);
    if (useChatStore.getState().replyTo !== restored) setReplyTo(restored);
    return () => leaveReplyDraft(activeAccountId, activeThreadId, activeTopicId, useChatStore.getState().replyTo);
  }, [replyKey]);

  /**
   * After the reply is sent: drop the quote of the EXACT conversation that was sent to. The user may have switched to another conversation while waiting
   * to send: setReplyTo(null) would then wrongly delete the quote of the new conversation, while the sent quote shows again when coming back.
   */
  const finishReply = useCallback((sent: MessageItem | null | undefined) => {
    if (!sent) return;
    forgetReplyDraft(sent);
    if (useChatStore.getState().replyTo === sent) useChatStore.getState().setReplyTo(null);
  }, []);

  // Pre-fill text when entering edit mode
  useEffect(() => {
    if (editingMsg) {
      const el = textareaRef.current;
      if (el) {
        el.innerText = editingMsg.content || '';
        setText(editingMsg.content || '');
        el.focus();
        // Move cursor to end of text
        requestAnimationFrame(() => {
          const range = document.createRange();
          const sel = window.getSelection();
          if (el.childNodes.length > 0) {
            range.selectNodeContents(el);
            range.collapse(false); // collapse to end
          } else {
            range.setStart(el, 0);
            range.collapse(true);
          }
          sel?.removeAllRanges();
          sel?.addRange(range);
        });
      }
    }
  }, [editingMsg?.msg_id]);

  // Close emoji picker when clicking outside
  useEffect(() => {
    if (!showEmojiPicker) return;
    const handler = (e: MouseEvent) => {
      if (emojiPickerRef.current && !emojiPickerRef.current.contains(e.target as Node)) {
        setShowEmojiPicker(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showEmojiPicker]);

  // Reset mention state when thread changes + save/restore drafts + focus textarea
  useEffect(() => {
    // ── Save draft for the PREVIOUS thread ──────────────────────────
    const prev = prevThreadRef.current;
    // The same conversation under a new id (WhatsApp phone → LID merge): the box keeps its text, pictures, mentions and
    // edit state; only the saved draft moves. Nothing is saved under the old id.
    if (prev && activeAccountId === prev.accountId && isMovedThread(prev.accountId, prev.threadId, draftThreadId)) {
      prevThreadRef.current = { accountId: prev.accountId, threadId: draftThreadId! };
      if (draftSaveTimerRef.current) { clearTimeout(draftSaveTimerRef.current); draftSaveTimerRef.current = null; }
      const box = textareaRef.current;
      if (useChatStore.getState().editingMsg) return;
      const typed = resolveTextToSave(box ? box.innerText : null, latestTextRef.current);
      if (typed) {
        setDraft(prev.accountId, draftThreadId!, typed);
        prevTextRef.current = typed;
        latestTextRef.current = typed;
      } else {
        const kept = useChatStore.getState().drafts[`${prev.accountId}_${draftThreadId}`] || '';
        if (kept) {
          if (box) box.innerText = kept;
          setText(kept);
          prevTextRef.current = kept;
          latestTextRef.current = kept;
        }
      }
      return;
    }
    // Editing a message in the conversation just left: cancel the edit. Previously the "Đang sửa" (Editing) box followed the user into another conversation, and pressing send would edit
    // the message of the old conversation. The text being edited is not saved as a draft (the draft that existed before the edit is kept).
    const editingPrev = useChatStore.getState().editingMsg;
    if (editingPrev) setEditingMsg(null);
    if (prev?.accountId && prev?.threadId && !editingPrev) {
      const el = textareaRef.current;
      const currentText = resolveTextToSave(el ? el.innerText : null, latestTextRef.current);
      if (currentText) {
        setDraft(prev.accountId, prev.threadId, currentText);
      } else {
        clearDraft(prev.accountId, prev.threadId);
      }
      leaveComposerDraft(prev.accountId, prev.threadId, {
        images: latestImagesRef.current,
        mentions: latestMentionsRef.current,
        fmtRanges: latestFmtRangesRef.current,
      });
    }

    // ── Update ref to current thread ────────────────────────────────
    prevThreadRef.current = (activeAccountId && activeThreadId && draftThreadId)
      ? { accountId: activeAccountId, threadId: draftThreadId }
      : null;

    // ── Reset transient states ──────────────────────────────────────
    setSending(false); // a slow edit of the conversation just left must not hold back this one
    setShowMentionDropdown(false);
    setMentionSearch('');
    setMentionTriggerPos(-1);
    setActiveFmts(new Set());
    setContactCardSuggestion(null);
    setContactCardLoading(false);
    lastDetectedPhoneRef.current = '';
    lastTypingSentRef.current = 0;
    if (typingStopTimerRef.current) { clearTimeout(typingStopTimerRef.current); typingStopTimerRef.current = null; }
    if (draftSaveTimerRef.current) { clearTimeout(draftSaveTimerRef.current); draftSaveTimerRef.current = null; }

    // ── Restore draft for the NEW thread (or clear) ─────────────────
    const draftKey = composerDraftKey(activeAccountId, draftThreadId);
    const savedDraft = draftKey ? (useChatStore.getState().drafts[draftKey] || '') : '';
    const savedRich = draftKey ? getComposerDraft(draftKey) : { images: [], mentions: [], fmtRanges: [] };
    const el = textareaRef.current;
    if (el) {
      el.innerText = savedDraft;
    }
    setText(savedDraft);
    prevTextRef.current = savedDraft;
    latestTextRef.current = savedDraft;
    setClipboardImages(savedRich.images);
    latestImagesRef.current = savedRich.images;
    setMentions(savedRich.mentions);
    latestMentionsRef.current = savedRich.mentions;
    setFmtRanges(savedRich.fmtRanges);
    latestFmtRangesRef.current = savedRich.fmtRanges;

    // Focus the editor after changing thread + move the cursor to the end
    setTimeout(() => {
      const editor = textareaRef.current;
      if (editor) {
        editor.focus();
        if (editor.childNodes.length > 0) {
          const range = document.createRange();
          const sel = window.getSelection();
          range.selectNodeContents(editor);
          range.collapse(false);
          sel?.removeAllRanges();
          sel?.addRange(range);
        }
      }
    }, 50);
  }, [activeThreadId, activeAccountId, draftThreadId]);

  // Flush the active draft when the composer unmounts (e.g. toggling post discussion overlay or leaving the chat screen)
  useEffect(() => {
    return () => {
      if (draftSaveTimerRef.current) { clearTimeout(draftSaveTimerRef.current); draftSaveTimerRef.current = null; }
      const prev = prevThreadRef.current;
      if (!prev?.accountId || !prev?.threadId || useChatStore.getState().editingMsg) return;
      const el = textareaRef.current;
      const currentText = resolveTextToSave(el ? el.innerText : null, latestTextRef.current);
      if (currentText) useChatStore.getState().setDraft(prev.accountId, prev.threadId, currentText);
      else useChatStore.getState().clearDraft(prev.accountId, prev.threadId);
      leaveComposerDraft(prev.accountId, prev.threadId, {
        images: latestImagesRef.current,
        mentions: latestMentionsRef.current,
        fmtRanges: latestFmtRangesRef.current,
      });
    };
  }, []);

  // Quick messages of the open account (by the account's zalo / local mode). A read error keeps the current list.
  const reloadQuickMessages = useCallback((): Promise<void> => {
    if (!activeAccountId) return Promise.resolve();
    const account = getActiveAccount();
    if (!account) return Promise.resolve();
    const channelCap = getCapability((account.channel || CHANNEL.ZALO) as any);
    const auth = buildZaloAuth(account);
    const mode = channelCap.quickMessageSyncMode === 'local' ? 'local' : ((localStorage.getItem(`qm_mode_${activeAccountId}`) as 'zalo' | 'local') || CHANNEL.ZALO);
    return fetchQuickMessages(auth, activeAccountId, mode).then(setQuickMessages).catch(() => {});
  }, [activeAccountId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Preload quick messages when account changes
  useEffect(() => {
    if (!activeAccountId) return;
    void reloadQuickMessages();
    // Re-fetch when quick messages change (remote sync or another tab), ignoring changes of other accounts
    // (active / reorder carry no account → still reload)
    const handleQMChange = (e: Event) => {
      const owner = relayEventAccount((e as CustomEvent).detail);
      if (owner && owner !== activeAccountId) return;
      void reloadQuickMessages();
    };
    window.addEventListener('ui:quickMessagesChanged', handleQMChange);
    return () => window.removeEventListener('ui:quickMessagesChanged', handleQMChange);
  }, [activeAccountId, reloadQuickMessages]);

  // Employee mode: BOSS connection recovers → reload quick messages (changes made while disconnected produce no event)
  useEmployeeResync(reloadQuickMessages);

  useEffect(() => {
    loadLocalLabelsForThread().catch(() => {});
  }, [loadLocalLabelsForThread]);

  // ── Paste: catch images from the clipboard ──────────────────────────────────
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      if (!activeThreadId) return;
      // A dialog lies over the chat: what is pasted there is not for this composer
      if (document.querySelector('[data-dialog-overlay][data-state="open"]')) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageItems = Array.from(items).filter(item => item.type.startsWith('image/'));
      if (imageItems.length === 0) return;
      e.preventDefault();
      imageItems.forEach(item => {
        const blob = item.getAsFile();
        if (!blob) return;
        const targetKey = composerDraftKey(draftTargetRef.current.accountId, draftTargetRef.current.threadId);
        const id = `clip_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const reader = new FileReader();
        reader.onload = (ev) => {
          const dataUrl = ev.target?.result as string;
          const img: ClipboardImage = { id, dataUrl, blob };
          const curKey = composerDraftKey(draftTargetRef.current.accountId, draftTargetRef.current.threadId);
          if (curKey === targetKey) setClipboardImages(prev => [...prev, img]);
          else appendComposerDraftImages(targetKey, [img]);
        };
        reader.readAsDataURL(blob);
      });
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [activeThreadId]);

  // ── Paste text: strip formatting (background colour, text colour, font...) on paste ──
  const handleEditorPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    // If there is an image, let the handler above process it
    const items = e.clipboardData?.items;
    if (items) {
      const hasImage = Array.from(items).some(item => item.type.startsWith('image/'));
      if (hasImage) return;
    }
    // Block the default paste (HTML formatting stays as it is)
    e.preventDefault();
    const plainText = e.clipboardData.getData('text/plain');
    if (!plainText) return;
    // Insert plain text at the cursor position
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    sel.deleteFromDocument();
    const textNode = document.createTextNode(plainText);
    const range = sel.getRangeAt(0);
    range.insertNode(textNode);
    // Move the cursor to the end of the pasted text
    range.setStartAfter(textNode);
    range.setEndAfter(textNode);
    sel.removeAllRanges();
    sel.addRange(range);
    // Trigger an input event to update the state
    textareaRef.current?.dispatchEvent(new Event('input', { bubbles: true }));
  };

  // ── Inline sticker suggestions like Zalo ("hi", "ok", ":)", "cảm ơn"): Zalo's keyword table (copied into the app) shows
  // them right away, then after a 1 s pause Zalo's suggestion API adds newer stickers (lib/chat/zalo/zaloStickers)
  // Only for Zalo (plain text, no reply quote, no clipboard images)
  useEffect(() => {
    if (inlineStickerTimerRef.current) clearTimeout(inlineStickerTimerRef.current);
    const kw = text.trim().toLowerCase();

    // Only for Zalo channel — Telegram/Facebook don't have keyword sticker search
    if (!isZalo(activeContact?.channel)) {
      setInlineStickerSuggestions([]);
      return;
    }

    // Clear suggestions when the text is empty
    if (!kw) {
      setInlineStickerSuggestions([]);
      return;
    }

    // Don't suggest if user has reply quote or clipboard images (only plain text)
    if (replyTo || clipboardImages.length > 0) {
      setInlineStickerSuggestions([]);
      return;
    }

    // Skip if starts with "/" (quick message trigger) or "@" (mention)
    if (kw.startsWith('/') || kw.startsWith('@')) {
      setInlineStickerSuggestions([]);
      return;
    }

    // Every change looks again (the table is instant, the API answer is cached per keyword), so the bar always
    // matches the text, also after the text went back to an earlier keyword
    let cancelled = false;
    // Step 1: Zalo's keyword table, no network (the user's packs first)
    const localPromise = zaloKeywordStickerSuggestions(kw, 20);
    void localPromise.then((local) => { if (!cancelled) setInlineStickerSuggestions(local); });

    // Step 2: Zalo's suggestion API (asked once per keyword, cached in the DB) adds what the table does not have
    inlineStickerTimerRef.current = setTimeout(async () => {
      try {
        const account = getActiveAccount();
        const auth = account ? buildZaloAuth(account) : null;
        const [local, remote] = await Promise.all([localPromise, zaloApiStickerSuggestions(kw, auth, 20)]);
        if (!cancelled) setInlineStickerSuggestions(mergeStickerSuggestions(local, remote, 30));
      } catch {
        // Keep what the keyword table showed
      }
    }, 1000); // 1 second debounce

    return () => {
      cancelled = true;
      if (inlineStickerTimerRef.current) clearTimeout(inlineStickerTimerRef.current);
    };
  }, [text, activeAccountId, replyTo, clipboardImages.length]);

  // Clear inline sticker suggestions when thread changes
  useEffect(() => {
    setInlineStickerSuggestions([]);
  }, [activeThreadId]);

  // ─── Phone number detection → contact card suggestion ──────────────────
  // Pattern: 0 + 10 digits (Vietnamese phone number)
  const PHONE_REGEX = /0\d{9}/g;

  // Clear suggestion when thread changes
  useEffect(() => {
    setContactCardSuggestion(null);
    setContactCardLoading(false);
    lastDetectedPhoneRef.current = '';
  }, [activeThreadId]);

  // Debounced lookup when text contains phone number
  useEffect(() => {
    // Skip for channels that don't support business cards
    const contactChannel = (activeContact?.channel || CHANNEL.ZALO) as any;
    if (!getCapability(contactChannel).supportsBusinessCard) return;

    if (contactCardTimerRef.current) clearTimeout(contactCardTimerRef.current);

    const phones = text.match(PHONE_REGEX);
    const phone = phones?.[0] || '';

    if (!phone || phone === lastDetectedPhoneRef.current) {
      // If phone was removed from text (or changed), clear suggestion
      if (!phone && lastDetectedPhoneRef.current) {
        setContactCardSuggestion(null);
        setContactCardLoading(false);
        lastDetectedPhoneRef.current = '';
      }
      return;
    }

    // New phone detected - debounce 800ms before lookup
    lastDetectedPhoneRef.current = phone;
    setContactCardLoading(true);

    contactCardTimerRef.current = setTimeout(async () => {
      try {
        // Step 1: Search local DB contacts
        if (activeAccountId) {
          // DataAccessor: employee mode looks up Boss's contacts (IPC returns a stub → always uses up a Zalo findUser call)
          const dbRes = await DataAccessor.searchContactByPhone({ zaloId: activeAccountId, phone });
          if (dbRes?.success && dbRes?.contact) {
            const c = dbRes.contact;
            setContactCardSuggestion({
              userId: c.contact_id || '',
              displayName: c.display_name || '',
              avatarUrl: c.avatar_url || '',
              phone: c.phone || phone,
            });
            setContactCardLoading(false);
            return;
          }
        }

        // Step 2: Not found in DB → try Zalo findUser API
        const account = getActiveAccount();
        if (!account) { setContactCardLoading(false); return; }
        const auth = buildZaloAuth(account);

        const findRes = await ipc.zalo?.findUser({ auth, zaloId: activeAccountId, phone });
        const foundUser = findRes?.response || findRes?.data;
        if (foundUser?.userId || foundUser?.uid || foundUser?.id) {
          const uid = foundUser.userId || foundUser.uid || foundUser.id;
          // Try getUserInfo for detailed info (avatar, name)
          let displayName = foundUser.displayName || foundUser.name || foundUser.zaloName || uid;
          let avatarUrl = foundUser.avatar || foundUser.avatarUrl || foundUser.avatar_url || '';

          try {
            const infoRes = await ipc.zalo?.getUserInfo({ auth, zaloId: activeAccountId, userId: uid });
            // The API returns the data in changed_profiles[userId], not directly in the response
            const profile = infoRes?.response?.changed_profiles?.[uid] || infoRes?.response;
            if (profile) {
              displayName = profile.displayName || profile.name || profile.zaloName || displayName;
              avatarUrl = profile.avatar || profile.avatarUrl || profile.avatar_url || avatarUrl;
            }
          } catch { /* best-effort */ }

          setContactCardSuggestion({
            userId: uid,
            displayName,
            avatarUrl: avatarUrl || '',
            phone,
          });
        } else {
          // Not found - clear suggestion
          setContactCardSuggestion(null);
        }
      } catch {
        setContactCardSuggestion(null);
      } finally {
        setContactCardLoading(false);
      }
    }, 800);

    return () => {
      if (contactCardTimerRef.current) clearTimeout(contactCardTimerRef.current);
    };
  }, [text, activeAccountId, activeContact?.channel]);

  const getAuth = () => {
    const account = getActiveAccount();
    if (!account) return null;
    // FB accounts may not have Zalo credentials - return a placeholder so send flow continues
    if (isNonZalo(account.channel)) {
      return { cookies: '', imei: '', userAgent: '' };
    }
    // accountId: the employee machine has no cookie → Boss knows which account to send from (it does not take the first assigned account)
    return buildZaloAuth(account);
  };

  // ── Receive files dropped from ChatWindow (drag and drop on the message area) ──
  useEffect(() => {
    const handleDragDropFiles = async (e: Event) => {
      const detail = (e as CustomEvent<Partial<DropPayload>>).detail;
      if (!activeThreadId || !activeAccountId) return;
      let files: File[] = detail?.files || [];
      const imageUrls: string[] = detail?.imageUrls || [];
      // Dragging an image from a web page / app only gives a link (no file) → download the image as a file
      if (files.length === 0 && imageUrls.length > 0) files = await fetchDroppedImages(imageUrls);
      Logger.info(`[Kéo thả] ${files.length} file (${files.map(f => f.type || f.name.split('.').pop() || '?').join(', ') || '—'}), `
        + `${imageUrls.length} link ảnh; dữ liệu kéo: ${(detail?.types || []).join(', ') || '—'}`);
      if (files.length === 0) {
        showNotification(imageUrls.length > 0
          ? tr('Không tải được ảnh vừa kéo vào — hãy lưu ảnh về máy rồi kéo file vào khung chat')
          : tr('Không đọc được file vừa kéo vào'), 'error');
        return;
      }

      const auth = getAuth();
      if (!auth) return;

      if (commentThread && !files.every(f => isImageFile(f))) {
        showNotification(tr('Bình luận chỉ gửi kèm được ảnh'), 'error');
        files = files.filter(f => isImageFile(f));
      }

      // Classify files (images: by MIME, or by extension when Windows leaves the MIME empty: .jfif / .webp…)
      const imageFiles = files.filter(f => isImageFile(f));
      const videoFiles = files.filter(f => !isImageFile(f) && f.type.startsWith('video/'));
      const nonMediaFiles = files.filter(f => !isImageFile(f) && !f.type.startsWith('video/'));
      // A channel without file sending (only Instagram): refuse documents before anything is queued; its audio still goes
      const dropCap = getCapability((activeContact?.channel || CHANNEL.ZALO) as any);
      const otherFiles = dropCap.supportsFile
        ? nonMediaFiles
        : nonMediaFiles.filter(f => dropCap.supportsAudio && f.type.startsWith('audio/'));
      if (otherFiles.length < nonMediaFiles.length) {
        showNotification(tr('Instagram chỉ nhận ảnh, video và âm thanh. Hãy chọn tệp khác.'), 'error');
      }

      // ── Images: add to clipboardImages ──
      for (const file of imageFiles) {
        const targetKey = composerDraftKey(draftTargetRef.current.accountId, draftTargetRef.current.threadId);
        const id = `drop_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const reader = new FileReader();
        reader.onload = (ev) => {
          const dataUrl = ev.target?.result as string;
          const img: ClipboardImage = { id, dataUrl, blob: file };
          const curKey = composerDraftKey(draftTargetRef.current.accountId, draftTargetRef.current.threadId);
          if (curKey === targetKey) setClipboardImages(prev => [...prev, img]);
          else appendComposerDraftImages(targetKey, [img]);
        };
        reader.readAsDataURL(file);
      }

      // ── Video: send directly ──
      for (const file of videoFiles) {
        const tempPath = await saveDroppedFileAsTemp(file);
        if (!tempPath) continue;
        const quotePayload = buildQuotePayload(replyTo);
        const vidTempId = generateTempId();
        addMessage(activeAccountId!, activeThreadId, {
          msg_id: vidTempId, owner_zalo_id: activeAccountId!, thread_id: activeThreadId,
          thread_type: activeThreadType, sender_id: activeAccountId!, content: '🎬 Video',
          msg_type: 'video', timestamp: Date.now(), is_sent: 1, status: 'sending',
          send_status: 'pending', temp_id: vidTempId, media_type: 'video',
          ...(activeTopicId ? { topic_id: activeTopicId } : {}),
          ...(isFacebookPage(activeContact?.channel) ? { channel: activeContact.channel, attachments: JSON.stringify([{ type: 'video', localPath: tempPath }]) } : {}),
        });
        messageQueue.enqueue({
          tempId: vidTempId, zaloId: activeAccountId!, threadId: activeThreadId,
          threadType: activeThreadType, channel: (activeContact?.channel || CHANNEL.ZALO) as any,
          sendFn: async () => {
            try {
              const metaRes = await ipc.file?.getVideoMeta?.({ filePath: tempPath });
              let thumbPath: string = metaRes?.thumbPath || '';
              const duration: number = metaRes?.duration || 0;
              const width: number = metaRes?.width || 0;
              const height: number = metaRes?.height || 0;
              if (!thumbPath) {
                const seekSec = duration > 2 ? 1 : 0;
                const dataUrl = await extractVideoThumbViaCanvas(tempPath, seekSec);
                if (dataUrl && dataUrl.length > 100) {
                  const saveRes = await ipc.file?.saveTempBlob?.({ base64: dataUrl, ext: 'jpg' });
                  if (saveRes?.success && saveRes?.filePath) thumbPath = saveRes.filePath;
                }
              }
              const ch = activeContact?.channel || CHANNEL.ZALO;
              if (isNonZalo(ch)) {
                const r = await channelIpc.sendVideo(ch as any, { accountId: activeAccountId!, threadId: activeThreadId, threadType: activeThreadType, topicRootMessageId: activeTopicId || undefined, filePath: tempPath, body: '', quote: quotePayload || undefined });
                if (!r.success) return { success: false, uncertain: !!r.uncertain, error: r.error || tr('Gửi video thất bại') };
                return { success: true, msgId: (r as any)?.messageId };
              } else {
                let thumbUrl = '';
                if (thumbPath) {
                  const uploadRes = await ipc.zalo?.uploadVideoThumb?.({ auth, thumbPath, threadId: activeThreadId, type: activeThreadType });
                  const resp = uploadRes?.response;
                  thumbUrl = resp?.normalUrl || resp?.hdUrl || resp?.url || resp?.thumbUrl || resp?.fileUrl || resp?.href || '';
                }
                const uploadVideoRes = await ipc.zalo?.uploadVideoFile?.({ auth, videoPath: tempPath, threadId: activeThreadId, type: activeThreadType });
                const videoUrl: string = uploadVideoRes?.response?.fileUrl || '';
                if (!videoUrl) return { success: false, error: tr('Upload video thất bại') };
                const sendRes = await ipc.zalo?.sendVideo({ auth, options: { videoUrl, thumbnailUrl: thumbUrl || videoUrl, duration: duration ? duration * 1000 : undefined, width: width || undefined, height: height || undefined }, threadId: activeThreadId, type: activeThreadType, ...(quotePayload ? { quote: quotePayload } : {}) });
                return { success: true, ...extractMsgIdFromResponse(sendRes, 'zalo') };
              }
            } catch (err: any) { return { success: false, error: err?.message || String(err) }; }
          },
          onSuccess: () => { if (quotePayload) finishReply(replyTo); },
        });
      }

      // ── Other files: send directly ──
      for (const file of otherFiles) {
        if (file.size === 0) continue;
        const tempPath = await saveDroppedFileAsTemp(file);
        if (!tempPath) continue;
        const quotePayload = buildQuotePayload(replyTo);
        const ch = activeContact?.channel || CHANNEL.ZALO;
        const fileTempId = generateTempId();
        addMessage(activeAccountId!, activeThreadId, {
          msg_id: fileTempId, owner_zalo_id: activeAccountId!, thread_id: activeThreadId,
          thread_type: activeThreadType, sender_id: activeAccountId!, content: `📎 ${file.name}`,
          msg_type: 'file', timestamp: Date.now(), is_sent: 1, status: 'sending',
          send_status: 'pending', temp_id: fileTempId, media_type: 'file', channel: ch as any,
          ...(activeTopicId ? { topic_id: activeTopicId } : {}),
          attachments: JSON.stringify([{ type: 'file', localPath: tempPath, name: file.name }]),
        });
        messageQueue.enqueue({
          tempId: fileTempId, zaloId: activeAccountId!, threadId: activeThreadId,
          threadType: activeThreadType, channel: ch as any,
          sendFn: async () => {
            try {
              if (isNonZalo(ch)) {
                const fileRes = await channelIpc.sendAttachment(ch as any, {
                  accountId: activeAccountId!, threadId: activeThreadId, topicRootMessageId: activeTopicId || undefined, filePath: tempPath, threadType: activeThreadType,
                  ...(quotePayload ? { quote: quotePayload } : {}),
                });
                if (!fileRes?.success) return { success: false, uncertain: !!fileRes?.uncertain, error: fileRes?.error || tr('Gửi file thất bại') };
                return { success: true, msgId: (fileRes as any)?.messageId };
              } else {
                const res = await ipc.zalo?.sendFile({ auth, threadId: activeThreadId, type: activeThreadType, filePath: tempPath, ...(quotePayload ? { quote: quotePayload } : {}) });
                return { success: true, ...extractMsgIdFromResponse(res, 'zalo') };
              }
            } catch (err: any) { return { success: false, error: err?.message || String(err) }; }
          },
          onSuccess: () => { if (quotePayload) finishReply(replyTo); },
        });
      }
    };

    window.addEventListener('chat:dragDropFiles', handleDragDropFiles);
    return () => window.removeEventListener('chat:dragDropFiles', handleDragDropFiles);
  }, [activeThreadId, activeAccountId, activeThreadType, activeTopicId, replyTo, getAuth, activeContact]);

  // Plugin (deplao.ui.insertComposerText / composer button): insert text at the end of the composer.
  useEffect(() => {
    const onInsert = (e: Event) => {
      const value = String((e as CustomEvent).detail?.text || '');
      const el = textareaRef.current;
      if (!value || !el) return;
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const node = document.createTextNode(value);
      range.insertNode(node);
      range.setStartAfter(node);
      range.setEndAfter(node);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    window.addEventListener('composer:insertText', onInsert);
    return () => window.removeEventListener('composer:insertText', onInsert);
  }, []);

  const localLabelThreadKey = localLabelState.threadKey;
  /** Add / remove a Local label on the open conversation. true = changed (the shortcut only reports "success" in that case). */
  const handleToggleLocalLabel = useCallback(async (label: LocalLabel): Promise<boolean> => {
    if (!activeAccountId || !activeThreadId || togglingLocalLabelId !== null) return false;
    // The labels attached to this conversation are not known yet (loading / failed read): do not add / remove based on a guess
    if (localLabelThreadKey !== threadLabelsKey(activeAccountId, activeThreadId)) {
      if (localLabelsFailed) showNotification(tr('Chưa tải được Nhãn Local của hội thoại — đang thử lại'), 'error');
      void loadLocalLabelsForThread();
      return false;
    }
    const exists = threadLocalLabelIds.has(label.id);
    setTogglingLocalLabelId(label.id);
    try {
      const res: any = exists
        ? await DataAccessor.removeLocalLabelFromThread({ zaloId: activeAccountId, labelId: label.id, threadId: activeThreadId })
        : await DataAccessor.assignLocalLabelToThread({ zaloId: activeAccountId, labelId: label.id, threadId: activeThreadId });
      // Employee: Boss rejects it / the connection is lost and returns success:false (no throw) → report it as an error
      if (res?.success === false) throw new Error(res.error || 'write failed');
      await loadLocalLabelsForThread();
      // Dispatch event so ConversationList & CRM reload local labels
      window.dispatchEvent(new CustomEvent('local-labels-changed', { detail: { zaloId: activeAccountId } }));
      return true;
    } catch {
      showNotification(tr('Không thể cập nhật Nhãn Local'), 'error');
      return false;
    } finally {
      setTogglingLocalLabelId(null);
    }
  }, [activeAccountId, activeThreadId, activeThreadType, loadLocalLabelsForThread, showNotification, threadLocalLabelIds, togglingLocalLabelId, localLabelThreadKey, localLabelsFailed]);

  // ─── Pin/unpin conversation locally (Ctrl+P) ──────────────────────────────────
  const handlePinConversation = useCallback(async () => {
    if (!activeAccountId || !activeThreadId) return;
    try {
      const res = await DataAccessor.getLocalPinnedConversations({ zaloId: activeAccountId });
      // A read error ≠ "chưa ghim" (not pinned yet): do not pin / unpin based on a guess
      if (isReadFailure(res)) {
        showNotification(tr('Không tải được trạng thái ghim — thử lại sau'), 'error');
        return;
      }
      const pinnedThreadIds: string[] = res?.threadIds || [];
      const isPinned = pinnedThreadIds.includes(activeThreadId);
      const pinRes: any = await DataAccessor.setLocalPinnedConversation({ zaloId: activeAccountId, threadId: activeThreadId, isPinned: !isPinned });
      if (pinRes?.success === false) {
        showNotification(tr('Không thể ghim hội thoại: {{v1}}', { v1: pinRes.error || tr('lỗi không xác định') }), 'error');
        return;
      }
      showNotification(isPinned ? tr('Đã bỏ ghim hội thoại') : tr('Đã ghim hội thoại'), 'success');
      // Notify ConversationList to refresh pinned state
      window.dispatchEvent(new CustomEvent('local-pin-changed', { detail: { zaloId: activeAccountId } }));
    } catch {
      showNotification(tr('Không thể ghim hội thoại'), 'error');
    }
  }, [activeAccountId, activeThreadId, showNotification]);

  // ─── Keyboard shortcuts for chat page ─────────────────────────────────────────
  useEffect(() => {
    // Comments section: conversation shortcuts (Tab to switch conversation, pin, labels, notes…) do not apply to the discussion group
    if (!activeAccountId || !activeThreadId || commentMode) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
      const hasMod = e.ctrlKey || e.altKey || e.metaKey;

      // ── Tab: navigate to next/prev conversation (full handleSelect-like) ──
      // Only a deliberate press from the composer (or with nothing focused): opening reports the conversation read (conversationTab)
      if (e.key === 'Tab' && !hasMod) {
        if (!isConversationTab(e, textareaRef.current)) return;
        e.preventDefault();
        e.stopPropagation();
        const store = useChatStore.getState();
        const conList = store.contacts[activeAccountId || ''] || [];
        if (conList.length === 0) return;
        const activeTId = store.activeThreadId;
        const sorted = [...conList].sort((a, b) => (b.last_message_time || 0) - (a.last_message_time || 0));
        const currentIdx = activeTId ? sorted.findIndex(c => c.contact_id === activeTId) : -1;
        let nextIdx: number;
        if (currentIdx === -1) {
          nextIdx = 0;
        } else {
          nextIdx = e.shiftKey ? currentIdx - 1 : currentIdx + 1;
          if (nextIdx < 0) nextIdx = sorted.length - 1;
          if (nextIdx >= sorted.length) nextIdx = 0;
        }
        if (nextIdx === currentIdx) return;
        const next = sorted[nextIdx];
        const zaloId = activeAccountId!;
        const contactId = next.contact_id;
        const threadType = next.contact_type === 'group' ? 1 : 0;

        // Opened exactly like a click in the list (ConversationList.handleSelect through openConversation): the first unread message
        // with its divider, the read state from what the chat window shows (useReadProgress), reported to the platform at once
        openConversation({ accountId: zaloId, threadId: contactId, threadType });
        return;
      }

      // ── For non-modified keys when in input, skip (let label shortcuts handle) ──
      if (isInInput && !e.ctrlKey && !e.metaKey) return;

      // ── Ctrl+ / Cmd+ shortcuts only ──
      if (!e.ctrlKey && !e.metaKey) return;

      // Ctrl + letter, without Shift / Alt: Ctrl+Shift+N is "Nhắn tin nhanh" (Quick message) (App); previously it also opened the Ctrl+N note
      if (!e.shiftKey && !e.altKey) switch (e.key.toLowerCase()) {
        case 'p': // Pin conversation locally
          e.preventDefault();
          e.stopPropagation();
          handlePinConversation();
          return;
        case 'k': // Focus conversation search (sidebar)
          e.preventDefault();
          e.stopPropagation();
          window.dispatchEvent(new CustomEvent('focus:conversationSearch'));
          return;
        case 'f': // Toggle message search in header
          e.preventDefault();
          e.stopPropagation();
          useAppStore.getState().toggleSearch();
          return;
        case 'n': // Conversation notes panel
          e.preventDefault();
          e.stopPropagation();
          useAppStore.getState().toggleNotesPanel();
          return;
        case 's': // Toggle AI Quick Panel
          e.preventDefault();
          e.stopPropagation();
          useAppStore.getState().toggleAIQuickPanel();
          return;
        case 'i': // Toggle conversation info panel
          e.preventDefault();
          e.stopPropagation();
          useAppStore.getState().toggleConversationInfo();
          return;
        case 't': // Toggle local labels row
          e.preventDefault();
          e.stopPropagation();
          toggleLocalLabels();
          return;
      }

      // ── Label shortcuts (toggle local labels by assigned shortcut) ──
      for (const label of localLabels) {
        if (label.shortcut && matchesShortcut(e, label.shortcut)) {
          e.preventDefault();
          e.stopPropagation();
          const exists = threadLocalLabelIds.has(label.id);
          const action = exists ? tr('Gỡ') : tr('Gắn');
          handleToggleLocalLabel(label).then((toggled) => {
            if (toggled) showNotification(tr('{{action}} nhãn "{{name}}" thành công', { action, name: label.name }), 'success');
          });
          return;
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeAccountId, activeThreadId, commentMode, handlePinConversation, showNotification, localLabels, threadLocalLabelIds, handleToggleLocalLabel]);

  /** Returns true if the string is a plain URL (no spaces, starts with http/https) */
  const isUrlOnly = (s: string): boolean => {
    const t = s.trim();
    if (!t || t.includes(' ') || t.includes('\n')) return false;
    return /^https?:\/\/.+\..+/.test(t);
  };

  /** Parse a message of the form: <url> + (optional text). Only accepted when the URL comes first, to avoid catching ordinary sentences by mistake. */
  const parseLinkWithCaption = (s: string): { url: string; caption: string } | null => {
    const t = s.trim();
    if (!t) return null;
    const m = t.match(/^(https?:\/\/\S+)(?:\s+|\n+)?([\s\S]*)$/i);
    if (!m) return null;
    const url = m[1].trim();
    const caption = (m[2] || '').trim();
    return { url, caption };
  };

  const buildQuotePayload = (msg: any): string | null => {
    if (!msg) return null;
    try {
      let content = msg.content || '';

      // Parse content into an object if it is a JSON string (files / links / images are stored as JSON strings in the DB)
      if (content && typeof content === 'string' && content.trim().startsWith('{')) {
        try {
          content = JSON.parse(content);
        } catch {
          // Keep as string if parse fails
        }
      }

      // KEEP content as an object if it was parsed - zca-js needs an object to:
      //   • prepareQMSGAttach() builds qmsgAttach correctly for groups (file/link/image)
      //   • qmsg: typeof content == "string" ? content : prepareQMSG(content)
      // Do NOT normalize chat.recommended → share.link: getClientMessageType() has no case
      // for share.link → returns 1 (webchat) instead of 38 → Zalo misreads the quote type.
      const msgType = msg.msg_type || 'webchat';

      const payload = {
        content,                              // object or string, JSON.stringify keeps the right type
        msgType,
        propertyExt: msg.property_ext ?? undefined,
        uidFrom: msg.sender_id || '',
        msgId: String(msg.msg_id || ''),
        cliMsgId: String(msg.cli_msg_id || msg.msg_id || ''),
        ts: String(msg.timestamp || Date.now()),   // TMessage.ts is a timestamp string in ms
        ttl: 0,
      };

      return JSON.stringify(payload);
    } catch (e) {
      console.error('[buildQuotePayload] Error:', e);
      return null;
    }
  };

  // ── Rich-text helpers ────────────────────────────────────────────────────────

  /**
   * Get the plain text from the contenteditable div (keeps newlines from <br> and block elements)
   */
  const getPlainText = (el: HTMLElement): string => {
    let result = '';
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        result += node.textContent || '';
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const tag = (node as HTMLElement).tagName.toLowerCase();
        if (tag === 'br') { result += '\n'; return; }
        node.childNodes.forEach(walk);
        if (tag === 'div' || tag === 'p') {
          // add a newline after a block if there is none yet
          if (result && !result.endsWith('\n')) result += '\n';
        }
      }
    };
    el.childNodes.forEach(walk);
    // remove the trailing newline at the end (contenteditable often adds a final <br>)
    return result.replace(/\n$/, '');
  };

  // A draft written from outside the renderer (public API saveDraft / deleteDraft, MCP draft_reply) for THIS conversation: shown at once.
  // The store already has it (useZaloEvents → applyDraftChanged), so it is also restored when the conversation is reopened. The box is
  // only swapped when it is empty or still shows the draft the store held before; anything else is the person's text and stays
  // (lib/chat/composer/externalDraft). Not an input event: no autosave, and no "typing" signal sent to the other person.
  useEffect(() => {
    const onExternalDraft = (e: Event) => {
      const detail = (e as CustomEvent<ExternalDraftDetail>).detail;
      const el = textareaRef.current;
      if (!detail || !el) return;
      const next = externalDraftTextForBox(detail, {
        ...draftTargetRef.current,
        boxText: getPlainText(el),
        editing: !!useChatStore.getState().editingMsg,
      });
      if (next === null) return;
      // The box now shows the stored draft: a pending autosave of the old text must not overwrite or delete it
      if (draftSaveTimerRef.current) { clearTimeout(draftSaveTimerRef.current); draftSaveTimerRef.current = null; }
      el.innerText = next;
      setText(next);
      prevTextRef.current = next;
      latestTextRef.current = next;
      setMentions([]);
      latestMentionsRef.current = [];
      setFmtRanges([]);
      latestFmtRangesRef.current = [];
      setActiveFmts(new Set());
      // The caret follows the new text only when the box already has focus: never pull focus away from another field
      if (document.activeElement === el) {
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
    };
    window.addEventListener(EXTERNAL_DRAFT_EVENT, onExternalDraft);
    return () => window.removeEventListener(EXTERNAL_DRAFT_EVENT, onExternalDraft);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Get the cursor (caret) position in the equivalent plain text
   */
  const getCaretOffset = (el: HTMLElement): { start: number; end: number } => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return { start: 0, end: 0 };
    const range = sel.getRangeAt(0);
    const preRange = document.createRange();
    preRange.selectNodeContents(el);
    preRange.setEnd(range.startContainer, range.startOffset);
    const start = preRange.toString().length;
    const end = start + range.toString().length;
    return { start, end };
  };

  /**
   * Rebuild the display HTML for the contenteditable from the plain text + fmtRanges.
   * Each character is placed in a span with the matching classes.
   * Simple approach: split the text into segments by the ranges.
   */
  const buildRichHtml = useCallback((plainText: string, ranges: Array<{ start: number; len: number; st: string }>): string => {
    if (!plainText) return '';
    const n = plainText.length;
    // Collect the styles at each character position
    const charStyles: Set<string>[] = Array.from({ length: n }, () => new Set<string>());
    for (const r of ranges) {
      const end = Math.min(r.start + r.len, n);
      for (let i = r.start; i < end; i++) {
        charStyles[i].add(r.st);
      }
    }

    // Merge characters with the same styles into segments
    const segments: Array<{ text: string; styles: Set<string> }> = [];
    let i = 0;
    while (i < n) {
      const cur = charStyles[i];
      let j = i + 1;
      while (j < n && setsEqual(charStyles[j], cur)) j++;
      segments.push({ text: plainText.slice(i, j), styles: cur });
      i = j;
    }

    return segments.map(seg => {
      const escaped = seg.text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br>');
      if (seg.styles.size === 0) return escaped;
      const styleMap: Record<string, string> = {
        b: 'font-weight:bold',
        i: 'font-style:italic',
        u: 'text-decoration:underline',
        s: 'text-decoration:line-through',
        c_db342e: 'color:#db342e',
        c_f27806: 'color:#f27806',
        c_f7b503: 'color:#f7b503',
        c_15a85f: 'color:#15a85f',
        f_13: 'font-size:13px', // px-ok: Zalo text format code sent with the message, not UI size
        f_18: 'font-size:18px', // px-ok: Zalo text format code sent with the message, not UI size
      };
      // Merge u and s
      const decorations: string[] = [];
      const cssStyles: string[] = [];
      for (const st of seg.styles) {
        if (st === 'u') decorations.push('underline');
        else if (st === 's') decorations.push('line-through');
        else if (styleMap[st]) cssStyles.push(styleMap[st]);
      }
      if (decorations.length) cssStyles.push(`text-decoration:${decorations.join(' ')}`);
      return `<span style="${cssStyles.join(';')}">${escaped}</span>`;
    }).join('');
  }, []);

  function setsEqual(a: Set<string>, b: Set<string>): boolean {
    if (a.size !== b.size) return false;
    for (const x of a) if (!b.has(x)) return false;
    return true;
  }

  /**
   * Put the caret in the contenteditable at a plain-text offset
   */
  const setCaretOffset = (el: HTMLElement, start: number, end: number) => {
    const createRangeAt = (offset: number): [Node, number] => {
      let remaining = offset;
      const walk = (node: Node): [Node, number] | null => {
        if (node.nodeType === Node.TEXT_NODE) {
          const len = node.textContent?.length || 0;
          if (remaining <= len) return [node, remaining];
          remaining -= len;
          return null;
        }
        if ((node as HTMLElement).tagName?.toLowerCase() === 'br') {
          if (remaining === 0) return [node.parentNode!, Array.from(node.parentNode!.childNodes).indexOf(node as ChildNode)];
          remaining -= 1;
          return null;
        }
        for (const child of Array.from(node.childNodes)) {
          const r = walk(child);
          if (r) return r;
        }
        return null;
      };
      return walk(el) || [el, el.childNodes.length];
    };
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    const [sNode, sOff] = createRangeAt(start);
    const [eNode, eOff] = createRangeAt(end);
    try {
      range.setStart(sNode, sOff);
      range.setEnd(eNode, eOff);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {}
  };

  /**
   * Apply formatting to the selected text.
   * With no selection, toggle the active state (applied when typing next: not supported yet).
   * With a selection: toggle the range in fmtRanges.
   */
  const applyFormat = (style: string) => {
    const el = textareaRef.current;
    if (!el) return;

    // Get the raw text (containing \u200B) to compute the \u200B offsets before / inside the selection
    const rawText = getPlainText(el);
    const { start: rawStart, end: rawEnd } = getCaretOffset(el);
    // Subtract the number of \u200B before the selection and inside it to get a "clean" position
    const zwspBefore = (rawText.slice(0, rawStart).match(/\u200B/g) || []).length;
    const zwspInSel  = (rawText.slice(rawStart, rawEnd).match(/\u200B/g) || []).length;
    const start  = rawStart - zwspBefore;
    const selLen = (rawEnd - rawStart) - zwspInSel;

    if (selLen === 0) {
      // Toggle the active state (shows a hint to the user)
      setActiveFmts(prev => {
        const next = new Set(prev);
        if (next.has(style)) next.delete(style); else next.add(style);
        return next;
      });
      el.focus();
      return;
    }

    // Check whether this range already exists (to toggle it off)
    const existingIdx = fmtRanges.findIndex(r => r.start === start && r.len === selLen && r.st === style);
    let newRanges: Array<{ start: number; len: number; st: string }>;
    if (existingIdx >= 0) {
      newRanges = fmtRanges.filter((_, i) => i !== existingIdx);
    } else {
      newRanges = [...fmtRanges, { start, len: selLen, st: style }];
    }
    setFmtRanges(newRanges);
    updateActiveFmtsAtPos(start + selLen, newRanges);

    // Rebuild the HTML from the text with \u200B REMOVED, to avoid piling up many \u200B
    const plain = rawText.replace(/\u200B/g, '');
    // Set innerHTML, then add an empty text node at the end so the cursor does not inherit the span style
    el.innerHTML = buildRichHtml(plain, newRanges);
    // Add a plain text node at the end (an anchor so typing next does not inherit the style)
    const anchor = document.createTextNode('\u200B');
    el.appendChild(anchor);

    // Put the cursor right AFTER the selection (in a plain text node, not inside a span)
    requestAnimationFrame(() => {
      const sel2 = window.getSelection();
      if (!sel2) return;
      // Find the last text node that is not inside a span (the anchor just created)
      const r2 = document.createRange();
      // the anchor is the last node of el
      r2.setStart(anchor, 0);
      r2.collapse(true);
      sel2.removeAllRanges();
      sel2.addRange(r2);
      el.focus();
    });
  };

  /** Update activeFmts based on the ranges that contain position pos */
  const updateActiveFmtsAtPos = (pos: number, ranges: Array<{ start: number; len: number; st: string }>) => {
    const active = new Set<string>();
    for (const r of ranges) {
      if (pos >= r.start && pos <= r.start + r.len) active.add(r.st);
    }
    setActiveFmts(active);
  };

  /**
   * Build the styles[] array from fmtRanges to send with the message.
   */
  const buildStyles = (): Array<{ start: number; len: number; st: string }> | undefined => {
    if (fmtRanges.length === 0) return undefined;
    return fmtRanges.length > 0 ? [...fmtRanges] : undefined;
  };

  /** Pictures that are files already (library, quick messages) wait in the strip like pasted ones. */
  const holdPictures = (pictures: Array<Omit<ClipboardImage, 'id'>>) =>
    setClipboardImages(prev => [...prev, ...pictures.map((picture, i) => ({ ...picture, id: `file_${Date.now()}_${prev.length + i}` }))]);

  const handleSelectQuickMessage = (item: QuickMessage, triggerPos?: number) => {
    const el = textareaRef.current;
    const pos = triggerPos ?? quickTriggerPos;
    if (!el || pos < 0) return;

    setShowQuickDropdown(false);
    setQuickFilter('');
    setQuickTriggerPos(-1);
    setQuickSelectedIdx(0);

    // Nothing goes under a post by itself: the pictures wait beside the text
    const localFiles = item._localMedia || [];
    if (commentThread && localFiles.length > 0) {
      const pictures = localFiles.filter(f => f.type === 'image');
      if (pictures.length < localFiles.length) showNotification(tr('Bình luận chỉ gửi kèm được ảnh'), 'info');
      holdPictures(pictures.map(f => ({ path: f.path, dataUrl: toLocalMediaUrl(f.path) })));
    }

    // ── If local media files are attached → preview all then send in background ──
    if (!commentThread && item._localMedia && item._localMedia.length > 0 && activeThreadId && activeAccountId) {
      // Remove the /keyword from text
      const cursorPos = getCaretOffset(el).start;
      const curText = getPlainText(el);
      const beforeSlash = curText.slice(0, pos);
      const afterCursor = curText.slice(cursorPos);
      const remaining = (beforeSlash + afterCursor).trim();
      setText(remaining);
      prevTextRef.current = remaining;
      latestTextRef.current = remaining;
      if (el) { el.textContent = remaining; }
      if (draftSaveTimerRef.current) { clearTimeout(draftSaveTimerRef.current); draftSaveTimerRef.current = null; }
      if (activeAccountId && draftThreadId && !useChatStore.getState().editingMsg) {
        if (remaining) setDraft(activeAccountId, draftThreadId, remaining);
        else clearDraft(activeAccountId, draftThreadId);
      }

      const auth = getAuth();
      if (!auth) return;

      const localMedia = item._localMedia;
      const msgTitle = item.message.title.trim();
      const threadId = activeThreadId;
      const threadType = activeThreadType;
      const accountId = activeAccountId;
      const now = Date.now();

      // ── Step 1: Create ALL temp messages upfront (preview immediately) ────
      // temp images (one batch msg)
      const imagePaths = localMedia.filter(f => f.type === 'image').map(f => f.path);
      const videoPaths = localMedia.filter(f => f.type === 'video').map(f => f.path);

      // temp id map: path/key → tempId (so we can remove each after send)
      const tempImgId = imagePaths.length > 0 ? `temp_img_${now}` : null;
      const tempVideoIds: Record<string, string> = {};
      const tempTextId = msgTitle ? `temp_txt_${now + 1}` : null;

      // Add temp image message
      if (imagePaths.length > 0 && tempImgId) {
        const localPathsImg: Record<string, string> = {};
        imagePaths.forEach((p, i) => { localPathsImg[`img_${i}`] = p; });
        addMessage(accountId, threadId, {
          msg_id: tempImgId,
          owner_zalo_id: accountId, thread_id: threadId, thread_type: threadType,
          sender_id: accountId,
          // show first image as preview content
          content: JSON.stringify({ href: `local-media:///${imagePaths[0].replace(/\\/g, '/')}`, width: 0, height: 0, totalCount: imagePaths.length }),
          msg_type: 'chat.photo',
          timestamp: now,
          is_sent: 1,
          status: 'sending',
          local_paths: JSON.stringify(localPathsImg),
          ...(activeTopicId ? { topic_id: activeTopicId } : {}),
        });
      }

      // Add temp video messages (one per video)
      videoPaths.forEach((vp, vi) => {
        const tid = `temp_vid_${now + 2 + vi}`;
        tempVideoIds[vp] = tid;
        addMessage(accountId, threadId, {
          msg_id: tid,
          owner_zalo_id: accountId, thread_id: threadId, thread_type: threadType,
          sender_id: accountId,
          content: JSON.stringify({ href: `local-media:///${vp.replace(/\\/g, '/')}` }),
          msg_type: 'chat.video.msg',
          timestamp: now + 2 + vi,
          is_sent: 1,
          status: 'sending',
          local_paths: JSON.stringify({ main: vp }),
          ...(activeTopicId ? { topic_id: activeTopicId } : {}),
        });
      });

      // Add temp text message
      if (msgTitle && tempTextId) {
        addMessage(accountId, threadId, {
          msg_id: tempTextId,
          owner_zalo_id: accountId, thread_id: threadId, thread_type: threadType,
          sender_id: accountId,
          content: msgTitle,
          msg_type: 'text',
          timestamp: now + 2 + videoPaths.length,
          is_sent: 1,
          status: 'sending',
          ...(activeTopicId ? { topic_id: activeTopicId } : {}),
        });
      }

      // ── Step 2: Send sequentially in background (no UI block) ────────────
      // Note: multiple quick messages on DIFFERENT threads run in parallel naturally
      // since each call is independent. Within THIS thread they run sequentially below.
      (async () => {
        try {
          // Send images batch
          if (imagePaths.length > 0 && tempImgId) {
            try {
              const ch = activeContact?.channel || CHANNEL.ZALO;
              if (isNonZalo(ch)) {
                // Telegram = one album / Facebook = one batch upload, not a message per photo
                await channelIpc.sendAttachments(ch, {
                  accountId,
                  threadId,
                  threadType: threadType as any,
                  topicRootMessageId: activeTopicId || undefined,
                  filePaths: imagePaths,
                  fileType: 'image',
                });
              } else {
                await ipc.zalo?.sendImages({ auth, threadId, type: threadType, filePaths: imagePaths });
              }
              removeMessage(accountId, threadId, tempImgId);
              markReplied(accountId, threadId);
            } catch (e: any) {
              showNotification(tr('Gửi ảnh thất bại: {{message}}', { message: e.message }), 'error');
              removeMessage(accountId, threadId, tempImgId);
            }
          }

          // Send videos one by one
          for (const videoPath of videoPaths) {
            const tempVidId = tempVideoIds[videoPath];
            try {
              const metaRes = await ipc.file?.getVideoMeta?.({ filePath: videoPath });
              let thumbPath: string = metaRes?.thumbPath || '';
              const duration: number = metaRes?.duration || 0;
              const width: number = metaRes?.width || 0;
              const height: number = metaRes?.height || 0;

              if (!thumbPath) {
                const seekSec = duration > 2 ? 1 : 0;
                const dataUrl = await extractVideoThumbViaCanvas(videoPath, seekSec);
                if (dataUrl && dataUrl.length > 100) {
                  const saveRes = await ipc.file?.saveTempBlob?.({ base64: dataUrl, ext: 'jpg' });
                  if (saveRes?.success && saveRes?.filePath) thumbPath = saveRes.filePath;
                }
              }

              const ch = activeContact?.channel || CHANNEL.ZALO;
              if (isNonZalo(ch)) {
                await channelIpc.sendVideo(ch, {
                  accountId,
                  threadId,
                  threadType,
                  topicRootMessageId: activeTopicId || undefined,
                  filePath: videoPath,
                  body: '',
                });
              } else {
                let thumbUrl = '';
                if (thumbPath) {
                  const uploadRes = await ipc.zalo?.uploadVideoThumb?.({ auth, thumbPath, threadId, type: threadType });
                  const resp = uploadRes?.response;
                  thumbUrl = resp?.normalUrl || resp?.hdUrl || resp?.url || resp?.thumbUrl || resp?.fileUrl || resp?.href || '';
                }
                const uploadVideoRes = await ipc.zalo?.uploadVideoFile?.({ auth, videoPath, threadId, type: threadType });
                const videoUrl: string = uploadVideoRes?.response?.fileUrl || '';
                if (!videoUrl) throw new Error(tr('Upload video thất bại'));
                await ipc.zalo?.sendVideo({
                  auth,
                  options: {
                    videoUrl,
                    thumbnailUrl: thumbUrl || videoUrl,
                    duration: duration ? duration * 1000 : undefined,
                    width: width || undefined,
                    height: height || undefined,
                  },
                  threadId,
                  type: threadType,
                });
              }
              removeMessage(accountId, threadId, tempVidId);
              markReplied(accountId, threadId);
            } catch (e: any) {
              showNotification(tr('Gửi video thất bại: {{message}}', { message: e.message }), 'error');
              removeMessage(accountId, threadId, tempVidId);
            }
          }

          // Send text
          if (msgTitle && tempTextId) {
            try {
              const ch = activeContact?.channel || CHANNEL.ZALO;
              if (isTelegramUser(ch) && activeTopicId && !isTelegramForumGeneral(activeTopicId)) {
                const result = await (getAdapter('telegram_user') as any).sendTopicMessage({
                  accountId,
                  threadId,
                  topicId: activeTopicId,
                  text: msgTitle,
                });
                if (!result?.success) throw new Error(result?.error || tr('Gửi tin nhắn Telegram thất bại'));
              } else if (isNonZalo(ch)) {
                const sendResult = await channelIpc.sendMessage(ch, {
                  accountId,
                  threadId,
                  threadType: threadType as any,
                  body: msgTitle,
                });
                if (!sendResult?.success) throw new Error(sendResult?.error || tr('Gửi tin nhắn thất bại'));
              } else {
                await ipc.zalo?.sendMessage({ auth, threadId, type: threadType, message: msgTitle });
              }
              removeMessage(accountId, threadId, tempTextId);
              markReplied(accountId, threadId);
            } catch (e: any) {
              showNotification(tr('Gửi tin nhắn thất bại: {{message}}', { message: e.message }), 'error');
              removeMessage(accountId, threadId, tempTextId);
            }
          }
        } catch (err: any) {
          showNotification(tr('Gửi tin nhắn nhanh thất bại: {{message}}', { message: err.message }), 'error');
        } finally {
          textareaRef.current?.focus();
        }
      })();
      return;
    }

    // ── No local media: just insert title text into editor ─────────────────
    const cursorPos = getCaretOffset(el).start;
    const curText = getPlainText(el);
    const beforeSlash = curText.slice(0, pos);
    const afterCursor = curText.slice(cursorPos);
    const newText = beforeSlash + item.message.title + afterCursor;
    const newCursorPos = pos + item.message.title.length;
    setText(newText);
    prevTextRef.current = newText;
    latestTextRef.current = newText;
    el.textContent = newText;
    if (draftSaveTimerRef.current) { clearTimeout(draftSaveTimerRef.current); draftSaveTimerRef.current = null; }
    if (activeAccountId && draftThreadId && !useChatStore.getState().editingMsg) {
      const trimmed = cleanDraftText(newText);
      if (trimmed) setDraft(activeAccountId, draftThreadId, trimmed);
      else clearDraft(activeAccountId, draftThreadId);
    }
    setTimeout(() => {
      el.focus();
      setCaretOffset(el, newCursorPos, newCursorPos);
    }, 0);
  };

  /** Called when the user clicks an item in QuickMessageManagerPanel.
   *  Clears the editor → calls handleSelectQuickMessage with triggerPos=0 (from the start). */
  const handleSelectFromPanel = (item: QuickMessage) => {
    setShowQuickManager(false);
    const el = textareaRef.current;
    if (el) {
      el.innerHTML = '';
      prevTextRef.current = '';
    }
    setText('');
    setFmtRanges([]);
    setActiveFmts(new Set());
    // triggerPos=0: treat entire (now-empty) editor as the trigger region
    handleSelectQuickMessage(item, 0);
  };

  const handleSelectMention = (member: { userId: string; displayName: string; avatar: string; username?: string }) => {
    const el = textareaRef.current;
    if (!el || mentionTriggerPos < 0) return;
    const curText = getPlainText(el);
    // Clicking an item moves browser selection into the dropdown before
    // onClick runs. Use the trigger + typed query captured while editing,
    // never the now-invalid DOM caret.
    const mentionEnd = mentionTriggerPos + 1 + mentionSearch.length;
    // mentionTriggerPos is the position of the typed '@' → skip it when splicing
    const beforeAt = curText.slice(0, mentionTriggerPos);
    const afterCursor = curText.slice(mentionEnd);
    // Telegram: use @username if there is one, otherwise use displayName
    // Zalo: use displayName
    const isTelegram = isTelegramUser(activeContact?.channel) || isTelegramBot(activeContact?.channel);
    const mentionLabel = member.displayName.startsWith('@')
      ? member.displayName
      : (isTelegram && member.username)
        ? `@${member.username}`
        : `@${member.displayName}`;
    const mentionText = `${mentionLabel} `;
    const newText = beforeAt + mentionText + afterCursor;
    // pos = position of '@' in the new text, len = length of the mention label (not counting the trailing space)
    const newMention = { uid: member.userId, pos: mentionTriggerPos, len: mentionLabel.length, text: mentionLabel };
    setText(newText);
    setMentions(prev => [...prev, newMention]);
    prevTextRef.current = newText;
    setShowMentionDropdown(false);
    setMentionSearch('');
    setMentionTriggerPos(-1);
    setMentionSelectedIdx(0);
    const newCursorPos = mentionTriggerPos + mentionText.length;
    el.textContent = newText;
    setTimeout(() => {
      el.focus();
      setCaretOffset(el, newCursorPos, newCursorPos);
    }, 0);
  };

  const handleSend = async () => {
    const el = textareaRef.current;
    const msgText = el ? getPlainText(el).replace(/\u200B/g, '').trim() : '';
    const hasText = !!msgText;
    const hasImages = clipboardImages.length > 0;
    if (!hasText && !hasImages) return;
    if (!activeThreadId || !activeAccountId || sending) return;
    const auth = getAuth();
    if (!auth) return;

    // WhatsApp refuses a text over 65536 characters: keep the text in the box and say why
    if (isWhatsApp(activeContact?.channel) && isWaTextTooLong(msgText)) {
      showNotification(tr('Tin nhắn quá dài: WhatsApp nhận tối đa {{max}} ký tự', { max: WA_TEXT_LIMIT }), 'error');
      return;
    }

    // Instagram refuses a text over 1000 characters: keep the text in the box and say why
    if (isInstagram(activeContact?.channel) && isIgTextTooLong(msgText)) {
      showNotification(tr('Tin nhắn quá dài: Instagram nhận tối đa {{max}} ký tự', { max: IG_TEXT_LIMIT }), 'error');
      return;
    }

    // The private message before this one is still on its way
    if (privateTo && !editingMsg && useFbpPostStore.getState().privateSending[fbpThreadKey(activeAccountId, activeThreadId)]) return;
    // Comments of a Page: a longer limit in public, no pictures in private
    const refusal = commentThread ? commentRefusal(msgText, clipboardImages.length, !!privateTo && !editingMsg) : '';
    if (refusal) {
      showNotification(refusal, 'error');
      return;
    }

    // Same for a Facebook Page
    if (!commentThread && isFacebookPage(activeContact?.channel) && fbpTextCounter(msgText).over) {
      showNotification(tr('Tin nhắn quá dài: Facebook Page nhận tối đa {{max}} ký tự', { max: FBP_MAX_TEXT }), 'error');
      return;
    }

    // ── Edit mode of a comment: the text stays in the box until Facebook took it ──
    if (editingMsg && commentThread) {
      if (hasImages) {
        showNotification(tr('Sửa bình luận chỉ đổi được chữ. Bạn bỏ ảnh ra rồi lưu lại.'), 'error');
        return;
      }
      setSending(true);
      const saved = await editComment({ accountId: activeAccountId, id: String(editingMsg.msg_id) }, msgText);
      setSending(false);
      // Another conversation may be open by now, with a text of its own in the box
      if (saved && useChatStore.getState().editingMsg === editingMsg) {
        setEditingMsg(null);
        if (el) { el.innerHTML = ''; }
        setText('');
      }
      return;
    }

    // ── Edit mode: call editMessage instead of sendMessage ────────────────
    if (editingMsg && hasText && !hasImages) {
      try {
        setSending(true);
        // Strip tg_ prefix for Telegram topic messages
        const rawMsgId = editingMsg.msg_id?.replace(/^tg_/, '') || editingMsg.msg_id;
        console.log(`[MessageInput] Edit msg: channel=${activeContact?.channel} msgId=${rawMsgId} chatId=${activeThreadId}`);
        if (isTelegramBot(activeContact?.channel)) {
          const res = await ipc.telegram?.editMessage({ accountId: activeAccountId, chatId: activeThreadId, messageId: rawMsgId, text: msgText });
          // The text was sent back unchanged: Telegram has nothing to edit, and neither does the user need an error
          if (/message is not modified/i.test(res?.error || '')) return;
          if (!res?.success) {
            showNotification(tr('Sửa tin nhắn thất bại: {{v1}}', { v1: (res?.error || 'Unknown error') }), 'error');
            return;
          }
        } else if (isTelegramUser(activeContact?.channel)) {
          const res = await (ipc as any).telegramUser?.editMessage({ accountId: activeAccountId, chatId: activeThreadId, messageId: rawMsgId, text: msgText });
          console.log(`[MessageInput] Telegram editMessage result:`, JSON.stringify(res));
          if (res && !res.success) {
            showNotification(tr('Sửa tin nhắn thất bại: {{v1}}', { v1: (res.error || 'Unknown error') }), 'error');
            return;
          }
        } else if (isFacebook(activeContact?.channel)) {
          const res: any = await ipc.fb?.editMessage({ accountId: activeAccountId, messageId: rawMsgId, text: msgText });
          if (res && res.success === false) {
            showNotification(tr('Sửa tin nhắn thất bại: {{v1}}', { v1: (res.error || 'Unknown error') }), 'error');
            return;
          }
        } else if (isWhatsApp(activeContact?.channel)) {
          // WhatsApp edits text only, within 15 minutes of sending
          if (!canEditWaMessage(editingMsg)) {
            showNotification(tr('WhatsApp chỉ cho sửa tin trong {{min}} phút sau khi gửi', { min: WA_EDIT_WINDOW_MS / 60000 }), 'error');
            return;
          }
          const waEdit = buildWaTextPayload({ mentions, styles: buildStyles() });
          const res = await waIpc.editMessage({
            accountId: activeAccountId, threadId: activeThreadId, msgId: rawMsgId, fromMe: true, text: msgText,
            ...(waEdit.styles ? { styles: waEdit.styles } : {}), ...(waEdit.mentions.length ? { mentions: waEdit.mentions } : {}),
          });
          if (isWaFailure(res)) {
            showNotification(tr('Sửa tin nhắn thất bại: {{v1}}', { v1: res.error || 'Unknown error' }), 'error');
            return;
          }
        }
        else if (isInstagram(activeContact?.channel)) {
          // Instagram edits text only, within 15 minutes of sending and at most 5 times
          const blocked = igEditBlockedReason(editingMsg);
          if (blocked) {
            showNotification(blocked === 'count'
              ? tr('Instagram chỉ cho sửa một tin tối đa {{count}} lần', { count: IG_MAX_EDITS })
              : tr('Instagram chỉ cho sửa tin trong {{min}} phút sau khi gửi', { min: IG_EDIT_WINDOW_MS / 60000 }), 'error');
            return;
          }
          const igRes: any = await igIpc.editMessage({ accountId: activeAccountId, threadId: activeThreadId, msgId: rawMsgId, text: msgText });
          const igError = igFailure(igRes);
          if (igError) {
            showNotification(tr('Sửa tin nhắn thất bại: {{v1}}', { v1: igError }), 'error');
            return;
          }
        }
        // Update local message content
        useChatStore.getState().updateMessageEdit(activeAccountId, activeThreadId, rawMsgId, msgText, (editingMsg.is_edited || 0) + 1, Date.now());
        showNotification(tr('Đã sửa tin nhắn'), 'success');
      } catch (e: any) {
        showNotification(tr('Sửa tin nhắn thất bại: {{v1}}', { v1: (e?.message || e) }), 'error');
      } finally {
        setSending(false);
        setEditingMsg(null);
        if (el) { el.innerHTML = ''; }
        setText('');
      }
      return;
    }

    const quotePayload = buildQuotePayload(replyTo);

    // Clear textarea immediately for instant visual feedback.
    // justSentRef prevents handleEditorInput from processing the resulting input event.
    justSentRef.current = true;
    if (el) { el.innerHTML = ''; }
    // Defer React state resets to next microtask (safety net for IME compositionend on macOS)
    const doClear = () => {
      setText('');
      prevTextRef.current = '';
      latestTextRef.current = '';
      setMentions([]);
      latestMentionsRef.current = [];
      setFmtRanges([]);
      latestFmtRangesRef.current = [];
      setActiveFmts(new Set());
      // Reset flag after a short delay so any trailing input events are ignored
      setTimeout(() => { justSentRef.current = false; }, 50);
    };
    setTimeout(doClear, 0);
    const imagesToSend = [...clipboardImages];
    setClipboardImages([]);
    latestImagesRef.current = [];
    setSending(true);
    // ── Cancel pending debounced draft save to prevent re-saving stale draft ──
    if (draftSaveTimerRef.current) { clearTimeout(draftSaveTimerRef.current); draftSaveTimerRef.current = null; }
    // Clear the draft when the message is sent
    if (activeAccountId && activeThreadId) {
      clearDraft(activeAccountId, draftThreadId || activeThreadId);
      clearComposerDraft(composerDraftKey(activeAccountId, draftThreadId || activeThreadId));
    }

    /** Not sent: the text goes back where it was typed, before what was typed there since. */
    const giveBack = () => {
      const now = draftTargetRef.current;
      const box = now.accountId === activeAccountId && now.threadId === draftThreadId ? textareaRef.current : null;
      const since = box ? getPlainText(box) : useChatStore.getState().drafts[`${activeAccountId}_${draftThreadId}`] || '';
      const both = [msgText, since.replace(/\u200B/g, '').trim()].filter(Boolean).join('\n');
      if (!box) {
        setDraft(activeAccountId, draftThreadId!, both);
        prependComposerDraftImages(composerDraftKey(activeAccountId, draftThreadId), imagesToSend);
        return;
      }
      box.innerText = both;
      setText(both);
      prevTextRef.current = both;
      latestTextRef.current = both;
      setClipboardImages(prev => [...imagesToSend, ...prev]);
    };

    try {
      // ── Comments of a Facebook Page ──────────────────────────────────
      if (commentThread && privateTo) {
        // Not waited for: other conversations go on meanwhile
        void sendInPrivate(activeAccountId, activeThreadId, privateTo, msgText).then(sent => { if (!sent) giveBack(); });
        return;
      }
      if (commentThread) {
        const pictures = await saveCommentPictures(imagesToSend).catch((err) => { giveBack(); throw err; });
        sendComments({ accountId: activeAccountId, threadId: activeThreadId, text: msgText, pictures, quote: quotePayload });
        finishReply(replyTo);
        return;
      }

      // ── Send clipboard images first ──────────────────────────────────
      if (imagesToSend.length > 0) {
        // Save each blob to a temp file, then send as a batch
        const tempPaths: string[] = [];
        for (const img of imagesToSend) {
          const ext = img.blob.type.split('/')[1] || 'png';
          const res = await ipc.file?.saveTempBlob({ base64: img.dataUrl, ext });
          if (res?.success && res.filePath) tempPaths.push(res.filePath);
        }
        if (tempPaths.length > 0) {
          const ch = activeContact?.channel || CHANNEL.ZALO;
          const imgBatchTempId = generateTempId();
          addMessage(activeAccountId, activeThreadId, {
            msg_id: imgBatchTempId, owner_zalo_id: activeAccountId, thread_id: activeThreadId,
            thread_type: activeThreadType, sender_id: activeAccountId, content: '',
            msg_type: 'image', timestamp: Date.now(), is_sent: 1, status: 'sending',
            send_status: 'sending', temp_id: imgBatchTempId, media_type: 'image', channel: ch as any,
            ...(activeTopicId ? { topic_id: activeTopicId } : {}),
            attachments: JSON.stringify(tempPaths.map(fp => ({ type: 'image', localPath: fp }))),
            local_paths: JSON.stringify(tempPaths.reduce((acc, fp, i) => ({ ...acc, [`img${i}`]: fp }), {})),
          });
          let batchReplyToMsgId: string | undefined;
          if (quotePayload) {
            try { const q = JSON.parse(quotePayload); batchReplyToMsgId = q.msgId; } catch {}
          }
          messageQueue.enqueue({
            tempId: imgBatchTempId, zaloId: activeAccountId, threadId: activeThreadId,
            threadType: activeThreadType, channel: ch as any,
            sendFn: async () => {
              try {
                if (isTelegram(ch) || isWhatsApp(ch) || isInstagram(ch) || isFacebookPage(ch)) {
                  // ONE album for the whole batch (Telegram groups up to 10 media per album). Sending a photo per
                  // message looked like spam and pushed the chat up by N bubbles.
                  const batch = await channelIpc.sendAttachments(ch, {
                    accountId: activeAccountId!, threadId: activeThreadId, threadType: activeThreadType,
                    topicRootMessageId: activeTopicId || undefined, filePaths: tempPaths, fileType: 'image',
                    // With text, the text message carries the quote (as on Zalo); in a forum topic / comment thread both do
                    ...((activeTopicId || !hasText) && quotePayload ? { quote: quotePayload } : {}),
                  });
                  if (!batch?.success) return { success: false, uncertain: !!batch?.uncertain, error: batch?.error || tr('Gửi ảnh Telegram thất bại') };
                  return { success: true, msgId: batch.messageId };
                } else if (isFacebook(ch)) {
                  const batchRes = await ipc.fb?.sendAttachments({
                    accountId: activeAccountId!, threadId: activeThreadId, filePaths: tempPaths,
                    typeChat: activeThreadType === 0 ? 'user' : null,
                    ...(batchReplyToMsgId ? { replyToMessageId: batchReplyToMsgId } : {}),
                  });
                  if (!batchRes?.success) return { success: false, error: batchRes?.error || tr('Gửi ảnh Facebook thất bại') };
                  return { success: true, msgId: (batchRes as any)?.messageId };
                } else if (!isZalo(ch)) {
                  return { success: false, error: tr('Kênh này chưa hỗ trợ gửi ảnh') };
                } else {
                  const res = await ipc.zalo?.sendImages({
                    auth, threadId: activeThreadId, type: activeThreadType, filePaths: tempPaths,
                    ...(!hasText && quotePayload ? { quote: quotePayload } : {}),
                  });
                  return { success: true, ...extractMsgIdFromResponse(res, 'zalo') };
                }
              } catch (err: any) { return { success: false, error: err?.message || String(err) }; }
            },
            onSuccess: () => {
              messageQueue.registerImageBatch(
                imgBatchTempId, activeAccountId, activeThreadId, tempPaths.length,
                () => { removeMessage(activeAccountId, activeThreadId, imgBatchTempId); },
              );
            },
          });
        }
      }

      // ── Send the contact card if there is a phone number suggestion ──────────────────────
      const cardToSend = contactCardSuggestion;
      if (cardToSend) {
        try {
          await ipc.zalo?.sendCard({
            auth,
            options: { userId: cardToSend.userId, phoneNumber: cardToSend.phone },
            threadId: activeThreadId,
            type: activeThreadType,
            ...(quotePayload ? { quote: quotePayload } : {}),
          });
        } catch (err: any) {
          showNotification(tr('Gửi danh thiếp thất bại: {{message}}', { message: err.message }), 'error');
        }
        // Clear suggestion after sending card
        setContactCardSuggestion(null);
        setContactCardLoading(false);
        lastDetectedPhoneRef.current = '';
        if (quotePayload) finishReply(replyTo);
      }

      // Clear suggestion also when sending with the phone text
      if (contactCardSuggestion && hasText) {
        setContactCardSuggestion(null);
        setContactCardLoading(false);
        lastDetectedPhoneRef.current = '';
      }

      // If there is only a contact card (no text, no image) → done
      if (!hasText && !cardToSend) {
        if (quotePayload) finishReply(replyTo);
        setSending(false);
        textareaRef.current?.focus();
        return;
      }
      // If only had card (no text, no images) → done
      if (!hasText && !hasImages) {
        setSending(false);
        textareaRef.current?.focus();
        return;
      }

      // ── Use sendLink only for a plain URL, so it is not split into 2 messages (text + link) ──
      const linkPayload = parseLinkWithCaption(msgText);
      if (linkPayload && !linkPayload.caption && isUrlOnly(msgText)) {
        const ch = activeContact?.channel || CHANNEL.ZALO;
        const linkTempId = generateTempId();
        addMessage(activeAccountId, activeThreadId, {
          msg_id: linkTempId, owner_zalo_id: activeAccountId, thread_id: activeThreadId,
          thread_type: activeThreadType, sender_id: activeAccountId, content: msgText,
          msg_type: 'text', timestamp: Date.now(), is_sent: 1, status: 'sending',
          send_status: 'pending', temp_id: linkTempId, media_type: 'link',
          ...(activeTopicId ? { topic_id: activeTopicId } : {}),
        });
        messageQueue.enqueue({
          tempId: linkTempId,
          zaloId: activeAccountId,
          threadId: activeThreadId,
          threadType: activeThreadType,
          channel: ch as any,
          sendFn: async () => {
            try {
              if (isTelegramUser(ch) && activeTopicId && !isTelegramForumGeneral(activeTopicId)) {
                const r = await ((await import('@/lib/channels/adapters/registry')).getAdapter('telegram_user') as any)
                  .sendTopicMessage({ accountId: activeAccountId, threadId: activeThreadId, topicId: activeTopicId, text: msgText, replyToMsgId: quotedMessageId(quotePayload) });
                if (!r?.success) return { success: false, error: r?.error || tr('Gửi link Telegram thất bại') };
                return { success: true, msgId: r?.messageId };
              } else if (isNonZalo(ch)) {
                const r = await channelIpc.sendMessage(ch, { accountId: activeAccountId, threadId: activeThreadId, body: msgText, threadType: activeThreadType, quote: quotePayload });
                if (!r?.success) return { success: false, error: r?.error || tr('Gửi tin nhắn Facebook thất bại') };
                return { success: true, msgId: (r as any)?.messageId };
              } else {
                const res = await ipc.zalo?.sendLink({
                  auth, url: linkPayload.url, threadId: activeThreadId, type: activeThreadType,
                  ...(quotePayload ? { quote: quotePayload } : {}),
                });
                return { success: true, ...extractMsgIdFromResponse(res, 'zalo') };
              }
            } catch (err: any) {
              return { success: false, error: err?.message || String(err) };
            }
          },
        });
        if (quotePayload) finishReply(replyTo);
        setSending(false); textareaRef.current?.focus(); return;
      }

      // ── Send a normal text message ─────────────────────────────
      const activeChannel = activeContact?.channel || CHANNEL.ZALO;

      if (isNonZalo(activeContact?.channel)) {
        // Non-Zalo: route through channelIpc facade → enqueue
        const fbTempId = generateTempId();
        setReplyTo(null);
        addMessage(activeAccountId, activeThreadId, {
          msg_id: fbTempId, owner_zalo_id: activeAccountId, thread_id: activeThreadId,
          thread_type: activeThreadType, sender_id: activeAccountId, content: msgText,
          msg_type: 'text', timestamp: Date.now(), is_sent: 1, status: 'sending', channel: activeChannel as any,
          send_status: 'pending', temp_id: fbTempId, media_type: 'text',
          ...(activeTopicId ? { topic_id: activeTopicId } : {}),
          // Encrypted Messenger chat with disappearing messages on: the message is sent with the timer (clock next to the time)
          ...(Number((activeContact as any)?.fb_disappearing_ttl) > 0 ? { ttl: Number((activeContact as any).fb_disappearing_ttl) } : {}),
          ...(quotePayload ? { quote_data: quotePayload } : {}),
          // The comments section draws the quote from reply_to_id → the comment being sent also shows up right away
          ...(commentMode && quotedMessageId(quotePayload) ? { reply_to_id: quotedMessageId(quotePayload) } : {}),
        });
        messageQueue.enqueue({
          tempId: fbTempId,
          zaloId: activeAccountId,
          threadId: activeThreadId,
          threadType: activeThreadType,
          channel: activeChannel as any,
          sendFn: async () => {
            try {
              // WhatsApp: formatting (*bold*, _italic_, ~strike~), real @mentions and @all go straight to wa:sendText
              const waPayload = isWhatsApp(activeChannel) ? buildWaTextPayload({ mentions, styles: buildStyles(), quote: quotePayload }) : null;
              const res = waPayload
                ? await (async () => {
                  const r = await waIpc.sendText({
                    accountId: activeAccountId, threadId: activeThreadId, text: msgText,
                    ...(waPayload.mentions.length ? { mentions: waPayload.mentions } : {}),
                    ...(waPayload.mentionAll ? { mentionAll: true } : {}),
                    ...(waPayload.styles ? { styles: waPayload.styles } : {}),
                    ...(waPayload.replyTo ? { replyTo: waPayload.replyTo } : {}),
                  });
                  return isWaFailure(r) ? { success: false, error: r.error } : { success: true, messageId: r.messageId || r.msgId };
                })()
                : isTelegramUser(activeChannel) && activeTopicId && !isTelegramForumGeneral(activeTopicId)
                ? await ((await import('@/lib/channels/adapters/registry')).getAdapter('telegram_user') as any)
                  .sendTopicMessage({
                    accountId: activeAccountId, threadId: activeThreadId, topicId: activeTopicId, text: msgText,
                    replyToMsgId: quotedMessageId(quotePayload),
                    ...(mentions.length > 0 ? { mentions } : {}),
                  })
                : await channelIpc.sendMessage(activeChannel, {
                  accountId: activeAccountId,
                  threadId: activeThreadId,
                  body: msgText,
                  threadType: activeThreadType,
                  quote: quotePayload,
                  ...((isTelegram(activeChannel) || isFacebook(activeChannel)) && mentions.length > 0 ? { mentions } : {}),
                });
              if (!res?.success) {
                return { success: false, uncertain: !!res?.uncertain, msgId: res?.messageId, error: res?.error || tr('Gửi tin nhắn Facebook thất bại') };
              }
              return { success: true, msgId: res?.messageId };
            } catch (err: any) {
              return { success: false, error: err?.message || String(err) };
            }
          },
          onSuccess: () => {
            if (activeAccountId) markReplied(activeAccountId, activeThreadId);
          },
        });
      } else {
      // Zalo path (unchanged)
      const rawStyles = buildStyles();

      // Normalize the style ranges: clamp start/len to [0, msgText.length]
      // This handles the case where \u200B is selected too (Ctrl+A / Shift+End)
      // which makes len exceed the real length of msgText → the Zalo API rejects the request.
      const styles = rawStyles
        ?.map(s => {
          const clampedStart = Math.min(s.start, msgText.length);
          const clampedLen   = Math.min(s.len, msgText.length - clampedStart);
          return clampedLen > 0 ? { ...s, start: clampedStart, len: clampedLen } : null;
        })
        .filter((s): s is { start: number; len: number; st: string } => s !== null);
      const finalStyles = styles && styles.length > 0 ? styles : undefined;

      // Styled messages arrive from Zalo as webchat/RTF → match that format in temp msg
      // so (a) the preview renders with bold/italic and (b) the self-echo dedup succeeds.
      const isStyled = !!(finalStyles && finalStyles.length > 0);
      const tempContent = isStyled
        ? JSON.stringify({ action: 'rtf', title: msgText, params: { styles: finalStyles } })
        : msgText;
      const tempMsgType = isStyled ? 'webchat' : 'text';
      const tempId = generateTempId();
      setReplyTo(null);
      addMessage(activeAccountId, activeThreadId, {
        msg_id: tempId, owner_zalo_id: activeAccountId, thread_id: activeThreadId,
        thread_type: activeThreadType, sender_id: activeAccountId, content: tempContent,
        msg_type: tempMsgType, timestamp: Date.now(), is_sent: 1, status: 'sending',
        send_status: 'pending', temp_id: tempId, media_type: 'text',
      });
      // Enqueue into MessageQueue: does not block, the input is ready for the next message
      messageQueue.enqueue({
        tempId,
        zaloId: activeAccountId,
        threadId: activeThreadId,
        threadType: activeThreadType,
        channel: 'zalo',
        sendFn: async () => {
          try {
            const res = await ipc.zalo?.sendMessage({
              auth, threadId: activeThreadId, type: activeThreadType, message: msgText,
              ...(quotePayload ? { quote: quotePayload } : {}),
              ...(mentions.length > 0 ? { mentions } : {}),
              ...(finalStyles ? { styles: finalStyles } : {}),
            });
            return { success: true, ...extractMsgIdFromResponse(res, 'zalo') };
          } catch (err: any) {
            return { success: false, error: err?.message || String(err) };
          }
        },
        onSuccess: () => {
          if (activeAccountId) markReplied(activeAccountId, activeThreadId);
        },
      });
      } // end else (Zalo path)
    } catch (err: any) {
      showNotification(tr('Gửi thất bại: {{message}}', { message: err.message }), 'error');
    } finally {
      setSending(false);
      textareaRef.current?.focus();
    }
  };

  const handleSendLike = async () => {
    const auth = getAuth();
    if (!auth || !activeThreadId || !activeAccountId) return;
    const ch = activeContact?.channel || CHANNEL.ZALO;
    const likeTempId = generateTempId();
    addMessage(activeAccountId, activeThreadId, {
      msg_id: likeTempId, owner_zalo_id: activeAccountId, thread_id: activeThreadId,
      thread_type: activeThreadType, sender_id: activeAccountId, content: '👍',
      msg_type: 'text', timestamp: Date.now(), is_sent: 1, status: 'sending',
      send_status: 'pending', temp_id: likeTempId, media_type: 'text',
      ...(activeTopicId ? { topic_id: activeTopicId } : {}),
    });
    messageQueue.enqueue({
      tempId: likeTempId,
      zaloId: activeAccountId,
      threadId: activeThreadId,
      threadType: activeThreadType,
      channel: ch as any,
      sendFn: async () => {
        try {
          if (isTelegramUser(ch) && activeTopicId && !isTelegramForumGeneral(activeTopicId)) {
            const result = await (getAdapter('telegram_user') as any).sendTopicMessage({
              accountId: activeAccountId,
              threadId: activeThreadId,
              topicId: activeTopicId,
              text: '👍',
            });
            if (!result?.success) return { success: false, error: result?.error || tr('Gửi thất bại') };
            return { success: true, msgId: result.messageId };
          } else if (isNonZalo(ch)) {
            const res = await channelIpc.sendMessage(ch, { accountId: activeAccountId, threadId: activeThreadId, body: '👍', threadType: activeThreadType });
            if (!res?.success) return { success: false, uncertain: !!res?.uncertain, msgId: res?.messageId, error: res?.error || tr('Gửi thất bại') };
            return { success: true, msgId: res?.messageId };
          } else {
            const res = await ipc.zalo?.sendMessage({ auth, threadId: activeThreadId, type: activeThreadType, message: '👍' });
            return { success: true, ...extractMsgIdFromResponse(res, 'zalo') };
          }
        } catch (err: any) {
          return { success: false, error: err?.message || String(err) };
        }
      },
    });
  };

  const handleSendImage = async () => {
    const auth = getAuth();
    if (!auth || !activeThreadId) return;
    const result = await ipc.file?.openDialog({
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'] }],
      multiSelect: true,
    });
    if (result?.canceled || !result?.filePaths?.length) return;
    const quotePayload = buildQuotePayload(replyTo);
    const ch = activeContact?.channel || CHANNEL.ZALO;
    const filePaths = result.filePaths;

    // ── Create 1 temp batch preview (shown right away while uploading) ──
    const batchTempId = generateTempId();
    addMessage(activeAccountId!, activeThreadId, {
      msg_id: batchTempId, owner_zalo_id: activeAccountId!, thread_id: activeThreadId,
      thread_type: activeThreadType, sender_id: activeAccountId!, content: '',
      msg_type: 'image', timestamp: Date.now(), is_sent: 1, status: 'sending',
      send_status: 'sending', temp_id: batchTempId, media_type: 'image', channel: ch as any,
      ...(activeTopicId ? { topic_id: activeTopicId } : {}),
      attachments: JSON.stringify(filePaths.map(fp => ({ type: 'image', localPath: fp }))),
      local_paths: JSON.stringify(filePaths.reduce((acc, fp, i) => ({ ...acc, [`img${i}`]: fp }), {})),
    });

    // ── Send the batch; onSuccess deletes the temp, webhooks will add the real messages ──
    messageQueue.enqueue({
      tempId: batchTempId,
      zaloId: activeAccountId!,
      threadId: activeThreadId,
      threadType: activeThreadType,
      channel: ch as any,
      sendFn: async () => {
        try {
          if (isTelegram(ch) || isWhatsApp(ch) || isInstagram(ch) || isFacebookPage(ch)) {
            // Same as the clipboard/paste path: the picked photos go out as ONE album, not one message each
            const batch = await channelIpc.sendAttachments(ch, {
              accountId: activeAccountId!, threadId: activeThreadId, threadType: activeThreadType,
              topicRootMessageId: activeTopicId || undefined, filePaths, fileType: 'image',
              ...(quotePayload ? { quote: quotePayload } : {}),
            });
            if (!batch?.success) return { success: false, uncertain: !!batch?.uncertain, error: batch?.error || tr('Gửi ảnh Telegram thất bại') };
            return { success: true, msgId: batch.messageId };
          } else if (isFacebook(ch)) {
            const batchRes = await ipc.fb?.sendAttachments({
              accountId: activeAccountId!, threadId: activeThreadId,
              filePaths, typeChat: activeThreadType === 0 ? 'user' : null,
              ...(quotePayload ? { replyToMessageId: JSON.parse(quotePayload).msgId } : {}),
            });
            if (!batchRes?.success) return { success: false, error: batchRes?.error || tr('Gửi ảnh Facebook thất bại') };
            return { success: true, msgId: (batchRes as any)?.messageId };
          } else if (!isZalo(ch)) {
            return { success: false, error: tr('Kênh này chưa hỗ trợ gửi ảnh') };
          } else {
            const res = await ipc.zalo?.sendImages({
              auth, threadId: activeThreadId, type: activeThreadType, filePaths,
              ...(quotePayload ? { quote: quotePayload } : {}),
            });
            return { success: true, ...extractMsgIdFromResponse(res, 'zalo') };
          }
        } catch (err: any) {
          return { success: false, error: err?.message || String(err) };
        }
      },
      onSuccess: () => {
        // API succeeded → KEEP the temp preview, register the batch to count the webhook
        if (quotePayload) finishReply(replyTo);
        messageQueue.registerImageBatch(
          batchTempId, activeAccountId!, activeThreadId, filePaths.length,
          () => { removeMessage(activeAccountId!, activeThreadId, batchTempId); },
        );
      },
    });
  };

  const handleSendFile = async () => {
    const auth = getAuth();
    if (!auth || !activeThreadId) return;
    const result = await ipc.file?.openDialog({ filters: [{ name: 'All Files', extensions: ['*'] }] });
    if (result?.canceled || !result?.filePaths?.length) return;
    const filePath = result.filePaths[0];
    const quotePayload = buildQuotePayload(replyTo);
    const ch = activeContact?.channel || CHANNEL.ZALO;
    const fileName = filePath.split(/[\\/]/).pop() || 'file';
    const tempId = generateTempId();
    addMessage(activeAccountId!, activeThreadId, {
      msg_id: tempId, owner_zalo_id: activeAccountId!, thread_id: activeThreadId,
      thread_type: activeThreadType, sender_id: activeAccountId!, content: `📎 ${fileName}`,
      msg_type: 'file', timestamp: Date.now(), is_sent: 1, status: 'sending',
      send_status: 'pending', temp_id: tempId, media_type: 'file', channel: ch as any,
      ...(activeTopicId ? { topic_id: activeTopicId } : {}),
      attachments: JSON.stringify([{ type: 'file', localPath: filePath, name: fileName }]),
    });
    messageQueue.enqueue({
      tempId,
      zaloId: activeAccountId!,
      threadId: activeThreadId,
      threadType: activeThreadType,
      channel: ch as any,
      sendFn: async () => {
        try {
          if (isNonZalo(ch)) {
            const fileRes = await channelIpc.sendAttachment(ch, {
              accountId: activeAccountId!, threadId: activeThreadId, topicRootMessageId: activeTopicId || undefined, filePath, threadType: activeThreadType,
              ...(quotePayload ? { quote: quotePayload } : {}),
            });
            if (!fileRes?.success) return { success: false, uncertain: !!fileRes?.uncertain, error: fileRes?.error || tr('Gửi file Facebook thất bại') };
            return { success: true, msgId: (fileRes as any)?.messageId };
          } else {
            const res = await ipc.zalo?.sendFile({
              auth, threadId: activeThreadId, type: activeThreadType, filePath,
              ...(quotePayload ? { quote: quotePayload } : {}),
            });
            return { success: true, ...extractMsgIdFromResponse(res, 'zalo') };
          }
        } catch (err: any) {
          return { success: false, error: err?.message || String(err) };
        }
      },
      onSuccess: () => {
        if (quotePayload) finishReply(replyTo);
      },
    });
  };

  const handleSendVideo = async () => {
    const auth = getAuth();
    if (!auth || !activeThreadId) return;
    const result = await ipc.file?.openDialog({
      filters: [{ name: 'Video', extensions: ['mp4', 'avi', 'mov', 'mkv', 'webm', 'm4v', '3gp'] }],
      multiSelect: false,
    });
    if (result?.canceled || !result?.filePaths?.length) return;
    const videoPath = result.filePaths[0];
    const quotePayload = buildQuotePayload(replyTo);
    const ch = activeContact?.channel || CHANNEL.ZALO;
    const tempId = generateTempId();
    addMessage(activeAccountId!, activeThreadId, {
      msg_id: tempId, owner_zalo_id: activeAccountId!, thread_id: activeThreadId,
      thread_type: activeThreadType, sender_id: activeAccountId!, content: '🎬 Video',
      msg_type: 'video', timestamp: Date.now(), is_sent: 1, status: 'sending',
      send_status: 'pending', temp_id: tempId, media_type: 'video', channel: ch as any,
      ...(activeTopicId ? { topic_id: activeTopicId } : {}),
      attachments: JSON.stringify([{ type: 'video', localPath: videoPath }]),
    });
    messageQueue.enqueue({
      tempId,
      zaloId: activeAccountId!,
      threadId: activeThreadId,
      threadType: activeThreadType,
      channel: ch as any,
      sendFn: async () => {
        try {
          // Get the metadata and thumbnail
          const metaRes = await ipc.file?.getVideoMeta?.({ filePath: videoPath });
          let thumbPath: string = metaRes?.thumbPath || '';
          const duration: number = metaRes?.duration || 0;
          const width: number = metaRes?.width || 0;
          const height: number = metaRes?.height || 0;
          if (!thumbPath) {
            const seekSec = duration > 2 ? 1 : 0;
            const dataUrl = await extractVideoThumbViaCanvas(videoPath, seekSec);
            if (dataUrl && dataUrl.length > 100) {
              const saveRes = await ipc.file?.saveTempBlob?.({ base64: dataUrl, ext: 'jpg' });
              if (saveRes?.success && saveRes?.filePath) thumbPath = saveRes.filePath;
            }
          }
          if (isNonZalo(ch)) {
            const r = await channelIpc.sendVideo(ch, {
              accountId: activeAccountId!, threadId: activeThreadId, threadType: activeThreadType,
              topicRootMessageId: activeTopicId || undefined,
              filePath: videoPath, body: '', quote: quotePayload || undefined,
            });
            if (!r.success) return { success: false, uncertain: !!r.uncertain, error: r.error || tr('Gửi video thất bại') };
            return { success: true, msgId: (r as any)?.messageId };
          } else {
            let thumbUrl = '';
            if (thumbPath) {
              const uploadRes = await ipc.zalo?.uploadVideoThumb?.({ auth, thumbPath, threadId: activeThreadId, type: activeThreadType });
              const resp = uploadRes?.response;
              thumbUrl = resp?.normalUrl || resp?.hdUrl || resp?.url || resp?.thumbUrl || resp?.fileUrl || resp?.href || '';
            }
            const uploadVideoRes = await ipc.zalo?.uploadVideoFile?.({ auth, videoPath, threadId: activeThreadId, type: activeThreadType });
            const videoUrl: string = uploadVideoRes?.response?.fileUrl || '';
            if (!videoUrl) return { success: false, error: tr('Upload video thất bại') };
            const sendRes = await ipc.zalo?.sendVideo({
              auth, options: { videoUrl, thumbnailUrl: thumbUrl || videoUrl, duration: duration ? duration * 1000 : undefined, width: width || undefined, height: height || undefined },
              threadId: activeThreadId, type: activeThreadType,
              ...(quotePayload ? { quote: quotePayload } : {}),
            });
            return { success: true, ...extractMsgIdFromResponse(sendRes, 'zalo') };
          }
        } catch (err: any) {
          return { success: false, error: err?.message || String(err) };
        }
      },
      onSuccess: () => { if (quotePayload) finishReply(replyTo); },
    });
  };

  // ── Voice recording ──────────────────────────────────────────────────
  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    setIsRecording(false);
    setRecordingDuration(0);
  }, []);

  const cancelRecording = useCallback(() => {
    // ⚡ Set the flag BEFORE stopping: onstop checks this flag to skip sending
    recordingCancelledRef.current = true;
    recordingChunksRef.current = [];
    // Stop the mic tracks right away so ondataavailable adds no new data
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try { mediaRecorderRef.current.stream.getTracks().forEach(t => t.stop()); } catch {}
      mediaRecorderRef.current.stop();
    }
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    setIsRecording(false);
    setRecordingDuration(0);
  }, []);

  const handleVoiceToggle = useCallback(async () => {
    if (isRecording) {
      // Recording → stop (this triggers onstop → send)
      recordingCancelledRef.current = false; // Make sure it is not cancelled
      stopRecording();
      return;
    }

    const auth = getAuth();
    if (!auth || !activeThreadId) return;

    // Start recording
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/ogg';

      const recorder = new MediaRecorder(stream, { mimeType });
      recordingChunksRef.current = [];
      recordingCancelledRef.current = false; // Reset the flag for the new recording

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0 && !recordingCancelledRef.current) {
          recordingChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        // Stop all microphone tracks
        stream.getTracks().forEach(t => t.stop());

        // ⚡ If already cancelled → do not send
        if (recordingCancelledRef.current) {
          recordingChunksRef.current = [];
          return;
        }

        const chunks = recordingChunksRef.current;
        if (chunks.length === 0) return;

        const blob = new Blob(chunks, { type: mimeType });
        recordingChunksRef.current = [];

        if (blob.size < 1000) {
          showNotification(tr('Đoạn ghi âm quá ngắn'), 'error');
          return;
        }

        setSending(true);
        try {
          // Convert blob → base64 → save to a temp file
          const reader = new FileReader();
          const base64 = await new Promise<string>((resolve, reject) => {
            reader.onloadend = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });

          const ext = mimeType.includes('webm') ? 'webm' : 'ogg';
          const saveRes = await ipc.file?.saveTempBlob?.({ base64, ext });
          if (!saveRes?.success || !saveRes?.filePath) {
            showNotification(tr('Lưu file ghi âm tạm thất bại'), 'error');
            return;
          }

          const quotePayload = buildQuotePayload(replyTo);
          const voiceTempId = generateTempId();
          const voiceChannel = activeContact?.channel || CHANNEL.ZALO;
          // Telegram (personal, bot): a real voice message (OGG/Opus + duration). Previously Telegram recordings went through the Zalo path, so they always failed
          const telegramVoice = isTelegram(voiceChannel);
          // Facebook: same story; sent as an audio attachment (the upload turns .webm into audio/webm)
          const facebookVoice = isFacebook(voiceChannel) || isWhatsApp(voiceChannel) || isInstagram(voiceChannel) || isFacebookPage(voiceChannel);
          addMessage(activeAccountId!, activeThreadId, {
            msg_id: voiceTempId, owner_zalo_id: activeAccountId!, thread_id: activeThreadId,
            thread_type: activeThreadType, sender_id: activeAccountId!, content: '🎤 Ghi âm',
            msg_type: 'voice', timestamp: Date.now(), is_sent: 1, status: 'sending',
            send_status: 'pending', temp_id: voiceTempId, media_type: 'voice',
            ...(telegramVoice || facebookVoice ? { channel: voiceChannel as any } : {}),
            ...(activeTopicId ? { topic_id: activeTopicId } : {}),
          });
          messageQueue.enqueue({
            tempId: voiceTempId, zaloId: activeAccountId!, threadId: activeThreadId,
            threadType: activeThreadType, channel: telegramVoice || facebookVoice ? voiceChannel as any : 'zalo',
            sendFn: async () => {
              try {
                if (telegramVoice) {
                  const r = await channelIpc.sendAttachment(voiceChannel as any, {
                    accountId: activeAccountId!, threadId: activeThreadId, threadType: activeThreadType,
                    topicRootMessageId: activeTopicId || undefined, filePath: saveRes.filePath, fileType: 'voice',
                    ...(quotePayload ? { quote: quotePayload } : {}),
                  });
                  if (!r?.success) return { success: false, error: r?.error || tr('Gửi ghi âm Telegram thất bại') };
                  return { success: true, msgId: (r as any)?.messageId };
                }
                if (facebookVoice) {
                  const r = await channelIpc.sendAttachment(voiceChannel as any, {
                    accountId: activeAccountId!, threadId: activeThreadId, threadType: activeThreadType,
                    filePath: saveRes.filePath, fileType: 'voice',
                    ...(quotePayload ? { quote: quotePayload } : {}),
                  });
                  if (!r?.success) return { success: false, uncertain: !!r?.uncertain, error: r?.error || tr('Gửi ghi âm Facebook thất bại') };
                  return { success: true, msgId: (r as any)?.messageId };
                }
                const uploadRes = await ipc.zalo?.uploadVoiceFile?.({ auth, voicePath: saveRes.filePath, threadId: activeThreadId, type: activeThreadType });
                const voiceUrl: string = uploadRes?.response?.fileUrl || uploadRes?.response?.normalUrl || uploadRes?.response?.hdUrl || uploadRes?.response?.url || uploadRes?.response?.href || '';
                if (!voiceUrl) return { success: false, error: tr('Upload file ghi âm thất bại') };
                const sendRes = await ipc.zalo?.sendVoice({ auth, options: { voiceUrl }, threadId: activeThreadId, type: activeThreadType, ...(quotePayload ? { quote: quotePayload } : {}) });
                return { success: true, ...extractMsgIdFromResponse(sendRes, 'zalo') };
              } catch (err: any) { return { success: false, error: err?.message || String(err) }; }
            },
            onSuccess: () => { if (quotePayload) finishReply(replyTo); },
          });
        } catch (err: any) {
          showNotification(tr('Gửi ghi âm thất bại: {{message}}', { message: err.message }), 'error');
        } finally {
          setSending(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250); // collect data every 250ms
      setIsRecording(true);
      setRecordingDuration(0);

      // Timer counting seconds
      const startTime = Date.now();
      recordingTimerRef.current = setInterval(() => {
        setRecordingDuration(Math.floor((Date.now() - startTime) / 1000));
      }, 500);

    } catch (err: any) {
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        showNotification(tr('Vui lòng cho phép truy cập microphone'), 'error');
      } else {
        showNotification(tr('Không thể bắt đầu ghi âm: {{message}}', { message: err.message }), 'error');
      }
    }
  }, [isRecording, activeThreadId, activeThreadType, getAuth, stopRecording, replyTo]);

  // Clean up the recording on unmount or when the thread changes
  useEffect(() => {
    return () => {
      // The conversation only got a new id (WhatsApp merge): the voice message being recorded goes on
      if (isMovedThread(useAccountStore.getState().activeAccountId, activeThreadId, useChatStore.getState().activeThreadId)) return;
      recordingCancelledRef.current = true;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try { mediaRecorderRef.current.stream.getTracks().forEach(t => t.stop()); } catch {}
        mediaRecorderRef.current.stop();
      }
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
    };
  }, [activeThreadId]);

  useEffect(() => {
    if (!showAiMenu) return;

    const handlePointerDownOutside = (e: MouseEvent) => {
      // The list of assistants opens on top of the menu
      if (aiMenuRef.current && !aiMenuRef.current.contains(e.target as Node) && !isInLayerAbove(e.target, aiMenuRef.current)) {
        setShowAiMenu(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowAiMenu(false);
    };

    document.addEventListener('mousedown', handlePointerDownOutside, true);
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('mousedown', handlePointerDownOutside, true);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [showAiMenu]);

  // An open list belongs to the conversation it was opened in, and to the text typed there: not to a message being edited
  useEffect(() => { setShowBotMenu(false); setShowQuickDropdown(false); }, [activeAccountId, activeThreadId, editingMsg?.msg_id]);

  // Close bot menu when clicking outside
  useEffect(() => {
    if (!showBotMenu) return;
    const handler = (e: MouseEvent) => {
      if (botMenuRef.current && !botMenuRef.current.contains(e.target as Node)) {
        setShowBotMenu(false);
      }
    };
    document.addEventListener('mousedown', handler, true);
    return () => document.removeEventListener('mousedown', handler, true);
  }, [showBotMenu]);

  // Scroll selected bot command into view
  useEffect(() => {
    if (!showBotMenu || !botMenuRef.current) return;
    const items = botMenuRef.current.querySelectorAll('[data-bot-cmd]');
    items[botLitIdx]?.scrollIntoView({ block: 'nearest' });
  }, [botLitIdx, showBotMenu]);

  const handleSendSticker = () => {
    setShowEmojiPicker(false);
    setShowAiMenu(false);
    setShowStickerPicker((v) => !v);
  };

  /** After a sticker / GIF goes out, the caret returns to the composer (the picker had the focus): keep typing or press Enter. */
  const refocusComposer = () => focusComposerSoon(() => textareaRef.current);

  // A click on a control in the chat (header, messages, details panel, images) gives the caret back to the composer when
  // it had it just before; a dialog / the image viewer opened by that click gives it back when it closes
  useEffect(() => {
    const onPress = () => noteComposerPress(textareaRef.current);
    const onClick = (event: MouseEvent) => returnComposerFocusAfterClick(event, textareaRef.current);
    document.addEventListener('mousedown', onPress, true);
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('mousedown', onPress, true);
      document.removeEventListener('click', onClick, true);
    };
  }, []);

  /** Telegram sticker / GIF from the emoji panel: sent right away (replies to whatever message is being replied to), the text being composed is kept as it is. */
  const handleSendTelegramSticker = (item: TelegramStickerItem) => {
    setShowEmojiPicker(false);
    setShowStickerPicker(false);
    if (!activeAccountId || !activeThreadId) return;
    void sendTelegramStickerItem(item, {
      accountId: activeAccountId, chatId: activeThreadId, topicId: activeTopicId,
      // Comments section: the open conversation is the channel, the message being replied to belongs to this box
      ...(commentMode ? { replyTo } : {}),
    });
    refocusComposer();
  };

  // Emoji grid: the regular emoji panel, or the Emoji tab of the Emoji · Sticker · GIF panel (Telegram)
  const renderEmojiGrid = () => (
    <div className="space-y-3">
      {Object.entries(EMOJI_CATEGORIES).map(([category, emojis]) => (
        <div key={category}>
          <p className="text-11 text-muted-foreground font-medium mb-1.5 px-1">{category}</p>
          <div className="grid grid-cols-8 gap-0.5">
            {emojis.map((emoji, idx) => (
              <button
                key={`${category}-${emoji}-${idx}`}
                onMouseDown={(e) => { e.preventDefault(); insertEmoji(emoji); }}
                className="text-xl hover:bg-muted rounded-lg p-1 transition-colors aspect-square flex items-center justify-center hover:scale-110 press-sm"
                title={emoji}
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );

  const openBotMenu = () => {
    setBotCmdSelectedIdx(0);
    if (showBotMenu) return;
    setShowBotMenu(true);
    if (activeAccountId && activeThreadId) void useBotCommandStore.getState().refresh(activeAccountId, activeThreadId);
  };
  const handleToggleBotMenu = () => {
    if (showBotMenu) setShowBotMenu(false);
    else openBotMenu();
  };

  /**
   * A command picked from the list (click, Enter) goes out at once, as in Telegram, and answers the message being replied to.
   * Only the command being typed leaves the box: another text, or a message being edited, stays.
   */
  const handleSendBotCommand = (command: string) => {
    if (!activeAccountId || !activeThreadId) return;
    setShowBotMenu(false);
    const quote = buildQuotePayload(replyTo);
    sendTextNow({
      channel: CHANNEL.TELEGRAM_USER, accountId: activeAccountId, threadId: activeThreadId, threadType: activeThreadType,
      text: `/${command}`, quote,
    });
    if (quote) finishReply(replyTo);
    if (typedBotCommand(commandText) !== null) clearComposerText();
    refocusComposer();
  };

  /** Tab in the list: the command goes into the box, to be sent with words after it. */
  const fillBotCommand = (command: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const cmdText = `/${command} `;
    setText(cmdText);
    el.textContent = cmdText;
    setShowBotMenu(false);
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  };

  /**
   * Facebook sticker panel: a recent sticker is sent by id (encrypted chats send its image); the like goes as the like
   * sticker in groups and as 👍 text in 1-1 chats (encrypted chats have no like sticker id). The sent message comes back
   * from the main process like any other.
   */
  const handleSendFacebookSticker = (item: FacebookStickerItem | 'like') => {
    if (!activeAccountId || !activeThreadId) return;
    setShowStickerPicker(false);
    refocusComposer();
    const accountId = activeAccountId;
    const threadId = activeThreadId;
    const threadType = activeThreadType;
    const typeChat = threadType === 1 ? null : 'user';
    // Sent in the background: the composer stays usable (typing, Enter, the toolbar) while Messenger answers
    void (async () => {
      try {
        let res: { success?: boolean; error?: string } | undefined;
        if (item === 'like' && threadType !== 1) {
          res = await channelIpc.sendMessage(CHANNEL.FACEBOOK as any, { accountId, threadId, body: '👍', threadType });
        } else {
          const sticker = item === 'like' ? { stickerId: FACEBOOK_LIKE_STICKER_ID, url: '' } : item;
          res = await ipc.fb?.sendSticker({
            accountId, threadId, stickerId: sticker.stickerId,
            ...(sticker.url ? { url: sticker.url } : {}),
            ...(sticker.localPath ? { stickerPath: sticker.localPath } : {}),
            typeChat,
          });
        }
        if (!res?.success) showNotification(tr('Gửi nhãn dán thất bại: {{message}}', { message: res?.error || '' }), 'error');
      } catch (err: any) {
        showNotification(tr('Gửi nhãn dán thất bại: {{message}}', { message: err?.message || String(err) }), 'error');
      }
    })();
  };

  /** Empties the composer and its saved draft: a Zalo sticker from the panel or the suggestion bar replaces what was typed. */
  const clearComposerText = () => {
    setText('');
    setFmtRanges([]);
    latestFmtRangesRef.current = [];
    setActiveFmts(new Set());
    prevTextRef.current = '';
    latestTextRef.current = '';
    if (textareaRef.current) textareaRef.current.innerHTML = '';
    if (draftSaveTimerRef.current) { clearTimeout(draftSaveTimerRef.current); draftSaveTimerRef.current = null; }
    if (activeAccountId && activeThreadId) {
      clearDraft(activeAccountId, draftThreadId || activeThreadId);
      clearComposerDraft(composerDraftKey(activeAccountId, draftThreadId || activeThreadId));
    }
  };

  /**
   * Zalo sticker (panel or suggestion bar): the box is emptied and focused at once, the sticker shows in the chat right away
   * and goes out through the send queue like a text message, so nothing waits for Zalo's answer. The temporary message has
   * the same content as Zalo's own copy ({id, catId, type}), which replaces it when it arrives.
   */
  const sendZaloSticker = (sticker: any) => {
    const auth = getAuth();
    if (!auth || !activeAccountId || !activeThreadId || !sticker?.id) return;
    const accountId = activeAccountId;
    const threadId = activeThreadId;
    const threadType = activeThreadType;
    clearComposerText();
    refocusComposer();
    const tempId = generateTempId();
    const content = JSON.stringify({ id: Number(sticker.id), catId: Number(sticker.cateId ?? sticker.catId ?? 0), type: Number(sticker.type ?? 0) });
    // The sticker's details go to the cache first so the bubble draws from them by id instead of asking Zalo; a slow
    // save (employee machine through the Boss) holds the bubble back STICKER_CACHE_WAIT_MS at most
    const cached = DataAccessor.saveStickers({ stickers: [sticker] }).catch(() => undefined);
    const waitCache = new Promise<void>((resolve) => { setTimeout(resolve, STICKER_CACHE_WAIT_MS); });
    void Promise.race([cached, waitCache]).then(() => {
      addMessage(accountId, threadId, {
        msg_id: tempId, owner_zalo_id: accountId, thread_id: threadId,
        thread_type: threadType, sender_id: accountId, content,
        msg_type: 'chat.sticker', timestamp: Date.now(), is_sent: 1, status: 'sending',
        send_status: 'pending', temp_id: tempId, media_type: 'image', channel: CHANNEL.ZALO as any,
      });
      messageQueue.enqueue({
        tempId,
        zaloId: accountId,
        threadId,
        threadType,
        channel: CHANNEL.ZALO as any,
        sendFn: async () => {
          try {
            const res = await ipc.zalo?.sendSticker({ auth, stickerId: sticker.id, threadId, type: threadType });
            if (!res?.success) return { success: false, error: res?.error || tr('Gửi sticker thất bại') };
            return { success: true, ...extractMsgIdFromResponse(res, 'zalo') };
          } catch (err: any) {
            return { success: false, error: err?.message || String(err) };
          }
        },
        onSuccess: () => { void DataAccessor.addRecentSticker(sticker.id).catch(() => undefined); },
      });
    });
  };

  const handleSendStickerItem = (sticker: any) => {
    setShowStickerPicker(false);
    sendZaloSticker(sticker);
  };

  /**
   * GIF from the GIF tab of the Zalo sticker panel: shown right away from the GIF's own URL, the main process
   * downloads it and sends it as a GIF file (the same path as a picked .gif image). The text being composed is kept.
   */
  const handleSendZaloGif = (gif: ZaloGif) => {
    const auth = getAuth();
    const urls = zaloGifSendUrls(gif);
    if (!auth || !activeAccountId || !activeThreadId || !urls.length) return;
    setShowStickerPicker(false);
    refocusComposer();
    const accountId = activeAccountId;
    const threadId = activeThreadId;
    const threadType = activeThreadType;
    const quotePayload = buildQuotePayload(replyTo);
    const moving = zaloGifAnimated(gif);
    const still = zaloGifThumb(gif);
    const size = moving || still;
    const tempId = generateTempId();
    addMessage(accountId, threadId, {
      msg_id: tempId, owner_zalo_id: accountId, thread_id: threadId,
      thread_type: threadType, sender_id: accountId,
      content: JSON.stringify({ href: moving?.url || urls[0], thumb: still?.url || urls[0], params: JSON.stringify({ width: size?.width || 0, height: size?.height || 0 }) }),
      msg_type: 'chat.gif', timestamp: Date.now(), is_sent: 1, status: 'sending',
      send_status: 'sending', temp_id: tempId, media_type: 'image', channel: CHANNEL.ZALO as any,
    });
    messageQueue.enqueue({
      tempId,
      zaloId: accountId,
      threadId,
      threadType,
      channel: CHANNEL.ZALO as any,
      sendFn: async () => {
        try {
          const res = await ipc.zalo?.sendGif({ auth, urls, threadId, type: threadType, ...(quotePayload ? { quote: quotePayload } : {}) });
          if (!res?.success) return { success: false, error: res?.error || tr('Gửi GIF thất bại') };
          return { success: true, ...extractMsgIdFromResponse(res, 'zalo') };
        } catch (err: any) {
          return { success: false, error: err?.message || String(err) };
        }
      },
      onSuccess: () => {
        // Like a picked image: keep the preview until the account's own copy of the message arrives
        if (quotePayload) finishReply(replyTo);
        messageQueue.registerImageBatch(tempId, accountId, threadId, 1, () => { removeMessage(accountId, threadId, tempId); });
      },
    });
  };

  /** Sticker from the inline suggestion bar: the typed keyword is replaced by the sticker, suggestions close. */
  const handleInlineStickerSend = (sticker: any) => {
    if (inlineStickerTimerRef.current) clearTimeout(inlineStickerTimerRef.current);
    setInlineStickerSuggestions([]);
    sendZaloSticker(sticker);
  };

  const insertEmoji = (emoji: string) => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    // Insert at the current caret position
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const textNode = document.createTextNode(emoji);
      range.insertNode(textNode);
      range.setStartAfter(textNode);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      el.textContent = (el.textContent || '') + emoji;
    }
    // Trigger an input event to sync the state
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  /**
   * Handler for the contenteditable input event.
   * ALWAYS rebuilds the HTML from fmtRanges after every keystroke to stop the browser from inheriting the span style.
   * Automatically shifts fmtRanges when characters are inserted / deleted before a formatted range.
   */
  const handleEditorInput = (e: React.FormEvent<HTMLDivElement>) => {
    // Skip input events triggered by IME compositionEnd after send
    if (justSentRef.current) return;
    const el = e.currentTarget;
    const rawText = getPlainText(el);
    const newText = rawText.replace(/\u200B/g, '');
    const { start: cursorPos } = getCaretOffset(el);
    const rawBeforeCursor = rawText.slice(0, cursorPos);
    const zwspCount = (rawBeforeCursor.match(/\u200B/g) || []).length;
    const realCursor = Math.max(0, cursorPos - zwspCount);

    const prevText = prevTextRef.current;
    prevTextRef.current = newText;
    setText(newText);

    // Keep native mention entity offsets in sync with edits. If a user edits
    // inside a selected mention, discard that entity rather than sending a
    // stale Telegram/Zalo tag against unrelated text.
    if (mentions.length > 0) {
      let prefixLength = 0;
      const commonLength = Math.min(prevText.length, newText.length);
      while (prefixLength < commonLength && prevText[prefixLength] === newText[prefixLength]) prefixLength++;
      let suffixLength = 0;
      while (
        suffixLength < prevText.length - prefixLength
        && suffixLength < newText.length - prefixLength
        && prevText[prevText.length - 1 - suffixLength] === newText[newText.length - 1 - suffixLength]
      ) suffixLength++;
      const oldEditEnd = prevText.length - suffixLength;
      const offsetDelta = newText.length - prevText.length;
      const adjustedMentions = mentions
        .map((mention) => {
          const mentionEnd = mention.pos + mention.len;
          if (oldEditEnd <= mention.pos) return { ...mention, pos: mention.pos + offsetDelta };
          if (prefixLength >= mentionEnd) return mention;
          return null;
        })
        .filter((mention): mention is { uid: string; pos: number; len: number; text: string } =>
          !!mention && newText.slice(mention.pos, mention.pos + mention.len) === mention.text
        );
      if (JSON.stringify(adjustedMentions) !== JSON.stringify(mentions)) {
        setMentions(adjustedMentions);
      }
    }

    // ── Debounced draft save (~1s) ────────────────────────────────────
    latestTextRef.current = newText;
    if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
    draftSaveTimerRef.current = setTimeout(() => {
      // Editing a message: the text in the box is the edited content, not a draft
      if (useChatStore.getState().editingMsg) return;
      // Where the composer is writing (the open conversation, or the comments section): the value at the time the scheduled run starts
      const { accountId: aid, threadId: tid } = draftTargetRef.current;
      if (aid && tid) {
        const trimmed = newText.trim();
        if (trimmed) {
          useChatStore.getState().setDraft(aid, tid, trimmed);
        } else {
          useChatStore.getState().clearDraft(aid, tid);
        }
      }
    }, 1000);

    // Send a typing event if the content is being typed
    if (newText.length > 0) sendTypingEvent();

    // Compute the delta at the cursor
    const delta = newText.length - prevText.length;

    // Shift / adjust fmtRanges based on the delta at realCursor
    let activeRanges = fmtRanges;
    if (fmtRanges.length > 0 && delta !== 0) {
      const adjusted = fmtRanges
        .map(r => {
          const rStart = r.start;
          const rEnd = r.start + r.len;
          if (delta > 0) {
            // Insert characters at realCursor
            if (realCursor <= rStart) {
              return { ...r, start: rStart + delta };
            } else if (realCursor < rEnd) {
              return { ...r, len: r.len + delta };
            }
            return r;
          } else {
            // Delete |delta| characters: the deleted range is [delStart, delEnd)
            const delStart = realCursor;
            const delEnd = realCursor - delta;
            if (rStart >= delStart && rEnd <= delEnd) return null; // the deleted range is removed completely
            if (delEnd <= rStart) return { ...r, start: rStart + delta }; // deleted before the range
            if (delStart >= rEnd) return r; // deleted after the range
            // Overlap: shrink the range
            const overlapStart = Math.max(rStart, delStart);
            const overlapEnd = Math.min(rEnd, delEnd);
            const newLen = r.len - (overlapEnd - overlapStart);
            const newStart = delEnd <= rStart ? rStart + delta : Math.min(rStart, delStart);
            if (newLen <= 0) return null;
            return { ...r, start: newStart, len: newLen };
          }
        })
        .filter(Boolean) as Array<{ start: number; len: number; st: string }>;

      activeRanges = adjusted;
      if (JSON.stringify(adjusted) !== JSON.stringify(fmtRanges)) {
        setFmtRanges(adjusted);
      }
    }

    // ALWAYS rebuild the HTML if there are fmtRanges, to remove the styles the browser inherits by itself
    if (activeRanges.length > 0) {
      el.innerHTML = buildRichHtml(newText, activeRanges);
      const anchor = document.createTextNode('\u200B');
      el.appendChild(anchor);
      requestAnimationFrame(() => setCaretOffset(el, realCursor, realCursor));
    }

    // Detect @ mention trigger
    // Detect @ mention trigger
    // @ alone → show all members. @@, @@@ → skip.
    const textBeforeCursor = newText.slice(0, realCursor);
    let isValidMention = false;
    let mentionSearchText = '';
    let mentionTriggerIdx = -1;
    // Find the last standalone @. An empty query after @ intentionally shows
    // the full member list; @@ and email-like text do not trigger it.
    for (let i = textBeforeCursor.length - 1; i >= 0; i--) {
      if (textBeforeCursor[i] !== '@') continue;
      const charBefore = i > 0 ? textBeforeCursor[i - 1] : '';
      const afterAt = textBeforeCursor.slice(i + 1);
      const hasMentionBoundary = !charBefore || /[\s([{"'“‘.,!?;:]/.test(charBefore);
      if (hasMentionBoundary && !afterAt.startsWith(' ') && !afterAt.startsWith('@') && !afterAt.includes('\n')) {
        isValidMention = true;
        mentionSearchText = afterAt;
        mentionTriggerIdx = i;
        break;
      }
    }
    if (isValidMention && mentionEnabled) {
      setShowMentionDropdown(true);
      setMentionSearch(mentionSearchText);
      setMentionTriggerPos(mentionTriggerIdx);
      setMentionSelectedIdx(0);
    } else {
      setShowMentionDropdown(false);
      setMentionSearch('');
      setMentionTriggerPos(-1);
    }

    const isSlashAtStart = textBeforeCursor.match(/^\/([^\s]*)$/);
    // Bot conversation: / → show bot commands menu
    const isBotChat = isTelegramUser(activeContact?.channel) && activeContact?.is_cov_bot === 1;
    if (isSlashAtStart) {
      if (isBotChat) {
        if (editingMsg) setShowBotMenu(false); // the edited text is saved, never sent as a command
        else openBotMenu();
        setShowQuickDropdown(false);
      } else {
        setShowQuickDropdown(true);
        setQuickFilter(isSlashAtStart[1]);
        setQuickTriggerPos(0);
        setQuickSelectedIdx(0);
      }
    } else {
      setShowQuickDropdown(false);
      setQuickFilter('');
      setQuickTriggerPos(-1);
      if (isBotChat) setShowBotMenu(false);
    }

    updateActiveFmtsAtPos(realCursor, activeRanges);
  };

  const handleEditorKeyUp = () => {
    const el = textareaRef.current;
    if (!el) return;
    const rawText = getPlainText(el);
    const { start: rawStart } = getCaretOffset(el);
    const zwspBefore = (rawText.slice(0, rawStart).match(/\u200B/g) || []).length;
    updateActiveFmtsAtPos(rawStart - zwspBefore, fmtRanges);
  };

  /** Keys of a list opened from the box (quick messages, @ mentions). true = the key was for the list. */
  const handleListKey = (
    e: React.KeyboardEvent<HTMLDivElement>, composing: boolean,
    list: { count: number; lit: number; light: (idx: number) => void; take: (idx: number) => void; close: () => void },
  ): boolean => {
    const action = listKeyAction(e, { count: list.count, composing });
    if (!action) return false;
    if (action === 'close') { list.close(); return true; }
    e.preventDefault();
    if (action === 'next') list.light(Math.min(list.lit + 1, list.count - 1));
    else if (action === 'previous') list.light(Math.max(list.lit - 1, 0));
    else if (action === 'take' && !overlayOpen()) list.take(list.lit); // the same rule as the Enter below: pictures go out at once
    return true;
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // While a word is being composed (IME) a key confirms that word first: nothing is sent or taken from a list
    const composing = e.nativeEvent.isComposing || isComposingRef.current;
    // Keyboard shortcuts for formatting (like Zalo)
    if (e.ctrlKey || e.metaKey) {
      switch (e.key.toLowerCase()) {
        case 'b': e.preventDefault(); applyFormat('b'); return;
        case 'i': e.preventDefault(); applyFormat('i'); return;
        case 'u': e.preventDefault(); applyFormat('u'); return;
      }
    }

    // Handle bot commands menu navigation
    if (showBotMenu) {
      if (botListShown) {
        if (e.key === 'Escape') { setShowBotMenu(false); return; }
        const last = botSuggestions.length - 1;
        if (last >= 0 && !composing) {
          if (e.key === 'ArrowDown') { e.preventDefault(); setBotCmdSelectedIdx(Math.min(botLitIdx + 1, last)); return; }
          if (e.key === 'ArrowUp') { e.preventDefault(); setBotCmdSelectedIdx(Math.max(botLitIdx - 1, 0)); return; }
        }
        const picked = last >= 0 ? botSuggestions[botLitIdx].command : undefined;
        const newLine = e.key === 'Enter' && e.shiftKey;
        const action = newLine ? null : botCommandKeyAction(e.key, picked, { text, editing: !!editingMsg });
        if (action) {
          if (!composing || e.key === 'Tab') e.preventDefault(); // a Tab must not open the next conversation, composing or not
          if (composing || !picked) return;
          if (action === 'fill') fillBotCommand(picked);
          else if (action === 'send' && !e.repeat && !overlayOpen()) handleSendBotCommand(picked); // the same rules as the Enter below
          return;
        }
      }
      // This Enter sends the box: the list must not come back over the empty box
      if (e.key === 'Enter' && !e.shiftKey) setShowBotMenu(false);
    }
    // Handle quick message dropdown navigation
    if (showQuickDropdown && handleListKey(e, composing, {
      count: quickMatches.length, lit: quickLitIdx, light: setQuickSelectedIdx,
      take: (idx) => handleSelectQuickMessage(quickMatches[idx]),
      close: () => setShowQuickDropdown(false),
    })) return;
    // Handle mention dropdown navigation
    if (mentionListShown && handleListKey(e, composing, {
      count: filteredMentions.length, lit: mentionLitIdx,
      light: (idx) => {
        if (idx >= filteredMentions.length - 6) mentionList.loadMore();
        setMentionSelectedIdx(idx);
      },
      take: (idx) => handleSelectMention(filteredMentions[idx]),
      close: () => setShowMentionDropdown(false),
    })) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      // Skip send while IME is composing (Vietnamese/Chinese input on macOS)
      if (composing) return;
      e.preventDefault();
      // A held key sends once: the draft must not follow the command or the quick message that this press just took from a list
      if (e.repeat) return;
      // A dialog / the image viewer is on top: that Enter was meant for it, never send the draft behind it
      if (overlayOpen()) return;
      handleSend(); return;
    }
    if (e.key === 'Escape' && replyTo) setReplyTo(null);
  };

  // ── Drag-and-drop handlers ────────────────────────────────────────────────
  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      setIsDragging(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDragging(false);
    }
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    dragCounterRef.current = 0;

    if (!activeThreadId || !activeAccountId) return;
    // Same handling path as dropping onto the message area (ChatWindow): read the data right in the event, then let
    // handleDragDropFiles send it (images go to the send tray, video / files through the send queue)
    window.dispatchEvent(new CustomEvent('chat:dragDropFiles', { detail: readDropPayload(e.dataTransfer) }));
  }, [activeThreadId, activeAccountId]);

  /** Save a drag-and-dropped file as a temp file on disk to send it */
  const saveDroppedFileAsTemp = async (file: File): Promise<string | null> => {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = async () => {
        const base64 = reader.result as string;
        const ext = file.name.split('.').pop() || 'file';
        try {
          // Send the original file name to keep the name when saving the temp file
          const res = await ipc.file?.saveTempBlob?.({ base64, ext, filename: file.name });
          if (res?.success && res?.filePath) resolve(res.filePath);
          else resolve(null);
        } catch {
          resolve(null);
        }
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  };

  const account = getActiveAccount();
  if (!activeThreadId) return null;
  // WhatsApp channels (newsletters) and the Status feed are read-only
  const waReadOnly = isWhatsApp(activeContact?.channel || account?.channel) ? waReadOnlyReason(activeThreadId) : '';
  if (waReadOnly) {
    return <div className="border-t border-border bg-card px-4 py-3 text-center text-sm text-muted-foreground flex-shrink-0">{waReadOnly}</div>;
  }
  // Comments section: commenting rights are decided by the comments section (the discussion group allows commenting without joining)
  const telegramComposerBlocked = !commentMode && isTelegramUser(activeContact?.channel) && (
    activeContact?.telegram_can_send === 0 ||
    (activeContact?.telegram_peer_type === 'channel' && activeContact?.telegram_can_send !== 1) ||
    (activeTopicClosed && !threadGroupInfo?.canManageTopics)
  );
  if (telegramComposerBlocked) {
    const joinAction = activeContact?.telegram_join_action;
    const canJoin = joinAction === 'join' || joinAction === 'request';
    const handleJoin = async () => {
      if (!activeAccountId || !activeThreadId || joiningTelegramGroup) return;
      setJoiningTelegramGroup(true);
      try {
        const result = await ipc.telegramUser?.joinGroup({ accountId: activeAccountId, chatId: activeThreadId });
        if (!result?.success) {
          showNotification(result?.error || tr('Không thể tham gia nhóm/kênh này'), 'error');
          return;
        }
        useChatStore.getState().updateContact(activeAccountId, {
          contact_id: activeThreadId,
          telegram_membership_state: result.requested ? 'pending' : 'member',
          telegram_join_action: 'none',
          ...(result.requested ? {} : {
            telegram_can_send: result.info?.canSend ? 1 : 0,
            telegram_send_reason: result.info?.sendReason || '',
          }),
        });
        showNotification(result.requested ? tr('Đã gửi yêu cầu tham gia') : tr('Đã tham gia cuộc trò chuyện'), 'success');
      } catch (error: any) {
        showNotification(error?.message || tr('Không thể tham gia nhóm/kênh này'), 'error');
      } finally {
        setJoiningTelegramGroup(false);
      }
    };
    const membershipNotice = getTelegramMembershipNotice(activeContact);
    return (
      <div className="border-t border-border bg-card px-4 py-3 text-center text-sm text-muted-foreground flex-shrink-0">
        <div>{activeTopicClosed
          ? tr('Chủ đề này đã đóng; chỉ quản trị viên có quyền mới có thể gửi tin nhắn')
          : activeContact.telegram_send_reason || tr('Bạn không có quyền gửi tin nhắn trong cuộc trò chuyện này')}</div>
        {membershipNotice && !activeTopicClosed && (
          <div className="mt-1 text-xs text-amber-400/90">{membershipNotice.description}</div>
        )}
        {canJoin && (
          <button
            type="button"
            disabled={joiningTelegramGroup}
            onClick={handleJoin}
            className="mt-2 rounded-lg bg-sky-600 px-4 py-2 font-semibold text-white hover:bg-sky-500 disabled:cursor-wait disabled:opacity-60 press"
          >
            {joiningTelegramGroup ? tr('Đang xử lý...') : joinAction === 'request' ? tr('Yêu cầu tham gia') : tr('Join Group')}
          </button>
        )}
      </div>
    );
  }

  // ── Composer toolbar: tools in the user's order (gear in the ⋯ menu); a tool hidden from the row lives in the ⋯ menu ──
  const telegramUserChat = isTelegramUser(activeContact?.channel);
  const visiblePinnedShortcuts = canUseIntegrations
    ? pinnedIntegrationShortcuts
    : pinnedIntegrationShortcuts.filter(shortcut => shortcut.integrationType !== 'nhanhship');
  const toolbarDefaults = defaultComposerToolbarLayout(
    visiblePinnedShortcuts.map(shortcut => pinToolId(shortcut.id)),
    pluginButtons.buttons.map(button => pluginToolId(button.pluginId, button.id)),
  );
  const toolbarLayout = resolveComposerToolbarLayout(composerToolbarSaved, toolbarDefaults);
  const pinByTool = new Map(visiblePinnedShortcuts.map(shortcut => [pinToolId(shortcut.id), shortcut] as const));
  const pluginByTool = new Map(pluginButtons.buttons.map(button => [pluginToolId(button.pluginId, button.id), button] as const));
  /** Only channels with their own sticker panel (Zalo, Facebook, personal Telegram): never open Zalo's panel for another channel. */
  const hasStickerPicker = isZalo(activeContact?.channel || CHANNEL.ZALO) || isFacebook(activeContact?.channel) || telegramUserChat;
  /** Usable in this conversation (channel, employee permission, groups only, comments section…). */
  const toolAvailable = (id: string): boolean => {
    switch (id) {
      case 'sticker': return !!channelCap.supportsSticker && hasChatPermission && !isTelegramBot(activeContact?.channel) && hasStickerPicker;
      case 'image': return !!channelCap.supportsImage && hasChatPermission && !privateTo;
      case 'file': return !!channelCap.supportsFile && hasChatPermission && !commentThread;
      case 'video': return !!channelCap.supportsVideo && hasChatPermission && !commentThread;
      case 'voice': return !!channelCap.supportsAudio && hasChatPermission && !commentThread;
      case 'format': return !!channelCap.supportsTextStyle && !commentMode;
      case 'contactCard': return !!channelCap.supportsBusinessCard && hasChatPermission;
      case 'bankCard': return !!channelCap.supportsBankCard && hasChatPermission;
      case 'catalog': return !!canSendProducts;
      case 'quickMessages': return !!channelCap.supportsQuickMessages;
      case 'notes': case 'labels': case 'ai': case 'integrations': return !commentMode;
      case 'poll': return !commentMode && activeThreadType === 1 && channelCap.supportsPoll !== false;
      case 'reminder': return !commentMode && channelCap.supportsReminder !== false;
      default:
        if (pinByTool.has(id)) return !commentMode;
        if (pluginByTool.has(id)) return !commentMode && !!activeAccountId;
        return false;
    }
  };
  const shownTools = visibleComposerTools(toolbarLayout, toolAvailable, isRecording);
  const pageCounter = !isFacebookPage(activeContact?.channel) ? null
    : commentThread && (!privateTo || editingMsg) ? commentCounter(text) : fbpTextCounter(text);
  const stickerOnBar = shownTools.bar.includes('sticker');
  const aiOnBar = shownTools.bar.includes('ai');
  const reminderOnBar = shownTools.bar.includes('reminder');
  const toolLookContext = { telegramUser: telegramUserChat, isGroup: activeThreadType === 1, notesCount: conversationNotes.count };
  const pluginToolBusy = (id: string) => {
    const button = pluginByTool.get(id);
    return !!button && pluginButtons.busy === pluginComposerButtonKey(button);
  };

  const openLibraryPicker = (type: 'image' | 'file' | 'video') => {
    setLibraryPickerType(type);
    setShowLibraryPicker(true);
  };
  const openPinnedShortcut = (shortcut: typeof pinnedIntegrationShortcuts[number]) => {
    setPinnedCtxMenu(null);
    setPinnedEditIconId(null);
    openIntegrationPanelTo(shortcut.integrationId, shortcut.action);
  };
  const toggleAiMenu = () => {
    setShowStickerPicker(false);
    setShowAiMenu(v => !v);
  };
  const toggleMoreMenu = () => {
    if (!showMoreMenu) {
      // Open toward the wider side of the toolbar (with most tools hidden, ⋯ sits on the left)
      const row = toolbarRowRef.current?.getBoundingClientRect();
      const button = moreMenuBtnRef.current?.getBoundingClientRect();
      if (row && button) setMoreAlign(button.left - row.left < row.right - button.right ? 'left' : 'right');
      setShowStickerPicker(false);
      setShowAiMenu(false);
    }
    setShowMoreMenu(v => !v);
  };
  /** A tool chosen in the ⋯ menu does what its toolbar button does. */
  const runToolFromMenu = (id: string) => {
    setShowMoreMenu(false);
    switch (id) {
      case 'sticker': handleSendSticker(); return;
      case 'image': case 'file': case 'video': openLibraryPicker(id); return;
      case 'voice': void handleVoiceToggle(); return;
      case 'format': setShowFormatBar(v => !v); return;
      case 'contactCard': setShowSendCard(true); return;
      case 'bankCard': setShowBankCard(true); return;
      case 'catalog': setShowCatalog(true); return;
      case 'quickMessages': setShowQuickManager(v => !v); return;
      case 'notes': useAppStore.getState().toggleNotesPanel(); return;
      case 'labels': toggleLocalLabels(); return;
      case 'ai': toggleAiMenu(); return;
      case 'poll': setShowCreatePoll(true); return;
      case 'reminder': setShowReminderPopup(true); return;
      case 'integrations': toggleIntegrationQuickPanel(); return;
    }
    const shortcut = pinByTool.get(id);
    if (shortcut) {
      openPinnedShortcut(shortcut);
      return;
    }
    const button = pluginByTool.get(id);
    if (button) void pluginButtons.run(button);
  };
  const moreMenuTools = (): MoreMenuTool[] => shownTools.more.map((id) => {
    const shortcut = pinByTool.get(id);
    if (shortcut) {
      // "Đơn của khách" keeps its order count in the ⋯ menu too.
      const icon = isShipCustomerOrdersPin(shortcut)
        ? <span className="relative inline-flex">{renderPinIcon(shortcut.icon)}<ShipOrdersPinCount accountId={activeAccountId} threadId={activeThreadId} className="-right-2.5 -top-2" /></span>
        : renderPinIcon(shortcut.icon);
      return { id, label: shortcut.actionLabel, sublabel: shortcut.integrationName, icon, onSelect: () => runToolFromMenu(id) };
    }
    const button = pluginByTool.get(id);
    if (button) {
      return {
        id, label: button.title, sublabel: button.pluginName, icon: <PluginComposerButtonIcon button={button} />,
        disabled: pluginToolBusy(id), onSelect: () => runToolFromMenu(id),
      };
    }
    const look = builtinComposerToolLook(id, toolLookContext);
    const labels = id === 'labels';
    return {
      id,
      label: labels ? (showLocalLabels ? tr('Ẩn nhãn local') : tr('Hiện nhãn local')) : (look?.label || id),
      sublabel: look?.sublabel,
      icon: labels && !showLocalLabels ? <LabelOffGlyph size={16} /> : look?.icon,
      color: look?.color,
      active: (id === 'format' && (showFormatBar || activeFmts.size > 0)) || (id === 'ai' && aiSuggestOn)
        || (id === 'notes' && showNotesPanel) || (id === 'quickMessages' && showQuickManager)
        || (id === 'integrations' && integrationPanelOpen),
      disabled: (sending && ['image', 'file', 'video', 'voice', 'contactCard', 'bankCard', 'catalog'].includes(id)) || (id === 'video' && isRecording),
      onSelect: () => runToolFromMenu(id),
    };
  });
  /** Every tool of the layout for the settings dialog, usable here or not (the dialog dims the others). */
  const toolbarSettingsTools = (): ToolbarSettingsTool[] => [...toolbarLayout.bar, ...toolbarLayout.more].map((id) => {
    const shortcut = pinByTool.get(id);
    if (shortcut) {
      return {
        id, label: shortcut.actionLabel, sublabel: shortcut.integrationName, icon: renderPinIcon(shortcut.icon),
        available: toolAvailable(id), onUnpin: () => unpinIntegrationShortcut(shortcut.id),
      };
    }
    const button = pluginByTool.get(id);
    if (button) {
      return { id, label: button.title, sublabel: button.pluginName, icon: <PluginComposerButtonIcon button={button} />, available: toolAvailable(id) };
    }
    const look = builtinComposerToolLook(id, { telegramUser: telegramUserChat });
    return { id, label: look?.label || id, icon: look?.icon, available: toolAvailable(id) };
  });

  /** A tool used from the ⋯ menu opens its pop-up over the ⋯ button, lined up like the menu. */
  const morePopover = (content: React.ReactNode, widthClass: string, ref?: React.Ref<HTMLDivElement>) => (
    <div ref={ref} className={`pointer-events-none absolute inset-y-0 ${moreAlign === 'left' ? 'left-0' : 'right-0'} ${widthClass}`}>
      <div className="pointer-events-auto">{content}</div>
    </div>
  );
  // Sticker (hidden in employee mode without permission). Personal Telegram: the Emoji · Sticker · GIF panel syncs with the account;
  // Telegram bots have no account sticker-set API → hidden
  const stickerPopover = !showStickerPicker ? null
    : telegramUserChat ? (activeAccountId ? (
        <TelegramMediaPicker
          accountId={activeAccountId}
          initialTab="stickers"
          emoji={renderEmojiGrid()}
          canSendMedia={hasChatPermission}
          onPick={handleSendTelegramSticker}
          onClose={() => setShowStickerPicker(false)}
          anchorRef={stickerOnBar ? stickerToolbarRef : moreMenuBtnRef}
          className="absolute bottom-full left-0 mb-2 z-50"
        />
      ) : null)
    : isFacebook(activeContact?.channel) ? (activeAccountId ? (
        <FacebookStickerPicker
          accountId={activeAccountId}
          imageStickers={activeThreadType !== 1}
          onPick={handleSendFacebookSticker}
          onClose={() => setShowStickerPicker(false)}
        />
      ) : null)
    : !hasStickerPicker ? null : (
      <StickerPicker
        getAuth={getAuth}
        onSelect={handleSendStickerItem}
        onSelectGif={isZalo(activeContact?.channel || CHANNEL.ZALO) ? handleSendZaloGif : undefined}
        onClose={() => setShowStickerPicker(false)}
        onInsertEmoji={(emoji) => { insertEmoji(emoji); }}
      />
    );
  const stickerPopoverWidth = telegramUserChat ? 'w-[22rem]' : isFacebook(activeContact?.channel) ? 'w-80' : 'w-96';
  const aiPopover = showAiMenu ? (
    <AiSuggestionMenu accountId={activeAccountId} threadId={activeThreadId} channel={activeContact?.channel}
      kind={aiSuggestKind} onAssistantChanged={aiSuggest.refresh} />
  ) : null;

  /** One tool on the row. */
  const renderBarTool = (id: string): React.ReactNode => {
    switch (id) {
      case 'sticker': return (
        <div className="relative" ref={stickerToolbarRef}>
          <ToolbarBtn onClick={handleSendSticker} title={telegramUserChat ? tr('Sticker · GIF') : tr('Sticker')} active={showStickerPicker}>
            <StickerGlyph />
          </ToolbarBtn>
          {stickerPopover}
        </div>
      );
      // Send image / file / video → open the library (hidden in employee mode without permission)
      case 'image': return (
        <ToolbarBtn onClick={() => openLibraryPicker('image')} title={tr('Gửi ảnh')} disabled={sending}><ImageGlyph /></ToolbarBtn>
      );
      case 'file': return (
        <ToolbarBtn onClick={() => openLibraryPicker('file')} title={tr('Gửi file')} disabled={sending}><FileGlyph /></ToolbarBtn>
      );
      case 'video': return (
        <ToolbarBtn onClick={() => openLibraryPicker('video')} title={tr('Gửi video')} disabled={sending || isRecording}><VideoGlyph /></ToolbarBtn>
      );
      // Voice recording (hidden in employee mode without permission); while recording it stays on the row (stop + timer)
      case 'voice': return (
        <>
          <ToolbarBtn
            onClick={handleVoiceToggle}
            title={isRecording ? tr('Dừng & gửi ghi âm') : tr('Ghi âm giọng nói')}
            disabled={sending}
            active={isRecording}
          >
            {isRecording ? (
              <svg width="1.125rem" height="1.125rem" viewBox="0 0 24 24" fill="currentColor" stroke="none">
                <rect x="6" y="6" width="12" height="12" rx="2" className="text-red-400"/>
              </svg>
            ) : <MicGlyph />}
          </ToolbarBtn>
          {isRecording && (
            <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-red-950/30 border border-red-800/40">
              <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse"/>
              <span className="text-xs text-red-300 font-mono tabular-nums">
                {Math.floor(recordingDuration / 60).toString().padStart(2, '0')}:{(recordingDuration % 60).toString().padStart(2, '0')}
              </span>
              <button
                onClick={cancelRecording}
                className="ml-1 text-muted-foreground hover:text-red-400 transition-colors"
                title={tr('Huỷ ghi âm')}
              >
                <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
              </button>
            </div>
          )}
        </>
      );
      case 'format': return (
        <ToolbarBtn onClick={() => setShowFormatBar(v => !v)} title={tr('Định dạng')} active={showFormatBar || activeFmts.size > 0}><FormatGlyph /></ToolbarBtn>
      );
      case 'contactCard': return (
        <ToolbarBtn onClick={() => setShowSendCard(true)} title={tr('Gửi danh thiếp')} disabled={sending}><ContactCardGlyph /></ToolbarBtn>
      );
      case 'bankCard': return (
        <ToolbarBtn onClick={() => setShowBankCard(true)} title={tr('Gửi thẻ ngân hàng')} disabled={sending}><BankCardGlyph /></ToolbarBtn>
      );
      // Send product from the Zalo Business catalog (ZL-04)
      case 'catalog': return (
        <ToolbarBtn onClick={() => setShowCatalog(true)} title={tr('Gửi sản phẩm (Zalo Business)')} disabled={sending}><CatalogGlyph /></ToolbarBtn>
      );
      case 'quickMessages': return (
        <ToolbarBtn onClick={() => setShowQuickManager(v => !v)} title={tr('Tin nhắn nhanh')} active={showQuickManager}><QuickMessageGlyph /></ToolbarBtn>
      );
      // Notes panel (Ctrl+N; Zalo group notes from its header): a conversation with saved notes shows their number in orange
      case 'notes': return (
        <button
          type="button"
          onClick={() => useAppStore.getState().toggleNotesPanel()}
          title={conversationNotes.count > 0
            ? tr('{{count}} ghi chú đã lưu (Ctrl+N)', { count: conversationNotes.count })
            : tr('Ghi chú (Ctrl+N)')}
          className={`h-8 min-w-[2rem] px-1.5 rounded-lg flex items-center justify-center gap-1 transition-colors hover:bg-muted ${
            conversationNotes.count > 0 ? 'text-orange-400 hover:text-orange-300' : 'text-muted-foreground hover:text-foreground'
          } ${showNotesPanel ? 'bg-muted' : ''} press`}
        >
          <FileTextIcon className="w-[1.125rem] h-[1.125rem]" />
          {conversationNotes.count > 0 && <span className="text-xs font-semibold tabular-nums leading-none">{conversationNotes.count}</span>}
        </button>
      );
      case 'labels': return (
        <ToolbarBtn onClick={toggleLocalLabels} title={showLocalLabels ? tr('Ẩn nhãn local') : tr('Hiện nhãn local')}>
          {showLocalLabels ? <LabelGlyph /> : <LabelOffGlyph />}
        </ToolbarBtn>
      );
      // AI suggestions toggle with dropdown
      case 'ai': return (
        <div ref={aiMenuRef} className="relative">
          <ToolbarBtn
            onClick={toggleAiMenu}
            title={aiSuggest.loading ? tr('Gợi ý AI: đang gợi ý câu trả lời…')
              : aiSuggest.error ? tr('Gợi ý AI: không gọi được AI ({{error}})', { error: aiSuggest.error }) : tr('Gợi ý AI')}
            active={aiSuggestOn}
          >
            <span className="leading-none relative">
              <BotIcon className="w-5 h-5" />
              {/* AI in progress: the star turns into a small spinner at the corner of the button; the most recent call failed: red star */}
              {aiSuggest.loading ? (
                <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" aria-hidden="true" />
              ) : (
                <SparklesIcon className={`absolute bottom-4 left-2 w-3 h-3${aiSuggest.error ? ' ai-tool-sparkle-error' : ''}`} />
              )}
            </span>
          </ToolbarBtn>
          {aiPopover}
        </div>
      );
      case 'poll': return (
        <ToolbarBtn onClick={() => setShowCreatePoll(true)} title={tr('Tạo bình chọn')}><ChartIcon className="w-[1.125rem] h-[1.125rem]" /></ToolbarBtn>
      );
      case 'reminder': return (
        <ToolbarBtn ref={reminderBtnRef} onClick={() => setShowReminderPopup(true)} title={tr('Tạo nhắc hẹn')} active={showReminderPopup}>
          <ClockIcon className="w-[1.125rem] h-[1.125rem]" />
        </ToolbarBtn>
      );
      case 'integrations': return (
        <ToolbarBtn onClick={() => toggleIntegrationQuickPanel()} title={tr('Tích hợp nhanh')} active={integrationPanelOpen}>
          <PluginIcon className="w-[1.125rem] h-[1.125rem]" />
        </ToolbarBtn>
      );
    }
    // Integration shortcut pinned from the integration panel (right click: change the icon / unpin)
    const shortcut = pinByTool.get(id);
    if (shortcut) return (
      <div className="relative flex-shrink-0">
        <ToolbarBtn
          onClick={() => openPinnedShortcut(shortcut)}
          title={tr('{{actionLabel}} ({{integrationName}})\nChuột phải để sửa / xóa', { actionLabel: shortcut.actionLabel, integrationName: shortcut.integrationName })}
          onContextMenu={e => {
            e.preventDefault();
            setPinnedEditIconId(null);
            setPinnedCtxMenu(pinnedCtxMenu === shortcut.id ? null : shortcut.id);
          }}
        >
          {renderPinIcon(shortcut.icon, 'w-[1.125rem] h-[1.125rem]')}
        </ToolbarBtn>
        {/* "Đơn của khách" (Ship Nhanh): order count of this conversation in the icon's corner */}
        {isShipCustomerOrdersPin(shortcut) && <ShipOrdersPinCount accountId={activeAccountId} threadId={activeThreadId} />}
        {pinnedCtxMenu === shortcut.id && (
          <PinContextMenu
            onEditIcon={() => {
              setPinnedCtxMenu(null);
              setPinnedEditIconId(shortcut.id);
            }}
            onDelete={() => {
              unpinIntegrationShortcut(shortcut.id);
              setPinnedCtxMenu(null);
            }}
            onClose={() => setPinnedCtxMenu(null)}
          />
        )}
        {pinnedEditIconId === shortcut.id && (
          <PinEmojiPicker
            onSelect={icon => { editPinnedShortcutIcon(shortcut.id, icon); setPinnedEditIconId(null); }}
            onClose={() => setPinnedEditIconId(null)}
          />
        )}
      </div>
    );
    // Plugin button (contributes.composerButtons): belongs to the conversation, not the comments section
    const button = pluginByTool.get(id);
    if (button) return (
      <button
        type="button"
        title={`${button.title} (${button.pluginName})`}
        disabled={pluginToolBusy(id)}
        onClick={() => { void pluginButtons.run(button); }}
        className="w-8 h-8 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-50 transition-colors press-sm"
      >
        <PluginComposerButtonIcon button={button} />
      </button>
    );
    return null;
  };

  return (
    <div
      className="border-t border-border bg-card flex-shrink-0 relative"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {/* Drag-overlay */}
      {isDragging && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm rounded-lg border-2 border-dashed border-blue-500 pointer-events-none"
          onDragEnter={(e) => { e.preventDefault(); e.stopPropagation(); }}
          onDragLeave={(e) => { e.preventDefault(); e.stopPropagation(); }}
          onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
          onDrop={(e) => { e.preventDefault(); e.stopPropagation(); }}
        >
          <div className="flex flex-col items-center gap-3 text-center">
            <svg width="3rem" height="3rem" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" strokeWidth="1.5" className="drop-shadow-lg">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="17 8 12 3 7 8"/>
              <line x1="12" y1="3" x2="12" y2="15"/>
            </svg>
            <p className="text-blue-400 font-medium text-sm">{tr('Thả file / ảnh để gửi')}</p>
            <p className="text-muted-foreground text-xs">{tr('Hỗ trợ ảnh, video, file')}</p>
          </div>
        </div>
      )}

      {/* AI suggestions: only when suggestions exist (while calling AI → spin on the AI button); when called again for a new message, keep the old suggestions, faded */}
      {aiSuggest.suggestions.length > 0 && (
        <div className="ai-suggestion-bar border-b overflow-x-auto">
          <span className="ai-suggestion-badge">
            <SparklesIcon className="w-3 h-3" />
            <span>{tr('Gợi ý AI')}</span>
          </span>
          {aiSuggest.suggestions.map((s, i) => (
            <button
              key={i}
              onClick={() => { setText(s); if (textareaRef.current) textareaRef.current.innerText = s; aiSuggest.dismiss(); }}
              className={`ai-suggestion-chip pv-reveal group${aiSuggest.refreshing ? ' opacity-60' : ''}`}
              title={s}
            >
              <span className="ai-suggestion-chip-text pv-message line-clamp-2 break-words">{s}</span>
            </button>
          ))}
          <button
            onClick={aiSuggest.dismiss}
            className="ai-suggestion-close"
            title={tr('Ẩn gợi ý')}
          >
            ✕
          </button>
        </div>
      )}

      {commentThread && activeAccountId && !editingMsg && (
        <FbpCommentComposerBar accountId={activeAccountId} threadId={activeThreadId!} privateTo={privateTo} />
      )}

      {/* Reply preview */}
      {replyTo && (
        <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
          <div className="flex-1 border-l-2 border-blue-500 pl-2 min-w-0 flex items-center gap-2">
            <div className="flex-1 min-w-0">
              <p className="text-xs text-blue-400 font-medium">{tr('Trả lời')}</p>
              <p className="pv-message text-xs text-muted-foreground truncate"><PreviewText text={parseReplyContent(replyTo.content, replyTo.msg_type, replyTo.channel, replyTo.attachments)} /></p>
            </div>
            {isVideoType(replyTo.msg_type) ? (() => {
              const thumb = pickGalleryThumb(replyTo);
              const src = thumb.localPath ? toLocalMediaUrl(thumb.localPath) : thumb.url;
              return src ? (
                <div className="relative w-10 h-10 flex-shrink-0 overflow-hidden rounded border border-input">
                  <img src={src} alt="" className="pv-media w-full h-full object-cover"
                    onError={(e) => { const box = e.currentTarget.parentElement; if (box) box.style.display = 'none'; }} />
                  <QuoteVideoMark />
                </div>
              ) : null;
            })() : isImageMsg(replyTo.msg_type, replyTo.content) && (() => {
              const imgs = extractReplyImages(replyTo.content, replyTo.attachments);
              return imgs.length > 0 ? (
                <div className="flex gap-1 flex-shrink-0">
                  {imgs.slice(0, 3).map((url, i) => (
                    <img key={i} src={url} alt="" className="pv-media w-10 h-10 rounded object-cover border border-input"
                      onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                  ))}
                  {imgs.length > 3 && <div className="w-10 h-10 rounded bg-accent flex items-center justify-center text-xs text-foreground/80">+{imgs.length - 3}</div>}
                </div>
              ) : null;
            })()}
          </div>
          <button onClick={() => setReplyTo(null)} className="text-muted-foreground hover:text-foreground flex-shrink-0 text-lg leading-none">✕</button>
        </div>
      )}

      {/* Edit mode indicator */}
      {editingMsg && (
        <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
          <div className="flex-1 border-l-2 border-amber-500 pl-2 min-w-0">
            <p className="text-xs text-amber-400 font-medium">{commentThread ? tr('Đang sửa bình luận') : tr('Đang sửa tin nhắn')}</p>
            <p className="pv-message text-xs text-muted-foreground truncate">{editingMsg.content || ''}</p>
          </div>
          <button onClick={() => { setEditingMsg(null); }} className="text-muted-foreground hover:text-foreground flex-shrink-0 text-lg leading-none">✕</button>
        </div>
      )}

      {/* Pasted / dropped images waiting to be sent: shown whole, a click opens the image viewer */}
      <ClipboardImageStrip
        images={clipboardImages}
        accountId={activeAccountId}
        onRemove={(id) => setClipboardImages(prev => prev.filter(i => i.id !== id))}
        onClear={() => setClipboardImages([])}
      />

      {/* Local labels failed to load (employee mode) and there are no labels to show yet: a compact "Thử lại" (Retry) instead of hiding the whole label row */}
      {showLocalLabels && localLabels.length === 0 && localLabelsFailed && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border/50 text-xs text-muted-foreground">
          <span>{tr('Không tải được Nhãn Local')}</span>
          <button type="button" onClick={() => { void loadLocalLabelsForThread(); }} className="inline-flex items-center gap-1 text-primary hover:underline">
            {trx('<0/>Thử lại', { 0: <RefreshIcon className="w-3 h-3" /> })}
          </button>
        </div>
      )}

      {/* Local label row - Pancake-style horizontal pills */}
      {showLocalLabels && localLabels.length > 0 && (
        <div className="flex items-start gap-1.5 px-3 py-2 border-b border-border/50 transition-colors">
          <div ref={labelRowRef} className="flex flex-wrap gap-1.5 flex-1 min-w-0" style={{ maxHeight: localLabelExpanded ? 'none' : rem(56), overflow: localLabelExpanded ? 'visible' : 'hidden',}}>
            {localLabels.map(label => {
            const active = threadLocalLabelIds.has(label.id);
            const isToggling = togglingLocalLabelId === label.id;
            return (
              <button
                key={label.id}
                onClick={() => handleToggleLocalLabel(label)}
                disabled={isToggling}
                aria-pressed={active}
                className={`inline-flex items-center gap-1 px-3 text-12 py-1 rounded-full text-11 font-medium whitespace-nowrap transition-[opacity,transform,box-shadow] duration-150 border ${
                  isToggling ? 'scale-95 opacity-60' : 'hover:scale-[1.03]'
                } ${active ? 'shadow-sm' : ''} press`}
                style={active ? {
                  backgroundColor: label.color || '#3b82f6',
                  color: label.text_color || '#fff',
                  borderColor: label.color,
                } : {
                  backgroundColor: `${label.color || '#3b82f6'}85`,
                  color: label.text_color || '#93c5fd',
                  borderColor: `${label.color || '#3b82f6'}80`,
                  opacity: 0.75,
                }}
                title={active ? tr('✓ {{name}} - nhấn để gỡ', { name: label.name }) : tr('Gắn nhãn "{{name}}"', { name: label.name })}
              >
                {/* Attached = the solid colour; no extra check mark after the name. */}
                <span className="leading-none">{label.name}</span>
              </button>
            );
          })}
          </div>
          {/* Right-side controls: expand/collapse arrow + close X */}
          <div className="flex items-center gap-1 flex-shrink-0 ml-1">
            {/* The latest load failed: the old labels are shown (the attached labels may not be correct) → retry */}
            {localLabelsFailed && (
              <button type="button" onClick={() => { void loadLocalLabelsForThread(); }} className="text-warning hover:text-foreground flex-shrink-0" title={tr('Không tải được Nhãn Local mới nhất — bấm để thử lại')}>
                <RefreshIcon className="w-4 h-4" />
              </button>
            )}
            {localLabelCanExpand && (
              <button type="button" onClick={() => setLocalLabelExpanded(v => !v)} className="text-muted-foreground hover:text-foreground/80 flex-shrink-0" title={localLabelExpanded ? tr('Thu gọn') : tr('Xem tất cả')}>
                {localLabelExpanded ? (
                    <svg width="1.125rem" height="1.125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polyline points="6 9 12 15 18 9" />
                    </svg>
                ) : (
                    <svg width="1.125rem" height="1.125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polyline points="6 15 12 9 18 15" />
                    </svg>
                )}
              </button>
            )}
            <button type="button" onClick={() => { setShowLocalLabels(false); localStorage.setItem('show_local_labels', '0'); }} className="text-red-400 hover:text-red-300 flex-shrink-0" title={tr('Đóng danh sách nhãn')}>
              <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <line x1="18" y1="6" x2="6" y2="18"/>
                <line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>
        </div>
      )}


      {/* ── Inline sticker suggestions (Zalo-style) - above toolbar ── */}
      {inlineStickerSuggestions.length > 0 && (
        <div
          className="inline-sticker-bar flex items-center gap-1.5 px-2 py-1.5 border-b border-border/50 overflow-x-auto"
          style={{ scrollbarWidth: 'none' }}
          onWheel={e => {
            // Convert vertical wheel to horizontal scroll so mouse wheel works naturally
            if (e.deltaY !== 0) {
              e.preventDefault();
              e.currentTarget.scrollBy({ left: e.deltaY, behavior: 'auto' });
            }
          }}
        >
          <StickerIcon className="size-4 text-muted-foreground flex-shrink-0 mr-0.5" />
          {inlineStickerSuggestions.map((s: any) => (
            <button
              key={s.id}
              onClick={() => handleInlineStickerSend(s)}
              className="flex-shrink-0 w-12 h-12 rounded-xl hover:bg-muted/80 flex items-center justify-center overflow-hidden transition-[color,background-color,border-color,transform] hover:scale-110 p-0.5 press-sm"
              title={s.text || tr('Sticker {{id}} - bấm để gửi', { id: s.id })}
            >
              {s.stickerUrl ? (
                <img
                  src={s.stickerUrl}
                  alt=""
                  className="w-full h-full object-contain"
                  loading="lazy"
                  onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
                />
              ) : (
                <StickerIcon className="size-6 text-muted-foreground" />
              )}
            </button>
          ))}
          <button
            onClick={() => {
              // Hidden until the text changes (a pending API answer must not bring the bar back)
              if (inlineStickerTimerRef.current) clearTimeout(inlineStickerTimerRef.current);
              setInlineStickerSuggestions([]);
            }}
            className="flex-shrink-0 w-6 h-6 rounded-full hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground/80 text-10 transition-colors ml-0.5 press-sm"
            title={tr('Ẩn gợi ý sticker')}
          >
            ✕
          </button>
        </div>
      )}

      {/* ── Contact card suggestion bar (phone number detected) ── */}
      {(contactCardSuggestion || contactCardLoading) && (
        <div className="flex items-center gap-3 px-3 py-2 border-b border-blue-500/30 bg-blue-950/30">
          {contactCardLoading ? (
            <div className="flex items-center gap-3 flex-1">
              <div className="w-9 h-9 rounded-full bg-blue-800/50 animate-pulse flex-shrink-0" />
              <div className="flex-1 space-y-1.5">
                <div className="h-3 w-28 bg-blue-800/40 rounded animate-pulse" />
                <div className="h-2.5 w-20 bg-blue-800/30 rounded animate-pulse" />
              </div>
            </div>
          ) : contactCardSuggestion ? (
            <>
              <div className="w-9 h-9 rounded-full overflow-hidden flex-shrink-0 bg-blue-800/50">
                {contactCardSuggestion.avatarUrl ? (
                  <img src={toLocalMediaUrl(contactCardSuggestion.avatarUrl)} alt="" className="w-full h-full object-cover"
                    onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />
                ) : (
                  <PeerInitials id={contactCardSuggestion.userId} name={contactCardSuggestion.displayName} className="w-full h-full text-xs" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-blue-200 truncate">{contactCardSuggestion.displayName}</p>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <p className="text-xs text-blue-300/80">{contactCardSuggestion.phone}</p>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      navigator.clipboard.writeText(contactCardSuggestion.phone).then(() => {
                        showNotification(tr('Đã copy số điện thoại'), 'success');
                      }).catch(() => {});
                    }}
                    className="text-10 text-blue-400/60 hover:text-blue-200 transition-colors px-1 py-0.5 rounded hover:bg-blue-800/40 press-sm"
                    title={tr('Copy số điện thoại')}
                  >
                    <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                      <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>
                    </svg>
                  </button>
                </div>
              </div>
              <span className="text-11 text-blue-300/70 flex-shrink-0 bg-blue-900/40 px-2.5 py-1 rounded-full border border-blue-500/30">
                {tr('Danh thiếp')}
              </span>
              <button
                onClick={() => { setContactCardSuggestion(null); setContactCardLoading(false); lastDetectedPhoneRef.current = ''; }}
                className="flex-shrink-0 w-5 h-5 rounded-full hover:bg-blue-800/50 flex items-center justify-center text-blue-300/70 hover:text-blue-200 text-xs transition-colors press-sm"
                title={tr('Bỏ gợi ý')}
              >
                ✕
              </button>
            </>
          ) : null}
        </div>
      )}

      {/* ── Toolbar row: tools in the user's order (⋯ menu → gear); a tool hidden from the row is in the ⋯ menu ── */}
      <div ref={toolbarRowRef} className="flex items-center gap-1 px-2 pt-2 pb-1 border-b border-border/50">
        {shownTools.bar.map((id, index) => (
          <React.Fragment key={id}>
            {/* Pinned integration shortcuts start after a thin divider */}
            {isPinTool(id) && index > 0 && !isPinTool(shownTools.bar[index - 1]) && <div className="w-px h-4 bg-muted mx-0.5 flex-shrink-0" />}
            {renderBarTool(id)}
          </React.Fragment>
        ))}

        {/* ⋯: the tools moved off the row (by default poll, reminder, integrations) and the gear of the toolbar settings */}
        <div className="relative">
          <ToolbarBtn ref={moreMenuBtnRef} onClick={toggleMoreMenu} title={tr('Thêm tính năng')} active={showMoreMenu}>
            <MoreGlyph />
          </ToolbarBtn>
          {!stickerOnBar && stickerPopover && morePopover(stickerPopover, stickerPopoverWidth)}
          {!aiOnBar && aiPopover && morePopover(aiPopover, 'w-72', aiMenuRef)}
          {showMoreMenu && (
            <MoreToolsMenu
              title={activeThreadType === 1 ? tr('Tính năng nhóm') : tr('Tính năng')}
              tools={moreMenuTools()}
              align={moreAlign}
              anchorRef={moreMenuBtnRef}
              onCustomize={() => { setShowMoreMenu(false); setShowToolbarSettings(true); }}
              onClose={() => setShowMoreMenu(false)}
            />
          )}
        </div>

        {/* Quick messages and the reminder place themselves (fixed), wherever their button is */}
        {showQuickManager && (
          <QuickMessageManagerPanel
            onSelect={handleSelectFromPanel}
            onClose={() => {
              setShowQuickManager(false);
              if (activeAccountId) {
                const account = getActiveAccount();
                if (account) {
                  const channelCap = getCapability((account.channel || CHANNEL.ZALO) as any);
                  const auth = buildZaloAuth(account);
                  const mode = channelCap.quickMessageSyncMode === 'local' ? 'local' : ((localStorage.getItem(`qm_mode_${activeAccountId}`) as 'zalo' | 'local') || 'local');
                  if (channelCap.quickMessageSyncMode !== 'local') invalidateZaloQuickMessageCache(activeAccountId);
                  fetchQuickMessages(auth, activeAccountId, mode, true).then(setQuickMessages).catch(() => {});
                }
              }
            }}
          />
        )}
        {showReminderPopup && activeThreadId && (
          <ReminderPanel
            threadId={activeThreadId}
            threadType={activeThreadType || 0}
            onClose={() => setShowReminderPopup(false)}
            anchorRef={reminderOnBar ? reminderBtnRef : moreMenuBtnRef}
          />
        )}

        {/* Shortcuts: keyboard icon, click to see the list of shortcuts */}
        <div className="relative ml-auto">
          <ToolbarBtn
            ref={shortcutsBtnRef}
            onClick={() => setShowShortcuts(v => !v)}
            title={tr('Phím tắt')}
            active={showShortcuts}
          >
            <svg width="1.125rem" height="1.125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2" y="4" width="20" height="16" rx="2" />
              <line x1="6" y1="8" x2="6.01" y2="8" />
              <line x1="10" y1="8" x2="10.01" y2="8" />
              <line x1="14" y1="8" x2="14.01" y2="8" />
              <line x1="18" y1="8" x2="18.01" y2="8" />
              <line x1="6" y1="12" x2="6.01" y2="12" />
              <line x1="10" y1="12" x2="10.01" y2="12" />
              <line x1="14" y1="12" x2="14.01" y2="12" />
              <line x1="18" y1="12" x2="18.01" y2="12" />
              <line x1="6" y1="16" x2="6.01" y2="16" />
              <line x1="10" y1="16" x2="10.01" y2="16" />
              <line x1="14" y1="16" x2="14.01" y2="16" />
              <line x1="18" y1="16" x2="18.01" y2="16" />
            </svg>
          </ToolbarBtn>

          {showShortcuts && (
            <ShortcutsPopup
              onClose={() => setShowShortcuts(false)}
            />
          )}
        </div>

      </div>

      {/* Toolbar settings (gear in the ⋯ menu): changes apply at once */}
      {showToolbarSettings && (
        <ComposerToolbarSettings
          open
          layout={toolbarLayout}
          tools={toolbarSettingsTools()}
          customized={!sameComposerToolbarLayout(toolbarLayout, toolbarDefaults)}
          onChange={next => useComposerToolbarStore.getState().setLayout(next)}
          onReset={() => useComposerToolbarStore.getState().resetLayout()}
          onClose={() => setShowToolbarSettings(false)}
        />
      )}

      {/* ── Format bar (expandable) ── */}
      {showFormatBar && (
        <div className="flex items-center gap-1 px-3 py-1.5 border-b border-border/50 flex-wrap">
          {/* Bold */}
          <FmtBtn active={activeFmts.has('b')} onClick={() => applyFormat('b')} title={tr('Đậm (Ctrl+B)')}>
            <span className="font-bold text-sm leading-none">B</span>
          </FmtBtn>
          {/* Italic */}
          <FmtBtn active={activeFmts.has('i')} onClick={() => applyFormat('i')} title={tr('Nghiêng (Ctrl+I)')}>
            <span className="italic text-sm leading-none">I</span>
          </FmtBtn>
          {/* Underline */}
          <FmtBtn active={activeFmts.has('u')} onClick={() => applyFormat('u')} title={tr('Gạch dưới (Ctrl+U)')}>
            <span className="underline text-sm leading-none">U</span>
          </FmtBtn>
          {/* Strikethrough */}
          <FmtBtn active={activeFmts.has('s')} onClick={() => applyFormat('s')} title={tr('Gạch ngang')}>
            <span className="line-through text-sm leading-none">S</span>
          </FmtBtn>

          <div className="w-px h-4 bg-accent mx-1" />

          {/* Font size */}
          <FmtBtn active={activeFmts.has('f_13')} onClick={() => applyFormat('f_13')} title={tr('Chữ nhỏ')}>
            <span className="text-xs leading-none font-medium">A</span>
          </FmtBtn>
          <FmtBtn active={activeFmts.has('f_18')} onClick={() => applyFormat('f_18')} title={tr('Chữ lớn')}>
            <span className="text-base leading-none font-medium">A</span>
          </FmtBtn>

          <div className="w-px h-4 bg-accent mx-1" />

          {/* Colors */}
          {([
            { st: 'c_db342e', color: '#db342e', label: tr('Đỏ') },
            { st: 'c_f27806', color: '#f27806', label: tr('Cam') },
            { st: 'c_f7b503', color: '#f7b503', label: tr('Vàng') },
            { st: 'c_15a85f', color: '#15a85f', label: tr('Xanh lá') },
          ] as const).map(({ st, color, label }) => (
            <button
              key={st}
              onMouseDown={(e) => { e.preventDefault(); applyFormat(st); }}
              title={label}
              className={`w-5 h-5 rounded-full border-2 transition-[color,background-color,border-color,transform] hover:scale-110 ${activeFmts.has(st) ? 'border-white scale-110' : 'border-transparent'}`}
              style={{ backgroundColor: color }}
            />
          ))}

          <div className="w-px h-4 bg-accent mx-1" />

          {/* Clear all formats */}
          {fmtRanges.length > 0 && (
            <button
                onMouseDown={(e) => {
                  e.preventDefault();
                  setFmtRanges([]);
                  setActiveFmts(new Set());
                  const el = textareaRef.current;
                  if (el) {
                    el.textContent = getPlainText(el);
                    requestAnimationFrame(() => el.focus());
                  }
                }}
                title={tr('Xóa tất cả định dạng')}
              className="text-xs text-muted-foreground hover:text-red-400 px-1.5 py-0.5 rounded hover:bg-muted transition-colors press"
            >{tr('✕ Xóa định dạng')}</button>
          )}

          {/* Hint: select text to apply */}
          {fmtRanges.length === 0 && (
            <span className="text-xs text-muted-foreground ml-auto">{tr('Chọn văn bản rồi bấm định dạng')}</span>
          )}
          {fmtRanges.length > 0 && (
            <span className="text-xs text-blue-400 ml-auto">
              {trx('{{count}} định dạng đang áp dụng', { count: fmtRanges.length })}
            </span>
          )}
        </div>
      )}

      {/* SendCard Modal */}
      {showSendCard && activeThreadId && (
        <SendCardModal
          threadId={activeThreadId}
          threadType={activeThreadType}
          onClose={() => setShowSendCard(false)}
        />
      )}

      {/* BankCard Modal */}
      {showBankCard && activeThreadId && (
        <BankCardModal
          threadId={activeThreadId}
          threadType={activeThreadType}
          onClose={() => setShowBankCard(false)}
        />
      )}

      {/* Zalo Business product catalog (ZL-04) */}
      {showCatalog && activeThreadId && activeAccountId && (
        <ZaloCatalogPicker accountId={activeAccountId} threadId={activeThreadId} threadType={activeThreadType}
          onClose={() => setShowCatalog(false)} />
      )}

      {/* Create Poll Dialog - group only */}
      {showCreatePoll && activeThreadId && activeAccountId && (
        <CreatePollDialog
          groupId={activeThreadId}
          activeAccountId={activeAccountId}
          channel={activeContact?.channel || CHANNEL.ZALO}
          onClose={() => setShowCreatePoll(false)}
        />
      )}

      {/* ── Input row ── */}
      <div className="relative flex items-end gap-2 px-3 py-2">
        {/* Bot Menu button, before the message input */}
        {isTelegramUser(activeContact?.channel) && activeContact?.is_cov_bot === 1 && (() => {
          const hasMainApp = activeContact?.has_main_app === 1;
          let menuBtnLabel = hasMainApp ? 'Open' : 'Menu';
          let menuBtnType: 'main_app' | 'commands' | 'custom' | 'default' = hasMainApp ? 'main_app' : 'commands';
          let menuBtnUrl = '';
          if (!hasMainApp) {
            try {
              const mb = activeContact.menu_button ? JSON.parse(activeContact.menu_button) : null;
              if (mb?.type === 'custom' && mb.text) { menuBtnLabel = mb.text; menuBtnType = 'custom'; menuBtnUrl = mb.url || ''; }
              else if (mb?.type === 'commands') { menuBtnType = 'commands'; }
              else if (mb?.type === 'default') { menuBtnType = 'default'; }
            } catch {}
          }
          return (<>
          <div ref={botMenuRef} className="relative flex-shrink-0 mb-0.5">
            <button
              onClick={() => {
                // Mini App opens inside the app like Telegram (lib/chat/telegram/telegramMiniApp): main app / bot menu button
                const botName = activeContact?.alias || activeContact?.display_name || undefined;
                if (menuBtnType === 'main_app' && activeAccountId && activeThreadId) {
                  openTelegramMiniApp({ accountId: activeAccountId, botId: activeThreadId, peerId: activeThreadId, kind: 'main', botName });
                } else if (menuBtnType === 'custom' && menuBtnUrl && activeAccountId && activeThreadId) {
                  openTelegramMiniApp({
                    accountId: activeAccountId, botId: activeThreadId, peerId: activeThreadId, kind: 'menu', url: menuBtnUrl, botName,
                  });
                } else {
                  handleToggleBotMenu();
                }
              }}
              className={`px-3 py-2 text-xs font-medium rounded-xl transition-colors ${showBotMenu ? 'bg-blue-600 text-white-important' : menuBtnType === 'main_app' ? 'bg-green-600 text-white-important hover:bg-green-500' : 'bg-blue-600/80 text-white-important hover:bg-blue-500'} press`}
            >
              {menuBtnLabel}
            </button>
            {botListShown && (
              <div className="absolute bottom-full left-0 mb-2 w-80 bg-card border border-border rounded-xl shadow-2xl z-50 max-h-72 overflow-y-auto">
                {botCommandsLoading ? (
                  <div className="flex items-center justify-center py-6 text-muted-foreground text-xs">
                    <div className="w-4 h-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin mr-2" />
                    {tr('Đang tải lệnh...')}
                  </div>
                ) : botSuggestions.length === 0 ? (
                  <div className="py-6 text-center text-subtle-foreground text-xs">
                    {tr('Bot này chưa có lệnh nào')}
                  </div>
                ) : (
                  <div className="py-1">
                    {botSuggestions.map((cmd, idx) => (
                      <button
                        key={cmd.command}
                        data-bot-cmd
                        onClick={() => handleSendBotCommand(cmd.command)}
                        // Not mouseenter: a pointer that only rests where the list opens must not change what Enter sends
                        onMouseMove={() => setBotCmdSelectedIdx(idx)}
                        className={`w-full flex items-start gap-3 px-4 py-2.5 text-left ${idx === botLitIdx ? 'bg-accent' : ''}`}
                      >
                        <span className="text-blue-400 font-medium text-sm flex-shrink-0">/{cmd.command}</span>
                        <span className="text-muted-foreground text-xs mt-0.5 leading-relaxed">{cmd.description}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          </>
        )})()}
        {/* Quick message dropdown - show whenever / is typed at start (skip for bot chats) */}
        {showQuickDropdown && (
          <div className="absolute bottom-full left-3 right-3 mb-1 z-30">
            <QuickMessageDropdown
              items={quickMatches}
              selectedIdx={quickLitIdx}
              onHover={setQuickSelectedIdx}
              onSelect={handleSelectQuickMessage}
              onManage={() => { setShowQuickDropdown(false); setShowQuickManager(true); }}
            />
          </div>
        )}

        {/* @ Mention dropdown: groups only; the list is read from the DB by page (scroll near the end → next page) */}
        {mentionListShown && (
          <div
            ref={mentionListRef}
            className="absolute bottom-full left-3 right-3 mb-1 bg-card border border-input rounded-xl shadow-2xl z-30 overflow-hidden"
            style={{ maxHeight: '15rem', overflowY: 'auto' }}
            onScroll={(e) => {
              const el = e.currentTarget;
              if (el.scrollHeight - el.scrollTop - el.clientHeight < 160) mentionList.loadMore();
            }}
          >
            <p className="text-xs text-muted-foreground px-3 py-1.5 border-b border-border sticky top-0 bg-card z-10 flex items-center gap-2">
              <span className="min-w-0 truncate">{trx('Nhắc đến thành viên{{v1}}', { v1: mentionSearch ? ` - "${mentionSearch}"` : '' })}</span>
              {(mentionList.syncing || mentionList.searching) && (
                <span className="flex items-center gap-1 text-cyan-400 flex-shrink-0">
                  <Spinner size={3} />
                  <span className="text-10">{mentionList.searching ? tr('Đang tìm trên Telegram...') : tr('Đang tải thành viên...')}</span>
                </span>
              )}
            </p>
            {filteredMentions.map((member, idx) => (
              <button
                key={member.userId}
                data-mention-idx={idx}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSelectMention(member)}
                onMouseMove={() => setMentionSelectedIdx(idx)}
                className={`w-full flex items-center gap-3 px-3 py-2 text-left scroll-mt-8 ${idx === mentionLitIdx ? 'bg-accent' : ''}`}
              >
                {member.avatar ? (
                  <img src={toLocalMediaUrl(member.avatar)} alt="" className="w-7 h-7 rounded-full object-cover flex-shrink-0" />
                ) : (
                  <PeerInitials id={member.userId} name={member.displayName} fallback="U" className="w-7 h-7 text-10" />
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-foreground truncate">{member.displayName}</p>
                  {member.username && (
                    <p className="text-11 text-cyan-400 truncate">@{member.username}</p>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}

        {/* Rich-text editor (contenteditable) */}
        <div className="relative flex-1" style={{ minHeight: '2.25rem', maxHeight: '8rem' }}>
          {/* Placeholder */}
          {!text && (
            <span
              className="absolute inset-0 text-muted-foreground text-sm pointer-events-none select-none flex items-center px-0"
              style={{ top: 0 }}
            >
              {composerTarget?.placeholder
                || (privateTo ? tr('Nhắn riêng cho khách trong Messenger...')
                  : commentThread ? tr('Trả lời công khai, Shift+Enter xuống dòng, Enter gửi...')
                    : account ? tr('Nhập @tên để tag, Shift+Enter xuống dòng, Enter gửi...') : tr('Nhập tin nhắn...'))}
            </span>
          )}
          <div
            ref={textareaRef}
            contentEditable
            suppressContentEditableWarning
            onInput={handleEditorInput}
            onKeyDown={handleEditorKeyDown}
            onKeyUp={handleEditorKeyUp}
            onMouseUp={handleEditorKeyUp}
            onPaste={handleEditorPaste}
            onBlur={() => rememberComposerBlur(textareaRef.current)}
            onCompositionStart={() => { isComposingRef.current = true; }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
              // If we just sent, force-clear DOM to prevent IME from re-inserting composed text
              if (justSentRef.current && textareaRef.current) {
                textareaRef.current.innerHTML = '';
                setText('');
                prevTextRef.current = '';
              }
            }}
            className="w-full bg-transparent text-foreground text-sm focus:outline-none overflow-y-auto py-1"
            style={{ minHeight: '2rem', maxHeight: '8rem', wordBreak: 'break-word', whiteSpace: 'pre-wrap', lineHeight: '1.5' }}
            spellCheck={false}
          />
          {isInstagram(activeContact?.channel) && igTextCounter(text.length).show && (
            <span className={`pointer-events-none absolute bottom-0 right-0 rounded bg-card/90 px-1 text-11 tabular-nums ${igTextCounter(text.length).over ? 'text-red-400' : 'text-muted-foreground'}`}>
              {igTextCounter(text.length).remaining}
            </span>
          )}
          {pageCounter?.show && (
            <span className={`pointer-events-none absolute bottom-0 right-0 rounded bg-card/90 px-1 text-11 tabular-nums ${pageCounter.over ? 'text-red-400' : 'text-muted-foreground'}`}>
              {pageCounter.remaining}
            </span>
          )}
        </div>

        {/* Emoji button, next to the like / send button */}
        <div ref={emojiPickerRef} className="relative flex-shrink-0">
          <button
            onMouseDown={(e) => { e.preventDefault(); setShowEmojiPicker(v => !v); setShowStickerPicker(false); }}
            title={tr('Biểu cảm')}
            className={`w-9 h-9 rounded-lg flex items-center justify-center text-xl transition-colors ${showEmojiPicker ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'} press-sm`}
          >
            <SmileIcon className="w-5 h-5" />
          </button>
          {showEmojiPicker && (
            isTelegramUser(activeContact?.channel) && activeAccountId ? (
              // Personal Telegram: Emoji · Sticker · GIF in one panel like Telegram (reopens on the most recently used tab)
              <TelegramMediaPicker
                accountId={activeAccountId}
                initialTab={lastTelegramPickerTab()}
                emoji={renderEmojiGrid()}
                canSendMedia={hasChatPermission}
                onPick={handleSendTelegramSticker}
                onClose={() => setShowEmojiPicker(false)}
                className="absolute bottom-12 right-0 z-30"
              />
            ) : (
              <div
                className="absolute bottom-12 right-0 bg-card border border-input rounded-2xl shadow-2xl z-30 w-80 overflow-hidden"
              >
                {/* Emoji sections - vertical scroll */}
                <div className="max-h-72 overflow-y-auto p-2">
                  {renderEmojiGrid()}
                </div>
              </div>
            )
          )}
        </div>

        {/* Send or Like */}
        {/* Under a post a thumb would be a comment of its own: the send button waits for a text instead */}
        {(text.trim() || clipboardImages.length > 0 || commentThread) ? (
          <button
            onClick={handleSend}
            disabled={sending || !(text.trim() || clipboardImages.length > 0)}
            className={`flex-shrink-0 w-9 h-9 rounded-lg disabled:opacity-50 flex items-center justify-center text-white transition-colors ${isUrlOnly(text.trim()) && clipboardImages.length === 0 ? 'bg-green-600 hover:bg-green-700' : 'bg-blue-600 hover:bg-blue-700'} press-sm`}
            title={isUrlOnly(text.trim()) && clipboardImages.length === 0 ? tr('Gửi link (Enter)') : tr('Gửi (Enter)')}
          >
            {isUrlOnly(text.trim()) && clipboardImages.length === 0 ? (
              <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"/>
                <path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/>
              </svg>
            ) : (
              <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>
              </svg>
            )}
          </button>
        ) : (
          <button
            onClick={handleSendLike}
            disabled={sending}
            className="flex-shrink-0 w-9 h-9 rounded-lg hover:bg-muted flex items-center justify-center text-primary transition-colors press-sm"
            title={tr('Gửi 👍')}
            aria-label={tr('Gửi 👍')}
          >
            <ThumbsUpIcon className="size-[1.375rem]" />
          </button>
        )}
      </div>

      {/* Merged inbox mode: which account the reply goes out from (channel badge + phone / UID for same names) */}
      {mergedInboxMode && activeAccountId && (() => {
        const ownerAcc = allAccounts.find(a => a.zalo_id === activeAccountId);
        return ownerAcc ? <ReplyingFromBar account={ownerAcc} /> : null;
      })()}

      {/* Library picker modal: opens when the image / file / video button is clicked */}
      {showLibraryPicker && activeAccountId && activeThreadId && (
        <LibraryPickerModal
          zaloId={activeAccountId}
          threadId={activeThreadId}
          threadType={activeThreadType}
          initialType={libraryPickerType}
          onClose={() => setShowLibraryPicker(false)}
          // Telegram: go into the right forum topic / comment thread (previously fell onto the main line), reply to the quoted message
          topicRootMessageId={activeTopicId || undefined}
          replyToMsgId={activeTopicId && replyTo?.msg_id ? String(replyTo.msg_id) : undefined}
          onSent={() => { if (activeTopicId && replyTo) finishReply(replyTo); }}
          // A comment holds its picture and its text together
          onPick={commentThread ? holdPictures : undefined}
        />
      )}
    </div>
  );
}


// ─── Pin context menu (right-click on pinned shortcut) ───────────────────────
function PinContextMenu({ onEditIcon, onDelete, onClose }: {
  onEditIcon: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    setTimeout(() => {
      document.addEventListener('mousedown', h);
      document.addEventListener('keydown', k);
    }, 0);
    return () => {
      document.removeEventListener('mousedown', h);
      document.removeEventListener('keydown', k);
    };
  }, [onClose]);
  return (
    <div ref={ref}
      className="absolute bottom-full left-0 mb-2 bg-card border border-border rounded-xl shadow-2xl z-50 py-1.5 w-44 overflow-hidden"
      onClick={e => e.stopPropagation()}
    >
      <button
        onClick={onEditIcon}
        className="w-full flex items-center gap-2.5 px-3 py-2 text-left text-sm text-foreground hover:bg-muted transition-colors"
      >
        <span className="text-base"><EditIcon className="w-4 h-4" /></span>
        <span>{tr('Đổi icon')}</span>
      </button>
      <div className="h-px bg-muted/60 mx-2 my-0.5" />
      <button
        onClick={onDelete}
        className="w-full flex items-center gap-2.5 px-3 py-2 text-left text-sm text-red-400 hover:bg-red-500/10 transition-colors"
      >
        <span className="text-base"><TrashIcon className="w-4 h-4" /></span>
        <span>{tr('Xóa ghim')}</span>
      </button>
    </div>
  );
}

// ─── Pin icon picker (for editing pinned shortcut icons) ──────────────────────
function PinEmojiPicker({ onSelect, onClose }: { onSelect: (icon: string) => void; onClose: () => void }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    setTimeout(() => document.addEventListener('mousedown', h), 0);
    return () => document.removeEventListener('mousedown', h);
  }, [onClose]);
  return (
    <div ref={ref}
      className="absolute bottom-full right-0 mb-2 bg-card border border-input rounded-xl shadow-2xl z-50 p-3 w-64"
      onClick={e => e.stopPropagation()}
    >
      <p className="text-11 text-muted-foreground mb-2 font-medium">{tr('Chọn icon:')}</p>
      <div className="grid grid-cols-8 gap-0.5">
        {PIN_ICON_IDS.map(id => (
          <button key={id} onClick={() => onSelect(id)}
            className="h-8 w-full flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors press">
            {renderPinIcon(id)}
          </button>
        ))}
      </div>
    </div>
  );
}

// ─── Toolbar button ───────────────────────────────────────────────────────────
const ToolbarBtn = React.forwardRef<HTMLButtonElement, {
  children: React.ReactNode; onClick: (e: React.MouseEvent) => void;
  title?: string; disabled?: boolean; active?: boolean;
  onContextMenu?: (e: React.MouseEvent) => void;
}>(({ children, onClick, title, disabled, active, onContextMenu }, ref) => {
  return (
    <button
      ref={ref}
      onClick={onClick}
      disabled={disabled}
      title={title}
      onContextMenu={onContextMenu}
      className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors disabled:opacity-40 disabled:cursor-not-allowed
        ${active ? 'bg-blue-600 text-white' : 'text-muted-foreground hover:text-foreground hover:bg-muted'} press-sm`}
    >
      {children}
    </button>
  );
});

// ─── Helpers ─────────────────────────────────────────────────────────────────
function isImageMsg(msgType: string, content: string): boolean {
  // Exclude msgTypes that are not images
  if (['share.file', 'share.link', 'file', 'chat.voice'].includes(msgType)) return false;

  if (msgType === 'photo' || msgType === 'image' || msgType === 'chat.photo') return true;

  try {
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed === 'object') {
      // Parse params
      let paramsObj = parsed.params;
      if (typeof paramsObj === 'string') {
        try { paramsObj = JSON.parse(paramsObj); } catch { paramsObj = null; }
      }

      // If there is a title + href but NO image params (hd/rawUrl) → this is a link/file
      if (parsed.title && parsed.href) {
        const hasImageParams = !!(paramsObj?.hd || paramsObj?.rawUrl);
        if (!hasImageParams) return false;
      }

      // Has image params or thumb or href (no title) → image
      return !!(paramsObj?.hd || paramsObj?.rawUrl || parsed.thumb || (parsed.href && !parsed.title));
    }
  } catch {}
  return false;
}

function extractReplyImages(content: string, attachments?: string): string[] {
  const urls: string[] = [];
  try {
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed === 'object') {
      const url = parsed.params?.hd || parsed.params?.rawUrl || parsed.href || parsed.thumb || '';
      if (url) urls.push(url);
    }
  } catch {}
  if (urls.length === 0 && attachments) {
    try {
      const atts = JSON.parse(attachments);
      if (Array.isArray(atts)) {
        for (const a of atts) {
          const u = a.params?.hd || a.params?.rawUrl || a.href || a.thumb || a.url || '';
          if (u) urls.push(u);
        }
      }
    } catch {}
  }
  return urls;
}

function parseReplyContent(content: string, msgType?: string, channel?: string, attachments?: unknown): string {
  // Telegram: video / sticker / voice / file… with no text (or only the text the app sets itself) → a label of the right type, like the quote frame
  // in the bubble (telegramQuoteMedia); previously it showed "[Tin nhắn]" ([Message])
  if (isTelegram(channel)) {
    const media = telegramQuoteMedia(msgType, attachments);
    if (media && (!content || content === 'null' || isTelegramQuotePlaceholder(content))) return media.label;
  }
  if (!content || content === 'null') return tr('[Tin nhắn]');

  // Prefer msgType if there is one
  if (msgType === 'photo' || msgType === 'image' || msgType === 'chat.photo') return tr('[Hình ảnh]');
  if (msgType === 'chat.sticker') return '[Sticker]';
  if (msgType === 'chat.video.msg') return '[Video]';
  if (msgType === 'chat.voice') return tr('[Ghi âm]');
  if (msgType === 'chat.poll') return tr('[Bình chọn]');
  if (msgType === 'chat.webcontent') {
    try { if (JSON.parse(content)?.action === 'zinstant.bankcard') return tr('🏦 [Tài khoản ngân hàng]'); } catch {}
  }
  if (msgType === 'chat.location.new') return tr('📍 [Vị trí]');

  // For share.file / share.link: parse content to get the title
  if (msgType === 'share.file' || msgType === 'share.link' || msgType === 'file') {
    try {
      const parsed = JSON.parse(content);
      if (parsed && typeof parsed === 'object' && parsed.title) {
        return `📎 ${parsed.title}`;
      }
    } catch {}
    return msgType === 'share.link' ? '[Link]' : '[File]';
  }

  // Parse content to determine the type
  try {
    const parsed = JSON.parse(content);
    if (typeof parsed === 'string') return parsed;
    if (typeof parsed !== 'object' || !parsed) return String(parsed);

    // Parse params if there are any
    let paramsObj = parsed.params;
    if (typeof paramsObj === 'string') {
      try { paramsObj = JSON.parse(paramsObj); } catch { paramsObj = null; }
    }

    // 1. Check text messages first
    if (parsed?.content && typeof parsed.content === 'string') return parsed.content;
    if (parsed?.msg && typeof parsed.msg === 'string') return parsed.msg;

    // 2. Check LINK/FILE: has title + href but NO params.hd/rawUrl
    if (parsed.title && parsed.href) {
      const hasImageParams = !!(paramsObj?.hd || paramsObj?.rawUrl);
      if (!hasImageParams) {
        return `📎 ${parsed.title}`;
      }
    }

    // 3. Check IMAGE: has params.hd/rawUrl or thumb
    const hasImageData = !!(paramsObj?.hd || paramsObj?.rawUrl || parsed.thumb || (parsed.href && !parsed.title));
    if (hasImageData) {
      return tr('[Hình ảnh]');
    }

    return tr('[Tin nhắn]');
  } catch { return content; }
}

// ─── StickerPicker ────────────────────────────────────────────────────────────
type StickerDetail = {
  id: number;
  cateId?: number;
  catId?: number;
  type?: number;
  text?: string;
  stickerUrl?: string;
  stickerSpriteUrl?: string;
  checksum?: string;
};

function StickerPicker({
  getAuth,
  onSelect,
  onSelectGif,
  onClose,
  onInsertEmoji,
}: {
  getAuth: () => any;
  onSelect: (sticker: StickerDetail) => void;
  /** Zalo only: shows the GIF tab (Giphy through the Zalo account). */
  onSelectGif?: (gif: ZaloGif) => void;
  onClose: () => void;
  onInsertEmoji?: (emoji: string) => void;
}) {
  // Opens on the sticker library like Zalo's panel (ZaloStickerStore); "Gần đây" stays one click away
  const [tab, setTab] = useState<'recent' | 'store' | 'search' | 'gif' | 'emoji'>('store');
  const [keyword, setKeyword] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<StickerDetail[]>([]);
  const [recentStickers, setRecentStickers] = useState<StickerDetail[]>([]);
  const pickerRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', handler, true);
    return () => document.removeEventListener('mousedown', handler, true);
  }, [onClose]);

  // Load recent stickers on open
  useEffect(() => {
    DataAccessor.getRecentStickers(30).then((res) => {
      if (res?.success && res.stickers?.length) setRecentStickers(res.stickers);
    }).catch(() => {});
  }, []);

  // Switch to search tab when keyword is entered
  useEffect(() => {
    if (keyword.trim()) {
      setTab('search');
    }
  }, [keyword]);

  // Search from 1 char: Zalo's keyword table right away (no network), then after a 1 s pause Zalo's suggestion API
  // (cached per keyword in the DB) adds the stickers the table does not have (lib/chat/zalo/zaloStickers)
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const kw = keyword.trim();
    if (!kw) { setSearchResults([]); setSearching(false); return; }

    let cancelled = false;
    const localPromise = zaloKeywordStickerSuggestions(kw, 40);
    void localPromise.then((local) => {
      if (cancelled) return;
      setSearchResults(local);
      setSearching(local.length === 0); // spinner only while there is nothing to show
    });

    debounceRef.current = setTimeout(async () => {
      try {
        const [local, remote] = await Promise.all([localPromise, zaloApiStickerSuggestions(kw, getAuth(), 30)]);
        if (!cancelled) setSearchResults(mergeStickerSuggestions<StickerDetail>(local, remote, 60));
      } catch {
        // Keep what the keyword table found
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 1000); // 1 second debounce

    return () => {
      cancelled = true;
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [keyword]);

  const mainTabs = [
    { key: 'recent' as const, label: <>{trx('<0/> Gần đây', { 0: <ClockIcon className="w-3.5 h-3.5 mr-2" /> })}</> },
    { key: 'store' as const, label: <>{trx('<0/> Kho sticker', { 0: <StoreIcon className="w-3.5 h-3.5 mr-2" /> })}</> },
    ...(onSelectGif ? [{ key: 'gif' as const, label: <><ImageIcon className="w-3.5 h-3.5 mr-2" />GIF</> }] : []),
    { key: 'emoji' as const, label: <>{trx('<0/> Emoji', { 0: <SmileIcon className="w-3.5 h-3.5 mr-2" /> })}</> },
  ];

  return (
    <div
      ref={pickerRef}
      className="absolute bottom-12 left-0 w-96 bg-card border border-input rounded-2xl shadow-2xl z-30 flex flex-col overflow-hidden"
      style={{ maxHeight: '27.5rem' }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Tabs */}
      <div className="flex border-b border-border flex-shrink-0">
        {mainTabs.map((t) => (
          <button
            key={t.key}
            onClick={() => { setTab(t.key); if (t.key === 'recent' || t.key === 'store' || t.key === 'gif' || t.key === 'emoji') setKeyword(''); }}
            className={`flex-1 py-2 text-11 font-semibold tracking-wide transition-colors place-content-center flex ${
              (tab === t.key || (tab === 'search' && t.key === 'store'))
                ? 'text-blue-400 border-b-2 border-blue-400'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Search input (always visible except the emoji tab; the GIF tab has its own) */}
      {tab !== 'emoji' && tab !== 'gif' && (
        <div className="px-3 py-2 flex-shrink-0">
          <Input
            autoFocus
            controlSize="sm"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={tr('Tìm kiếm sticker...')}
            leftIcon={
              <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>
              </svg>
            }
            rightSlot={keyword ? (
              <button type="button" onClick={() => { setKeyword(''); setTab('store'); }} aria-label={tr('Xoá tìm kiếm')}
                className="text-muted-foreground hover:text-foreground text-sm">✕</button>
            ) : undefined}
          />
        </div>
      )}

      {/* Tab content */}
      {tab === 'search' ? (
        /* Search results */
        <div className="flex-1 overflow-y-auto px-2 pb-2">
          {searching ? (
            <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
              <div className="w-6 h-6 border-2 border-blue-400 border-t-transparent rounded-full animate-spin mb-2" />
              <span className="text-xs">{tr('Đang tìm kiếm...')}</span>
            </div>
          ) : searchResults.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-muted-foreground text-xs">
              {tr('Không tìm thấy sticker')}
            </div>
          ) : (
            <>
              <p className="text-xs text-muted-foreground px-1 py-1.5 font-medium">{trx('Kết quả tìm kiếm ({{count}})', { count: searchResults.length })}</p>
              <div className="grid grid-cols-5 gap-1.5">
                {searchResults.map((s) => (
                  <StickerItem key={s.id} sticker={s} onSelect={onSelect} />
                ))}
              </div>
            </>
          )}
        </div>
      ) : tab === 'recent' ? (
        /* Recent stickers */
        <div className="flex-1 overflow-y-auto px-2 pb-2">
          {recentStickers.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-muted-foreground text-xs text-center">
              <StickerIcon className="size-8 mb-2 opacity-60" />
              {trx('Chưa có sticker nào gần đây<0/>Hãy tìm kiếm hoặc mở kho sticker', { 0: <br/> })}
            </div>
          ) : (
            <>
              <p className="text-xs text-muted-foreground px-1 py-1.5 font-medium">{tr('Gần đây')}</p>
              <div className="grid grid-cols-5 gap-1.5">
                {recentStickers.map((s) => (
                  <StickerItem key={s.id} sticker={s} onSelect={onSelect} />
                ))}
              </div>
            </>
          )}
        </div>
      ) : tab === 'store' ? (
        /* Sticker library like Zalo's panel: packs copied from Zalo Web (shared/zalo/zaloStickerPacks) */
        <ZaloStickerStore onSelect={onSelect} />
      ) : tab === 'gif' && onSelectGif ? (
        <ZaloGifPanel getAuth={getAuth} onPick={onSelectGif} />
      ) : (
        /* Emoji tab */
        <div className="flex-1 overflow-y-auto p-2 space-y-3">
          {Object.entries(EMOJI_CATEGORIES).map(([category, emojis]) => (
            <div key={category}>
              <p className="text-11 text-muted-foreground font-medium mb-1.5 px-1">{category}</p>
              <div className="grid grid-cols-6 gap-1">
                {emojis.map((emoji, idx) => (
                  <button
                    key={`${category}-${emoji}-${idx}`}
                    onClick={() => { onInsertEmoji?.(emoji); onClose(); }}
                    className="text-xl hover:bg-muted rounded-lg p-1 transition-colors aspect-square flex items-center justify-center press-sm"
                    title={emoji}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Single sticker item in grid */
function StickerItem({ sticker, onSelect }: { sticker: StickerDetail; onSelect: (s: StickerDetail) => void }) {
  return (
    <button
      onClick={() => onSelect(sticker)}
      className="aspect-square rounded-xl hover:bg-muted flex items-center justify-center overflow-hidden transition-colors p-0.5 press-sm"
      title={sticker.text || String(sticker.id)}
    >
      {sticker.stickerUrl ? (
        <img
          src={sticker.stickerUrl}
          alt={sticker.text || ''}
          className="w-full h-full object-contain"
          loading="lazy"
          onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
        />
      ) : (
        <StickerIcon className="size-7 text-muted-foreground" />
      )}
    </button>
  );
}

// ─── Format Bar Button ────────────────────────────────────────────────────────
function FmtBtn({ children, active, onClick, title }: {
  children: React.ReactNode;
  active: boolean;
  onClick: () => void;
  title?: string;
}) {
  return (
    <button
      onMouseDown={(e) => { e.preventDefault(); onClick(); }}
      title={title}
      className={`w-7 h-7 rounded flex items-center justify-center transition-colors ${
        active ? 'bg-blue-600 text-white' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
      } press-sm`}
    >
      {children}
    </button>
  );
}

// ─── ShortcutsPopup ──────────────────────────────────────────────────────────
function ShortcutsPopup({ onClose }: { onClose: () => void }) {
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    setTimeout(() => {
      document.addEventListener('mousedown', h);
      document.addEventListener('keydown', k);
    }, 0);
    return () => {
      document.removeEventListener('mousedown', h);
      document.removeEventListener('keydown', k);
    };
  }, [onClose]);

  const SHORTCUTS = [
    { key: 'Ctrl + Tab', desc: tr('Giữ để chuyển đổi nick nhanh') },
    { key: 'Tab', desc: tr('Chuyển đến hội thoại tiếp theo') },
    { key: 'Shift + Tab', desc: tr('Chuyển đến hội thoại trước đó') },
    { key: 'Ctrl + P', desc: tr('Ghim / bỏ ghim hội thoại trong app') },
    { key: 'Ctrl + K', desc: tr('Tìm kiếm hội thoại') },
    { key: 'Ctrl + F', desc: tr('Tìm kiếm tin nhắn trong hội thoại') },
    { key: 'Ctrl + N', desc: tr('Mở / đóng ghi chú hội thoại') },
    { key: 'Ctrl + S', desc: tr('Mở trợ lý AI') },
    { key: 'Ctrl + I', desc: tr('Mở thông tin hội thoại') },
    { key: 'Ctrl + T', desc: tr('Ẩn / hiện danh sách tag nhanh') },
  ] as const;

  return (
    <div
      ref={ref}
      className="absolute bottom-full right-0 mb-2 bg-card border border-border rounded-2xl shadow-2xl z-50 w-72 py-3 px-4"
    >
      <p className="text-11 text-muted-foreground font-medium uppercase tracking-wide mb-3">
        {tr('Phím tắt hội thoại')}
      </p>
      <div className="flex flex-col gap-1.5">
        {SHORTCUTS.map(sc => (
          <div key={sc.key} className="flex items-center justify-between gap-4">
            <span className="text-xs text-muted-foreground">{sc.desc}</span>
            <kbd className="flex-shrink-0 text-11 font-mono px-2 py-1 rounded-md bg-muted text-foreground border border-input leading-none">
              {sc.key}
            </kbd>
          </div>
        ))}
      </div>
    </div>
  );
}
