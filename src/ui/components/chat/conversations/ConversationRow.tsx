/**
 * One conversation in the list on the left.
 *
 * Drawn again only when one of its props changed (React.memo). The list itself draws on every message of every account it shows,
 * and each time only a row or two are different: it hands over plain values, objects of the stores and callbacks that stay the same,
 * never a new object or function.
 */
import React from 'react';
import type { ContactItem } from '@/store/chat/chatStore';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import { CloudIcon } from '@/components/common/icons';
import { PreviewText } from '@/components/chat/messages/PreviewText';
import { isTelegramUser, isZalo } from '@/lib/channels/channelHelper';
import { listPreview } from '@/lib/chat/conversations/conversationRowText';
import { openTelegramMiniApp } from '@/lib/chat/telegram/telegramMiniApp';
import { MY_DOCUMENTS_NAME, isMyDocumentsContact, myDocumentsTitle, showsMyDocumentsIcon } from '@/lib/chat/zalo/myDocuments';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { getTelegramMembershipNotice } from '@/lib/telegram/telegramMembership';
import { tr } from '../../../../shared/i18n';
import { ZALO_FRIEND_ONLINES_ENABLED } from '../../../../shared/zalo/zaloPresence';
import { ZaloOnlineDot } from '../zalo/presence/ZaloOnlinePresence';
import { ConversationAccountMarks } from './ConversationAccountMarks';
import ConversationGroupAvatar from './ConversationGroupAvatar';
import { ConversationAdMark, ConversationKindIcon } from './ConversationKindMarks';
import ConversationLastStatus from './ConversationLastStatus';
import { ConversationPinMarks, MyDocumentsStar } from './ConversationPinMarks';
import TelegramAvatarSlot from './TelegramAvatarSlot';

export interface ConversationRowProps {
  contact: ContactItem;
  /** The account the conversation belongs to. */
  accountId: string;
  account?: AccountInfo;
  /** Several accounts are listed together: the picture carries the marks of its account. */
  merged: boolean;
  /** Open in the chat window. */
  selected: boolean;
  /** Pinned on the chat app itself, and pinned only in Deplao. */
  platformPinned: boolean;
  localPinned: boolean;
  muted: boolean;
  /** Its first Zalo label. */
  zaloLabel?: { text: string; color: string };
  /** The labels of the account that were made in Deplao, and the ids of the ones on this conversation. */
  localLabels?: ReadonlyArray<{ id: number; name: string; color: string; text_color?: string }>;
  localLabelIds?: readonly number[];
  /** Unsent text; none for the open conversation, whose text is in the composer. */
  draft?: string;
  /** Time of the last message, ready to show. */
  time: string;
  avatarFailed: boolean;
  /** Asks for the picture of a group or a Telegram person when the row comes into view. */
  avatarObserver: IntersectionObserver | null;
  /** The first of the Telegram groups the account is no longer in: their heading stands above it. */
  startsNonMembers: boolean;
  onOpen: (contact: ContactItem) => void;
  onMenu: (contactId: string, accountId: string, x: number, y: number) => void;
  onAvatarError: (contact: ContactItem, accountId: string) => void;
}

/** My Documents image when Zalo has no folder image (Telegram always uses it): a cloud on a blue background. */
export function MyDocumentsIcon() {
  return (
    <div className="w-10 h-10 rounded-full flex items-center justify-center bg-gradient-to-br from-sky-400 to-blue-600" style={{ color: '#fff' }} title={MY_DOCUMENTS_NAME}>
      <CloudIcon className="w-5 h-5" />
    </div>
  );
}

