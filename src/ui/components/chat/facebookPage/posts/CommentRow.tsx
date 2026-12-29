/**
 * One comment under a post, laid out like on Facebook: who, the words, what they sent along, and one line with what the Page can do about it.
 * Rows are memoized and `act` is one object for the life of the view: a change to one comment draws that row again, not all of them.
 */
import { memo, useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { CommentIcon, MessageIcon, MoreHorizontalIcon } from '@/components/common/icons';
import PeerInitials from '@/components/common/avatars/PeerInitials';
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui';
import { cn } from '@/lib/cn';
import { postDate } from '@/lib/facebookPage/fbpComments';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import { useChatStore } from '@/store/chat/chatStore';
import { fbpThreadKey, useFbpPostStore, type FbpPendingComment } from '@/store/facebookPage/fbpPostStore';
import type { FbpStoredComment } from '../../../../../models/facebookPage/comments';
import { commentWords } from '../../../../../shared/facebookPage/commentMessage';
import { FBP_COMMENT_REACTIONS } from '../../../../../shared/facebookPage/reactions';
import { formatNumber, tr, trc } from '../../../../../shared/i18n';
import { TextWithMentions } from '../../messages/ChatWindowBubbles';
import type { MessageMenuItem } from '../../messages/MessageMenuItem';
import { formatFullDateTime } from '../../messages/MessageTime';
import { displayReactionEmoji } from '../../messages/reactions/ReactionComponents';
import { ReactionHoverPicker } from '../../messages/reactions/ReactionPicker';
import { FbpCommentMenuItems } from '../comments/FbpCommentMenuItems';
import { openCommentThread, openPrivateChat, targetOfComment, type CommentTarget } from '../comments/fbpCommentActions';
import { CommentNotes } from '../FbpMessageExtras';
import { CommentFiles } from './CommentFiles';
import { FoldedText } from './FoldedText';

export interface Who { id: string; name: string; picture: string }

export interface CommentActs {
  /** Writes under it. */
  answer: (one: FbpStoredComment) => void;
  writePrivately: (one: FbpStoredComment) => void;
  edit: (one: FbpStoredComment) => void;
  react: (one: FbpStoredComment, emoji: string) => void;
  /** The pointer rests on the reaction button of a comment, or leaves it. */
  armReactions: (commentId: string) => void;
  leaveReactions: () => void;
  showPicture: (src: string) => void;
  renewPictures: (rootId: string) => void;
  loadAnswers: (commentId: string) => Promise<void>;
  sendAgain: (one: FbpPendingComment) => void;
  throwAway: (key: string) => void;
}

/** Directly under the post, an answer, an answer to an answer. */
export type CommentLevel = 0 | 1 | 2;
const INDENT: Record<CommentLevel, string> = { 0: 'pt-4', 1: 'pl-10 pt-2', 2: 'pl-20 pt-2' };
const BUBBLE = 'relative w-fit max-w-full rounded-2xl border px-3 py-2 text-sm text-foreground';
const THEIRS = 'border-bubble-in-border bg-bubble-in';
const OURS = 'border-bubble-out-border bg-bubble-out';

const reactionName = (emoji: string): string => ({
  '👍': tr('Thích'), '❤️': trc('cảm xúc', 'Yêu thích'), '😆': 'Haha', '😮': 'Wow', '😢': tr('Buồn'), '😡': tr('Phẫn nộ'),
} as Record<string, string>)[emoji] ?? emoji;

export function Face({ who, title, onClick }: { who: Who; title?: string; onClick?: () => void }) {
  const [broken, setBroken] = useState('');
  const face = who.picture && broken !== who.picture ? (
    <img src={toLocalMediaUrl(who.picture)} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(who.picture)}
      className="size-8 rounded-full object-cover" />
  ) : <PeerInitials id={who.id} name={who.name} className="size-8 text-11" />;
  if (!onClick) return <span className="pv-avatar size-8 flex-shrink-0">{face}</span>;
  // The name beside it does the same: one stop for the Tab key is enough
  return <button type="button" tabIndex={-1} title={title} onClick={onClick} className="pv-avatar size-8 flex-shrink-0 self-start rounded-full press-sm">{face}</button>;
}

