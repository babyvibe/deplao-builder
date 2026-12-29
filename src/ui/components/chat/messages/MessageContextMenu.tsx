import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import ipc from '@/lib/ipc';
import type { ChannelCapability } from '@/../configs/channels/channelConfig';
import { CalendarIcon, CheckSquareIcon, ClipboardListIcon, CloudIcon, FileTextIcon, GlobeIcon, HeartIcon, MessageCircleIcon, ReplyIcon, StarIcon } from '@/components/common/icons';
import { getForwardBlockReason } from '@/lib/chat/forward/forwardSupport';
import { copyImageToClipboard } from '@/lib/chat/media/copyImage';
import { writeClipboardText } from '@/lib/app/clipboard';
import Logger from '../../../../utils/Logger';
import { fileOnThisMachine } from '@/lib/media/employeeMediaSync';
import { ensureMessageImage } from '@/lib/media/ensureMessageImage';
import { isFacebookPage, isZalo } from '@/lib/channels/channelHelper';
import { downloadFbpFile, fbpFiles } from '@/lib/facebookPage/fbpFiles';
import { isFbpCommentThread } from '@/lib/facebookPage/fbpComments';
import { FbpCommentMenuItems } from '../facebookPage/comments/FbpCommentMenuItems';
import { showInPost, targetOfMessage, writeInPrivate } from '../facebookPage/comments/fbpCommentActions';
import TelegramReadReceipts, { type ReadReceiptPerson } from '../telegram/messages/TelegramReadReceipts';
import { ReactionGrid } from './reactions/ReactionPicker';
import { displayReactionEmoji } from './reactions/ReactionComponents';
import { sameReaction, ZALO_QUICK_REACTIONS } from '@/lib/chat/reactions/reactionChoices';
import {
  isTranslationShown, toggleMessageTranslation, translationKey, translationSource, useMessageTranslationStore,
} from '@/lib/chat/translate/messageTranslation';
import { useChatDisplayStore } from '@/store/chat/chatDisplayStore';
import { scalePx } from '@/lib/app/uiScale';
import { tr } from '../../../../shared/i18n';
import { canEditWaMessage, canRevokeWaMessage } from '../whatsapp/waMessageView';
import { canEditIgMessage } from '../instagram/igMessageView';
import {
  canCopyImage, isLinkMsg, menuCopyText, menuDefaultFilename, menuLocalPath, menuMediaKind, menuRemoteUrl,
} from './messageMenuMedia';
import { MessageMenuItem as MenuItem } from './MessageMenuItem';


