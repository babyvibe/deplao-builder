import { create } from 'zustand';
import { clearReplyDrafts } from '@/lib/chat/composer/replyDrafts';
import { clearComposerDrafts } from '@/lib/chat/composer/composerDrafts';
import { clearRestoredThread } from '@/lib/chat/read/restoredThread';
import { clearMovedThreads, resolveMovedThread } from '@/lib/chat/conversations/movedThreadIds';
import ipc from "@/lib/ipc";
import type { Channel } from '@/../configs/channels/channelConfig';
import { CHANNEL, isZalo } from '@/lib/channels/channelHelper';
import { useAccountStore } from '@/store/accounts/accountStore';
import { mergePeerReceipts, type PeerReceipt } from '@/lib/chat/messages/messageStatus';
import {
  MESSAGE_WINDOW_MAX, acceptsIntoDetachedWindow, appendNewerRows, normalizeWindow, trimWindow, windowAfterReplace,
  type MessageWindowState,
} from '@/lib/chat/messages/messageWindow';
import { replyStateFromMessages } from '../../../shared/chat/replyState';
import { COMMENT_CHAT_TYPE } from '../../../shared/chat/commentChat';
import { isFbpCommentThread } from '../../../shared/facebookPage/ids';
import { compareMessageOrder } from '../../../shared/chat/messageOrder';
import { mergeZaloReactionAliases } from '../../../shared/zalo/zaloReactions';
import { FB_TEMPLATE_MSG_TYPE, fbTemplateFromAttachments, shouldUpgradeFbTemplate } from '../../../shared/facebook/facebookTemplate';
import { tr } from '../../../shared/i18n';

const MESSAGE_TOPIC_KEY_SEPARATOR = '__tg_topic__';

/**
 * Conversations of Telegram / Facebook accounts always carry the account's channel (resolveChannel): the contacts.channel column
 * default 'zalo' was once written by mistake (the DB fixes it once on app start), which made the chat frame treat them as Zalo (Zalo label, no Telegram button,
 * sends through Zalo). Zalo / unknown accounts → null (keep as is).
 */
function ownerChannelFix(zaloId: string): Channel | null {
  const channel = useAccountStore.getState().accounts.find((account) => account.zalo_id === zaloId)?.channel;
  return channel && channel !== CHANNEL.ZALO ? channel : null;
}
const FORUM_TOPICS_STORAGE_PREFIX = 'deplao_forum_topics_';

/** Restore persisted forum topics from localStorage (survives app restart). */
function loadPersistedForumTopics(): Record<string, any[]> {
  try {
    const restored: Record<string, any[]> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(FORUM_TOPICS_STORAGE_PREFIX)) continue;
      const cacheKey = key.slice(FORUM_TOPICS_STORAGE_PREFIX.length);
      const raw = localStorage.getItem(key);
      if (raw) restored[cacheKey] = JSON.parse(raw);
    }
    return restored;
  } catch {
    return {};
  }
}

/** Persist a single forum topic list to localStorage. */
function persistForumTopics(cacheKey: string, topics: any[]): void {
  try {
    localStorage.setItem(FORUM_TOPICS_STORAGE_PREFIX + cacheKey, JSON.stringify(topics));
  } catch {}
}

/** Clear persisted forum topic cache for a given key. */
function clearPersistedForumTopics(cacheKey: string): void {
  try {
    localStorage.removeItem(FORUM_TOPICS_STORAGE_PREFIX + cacheKey);
  } catch {}
}

/**
 * A Telegram forum topic is a distinct message context even though it shares
 * its parent chat ID. Keep the old base key for ordinary conversations and
 * add the topic root only when one is selected.
 */
export function getMessageCacheKey(accountId: string, threadId: string, topicRootMessageId?: string | null): string {
  const base = `${accountId}_${threadId}`;
  return topicRootMessageId ? `${base}${MESSAGE_TOPIC_KEY_SEPARATOR}${topicRootMessageId}` : base;
}

/**
 * Message display order: by time; for the same timestamp (Telegram only has seconds), by the platform's numeric id
 * (shared/chat/messageOrder, the main process orders the unread window the same way).
 */
export function compareMessagesChronologically(
  a: { timestamp?: number | null; msg_id?: string | null },
  b: { timestamp?: number | null; msg_id?: string | null },
): number {
  return compareMessageOrder(a, b);
}

/** The open slice of this conversation does not reach its newest message (opened at the first unread message, scrolled far up, jumped). */
export function isMessageWindowDetached(accountId: string, threadId: string, topicRootMessageId?: string | null): boolean {
  return !!useChatStore.getState().messageWindows[getMessageCacheKey(accountId, threadId, topicRootMessageId)]?.hasNewer;
}

export function getMessageCacheKeysForThread(messages: Record<string, MessageItem[]>, accountId: string, threadId: string): string[] {
  const base = `${accountId}_${threadId}`;
  return Object.keys(messages).filter(key => key === base || key.startsWith(`${base}${MESSAGE_TOPIC_KEY_SEPARATOR}`));
}

/**
 * Telegram basic group upgraded to a supergroup: the supergroup's list also shows the old group's messages, which keep the old group's
 * thread id (main: DatabaseService.getMessagesPlan). `${account}_${old group}` → the supergroup's list key, so updates of one message
 * (media downloaded or repaired, patches) addressed to the old group also reach it there. Removals and thread-wide actions never follow it.
 */
const upgradedGroupListKeys = new Map<string, string>();

export function linkUpgradedGroupMessages(accountId: string, oldThreadId: string, supergroupId: string): void {
  if (!accountId || !oldThreadId || !supergroupId || oldThreadId === supergroupId) return;
  upgradedGroupListKeys.set(`${accountId}_${oldThreadId}`, getMessageCacheKey(accountId, supergroupId));
}

/**
 * Lists that can hold one message of a thread, for updates of that message: the thread's own lists, then the upgraded supergroup's list,
 * where only messages carrying this thread id match (the supergroup's own message ids can repeat the old group's).
 */
function messageUpdateTargets(messages: Record<string, MessageItem[]>, accountId: string, threadId: string): Array<{ key: string; linked: boolean }> {
  const targets = getMessageCacheKeysForThread(messages, accountId, threadId).map(key => ({ key, linked: false }));
  const linkedKey = upgradedGroupListKeys.get(`${accountId}_${threadId}`);
  if (linkedKey && messages[linkedKey] && !targets.some(target => target.key === linkedKey)) targets.push({ key: linkedKey, linked: true });
  return targets;
}

function isUpdateTarget(message: MessageItem, msgId: string, threadId: string, linked: boolean): boolean {
  return String(message.msg_id) === msgId && (!linked || String(message.thread_id) === String(threadId));
}

/** Whether a message of this thread is in a list (its own, or the upgraded supergroup's): an update for it can be applied now. */
export function hasMessageForUpdate(messages: Record<string, MessageItem[]>, accountId: string, threadId: string, msgId: string): boolean {
  const id = String(msgId);
  return messageUpdateTargets(messages, accountId, threadId)
    .some(({ key, linked }) => (messages[key] || []).some(message => isUpdateTarget(message, id, threadId, linked)));
}

// "đã xem" (seen) info of a thread: who has seen it + the last msgId they saw
export interface SeenEntry {
  msgId: string;           // msgId of the most recent message seen
  seenUids: string[];      // list of userIds who have seen it (group: many people, user: 1 person)
  isGroup: boolean;
}

export interface ReactionEmoji {
  total: number;
  users: Record<string, number>; // userId -> count
}
export interface ReactionData {
  total: number;
  lastReact: string;
  /** Each person's latest reaction (Zalo shows yours on the reaction button); absent on rows saved before it existed. */
  lastByUser?: Record<string, string>;
  emoji: Record<string, ReactionEmoji>; // emojiChar -> stats
}

export interface MessageItem {
  id?: number;
  msg_id: string;
  cli_msg_id?: string;
  owner_zalo_id: string;
  thread_id: string;
  thread_type: number;
  sender_id: string;
  content: string;
  msg_type: string;
  timestamp: number;
  is_sent: number;
  attachments?: string;
  local_paths?: string;
  /** 1 = Zalo media has expired (CDN no longer has the file); shows "Ảnh/Video đã hết hạn" (Photo/Video expired) */
  media_expired?: number;
  status: string;
  is_recalled?: number;  // 1 = message was unsent (recalled)
  recalled_content?: string | null; // Original content before it was unsent
  recalled_msg_type?: string | null; // Original message type before it was unsent (photo/file/video...)
  is_edited?: number;    // 1 = message was edited
  edit_history?: string; // JSON array of the old versions: [{oldBody, editedAt, editCount}]
  reactions?: ReactionData | Record<string, string> | string;
  quote_data?: string;
  reply_to_id?: string | null;
  /** Telegram forum root message ID. Null for a normal chat timeline. */
  topic_id?: string | null;
  handled_by_employee?: string | null;  // employee_id of employee who sent/handled this message
  sent_by_agent?: string | null;  // name of the AI agent connection (MCP) that sent this message
  channel?: Channel;