/** A word that does something, in the line under a comment. */
export function LineButton({ on = false, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { on?: boolean }) {
  return (
    <button type="button" {...rest} className={cn(
      'whitespace-nowrap rounded font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
      on ? 'text-primary' : 'text-muted-foreground hover:text-foreground', className,
    )} />
  );
}

function Reactions({ given }: { given?: Record<string, number> }) {
  const list = Object.entries(given ?? {}).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]);
  if (!list.length) return null;
  return (
    <span className="inline-flex items-center gap-1 tabular-nums" title={list.map(([emoji, count]) => `${displayReactionEmoji(emoji)} ${formatNumber(count)}`).join('   ')}>
      <span>{list.slice(0, 3).map(([emoji]) => displayReactionEmoji(emoji)).join('')}</span>
      {formatNumber(list.reduce((sum, [, count]) => sum + count, 0))}
    </span>
  );
}

const MenuRow: typeof MessageMenuItem = ({ icon, label, onClick, danger, title }) => (
  <DropdownMenuItem icon={icon} destructive={danger} title={title} onSelect={onClick}>{label}</DropdownMenuItem>
);

/** The list of conversations is loaded in part only. Asked before the menu is there, so that no row comes in under the pointer. */
const lookForChat = (accountId: string, one: FbpStoredComment): void => {
  if (!one.fromPage && one.privateReply !== 'done') void useFbpPostStore.getState().findChat(accountId, one.author.id);
};

function CommentMenu({ target, one, onEdit }: { target: CommentTarget; one: FbpStoredComment; onEdit: () => void }) {
  const loaded = useChatStore((s) => !!s.contacts[target.accountId]?.some((c) => c.contact_id === one.author.id));
  const found = useFbpPostStore((s) => !!s.chats[fbpThreadKey(target.accountId, one.author.id)]);
  const hasChat = !one.fromPage && (one.privateReply === 'done' || loaded || found);
  return (
    <>
      {one.threadId && (
        <DropdownMenuItem icon={<CommentIcon className="size-4" />} onSelect={() => openCommentThread(target.accountId, one.threadId)}>{tr('Mở hội thoại bình luận')}</DropdownMenuItem>
      )}
      {hasChat && (
        <DropdownMenuItem icon={<MessageIcon className="size-4" />} onSelect={() => openPrivateChat(target.accountId, one.author.id, one.author)}>{tr('Mở tin nhắn')}</DropdownMenuItem>
      )}
      {(one.threadId || hasChat) && <DropdownMenuSeparator />}
      <FbpCommentMenuItems target={target} onEdit={onEdit} onClose={() => {}} Item={MenuRow} />
    </>
  );
}

interface RowProps {
  accountId: string;
  one: FbpStoredComment;
  level: CommentLevel;
  page: Who;
  /** Somebody came for this one: it stands out for a moment. */
  focused: boolean;
  /** An answer to it is being written. */
  answering: boolean;
  /** The reactions to choose from are shown. */
  picking: boolean;
  act: CommentActs;
}

