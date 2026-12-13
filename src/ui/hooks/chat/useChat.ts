import { useCallback } from 'react';
import { getMessageCacheKey, useChatStore, MessageItem, ContactItem } from '@/store/chat/chatStore';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { useAppStore } from '@/store/app/appStore';
import ipc, { buildZaloAuth } from '../../lib/ipc';
import * as channelIpc from '../../lib/channels/channelIpc';
import { sendSeenForThread } from '@/lib/chat/read/sendSeenHelper';
import { CHANNEL, isZalo } from '@/lib/channels/channelHelper';
import DataAccessor from '../../lib/data/DataAccessor';
import { tr } from '../../../shared/i18n';

/**
 * Hook that manages chat state: load messages and contacts, send messages
 */
export function useChat() {
  const {
    contacts,
    messages,
    activeThreadId,
    activeThreadType,
    activeTopicId,
    setContacts,
    setMessages,
    addMessage,
    prependMessages,
    updateContact,
    setActiveThread,
    incrementUnread,
    clearUnread,
  } = useChatStore();

  const { activeAccountId, getActiveAccount } = useAccountStore();
  const { showNotification } = useAppStore();

  const getAuth = useCallback(() => {
    const acc = getActiveAccount();
    if (!acc) return null;
    return buildZaloAuth(acc);
  }, [getActiveAccount]);

  /** Load the conversation list from the DB (or REST for employee mode) */
  const loadContacts = useCallback(
    async (zaloId: string) => {
      try {
        const result = await DataAccessor.getConversations(zaloId, 500, 0);
        if (result?.items) {
          setContacts(zaloId, result.items);
        }
      } catch {}
    },
    [setContacts]
  );

  /** Select a thread to view, load its messages from the DB (or REST for employee mode) */
  const selectThread = useCallback(
    async (contactId: string, threadType: number) => {
      if (!activeAccountId) return;
      useChatStore.getState().setMessagesLoading(true);
      setActiveThread(contactId, threadType);
      clearUnread(activeAccountId, contactId);

      // Determine channel from contact data
      const currentContacts = useChatStore.getState().contacts[activeAccountId] || [];
      const contact = currentContacts.find(c => c.contact_id === contactId);
      const channel = (contact?.channel || CHANNEL.ZALO) as string;

      // Mark as read in DB
      await DataAccessor.markAsRead({ zaloId: activeAccountId, contactId });
      // Mark as read: route through channelIpc facade
      channelIpc.markAsRead((channel as any) || CHANNEL.ZALO, { accountId: activeAccountId, threadId: contactId }).catch(() => {});
      // Also send seen event for Zalo (backward compat)
      if (isZalo(channel)) {
        sendSeenForThread(activeAccountId, contactId, threadType);
      }

      // Load messages from DB (or REST)
      try {
        const isEmp = useEmployeeStore.getState().mode === 'employee';
        console.log(`[useChat] selectThread → contact=${contactId} type=${threadType} employee=${isEmp}`);
        useChatStore.getState().setMessagesLoading(true);
        const result = await DataAccessor.getMessages({
          zaloId: activeAccountId,
          threadId: contactId,
          limit: 50,
        });
        useChatStore.getState().setMessagesLoading(false);
        const msgs = result?.items || result?.messages || [];
        console.log(`[useChat] getMessages result: items=${result?.items?.length ?? 0} messages=${result?.messages?.length ?? 0} isArray=${Array.isArray(result)} keys=${result ? Object.keys(result).join(',') : 'null'}`);
        if (msgs.length > 0) {
          console.log(`[useChat] ✅ Setting ${msgs.length} messages, first=${msgs[0]?.msg_id || msgs[0]?.id || '?'}`);
          setMessages(activeAccountId, contactId, [...msgs].reverse());
        } else {
          console.warn(`[useChat] ⚠️ No messages returned, contactId=${contactId} employee=${isEmp}`);
        }
      } catch (err) {
        console.error(`[useChat] ❌ selectThread error:`, err);
        useChatStore.getState().setMessagesLoading(false);
      }
    },
    [activeAccountId, setActiveThread, clearUnread, setMessages]
  );

  /** Load older messages (pagination) */
  const loadMoreMessages = useCallback(
    async (threadId: string, currentCount: number) => {
      if (!activeAccountId) return false;
      try {
        const result = await DataAccessor.getMessages({
          zaloId: activeAccountId,
          threadId,
          limit: 30,
          offset: currentCount,
          before: undefined, // temporarily uses offset-based paging
        });
        // Fallback: if REST returns no items, try IPC
        const msgs = result?.items || result?.messages || [];
        if (msgs.length > 0) {
          prependMessages(activeAccountId, threadId, [...msgs].reverse());
          return true;
        }
        return false;
      } catch {
        return false;
      }
    },
    [activeAccountId, prependMessages]
  );

  /** Send a text message */
  const sendMessage = useCallback(
    async (text: string): Promise<boolean> => {
      const auth = getAuth();
      if (!auth || !activeThreadId || !activeAccountId) return false;

      const tempMsg: MessageItem = {
        msg_id: `temp_${Date.now()}`,
        owner_zalo_id: activeAccountId,
        thread_id: activeThreadId,
        thread_type: activeThreadType,
        sender_id: activeAccountId,
        content: text,
        msg_type: 'text',
        timestamp: Date.now(),
        is_sent: 1,
        status: 'sending',
      };
      addMessage(activeAccountId, activeThreadId, tempMsg);

      try {
        const sendChannel = (useChatStore.getState().contacts[activeAccountId]?.find(c => c.contact_id === activeThreadId)?.channel
          || useAccountStore.getState().accounts.find(a => a.zalo_id === activeAccountId)?.channel || CHANNEL.ZALO) as any;
        if (!isZalo(sendChannel)) {
          // Other channels send through their adapter, never the Zalo API
          const res: any = await channelIpc.sendMessage(sendChannel, { accountId: activeAccountId, threadId: activeThreadId, body: text, threadType: activeThreadType });
          return res?.success !== false;
        }
        await ipc.zalo?.sendMessage({
          auth,
          threadId: activeThreadId,
          type: activeThreadType,
          message: text,
        });
        return true;
      } catch (err: any) {
        showNotification(tr('Gửi tin nhắn thất bại: {{message}}', { message: err.message }), 'error');
        return false;
      }
    },
    [getAuth, activeThreadId, activeThreadType, activeAccountId, addMessage, showNotification]
  );

  /** Get the messages of the current thread */
  const currentMessages = (): MessageItem[] => {
    if (!activeAccountId || !activeThreadId) return [];
    return messages[getMessageCacheKey(activeAccountId, activeThreadId, activeTopicId)] || [];
  };

  /** Get the contacts of the current account */
  const currentContacts = (): ContactItem[] => {
    if (!activeAccountId) return [];
    return contacts[activeAccountId] || [];
  };

  return {
    contacts,
    messages,
    activeThreadId,
    activeThreadType,
    currentMessages,
    currentContacts,
    loadContacts,
    selectThread,
    loadMoreMessages,
    sendMessage,
    addMessage,
    updateContact,
    incrementUnread,
    clearUnread,
  };
}
