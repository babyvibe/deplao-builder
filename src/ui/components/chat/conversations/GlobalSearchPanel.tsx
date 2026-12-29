import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import ipc, { buildZaloAuth } from '@/lib/ipc'
import DataAccessor, { isReadFailure, readFailureMessage } from '@/lib/data/DataAccessor';
import { useEmployeeResync } from '@/hooks/accounts/useEmployeeResync';
import { Button } from '@/components/ui';
import { useAppStore } from '@/store/app/appStore';
import GroupAvatar from '../../common/avatars/GroupAvatar';
import AddFriendModal from '../../common/profile/AddFriendModal';
import { channelSupports } from '@/../configs/channels/channelConfig';
import { CHANNEL, isFacebook, isInstagram, isTelegram, isTelegramUser, isWhatsApp } from '@/lib/channels/channelHelper';
import { Spinner } from '@/components/common/PageLoading';
import { ChatIcon, CloseIcon} from '@/components/common/icons';
import { lookupZaloUserByPhone } from '@/lib/chat/zalo/zaloPhoneLookup';
import FacebookPeopleResults from './FacebookPeopleResults';
import InstagramPeopleResults from './InstagramPeopleResults';
import WhatsAppStartChatRow from './WhatsAppStartChatRow';
import { looksLikeWaPhone } from '../../../../services/whatsapp/contacts/waPhoneInput';
import { useHiddenLockedPredicate } from '@/hooks/zalo/useZaloHidden';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import { AccountAvatar } from '@/components/common/accounts/AccountAvatar';
import type { AccountInfo } from '@/store/accounts/accountStore';
import { ConversationAccountMarks } from './ConversationAccountMarks';
import { ConversationAdMark, ConversationKindIcon } from './ConversationKindMarks';
import { SearchAccountScope } from './SearchAccountScope';
import {
  buildSearchIndex, contactSearchFields, filterSearchIndex, foldForSearch, friendSearchFields, matchesSearch,
  MESSAGE_SEARCH_DEBOUNCE_MS, MESSAGE_SEARCH_MIN_LENGTH,
} from '@/lib/chat/conversations/conversationSearch';
import { highlightParts, isSearchableResult, resultKind, resultText } from '@/lib/chat/conversations/messageSearchResults';
import { splitPreviewEmoji } from '@/lib/chat/messages/previewEmoji';
import { PreviewKindIcon } from '@/components/chat/messages/PreviewText';
import { tr, trc, appLocale } from '../../../../shared/i18n';
import { isCommentChat } from '../../../../shared/chat/commentChat';
import { trx } from '@/lib/i18n/trx';

// Contact / friend matching (accent-insensitive, d-stroke counts as d, key precomputed): lib/chat/conversations/conversationSearch.
// Message results (matched text, accent-insensitive highlight, which rows to show): lib/chat/conversations/messageSearchResults.

function isPhoneNumber(s: string): boolean {
  return /^(\+84|0)\d{8,10}$/.test(s.trim().replace(/\s/g, ''));
}

/** Detect Telegram @username pattern: must start with @ followed by valid username (5-32 chars, alphanumeric + underscore) */
function isTelegramUsername(s: string): boolean {
  const trimmed = s.trim();
  if (!trimmed.startsWith('@')) return false;
  const username = trimmed.slice(1);
  return /^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(username);
}

// ─── Highlight matching text ──────────────────────────────────────────────────
/** Every word of the keyword in the name, accent-insensitive: the words the contact search matched (not only the whole keyword in one piece). */
export function highlightText(text: string, query: string): React.ReactNode {
  if (!query.trim() || !text) return <>{text}</>;
  const parts = highlightParts(text, query);
  if (!parts.some(part => part.match)) return <>{text}</>;
  return (
    <>
      {parts.map((part, index) => (part.match
        ? <span key={index} className="text-blue-400 font-semibold">{part.text}</span>
        : <span key={index}>{part.text}</span>))}
    </>
  );
}

// ─── Parse message preview ────────────────────────────────────────────────────
function parsePreview(content: string): string {
  if (!content) return tr('[Tin nhắn]');

  try {
    const p = JSON.parse(content);

    if (typeof p === 'string') return p;

    // Check for link preview FIRST (recommened.link) - show only media title like Zalo
    const action = String(p?.action || '');
    if (action === 'recommened.link') {
      const par = (() => { try { return typeof p?.params === 'string' ? JSON.parse(p.params) : (p?.params || {}); } catch { return {}; } })();
      const mediaTitle = par.mediaTitle || par.src || '';
      if (mediaTitle) {
        return mediaTitle;
      }
      // Fallback to hostname
      const href = p?.href || p?.title || '';
      if (href && href.includes('://')) {
        try {
          const url = new URL(href);
          return `Link: ${url.hostname}`;
        } catch { }
      }
      return 'Link: ';
    }

    // Filter out "0", "null", empty strings from content/msg
    const contentText = (typeof p?.content === 'string' ? p.content : null);
    const msgText = (typeof p?.msg === 'string' ? p.msg : null);

    if (contentText && contentText.trim() && contentText !== '0' && contentText !== 'null') {
      return contentText;
    }
    if (msgText && msgText.trim() && msgText !== '0' && msgText !== 'null') {
      return msgText;
    }

    const par = (() => { try { return typeof p?.params === 'string' ? JSON.parse(p.params) : (p?.params || {}); } catch { return {}; } })();
    if (p?.title && (par?.fileSize || par?.fileExt || par?.fileUrl || p?.normalUrl)) return `File: ${p.title}`;
    if (p?.href || p?.thumb || par?.rawUrl || par?.hd) return tr('[Hình ảnh]');
    // Location check: has latitude/longitude in params
    if (par?.latitude || par?.longitude) return p?.description ? `📍 ${p.description}` : tr('📍 [Vị trí]');
    if (p?.title) return p.title;
    return tr('[Đính kèm]');
  } catch {
    return content;
  }
}

function formatTime(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleString(appLocale(), { day: '2-digit', month: '2-digit' });
  return d.toLocaleString(appLocale(), { day: '2-digit', month: '2-digit', year: '2-digit' });
}

