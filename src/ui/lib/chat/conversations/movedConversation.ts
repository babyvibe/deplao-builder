/**
 * A conversation moved to a new id (db:conversationDeleted with `mergedInto`, sent by the WhatsApp LID merge): everything
 * the screens keep for it follows, and the chat that is open stays open. Nothing here opens a conversation or marks it read.
 */
import ipc from '@/lib/ipc';
import { useChatStore } from '@/store/chat/chatStore';
import { useAppStore } from '@/store/app/appStore';
import { getReplyDraft, replyDraftKey, saveReplyDraft } from '@/lib/chat/composer/replyDrafts';
import { moveComposerDraft } from '@/lib/chat/composer/composerDrafts';
import { reloadNewestPage } from '@/lib/chat/realtime/messagesSyncedReload';
import { useAccountStore } from '@/store/accounts/accountStore';
import { isRestoredThread, markThreadRestored } from '@/lib/chat/read/restoredThread';
import { noteThreadMoved } from './movedThreadIds';

export function applyConversationMove(accountId: string, from: string, to: string): void {
  if (!accountId || !from || !to || from === to) return;
  const draft = useChatStore.getState().drafts[`${accountId}_${from}`];
  const keptDraft = useChatStore.getState().drafts[`${accountId}_${to}`];
  const restored = isRestoredThread(accountId, from);
  const chat = useChatStore.getState();
  const open = useAccountStore.getState().activeAccountId === accountId ? chat.activeThreadId : null;
  const quick = useAppStore.getState().quickChatThread;
  const inQuick = quick?.zaloId === accountId ? quick.threadId : null;
  // On screen under either id: the new id is read again below
  const shown = [open, inQuick].some((id) => id === from || id === to);

  // Before the stores change: the components that draw the new id must already know it is the old conversation
  noteThreadMoved(accountId, from, to);
  if (restored) markThreadRestored(accountId, to);

  const oldReplyKey = replyDraftKey(accountId, from);
  // The open chat's reply lives in chatStore.replyTo (a saved one may be old); a chat that was left has it in replyDrafts
  const reply = open === from
    ? (chat.replyTo?.thread_id === from && chat.replyTo.owner_zalo_id === accountId ? chat.replyTo : null)
    : getReplyDraft(oldReplyKey);
  if (reply) {
    saveReplyDraft(replyDraftKey(accountId, to), { ...reply, thread_id: to, sender_id: reply.sender_id === from ? to : reply.sender_id });
  }
  saveReplyDraft(oldReplyKey, null);
  moveComposerDraft(accountId, from, to);

  useAppStore.getState().moveThreadSettings(accountId, from, to);
  useChatStore.getState().moveConversation(accountId, from, to, { reading: shown });

  // What main has under the new id and memory does not (a chat still loading, messages of the LID chat)
  if (shown) {
    const key = `${accountId}_${to}`;
    void reloadNewestPage(accountId, to).catch(() => {}).finally(() => {
      if (useChatStore.getState().readingMovedThread === key) useChatStore.setState({ readingMovedThread: null });
    });
  }

  // Drafts are saved on this machine (an employee machine too)
  if (draft !== undefined) {
    if (keptDraft === undefined) ipc?.db?.upsertDraft({ zaloId: accountId, threadId: to, content: draft })?.catch(() => {});
    ipc?.db?.deleteDraft({ zaloId: accountId, threadId: from })?.catch(() => {});
  }
}