const ConversationRow = React.memo(function ConversationRow({
  contact, accountId, account, merged, selected, platformPinned, localPinned, muted, zaloLabel, localLabels, localLabelIds, draft, time,
  avatarFailed, avatarObserver, startsNonMembers, onOpen, onMenu, onAvatarError,
}: ConversationRowProps) {
  // An employee's machine gets the pictures from the owner's machine: draw them again when its address changes (toLocalMediaUrl)
  useEmployeeStore((s) => (s.mode === 'employee' ? s.bossUrl : ''));
  const isGroup = contact.contact_type === 'group';
  const membershipNotice = getTelegramMembershipNotice(contact);
  const labels = (localLabelIds || []).flatMap((id) => localLabels?.find((label) => label.id === id) || []);
  // My Documents always pinned at the top, like Zalo (the merged inbox without an account filter: a shared row, not drawn here)
  const isMyDocs = isMyDocumentsContact(contact, account);
  const preview = draft ? '' : listPreview(contact.last_message, contact.channel);
  return (
    <>
      {startsNonMembers && (
        <div
          className="px-3 pt-3 pb-1 text-11 font-semibold uppercase tracking-wide text-subtle-foreground"
          title={tr('Telegram không gửi tin nhắn của nhóm/kênh bạn không còn tham gia')}
        >
          {tr('Không còn là thành viên · không đồng bộ realtime')}
        </div>
      )}
      {/* content-visibility: rows scrolled out of view skip style / layout / paint (80 px placeholder = the row height;
          `auto` keeps a row's last real height). Safe here because the row menu and label picker render outside the rows. */}
      <div
        className={`group/conv pv-reveal relative w-full flex items-center gap-4 px-3 py-2.5 hover:bg-muted transition-colors cursor-pointer [content-visibility:auto] [contain-intrinsic-size:auto_5rem] ${labels.length > 0 ? 'min-h-[4.5rem]' : 'max-h-20 min-h-20'} ${selected ? 'bg-selected hover:bg-selected' : ''}`}
        onClick={() => onOpen(contact)}
        onContextMenu={(e) => {
          // Right-click opens the row menu, like the ⋯ button
          e.preventDefault();
          onMenu(contact.contact_id, accountId, e.clientX, e.clientY);
        }}>
        <div className="pv-avatar relative flex-shrink-0">
          {isMyDocs && showsMyDocumentsIcon(account, contact.avatar_url, avatarFailed) ? (
            <MyDocumentsIcon />
          ) : isGroup ? (
            <ConversationGroupAvatar
              accountId={accountId}
              groupId={contact.contact_id}
              avatarUrl={contact.avatar_url}
              name={contact.alias || contact.display_name}
              observer={avatarObserver}
              channel={contact.channel || account?.channel}
            />
          ) : contact.avatar_url && !avatarFailed ? (
            <img src={toLocalMediaUrl(contact.avatar_url)} alt="" loading="lazy" decoding="async" className="w-10 h-10 rounded-full object-cover"
              onError={() => onAvatarError(contact, accountId)} />
          ) : !contact.avatar_url && !isMyDocs && isTelegramUser(contact.channel || account?.channel) ? (
            // A new Telegram account has no avatars yet: the row asks for its photo when it comes into view
            <TelegramAvatarSlot accountId={accountId} userId={contact.contact_id} observer={avatarObserver}>
              <PeerInitials id={contact.contact_id} name={contact.alias || contact.display_name} className="w-10 h-10 text-sm" />
            </TelegramAvatarSlot>
          ) : (
            <PeerInitials id={contact.contact_id} name={contact.alias || contact.display_name} className="w-10 h-10 text-sm" />
          )}
          {/* Zalo friends who are online (merged inbox: top-right corner; the bottom corner is the account badge); temporarily off: see ZALO_FRIEND_ONLINES_ENABLED */}
          {ZALO_FRIEND_ONLINES_ENABLED && !isGroup && !isMyDocs && isZalo(contact.channel || account?.channel) && (
            <ZaloOnlineDot accountId={accountId} userId={contact.contact_id}
              className={merged ? '-top-0.5 -right-0.5' : 'bottom-0 right-0'} />
          )}
          {!isMyDocs && <ConversationAdMark contact={contact} />}
          {merged && <ConversationAccountMarks account={contact.owner_zalo_id ? account : null} channel={contact.channel} />}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-1">
            <span className="text-sm font-medium text-foreground truncate flex items-center gap-1">
              {!isMyDocs && <ConversationKindIcon contact={contact} />}
              {isMyDocs
                ? <MyDocumentsStar />
                : <ConversationPinMarks channel={contact.channel || account?.channel} platformPinned={platformPinned} localPinned={localPinned} />}
              <span className="pv-name truncate">{isMyDocs ? myDocumentsTitle(contact, account) : (contact.alias || contact.display_name || contact.contact_id)}</span>
              {membershipNotice && (
                <span
                  className="flex-shrink-0 rounded px-1.5 py-0.5 text-10 font-medium leading-none bg-amber-500/15 text-amber-400"
                  title={membershipNotice.description}
                >
                  {membershipNotice.label}
                </span>
              )}
            </span>
            {/* Fixed-width slot: always reserve space to prevent layout shift on hover */}
            <div className="flex-shrink-0 w-14 flex items-center justify-end gap-1">
              {/* On hover: the ⋯ button replaces the time (CSS group-hover: a hover state would re-render the row on every mouse move) */}
              {/* 2rem × 1.75rem hit area; the negative margin keeps the line 1rem tall, so the row does not move on hover */}
              <button onClick={(e) => { e.stopPropagation(); onMenu(contact.contact_id, accountId, e.clientX, e.clientY); }}
                title={tr('Tuỳ chọn')} aria-label={tr('Tuỳ chọn')}
                className="hidden group-hover/conv:flex w-8 h-7 -my-1.5 items-center justify-center rounded-md hover:bg-accent text-muted-foreground hover:text-foreground press-sm">
                {/* Horizontal 3-dot (⋯) */}
                <svg width="1.125rem" height="1.125rem" viewBox="0 0 24 24" fill="currentColor">
                  <circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>
                </svg>
              </button>
              {time ? (
                <span className="text-xs text-muted-foreground whitespace-nowrap group-hover/conv:hidden">{time}</span>
              ) : null}
            </div>
          </div>
          <div className="flex items-center justify-between gap-1 mt-1">
            <span className="text-sm text-muted-foreground truncate flex items-center gap-1">
              {/* Zalo label icon before lastMessage */}
              {zaloLabel && (
                <span
                  className="inline-flex items-center justify-center w-4 h-4 rounded flex-shrink-0"
                  style={{ backgroundColor: zaloLabel.color || '#3b82f6' }}
                  title={zaloLabel.text}
                >
                  <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="white" stroke="none"><path d="M20.59 13.41l-7.17 7.17a2 2 0 01-2.83 0L2 12V2h10l8.59 8.59a2 2 0 010 2.82z"/><circle cx="7" cy="7" r="1.5"/></svg>
                </span>
              )}
              <span className="pv-preview truncate">
                {draft
                  ? <><span className="text-red-400">{tr('Chưa gửi:')} </span><span className="text-muted-foreground">{draft}</span></>
                  : preview ? <PreviewText text={preview} /> : (contact.phone ? `${contact.phone}` : '')}
              </span>
            </span>
            <div className="flex items-center gap-1 flex-shrink-0">
              {muted && <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-muted-foreground"><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>}
              {contact.has_main_app === 1 && isTelegramUser(contact.channel) && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    // The bot's main app, opened inside the app like Telegram (lib/chat/telegram/telegramMiniApp)
                    openTelegramMiniApp({
                      accountId: contact.owner_zalo_id, botId: contact.contact_id, peerId: contact.contact_id, kind: 'main',
                      botName: contact.alias || contact.display_name || undefined,
                    });
                  }}
                  // A filled pill like Telegram's chat list, same green as the composer's main app button
                  className="text-xs font-semibold leading-none px-2.5 py-1 rounded-full bg-green-600 hover:bg-green-500 text-white-important transition-colors"
                >
                  {tr('Open')}
                </button>
              )}
              {!membershipNotice && contact.has_mention === 1 && contact.unread_count > 0 && (
                <span className="bg-cyan-600 text-white-important text-10 rounded-full w-4 h-4 flex items-center justify-center font-bold">@</span>
              )}
              {/* A left group's unread count is frozen from when the account was in it. */}
              {!membershipNotice && contact.unread_count > 0
                ? <span className="bg-primary text-primary-foreground text-10 font-medium leading-none tabular-nums rounded-full h-[1.125rem] min-w-[1.125rem] px-1.5 inline-flex items-center justify-center">{contact.unread_count > 99 ? '99+' : contact.unread_count}</span>
                : (
                  <ConversationLastStatus
                    accountId={accountId}
                    contactId={contact.contact_id}
                    channel={isMyDocs ? null : (contact.channel || account?.channel)}
                    peerType={contact.telegram_peer_type}
                    isReplied={contact.is_replied}
                    lastOutgoing={contact.last_outgoing}
                    peerDeliveredTs={contact.peer_delivered_ts}
                    peerReadTs={contact.peer_read_ts}
                    peerReadMaxId={contact.peer_read_max_id}
                  />
                )
              }
            </div>
          </div>
          {/* Local labels: pill tags on conversation item */}
          {labels.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 mt-1.5">
              {labels.map(label => (
                <span key={label.id}
                  className="inline-flex items-center gap-0.5 px-2 py-1 rounded-full text-11 flex-shrink-0 max-w-40 leading-none"
                  style={{ backgroundColor: label.color || '#3b82f6', color: label.text_color || '#ffffff' }}
                  title={label.name}
                >
                  <span className="truncate">{label.name}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
});

export default ConversationRow;
