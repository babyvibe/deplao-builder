/**
 * The app-wide toast (showNotification: "Đã sao chép", errors…). Subscribes to the notification itself: when the app root read
 * it, every toast (and its auto-hide) re-rendered the whole app (conversation list, chat window, composer…).
 * Layer `z-[10000]`: above every kit layer (Dialog, Popover… `z-[9999]`), so a toast fired while a dialog is open is not
 * hidden under its backdrop. The lock screen replaces the whole app tree, so the two never show together.
 */
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '@/store/app/appStore';
import { AlertIcon, CheckIcon, CloseIcon, InfoIcon } from '@/components/common/icons';
import { tr } from '../../../../shared/i18n';

export default function GlobalNotificationToast() {
  const { notification, hideNotification, theme } = useAppStore(useShallow(s => ({
    notification: s.notification, hideNotification: s.hideNotification, theme: s.theme,
  })));
  if (!notification) return null;
  return (
    <div
      onClick={hideNotification}
      className={`fixed top-6 right-6 z-[10000] max-w-sm w-[calc(100vw-3rem)] cursor-pointer
        flex items-start gap-3 pl-4 pr-3 py-3.5 rounded-2xl shadow-2xl transition-[color,background-color,border-color,box-shadow]
        ${theme === 'light'
          ? 'bg-popover border border-gray-200 shadow-gray-300/50'
          : 'bg-background border border-border/70 shadow-black/60'
        }`}
      style={{
        borderLeftWidth: '0.25rem',
        borderLeftStyle: 'solid',
        borderLeftColor:
          notification.type === 'success' ? '#22c55e'
          : notification.type === 'error'   ? '#ef4444'
          : notification.type === 'warning' ? '#f59e0b'
          : '#3b82f6',
      }}
    >
      {/* Icon badge */}
      <div className={`flex-shrink-0 w-7 h-7 rounded-full flex items-center justify-center mt-0.5
        ${notification.type === 'success' ? 'bg-green-500/15 text-green-500'
        : notification.type === 'error'   ? 'bg-red-500/15 text-red-500'
        : notification.type === 'warning' ? 'bg-amber-500/15 text-amber-500'
        : 'bg-blue-500/15 text-blue-500'}`}>
        {notification.type === 'success' ? <CheckIcon className="size-4" />
        : notification.type === 'error'   ? <CloseIcon className="size-4" />
        : notification.type === 'warning' ? <AlertIcon className="size-4" />
        : <InfoIcon className="size-4" />}
      </div>

      {/* Text */}
      <div className="flex-1 min-w-0 pt-0.5">
        <p className={`text-10 font-semibold uppercase tracking-widest mb-0.5
          ${notification.type === 'success' ? 'text-green-500'
          : notification.type === 'error'   ? 'text-red-500'
          : notification.type === 'warning' ? 'text-amber-500'
          : 'text-blue-500'}`}>
          {notification.type === 'success' ? tr('Thành công')
          : notification.type === 'error'   ? tr('Lỗi')
          : notification.type === 'warning' ? tr('Cảnh báo')
          : tr('Thông báo')}
        </p>
        <p className={`text-sm leading-snug font-medium break-words
          ${theme === 'light' ? 'text-gray-800' : 'text-foreground'}`}>
          {notification.message}
        </p>
      </div>

      {/* Close */}
      <button
        onClick={(e) => { e.stopPropagation(); hideNotification(); }}
        className={`flex-shrink-0 mt-0.5 w-6 h-6 flex items-center justify-center rounded-full transition-colors
          ${theme === 'light'
            ? 'text-muted-foreground hover:text-muted-foreground hover:bg-gray-100'
            : 'text-muted-foreground hover:text-foreground/80 hover:bg-muted/60'} press-sm`}>
        <svg width="0.5625rem" height="0.5625rem" viewBox="0 0 10 10" fill="currentColor">
          <path d="M6.06 5l2.47-2.47A.75.75 0 007.47 1.47L5 3.94 2.53 1.47A.75.75 0 001.47 2.53L3.94 5 1.47 7.47a.75.75 0 001.06 1.06L5 6.06l2.47 2.47a.75.75 0 001.06-1.06L6.06 5z"/>
        </svg>
      </button>
    </div>
  );
}
