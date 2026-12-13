/**
 * TelegramContactCard.tsx - a Telegram shared contact (MessageMediaContact) drawn like the Telegram app:
 * avatar + name in the contact's colour + phone, then the "Nhắn tin" (Message) / "Thêm liên hệ" (Add contact) buttons.
 * Used by both the chat window and QuickChat (dispatched from CardBubble, msg_type 'telegram.contact').
 */
import React, { useEffect, useState } from 'react';
import ipc from '@/lib/ipc';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore, type ContactItem } from '@/store/chat/chatStore';
import { peerColorIndex } from '@/lib/chat/messages/peerStyle';
import { openConversation } from '@/lib/chat/conversations/openConversation';
import {
  loadContactCardPeer,
  markContactCardAdded,
  telegramContactFromMessage,
  type ContactCardPeerInfo,
} from '@/lib/chat/telegram/telegramContactCard';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import PhoneDisplay from '@/components/common/inputs/PhoneDisplay';
import { BubbleTime } from '../../messages/MessageTime';
import { tr } from '../../../../../shared/i18n';

export interface TelegramContactCardProps {
  msg: any;
  isSent: boolean;
  /** Sent time printed at the bottom of the card (null = not printed) */
  timestamp?: number | string | null;
  /** Bubble frame classes from the dispatcher; '' when the card sits inside another bubble (a quoted reply) */
  surfaceClass: string;
  onOpenProfile?: (userId: string, e: React.MouseEvent) => void;
}

function TelegramContactCardInner({ msg, timestamp, surfaceClass, onOpenProfile }: TelegramContactCardProps) {
  const info = telegramContactFromMessage(msg);
  const { userId, name, firstName, lastName, phone } = info;
  const activeAccountId = useAccountStore(s => s.activeAccountId);
  const accountId = String(msg?.owner_zalo_id || activeAccountId || '');

  // Store contact of this person (photo / name already known on this machine); selector only, never the whole store.
  const contact: ContactItem | undefined = useChatStore(s => {
    if (!userId || !accountId) return undefined;
    return (s.contacts[accountId] || []).find(c => String(c.contact_id || '') === userId);
  });

  const [peer, setPeer] = useState<ContactCardPeerInfo>({});
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [added, setAdded] = useState(false);
  const [adding, setAdding] = useState(false);

  // One IPC lookup per card (shared + memoised across the cards of the same person).
  useEffect(() => {
    if (!accountId || !userId) return;
    let cancelled = false;
    loadContactCardPeer(accountId, userId).then(value => {
      if (!cancelled) setPeer(value);
    });
    return () => { cancelled = true; };
  }, [accountId, userId]);

  const avatarUrl = contact?.avatar_url || peer.avatarUrl || '';
  useEffect(() => { setAvatarFailed(false); }, [avatarUrl]);

  const colorIndex = peerColorIndex(userId, name) ?? 5;
  const showAdd = !!userId && userId !== accountId && peer.isContact === false && !added;

  const handleOpenChat = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!userId || !accountId) return;
    openConversation({
      accountId,
      threadId: userId,
      threadType: 0,
      info: { display_name: name, avatar_url: avatarUrl || undefined, channel: msg?.channel || 'telegram_user' },
    });
  };

  const handleAddContact = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!userId || adding) return;
    setAdding(true);
    try {
      const res = await ipc.telegramUser?.addContact?.({
        accountId,
        userId,
        phone: phone || undefined,
        firstName: firstName || undefined,
        lastName: lastName || undefined,
      });
      if (res?.success) {
        markContactCardAdded(accountId, userId);
        setAdded(true);
        useAppStore.getState().showNotification(tr('Đã thêm {{v1}} vào danh bạ Telegram', { v1: name }), 'success');
      } else {
        useAppStore.getState().showNotification(res?.error || tr('Không thêm được liên hệ'), 'error');
      }
    } catch (err: any) {
      useAppStore.getState().showNotification(err?.message || tr('Không thêm được liên hệ'), 'error');
    } finally {
      setAdding(false);
    }
  };

  const handleOpenProfile = (e: React.MouseEvent) => {
    if (!userId || !onOpenProfile) return;
    e.stopPropagation();
    onOpenProfile(userId, e);
  };

  return (
    <div className={`rounded-lg min-w-[15rem] max-w-[21.25rem] ${surfaceClass}`}>
      <div className={`m-2 rounded-md border-l-[3px] chat-peer-${colorIndex} chat-peer-quote overflow-hidden`}>
        <div className="flex items-center gap-3 px-3 py-2.5 min-w-0">
          <div
            className={`w-11 h-11 flex-shrink-0 ${userId && onOpenProfile ? 'cursor-pointer hover:opacity-85 transition-opacity' : ''}`}
            onClick={handleOpenProfile}
          >
            {avatarUrl && !avatarFailed ? (
              <img
                src={avatarUrl}
                alt={name}
                className="w-11 h-11 rounded-full object-cover"
                onError={() => setAvatarFailed(true)}
              />
            ) : (
              <PeerInitials id={userId} name={name} className="w-11 h-11 text-base" />
            )}
          </div>
          <div className="flex-1 min-w-0 select-text">
            <p
              className={`chat-peer-name font-semibold truncate ${userId && onOpenProfile ? 'cursor-pointer hover:underline' : 'cursor-text'}`}
              onClick={handleOpenProfile}
              title={name}
            >
              {name}
            </p>
            {phone && <PhoneDisplay phone={phone} className="text-sm" />}
          </div>
        </div>
        {userId && (
          <>
            <div className="border-t border-foreground/10" />
            <div className="flex">
              <button
                onClick={handleOpenChat}
                className="flex-1 px-3 py-2 text-sm font-medium chat-peer-name hover:bg-foreground/5 transition-colors"
              >
                {tr('Nhắn tin')}
              </button>
              {showAdd && (
                <button
                  onClick={handleAddContact}
                  disabled={adding}
                  className={`flex-1 px-3 py-2 text-sm font-medium chat-peer-name transition-colors inline-flex items-center justify-center gap-1.5 ${adding ? 'opacity-60 cursor-not-allowed' : 'hover:bg-foreground/5'}`}
                >
                  {adding && (
                    <svg className="animate-spin w-3.5 h-3.5" viewBox="0 0 24 24" fill="none">
                      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" strokeDasharray="31.4 31.4" strokeLinecap="round" />
                    </svg>
                  )}
                  {tr('Thêm liên hệ')}
                </button>
              )}
            </div>
          </>
        )}
      </div>
      {!!timestamp && (
        <div className="flex justify-end px-3 pb-2 -mt-1">
          <BubbleTime timestamp={timestamp} />
        </div>
      )}
    </div>
  );
}

const TelegramContactCard = React.memo(TelegramContactCardInner);
TelegramContactCard.displayName = 'TelegramContactCard';
export default TelegramContactCard;
