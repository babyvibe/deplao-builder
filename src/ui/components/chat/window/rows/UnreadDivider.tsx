/**
 * "Tin nhắn chưa đọc" bar above the first unread message: the conversation opened there (like Telegram) and the list is placed with
 * it under the top (useMessageListState.positionUnreadDivider finds it by data-unread-divider). Full width of the list, not part of
 * the copied text.
 */
import { tr } from '../../../../../shared/i18n';

export function UnreadDivider() {
  return (
    <div data-unread-divider="" className="self-stretch -mx-4 my-2 select-none bg-primary/10 py-1 text-center text-xs font-medium text-primary">
      {tr('Tin nhắn chưa đọc')}
    </div>
  );
}
