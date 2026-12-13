/**
 * Instagram message request (contacts.fb_request = 1 on an Instagram chat): the chat is in Instagram's "Tin nhắn chờ" and in
 * Deplao's "Khác". Accept moves it to the main inbox (both sides); Delete removes it from Instagram and Deplao; Block blocks the
 * person and removes the request.
 */
import React from 'react';
import { Button } from '@/components/ui';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore } from '@/store/chat/chatStore';
import DataAccessor from '@/lib/data/DataAccessor';
import { showConfirm } from '@/components/common/ConfirmDialog';
import { tr } from '../../../../shared/i18n';
import { acceptIgRequest, blockIgUser, deleteIgChat } from './igChatState';

type Busy = 'accept' | 'delete' | 'block' | null;

export default function IgRequestBar({ accountId, threadId, isGroup, onDone }: {
  accountId: string;
  threadId: string;
  isGroup?: boolean;
  onDone?: () => void;
}) {
  const [busy, setBusy] = React.useState<Busy>(null);
  const showNotification = useAppStore(s => s.showNotification);

  const dropConversation = async () => {
    await DataAccessor.deleteConversation({ zaloId: accountId, contactId: threadId });
    const chat = useChatStore.getState();
    chat.removeContact(accountId, threadId);
    useAppStore.getState().removeFromOthers(accountId, threadId);
    if (chat.activeThreadId === threadId) chat.setActiveThread(null);
  };

  const accept = async () => {
    setBusy('accept');
    try {
      const error = await acceptIgRequest(accountId, threadId);
      if (error) {
        showNotification(tr('Không chấp nhận được tin nhắn chờ: {{v1}}', { v1: error }), 'error');
        return;
      }
      useChatStore.getState().updateContact(accountId, { contact_id: threadId, fb_request: 0, is_in_others: 0 } as any);
      useAppStore.getState().removeFromOthers(accountId, threadId);
      showNotification(tr('Đã chấp nhận, cuộc trò chuyện đã vào hộp thư chính'), 'success');
      onDone?.();
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    const ok = await showConfirm({
      title: tr('Xóa tin nhắn chờ này?'),
      message: tr('Cuộc trò chuyện sẽ bị xóa khỏi Instagram và Deplao. Người gửi không nhận được thông báo.'),
      confirmText: tr('Xóa'),
      variant: 'danger',
    });
    if (!ok) return;
    setBusy('delete');
    try {
      const error = await deleteIgChat(accountId, threadId);
      if (error) {
        showNotification(tr('Không xóa được cuộc trò chuyện trên Instagram: {{v1}}', { v1: error }), 'error');
        return;
      }
      await dropConversation();
      showNotification(tr('Đã xóa tin nhắn chờ'), 'success');
      onDone?.();
    } finally {
      setBusy(null);
    }
  };

  const block = async () => {
    const ok = await showConfirm({
      title: tr('Chặn người này?'),
      message: tr('Họ không nhắn tin được cho tài khoản này nữa. Cuộc trò chuyện sẽ bị xóa khỏi Instagram và Deplao.'),
      confirmText: tr('Chặn'),
      variant: 'danger',
    });
    if (!ok) return;
    setBusy('block');
    try {
      const blockError = await blockIgUser(accountId, threadId, true);
      if (blockError) {
        showNotification(tr('Không chặn được: {{v1}}', { v1: blockError }), 'error');
        return;
      }
      // The block is done; clearing the request is best effort (Instagram may have removed it already)
      const deleteError = await deleteIgChat(accountId, threadId, { markSpam: true });
      if (deleteError) showNotification(tr('Đã chặn, nhưng chưa xóa được tin nhắn chờ: {{v1}}', { v1: deleteError }), 'warning');
      await dropConversation();
      showNotification(tr('Đã chặn'), 'success');
      onDone?.();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 bg-card/80 border-b border-border/60 flex-shrink-0" data-ig-request="1">
      <div className="size-7 rounded-full bg-pink-500/20 flex items-center justify-center flex-shrink-0">
        <svg className="size-3.5 text-pink-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" />
        </svg>
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm text-foreground/80">{isGroup ? tr('Lời mời vào nhóm trên Instagram') : tr('Tin nhắn chờ trên Instagram')}</p>
        <p className="text-xs text-muted-foreground truncate">{tr('Chấp nhận để đưa vào hộp thư chính, người gửi sẽ thấy bạn đã xem tin')}</p>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <Button variant="secondary" size="sm" onClick={remove} disabled={!!busy} loading={busy === 'delete'}>{tr('Xóa')}</Button>
        <Button variant="destructive" size="sm" onClick={block} disabled={!!busy} loading={busy === 'block'}>{tr('Chặn')}</Button>
        <Button size="sm" onClick={accept} disabled={!!busy} loading={busy === 'accept'}>{tr('Chấp nhận')}</Button>
      </div>
    </div>
  );
}
