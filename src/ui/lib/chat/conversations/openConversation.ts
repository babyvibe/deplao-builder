/**
 * Opens a conversation from somewhere else (the "Nhắn tin" (Message) button on a user profile, a shared group...) exactly like clicking in the conversation
 * list: switches account if needed, shows the known name / photo, loads the messages on this machine, then the history from Telegram / Facebook when the machine
 * has none, marks as read. Previously these buttons only set the open conversation: someone not yet in the list showed as a number ID (photo "1"),
 * the history was not loaded, and opening from the CRM made the list that appeared reopen the old conversation.
 *
 * The conversation list (ConversationList) registers the full way to open. When on another page (CRM...) the list is not there yet:
 * the right conversation and name show right away, and once the list appears it opens fully.
 */
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore, type ContactItem } from '@/store/chat/chatStore';
import { resolveMovedThread } from './movedThreadIds';
import { COMMENT_CHAT_TYPE } from '../../../../shared/chat/commentChat';
import { isFbpCommentThread } from '../../../../shared/facebookPage/ids';

export interface OpenConversationRequest {
  accountId: string;
  threadId: string;
  threadType: 0 | 1;
  /** Name / photo already known (the profile just viewed): a conversation not yet in the list still shows the right name and photo instead of the number ID. */
  info?: { display_name?: string; avatar_url?: string; channel?: string };
}

type ConversationOpener = (request: OpenConversationRequest) => void;

/** An open request made while the conversation list is not shown is kept for this long, waiting for the list to appear. */
const PENDING_TTL_MS = 5_000;
let opener: ConversationOpener | null = null;
let pending: { request: OpenConversationRequest; at: number } | null = null;

/**
 * Before another account opens without the rail or the account list (Ctrl+Tab): the account being left remembers its open
 * conversation, and the conversation list restores it when that account is opened again. The rail and the account list
 * do the same before they switch.
 */
export function rememberOpenConversation(): void {
  const accountId = useAccountStore.getState().activeAccountId;
  const chat = useChatStore.getState();
  if (accountId && chat.activeThreadId) chat.saveAccountThread(accountId, chat.activeThreadId, chat.activeThreadType);
}

/** ConversationList: the full way to open (handleSelect). A pending request opens right away. */
export function registerConversationOpener(fn: ConversationOpener): () => void {
  opener = fn;
  const waiting = pending;
  pending = null;
  if (waiting && Date.now() - waiting.at < PENDING_TTL_MS) fn(waiting.request);
  return () => {
    if (opener === fn) opener = null;
  };
}

/** The name is only a number ID (the real name is not known yet). */
function hasRealName(contact: ContactItem | undefined): boolean {
  const name = String(contact?.display_name || '');
  return !!contact?.alias || (!!name && name !== contact?.contact_id && !/^\d{8,15}$/.test(name));
}

/** contacts.contact_type of a conversation the list does not have yet. */
export const newContactType = (threadId: string, threadType: number): ContactItem['contact_type'] =>
  (threadType === 1 ? 'group' : isFbpCommentThread(threadId) ? COMMENT_CHAT_TYPE : 'user');

export function openConversation(request: OpenConversationRequest): void {
  const { accountId, threadType } = request;
  if (!accountId || !request.threadId) return;
  // A toast, a search result or a CRM row may still hold the id the conversation had before it moved
  const threadId = resolveMovedThread(accountId, request.threadId);
  const channel = request.info?.channel
    || useAccountStore.getState().accounts.find((account) => account.zalo_id === accountId)?.channel;
  const full: OpenConversationRequest = { ...request, threadId, info: { ...request.info, ...(channel ? { channel } : {}) } };

  const app = useAppStore.getState();
  app.setView('chat');
  app.setMobileShowChat(true);
  if (opener) {
    opener(full);
    return;
  }

  pending = { request: full, at: Date.now() };
  const chat = useChatStore.getState();
  const known = (chat.contacts[accountId] || []).find((contact) => contact.contact_id === threadId);
  chat.updateContact(accountId, {
    contact_id: threadId,
    ...(full.info?.display_name && !hasRealName(known) ? { display_name: full.info.display_name } : {}),
    ...(full.info?.avatar_url && !known?.avatar_url ? { avatar_url: full.info.avatar_url } : {}),
    ...(channel ? { channel: channel as ContactItem['channel'] } : {}),
    ...(known ? {} : { contact_type: newContactType(threadId, threadType), last_message_time: Date.now() }),
  });
  // The list that appears restores the account's remembered conversation: remember this conversation instead of the old one
  chat.saveAccountThread(accountId, threadId, threadType);
  const accounts = useAccountStore.getState();
  if (accounts.activeAccountId !== accountId) accounts.setActiveAccount(accountId);
  chat.setActiveThread(threadId, threadType);
}