// ─── ContactResultItem ────────────────────────────────────────────────────────
function ContactResultItem({ contact, account, query, onClick, groupInfoCache }: {
  contact: any;
  /** The account of the conversation, given while several accounts are searched: its marks are drawn on the picture. */
  account?: AccountInfo;
  query: string;
  onClick: () => void;
  groupInfoCache?: { [zaloId: string]: { [groupId: string]: any } };
}) {
  const [avatarFailed, setAvatarFailed] = useState(false);
  const name = contact.alias || contact.display_name || contact.contact_id;
  const isGroup = contact.contact_type === 'group';
  const zaloId = contact.owner_zalo_id;
  const groupInfo = isGroup && zaloId && groupInfoCache?.[zaloId]?.[contact.contact_id];

  return (
    <button onClick={onClick} className="w-full flex items-center gap-4 px-3 py-3 hover:bg-muted/60 transition-colors text-left group">
      <div className="pv-avatar relative flex-shrink-0">
        {isGroup ? (
          <GroupAvatar
            avatarUrl={contact.avatar_url}
            groupInfo={groupInfo}
            name={name}
            id={contact.contact_id}
            size="search"
          />
        ) : (
          contact.avatar_url && !avatarFailed
            ? <img src={toLocalMediaUrl(contact.avatar_url)} alt={name} className="w-11 h-11 rounded-full object-cover" onError={() => {
                setAvatarFailed(true);
                const ownerId = contact.owner_zalo_id;
                if (ownerId && isFacebook(contact.channel)) {
                  ipc.fb.refreshContactAvatar({ accountId: ownerId, userId: contact.contact_id })
                    .then(res => { if (res.success && res.avatarUrl) setAvatarFailed(false); })
                    .catch(() => {});
                } else if (ownerId && isTelegram(contact.channel)) {
                  // Telegram: avatar comes from MTProto, no retry needed
                } else if (ownerId && /^\d+$/.test(ownerId)) {
                  ipc.fb.refreshContactAvatar({ accountId: ownerId, userId: contact.contact_id })
                    .then(res => { if (res.success && res.avatarUrl) setAvatarFailed(false); })
                    .catch(() => {});
                }
              }} />
            : <PeerInitials id={contact.contact_id} name={name} className="w-11 h-11 text-sm" />
        )}
        <ConversationAdMark contact={contact} />
        {account && <ConversationAccountMarks account={account} channel={contact.channel} />}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex min-w-0 items-center gap-1">
          <ConversationKindIcon contact={contact} />
          <p className="pv-name min-w-0 text-sm text-foreground truncate">{highlightText(name, query)}</p>
        </div>
        {isGroup && <p className="text-xs text-muted-foreground mt-0.5">{tr('Nhóm')}</p>}
        {isCommentChat(contact) && <p className="pv-message text-xs text-muted-foreground mt-0.5 truncate">{[tr('Bình luận bài viết'), contact.last_message].filter(Boolean).join(': ')}</p>}
        {contact._isFriendOnly && <p className="text-xs text-green-500 mt-0.5">{tr('Bạn bè')}</p>}
      </div>
      <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-muted-foreground opacity-0 group-hover:opacity-100 flex-shrink-0 transition-opacity"><polyline points="9 18 15 12 9 6"/></svg>
    </button>
  );
}

// ─── MessageResultItem ────────────────────────────────────────────────────────
function MessageResultItem({ msg, contact, account, query, onClick, groupInfoCache }: {
  msg: any;
  /** The conversation of the message, in the account the message belongs to. */
  contact?: any;
  /** Given while several accounts are searched: its marks are drawn on the picture. */
  account?: AccountInfo;
  query: string;
  onClick: () => void;
  groupInfoCache?: { [zaloId: string]: { [groupId: string]: any } };
}) {
  const [avatarFailed, setAvatarFailed] = useState(false);
  const convName = contact?.alias || contact?.display_name || msg.thread_id || tr('Hội thoại');
  // The text the index matched (caption, file name, link title…); rows from an old Boss have only content
  const matched = resultText(msg);
  const kind = resultKind(msg);
  const kindLabel = kind === 'file' ? tr('Tệp:') : kind === 'photo' ? tr('[Hình ảnh]') : kind === 'video' ? tr('[Video]') : kind === 'link' ? tr('Link:') : '';
  const preview = matched === null ? parsePreview(msg.content) : matched;
  // A kind mark kept in the text ("🎬 Video", "📎 file.pdf" saved by a platform sync) is drawn as a line icon; the rest keeps its highlight
  const previewMark = splitPreviewEmoji(preview);
  const previewBody = previewMark.kind ? previewMark.text : preview;
  const isGroup = contact?.contact_type === 'group';
  const zaloId = msg.owner_zalo_id;
  const groupInfo = isGroup && zaloId && groupInfoCache?.[zaloId]?.[msg.thread_id];

  return (
    <button onClick={onClick} className="w-full flex items-center gap-4 px-3 py-3 hover:bg-muted/60 transition-colors text-left">
      <div className="pv-avatar relative flex-shrink-0">
        {isGroup ? (
          <GroupAvatar
            avatarUrl={contact?.avatar_url}
            groupInfo={groupInfo}
            name={convName}
            id={msg.thread_id}
            size="search"
          />
        ) : (
          contact?.avatar_url && !avatarFailed
            ? <img src={toLocalMediaUrl(contact.avatar_url)} alt={convName} className="w-11 h-11 rounded-full object-cover" onError={() => {
                setAvatarFailed(true);
                const ownerId = msg.owner_zalo_id;
                if (ownerId) {
                  ipc.fb.refreshContactAvatar({ accountId: ownerId, userId: msg.thread_id })
                    .then(res => { if (res.success && res.avatarUrl) setAvatarFailed(false); })
                    .catch(() => {});
                }
              }} />
            : <PeerInitials id={msg.thread_id} name={convName} className="w-11 h-11 text-sm" />
        )}
        {contact && <ConversationAdMark contact={contact} />}
        {account && <ConversationAccountMarks account={account} channel={contact?.channel || msg.channel} />}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1">
            {contact && <ConversationKindIcon contact={contact} />}
            <p className="pv-name min-w-0 text-sm text-foreground font-medium truncate">{convName}</p>
          </div>
          <span className="text-xs text-muted-foreground flex-shrink-0">{formatTime(msg.timestamp)}</span>
        </div>
        <p className="pv-preview text-xs text-muted-foreground truncate mt-0.5">
          {!!msg.is_sent && <span className="text-muted-foreground">{tr('Bạn:')} </span>}
          {kindLabel && matched !== null && <span className="text-muted-foreground">{kindLabel} </span>}
          {previewMark.kind && <>{previewMark.prefix}<PreviewKindIcon kind={previewMark.kind} className="mr-1" /></>}
          {highlightParts(previewBody, query).map((part, i) => (part.match
            ? <span key={i} className="text-blue-400 font-semibold">{part.text}</span>
            : <span key={i}>{part.text}</span>))}
        </p>
      </div>
    </button>
  );
}

// ─── PhoneResultCard ──────────────────────────────────────────────────────────
function PhoneResultCard({ result, searching, onOpen, onAddFriend }: {
  result: any | null; searching: boolean;
  onOpen: () => void; onAddFriend: () => void;
}) {
  if (searching) return (
    <div className="mx-3 my-2 p-3 bg-card rounded-xl border border-border text-xs text-muted-foreground flex items-center gap-2">
      {trx('<0/>Đang tìm kiếm SĐT...', { 0: <Spinner size={4} /> })}
    </div>
  );
  if (!result) return null;
  if (result._notFound) return (
    <div className="mx-3 my-2 p-3 bg-card rounded-xl border border-border text-xs text-muted-foreground">
      {tr('Không tìm thấy người dùng hoặc người dùng đã chặn tìm kiếm với người lạ')}
    </div>
  );
  const name = result.display_name || result.zalo_name || result.uid;
  return (
    <div className="mx-3 my-2 p-3 bg-card rounded-xl border border-border flex items-center gap-3">
      {result.avatar
        ? <img src={toLocalMediaUrl(result.avatar)} alt={name} className="w-10 h-10 rounded-full object-cover flex-shrink-0" />
        : <PeerInitials id={result.uid} name={name} fallback="U" className="w-10 h-10 text-sm" />}
      <div className="flex-1 min-w-0">
        <p className="text-sm text-foreground truncate font-medium">{name}</p>
        {result.isBlocked === 1 ? <p className="text-xs text-red-400">{trx('<0/> Đã chặn', { 0: <CloseIcon className="w-4 h-4 inline" /> })}</p>
          : result.isFr === 1 ? <p className="text-xs text-green-400">{tr('✓ Bạn bè')}</p>
          : result._sentRequest ? <p className="text-xs text-yellow-400">{tr('✓ Đã gửi lời mời')}</p>
          : <p className="text-xs text-muted-foreground">{tr('Chưa kết bạn')}</p>}
      </div>
      <div className="flex gap-1.5 flex-shrink-0">
        {result.isBlocked !== 1 && result.isFr !== 1 && !result._sentRequest && (
          <button onClick={onAddFriend} className="bg-blue-600 hover:bg-blue-700 text-white text-xs px-2.5 py-1 rounded-lg transition-colors press">{tr('+ Kết bạn')}</button>
        )}
        <button onClick={onOpen} className="bg-muted hover:bg-accent text-foreground text-xs px-2.5 py-1 rounded-lg transition-colors press-sm"><ChatIcon className="w-4 h-4" /></button>
      </div>
    </div>
  );
}

