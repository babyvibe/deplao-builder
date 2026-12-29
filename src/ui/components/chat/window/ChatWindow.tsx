/**
 * Chat window of the open conversation. This file only ASSEMBLES the parts (each part is a small file, edited / upgraded on its own):
 *   hooks/      logic (conversation, message list + scrolling, loading older messages, jumping to a message, multi-select, message actions…)
 *   rows/       one message row (renderMessageRow) + the data a row needs (rowContext)
 *   parts/      small UI pieces (multi-select bar, typing, seen, scroll button, popups / dialogs…)
 *   channels/   per-channel parts (load older messages from the server, load messages to jump to, group members; Telegram: forum topics…)
 * The hook call order keeps the same effect order as the old version (reset on conversation change → pinned bar → restore scroll). See README.md.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useQuickErpAccess } from '@/hooks/erp/useQuickErpAccess';
import { useTelegramChatReactions } from '@/lib/chat/reactions/reactionChoices';
import { useReactionHoverPicker } from '../messages/reactions/MessageReactionCorner';
import PinnedBar, { usePinnedData } from '../messages/PinnedMessages';
import ChatHistoryList from '../messages/ChatHistoryList';
import StickyDayPill from './parts/StickyDayPill';
import { useOpenThread } from './hooks/useOpenThread';
import { useMessageListState } from './hooks/useMessageListState';
import { useChatWindowDialogs } from './hooks/useChatWindowDialogs';
import { useRowDisplayState } from './hooks/useRowDisplayState';
import { useMediaViewers } from './hooks/useMediaViewers';
import { useFileDrop } from './hooks/useFileDrop';
import { useMessageSelection } from './hooks/useMessageSelection';
import { useMessageGrouping } from './hooks/useMessageGrouping';
import { useSenderDirectory } from './hooks/useSenderDirectory';
import { useThreadLifecycle } from './hooks/useThreadLifecycle';
import { useOlderMessages } from './hooks/useOlderMessages';
import { useNewerMessages } from './hooks/useNewerMessages';
import { useScrollFollow } from './hooks/useScrollFollow';
import { useReadProgress } from './hooks/useReadProgress';
import { useThreadMediaMaintenance } from './hooks/useThreadMediaMaintenance';
import { useGroupMembers } from './hooks/useGroupMembers';
import { useMessageActions } from './hooks/useMessageActions';
import { useJumpToMessage } from './hooks/useJumpToMessage';
import { useChannelThreadSync } from './channels';
import { MessageRowItem, latestRowContext, messageRowDeps, messageRowKeys } from './rows/MessageRowItem';
import { ContactDisplayTracker } from '@/lib/chat/messages/rowMemo';
import { displayedAnchorId, isTempRow } from '@/lib/chat/messages/messageWindow';
import { Spinner } from '@/components/common/PageLoading';
import type { MessageRowContext } from './rows/rowContext';
import { NoThreadSelected } from './parts/NoThreadSelected';
import { DropOverlay } from './parts/DropOverlay';
import { ForumTopicBar } from './parts/ForumTopicBar';
import { FbpPostBar } from '../facebookPage/comments/FbpPostBar';
import { FriendRequestArea } from './parts/FriendRequestArea';
import { ScrollToLatestButton } from './parts/ScrollToLatestButton';
import { LoadOlderButton } from './parts/LoadOlderButton';
import { EmptyMessages } from './parts/EmptyMessages';
import { SelectionBar } from './parts/SelectionBar';
import { copyMessagesSelection } from '@/lib/chat/messages/messageSelectionCopy';
import { isFbpCommentThread } from '@/lib/facebookPage/fbpComments';
import { TypingIndicatorSlot } from './parts/TypingIndicator';
import { SeenIndicator } from './parts/SeenIndicator';
import { ChatWindowModals } from './parts/ChatWindowModals';
import { addMessagesToConversationNote } from '@/lib/chat/notes/noteActions';
import { tr } from '../../../../shared/i18n';

export default function ChatWindow() {
  // ─── Open conversation (only the store slice of this conversation) ────────────────────────────────────────────────────
  const thread = useOpenThread();
  const {
    activeAccountId, getActiveAccount, allAccounts, activeThreadId, activeTopicId, activeForumTopicId, activeTopicTitle,
    threadKey, prependMessages, setMessages, setReplyTo, setEditingMsg, removeMessage, updateContact, messagesLoading,
    msgs, hasNewer, unreadAnchorId: storeUnreadAnchorId, contactList, threadSeen, threadGroupInfo, activeContact, channelCap, threadReceipt,
    telegramGroupAdmins, postReplierPeers, showNotification, searchHighlightQuery,
  } = thread;

  // ─── Message list: scroll container, ready flag, paging (shared by the hooks below) ─────────────────────────
  const list = useMessageListState();
  const {
    bottomRef, messagesContainerRef, messagesContentRef, pinnedBarWrapperRef, loadingMore, hasMore, olderKnown, loadError,
    atBottom, isViewingHistory, loadingLatest, threadReady, initialLoading, loadingSpinner, loadingNewer,
  } = list;
  // The slice does not reach the newest message (opened at the first unread one, a jump, scrolled far up): scroll / resize handlers
  // read it from this ref
  list.hasNewerRef.current = hasNewer;

  // Task management: "Thêm vào lịch" (Add to calendar) / "Lưu vào ghi chú công việc" (Save to work notes) from a message (right-click a message, or select several messages)
  const erpAccess = useQuickErpAccess();
  // Reaction bar: hold the mouse 300 ms on the newly opened button (a quick pass over it does not open it); a click opens it at once, leaving closes it after a delay
  // 250 ms: shared with the comment part of channel posts (MessageReactionCorner)
  const {
    openId: reactionPickerMsgId, open: openReactionPicker, arm: armReactionPicker,
    scheduleClose: scheduleCloseReactionPicker, close: closeReactionPicker,
  } = useReactionHoverPicker();
  // Telegram: reactions available in the open conversation (loaded when the reaction bar / right-click menu opens)
  const telegramReactions = useTelegramChatReactions(activeAccountId, activeThreadId, activeContact?.channel === 'telegram_user');

  // ─── Menus / popups / dialogs, row display state, media viewer, file drag & drop, multi-select ────────────
  const dialogs = useChatWindowDialogs(telegramReactions);
  const {
    contextMenu, setContextMenu, forwardMsgs, setForwardMsgs, erpDraft, setErpDraft,
    reactionPopup, setReactionPopup, reactionContextMenu, setReactionContextMenu,
    userProfilePopup, setUserProfilePopup, manageGroupOpen, setManageGroupOpen,
    noteModal, setNoteModal,
  } = dialogs;
  const {
    failedMsgAvatars, setFailedMsgAvatars, avatarRefreshAttempted,
    revealedRecallIds, setRevealedRecallIds, revealedEditIds, setRevealedEditIds,
  } = useRowDisplayState();
  const msgsRef = useRef<any[]>([]);
  const {
    videoPlayerState, setVideoPlayerState, buildImageEntry, mediaGalleryRef, openViewer, openImageList, openVideoPlayer,
  } = useMediaViewers(msgsRef, activeThreadId);
  const { isDragging, handleDragEnter, handleDragLeave, handleDragOver, handleDrop } = useFileDrop(activeThreadId);
  const {
    isSelecting, setIsSelecting, selectedMsgIds, setSelectedMsgIds, dragSelectRef, clickSuppressUntilRef,
  } = useMessageSelection(msgsRef);

  // ─── Pinned messages + notes (OPTIMIZED: 1 IPC call instead of 2) ──────────────
  const { pins, setPins, pinnedNotes, setPinnedNotes, ready: pinsReady } = usePinnedData(activeAccountId, activeThreadId, activeContact?.channel);

  msgsRef.current = msgs;

  // ─── Per-channel work when opening a conversation (Telegram: forum topic messages, fixing old data, syncing reactions) ─────────────────
  useChannelThreadSync({ activeAccountId, activeThreadId, activeTopicId, activeContact, msgs, threadKey, threadReady, setMessages });

  // ─── Collect messages to render + look up senders ─────────────────────────────────────────────────────────────────────────────────
  const {
    groupedFirstMsgs, groupedSkipIds, pollSkipIds, fbPollCardRows, groupedStickerFirstMsgs, groupedStickerSkipIds,
    dayStartIds, msgIndexById, findMsgById, msgTypeCache, getRowMsgIds,
  } = useMessageGrouping(msgs);
  // The row the "Tin nhắn chưa đọc" bar is drawn above: the first unread message, or the row that shows it (album / sticker run)
  const unreadAnchorId = useMemo(() => displayedAnchorId(
    storeUnreadAnchorId, msgs,
    (id) => groupedSkipIds.has(id) || pollSkipIds.has(id) || groupedStickerSkipIds.has(id),
    [groupedFirstMsgs, groupedStickerFirstMsgs],
  ), [storeUnreadAnchorId, msgs, groupedSkipIds, pollSkipIds, groupedStickerSkipIds, groupedFirstMsgs, groupedStickerFirstMsgs]);
  const {
    contactMap, getContact, groupMembers, getGroupMember, erpSourceOf, isGroupAdmin, resolveQuoteAuthor, resolveStarSender,
  } = useSenderDirectory({ contactList, threadGroupInfo, activeAccountId, activeThreadId, activeContact, allAccounts, findMsgById });

  // ─── Conversation lifecycle, loading older messages, stick to bottom / keep scroll position ─────────────────────────────────────────────────────
  useThreadLifecycle(list, {
    activeAccountId, activeThreadId, threadKey, msgs, messagesLoading, pinsReady, unreadAnchorId,
    onThreadSwitch: () => {
      // Reset selection mode when switching threads
      setIsSelecting(false);
      setSelectedMsgIds(new Set());
      // The reaction bar of the previous conversation: that message is removed from the DOM, so no mouseleave fires → close it and cancel its timer
      // (otherwise it would pop up over the "Đang tải..." (Loading...) layer, or the old conversation would still show the bar open when you return)
      closeReactionPicker();
    },
  });
  const { handleLoadMore, maybeLoadOlder, mapReplyQuotes, fixupMissingQuotes } = useOlderMessages(list, {
    activeAccountId, activeThreadId, activeTopicId, getActiveAccount, prependMessages,
  });
  const { maybeLoadNewer } = useNewerMessages(list, {
    activeAccountId, activeThreadId, activeTopicId, hasNewer, getActiveAccount, mapReplyQuotes, fixupMissingQuotes,
  });
  useScrollFollow(list, { activeAccountId, activeThreadId, activeContact, msgs, pins, pinnedNotes, maybeLoadOlder, maybeLoadNewer });

  // ─── Background work when opening a conversation: broken images / preloading media, group members + unknown senders ────────────────────
  useThreadMediaMaintenance({ threadReady, activeAccountId, activeThreadId, msgs });
  useGroupMembers({ activeAccountId, activeThreadId, msgs, threadGroupInfo, activeContact, getContact, getGroupMember });

  // ─── Message actions + jump to message ──────────────────────────────────────────────────────────────────────────────
  const {
    getAuth, handleUndo, handleDelete, handleDeleteFromDb, handleReact, handleCancelReaction, handleForward, runForward,
    handleSaveToMyDocuments, contextTargetStarred, handleToggleStar, handlePin,
  } = useMessageActions({
    activeAccountId, activeThreadId, activeContact, contactList, allAccounts, getActiveAccount, showNotification,
    removeMessage, groupedFirstMsgs, setForwardMsgs, contextMenu, pins, setPins, getContact, getGroupMember, resolveStarSender,
  });
  const { handleScrollToMsg, handleReturnToLatest } = useJumpToMessage(list, {
    activeAccountId, activeThreadId, activeTopicId, activeContact, messagesLoading, setMessages, showNotification,
  });
  // Read as far as the user scrolls; everything once the newest message is on screen (lib/chat/read/readProgress)
  useReadProgress(list, { activeAccountId, activeThreadId, activeTopicId, msgs, msgIndexById, hasNewer, messagesLoading });
  // Sending from a slice that does not reach the newest message: back to the newest messages (the message being sent stays) and
  // to the bottom, like Telegram
  const sendingWhileDetached = hasNewer && msgs.some(isTempRow);
  useEffect(() => {
    if (sendingWhileDetached) void handleReturnToLatest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendingWhileDetached]);

  // Memoized rows (rows/MessageRowItem): a stable view of the row context + the version of the contact names / avatars rows show
  const rowCtxRef = useRef<MessageRowContext | null>(null);
  const stableRowCtx = useMemo(() => latestRowContext(rowCtxRef), []);
  const contactTrackerRef = useRef<ContactDisplayTracker | null>(null);
  if (!contactTrackerRef.current) contactTrackerRef.current = new ContactDisplayTracker();
  const contactsVersion = contactTrackerRef.current.update(contactList);
  const rowKeys = useMemo(() => messageRowKeys(msgs), [msgs]);
  // Rows read these from the store while drawing (employee send state, "handled by" avatars): a change must redraw them
  const employeeView = useEmployeeStore(useShallow(s => ({
    mode: s.mode, employees: s.employees, names: s.employeeNameMap, avatars: s.employeeAvatarMap,
  })));

  if (!activeThreadId) {
    return <NoThreadSelected />;
  }

  // Data for each message row (rows/rowContext.ts)
  const rowCtx: MessageRowContext = {
    activeAccountId, activeThreadId, activeContact, channelCap, msgs, contactList, threadReceipt,
    telegramGroupAdmins, postReplierPeers, searchHighlightQuery, updateContact, removeMessage, setReplyTo,
    groupedFirstMsgs, groupedSkipIds, pollSkipIds, fbPollCardRows, groupedStickerFirstMsgs, groupedStickerSkipIds,
    dayStartIds, msgIndexById, findMsgById, msgTypeCache, getRowMsgIds,
    getContact, getGroupMember, groupMembers, isGroupAdmin, resolveQuoteAuthor,
    failedMsgAvatars, setFailedMsgAvatars, avatarRefreshAttempted,
    revealedRecallIds, setRevealedRecallIds, revealedEditIds, setRevealedEditIds,
    isSelecting, selectedMsgIds, setSelectedMsgIds, dragSelectRef, clickSuppressUntilRef,
    setContextMenu, setErpDraft, setManageGroupOpen, setReactionPopup, setUserProfilePopup,
    openViewer, openImageList, openVideoPlayer,
    handleReact, handleCancelReaction, handleScrollToMsg,
    telegramReactions, reactionPickerMsgId, openReactionPicker, armReactionPicker,
    scheduleCloseReactionPicker, closeReactionPicker,
    erpAccess, unreadAnchorId,
  };
  rowCtxRef.current = rowCtx;
  // Inputs every row shows (a change redraws all rows). Per-row inputs: messageRowDeps. Opening a menu / popup, the reaction bar
  // of another message, typing, scrolling past the bottom… change none of these, so no row redraws.
  const rowThreadDeps: unknown[] = [
    activeAccountId, activeThreadId, activeContact?.channel, channelCap, contactsVersion, groupMembers, telegramGroupAdmins,
    postReplierPeers, searchHighlightQuery, telegramReactions.reactions, isGroupAdmin, revealedRecallIds, revealedEditIds,
    isSelecting, isSelecting ? selectedMsgIds : null, erpAccess.event, erpAccess.note, erpAccess.task, erpAccess.calendar,
    // My own name / avatar (quotes of my messages, poll voters), employee view of the rows
    allAccounts, employeeView.mode, employeeView.employees, employeeView.names, employeeView.avatars,
    // "Hôm nay" / "Hôm qua" day labels move on after midnight
    new Date().toDateString(),
  ];

  return (
    <div
      className="flex-1 flex flex-col overflow-hidden relative"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {/* Drag overlay */}
      {isDragging && <DropOverlay />}

      {/* ── Telegram Forum topic bar — shows active topic with back-to-topics ── */}
      {activeTopicId && activeTopicTitle && activeContact?.channel === 'telegram_user' && (
        <ForumTopicBar activeForumTopicId={activeForumTopicId} activeTopicTitle={activeTopicTitle} />
      )}

      {/* ── Comments of a Facebook Page: the post this conversation is about ── */}
      {activeAccountId && activeThreadId && isFbpCommentThread(activeThreadId) && <FbpPostBar accountId={activeAccountId} threadId={activeThreadId} />}

      {/* ── Pinned messages + notes bar: shown only when ready ── */}
      {threadReady && activeAccountId && activeThreadId && (
        <div ref={pinnedBarWrapperRef}>
          {(pins.length > 0 || pinnedNotes.length > 0) && (
            <PinnedBar
              zaloId={activeAccountId}
              threadId={activeThreadId}
              pins={pins}
              onPinsChange={setPins}
              onScrollToMsg={handleScrollToMsg}
              pinnedNotes={pinnedNotes}
              onNoteClick={(note) => setNoteModal({ topicId: note.topicId, title: note.title, creatorName: note.creatorName, createTime: note.createTime })}
              channel={activeContact?.channel}
            />
          )}
        </div>
      )}

      {/* ── Friend request bar (shown only in a 1-1 chat with someone who is not a friend yet) ── */}
      {threadReady && activeAccountId && activeThreadId && (
        <FriendRequestArea activeAccountId={activeAccountId} activeThreadId={activeThreadId} allAccounts={allAccounts}
          contactMap={contactMap} getAuth={getAuth} messagesContainerRef={messagesContainerRef} />
      )}

      {/* Messages container: always rendered when a thread is active, the skeleton shows inside while loading */}
      {/* Avoids a "double flash" caused by the container mounting / unmounting when switching threads */}
      {activeAccountId && activeThreadId && (
      <div className="relative flex-1 min-h-0 flex flex-col">
        {/* ── Floating button: scroll down / back to the latest message ── */}
        {/* Anchored to the message list area so it never covers SelectionBar or the typing / "Đã xem" rows below.
            z-30: above the message's reaction chip (absolute z-20, comes AFTER the button in the DOM, so it used to cover the button); below the reaction
            picker and the "Đang tải..." (Loading...) layer (z-30, later in the DOM), the file drop layer (z-40), dialogs (z-50). Card background + border +
            shadow clearly visible on the conversation background in both themes (the old bg-muted/80 was almost the same color as the light background #eceef3). */}
        {threadReady && (!atBottom || hasNewer) && (
          <ScrollToLatestButton isViewingHistory={isViewingHistory} handleReturnToLatest={handleReturnToLatest}
            bottomRef={bottomRef} loadingLatest={loadingLatest} detached={hasNewer}
            unreadCount={Number(activeContact?.unread_count) || 0} />
        )}

        {/* chat-scroll-area: the wallpaper of Cài đặt → Hội thoại (index.css [data-chat-wallpaper]) paints here.
            Copying text selected over several messages: only what they say, one message per line (lib/chat/messages/messageSelectionCopy);
            data-message-list: where the right-click Sao chép looks for the selection */}
        <div ref={messagesContainerRef} data-message-list="" className="chat-scroll-area flex-1 min-h-0 overflow-y-auto [overflow-anchor:auto] relative" style={{ willChange: 'scroll-position' }}
          onCopy={copyMessagesSelection}>
          <StickyDayPill containerRef={messagesContainerRef} />
          {/* "Đang tải..." (Loading...) layer when opening a conversation: z-30, above the reaction chip / 👍 button (z-20), the sticky date label (z-20) and the scroll-down button
              (z-30, earlier in the DOM); below the composer popup (z-30, later in the DOM), the file drop layer (z-40), dialogs (z-50).
              Mouse events do not pass through: hovering / clicking does not hit the messages hidden underneath (the reaction bar at z-30 cannot open while loading).
              The spinner only appears when loading takes longer than ~300 ms (chat-loading-reveal): messages on this machine open almost at once → no flicker of
              "Đang tải..." on each conversation switch; the background layer still covers at once so the list is not seen before scrolling to the bottom. */}
          {loadingSpinner && <div className="absolute inset-0 z-30 flex items-center justify-center bg-background"><div className="chat-loading-reveal flex flex-col items-center gap-3"><div className="w-8 h-8 border-4 border-blue-400 border-t-transparent rounded-full animate-spin"></div><p className="text-sm text-muted-foreground">{tr('Đang tải...')}</p></div></div>}
          <div ref={messagesContentRef} className="p-4 chat-msg-stack">
          {/* Load More Button: shown on the first (oldest) message. Only when loading is slow, on error, or when older messages are known to remain
              - "có thể còn" (may have more, the default on open) does not show it: scrolling near the top loads them automatically. */}
          {msgs.length > 0 && (loadError || loadingMore || (hasMore && olderKnown)) && (
            <LoadOlderButton handleLoadMore={handleLoadMore} loadingMore={loadingMore} loadError={loadError} />
          )}

          {/* Empty state - no messages yet */}
          {msgs.length === 0 && !initialLoading && !messagesLoading && <EmptyMessages />}

          <ChatHistoryList items={msgs} bottomRef={bottomRef} renderItem={(msg, idx) => (
            <MessageRowItem key={rowKeys[idx]} ctx={stableRowCtx} msg={msg} idx={idx}
              threadDeps={rowThreadDeps} rowDeps={messageRowDeps(rowCtx, msg, idx)} />
          )} />
          {/* Newer page loading below a slice that does not reach the newest message (only when the page is slow) */}
          {hasNewer && loadingNewer && (
            <div className="flex justify-center py-3"><Spinner size={4} /></div>
          )}
          </div>
        </div>
      </div>
      )}

      {/* Selection action bar */}
      {isSelecting && (
        <SelectionBar msgs={msgs} selectedMsgIds={selectedMsgIds} setIsSelecting={setIsSelecting}
          setSelectedMsgIds={setSelectedMsgIds} showNotification={showNotification} erpAccess={erpAccess}
          setErpDraft={setErpDraft} channelCap={channelCap} setForwardMsgs={setForwardMsgs}
          onAddToNotes={activeAccountId && activeThreadId ? (selected) => {
            void addMessagesToConversationNote({ accountId: activeAccountId, threadId: activeThreadId, msgs: selected, sourceOf: erpSourceOf });
          } : undefined} />
      )}

      {/* Typing indicator: shown above the input, does not overlap the content (subscribes to typing itself) */}
      {threadReady && activeAccountId && activeThreadId && (
        <TypingIndicatorSlot activeAccountId={activeAccountId} activeThreadId={activeThreadId} contactList={contactList} />
      )}

      {/* Seen indicator for sent messages */}
      {threadReady && activeAccountId && activeThreadId && (
        <SeenIndicator activeAccountId={activeAccountId} activeThreadId={activeThreadId} contactList={contactList} threadSeen={threadSeen} />
      )}

      <ChatWindowModals
        activeAccountId={activeAccountId} activeThreadId={activeThreadId} activeContact={activeContact}
        allAccounts={allAccounts} channelCap={channelCap} contactList={contactList} threadGroupInfo={threadGroupInfo}
        setReplyTo={setReplyTo} setEditingMsg={setEditingMsg} showNotification={showNotification}
        groupedFirstMsgs={groupedFirstMsgs}
        contactMap={contactMap} getContact={getContact} getGroupMember={getGroupMember} groupMembers={groupMembers}
        erpSourceOf={erpSourceOf}
        {...dialogs}
        setIsSelecting={setIsSelecting} setSelectedMsgIds={setSelectedMsgIds}
        mediaGalleryRef={mediaGalleryRef} buildImageEntry={buildImageEntry}
        videoPlayerState={videoPlayerState} setVideoPlayerState={setVideoPlayerState}
        handleUndo={handleUndo} handleDelete={handleDelete} handleDeleteFromDb={handleDeleteFromDb}
        handleReact={handleReact} handleCancelReaction={handleCancelReaction} handleForward={handleForward}
        runForward={runForward} handleSaveToMyDocuments={handleSaveToMyDocuments}
        contextTargetStarred={contextTargetStarred} handleToggleStar={handleToggleStar} handlePin={handlePin}
        setPinnedNotes={setPinnedNotes} telegramReactions={telegramReactions} erpAccess={erpAccess}
      />
    </div>
  );
}