  // ── Optimistic message fields (MessageQueue) ───────────────────────────
  /** Temporary ID generated by the FE (temp_xxx), used for tracking before the real msgId exists */
  temp_id?: string;
  /** Send status: pending → sending → sent → received | failed | timeout */
  send_status?: 'pending' | 'sending' | 'sent' | 'received' | 'failed' | 'timeout';
  /** Number of retries (0 = first attempt) */
  retry_count?: number;
  /** Real message ID from the Zalo/Facebook API response (used to match the webhook echo) */
  real_msg_id?: string;
  /** Error message if sending failed */
  send_error?: string;
  /** Time the message was enqueued in MessageQueue (epoch ms, used to compute the timeout) */
  enqueued_at?: number;
  /** Type of media being uploaded (to show the progress indicator) */
  media_type?: 'text' | 'image' | 'file' | 'video' | 'voice' | 'sticker' | 'link';
  /** Upload progress (0-100), applies to media only */
  upload_progress?: number;
  /** Telegram inline keyboard: JSON button rows. NULL = unknown, '[]' = no buttons for sure, '[[…]]' = the rows. */
  inline_buttons?: string;
}

export interface ContactItem {
  id?: number;
  owner_zalo_id: string;
  contact_id: string;
  display_name: string;
  /** Alias set by the user - shown in preference to display_name */
  alias?: string;
  avatar_url: string;
  phone?: string;
  /** 0 = Male, 1 = Female, null = unknown */
  gender?: number | null;
  /** DD/MM/YYYY format */
  birthday?: string | null;
  is_friend: number;
  contact_type: string;
  unread_count: number;
  last_message?: string;
  last_message_time?: number;
  isFr?: number; // 1 = friend, 0 = not a friend, used to show the friend icon in the list
  /** 1 = the last message was sent by me (replied), used to show the "đã trả lời" (replied) icon in the list */
  is_replied?: number;
  /** '<timestamp ms>:<msg_id>' of the latest real message when it is mine, shared/chat/lastOutgoing */
  last_outgoing?: string | null;
  /** Manually / bulk marked as replied: the newest message time when it was marked (ms), shared/chat/replyState. */
  reply_marked_at?: number;
  /** 1 = has unread messages with an @mention (name tag or @all) */
  has_mention?: number;
  /** 1 = marked "chưa đọc" (by hand, or after an AI reply): unread_count stays >= 1 until read in Deplao (services/chat/unread/markedUnread) */
  marked_unread?: number;
  /** Zalo auto-deletes new messages after N ms (ZL-05, 0 = off); Deplao still keeps the messages */
  zalo_auto_delete_ttl?: number;
  /** 1 = conversation is hidden on Zalo (ZL-03, a PIN is needed to view it) */
  zalo_hidden?: number;
  /** 1 = opened from the search before its page of the list was loaded: not counted for the offset of the next page (renderer only) */
  outside_pages?: number;
  /** Numbers of the Facebook ads the customer came from, comma separated ('0' = an ad without a known number, '' = none): shared/chat/adChat */
  ad_ids?: string;
  /** Time when the other side received / saw my messages (ms; Telegram by message id): ✓ / ✓✓ marks, lib/chat/messages/messageStatus */
  peer_delivered_ts?: number;
  peer_read_ts?: number;
  peer_read_max_id?: number;
  channel?: Channel;
  /** Telegram: 0 = not forum, 1 = forum, null = not checked yet */
  is_forum?: number | null;
  telegram_folder_id?: number;
  telegram_archived?: number;
  /** Null means not hydrated; 0/1 are authoritative Telegram permissions. */
  telegram_can_send?: number | null;
  telegram_send_reason?: string;
  telegram_peer_type?: 'user' | 'basic_group' | 'supergroup' | 'channel' | 'forum' | string;
  telegram_members_count?: number;
  telegram_online_count?: number;
  telegram_state_updated_at?: number;
  telegram_membership_state?: 'member' | 'joinable' | 'request' | 'pending' | 'left' | 'forbidden' | string;
  telegram_join_action?: 'join' | 'request' | 'none' | string;
  /** Telegram: 1 = contact is a bot */
  is_cov_bot?: number;
  /** Telegram bot menu button: { type: 'default' | 'commands' | 'custom', text?, url? } */
  menu_button?: string;
  /** Telegram bot has Main Mini App */
  has_main_app?: number;
  // Facebook-specific fields (nullable)
  fb_emoji?: string;
  fb_participant_count?: number;
  /** Why Messenger does not let the account reply ("blocked" = the account blocked the person); '' = it can */
  fb_cannot_reply?: string;
  /** Disappearing timer of an encrypted Messenger chat (ms, 0 = off); Messenger deletes, Deplao keeps the messages */
  fb_disappearing_ttl?: number;
}

interface ChatStore {
  contacts: Record<string, ContactItem[]>; // zaloId -> contacts[]
  messages: Record<string, MessageItem[]>; // `${zaloId}_${threadId}[__tg_topic__${topicRoot}]` -> messages[]
  /**
   * Same key as `messages`: a slice that does not reach the newest message (hasNewer) and the "Tin nhắn chưa đọc" divider
   * (lib/chat/messages/messageWindow). No entry = attached to the newest message, no divider.
   */
  messageWindows: Record<string, MessageWindowState>;
  activeThreadId: string | null;
  activeThreadType: number;
  activeTopicId: string | null;    // Telegram Forum: currently selected topic
  /** Telegram ForumTopic.id: used only for topic metadata actions (edit/close/pin). */
  activeForumTopicId: string | null;
  activeTopicTitle: string | null;  // Telegram Forum: topic display name
  /**
   * Telegram: viewing the comments of a channel post. The comments screen covers the post list (the list stays as it is →
   * going back returns to the same post position), and the comments come from the discussion group (TelegramPostDiscussion).
   */
  postDiscussion: { accountId: string; channelId: string; postId: string } | null;
  setPostDiscussion: (value: { accountId: string; channelId: string; postId: string } | null) => void;
  /** Forum topic list cache: key = `${accountId}_${parentPeerId}` → topics[] */
  forumTopics: Record<string, any[]>;
  setForumTopics: (key: string, topics: any[]) => void;
  replyTo: MessageItem | null;
  editingMsg: MessageItem | null;
  /** Employee mode: loading conversations from the owner's machine REST API (per account) */
  conversationsLoading: Record<string, boolean>;
  setConversationsLoading: (zaloId: string, v: boolean) => void;
  /** Employee mode: loading messages from the owner's machine REST API */
  messagesLoading: boolean;
  setMessagesLoading: (v: boolean) => void;
  /** Draft messages per thread: key = `${zaloId}_${threadId}` → text */
  drafts: Record<string, string>;
  /** Draft updated_at per thread: key = `${zaloId}_${threadId}` → epoch ms */
  draftTimestamps: Record<string, number>;

  channelFilter: Channel | 'all';
  setChannelFilter: (filter: Channel | 'all') => void;
  /** Get contacts for a given account, filtered by current channelFilter */
  getFilteredContacts: (accountId: string) => ContactItem[];

