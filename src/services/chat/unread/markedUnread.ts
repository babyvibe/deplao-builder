/**
 * "Chưa đọc" mark kept in the DB (contacts.marked_unread, DatabaseService.setMarkedUnread): the conversation menu "Đánh dấu chưa
 * đọc" on every channel, the public API (markConversationUnread) and AI replies.
 *
 * An AI reply (a workflow with "AI tạo nội dung", a plugin answering for the owner) is sent from the account itself, so the
 * platform and Deplao count the conversation as read and the owner never sees that something was answered. With Cài đặt →
 * Hội thoại → "AI trả lời xong thì để chưa đọc" (on by default) such a conversation is marked unread instead. Reading it in
 * Deplao (opening it, "Đánh dấu đã đọc", the API read call) removes the mark; reads on other devices and own messages do not.
 */
import DatabaseService from '../../database/DatabaseService';
import EventBroadcaster from '../../event/EventBroadcaster';
import Logger from '../../../utils/Logger';

export const AI_REPLY_MARKS_UNREAD_KEY = 'chat_ai_reply_marks_unread';

/** manual = the user / an API caller asked for it; ai_reply = an AI answered in the conversation (follows the setting). */
export type MarkUnreadReason = 'manual' | 'ai_reply';

export interface MarkUnreadResult {
  marked: boolean;
  /** Unread count after marking (at least 1). */
  unread?: number;
  /** setting_off: AI reply while the setting is off; not_found: the conversation is not in the DB. */
  skipped?: 'setting_off' | 'not_found';
}

export function aiReplyMarksUnread(): boolean {
  try {
    return DatabaseService.getInstance().getSetting(AI_REPLY_MARKS_UNREAD_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setAiReplyMarksUnread(on: boolean): void {
  DatabaseService.getInstance().setSetting(AI_REPLY_MARKS_UNREAD_KEY, on ? '1' : '0');
}

/** Marks the conversation unread and tells every window (Boss UI, employees through the relay). */
export function markConversationUnread(accountId: string, threadId: string, reason: MarkUnreadReason = 'manual'): MarkUnreadResult {
  const owner = String(accountId || '').trim();
  const thread = String(threadId || '').trim();
  if (!owner || !thread) return { marked: false, skipped: 'not_found' };
  if (reason === 'ai_reply' && !aiReplyMarksUnread()) return { marked: false, skipped: 'setting_off' };
  const res = DatabaseService.getInstance().setMarkedUnread(owner, thread);
  if (!res) return { marked: false, skipped: 'not_found' };
  EventBroadcaster.emit('db:unreadChanged', {
    zaloId: res.ownerId, contactId: thread, unread: res.unread, markedUnread: 1, source: 'marked_unread', reason,
  });
  if (reason === 'ai_reply') Logger.info(`[markedUnread] AI reply → unread: account=${res.ownerId} thread=${thread}`);
  return { marked: true, unread: res.unread };
}