interface MessageContextMenuProps {
  x: number;
  y: number;
  msg: any;
  /** Album: the photo that was right-clicked (image actions + star act on it, like Zalo). */
  mediaMsg?: any;
  /** Album: every message of it ("Dịch" translates its caption, which sits on one of the photos). */
  albumMsgs?: readonly any[] | null;
  /** Text selected in the chat when the message was right-clicked: Sao chép copies it instead of the whole message. */
  selectionText?: string;
  /** The picture the chat shows under the pointer: Copy hình ảnh falls back to it when the file and the link cannot be read. */
  imageSrc?: string;
  isSent: boolean;
  isGroupAdmin?: boolean; // group owner / deputy can recall a member's message
  channelCap?: ChannelCapability;
  onClose: () => void;
  onReply: (msg: any) => void;
  onForward: (msg: any) => void;
  onSelectMessages?: (msg: any) => void;
  onUndo: (msg: any) => void;
  onDelete: (msg: any) => void;
  onDeleteFromDb?: (msg: any) => void;
  onReact: (msg: any, reaction: string) => void;
  /** Remove my own reaction (click the selected reaction again) */
  onCancelReact?: (msg: any) => void;
  /** Reactions per channel (lib/chat/reactions/reactionChoices): `quick` is shown directly; if there are more → a button expands into a grid (Telegram) */
  reactionChoices?: { quick: string[]; all: string[] };
  myReaction?: string | null;
  /**
   * Zalo ('add'): every pick adds +1, the ✕ at the end removes all your reactions (like Zalo's bar). Others ('toggle', default):
   * picking your own reaction again removes it.
   */
  reactionMode?: 'add' | 'toggle';
  /** Telegram: the "N cảm xúc" line (who reacted) when the message has reactions. */
  reactionTotal?: number;
  onShowReactions?: (msg: any) => void;
  onPin?: (msg: any) => void;
  onEdit?: (msg: any) => void;
  /** "Tin đánh dấu" (starred messages): current state of the targeted message + toggle. */
  isStarred?: boolean;
  onToggleStar?: (msg: any) => void;
  /** Send a copy of the message to My Documents (Zalo Cloud "My Documents"; Telegram Saved Messages). */
  onSaveToMyDocuments?: (msg: any) => void;
  /** Task management: create an appointment from the message (date/time read from the message, reminder when due); only passed when an appointment can be created. */
  onAddToCalendar?: (msg: any) => void;
  /** Task management: save the message to Notes; only passed when a note can be created. */
  onSaveToNote?: (msg: any) => void;
  /** The notes of this conversation (notes panel): the message (album: all its photos) goes into the note being written. */
  onAddToConversationNote?: (msg: any) => void;
  /** Task management: create a task from the message (its text + image become the task content); only passed when a task can be created. */
  onCreateTask?: (msg: any) => void;
  showNotification?: (msg: string, type: 'success' | 'error' | 'info') => void;
  /** Recalled message: only local actions remain (copy, save image/file, mark, remove from app); all platform sync actions are hidden. */
  recalled?: boolean;
  /** Read-only message with its reason (the old group of an upgraded Telegram supergroup): local actions only, like a recalled one. */
  readOnlyNote?: string;
  /** Telegram, message I sent (≤ 7 days): the "Đã xem" (Seen) row at the bottom of the menu. ChatWindow only passes it when the message qualifies. */
  readReceipts?: { accountId: string; resolvePerson: (userId: string) => ReadReceiptPerson | null };
}

/** Default when the caller does not pass reactionChoices (Zalo: exactly the reaction types Zalo supports; 😆 / 😯 are sent as ❤️). */
const QUICK_REACTIONS = ZALO_QUICK_REACTIONS;

// ─── Component ───────────────────────────────────────────────────────────────