// ─── UsernameResultCard ───────────────────────────────────────────────────────
function UsernameResultCard({ result, searching, onOpen }: {
  result: any | null; searching: boolean;
  onOpen: () => void;
}) {
  if (searching) return (
    <div className="mx-3 my-2 p-3 bg-card rounded-xl border border-border text-xs text-muted-foreground flex items-center gap-2">
      {trx('<0/>Đang tìm @{{v1}}...', { 0: <Spinner size={4} />, v1: typeof result === 'string' ? result : '...' })}
    </div>
  );
  if (!result) return null;
  if (result._notFound) return (
    <div className="mx-3 my-2 p-3 bg-card rounded-xl border border-border text-xs text-muted-foreground">
      {trx('Không tìm thấy người dùng @{{v1}}', { v1: result._query || '...' })}
    </div>
  );
  const name = result.displayName || result.username || result.id;
  return (
    <div className="mx-3 my-2 p-3 bg-card rounded-xl border border-cyan-500/30 flex items-center gap-3">
      {result.avatar
        ? <img src={toLocalMediaUrl(result.avatar)} alt={name} className="w-10 h-10 rounded-full object-cover flex-shrink-0" />
        : <PeerInitials id={result.id} name={name} fallback="U" className="w-10 h-10 text-sm" />}
      <div className="flex-1 min-w-0">
        <p className="text-sm text-foreground truncate font-medium">{name}</p>
        {result.username && <p className="text-xs text-cyan-400">@{result.username}</p>}
        {result.id && <p className="text-11 text-subtle-foreground">{trx('ID: {{id}}', { id: result.id })}</p>}
      </div>
      <div className="flex gap-1.5 flex-shrink-0">
        <button onClick={onOpen} className="bg-cyan-600 hover:bg-cyan-700 text-white-important text-xs px-2.5 py-1 rounded-lg transition-colors flex items-center gap-1 press">
          {trx('<0/> Nhắn tin', { 0: <ChatIcon className="w-3.5 h-3.5" /> })}
        </button>
      </div>
    </div>
  );
}

