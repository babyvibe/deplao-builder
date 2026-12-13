/**
 * Card under the top bar's "Tải tin nhắn cũ" button (Zalo: sync from the phone) after a Zalo account was offline: Zalo does not send again what
 * arrived meanwhile, so it names the stretch and opens the sync for it (MobileSyncButton, services/zalo/zaloOfflineGaps). Pointing at
 * the button also shows where to sync next time.
 */
import React from 'react';
import type { ZaloOfflineGap } from '../../../../shared/zalo/zaloOfflineGap';
import { offlineWindow } from '@/lib/zalo/offlineReminder';
import { trx } from '@/lib/i18n/trx';
import { tr } from '../../../../shared/i18n';

export default function ZaloOfflineReminderCard({ name, gap, onSync, onLater }: {
  /** Account name (several Zalo accounts: which one missed messages). */
  name: string;
  gap: ZaloOfflineGap;
  onSync: () => void;
  onLater: () => void;
}) {
  const { from, to } = offlineWindow(gap);
  return (
    <div
      role="alert"
      className="absolute right-0 top-full mt-2 w-72 z-[9980] rounded-xl border border-red-500/30 bg-card shadow-2xl p-3.5 cursor-default"
    >
      {/* Arrow towards the button */}
      <span className="absolute -top-[0.4375rem] right-3 w-3 h-3 rotate-45 bg-card border-l border-t border-red-500/30" />
      <div className="flex items-start gap-2.5">
        <span className="w-7 h-7 rounded-full bg-red-500/15 text-red-400 flex items-center justify-center text-sm font-bold flex-shrink-0">!</span>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-foreground leading-snug">{tr('Có thể đã lỡ tin nhắn Zalo')}</p>
          <p className="text-xs text-muted-foreground mt-1 leading-relaxed break-words">
            {trx('<0>{{name}}</0> offline từ {{from}} đến {{to}}. Đồng bộ từ điện thoại để không bỏ lỡ tin nhắn.', {
              0: <span className="text-foreground font-medium" />, name, from, to,
            })}
          </p>
        </div>
        <button
          type="button"
          onClick={onLater}
          aria-label={tr('Đóng')}
          className="flex-shrink-0 w-6 h-6 -mt-0.5 -mr-1 flex items-center justify-center rounded-full text-muted-foreground hover:text-foreground hover:bg-muted transition-colors press-sm"
        >
          <svg width="0.5625rem" height="0.5625rem" viewBox="0 0 10 10" fill="currentColor">
            <path d="M6.06 5l2.47-2.47A.75.75 0 007.47 1.47L5 3.94 2.53 1.47A.75.75 0 001.47 2.53L3.94 5 1.47 7.47a.75.75 0 001.06 1.06L5 6.06l2.47 2.47a.75.75 0 001.06-1.06L6.06 5z" />
          </svg>
        </button>
      </div>
      <div className="flex justify-end gap-2 mt-3">
        <button
          type="button"
          onClick={onLater}
          className="px-3 py-1.5 rounded-lg text-xs font-medium text-foreground/80 hover:text-foreground hover:bg-muted transition-colors press"
        >
          {tr('Để sau')}
        </button>
        <button
          type="button"
          onClick={onSync}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors press"
        >
          {tr('Đồng bộ ngay')}
        </button>
      </div>
    </div>
  );
}