export default function MessageContextMenu({
  x, y, msg, mediaMsg, albumMsgs, selectionText, imageSrc, isSent, isGroupAdmin, channelCap, onClose, onReply, onForward, onSelectMessages, onUndo, onDelete, onDeleteFromDb, onReact, onPin, onEdit,
  isStarred, onToggleStar, onSaveToMyDocuments, onAddToCalendar, onSaveToNote, onAddToConversationNote, onCreateTask, showNotification, recalled = false, readOnlyNote, readReceipts,
  onCancelReact, reactionChoices, myReaction = null, reactionMode = 'toggle', reactionTotal = 0, onShowReactions,
}: MessageContextMenuProps) {
  const quickReactions = reactionChoices?.quick ?? QUICK_REACTIONS;
  const allReactions = reactionChoices?.all ?? QUICK_REACTIONS;
  const canExpandReactions = allReactions.length > quickReactions.length;
  // Telegram: expand the reaction row into a full grid (instead of menu items, as in Telegram)
  const [reactionsExpanded, setReactionsExpanded] = useState(false);
  const addsOnly = reactionMode === 'add';
  const pickReaction = (emoji: string) => {
    if (!addsOnly && onCancelReact && sameReaction(emoji, myReaction)) onCancelReact(msg);
    else onReact(msg, emoji);
    onClose();
  };
  // Actions synced to the platform (react, reply, forward, pin, edit, recall, delete on Zalo…)
  const platform = !recalled && !readOnlyNote;
  // A comment under a post of a Facebook Page: public, with actions of its own
  const isComment = isFacebookPage(msg?.channel) && isFbpCommentThread(msg.thread_id);
  const comment = isComment && platform ? targetOfMessage(msg) : null;
  const menuRef = useRef<HTMLDivElement>(null);
  const saveTriggerRef = useRef<HTMLButtonElement>(null);
  const saveCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saveMenuPos, setSaveMenuPos] = useState<{ left: number; top: number } | null>(null);
  const clearSaveTimer = () => {
    if (saveCloseTimerRef.current) {
      clearTimeout(saveCloseTimerRef.current);
      saveCloseTimerRef.current = null;
    }
  };
  const openSaveMenu = () => {
    clearSaveTimer();
    const rect = saveTriggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const subWidth = scalePx(224);
    const subHeight = scalePx(176);
    const gap = scalePx(4);
    const pad = scalePx(8);
    const fitsRight = rect.right + gap + subWidth + pad <= window.innerWidth;
    const left = fitsRight
      ? rect.right + gap
      : Math.max(pad, rect.left - gap - subWidth);
    const topPos = Math.max(pad, Math.min(rect.top - scalePx(4), window.innerHeight - subHeight - pad));
    setSaveMenuPos({ left, top: topPos });
  };
  const scheduleCloseSaveMenu = () => {
    clearSaveTimer();
    saveCloseTimerRef.current = setTimeout(() => setSaveMenuPos(null), 140);
  };
  useEffect(() => () => clearSaveTimer(), []);
  // Image actions (copy / save / folder) and the star target the right-clicked album photo
  const target = mediaMsg || msg;
  // "Dịch" / "Ẩn bản dịch" (Cài đặt → Hội thoại → Dịch tin nhắn): the translation shows under the text or the caption
  // (photo / album / video / file, what was typed with a Zalo link); messages with no text have no "Dịch"
  const translateLang = useChatDisplayStore(s => s.translateLang);
  const translation = translationSource(msg, albumMsgs);
  const translationKeyOf = translation ? translationKey(translation.msg, translateLang) : '';
  const translationShown = useMessageTranslationStore(s => !!translationKeyOf && isTranslationShown(s.items[translationKeyOf]));

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [onClose]);

  // Keep the whole menu inside the viewport (its height depends on the items shown)
  const [top, setTop] = useState(() => Math.min(y, window.innerHeight - scalePx(360)));
  useLayoutEffect(() => {
    const height = menuRef.current?.offsetHeight || 0;
    if (height) setTop(Math.max(scalePx(8), Math.min(y, window.innerHeight - height - scalePx(8))));
  }, [y, reactionsExpanded]);
  const menuWidth = scalePx(reactionsExpanded ? 296 : canExpandReactions ? 256 : 224);
  const style: React.CSSProperties = {
    position: 'fixed',
    left: Math.max(scalePx(8), Math.min(x, window.innerWidth - menuWidth - scalePx(8))),
    top,
    width: menuWidth,
    zIndex: 9999,
  };

  // Picture / video / file / voice message, by the rules the chat draws it with (messageMenuMedia)
  const kind = menuMediaKind(target);
  const isLink = isLinkMsg(msg);
  const isMedia = kind === 'image';
  const localPath = kind ? menuLocalPath(target, kind) : '';
  const remoteUrl = kind ? menuRemoteUrl(target, kind) : '';
  const defaultName = kind ? menuDefaultFilename(target, kind, localPath) : '';
  // Copy hình ảnh: pictures, and files that are pictures (a screenshot sent as a file); the picture shown under the pointer is the
  // last resort (employee machine, WhatsApp photo kept only in the chat's cache)
  const copyImage = canCopyImage(target, kind);
  const shownImage = isMedia ? imageSrc : undefined;

  /** The copy on this machine. A Facebook Page file that is not here yet is brought first: Facebook's link runs out. */
  const localCopy = async (): Promise<string> => {
    if (localPath || !kind || !isFacebookPage(target?.channel)) return localPath;
    if (kind !== 'image') showNotification?.(tr('Đang tải tệp từ Facebook…'), 'info');
    const got = await downloadFbpFile(msg, target.fbp_file_index ?? fbpFiles(msg)[0]?.index ?? 0);
    return 'path' in got ? got.path : '';
  };

  // Copy: the selection, the text sent with a picture / video / file, or the text of a text / link message
  const copyText = menuCopyText(msg, { target, albumMsgs, selectionText });
  const handleCopy = () => {
    onClose();
    if (!copyText) return;
    const location = !selectionText && msg?.msg_type === 'chat.location.new';
    writeClipboardText(copyText).then(
      () => showNotification?.(location ? tr('Đã sao chép vị trí + link Maps') : tr('Đã sao chép'), 'success'),
      (err: any) => {
        Logger.warn(`[chat] copy failed: ${err?.message || err}`);
        showNotification?.(tr('Không sao chép được'), 'error');
      },
    );
  };

  // Copy the link URL to the clipboard (link messages only)
  const handleCopyLink = () => {
    onClose();
    let url = '';
    try {
      const p = JSON.parse(msg.content || '{}');
      url = String(p?.href || p?.title || '').trim();
    } catch { /* not a link card */ }
    if (!url) return;
    writeClipboardText(url).then(
      () => showNotification?.(tr('Đã sao chép link'), 'success'),
      (err: any) => {
        Logger.warn(`[chat] copy link failed: ${err?.message || err}`);
        showNotification?.(tr('Không sao chép được link'), 'error');
      },
    );
  };

  // Copy the image straight to the clipboard: does not open the viewer / browser
  const handleCopyImage = async () => {
    onClose();
    if (!localPath && !remoteUrl && !shownImage) { showNotification?.(tr('Không có ảnh để sao chép'), 'error'); return; }
    try {
      await copyImageToClipboard({ localPath: await localCopy() || undefined, remoteUrl: remoteUrl || undefined, fallbackSrc: shownImage || undefined });
      showNotification?.(tr('Đã sao chép ảnh vào clipboard'), 'success');
    } catch (e: any) {
      showNotification?.(tr('Không thể sao chép ảnh: {{v1}}', { v1: (e?.message || tr('Lỗi không xác định')) }), 'error');
    }
  };

  // Open the folder containing the file/image (employee machine: download the Boss's copy to this machine first). A Zalo image the Boss machine has not saved (link only) →
  // ask the Boss to save it first: before, this showed "File chưa được tải về máy" (File not downloaded to this machine).
  const handleShowInFolder = async () => {
    onClose();
    let path = await localCopy();
    if (!path && isMedia && isZalo(target?.channel)) {
      const saved = await ensureMessageImage(target);
      if (saved.success && saved.newLocalPath) path = saved.newLocalPath;
    }
    const onThisMachine = await fileOnThisMachine(path, kind === 'video' ? 'video' : isMedia ? 'image' : 'file');
    if (onThisMachine) {
      await ipc.file?.showItemInFolder(onThisMachine);
    } else {
      showNotification?.(tr('File chưa được tải về máy'), 'info');
    }
  };

  // Save to this machine via dialog
  const handleSaveAs = async () => {
    onClose();
    const path = await localCopy();
    // Nothing saved here and no link that opens (a Telegram file not downloaded yet, WhatsApp's encrypted link)
    if (!path && !remoteUrl) { showNotification?.(tr('File chưa được tải về máy'), 'info'); return; }
    try {
      const res = await ipc.file?.saveAs({ localPath: path || undefined, remoteUrl: remoteUrl || undefined, defaultName });
      if (res?.canceled) return;
      if (res?.success) {
        showNotification?.(tr('Đã lưu file thành công'), 'success');
      } else {
        showNotification?.(tr('Lỗi lưu file: {{v1}}', { v1: (res?.error || '') }), 'error');
      }
    } catch (e: any) {
      showNotification?.(tr('Lỗi: {{message}}', { message: e.message }), 'error');
    }
  };

  return (
    <div ref={menuRef} style={style}
      className="max-h-[calc(100vh-1rem)] overflow-y-auto bg-popover border border-border rounded-xl shadow-2xl py-1 text-sm select-none">
      {(recalled || readOnlyNote) && (
        <div className="px-4 py-2 text-11 leading-snug text-muted-foreground border-b border-border">
          {!recalled ? readOnlyNote : isComment ? tr('Bình luận đã bị xoá · chỉ thao tác trên máy này') : tr('Tin đã thu hồi · chỉ thao tác trên máy này')}
        </div>
      )}
      {/* Quick reactions per channel; Telegram: the ⌄ button opens the full reaction grid of the conversation */}
      {platform && (channelCap?.supportsReaction ?? true) && quickReactions.length > 0 && msg?.msg_type !== 'fb.poll' && (
        reactionsExpanded ? (
          <ReactionGrid emojis={allReactions} myEmoji={myReaction} onPick={pickReaction} />
        ) : (
          <div className="flex items-center justify-around px-2 py-2 border-b border-border">
            {quickReactions.map((emoji) => (
              <button key={emoji}
                onClick={() => pickReaction(emoji)}
                className={`text-xl leading-none p-0.5 rounded-lg hover:scale-125 transition-transform ${!addsOnly && sameReaction(emoji, myReaction) ? 'bg-muted ring-1 ring-primary' : ''}`}
                title={!addsOnly && sameReaction(emoji, myReaction) ? tr('Bấm lần nữa để gỡ') : displayReactionEmoji(emoji)}>
                {displayReactionEmoji(emoji)}
              </button>
            ))}
            {/* Zalo: ✕ removes all your reactions on the message, like Zalo's bar */}
            {addsOnly && myReaction && onCancelReact && (
              <button
                type="button"
                data-remove-reactions=""
                onClick={() => { onCancelReact(msg); onClose(); }}
                className="w-7 h-7 shrink-0 flex items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                title={tr('Gỡ cảm xúc của bạn')}
                aria-label={tr('Gỡ cảm xúc của bạn')}
              >
                <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            )}
            {canExpandReactions && (
              <button
                type="button"
                onClick={() => setReactionsExpanded(true)}
                className="w-8 h-8 shrink-0 flex items-center justify-center rounded-full bg-muted hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
                title={tr('Xem tất cả cảm xúc')}
                aria-label={tr('Xem tất cả cảm xúc')}
              >
                <svg width="1.125rem" height="1.125rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
            )}
          </div>
        )
      )}
      {/* Reaction grid open: hide the menu items (as in Telegram) */}
      {!reactionsExpanded && (<>

      {/* Telegram: who reacted ("N cảm xúc"), like Telegram's right-click menu */}
      {platform && onShowReactions && reactionTotal > 0 && (
        <MenuItem icon={<HeartIcon className="w-4 h-4" />} label={tr('{{count}} cảm xúc', { count: reactionTotal })}
          onClick={() => { onShowReactions(msg); onClose(); }} />
      )}

      {platform && (channelCap?.supportsReply ?? true) && (
        <MenuItem icon={<ReplyIcon className="w-4 h-4" />} label={tr('Trả lời')} onClick={() => { onReply(msg); onClose(); }} />
      )}
      {comment?.privateReply === 'can' && (
        <MenuItem
          icon={<MessageCircleIcon className="size-4" />} label={tr('Nhắn riêng')} title={tr('Gửi một tin vào Messenger của khách, không ai khác thấy')}
          onClick={() => { writeInPrivate(comment); onClose(); }}
        />
      )}
      {/* Calls, polls, notification cards, OA news, system messages… cannot be forwarded (Zalo does not allow it either) */}
      {platform && (channelCap?.supportsForward ?? true) && !getForwardBlockReason(msg) && (
        <MenuItem icon="↪" label={tr('Chuyển tiếp')} onClick={() => { onForward(msg); onClose(); }} />
      )}
      {/* Send a copy of the message to My Documents, like "Tuỳ chọn khác › Lưu vào My Documents" (Other options › Save to My Documents) in Zalo (Telegram: Saved Messages) */}
      {platform && onSaveToMyDocuments && !getForwardBlockReason(target) && (
        <MenuItem icon={<CloudIcon className="w-4 h-4" />} label={tr('Lưu vào My Documents')} onClick={() => { onSaveToMyDocuments(target); onClose(); }} />
      )}
      {platform && onSelectMessages && (
        <MenuItem icon={<CheckSquareIcon className="size-4" />} label={tr('Chọn tin nhắn')} onClick={() => { onSelectMessages(msg); onClose(); }} />
      )}

      {/* Copy text: the selection the menu was opened on, the text sent with a picture / video / file ("Sao chép chữ", next to
          Copy hình ảnh), or the text of a text / link message */}
      {!!copyText && (
        <MenuItem icon={<ClipboardListIcon className="w-4 h-4" />} label={kind ? tr('Sao chép chữ') : tr('Sao chép')} onClick={handleCopy} />
      )}

      {/* Translate the text or the caption (Google Translate, through main) */}
      {!recalled && translation && (
        <MenuItem
          icon={<GlobeIcon className="w-4 h-4" />}
          label={translationShown ? tr('Ẩn bản dịch') : tr('Dịch')}
          onClick={() => { toggleMessageTranslation(msg, translateLang, albumMsgs); onClose(); }}
        />
      )}

      {/* Copy link: link messages only */}
      {isLink && (
        <MenuItem
          icon={
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round" strokeLinejoin="round">
              <path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"/>
              <path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/>
            </svg>
          }
          label={tr('Sao chép link')}
          onClick={handleCopyLink}
        />
      )}

      {/* Copy image to the clipboard: pictures and picture files, not videos */}
      {copyImage && (
        <MenuItem
          icon={
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>
            </svg>
          }
          label={tr('Copy hình ảnh')}
          onClick={handleCopyImage}
        />
      )}

      {/* Open in folder: files, images, videos, voice messages */}
      {!!kind && (
        <MenuItem
          icon={
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/>
            </svg>
          }
          label={tr('Mở trong thư mục')}
          onClick={handleShowInFolder}
        />
      )}

      {/* Save to this machine: files, images, videos, voice messages */}
      {!!kind && (
        <MenuItem
          icon={
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/>
              <polyline points="7 10 12 15 17 10"/>
              <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
          }
          label={tr('Lưu về máy')}
          onClick={handleSaveAs}
        />
      )}

      {/* Pin message */}
      {platform && (channelCap?.supportsPin ?? true) && onPin && (
        <MenuItem
          icon={
            <svg width="1rem" height="1rem" viewBox="0 0 24 24" fill="none"
                 stroke="currentColor" strokeWidth="2"
                 strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 3l7 7"/>
              <path d="M11 6l7 7"/>
              <path d="M7 10l7 7"/>
              <path d="M3 21l6-6"/>
            </svg>
          }
          label={tr('Ghim tin nhắn')}
          onClick={() => { onPin(msg); onClose(); }}
        />
      )}

      {/* Starred message (like Zalo): see it again in the menu ⋮ → "Tin đánh dấu" */}
      {onToggleStar && (
        <MenuItem
          icon={<StarIcon className="w-4 h-4" />}
          label={isStarred ? tr('Bỏ đánh dấu tin nhắn') : tr('Đánh dấu tin nhắn')}
          onClick={() => { onToggleStar(target); onClose(); }}
        />
      )}

      {/* Task management & notes: grouped into a single submenu when 2+ actions are available */}
      {(() => {
        const saveItems: Array<{ key: string; icon: React.ReactNode; label: string; onClick: () => void }> = [];
        if (onCreateTask) saveItems.push({ key: 'task', icon: <CheckSquareIcon className="w-4 h-4" />, label: tr('Tạo task'), onClick: () => { onCreateTask(msg); onClose(); } });
        if (onAddToCalendar) saveItems.push({ key: 'calendar', icon: <CalendarIcon className="w-4 h-4" />, label: tr('Thêm vào lịch'), onClick: () => { onAddToCalendar(msg); onClose(); } });
        if (onAddToConversationNote) saveItems.push({ key: 'conv-note', icon: <FileTextIcon className="w-4 h-4" />, label: tr('Thêm vào ghi chú hội thoại'), onClick: () => { onAddToConversationNote(msg); onClose(); } });
        if (onSaveToNote) saveItems.push({ key: 'work-note', icon: <FileTextIcon className="w-4 h-4" />, label: tr('Lưu vào ghi chú công việc'), onClick: () => { onSaveToNote(msg); onClose(); } });
        if (saveItems.length === 0) return null;
        if (saveItems.length === 1) {
          const only = saveItems[0];
          return <MenuItem icon={only.icon} label={only.label} onClick={only.onClick} />;
        }
        return (
          <div onMouseEnter={openSaveMenu} onMouseLeave={scheduleCloseSaveMenu}>
            <button
              ref={saveTriggerRef}
              type="button"
              aria-haspopup="menu"
              aria-expanded={!!saveMenuPos}
              onClick={() => (saveMenuPos ? setSaveMenuPos(null) : openSaveMenu())}
              className={`w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-13 transition-colors ${saveMenuPos ? 'bg-muted text-foreground' : 'text-foreground/90 hover:bg-muted'}`}
            >
              <span className="w-5 flex items-center justify-center flex-shrink-0 text-muted-foreground">
                <ClipboardListIcon className="w-4 h-4" />
              </span>
              <span className="flex-1 truncate">{tr('Lưu vào…')}</span>
              <svg className="size-3.5 shrink-0 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
            {saveMenuPos && (
              <div
                role="menu"
                onMouseEnter={clearSaveTimer}
                onMouseLeave={scheduleCloseSaveMenu}
                style={{ position: 'fixed', left: saveMenuPos.left, top: saveMenuPos.top, width: scalePx(224), zIndex: 10000 }}
                className="bg-popover border border-border rounded-xl shadow-2xl py-1 text-sm select-none"
              >
                {saveItems.map(item => (
                  <MenuItem key={item.key} icon={item.icon} label={item.label} onClick={item.onClick} />
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* Edit message: only for sent text messages on channels that support it */}
      {platform && isSent && onEdit && (channelCap?.supportsEdit ?? false) && (msg.msg_type === 'text' || msg.msg_type === 'chat.text') && !kind
        && (msg.channel !== 'whatsapp' || canEditWaMessage(msg)) && (msg.channel !== 'instagram' || canEditIgMessage(msg)) && (
        <MenuItem
          icon={
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/>
              <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/>
            </svg>
          }
          label={tr('Sửa tin nhắn')}
          onClick={() => { onEdit(msg); onClose(); }}
        />
      )}

      {platform && (channelCap?.supportsUnsend ?? true) && isSent && (msg.channel !== 'whatsapp' || canRevokeWaMessage(msg)) && (
        <MenuItem icon="↺" label={tr('Thu hồi tin nhắn')} onClick={() => { onUndo(msg); onClose(); }} danger />
      )}
      {platform && (channelCap?.supportsUnsend ?? true) && !isSent && isGroupAdmin && msg.channel !== 'instagram' && (msg.channel !== 'whatsapp' || canRevokeWaMessage(msg, { isGroupAdmin })) && (
        <MenuItem
          icon="↺"
          label={tr('Xoá tin nhắn của thành viên')}
          onClick={() => { onUndo(msg); onClose(); }}
          danger
        />
      )}
      {comment && <FbpCommentMenuItems target={comment} onShowPost={() => showInPost(comment)} onEdit={onEdit && (() => onEdit(msg))} onClose={onClose} />}
      {platform && !isComment && <MenuItem icon="↺" label={tr('Xóa (chỉ mình tôi)')} onClick={() => { onDelete(msg); onClose(); }} danger />}
      {onDeleteFromDb && (
        <MenuItem
          icon={
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round" strokeLinejoin="round">
              <polyline points="3 6 5 6 21 6"/>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
              <path d="M10 11v6"/><path d="M14 11v6"/>
              <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
            </svg>
          }
          label={tr('Xóa vĩnh viễn khỏi app')}
          onClick={() => { onDeleteFromDb(msg); onClose(); }}
          danger
        />
      )}
      {readReceipts && <TelegramReadReceipts accountId={readReceipts.accountId} msg={msg} resolvePerson={readReceipts.resolvePerson} />}
      </>)}
    </div>
  );
}
