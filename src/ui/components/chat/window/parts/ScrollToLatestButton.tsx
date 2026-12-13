/**
 * Floating button at the bottom corner: scrolls down to the newest message, or "Về tin nhắn mới nhất" (Back to latest message) when viewing old messages (jumps to the message).
 * A slice that does not reach the newest message (opened at the first unread message, scrolled far up) loads the newest page instead of
 * scrolling. The badge counts the conversation's unread messages, like Telegram: it goes down while reading, up when new ones arrive.
 */
import { Spinner } from '@/components/common/PageLoading';
import type { MessageListState } from '../hooks/useMessageListState';
import type { JumpToMessage } from '../hooks/useJumpToMessage';
import { tr } from '../../../../../shared/i18n';

type ScrollToLatestButtonProps = Pick<MessageListState, 'bottomRef' | 'isViewingHistory' | 'loadingLatest'> & Pick<JumpToMessage, 'handleReturnToLatest'> & {
  /** The slice does not reach the newest message: the button loads the newest page */
  detached: boolean;
  /** Unread messages of the conversation (badge on the round button) */
  unreadCount: number;
};

export function ScrollToLatestButton({ bottomRef, handleReturnToLatest, isViewingHistory, loadingLatest, detached, unreadCount }: ScrollToLatestButtonProps) {
  const badge = !isViewingHistory && !loadingLatest && unreadCount > 0 ? (unreadCount > 999 ? '999+' : String(unreadCount)) : '';
  return (
    <div className="absolute bottom-4 right-4 z-30 pointer-events-none">
      <button
        onClick={isViewingHistory || detached ? handleReturnToLatest : () => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }}
        disabled={loadingLatest}
        title={isViewingHistory ? tr('Về tin nhắn mới nhất') : tr('Cuộn xuống tin mới nhất')}
        aria-label={isViewingHistory ? tr('Về tin nhắn mới nhất') : tr('Cuộn xuống tin mới nhất')}
        className={`pointer-events-auto relative flex items-center justify-center rounded-full transition-[color,background-color,box-shadow,transform] duration-150 active:scale-95 disabled:opacity-60 ${
          isViewingHistory
            ? 'h-9 gap-1.5 pl-3 pr-3.5 bg-primary hover:bg-primary-hover text-primary-foreground text-13 font-medium shadow-[0_6px_16px_-4px_rgba(31,107,242,0.55),0_1px_3px_rgba(15,31,61,0.15)] dark:shadow-[0_6px_18px_-4px_rgba(0,0,0,0.65),0_1px_3px_rgba(0,0,0,0.5)]'
            : 'w-10 h-10 bg-card dark:bg-muted text-muted-foreground border border-border hover:text-primary hover:-translate-y-px shadow-[0_6px_16px_-6px_rgba(15,31,61,0.28),0_1px_3px_rgba(15,31,61,0.10)] hover:shadow-[0_10px_22px_-8px_rgba(15,31,61,0.32),0_2px_4px_rgba(15,31,61,0.10)] dark:shadow-[0_6px_18px_-6px_rgba(0,0,0,0.7),0_1px_3px_rgba(0,0,0,0.45)] dark:hover:shadow-[0_10px_24px_-8px_rgba(0,0,0,0.75),0_2px_4px_rgba(0,0,0,0.45)]'
        }`}
      >
        {loadingLatest ? (
          <Spinner size={4} />
        ) : isViewingHistory ? (
          <>
            <svg width="0.9375rem" height="0.9375rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="4" x2="12" y2="18"/>
              <polyline points="6 12 12 18 18 12"/>
            </svg>
            <span>{tr('Về tin nhắn mới nhất')}</span>
          </>
        ) : (
          <svg width="1.125rem" height="1.125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="6 9.5 12 15.5 18 9.5"/>
          </svg>
        )}
        {badge && (
          <span className="absolute -top-2 left-1/2 -translate-x-1/2 min-w-5 h-5 px-1.5 rounded-full bg-primary text-primary-foreground text-11 font-semibold leading-5 text-center tabular-nums">
            {badge}
          </span>
        )}
      </button>
    </div>
  );
}