// ─── AccountChoices ───────────────────────────────────────────────────────────
/** Several accounts could look the number / the @username up: which one does. */
function AccountChoices({ accounts, label, onPick }: { accounts: AccountInfo[]; label: React.ReactNode; onPick: (account: AccountInfo) => void }) {
  return (
    <div className="px-3 py-3">
      <p className="text-xs text-yellow-400 mb-2 flex items-center gap-1">
        <svg width="0.75rem" height="0.75rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        <span>{label}</span>
      </p>
      <div className="flex flex-wrap gap-1.5">
        {accounts.map(account => (
          <button key={account.zalo_id}
            onClick={() => onPick(account)}
            className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-muted hover:bg-accent text-xs text-foreground transition-colors press">
            <AccountAvatar account={account} size={24} />
            <span className="truncate max-w-[5.625rem]">{account.full_name || account.phone || account.zalo_id}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ─── Types & constants ────────────────────────────────────────────────────────
type SearchTab = 'all' | 'contacts' | 'messages';
/** Typing @username: wait this long after the last keystroke before asking Telegram (resolveUsername is rate-limited). */
const TELEGRAM_USERNAME_DEBOUNCE_MS = 600;
const ALL_CONTACT_LIMIT = 10;
const ALL_MESSAGE_LIMIT = 20;
const PAGE_SIZE = 20;
/** Messages read from the DB per request ("Tải thêm" asks for the next ones). */
const MESSAGE_DB_PAGE = 100;

/** Names of the conversations found by the message search are waited for this long; later ones fill in the rows already shown. */
const RESULT_NAMES_WAIT_MS = 300;

/** Contacts found in the DB for one account, and the keyword they were found with. */
interface ServerContactResults { query: string; items: any[] }

/** The same conversation id can be in several accounts (a shared group, a customer of two Telegram accounts). */
const conversationKey = (accountId: unknown, conversationId: unknown): string => `${accountId || ''}_${conversationId || ''}`;

/** Contacts matching the keyword (alias, name, phone, ID), using the same filter as the in-memory conversation list. */
/** Whether the contact matches the accent-folded keyword (foldForSearch), using the same rule as the precomputed keys. */
function contactMatchesQuery(c: any, needle: string): boolean {
  return matchesSearch(contactSearchFields(c), needle);
}

/** Show a compact load error inside the results (employee mode: Boss connection lost), not "Không tìm thấy" (Not found). */
function LoadFailedRow({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div role="status" className="flex items-center justify-center gap-2 px-3 py-2 text-xs text-muted-foreground">
      <span>{text}</span>
      <Button variant="link" size="sm" className="text-xs" onClick={() => onRetry()}>{tr('Thử lại')}</Button>
    </div>
  );
}

export interface GlobalSearchPanelProps {
  query: string;
  activeAccountId: string | null;
  /** Accounts searched (visibleAccountIds): the one picked on the left, every merged account, or the open account. */
  accountIds: string[];
  /** Loaded conversations; the ones of accounts that are not searched are left out. */
  contacts: any[];
  allAccounts: AccountInfo[];
  /** Merged inbox narrowed to one account: the line on top names it, its button searches every merged account. */
  onSearchAllAccounts?: () => void;
  groupInfoCache?: { [zaloId: string]: { [groupId: string]: any } };
  /**
   * `accountId`: the account the result belongs to, in the merged inbox often not the one in use. `conversation`: its DB row,
   * given when the list has not loaded that conversation.
   */
  onSelectConversation: (contactId: string, threadType: number, accountId?: string, userInfo?: { display_name: string; avatar_url: string; channel?: string }, conversation?: any) => void;
  onSelectMessage: (msg: any, conversation?: any) => void;
}

// ─── Main Component ───────────────────────────────────────────────────────────
export default function GlobalSearchPanel({
  query, activeAccountId, accountIds, contacts, allAccounts, onSearchAllAccounts,
  groupInfoCache: groupInfoCacheProp, onSelectConversation, onSelectMessage,
}: GlobalSearchPanelProps) {
  // Every source below covers these accounts and runs again when they change (another account picked on the left, filter removed)
  const scopeKey = accountIds.join(',');
  const scopeIds = useMemo(() => (scopeKey ? scopeKey.split(',') : []), [scopeKey]);
  const scopeAccounts = useMemo(
    () => scopeIds.map(id => allAccounts.find(a => a.zalo_id === id)).filter((a): a is AccountInfo => !!a),
    [scopeIds, allAccounts],
  );
  /** Owner of a row saved without one. */
  const defaultOwner = (scopeIds.length === 1 ? scopeIds[0] : activeAccountId) || '';
  // The conversation list no longer tracks the group avatar cache → the search panel (only while open) reads it itself
  const storeGroupInfoCache = useAppStore(s => s.groupInfoCache);
  const showNotification = useAppStore(s => s.showNotification);
  const groupInfoCache = groupInfoCacheProp ?? storeGroupInfoCache;
  const [tab, setTab] = useState<SearchTab>('all');
  const [rawMsgResults, setMsgResults] = useState<any[]>([]);
  // Conversations hidden behind a Zalo PIN (ZL-03) while the account is locked: do not show them in search results
  const isHiddenLocked = useHiddenLockedPredicate();
  const msgResults = useMemo(() => {
    // Rows of an account no longer searched leave at once, before the new search answers
    const scope = new Set(scopeIds);
    return rawMsgResults.filter((m: any) => {
      const owner = String(m.owner_zalo_id || defaultOwner);
      return scope.has(owner) && !isHiddenLocked(owner, String(m.thread_id || ''));
    });
  }, [rawMsgResults, isHiddenLocked, defaultOwner, scopeIds]);
  const [searching, setSearching] = useState(false);
  const [contactsPage, setContactsPage] = useState(1);
  const [messagesPage, setMessagesPage] = useState(1);

  // Phone search state
  const [phoneResult, setPhoneResult] = useState<any>(null);
  const [phoneSearching, setPhoneSearching] = useState(false);
  const [phonePendingAccounts, setPhonePendingAccounts] = useState(false); // merged mode: need to pick account

  // Telegram username search state
  const [usernameResult, setUsernameResult] = useState<any>(null);
  const [usernameSearching, setUsernameSearching] = useState(false);
  const [usernamePendingAccounts, setUsernamePendingAccounts] = useState(false);

  // Contact search in the DB: every conversation of the accounts, also those the list has not loaded yet (employee: Boss DB). On error →
  // keep that account's previous results (filtered by the current keyword), mark the error so "Thử lại" (Retry) is shown.
  const [serverContacts, setServerContacts] = useState<Record<string, ServerContactResults>>({});
  const [serverFailedIds, setServerFailedIds] = useState<string[]>([]);
  const contactSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const serverSearchSeqRef = useRef(0);

  // Add friend modal state
  const [addFriendModal, setAddFriendModal] = useState<{ userId: string; displayName: string; avatar: string } | null>(null);
  const [sendingFriendReq, setSendingFriendReq] = useState(false);

  // Friends list from DB (includes friends without conversations), per account: on a read error (employee mode)
  // keep that account's previous list instead of emptying it
  const [friendsByAccount, setFriendsByAccount] = useState<Record<string, any[]>>({});
  const [friendsFailed, setFriendsFailed] = useState<Record<string, boolean>>({});
  const friendsList = useMemo(
    () => scopeIds.flatMap(id => friendsByAccount[id] || []),
    [scopeIds, friendsByAccount],
  );
  const friendsLoadFailed = scopeIds.some(id => friendsFailed[id]);
  const failedServerIds = scopeIds.filter(id => serverFailedIds.includes(id));

  // Messages: a search error ≠ "no messages" (keep the previous results for the same keyword, show "Thử lại")
  const [msgSearchFailed, setMsgSearchFailed] = useState(false);
  const msgSearchSeqRef = useRef(0);
  const msgResultsKeyRef = useRef(''); // the account + keyword of the msgResults currently shown
  /** Rows read from the DB so far (before the display filter): the offset of the next page. */
  const [msgFetched, setMsgFetched] = useState(0);
  const [msgHasMore, setMsgHasMore] = useState(false);
  const [loadingMoreMsgs, setLoadingMoreMsgs] = useState(false);
  /** The search index is still being filled in the background (% done): older messages may be missing. */
  const [indexingPercent, setIndexingPercent] = useState<number | null>(null);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Load friends list from DB ────────────────────────────────────────────────
  const loadFriends = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return;
    const results = await Promise.all(ids.map(async zaloId => {
      const res: any = await DataAccessor.getFriends({ zaloId }).catch(() => null);
      return { zaloId, res, failed: !res || isReadFailure(res) };
    }));
    const failedOnes = results.filter(r => r.failed);
    if (failedOnes.length) {
      console.warn('[GlobalSearchPanel] Không tải được danh sách bạn bè:', failedOnes.map(r => `${r.zaloId}: ${readFailureMessage(r.res) || 'lỗi không rõ'}`).join('; '));
    }
    setFriendsByAccount(prev => {
      let next = prev;
      for (const { zaloId, res, failed } of results) {
        if (failed || !Array.isArray(res?.friends)) continue; // on error → keep this account's previous list
        if (next === prev) next = { ...prev };
        next[zaloId] = res.friends.map((f: any) => ({ ...f, _ownerZaloId: zaloId }));
      }
      return next;
    });
    setFriendsFailed(prev => {
      let next = prev;
      for (const { zaloId, failed } of results) {
        if (!!prev[zaloId] === failed) continue;
        if (next === prev) next = { ...prev };
        next[zaloId] = failed;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    void loadFriends(scopeIds);
  }, [scopeIds, loadFriends]);

  // Reset pagination when the query, the accounts searched or the tab change
  useEffect(() => {
    setContactsPage(1);
    setMessagesPage(1);
  }, [query, scopeKey]);

  useEffect(() => {
    setContactsPage(1);
    setMessagesPage(1);
  }, [tab]);

  // ── Contact search in the DB ─────────────────────────────────────────────────
  // The list loads conversations page by page: the in-memory filter misses the ones not loaded yet (old groups, a big account).
  // Accounts are asked together and shown together: the rows below move once, not once per account.
  const runServerContactSearch = useCallback(async (ids: string[], q: string) => {
    const seq = ++serverSearchSeqRef.current;
    const results = await Promise.all(ids.map(async accountId => {
      const res: any = await DataAccessor.searchConversations(accountId, q).catch(() => null);
      return { accountId, res, failed: !res || isReadFailure(res) };
    }));
    if (seq !== serverSearchSeqRef.current) return; // keyword / accounts changed while waiting
    const failedOnes = results.filter(r => r.failed);
    if (failedOnes.length) {
      console.warn('[GlobalSearchPanel] Không tìm được liên hệ trong CSDL:', failedOnes.map(r => `${r.accountId}: ${readFailureMessage(r.res) || 'lỗi không rõ'}`).join('; '));
    }
    setServerContacts(prev => {
      const next = { ...prev };
      for (const { accountId, res, failed } of results) {
        if (!failed) next[accountId] = { query: q, items: Array.isArray(res.items) ? res.items : [] };
      }
      return next;
    });
    setServerFailedIds(failedOnes.map(r => r.accountId));
  }, []);

  useEffect(() => {
    if (contactSearchTimerRef.current) clearTimeout(contactSearchTimerRef.current);
    serverSearchSeqRef.current += 1; // drop the running search (another keyword / other accounts)
    if (!query.trim() || scopeIds.length === 0) {
      setServerContacts({});
      setServerFailedIds([]);
      return;
    }
    const q = query.trim();
    contactSearchTimerRef.current = setTimeout(() => { void runServerContactSearch(scopeIds, q); }, 300);
    return () => { if (contactSearchTimerRef.current) clearTimeout(contactSearchTimerRef.current); };
  }, [query, scopeIds, runServerContactSearch]);

  // ── Contact filtering with Vietnamese normalization ──────────────────────────
  // Search key (accent-folded, d-stroke counts as d) of each conversation / friend, computed ONCE when the list changes; each keystroke
  // only runs includes on the key (before: Unicode-normalize the name + keyword for every field of every contact, on every key press).
  // Keyword filter is deferred (useDeferredValue): the input stays smooth, and the large merged inbox filters when idle.
  const deferredQuery = useDeferredValue(query);

  /** Loaded conversations of the accounts searched, by account + id. */
  const conversationByKey = useMemo(() => {
    const scope = new Set(scopeIds);
    const map = new Map<string, any>();
    for (const c of contacts) {
      const owner = String(c.owner_zalo_id || defaultOwner);
      if (scope.has(owner)) map.set(conversationKey(owner, c.contact_id), c);
    }
    return map;
  }, [contacts, scopeIds, defaultOwner]);

  // Alias and full name are separate fields: "Em yêu" still matches when the alias is only "Em"
  const contactIndex = useMemo(() => buildSearchIndex([...conversationByKey.values()], contactSearchFields), [conversationByKey]);
  // Friends with no conversation yet (those with one are already in contactIndex)
  const friendIndex = useMemo(
    () => buildSearchIndex(friendsList.filter(f => !conversationByKey.has(conversationKey(f._ownerZaloId, f.userId))), friendSearchFields),
    [friendsList, conversationByKey],
  );

  const contactResults = useMemo(() => {
    const needle = foldForSearch(deferredQuery);
    if (!needle) return [];
    // 1. Filter from existing contacts (conversations)
    const fromContacts = filterSearchIndex(contactIndex, needle);

    // 2. Filter from friends list (those NOT already in contacts/conversations)
    const fromFriends = filterSearchIndex(friendIndex, needle)
      .map(f => ({
        // Transform friend to ContactItem-like shape for display
        contact_id: f.userId,
        display_name: f.displayName || f.userId,
        avatar_url: f.avatar || '',
        phone: f.phoneNumber || '',
        contact_type: 'user',
        owner_zalo_id: f._ownerZaloId || defaultOwner,
        is_friend: 1,
        unread_count: 0,
        _isFriendOnly: true, // flag to indicate this is from friends table, no conversation yet
      }));

    // 3. Merge the DB results (conversations not loaded in the list), one row per account + conversation (merged inbox: the
    // same Telegram group can be in two accounts). Results of the previous keyword (a new search is pending / just failed)
    // keep only the contacts that still match the current keyword.
    const keyOf = (c: any) => conversationKey(c.owner_zalo_id || defaultOwner, c.contact_id);
    const seenIds = new Set([...fromContacts.map(keyOf), ...fromFriends.map(keyOf)]);
    const typed = deferredQuery.trim();
    const fromServer = scopeIds
      .flatMap(accountId => {
        const found = serverContacts[accountId];
        if (!found) return [];
        const items = found.query === typed ? found.items : found.items.filter(c => contactMatchesQuery(c, needle));
        return items.map(c => ({ ...c, owner_zalo_id: c.owner_zalo_id || accountId, _row: c })); // _row: not loaded in the list
      })
      .filter(c => c.contact_id && !seenIds.has(keyOf(c)));
    // Several accounts: newest first over all of them, like the merged list
    if (scopeIds.length > 1) fromServer.sort((a, b) => (b.last_message_time || 0) - (a.last_message_time || 0));

    return [...fromContacts, ...fromFriends, ...fromServer]
      .filter((c: any) => !isHiddenLocked(String(c.owner_zalo_id || defaultOwner), String(c.contact_id || '')));
  }, [contactIndex, friendIndex, deferredQuery, defaultOwner, scopeIds, serverContacts, isHiddenLocked]);

  // ── Conversations of the message results ─────────────────────────────────────
  // A message found in a conversation the list has not loaded: its name and picture are read by id, from the account of the message
  const [resultConversations, setResultConversations] = useState<Record<string, any>>({});
  const resultConversationsRef = useRef(resultConversations);
  resultConversationsRef.current = resultConversations;
  const conversationByKeyRef = useRef(conversationByKey);
  conversationByKeyRef.current = conversationByKey;
  const loadResultConversations = useCallback(async (messages: any[]) => {
    const missing = new Map<string, Set<string>>();
    for (const m of messages) {
      const owner = String(m.owner_zalo_id || '');
      const key = conversationKey(owner, m.thread_id);
      if (!owner || !m.thread_id || conversationByKeyRef.current.has(key) || resultConversationsRef.current[key]) continue;
      const ids = missing.get(owner) || new Set<string>();
      missing.set(owner, ids.add(String(m.thread_id)));
    }
    if (missing.size === 0) return;
    const found: Record<string, any> = {};
    await Promise.all([...missing].map(async ([owner, ids]) => {
      const res: any = await DataAccessor.getConversationsByIds(owner, [...ids]).catch(() => null);
      if (!Array.isArray(res?.items)) return; // read error: the row keeps the id as its name
      for (const c of res.items) found[conversationKey(owner, c.contact_id)] = { ...c, owner_zalo_id: owner };
    }));
    if (Object.keys(found).length > 0) setResultConversations(prev => ({ ...prev, ...found }));
  }, []);

  // ── Message search (debounced) ───────────────────────────────────────────────
  // Every account in view (the merged inbox: all of its accounts, like the contacts), newest first, page by page
  const runMessageSearch = useCallback(async (accountIds: string[], q: string, offset = 0) => {
    if (accountIds.length === 0) return;
    const seq = offset === 0 ? ++msgSearchSeqRef.current : msgSearchSeqRef.current;
    const key = `${accountIds.join(',')}\u0001${q}`;
    if (offset === 0) setSearching(true);
    setLoadingMoreMsgs(offset > 0); // a new search drops the page still being loaded
    let res: any = null;
    try {
      res = await DataAccessor.searchMessages({
        zaloId: accountIds[0], ...(accountIds.length > 1 ? { zaloIds: accountIds } : {}), query: q, limit: MESSAGE_DB_PAGE, offset,
      });
    } catch (err) {
      console.warn('[GlobalSearchPanel] message search failed:', err);
    }
    if (seq !== msgSearchSeqRef.current) return; // keyword changed: the new search sets the searching flag
    if (!res || isReadFailure(res)) {
      if (res) console.warn('[GlobalSearchPanel] Không tìm được tin nhắn:', readFailureMessage(res));
      // Error ≠ "no messages": keep the results of the same keyword (retry / reconnect), a different keyword → empty
      if (offset === 0 && msgResultsKeyRef.current !== key) {
        msgResultsKeyRef.current = '';
        setMsgResults([]);
        setMsgFetched(0);
        setMsgHasMore(false);
      }
      setMsgSearchFailed(true);
    } else {
      const rows: any[] = res?.results || [];
      const shown = rows.filter(isSearchableResult);
      await Promise.race([loadResultConversations(shown), new Promise(resolve => setTimeout(resolve, RESULT_NAMES_WAIT_MS))]);
      if (seq !== msgSearchSeqRef.current) return;
      setMsgResults(prev => (offset === 0 ? shown : [...prev, ...shown]));
      setMsgFetched(offset + rows.length);
      setMsgHasMore(!!res?.hasMore);
      setIndexingPercent(typeof res?.indexingPercent === 'number' ? res.indexingPercent : null);
      msgResultsKeyRef.current = key;
      setMsgSearchFailed(false);
    }
    if (offset === 0) setSearching(false);
    else setLoadingMoreMsgs(false);
  }, [loadResultConversations]);

  // One-letter keyword: only filter contacts, do not search messages (matches almost every message, just costs DB time)
  const msgQueryTooShort = query.trim().length > 0 && query.trim().length < MESSAGE_SEARCH_MIN_LENGTH;

  // A phone number also searches the messages (the number written in a chat), next to the Zalo lookup
  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    const q = query.trim();
    msgSearchSeqRef.current += 1; // drop the running search (another keyword / other accounts)
    if (!q || scopeIds.length === 0 || q.length < MESSAGE_SEARCH_MIN_LENGTH) {
      msgResultsKeyRef.current = '';
      setMsgResults([]); setMsgFetched(0); setMsgHasMore(false); setLoadingMoreMsgs(false);
      setSearching(false); setMsgSearchFailed(false); return;
    }
    setSearching(true);
    setMessagesPage(1);
    timerRef.current = setTimeout(() => { void runMessageSearch(scopeIds, q); }, MESSAGE_SEARCH_DEBOUNCE_MS);
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
  }, [query, scopeIds, runMessageSearch]);

  /** "Tải thêm" past the rows already read: the next DB page. */
  const loadMoreMessages = () => {
    const q = query.trim();
    if (!q || !msgHasMore || loadingMoreMsgs || scopeIds.length === 0) return;
    void runMessageSearch(scopeIds, q, msgFetched);
  };

  /** Retry the sources that failed (friends, contact search in the DB, message search): the "Thử lại" (Retry) button, reconnect. */
  const retryFailedSources = (opts: { allFriends?: boolean } = {}) => {
    const tasks: Promise<unknown>[] = [];
    const friendIds = opts.allFriends ? scopeIds : scopeIds.filter(id => friendsFailed[id]);
    if (friendIds.length) tasks.push(loadFriends(friendIds));
    const q = query.trim();
    if (q && scopeIds.length > 0) {
      if (failedServerIds.length > 0) tasks.push(runServerContactSearch(failedServerIds, q));
      if (msgSearchFailed) tasks.push(runMessageSearch(scopeIds, q));
    }
    return Promise.allSettled(tasks);
  };

  // Employee mode: Boss connection restored → reload friends for the accounts being searched, re-run the failed search
  useEmployeeResync(() => retryFailedSources({ allFriends: true }));

  // ── Phone number search ──────────────────────────────────────────────────────
  /** Accounts searched that can look a phone number up. */
  const phoneAccounts = scopeAccounts.filter(a => channelSupports(a.channel || CHANNEL.ZALO, 'supportsFriendRequest'));
  const phoneSeqRef = useRef(0);
  const doPhoneSearch = async (acc: AccountInfo, phone: string) => {
    const seq = ++phoneSeqRef.current;
    setPhoneSearching(true); setPhoneResult(null); setPhonePendingAccounts(false);
    try {
      // Shares the search with the conversation list search box (same number): does not call Zalo findUser twice
      const found = await lookupZaloUserByPhone(acc, phone);
      if (seq === phoneSeqRef.current) setPhoneResult(found);
    } catch {} finally { if (seq === phoneSeqRef.current) setPhoneSearching(false); }
  };

  useEffect(() => {
    // A lookup still running is for another number / another account
    phoneSeqRef.current += 1;
    setPhoneSearching(false); setPhoneResult(null); setPhonePendingAccounts(false);
    if (!isPhoneNumber(query) || scopeAccounts.length === 0) return;
    if (phoneAccounts.length > 1) setPhonePendingAccounts(true);
    else if (phoneAccounts.length === 1) void doPhoneSearch(phoneAccounts[0], query);
    else setPhoneResult({ _notFound: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, scopeKey]);

  // ── Telegram username search ─────────────────────────────────────────────────
  // Each search carries a sequence number: results of an older keyword arriving late do not overwrite the new ones (this used to show the wrong person).
  const usernameSeqRef = useRef(0);
  /** Accounts searched that can look a @username up. */
  const usernameAccounts = scopeAccounts.filter(a => isTelegramUser(a.channel));
  const doUsernameSearch = async (acc: AccountInfo, rawQuery: string) => {
    const username = rawQuery.trim().replace(/^@/, '');
    if (!username) return;
    const seq = ++usernameSeqRef.current;
    setUsernameSearching(true);
    setUsernameResult(null);
    setUsernamePendingAccounts(false);
    try {
      const res = await ipc.telegramUser?.resolveUsername({ accountId: acc.zalo_id, username });
      if (seq !== usernameSeqRef.current) return;
      if (res?.success && res.peer) {
        const peer = res.peer;
        const userId = String(peer.peerId || '');
        // Try to get avatar from getUserProfile
        let avatar = '';
        try {
          const profileRes = await ipc.telegramUser?.getUserProfile({ accountId: acc.zalo_id, userId });
          if (profileRes?.success && (profileRes.profile?.avatarUrl || profileRes.profile?.avatar)) {
            avatar = profileRes.profile.avatarUrl || profileRes.profile.avatar;
          }
        } catch {}
        if (seq !== usernameSeqRef.current) return;
        setUsernameResult({
          id: userId,
          displayName: peer.displayName || peer.username || username,
          username: peer.username || username,
          phone: peer.phone || '',
          avatar,
          _searchAccountId: acc.zalo_id,
        });
      } else {
        setUsernameResult({ _notFound: true, _query: username });
      }
    } catch {
      if (seq === usernameSeqRef.current) setUsernameResult({ _notFound: true, _query: username });
    } finally {
      if (seq === usernameSeqRef.current) setUsernameSearching(false);
    }
  };

  useEffect(() => {
    usernameSeqRef.current += 1; // drop the running search
    setUsernameResult(null);
    setUsernameSearching(false);
    setUsernamePendingAccounts(false);
    if (!isTelegramUsername(query)) return;
    if (usernameAccounts.length === 0) {
      setUsernameResult({ _notFound: true, _query: query.replace(/^@/, '') });
      return;
    }
    if (usernameAccounts.length > 1) {
      setUsernamePendingAccounts(true);
      return;
    }
    // Debounce typing: before, every key after "@abcde" triggered another resolveUsername + getUserProfile call to Telegram
    // (Telegram rate-limits resolveUsername very strictly, so FLOOD_WAIT is easy to hit).
    setUsernameSearching(true);
    const acc = usernameAccounts[0];
    const timer = setTimeout(() => { void doUsernameSearch(acc, query); }, TELEGRAM_USERNAME_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, scopeKey]);

  // ── Derived display data ─────────────────────────────────────────────────────
  // The one account being searched (none while there are several): channel rows depend on its channel
  const searchedAccount = scopeIds.length === 1 ? scopeAccounts[0] : undefined;
  /** Rows carry the marks of their account only while several accounts are searched. */
  const rowAccount = (row: any): AccountInfo | undefined => (scopeIds.length > 1
    ? scopeAccounts.find(a => a.zalo_id === String(row.owner_zalo_id || defaultOwner))
    : undefined);
  const conversationOf = (msg: any) => {
    const key = conversationKey(msg.owner_zalo_id || defaultOwner, msg.thread_id);
    return conversationByKey.get(key) || resultConversations[key];
  };
  const waSearchAccountId = searchedAccount && isWhatsApp(searchedAccount.channel) ? String(searchedAccount.zalo_id) : '';
  const igSearchAccountId = searchedAccount && isInstagram(searchedAccount.channel) ? String(searchedAccount.zalo_id) : '';
  // Zalo phone lookup does not apply to a WhatsApp account: its own "Nhắn tin tới" row handles numbers
  const isPhone = isPhoneNumber(query) && !waSearchAccountId;
  const isUsername = isTelegramUsername(query) && !igSearchAccountId;
  const showContactsSection = (tab === 'all' || tab === 'contacts') && contactResults.length > 0 && !isPhone && !isUsername;
  const showMessagesSection = (tab === 'all' || tab === 'messages') && msgResults.length > 0;
  const msgCountLabel = `${msgResults.length}${msgHasMore ? '+' : ''}`;
  const indexingNote = indexingPercent !== null && query.trim().length >= MESSAGE_SEARCH_MIN_LENGTH
    ? <p className="px-3 pb-1.5 text-11 text-muted-foreground">{tr('Đang lập chỉ mục tin nhắn cũ ({{percent}}%): tin cũ có thể chưa hiện đủ', { percent: indexingPercent })}</p>
    : null;
  // A search source that just failed to read (employee mode: Boss connection lost) → "Không tải được - Thử lại" (Failed to load, retry) instead of "Không tìm thấy"
  const contactSourcesFailed = friendsLoadFailed || failedServerIds.length > 0;
  const anySearchFailed = contactSourcesFailed || msgSearchFailed;
  const failedSearchText = msgSearchFailed && contactSourcesFailed
    ? tr('Không tải được kết quả tìm kiếm')
    : msgSearchFailed ? tr('Không tải được kết quả tin nhắn') : tr('Không tải được đầy đủ danh bạ');
  const retrySearch = () => { void retryFailedSources(); };
  // Facebook account being searched (one account): Messenger's people search is shown under the contacts
  const fbSearchAccountId = searchedAccount && isFacebook(searchedAccount.channel) ? String(searchedAccount.zalo_id) : '';
  const isEmpty = !searching && !isPhone && !isUsername && !phoneSearching && !usernameSearching && query.trim()
    && contactResults.length === 0 && msgResults.length === 0 && !anySearchFailed && !fbSearchAccountId && !igSearchAccountId
    && !(waSearchAccountId && looksLikeWaPhone(query));

  // Paginated slices
  const contactsForAll = contactResults.slice(0, ALL_CONTACT_LIMIT);
  const msgsForAll = msgResults.slice(0, ALL_MESSAGE_LIMIT);
  const contactsForTab = contactResults.slice(0, contactsPage * PAGE_SIZE);
  const msgsForTab = msgResults.slice(0, messagesPage * PAGE_SIZE);

  const TABS: { key: SearchTab; label: string }[] = [
    { key: 'all', label: tr('Tất cả') },
    { key: 'contacts', label: tr('Liên hệ') },
    { key: 'messages', label: trc('tên mục', 'Tin nhắn') },
  ];

  const handleOpenPhone = (result: any) => {
    const overrideZaloId = result._searchZaloId || undefined;
    const userInfo = {
      display_name: result.display_name || result.zalo_name || result.uid,
      avatar_url: result.avatar || '',
    };
    onSelectConversation(result.uid, 0, overrideZaloId, userInfo);
  };

  const handleOpenUsername = (result: any) => {
    const overrideZaloId = result._searchAccountId || undefined;
    const userInfo = {
      display_name: result.displayName || result.username || result.id,
      avatar_url: result.avatar || '',
      channel: 'telegram_user',
    };
    onSelectConversation(String(result.id), 0, overrideZaloId, userInfo);
  };

  /** Open the conversation from a contact search result (including friends with no conversation yet). */
  const handleOpenContact = (c: any) => {
    const threadType = c.contact_type === 'group' ? 1 : 0;
    const accountId = String(c.owner_zalo_id || defaultOwner) || undefined;
    // Friend without conversation → pass userInfo to create contact in store
    const userInfo = c._isFriendOnly
      ? { display_name: c.display_name || c.contact_id, avatar_url: c.avatar_url || '' }
      : undefined;
    onSelectConversation(c.contact_id, threadType, accountId, userInfo, c._row);
  };

  const handleOpenMessage = (msg: any) => {
    const key = conversationKey(msg.owner_zalo_id || defaultOwner, msg.thread_id);
    onSelectMessage(msg, conversationByKey.has(key) ? undefined : resultConversations[key]);
  };

  return (
    <div className="flex flex-col h-full bg-background text-foreground">
      {onSearchAllAccounts && searchedAccount && <SearchAccountScope account={searchedAccount} onSearchAll={onSearchAllAccounts} />}

      {/* Tab bar */}
      <div className="flex border-b border-border flex-shrink-0 bg-card/80">
        {TABS.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`flex-1 py-2.5 text-xs font-medium border-b-2 transition-colors ${tab === t.key ? 'border-blue-500 text-blue-400' : 'border-transparent text-muted-foreground hover:text-foreground/80'}`}>
            {t.label}
            {t.key === 'contacts' && contactResults.length > 0 && (
              <span className="ml-1 text-muted-foreground text-11">({contactResults.length})</span>
            )}
            {t.key === 'messages' && msgResults.length > 0 && (
              <span className="ml-1 text-muted-foreground text-11">({msgCountLabel})</span>
            )}
          </button>
        ))}
      </div>

      {/* Results */}
      <div className="flex-1 overflow-y-auto">

        {/* Searching spinner */}
        {(searching || phoneSearching) && (
          <div className="flex justify-center items-center py-8 text-muted-foreground">
            <Spinner size={5} className="mr-2" />
            <span className="text-sm">{tr('Đang tìm kiếm...')}</span>
          </div>
        )}

        {/* ── Phone number: several accounts can look it up → pick one ── */}
        {isPhone && !phoneSearching && phonePendingAccounts && !phoneResult && (
          <AccountChoices accounts={phoneAccounts} onPick={acc => { void doPhoneSearch(acc, query); }}
            label={trx('Chọn trang để tìm <0>{{query}}</0>:', { 0: <span className="text-foreground font-medium" />, query })} />
        )}

        {/* ── Phone result card ── */}
        {isPhone && !phonePendingAccounts && (phoneSearching || phoneResult) && (
          <PhoneResultCard
            result={phoneResult}
            searching={phoneSearching}
            onOpen={() => phoneResult && handleOpenPhone(phoneResult)}
            onAddFriend={() => {
              if (phoneResult && !phoneResult._notFound) {
                setAddFriendModal({
                  userId: phoneResult.uid,
                  displayName: phoneResult.display_name || phoneResult.zalo_name || phoneResult.uid,
                  avatar: phoneResult.avatar || '',
                });
              }
            }}
          />
        )}

        {/* ── Telegram username: several accounts can look it up → pick one ── */}
        {isUsername && !usernameSearching && usernamePendingAccounts && !usernameResult && (
          <AccountChoices accounts={usernameAccounts} onPick={acc => { void doUsernameSearch(acc, query); }}
            label={trx('Chọn tài khoản Telegram để tìm <0>{{query}}</0>:', { 0: <span className="text-foreground font-medium" />, query })} />
        )}

        {/* ── Username result card ── */}
        {isUsername && !usernamePendingAccounts && (usernameSearching || usernameResult) && (
          <UsernameResultCard
            result={usernameResult}
            searching={usernameSearching}
            onOpen={() => usernameResult && !usernameResult._notFound && handleOpenUsername(usernameResult)}
          />
        )}

        {/* ── TAB: All ── */}
        {tab === 'all' && !searching && (
          <>
            {query.trim() && anySearchFailed && !isPhone && !isUsername && <LoadFailedRow text={failedSearchText} onRetry={retrySearch} />}
            {/* Contacts section */}
            {showContactsSection && (
              <>
                <div className="px-3 pt-3 pb-1.5 flex items-center justify-between">
                  <span className="text-xs text-foreground/80 font-semibold">{trx('Liên hệ ({{count}})', { count: contactResults.length })}</span>
                </div>
                {contactsForAll.map(c => (
                  <ContactResultItem key={c.contact_id + (c.owner_zalo_id || '')} contact={c} account={rowAccount(c)} query={query} groupInfoCache={groupInfoCache}
                    onClick={() => handleOpenContact(c)} />
                ))}
                {contactResults.length > ALL_CONTACT_LIMIT && (
                  <button
                    onClick={() => setTab('contacts')}
                    className="w-full py-2.5 text-sm text-foreground/80 bg-muted/30 hover:bg-muted/60 transition-colors text-center border-t border-border/40">
                    {trx('Xem tất cả {{count}} liên hệ', { count: contactResults.length })}
                  </button>
                )}
                {showMessagesSection && <div className="border-t border-border/50 mt-1" />}
              </>
            )}

            {fbSearchAccountId && !isPhone && !isUsername && (
              <FacebookPeopleResults
                accountId={fbSearchAccountId}
                query={query}
                onOpen={(threadId, threadType, info) => onSelectConversation(threadId, threadType, fbSearchAccountId, info)}
              />
            )}
            {waSearchAccountId && !isUsername && (
              <WhatsAppStartChatRow
                accountId={waSearchAccountId}
                query={query}
                onOpen={(threadId, threadType, info) => onSelectConversation(threadId, threadType, waSearchAccountId, info)}
              />
            )}
            {igSearchAccountId && (
              <InstagramPeopleResults
                accountId={igSearchAccountId}
                query={query}
                onOpen={(threadId, threadType, info) => onSelectConversation(threadId, threadType, igSearchAccountId, info)}
              />
            )}
            {/* Messages section */}
            {showMessagesSection && (
              <>
                <div className="px-3 pt-3 pb-1.5 flex items-center justify-between">
                  <span className="text-xs text-foreground/80 font-semibold">
                    {trx('Tin nhắn ({{v1}})', { v1: msgCountLabel })}
                  </span>
                </div>
                {indexingNote}
                {msgsForAll.map((msg, i) => (
                  <MessageResultItem key={msg.msg_id + i} msg={msg} contact={conversationOf(msg)} account={rowAccount(msg)} query={query} groupInfoCache={groupInfoCache}
                    onClick={() => handleOpenMessage(msg)} />
                ))}
                {(msgResults.length > ALL_MESSAGE_LIMIT || msgHasMore) && (
                  <button
                    onClick={() => setTab('messages')}
                    className="w-full py-2.5 text-sm text-foreground/80 bg-muted/30 hover:bg-muted/60 transition-colors text-center border-t border-border/40">
                    {tr('Xem tất cả tin nhắn')}
                  </button>
                )}
              </>
            )}
          </>
        )}

        {/* ── TAB: Contacts (paginated) ── */}
        {tab === 'contacts' && !isPhone && (
          <>
            {query.trim() && contactSourcesFailed && (
              <LoadFailedRow text={tr('Không tải được đầy đủ danh bạ')} onRetry={retrySearch} />
            )}
            {contactResults.length === 0 && !searching && query.trim() && !contactSourcesFailed && (
              <div className="flex flex-col items-center py-16 text-muted-foreground">
                <p className="text-sm">{tr('Không tìm thấy liên hệ nào')}</p>
              </div>
            )}
            {contactsForTab.map(c => (
              <ContactResultItem key={c.contact_id + (c.owner_zalo_id || '')} contact={c} account={rowAccount(c)} query={query} groupInfoCache={groupInfoCache}
                onClick={() => handleOpenContact(c)} />
            ))}
            {contactResults.length > contactsPage * PAGE_SIZE && (
              <button onClick={() => setContactsPage(p => p + 1)}
                className="w-full py-3 text-sm text-blue-400 hover:text-blue-300 bg-muted/20 hover:bg-muted/40 transition-colors text-center border-t border-border/40">
                {trx('Tải thêm ({{v1}} còn lại)', { v1: contactResults.length - contactsPage * PAGE_SIZE })}
              </button>
            )}
          </>
        )}

        {/* ── TAB: Messages (paginated) ── */}
        {tab === 'messages' && (
          <>
            {searching && (
              <div className="flex justify-center py-8 text-muted-foreground">
                <Spinner size={5} />
              </div>
            )}
            {!searching && query.trim() && msgSearchFailed && (
              <LoadFailedRow text={tr('Không tải được kết quả tin nhắn')} onRetry={retrySearch} />
            )}
            {!searching && msgResults.length === 0 && query.trim() && !msgSearchFailed && (
              <div className="flex flex-col items-center py-16 text-muted-foreground">
                <p className="text-sm">{msgQueryTooShort ? tr('Gõ thêm để tìm trong tin nhắn') : tr('Không tìm thấy tin nhắn nào')}</p>
              </div>
            )}
            {!searching && msgResults.length > 0 && indexingNote}
            {msgsForTab.map((msg, i) => (
              <MessageResultItem key={msg.msg_id + i} msg={msg} contact={conversationOf(msg)} account={rowAccount(msg)} query={query} groupInfoCache={groupInfoCache}
                onClick={() => handleOpenMessage(msg)} />
            ))}
            {(msgResults.length > messagesPage * PAGE_SIZE || msgHasMore) && (
              <button
                onClick={() => {
                  // The next screenful goes past the rows read so far → read the next DB page as well
                  if ((messagesPage + 1) * PAGE_SIZE > msgResults.length) loadMoreMessages();
                  setMessagesPage(p => p + 1);
                }}
                disabled={loadingMoreMsgs}
                className="w-full py-3 text-sm text-blue-400 hover:text-blue-300 bg-muted/20 hover:bg-muted/40 transition-colors text-center border-t border-border/40 disabled:opacity-60">
                {loadingMoreMsgs ? tr('Đang tải...')
                  : msgResults.length > messagesPage * PAGE_SIZE
                    ? trx('Tải thêm ({{v1}} còn lại)', { v1: `${msgResults.length - messagesPage * PAGE_SIZE}${msgHasMore ? '+' : ''}` })
                    : tr('Tải thêm')}
              </button>
            )}
          </>
        )}

        {/* Empty state */}
        {isEmpty && (
          <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
            <svg width="2.5rem" height="2.5rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="mb-3 opacity-30">
              <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
            </svg>
            <p className="text-sm">{tr('Không tìm thấy kết quả')}</p>
            <p className="text-xs mt-1 opacity-60">"{query}"</p>
          </div>
        )}

        {/* Initial state */}
        {!query.trim() && !searching && (
          <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
            <svg width="2.5rem" height="2.5rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="mb-3">
              <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
            </svg>
            <p className="text-sm">{tr('Nhập từ khoá để tìm kiếm')}</p>
          </div>
        )}
      </div>

      {/* Add-friend compose modal */}
      {addFriendModal && (
        <AddFriendModal
          displayName={addFriendModal.displayName}
          avatar={addFriendModal.avatar}
          sending={sendingFriendReq}
          onConfirm={async (msg) => {
            const targetZaloId = phoneResult?._searchZaloId || activeAccountId;
            const acc = allAccounts.find(a => a.zalo_id === targetZaloId);
            if (!acc) return;
            setSendingFriendReq(true);
            try {
              await ipc.zalo?.sendFriendRequest({
                auth: buildZaloAuth(acc, targetZaloId),
                userId: addFriendModal.userId,
                msg,
              });
              setPhoneResult((p: any) => p?.uid === addFriendModal.userId ? { ...p, _sentRequest: true } : p);
              setAddFriendModal(null);
            } catch (err: any) {
              showNotification(tr('Gửi lời mời thất bại: {{v1}}', { v1: (err?.message || err) }), 'error');
            } finally {
              setSendingFriendReq(false);
            }
          }}
          onClose={() => !sendingFriendReq && setAddFriendModal(null)}
        />
      )}
    </div>
  );
}