export const CommentRow = memo(function CommentRow({ accountId, one, level, page, focused, answering, picking, act }: RowProps) {
  const [lit, setLit] = useState(focused);
  useEffect(() => {
    if (!focused) return undefined;
    const timer = setTimeout(() => setLit(false), 2500);
    return () => clearTimeout(timer);
  }, [focused]);

  const target = targetOfComment(accountId, one);
  const who: Who = one.fromPage ? page : { ...one.author, name: one.author.name || tr('Người dùng Facebook') };
  const openThread = one.threadId && !one.fromPage ? () => openCommentThread(accountId, one.threadId) : undefined;
  const words = commentWords(one);
  const text = !!words && (
    <TextWithMentions text={words} channel="facebook_page" mentionRanges={one.mentions.map(({ id, at, length }) => ({ offset: at, length, userId: id }))} />
  );

  return (
    <div data-comment={one.id} className={cn('pv-reveal flex gap-2', INDENT[level])}>
      <Face who={who} title={tr('Mở hội thoại bình luận')} onClick={openThread} />
      <div className="min-w-0 flex-1">
        <div className={cn(BUBBLE, one.fromPage ? OURS : THEIRS, (one.hidden || !target) && 'opacity-60', answering && 'ring-1 ring-primary/50')}>
          {focused && <span aria-hidden className={cn('pointer-events-none absolute inset-0 rounded-2xl ring-2 ring-primary transition-opacity duration-500', lit ? 'opacity-100' : 'opacity-0')} />}
          {openThread
            ? <button type="button" onClick={openThread} className="pv-name block max-w-full truncate rounded text-13 font-semibold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">{who.name}</button>
            : <span className="pv-name block truncate text-13 font-semibold">{who.name}</span>}
          {text && <div className="pv-message">{target ? <FoldedText text={words}>{text}</FoldedText> : <s>{words}</s>}</div>}
        </div>
        {target && one.files.length > 0 && <CommentFiles one={one} onShow={act.showPicture} onLost={() => act.renewPictures(one.rootId || one.id)} />}
        <div className="mt-0.5 flex min-h-6 flex-wrap items-center gap-x-3 px-3 text-xs text-muted-foreground">
          <span className="tabular-nums" title={formatFullDateTime(one.at)}>{postDate(one.at)}</span>
          {!target ? <span>{tr('Đã xoá')}</span> : (
            <>
              <span className="relative inline-flex" onMouseEnter={() => act.armReactions(one.id)} onMouseLeave={act.leaveReactions}>
                {picking && (
                  <ReactionHoverPicker emojis={FBP_COMMENT_REACTIONS} myEmoji={one.own || null} align="left" onPick={(emoji) => act.react(one, emoji === one.own ? '' : emoji)} />
                )}
                <LineButton on={!!one.own} aria-pressed={!!one.own} title={one.own ? tr('Bấm lần nữa để gỡ') : tr('Giữ chuột để chọn cảm xúc khác')}
                  onClick={() => act.react(one, one.own ? '' : '👍')}>
                  {reactionName(one.own || '👍')}
                </LineButton>
              </span>
              <LineButton onClick={() => act.answer(one)}>{tr('Trả lời')}</LineButton>
              {target.privateReply === 'can' && (
                <LineButton title={tr('Gửi vào Messenger, chỉ khách đọc được')} onClick={() => act.writePrivately(one)}>{tr('Nhắn riêng')}</LineButton>
              )}
              <Reactions given={one.reactions} />
              {(one.hidden || one.edited || one.privateReply === 'done') && (
                <CommentNotes comment={{ hidden: !!one.hidden, edited: !!one.edited, answeredPrivately: one.privateReply === 'done' }} />
              )}
              <DropdownMenu align="start" trigger={(
                <button type="button" title={tr('Việc khác')} aria-label={tr('Việc khác với bình luận này')}
                  onPointerEnter={() => lookForChat(accountId, one)} onFocus={() => lookForChat(accountId, one)}
                  className="flex size-6 items-center justify-center rounded-md text-muted-foreground press-sm hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                  <MoreHorizontalIcon className="size-4" />
                </button>
              )}>
                <CommentMenu target={target} one={one} onEdit={() => act.edit(one)} />
              </DropdownMenu>
            </>
          )}
        </div>
      </div>
    </div>
  );
});

/** What the Page writes, on its way to Facebook or held back by an error. */
export const PendingRow = memo(function PendingRow({ one, level, page, act }: { one: FbpPendingComment; level: CommentLevel; page: Who; act: CommentActs }) {
  const { picture, error } = one;
  const src = picture && (picture.path ? toLocalMediaUrl(picture.path) : picture.preview);
  const line = (children: ReactNode) => <div className="mt-0.5 flex min-h-6 flex-wrap items-center gap-x-3 px-3 text-xs text-muted-foreground">{children}</div>;
  return (
    <div data-pending={one.key} className={cn('flex gap-2', INDENT[level])}>
      <Face who={page} />
      <div className="min-w-0 flex-1">
        <div className={cn(!error && 'opacity-60')}>
          <div className={cn(BUBBLE, OURS)}>
            <span className="block truncate text-13 font-semibold">{page.name}</span>
            {one.text && <span className="whitespace-pre-wrap break-words">{one.text}</span>}
          </div>
          {src && <img src={src} alt="" className="mt-1 block max-h-40 max-w-full rounded-xl bg-muted" />}
        </div>
        {error
          ? line(<>
            <span role="alert" className="min-w-0 break-words text-destructive">{tr('Chưa đăng được: {{reason}}', { reason: error })}</span>
            <LineButton onClick={() => act.sendAgain(one)}>{tr('Gửi lại')}</LineButton>
            <LineButton onClick={() => act.throwAway(one.key)}>{tr('Bỏ')}</LineButton>
          </>)
          : line(<span>{tr('Đang đăng…')}</span>)}
      </div>
    </div>
  );
});