  setContacts: (zaloId: string, contacts: ContactItem[]) => void;
  /**
   * Replaces the conversation's messages. `opts.window`: state of the new slice (opening at the first unread message, a jump,
   * back to the newest); without it the same slice patched keeps its state and any other list is the newest page.
   */
  setMessages: (zaloId: string, threadId: string, messages: MessageItem[], topicRootMessageId?: string | null, opts?: { window?: Partial<MessageWindowState> | null }) => void;
  addMessage: (zaloId: string, threadId: string, message: MessageItem, topicRootMessageId?: string | null) => void;
  /**
   * Ship Nhanh order card from main (nhanhship:cardAdded): only into an already loaded conversation list, chronological,
   * deduped by msg_id, and never while the slice is detached from the newest message (same rule as addMessage).
   * The same card with a later timestamp is moved (its status changed); an equal or older one is ignored.
   * Does not touch the conversation list row (preview / last message / unread).
   */
  insertShipOrderCard: (payload: { accountId: string; threadId: string; threadType?: number | null; message: MessageItem }) => void;
  /**
   * A page of newer messages added below a detached slice (scrolling down). `hasNewer`: more remain after the page. The oldest
   * rows past MESSAGE_WINDOW_MAX are dropped; returns how many (the caller keeps the scroll position and re-enables older pages).
   */
  appendNewerMessages: (zaloId: string, threadId: string, messages: MessageItem[], opts: { hasNewer: boolean; topicRootMessageId?: string | null }) => number;
  /**
   * Drops the newest rows past `max` after older pages were loaded (the slice then no longer reaches the newest message).
   * Returns how many rows were dropped.
   */
  trimNewestMessages: (zaloId: string, threadId: string, max?: number, topicRootMessageId?: string | null) => number;
  replaceTempMessage: (zaloId: string, threadId: string, tempContent: string, realMsg: Partial<MessageItem>) => void;
  prependMessages: (zaloId: string, threadId: string, messages: MessageItem[], topicRootMessageId?: string | null) => void;
  updateContact: (zaloId: string, contact: Partial<ContactItem> & { contact_id: string }) => void;
  setActiveThread: (threadId: string | null, type?: number) => void;
  /** One more unread message. `waits` false: nobody waits for an answer to it (an OA broadcast, a system notice, an answered call), the replied state stays. */
  incrementUnread: (zaloId: string, contactId: string, opts?: { waits?: boolean }) => void;
  /** Read in Deplao: unread 0 and the "chưa đọc" mark removed. keepMark (read elsewhere / my own message): a marked conversation stays at 1. */
  clearUnread: (zaloId: string, contactId: string, opts?: { keepMark?: boolean }) => void;
  /** Set is_replied=1 + unread_count=0 for the conversation (when I sent the last message; a "chưa đọc" mark keeps it at 1) */
  markReplied: (zaloId: string, contactId: string) => void;
  /** Sync is_replied based on the actual last message (called after messages are loaded) */
  syncRepliedState: (zaloId: string, contactId: string, ownZaloId: string) => void;
  /** New replied state from the DB (marked manually / in bulk, db:replyStateChanged): only changes conversations that are really different. */
  applyReplyStates: (zaloId: string, items: Array<{ contact_id: string; is_replied?: number | null; reply_marked_at?: number | null }>) => void;
  setReplyTo: (msg: MessageItem | null) => void;
  setEditingMsg: (msg: MessageItem | null) => void;
  /** Save the draft for the thread (called when switching thread or when the text changes) - debounced persist to DB */
  setDraft: (zaloId: string, threadId: string, text: string) => void;
  /** Delete the draft for the thread (called when a message is sent successfully) */
  clearDraft: (zaloId: string, threadId: string) => void;
  /** Load all drafts for the account from the DB - called on init or when switching account */
  loadDrafts: (zaloId: string) => Promise<void>;
  /**
   * A draft written outside the renderer (db:draftChanged: public API, MCP draft_reply): mirror it into `drafts` / `draftTimestamps`.
   * No DB write (main already saved it), so it is never echoed back. Blank content = the draft was deleted.
   */
  applyExternalDraft: (zaloId: string, threadId: string, content: string) => void;
  removeMessage: (zaloId: string, threadId: string, msgId: string) => void;
  /** Remove a message from the chat frame by id; if the thread is unknown → search all chat frames of the account ("Xoá khỏi app" (Delete from app) on another machine). */
  removeMessagesById: (zaloId: string, msgIds: string[], threadId?: string) => void;
  /** Edit a few fields of an existing message (e.g. a group notice line whose actor name was just looked up). */
  patchMessage: (zaloId: string, threadId: string, msgId: string, patch: Partial<MessageItem>) => void;
  recallMessage: (zaloId: string, msgId: string, threadId?: string) => void;
  /**
   * mode 'accumulate' (Zalo, default): each click adds +1. mode 'set' (Telegram): each person has 1 reaction: SendReaction
   * replaces my own old reaction, so this person's old reaction is removed before the new one is added.
   */
  updateMessageReaction: (zaloId: string, threadId: string, msgId: string, userId: string, icon: string, mode?: 'accumulate' | 'set') => void;
  replaceMessageReactions: (zaloId: string, threadId: string, msgId: string, reactions: ReactionData) => void;
  /** `silent`: content refresh without the "edited" mark (Telegram hidden edit, e.g. a bot updating its reply). */
  updateMessageEdit: (zaloId: string, threadId: string, msgId: string, newText: string, editCount: number, timestampMs: number, opts?: { silent?: boolean }) => void;
  updateLocalPaths: (zaloId: string, threadId: string, msgId: string, localPaths: Record<string, string>) => void;
  updateMessageLocalPath: (zaloId: string, threadId: string, msgId: string, localPaths: Record<string, string>) => void;
  /** Mark a message's media as expired / still usable (synced with the messages.media_expired column) */
  setMessageMediaExpired: (zaloId: string, threadId: string, msgId: string, expired: boolean) => void;
  removeContact: (zaloId: string, contactId: string) => void;
  /** The conversation has a new id (lib/chat/conversations/movedConversation): everything kept for it moves in one update. */
  moveConversation: (zaloId: string, from: string, to: string, opts?: { reading?: boolean }) => void;
  /** `${account}_${thread}` of a moved conversation that is on screen while its newest page is being read. */
  readingMovedThread: string | null;
  // ── Optimistic message actions ──
  /** Update send_status + related fields for 1 temp message */
  updateMessageStatus: (zaloId: string, threadId: string, tempId: string, status: MessageItem['send_status'], extra?: Partial<MessageItem>) => void;
  /** Find the temp message whose real_msg_id matches, used for dedup when the webhook echo arrives */
  findPendingByRealMsgId: (zaloId: string, threadId: string, realMsgId: string) => MessageItem | undefined;
  // Typing & seen
  typingUsers: Record<string, number>;      // key=`${zaloId}_${threadId}_${userId}`, value=timestamp
  seenInfo: Record<string, SeenEntry>;       // key=`${zaloId}_${threadId}`
  /** Received / seen times received in realtime (event:receipt), key=`${zaloId}_${threadId}`: merged into the conversation's columns */
  peerReceipts: Record<string, PeerReceipt>;
  applyPeerReceipt: (zaloId: string, threadId: string, receipt: PeerReceipt) => void;
  setTyping: (zaloId: string, threadId: string, userId: string) => void;
  clearTypingForThread: (zaloId: string, threadId: string) => void;
  setSeen: (zaloId: string, threadId: string, seenUids: string[], msgId: string, isGroup: boolean) => void;
  // Presence (Telegram user status)
  userPresence: Record<string, { status: string; lastSeen?: number; updatedAt: number }>; // key=`${zaloId}_${userId}`
  setPresence: (zaloId: string, userId: string, status: string, wasOnline?: number) => void;
  getPresence: (zaloId: string, userId: string) => { status: string; lastSeen?: number } | null;
  // Per-account last active thread (restored when switching back)
  perAccountThread: Record<string, { threadId: string; threadType: number } | null>;
  saveAccountThread: (accountId: string, threadId: string, threadType: number) => void;
  /** Reset all chat state when switching workspace - clears messages cache, active thread, etc. */
  resetForWorkspaceSwitch: () => void;
}

