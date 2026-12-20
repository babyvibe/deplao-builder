import React from 'react';
import { useOverlayMotion } from '@/components/ui/dialog';
import { useChatStore } from '@/store/chat/chatStore';
import { useAppStore } from '@/store/app/appStore';
import { getAdapter } from '@/lib/channels/adapters/registry';
import PeerInitials from '../avatars/PeerInitials';
import { tr, appLocale } from '../../../../shared/i18n';
import { trx } from '@/lib/i18n/trx';
import { rem, scalePx } from '@/lib/app/uiScale';

interface TelegramUserProfilePopupProps {
  userId: string;
  anchorX: number;
  anchorY: number;
  contacts: any[];
  activeAccountId: string;
  activeThreadId: string | null;
  onClose: () => void;
}

/** Telegram-only profile surface, populated from MTProto on demand. */
export function TelegramUserProfilePopup({
  userId, anchorX, anchorY, contacts, activeAccountId, activeThreadId, onClose,
}: TelegramUserProfilePopupProps) {
  const showNotification = useAppStore((state) => state.showNotification);
  // Only redraw when this person's status changes (not on every store change)
  useChatStore((state) => state.userPresence[`${activeAccountId}_${userId}`]);
  const overlayRef = React.useRef<HTMLDivElement>(null);
  const motionRef = useOverlayMotion('popover', overlayRef);
  const contact = contacts.find(contactItem => String(contactItem.contact_id) === String(userId));
  const [profile, setProfile] = React.useState<any>(null);
  const [loading, setLoading] = React.useState(true);
  const displayName = contact?.alias || profile?.displayName || contact?.display_name || userId;
  const avatarUrl = profile?.avatarUrl || contact?.avatar_url || '';
  const phone = profile?.phone || contact?.phone || '';
  const isMe = String(userId) === String(activeAccountId);
  const width = 320;
  // width/margins are px at the 16 px root; the clamp math uses the current root size (scalePx).
  const left = Math.max(scalePx(8), Math.min(anchorX + scalePx(12), window.innerWidth - scalePx(width) - scalePx(8)));
  const top = Math.max(scalePx(8), Math.min(anchorY - scalePx(60), window.innerHeight - scalePx(500)));
  const username = profile?.username ? `@${profile.username}` : '';
  const bio = profile?.bio || '';
  const presence = useChatStore.getState().getPresence(activeAccountId, userId);
  const presenceOnline = presence?.status === 'online';
  const presenceText = presenceOnline ? tr('Trực tuyến')
    : presence?.status === 'offline' && presence?.lastSeen
      ? tr('Hoạt động {{v1}}', { v1: new Date(presence.lastSeen * 1000).toLocaleString(appLocale()) })
    : presence?.status === 'recently' ? tr('Hoạt động gần đây')
    : presence?.status === 'last_week' ? tr('Hoạt động tuần trước')
    : presence?.status === 'last_month' ? tr('Hoạt động tháng trước')
    : '';
  const flags = [
    profile?.isVerified ? tr('Đã xác minh') : '',
    profile?.isPremium ? 'Premium' : '',
    profile?.isBot ? 'Bot' : '',
    profile?.isMutualContact ? tr('Liên hệ hai chiều') : '',
  ].filter(Boolean);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const res = await (getAdapter('telegram_user') as any).getUserProfile({
          accountId: activeAccountId, userId, threadId: activeThreadId || undefined,
        });
        if (!cancelled && res?.success) setProfile(res.profile || null);
      } catch {
        // Local contact data remains a useful fallback while offline.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [activeAccountId, activeThreadId, userId]);

  const copyUserName = async () => {
    try {
      await navigator.clipboard.writeText(String(username));
      showNotification(tr('Đã sao chép'), 'success');
    } catch {
      showNotification(tr('Không thể sao chép'), 'error');
    }
  };

  return (
    <div ref={motionRef} className="fixed inset-0 z-[200]" onClick={(event) => {
      if (event.target === overlayRef.current) onClose();
    }}>
      <div
        data-overlay-panel
        style={{ position: 'absolute', left, top, width: rem(width) }}
        className="overflow-hidden rounded-2xl border border-sky-500/20 bg-popover shadow-2xl"
        onClick={event => event.stopPropagation()}
      >
        <div className="h-16 bg-gradient-to-br from-sky-600 to-blue-800" />
        <button onClick={onClose} className="absolute right-2 top-2 rounded-full bg-black/35 p-1.5 text-white-important hover:bg-black/55 press-sm" title={tr('Đóng')}>
          <svg width="0.8125rem" height="0.8125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
        <div className="relative px-4 pb-4">
          <div className="absolute -top-9 left-4">
            {avatarUrl ? (
              <img src={avatarUrl} alt={displayName} className="h-[4.5rem] w-[4.5rem] rounded-full border-4 border-border object-cover" />
            ) : (
              <PeerInitials id={userId} name={displayName} fallback="T" className="h-[4.5rem] w-[4.5rem] border-4 border-border text-2xl" />
            )}
          </div>
          <div className="min-w-0 pl-20 pt-2">
            <p className="truncate text-base font-semibold text-foreground">{displayName}</p>
            {presenceText && (
              <p className="mt-0.5 flex items-center gap-1.5 text-11 text-muted-foreground">
                <span aria-hidden="true" className={`h-1.5 w-1.5 flex-shrink-0 rounded-full ${presenceOnline ? 'bg-green-500' : 'bg-muted-foreground/50'}`} />
                {presenceText}
              </p>
            )}
          </div>

          <div className="mt-5 overflow-hidden rounded-xl border border-border/70 text-sm">
            <div className="flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-11 text-muted-foreground">{tr('Username')}</p>
                <p className="truncate font-mono text-xs text-foreground">{username}</p>
              </div>
              <button onClick={copyUserName} className="rounded-lg bg-muted px-2 py-1 text-xs text-foreground hover:bg-accent press">{tr('Sao chép')}</button>
            </div>
            <div className="flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-11 text-muted-foreground">{tr('Telegram ID')}</p>
                <p className="truncate font-mono text-xs text-foreground">{userId}</p>
              </div>
            </div>
            {phone && (
              <div className="border-t border-border/70 px-3 py-2.5">
                <p className="text-11 text-muted-foreground">{tr('Số điện thoại')}</p>
                <p className="text-sm text-foreground">{phone}</p>
              </div>
            )}
            {bio && (
              <div className="border-t border-border/70 px-3 py-2.5">
                <p className="text-11 text-muted-foreground">{tr('Giới thiệu')}</p>
                <p className="mt-0.5 whitespace-pre-wrap text-sm text-foreground">{bio}</p>
              </div>
            )}
            {profile?.commonChatsCount > 0 && (
              <div className="border-t border-border/70 px-3 py-2.5 text-sm text-foreground">
                {trx('{{commonChatsCount}} nhóm chung', { commonChatsCount: profile.commonChatsCount })}
              </div>
            )}
            {flags.length > 0 && (
              <div className="flex flex-wrap gap-1 border-t border-border/70 px-3 py-2.5">
                {flags.map((flag: string) => <span key={flag} className="rounded-full bg-sky-500/15 px-2 py-0.5 text-11">{flag}</span>)}
              </div>
            )}
          </div>
          {loading && <p className="mt-2 text-center text-11 text-subtle-foreground">{tr('Đang tải hồ sơ Telegram…')}</p>}

          {!isMe && (
            <button
              onClick={() => {
                // Message right away in the quick message popup (without leaving the post / conversation being viewed); the popup has a button to open
                // the full conversation
                useAppStore.getState().openQuickChat({
                  zaloId: activeAccountId,
                  target: { userId, displayName, avatarUrl: avatarUrl || '', threadType: 0, phone },
                });
                onClose();
              }}
              className="press mt-3 w-full rounded-xl bg-sky-600 py-2 text-sm font-medium text-white hover:bg-sky-500"
            >
              {tr('Nhắn tin')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