export const useChatStore = create<ChatStore>((set, get) => ({
  contacts: {},
  messages: {},
  messageWindows: {},
  activeThreadId: null,
  activeThreadType: 0,
  activeTopicId: null,
  activeForumTopicId: null,
  activeTopicTitle: null,
  postDiscussion: null,
  setPostDiscussion: (value) => set({ postDiscussion: value }),
  forumTopics: loadPersistedForumTopics(),
  replyTo: null,
  editingMsg: null,
  typingUsers: {},
  seenInfo: {},
  peerReceipts: {},
  userPresence: {},
  perAccountThread: {},
  drafts: {},
  draftTimestamps: {},
  channelFilter: 'all',
  conversationsLoading: {},
  messagesLoading: false,

  setConversationsLoading: (zaloId, v) => set((s) => ({ conversationsLoading: { ...s.conversationsLoading, [zaloId]: v } })),
  setMessagesLoading: (v) => set({ messagesLoading: v }),
  setChannelFilter: (filter) => set({ channelFilter: filter }),
  setForumTopics: (key, topics) => {
    persistForumTopics(key, topics);
    set((state) => ({ forumTopics: { ...state.forumTopics, [key]: topics } }));
  },

  getFilteredContacts: (accountId) => {
    const { contacts, channelFilter } = get();
    const list = contacts[accountId] || [];
    if (channelFilter === 'all') return list;
    return list.filter((c) => (c.channel || CHANNEL.ZALO) === channelFilter);
  },

  saveAccountThread: (accountId, threadId, threadType) =>
    set((state) => ({
      perAccountThread: { ...state.perAccountThread, [accountId]: { threadId, threadType } },
    })),

  resetForWorkspaceSwitch: () => {
    // Quote drafts per conversation (MessageInput) belonging to an account of the old workspace
    clearReplyDrafts();
    clearComposerDrafts();
    clearMovedThreads();
    set({
      contacts: {},
      messages: {},
      messageWindows: {},
      activeThreadId: null,
      activeThreadType: 0,
      activeTopicId: null,
      activeForumTopicId: null,
      activeTopicTitle: null,
      postDiscussion: null,
      forumTopics: {},
      replyTo: null,
      editingMsg: null,
      perAccountThread: {},
      drafts: {},
      draftTimestamps: {},
      readingMovedThread: null,
      typingUsers: {},
      seenInfo: {},
      peerReceipts: {},
    });
  },

  setContacts: (zaloId, contacts) =>
    set((state) => {
      const fixChannel = ownerChannelFix(zaloId);
      return {
        contacts: {
          ...state.contacts,
          [zaloId]: contacts.map(c => {
            let contact = c;
            // Normalize legacy avatar URL format: media://local/ → local-media://
            if (contact.avatar_url && contact.avatar_url.startsWith('media://local/')) {
              const rawPath = contact.avatar_url.replace('media://local/', '');
              const normalized = rawPath.replace(/\\/g, '/');
              const withSlash = normalized.startsWith('/') ? normalized : '/' + normalized;
              contact = { ...contact, avatar_url: 'local-media://' + withSlash };
            }
            return fixChannel && isZalo(contact.channel) ? { ...contact, channel: fixChannel } : contact;
          }),
        },
      };
    }),

  setMessages: (zaloId, threadId, messages, topicRootMessageId, opts) => {
    // A late answer of a load for an id the conversation left: the new id is read on its own
    if (resolveMovedThread(zaloId, threadId) !== threadId) return;
    const key = getMessageCacheKey(zaloId, threadId, topicRootMessageId);
    set((state) => {
      // Preserve recalled state: if the message is already recalled in the current store
      // but the DB has not saved it yet, keep the recalled state so the original content does not show again
      const existing = state.messages[key] || [];
      const recalledMap = new Map<string, MessageItem>();
      for (const m of existing) {
        if (m.is_recalled === 1) recalledMap.set(String(m.msg_id), m);
      }
      const merged = recalledMap.size > 0
        ? messages.map((m) => {
            const rec = recalledMap.get(String(m.msg_id));
            if (rec) return {
              ...m,
              is_recalled: 1,
              status: 'recalled',
              msg_type: 'recalled',
              content: '',
              recalled_content: rec.recalled_content ?? m.content,
              recalled_msg_type: rec.recalled_msg_type
                ?? (m.msg_type !== 'recalled' ? m.msg_type : null),
            };
            return m;
          })
        : messages;

      // Window state of the new list (lib/chat/messages/messageWindow): an entry only when detached or with a divider
      const prevWindow = state.messageWindows[key];
      const nextWindow = windowAfterReplace(prevWindow, existing, merged, opts?.window);
      let messageWindows = state.messageWindows;
      if (nextWindow !== prevWindow) {
        messageWindows = { ...state.messageWindows };
        if (nextWindow) messageWindows[key] = nextWindow;
        else delete messageWindows[key];
      }

      // Evict old cached threads to cap memory - keep active thread + 20 most recent
      const MAX_CACHED_THREADS = 20;
      let newMessages = { ...state.messages, [key]: merged };
      const threadKeys = Object.keys(newMessages);
      if (threadKeys.length > MAX_CACHED_THREADS) {
        const activeKey = state.activeThreadId
          ? getMessageCacheKey(zaloId, state.activeThreadId, state.activeTopicId)
          : null;
        // Keep current key + active key, evict oldest (by insertion order)
        const toEvict = threadKeys.filter(k => k !== key && k !== activeKey);
        const evictCount = threadKeys.length - MAX_CACHED_THREADS;
        for (let i = 0; i < evictCount && i < toEvict.length; i++) {
          delete newMessages[toEvict[i]];
          if (messageWindows[toEvict[i]]) {
            if (messageWindows === state.messageWindows) messageWindows = { ...state.messageWindows };
            delete messageWindows[toEvict[i]];
          }
        }
      }
      return messageWindows === state.messageWindows ? { messages: newMessages } : { messages: newMessages, messageWindows };
    });
  },

  addMessage: (zaloId, rawThreadId, message, topicRootMessageId) => {
    // A late add for a conversation that moved (a queued send) lands in its new list
    const threadId = resolveMovedThread(zaloId, rawThreadId);
    const key = getMessageCacheKey(zaloId, threadId, topicRootMessageId ?? message.topic_id);
    set((state) => {
      const existing = state.messages[key] || [];
      // Deduplicate by msg_id (uses String() to avoid a number vs string type mismatch)
      const dupIdx = existing.findIndex((m) => String(m.msg_id) === String(message.msg_id));
      if (dupIdx >= 0) {
        const existingMsg2 = existing[dupIdx];
        const existingAttStr = typeof existingMsg2.attachments === 'string' ? existingMsg2.attachments : JSON.stringify(existingMsg2.attachments || '');
        const newAttStr = typeof message.attachments === 'string' ? message.attachments : JSON.stringify(message.attachments || '');
        console.log(`[addMessage] DUPLICATE msgId=${message.msg_id} existing_msgType=${existingMsg2.msg_type} new_msgType=${message.msg_type} existing_att_len=${existingAttStr.length} new_att_len=${newAttStr.length} existing_localPaths=${existingMsg2.local_paths ? 'yes' : 'no'} new_localPaths=${message.local_paths ? 'yes' : 'no'}`);
        // Merge handled_by_employee if the new message carries it but existing doesn't
        // (happens when employee's local listener adds message first without employee info,
        //  then boss's enriched relay arrives with _employeeInfo)
        const existingMsg = existing[dupIdx];
        if (message.handled_by_employee && !existingMsg.handled_by_employee) {
          const merged = { ...existingMsg, handled_by_employee: message.handled_by_employee };
          const newMessages = [...existing];
          newMessages[dupIdx] = merged;
          return { messages: { ...state.messages, [key]: newMessages } };
        }
        // Merge quote_data if the new message has it (from the persistSentMessage broadcast after the MQTT echo)
        // Fix race: the MQTT echo arrives before persistSentMessage → the message enters the store without quote_data
        if (message.quote_data && !existingMsg.quote_data) {
          const merged = { ...existingMsg, quote_data: message.quote_data };
          const newMessages = [...existing];
          newMessages[dupIdx] = merged;
          return { messages: { ...state.messages, [key]: newMessages } };
        }
        // Facebook template message arriving the 2nd time (MQTT then bridge): the later copy has buttons / photos that replace the card "File đính kèm không hiển thị" (Attachment not shown)
        if (message.msg_type === FB_TEMPLATE_MSG_TYPE && existingMsg.msg_type === FB_TEMPLATE_MSG_TYPE
          && shouldUpgradeFbTemplate(fbTemplateFromAttachments(existingMsg.attachments), fbTemplateFromAttachments(message.attachments))) {
          const newMessages = [...existing];
          newMessages[dupIdx] = { ...existingMsg, content: message.content || existingMsg.content, attachments: message.attachments };
          return { messages: { ...state.messages, [key]: newMessages } };
        }
        // Merge attachments & msg_type: the socket echo carries more accurate data than sendFile
        const existingAttachments = existingMsg.attachments ? (typeof existingMsg.attachments === 'string' ? existingMsg.attachments : JSON.stringify(existingMsg.attachments)) : '';
        const newAttachments = message.attachments ? (typeof message.attachments === 'string' ? message.attachments : JSON.stringify(message.attachments)) : '';
        const existingHasAttachments = existingAttachments && existingAttachments !== '[]' && existingAttachments !== '""';
        const newHasAttachments = newAttachments && newAttachments !== '[]' && newAttachments !== '""';
        // Telegram poll updates reuse the original message id with refreshed
        // result/option data. Unlike media echoes, both rows already have
        // attachments, so accept a changed poll attachment explicitly.
        const isTelegramPollUpdate = message.msg_type === 'telegram.poll'
          && newHasAttachments
          && newAttachments !== existingAttachments;
        const needsMerge = (newHasAttachments && !existingHasAttachments)
          || (message.msg_type && message.msg_type !== existingMsg.msg_type)
          || isTelegramPollUpdate;
        if (needsMerge) {
          const merged = {
            ...existingMsg,
            ...(newHasAttachments ? { attachments: message.attachments, local_paths: message.local_paths || existingMsg.local_paths } : {}),
            ...(message.msg_type && message.msg_type !== existingMsg.msg_type ? { msg_type: message.msg_type } : {}),
          };
          const newMessages = [...existing];
          newMessages[dupIdx] = merged;
          return { messages: { ...state.messages, [key]: newMessages } };
        }
        return state;
      }

      // When the real sent message arrives (not temp_), delete the temp_ message with the same content
      // to avoid showing it twice because of the optimistic update + self-listen echo.
      //
      // DEDUP STRATEGY (highest priority first):
      //   1. Match by real_msg_id (set by MessageQueue when the API returns msgId)
      //   2. Fallback: match by content text (for when the API does not return msgId)
      const extractDedupText = (c: string): string => {
        try {
          const p = JSON.parse(c);
          if (p?.action === 'rtf' && typeof p.title === 'string') return p.title;
          if (typeof p === 'string') return p;
        } catch {}
        return c;
      };
      let filtered = existing;
      if (message.is_sent === 1 && !message.msg_id.startsWith('temp_')) {
        const incomingMsgId = String(message.msg_id);
        const incomingText = extractDedupText(message.content);
        const hasAttachments = !!(message.attachments && message.attachments !== '[]' && message.attachments !== '""');
        console.log(`[addMessage] SELF msgId=${incomingMsgId} msgType=${message.msg_type} hasAttachments=${hasAttachments} existingTemps=${existing.filter(m => m.msg_id?.startsWith?.('temp_')).length}`);

        // Strategy 1: match by real_msg_id (highest priority)
        const hasRealIdMatch = existing.some(
          (m) => m.msg_id.startsWith('temp_') && m.is_sent === 1 && m.real_msg_id === incomingMsgId
        );
        console.log(`[addMessage] hasRealIdMatch=${hasRealIdMatch}`);

        if (hasRealIdMatch) {
          // Only delete temp_ messages whose real_msg_id matches
          filtered = existing.filter(
            (m) => !(m.msg_id.startsWith('temp_') && m.is_sent === 1 && m.real_msg_id === incomingMsgId)
          );
        } else {
          // Strategy 2 (fallback): match by content text
          filtered = existing.filter(
            (m) => !(m.msg_id.startsWith('temp_') && m.is_sent === 1 && extractDedupText(m.content) === incomingText)
          );
        }
      }

      // A slice that does not reach the newest message (opened at the first unread message, scrolled up): a new message from
      // someone would leave a gap after it, so it is not added; scrolling down loads it, the ↓ button counts it.
      if (state.messageWindows[key]?.hasNewer && !acceptsIntoDetachedWindow(existing, message, filtered.length !== existing.length)) {
        return state;
      }

      const updated = [...filtered, message];
      // Sort by timestamp ASC to maintain chronological order
      // (needed when old messages arrive after new ones, e.g. getGroupChatHistory)
      updated.sort(compareMessagesChronologically);
      return { messages: { ...state.messages, [key]: updated } };
    });
  },

  insertShipOrderCard: ({ accountId, threadId, message }) => {
    if (!accountId || !threadId || !message?.msg_id) return;
    const key = getMessageCacheKey(accountId, threadId, message.topic_id);
    set((state) => {
      const existing = state.messages[key];
      // Conversation not loaded (or evicted from the cache): opening it reads the card from the DB.
      if (!existing) return state;
      const detached = !!state.messageWindows[key]?.hasNewer;
      const msgId = String(message.msg_id);
      const index = existing.findIndex((m) => String(m.msg_id) === msgId);
      if (index >= 0) {
        // The same card again with a later time: its status changed and main moved it down (bumpShipOrderCard).
        if (Number(message.timestamp) <= Number(existing[index].timestamp)) return state;
        const moved = { ...existing[index], ...message };
        const rest = existing.filter((_, i) => i !== index);
        // A slice that does not reach the newest message keeps the card only if its new time is still inside the
        // slice; otherwise it left this range and scrolling down loads it at its new place.
        const last = rest[rest.length - 1];
        if (detached && (!last || compareMessagesChronologically(moved, last) > 0)) {
          return { messages: { ...state.messages, [key]: rest } };
        }
        const updated = [...rest, moved];
        updated.sort(compareMessagesChronologically);
        return { messages: { ...state.messages, [key]: updated } };
      }
      // A slice that does not reach the newest message: inserting here would leave a gap (scrolling down loads it).
      if (detached) return state;
      const updated = [...existing, message];
      updated.sort(compareMessagesChronologically);
      return { messages: { ...state.messages, [key]: updated } };
    });
  },

  appendNewerMessages: (zaloId, threadId, messages, opts) => {
    if (resolveMovedThread(zaloId, threadId) !== threadId) return 0;
    const key = getMessageCacheKey(zaloId, threadId, opts.topicRootMessageId);
    let removed = 0;
    set((state) => {
      const existing = state.messages[key] || [];
      const appended = appendNewerRows<MessageItem>(existing, messages, compareMessagesChronologically);
      const trimmed = trimWindow(appended, 'oldest', MESSAGE_WINDOW_MAX);
      removed = trimmed.removed;
      const prevWindow = state.messageWindows[key];
      const anchor = prevWindow?.unreadAnchorId && trimmed.rows.some((m) => String(m.msg_id) === prevWindow.unreadAnchorId)
        ? prevWindow.unreadAnchorId : null;
      const nextWindow = normalizeWindow({ hasNewer: opts.hasNewer, unreadAnchorId: anchor });
      const sameWindow = (nextWindow?.hasNewer ?? false) === (prevWindow?.hasNewer ?? false)
        && (nextWindow?.unreadAnchorId ?? null) === (prevWindow?.unreadAnchorId ?? null);
      if (trimmed.rows === existing && sameWindow) return state;
      let messageWindows = state.messageWindows;
      if (!sameWindow) {
        messageWindows = { ...state.messageWindows };
        if (nextWindow) messageWindows[key] = nextWindow;
        else delete messageWindows[key];
      }
      return {
        messages: trimmed.rows === existing ? state.messages : { ...state.messages, [key]: trimmed.rows },
        messageWindows,
      };
    });
    return removed;
  },

  trimNewestMessages: (zaloId, threadId, max = MESSAGE_WINDOW_MAX, topicRootMessageId) => {
    const key = getMessageCacheKey(zaloId, threadId, topicRootMessageId);
    let removed = 0;
    set((state) => {
      const existing = state.messages[key] || [];
      const trimmed = trimWindow(existing, 'newest', max);
      if (trimmed.removed === 0) return state;
      removed = trimmed.removed;
      const prevWindow = state.messageWindows[key];
      const anchor = prevWindow?.unreadAnchorId && trimmed.rows.some((m) => String(m.msg_id) === prevWindow.unreadAnchorId)
        ? prevWindow.unreadAnchorId : null;
      return {
        messages: { ...state.messages, [key]: trimmed.rows },
        messageWindows: { ...state.messageWindows, [key]: { hasNewer: true, unreadAnchorId: anchor } },
      };
    });
    return removed;
  },

  prependMessages: (zaloId, threadId, messages, topicRootMessageId) => {
    if (resolveMovedThread(zaloId, threadId) !== threadId) return;
    const key = getMessageCacheKey(zaloId, threadId, topicRootMessageId);
    set((state) => {
      const existing = state.messages[key] || [];
      const existingIds = new Set(existing.map(m => m.msg_id));
      const newMessages = messages.filter(m => !existingIds.has(m.msg_id));
      if (newMessages.length === 0) return state;
      // Sort by timestamp ASC to maintain chronological order after prepend
      const merged = [...newMessages, ...existing];
      merged.sort(compareMessagesChronologically);
      return { messages: { ...state.messages, [key]: merged } };
    });
  },

  replaceTempMessage: (zaloId, threadId, tempContent, realMsg) => {
    set((state) => {
      const updatedMessages = { ...state.messages };
      let changed = false;
      for (const key of getMessageCacheKeysForThread(updatedMessages, zaloId, threadId)) {
        const existing = updatedMessages[key] || [];
        const updated = existing.map((m) => {
          if (!m.msg_id.startsWith('temp_') || m.content !== tempContent) return m;
          changed = true;
          return { ...m, ...realMsg };
        });
        updatedMessages[key] = updated;
      }
      return changed ? { messages: updatedMessages } : state;
    });
  },

  updateContact: (zaloId, patch) =>
    set((state) => {
      // Something that still holds the old id of a moved conversation writes to its row, never makes a second one
      const id = resolveMovedThread(zaloId, patch.contact_id);
      let contact = patch;
      if (id !== patch.contact_id) {
        contact = { ...patch, contact_id: id };
        if (contact.display_name === patch.contact_id) delete contact.display_name;
      }
      const list = state.contacts[zaloId] || [];
      const exists = list.some((c) => c.contact_id === contact.contact_id);
      const fixChannel = ownerChannelFix(zaloId);
      const withChannel = (c: ContactItem): ContactItem => (fixChannel && isZalo(c.channel) ? { ...c, channel: fixChannel } : c);
      // Nothing changes (avatar / group info loaders often write the values the row already has): keep the same list,
      // a new one re-renders the conversation list and the open chat window
      if (exists) {
        const current = list.find((c) => c.contact_id === contact.contact_id)!;
        const same = withChannel(current) === current
          && Object.keys(contact).every((key) => Object.is((current as any)[key], (contact as any)[key]));
        if (same) return state;
      }
      const updated = exists
        ? list.map((c) => (c.contact_id === contact.contact_id ? withChannel({ ...c, ...contact }) : c))
        : [
            ...list,
            withChannel({
              // Safe defaults so display_name is never undefined
              owner_zalo_id: zaloId,
              display_name: contact.contact_id || '',
              avatar_url: '',
              is_friend: 0,
              contact_type: isFbpCommentThread(contact.contact_id) ? COMMENT_CHAT_TYPE : 'user',
              unread_count: 0,
              last_message: '',
              last_message_time: 0,
              ...contact,
            } as ContactItem),
          ];
      // Sort by last_message_time desc
      updated.sort((a, b) => (b.last_message_time || 0) - (a.last_message_time || 0));
      return { contacts: { ...state.contacts, [zaloId]: updated } };
    }),

  setActiveThread: (requested, type = 0) => {
    const accountId = useAccountStore.getState().activeAccountId;
    const threadId = requested && accountId ? resolveMovedThread(accountId, requested) : requested;
    // Every caller opens (or closes) a conversation on purpose: it is no longer one the account switch only brought back
    clearRestoredThread();
    set((state) => ({
      activeThreadId: threadId,
      activeThreadType: type,
      // A forum topic belongs to exactly one chat. Any ordinary navigation
      // must clear it or subsequent messages/history get filtered as topic UI.
      ...(threadId !== state.activeThreadId
        ? { activeTopicId: null, activeForumTopicId: null, activeTopicTitle: null, postDiscussion: null }
        : {}),
    }));
  },

  incrementUnread: (zaloId, contactId, opts) =>
    set((state) => {
      const list = state.contacts[zaloId] || [];
      return {
        contacts: {
          ...state.contacts,
          [zaloId]: list.map((c) =>
            c.contact_id === contactId
              ? { ...c, unread_count: (c.unread_count || 0) + 1, ...(opts?.waits === false ? {} : { is_replied: 0 }) }
              : c
          ),
        },
      };
    }),

  clearUnread: (zaloId, contactId, opts) =>
    set((state) => {
      const list = state.contacts[zaloId] || [];
      const keep = (c: ContactItem) => !!opts?.keepMark && !!c.marked_unread;
      // Nothing changes → keep the old array (opening a conversation always calls this; a new array would redraw the whole conversation list)
      const changes = (c: ContactItem) => (keep(c) ? c.unread_count !== 1 : !!(c.unread_count || c.marked_unread));
      if (!list.some((c) => c.contact_id === contactId && changes(c))) return state;
      return {
        contacts: {
          ...state.contacts,
          [zaloId]: list.map((c) =>
            c.contact_id === contactId ? (keep(c) ? { ...c, unread_count: 1 } : { ...c, unread_count: 0, marked_unread: 0 }) : c
          ),
        },
      };
    }),

  markReplied: (zaloId, contactId) =>
    set((state) => {
      const list = state.contacts[zaloId] || [];
      return {
        contacts: {
          ...state.contacts,
          [zaloId]: list.map((c) =>
            c.contact_id === contactId ? { ...c, unread_count: c.marked_unread ? 1 : 0, is_replied: 1 } : c
          ),
        },
      };
    }),

  syncRepliedState: (zaloId, contactId, ownZaloId) =>
    set((state) => {
      const key = `${zaloId}_${contactId}`;
      const msgs = state.messages[key] || [];
      if (msgs.length === 0) return state;
      // A slice that does not reach the newest message (opened at the first unread one) does not know the last message
      if (state.messageWindows[getMessageCacheKey(zaloId, contactId)]?.hasNewer) return state;
      // Newest REAL message (shared/chat/replyState, same rule as the is_replied column in the DB): skip messages being sent, system notices,
      // OA broadcasts, Page template messages, deleted messages
      const list = state.contacts[zaloId] || [];
      const current = list.find((c) => c.contact_id === contactId);
      // Manually marked as replied (reply_marked_at): the other side's message that is not newer than the mark still counts as replied
      const fromMessages = replyStateFromMessages(msgs.map(m => (
        ownZaloId && m.sender_id === ownZaloId && m.is_sent !== 1 ? { ...m, is_sent: 1 } : m
      )), current?.reply_marked_at);
      if (fromMessages === null) return state;
      const isReplied = fromMessages;
      // Unchanged → keep the old array (called every time a conversation opens; a new array would redraw the whole conversation list)
      if (!current || (current.is_replied ?? 0) === isReplied) return state;
      return {
        contacts: {
          ...state.contacts,
          [zaloId]: list.map((c) =>
            c.contact_id === contactId ? { ...c, is_replied: isReplied } : c
          ),
        },
      };
    }),

  applyReplyStates: (zaloId, items) =>
    set((state) => {
      const list = state.contacts[zaloId];
      if (!list || !items?.length) return state;
      const byId = new Map(items.map((item) => [String(item.contact_id), item]));
      let changed = false;
      const next = list.map((c) => {
        const item = byId.get(c.contact_id);
        if (!item) return c;
        const isReplied = item.is_replied === null || item.is_replied === undefined ? c.is_replied : Number(item.is_replied);
        const markedAt = Number(item.reply_marked_at) || 0;
        if (c.is_replied === isReplied && (Number(c.reply_marked_at) || 0) === markedAt) return c;
        changed = true;
        return { ...c, is_replied: isReplied, reply_marked_at: markedAt };
      });
      return changed ? { contacts: { ...state.contacts, [zaloId]: next } } : state;
    }),

  setReplyTo: (msg) => set({ replyTo: msg }),
  setEditingMsg: (msg) => set({ editingMsg: msg }),

  setDraft: (zaloId, threadId, text) => {
    const key = `${zaloId}_${threadId}`;
    set((state) => {
      if (!text.trim()) {
        // Delete the draft if the text is empty
        const { [key]: _, ...restDrafts } = state.drafts;
        const { [key]: __, ...restTs } = state.draftTimestamps;
        // Persist delete to DB
        ipc?.db?.deleteDraft({ zaloId, threadId }).catch(() => {});
        return { drafts: restDrafts, draftTimestamps: restTs };
      }
      // Persist upsert to DB
      ipc?.db?.upsertDraft({ zaloId, threadId, content: text }).catch(() => {});
      return {
        drafts: { ...state.drafts, [key]: text },
        draftTimestamps: { ...state.draftTimestamps, [key]: Date.now() },
      };
    });
  },

  clearDraft: (zaloId, threadId) => {
    const key = `${zaloId}_${threadId}`;
    set((state) => {
      // No draft → keep the old object (called every time a conversation is left; a new object would redraw the conversation list)
      if (!(key in state.drafts) && !(key in state.draftTimestamps)) return state;
      const { [key]: _, ...restDrafts } = state.drafts;
      const { [key]: __, ...restTs } = state.draftTimestamps;
      return { drafts: restDrafts, draftTimestamps: restTs };
    });
    // Persist delete to DB (outside set() callback to avoid IPC inside state updater)
    ipc?.db?.deleteDraft({ zaloId, threadId }).catch(() => {});
  },

  loadDrafts: async (zaloId) => {
    try {
      const res = await ipc?.db?.getDrafts({ zaloId });
      if (!res?.success || !res.drafts?.length) return;
      const newDrafts: Record<string, string> = {};
      const newTimestamps: Record<string, number> = {};
      for (const d of res.drafts) {
        const key = `${zaloId}_${d.threadId}`;
        newDrafts[key] = d.content;
        newTimestamps[key] = d.updatedAt;
      }
      set((state) => ({
        drafts: { ...state.drafts, ...newDrafts },
        draftTimestamps: { ...state.draftTimestamps, ...newTimestamps },
      }));
    } catch { /* ignore */ }
  },

  applyExternalDraft: (zaloId, threadId, content) => {
    const key = `${zaloId}_${threadId}`;
    set((state) => {
      if (!content.trim()) {
        // Nothing stored → keep the old object (a new one would redraw the conversation list)
        if (!(key in state.drafts) && !(key in state.draftTimestamps)) return state;
        const { [key]: _, ...restDrafts } = state.drafts;
        const { [key]: __, ...restTs } = state.draftTimestamps;
        return { drafts: restDrafts, draftTimestamps: restTs };
      }
      if (state.drafts[key] === content) return state;
      return {
        drafts: { ...state.drafts, [key]: content },
        draftTimestamps: { ...state.draftTimestamps, [key]: Date.now() },
      };
    });
  },

  removeMessage: (zaloId, rawThreadId, msgId) => {
    const threadId = resolveMovedThread(zaloId, rawThreadId);
    set((state) => {
      const updatedMessages = { ...state.messages };
      let changed = false;
      for (const key of getMessageCacheKeysForThread(updatedMessages, zaloId, threadId)) {
        const current = updatedMessages[key] || [];
        const next = current.filter((m) => String(m.msg_id) !== String(msgId));
        if (next.length !== current.length) {
          updatedMessages[key] = next;
          changed = true;
        }
      }
      return changed ? { messages: updatedMessages } : state;
    });
  },

  patchMessage: (zaloId, threadId, msgId, patch) => {
    set((state) => {
      const updatedMessages = { ...state.messages };
      let changed = false;
      for (const { key, linked } of messageUpdateTargets(updatedMessages, zaloId, threadId)) {
        const current = updatedMessages[key];
        const idx = current ? current.findIndex((m) => isUpdateTarget(m, String(msgId), threadId, linked)) : -1;
        if (idx < 0) continue;
        const next = [...current];
        next[idx] = { ...next[idx], ...patch };
        updatedMessages[key] = next;
        changed = true;
      }
      return changed ? { messages: updatedMessages } : state;
    });
  },

  removeMessagesById: (zaloId, msgIds, threadId) => {
    const ids = new Set((msgIds || []).map(String));
    if (!zaloId || ids.size === 0) return;
    set((state) => {
      const keys = threadId
        ? getMessageCacheKeysForThread(state.messages, zaloId, threadId)
        : Object.keys(state.messages).filter((k) => k.startsWith(`${zaloId}_`));
      const updatedMessages = { ...state.messages };
      let changed = false;
      for (const key of keys) {
        const current = updatedMessages[key] || [];
        const next = current.filter((m) => !ids.has(String(m.msg_id)));
        if (next.length !== current.length) {
          updatedMessages[key] = next;
          changed = true;
        }
      }
      return changed ? { messages: updatedMessages } : state;
    });
  },

  recallMessage: (zaloId, msgId, threadId?) => {
    // Search all threads if threadId is unknown
    set((state) => {
      const updatedMessages = { ...state.messages };
      const keysToCheck = threadId
        ? [`${zaloId}_${threadId}`]
        : Object.keys(updatedMessages).filter(k => k.startsWith(zaloId + '_'));
      const msgIdStr = String(msgId);
      for (const key of keysToCheck) {
        const list = updatedMessages[key];
        if (!list) continue;
        // Match by msg_id OR cli_msg_id
        const idx = list.findIndex(m =>
          String(m.msg_id) === msgIdStr || String(m.cli_msg_id || '') === msgIdStr
        );
        if (idx !== -1) {
          const updated = [...list];
          // Already recalled (2nd time, from the webhook) → keep as is, do not overwrite recalled_content
          // If handleUndo ran first → recalled_content already has the original content
          // The webhook arrives later with content='': overwriting would lose recalled_content
          const alreadyRecalled = updated[idx].is_recalled === 1;
          const originalContent = alreadyRecalled
            ? (updated[idx].recalled_content ?? updated[idx].content ?? null) // preserve existing
            : (updated[idx].content || null);                                   // capture original
          const originalMsgType = alreadyRecalled
            ? (updated[idx].recalled_msg_type ?? null)
            : (updated[idx].msg_type !== 'recalled' ? updated[idx].msg_type : null);
          updated[idx] = {
            ...updated[idx],
            msg_type: 'recalled',
            content: '',
            recalled_content: originalContent,
            recalled_msg_type: originalMsgType,
            status: 'recalled',
            is_recalled: 1,
          };
          updatedMessages[key] = updated;
          break;
        }
      }
      return { messages: updatedMessages };
    });
  },

  updateMessageReaction: (zaloId, threadId, msgId, userId, icon, mode = 'accumulate') => {
    const msgIdStr = String(msgId);
    set((state) => {
      const updatedMessages = { ...state.messages };
      let changed = false;
      for (const key of getMessageCacheKeysForThread(updatedMessages, zaloId, threadId)) {
        const list = updatedMessages[key] || [];
        if (!list.some(m => String(m.msg_id) === msgIdStr)) continue;
        updatedMessages[key] = list.map((m) => {
          if (String(m.msg_id) !== msgIdStr) return m;

          // Parse reactions from string (comes as string from DB)
          let current: ReactionData;
          const raw = m.reactions;
          let parsed: any = {};
          if (typeof raw === 'string') {
            try { parsed = JSON.parse(raw || '{}'); } catch { parsed = {}; }
          } else if (raw && typeof raw === 'object') {
            parsed = raw;
          }

          // Detect format: new = has .emoji object, old = { userId: emojiChar }
          if (parsed && typeof parsed === 'object' && parsed.emoji && typeof parsed.emoji === 'object') {
            // Copy: the object from the store must not be modified in place (the old state is still referenced)
            current = JSON.parse(JSON.stringify(parsed)) as ReactionData;
          } else {
            // Migrate old format { userId: emojiChar } to new format
            current = { total: 0, lastReact: '', emoji: {} };
            for (const [uid, emo] of Object.entries(parsed as Record<string, string>)) {
              if (!emo) continue;
              if (!current.emoji[emo]) current.emoji[emo] = { total: 0, users: {} };
              current.emoji[emo].total++;
              current.emoji[emo].users[uid] = (current.emoji[emo].users[uid] || 0) + 1;
              current.total++;
              current.lastReact = emo;
            }
          }

          // Zalo: fold emoji saved earlier for the same reaction (😄 → 😆, 😢 → 😭) BEFORE counting this tap, like the DB does
          if (!m.channel || m.channel === 'zalo') current = mergeZaloReactionAliases(current);

          // Apply PHP-like reaction logic
          if (!icon || mode === 'set') {
            // Remove user's reactions across all emojis
            for (const emo of Object.keys(current.emoji)) {
              const userCount = current.emoji[emo].users[userId] || 0;
              if (userCount > 0) {
                current.emoji[emo].total -= userCount;
                current.total -= userCount;
                delete current.emoji[emo].users[userId];
                if (current.emoji[emo].total <= 0) delete current.emoji[emo];
              }
            }
            if (current.lastByUser) delete current.lastByUser[userId];
          }
          if (icon) {
            if (!current.emoji[icon]) current.emoji[icon] = { total: 0, users: {} };
            current.emoji[icon].total++;
            current.emoji[icon].users[userId] = mode === 'set' ? 1 : (current.emoji[icon].users[userId] || 0) + 1;
            current.total++;
            current.lastReact = icon;
            current.lastByUser = { ...(current.lastByUser || {}), [userId]: icon };
          }

          return { ...m, reactions: { ...current } };
        });
        changed = true;
        break;
      }
      return changed ? { messages: updatedMessages } : state;
    });
  },

  replaceMessageReactions: (zaloId, threadId, msgId, reactions) => {
    const msgIdStr = String(msgId);
    set((state) => {
      const updatedMessages = { ...state.messages };
      let changed = false;
      for (const key of getMessageCacheKeysForThread(updatedMessages, zaloId, threadId)) {
        const messages = updatedMessages[key] || [];
        if (!messages.some(message => String(message.msg_id) === msgIdStr)) continue;
        updatedMessages[key] = messages.map(message =>
          String(message.msg_id) === msgIdStr ? { ...message, reactions } : message
        );
        changed = true;
      }
      return changed ? { messages: updatedMessages } : state;
    });
  },

  updateMessageEdit: (zaloId, threadId, msgId, newText, editCount, timestampMs, opts) => {
    set((state) => {
      const updatedMessages = { ...state.messages };
      const msgIdStr = String(msgId);
      // threadId=0 ("0") is invalid - search all threads by msgId
      const keysToCheck = threadId && threadId !== '0'
        ? getMessageCacheKeysForThread(updatedMessages, zaloId, threadId)
        : Object.keys(updatedMessages).filter(k => k.startsWith(zaloId + '_'));

      let foundThreadKey = '';
      for (const key of keysToCheck) {
        const list = updatedMessages[key];
        if (!list) continue;
        const idx = list.findIndex(m =>
          String(m.msg_id) === msgIdStr || String(m.cli_msg_id || '') === msgIdStr
        );
        if (idx !== -1) {
          const updated = [...list];
          const current = updated[idx];

          // Skip if content hasn't actually changed (prevents false "edited" marks)
          if (current.content === newText) return state;

          if (opts?.silent) {
            updated[idx] = { ...current, content: newText };
            updatedMessages[key] = updated;
            foundThreadKey = key;
            break;
          }

          // Preserve old content in edit_history
          let historyArr: Array<{ oldBody: string; editedAt: number; editCount: number }> = [];
          if (current.edit_history) {
            try { historyArr = JSON.parse(current.edit_history); } catch { historyArr = []; }
          }
          // Only push if content actually changed
          if (current.content) {
            historyArr.push({
              oldBody: current.content,
              editedAt: timestampMs,
              editCount: editCount,
            });
          }

          updated[idx] = {
            ...updated[idx],
            content: newText,
            is_edited: 1,
            edit_history: JSON.stringify(historyArr),
          };
          updatedMessages[key] = updated;
          foundThreadKey = key;
          break;
        }
      }

      const result: any = { messages: updatedMessages };

      // If message was found and this is the last message, update contact preview
      if (foundThreadKey) {
        const actualThreadId = threadId;
        const contacts = state.contacts[zaloId] || [];
        const contactIdx = contacts.findIndex(c => c.contact_id === actualThreadId);
        if (contactIdx >= 0) {
          const updatedContacts = [...contacts];
          const lastMsg = (updatedMessages[foundThreadKey] || [])
            .filter((m: MessageItem) => m.is_recalled !== 1 && m.msg_type !== 'system')
            .sort((a: MessageItem, b: MessageItem) => b.timestamp - a.timestamp);
          if (lastMsg.length > 0 && String(lastMsg[0].msg_id) === msgIdStr) {
            updatedContacts[contactIdx] = {
              ...updatedContacts[contactIdx],
              last_message: newText?.slice(0, 100) || tr('[Đã chỉnh sửa]'),
              last_message_time: opts?.silent ? updatedContacts[contactIdx].last_message_time : (timestampMs || Date.now()),
            };
            result.contacts = { ...state.contacts, [zaloId]: updatedContacts };
          }
        }
      }

      return result;
    });
  },

  updateMessageLocalPath: (zaloId, threadId, msgId, localPaths) => {
    const msgIdStr = String(msgId);
    set((state) => {
      const updatedMessages = { ...state.messages };
      let changed = false;
      for (const { key, linked } of messageUpdateTargets(updatedMessages, zaloId, threadId)) {
        const msgs = updatedMessages[key] || [];
        if (!msgs.some(m => isUpdateTarget(m, msgIdStr, threadId, linked))) continue;
        updatedMessages[key] = msgs.map((m) => {
          if (!isUpdateTarget(m, msgIdStr, threadId, linked)) return m;
          let existing: Record<string, string> = {};
          if (typeof m.local_paths === 'string') {
            try { existing = JSON.parse(m.local_paths || '{}'); } catch {}
          }
          return { ...m, local_paths: JSON.stringify({ ...existing, ...localPaths }) };
        });
        changed = true;
      }
      return changed ? { messages: updatedMessages } : state;
    });
  },

  updateLocalPaths: (zaloId, threadId, msgId, localPaths) => {
    useChatStore.getState().updateMessageLocalPath(zaloId, threadId, msgId, localPaths);
  },

  setMessageMediaExpired: (zaloId, threadId, msgId, expired) => {
    const msgIdStr = String(msgId);
    const flag = expired ? 1 : 0;
    set((state) => {
      const updatedMessages = { ...state.messages };
      let changed = false;
      for (const { key, linked } of messageUpdateTargets(updatedMessages, zaloId, threadId)) {
        const msgs = updatedMessages[key] || [];
        if (!msgs.some(m => isUpdateTarget(m, msgIdStr, threadId, linked) && Number(m.media_expired || 0) !== flag)) continue;
        updatedMessages[key] = msgs.map(m => isUpdateTarget(m, msgIdStr, threadId, linked) ? { ...m, media_expired: flag } : m);
        changed = true;
      }
      return changed ? { messages: updatedMessages } : state;
    });
  },

  setTyping: (zaloId, threadId, userId) => {
    const key = `${zaloId}_${threadId}_${userId}`;
    set((state) => ({ typingUsers: { ...state.typingUsers, [key]: Date.now() } }));
    // Auto-clear after 8s max (an incoming message clears it earlier via clearTypingForThread).
    // Threshold 7.5s (< the timer's 8s): the old 9.5s threshold was never reached → the key was never deleted.
    setTimeout(() => {
      set((state) => {
        // Nothing left to delete → keep the state (returning a new object would make every subscribed screen re-render)
        if (!state.typingUsers[key] || Date.now() - state.typingUsers[key] < 7500) return state;
        const updated = { ...state.typingUsers };
        delete updated[key];
        return { typingUsers: updated };
      });
    }, 8000);
  },

  clearTypingForThread: (zaloId, threadId) => {
    const prefix = `${zaloId}_${threadId}_`;
    set((state) => {
      const updated = { ...state.typingUsers };
      let changed = false;
      for (const key of Object.keys(updated)) {
        if (key.startsWith(prefix)) { delete updated[key]; changed = true; }
      }
      return changed ? { typingUsers: updated } : state;
    });
  },

  applyPeerReceipt: (zaloId, threadId, receipt) => {
    const key = `${zaloId}_${threadId}`;
    set((state) => {
      const next = mergePeerReceipts(state.peerReceipts[key], receipt);
      const prev = state.peerReceipts[key];
      if (prev && prev.deliveredTs === next.deliveredTs && prev.readTs === next.readTs && prev.readMaxId === next.readMaxId) return state;
      return { peerReceipts: { ...state.peerReceipts, [key]: next } };
    });
  },

  setSeen: (zaloId, threadId, seenUids, msgId, isGroup) => {
    const key = `${zaloId}_${threadId}`;
    set((state) => {
      const prev = state.seenInfo[key];
      // Merge UIDs - deduplicate, keep union
      const prevUids = prev?.seenUids || [];
      const merged = Array.from(new Set([...prevUids, ...seenUids]));
      return {
        seenInfo: {
          ...state.seenInfo,
          [key]: { msgId: msgId || prev?.msgId || 'seen', seenUids: merged, isGroup },
        },
      };
    });
  },

  setPresence: (zaloId, userId, status, wasOnline) => {
    const key = `${zaloId}_${userId}`;
    set((state) => ({
      userPresence: {
        ...state.userPresence,
        [key]: {
          status,
          lastSeen: wasOnline || (status === 'online' ? Math.floor(Date.now() / 1000) : state.userPresence[key]?.lastSeen),
          updatedAt: Date.now(),
        },
      },
    }));
  },

  getPresence: (zaloId, userId) => {
    const key = `${zaloId}_${userId}`;
    const entry = get().userPresence[key];
    if (!entry) return null;
    // Online status expires after 5 minutes if not refreshed
    if (entry.status === 'online' && Date.now() - entry.updatedAt > 5 * 60 * 1000) {
      return { status: 'offline', lastSeen: entry.lastSeen };
    }
    return { status: entry.status, lastSeen: entry.lastSeen };
  },

  removeContact: (zaloId, contactId) => {
    set((state) => {
      const existing = state.contacts[zaloId] || [];
      const updated = existing.filter(c => c.contact_id !== contactId);
      // Also clear messages for that thread
      const newMessages = { ...state.messages };
      for (const key of getMessageCacheKeysForThread(newMessages, zaloId, contactId)) {
        delete newMessages[key];
      }
      return { contacts: { ...state.contacts, [zaloId]: updated }, messages: newMessages };
    });
  },

  readingMovedThread: null,

  moveConversation: (zaloId, from, to, opts) => {
    set((state) => {
      const patch: Partial<ChatStore> = {};
      const oldKey = `${zaloId}_${from}`;
      const newKey = `${zaloId}_${to}`;
      const isOpen = state.activeThreadId === from && useAccountStore.getState().activeAccountId === zaloId;
      // sender_id too: in a one-to-one chat the other side is named by the conversation id (main: waSenderMove)
      const retarget = <T extends MessageItem>(msg: T): T => (msg.thread_id === from || msg.sender_id === from
        ? { ...msg, thread_id: msg.thread_id === from ? to : msg.thread_id, sender_id: msg.sender_id === from ? to : msg.sender_id }
        : msg);
      if (opts?.reading) patch.readingMovedThread = newKey;

      const oldListKeys = getMessageCacheKeysForThread(state.messages, zaloId, from);
      if (oldListKeys.length) {
        const messages = { ...state.messages };
        const windows = { ...state.messageWindows };
        for (const key of oldListKeys) {
          const target = newKey + key.slice(oldKey.length);
          const there = messages[target];
          let list = messages[key].map(retarget);
          if (there) {
            const known = new Set(there.map((m) => String(m.msg_id)));
            list = [...there, ...list.filter((m) => !known.has(String(m.msg_id)))].sort(compareMessagesChronologically);
          }
          messages[target] = list;
          delete messages[key];
          // Both cached: the slice the user is looking at decides the window state
          if (!there || isOpen) {
            if (windows[key]) windows[target] = windows[key];
            else delete windows[target];
          }
          delete windows[key];
        }
        patch.messages = messages;
        patch.messageWindows = windows;
      }

      const rows = state.contacts[zaloId] || [];
      const oldRow = rows.find((c) => c.contact_id === from);
      if (oldRow) {
        const newRow = rows.find((c) => c.contact_id === to);
        let next: ContactItem[];
        if (!newRow) {
          next = rows.map((c) => (c === oldRow ? { ...c, contact_id: to } : c));
        } else {
          // Same rules as the SQL merge (main: whatsapp/contacts/waContacts)
          const oldNewer = (oldRow.last_message_time || 0) > (newRow.last_message_time || 0);
          const newest = oldNewer ? oldRow : newRow;
          const merged: ContactItem = {
            ...newRow,
            unread_count: (newRow.unread_count || 0) + (oldRow.unread_count || 0),
            marked_unread: newRow.marked_unread || oldRow.marked_unread,
            has_mention: newRow.has_mention || oldRow.has_mention,
            last_message: newest.last_message,
            last_message_time: newest.last_message_time,
            is_replied: newest.is_replied,
            display_name: newRow.display_name || oldRow.display_name,
            alias: newRow.alias || oldRow.alias,
            avatar_url: newRow.avatar_url || oldRow.avatar_url,
            phone: oldRow.phone || newRow.phone,
          };
          next = rows.filter((c) => c !== oldRow).map((c) => (c === newRow ? merged : c))
            .sort((a, b) => (b.last_message_time || 0) - (a.last_message_time || 0));
        }
        patch.contacts = { ...state.contacts, [zaloId]: next };
      }

      const moveKey = <T>(map: Record<string, T>): Record<string, T> | null => {
        if (!(oldKey in map)) return null;
        const { [oldKey]: value, ...rest } = map;
        return (newKey in rest ? rest : { ...rest, [newKey]: value }) as Record<string, T>;
      };
      const drafts = moveKey(state.drafts);
      if (drafts) patch.drafts = drafts;
      const draftTimestamps = moveKey(state.draftTimestamps);
      if (draftTimestamps) patch.draftTimestamps = draftTimestamps;
      const seenInfo = moveKey(state.seenInfo);
      if (seenInfo) patch.seenInfo = seenInfo;
      const peerReceipts = moveKey(state.peerReceipts);
      if (peerReceipts) patch.peerReceipts = peerReceipts;

      const typingKeys = Object.keys(state.typingUsers).filter((key) => key.startsWith(`${oldKey}_`));
      if (typingKeys.length) {
        const typingUsers = { ...state.typingUsers };
        for (const key of typingKeys) {
          typingUsers[newKey + key.slice(oldKey.length)] = typingUsers[key];
          delete typingUsers[key];
        }
        patch.typingUsers = typingUsers;
      }

      const ofThisAccount = (msg: MessageItem | null) => !!msg && msg.owner_zalo_id === zaloId && msg.thread_id === from;
      if (ofThisAccount(state.replyTo)) patch.replyTo = retarget(state.replyTo!);
      if (ofThisAccount(state.editingMsg)) patch.editingMsg = retarget(state.editingMsg!);
      if (state.perAccountThread[zaloId]?.threadId === from) {
        patch.perAccountThread = { ...state.perAccountThread, [zaloId]: { ...state.perAccountThread[zaloId]!, threadId: to } };
      }
      // Not setActiveThread: this is not somebody opening a conversation
      if (isOpen) patch.activeThreadId = to;
      return Object.keys(patch).length ? patch : state;
    });
  },

  // ── Optimistic message actions ───────────────────────────────────────────

  updateMessageStatus: (zaloId, rawThreadId, tempId, status, extra) => {
    const threadId = resolveMovedThread(zaloId, rawThreadId);
    set((state) => {
      const updatedMessages = { ...state.messages };
      let changed = false;
      for (const key of getMessageCacheKeysForThread(updatedMessages, zaloId, threadId)) {
        const msgs = updatedMessages[key];
        if (!msgs) continue;
        const idx = msgs.findIndex(m => m.msg_id === tempId);
        if (idx < 0) continue;
        const updated = [...msgs];
        updated[idx] = { ...updated[idx], send_status: status, ...extra };
        updatedMessages[key] = updated;
        changed = true;
        break;
      }
      return changed ? { messages: updatedMessages } : state;
    });
  },

  findPendingByRealMsgId: (zaloId, rawThreadId, realMsgId) => {
    const threadId = resolveMovedThread(zaloId, rawThreadId);
    const allMessages = get().messages;
    for (const key of getMessageCacheKeysForThread(allMessages, zaloId, threadId)) {
      const pending = (allMessages[key] || []).find(m =>
        m.msg_id.startsWith('temp_') &&
        m.is_sent === 1 &&
        m.real_msg_id === realMsgId
      );
      if (pending) return pending;
    }
    return undefined;
  },
}));
