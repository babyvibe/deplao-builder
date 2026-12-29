/**
 * One post of a Page: the post on top, its comments below, the box that writes in public at the bottom. A private message and a change to a
 * comment get a dialog of their own, so that neither can be taken for an answer everybody reads. One mount shows one post.
 */
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { CheckIcon, ExternalLinkIcon, ImageIcon, RefreshIcon } from '@/components/common/icons';
import { Button, EmptyState, Tooltip } from '@/components/ui';
import { noteDropImages, readNoteDrop } from '@/lib/chat/notes/noteImageInput';
import { postFacts } from '@/lib/facebookPage/fbpComments';
import { fbpIpc } from '@/lib/facebookPage/fbpIpc';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore, type ContactItem } from '@/store/chat/chatStore';
import { fbpThreadKey, useFbpPostStore, type FbpPendingComment, type FbpPostsView } from '@/store/facebookPage/fbpPostStore';
import type { FbpPost, FbpStoredComment } from '../../../../../models/facebookPage/comments';
import { fbpCommentThreadId } from '../../../../../shared/facebookPage/ids';
import { tr } from '../../../../../shared/i18n';
import MediaViewerOnTop from '../../media/MediaViewerOnTop';
import { TextWithMentions } from '../../messages/ChatWindowBubbles';
import { useReactionHoverPicker } from '../../messages/reactions/MessageReactionCorner';
import { openOnFacebook } from '../comments/fbpCommentActions';
import { Face, type CommentActs, type Who } from './CommentRow';
import { CommentTextDialog, type CommentTask } from './CommentTextDialog';
import { CommentTree } from './CommentTree';
import { FoldedText } from './FoldedText';
import { PostComposer } from './PostComposer';
import { sendAgain, throwAway } from './postWriting';
import { usePost } from './usePost';

const NONE: FbpPendingComment[] = [];
const COLUMN = 'mx-auto w-full max-w-[42rem]';

/** Somebody waits under this post: one of its conversations is unread. There may be thousands: they are looked through only when they changed. */
export function unreadUnder(postId: string): (rows: ContactItem[] | undefined) => boolean {
  const start = fbpCommentThreadId(postId, '');
  let seen: ContactItem[] | undefined;
  let found = false;
  return (rows) => {
    if (rows !== seen) {
      seen = rows;
      found = !!rows?.some((row) => row.contact_id.startsWith(start) && (row.unread_count > 0 || !!row.marked_unread));
    }
    return found;
  };
}

function PostHead({ accountId, post, page, refreshing, onRefresh, onPicture }: {
  accountId: string; post: FbpPost; page: Who; refreshing: boolean; onRefresh: () => void; onPicture: (src: string) => void;
}) {
  const [broken, setBroken] = useState('');
  const [marking, setMarking] = useState(false);
  const isUnread = useMemo(() => unreadUnder(post.id), [post.id]);
  const waiting = useChatStore((s) => isUnread(s.contacts[accountId]));

  const markRead = async () => {
    setMarking(true);
    const res = await fbpIpc.markPostRead({ accountId, postId: post.id }).catch((err: any) => ({ success: false as const, error: String(err?.message || err) }));
    setMarking(false);
    if ('error' in res) useAppStore.getState().showNotification(tr('Chưa đánh dấu đã đọc được: {{reason}}', { reason: res.error || tr('Lỗi không xác định') }), 'error');
  };

  return (
    <article>
      <div className="flex items-center gap-2">
        <Face who={page} />
        <div className="min-w-0 flex-1">
          <p className="pv-name truncate text-sm font-semibold text-foreground">{page.name}</p>
          <p className="truncate text-xs tabular-nums text-muted-foreground">{postFacts(post)}</p>
        </div>
        {(waiting || (!post.isRead && post.comments > 0)) && (
          <Button size="sm" variant="secondary" leftIcon={<CheckIcon className="size-4" />} loading={marking} onClick={() => void markRead()}>{tr('Đánh dấu đã đọc')}</Button>
        )}
        <Tooltip content={tr('Tải lại từ Facebook')} side="bottom">
          <Button size="icon-sm" variant="ghost" aria-label={tr('Tải lại từ Facebook')} loading={refreshing} onClick={onRefresh}>{!refreshing && <RefreshIcon className="size-4" />}</Button>
        </Tooltip>
        {post.link && (
          <Tooltip content={tr('Mở trên Facebook')} side="bottom">
            <Button size="icon-sm" variant="ghost" aria-label={tr('Mở trên Facebook')} onClick={() => openOnFacebook(post.link)}><ExternalLinkIcon className="size-4" /></Button>
          </Tooltip>
        )}
      </div>
      {post.text && (
        <div className="mt-3 text-sm text-foreground"><FoldedText text={post.text}><TextWithMentions text={post.text} channel="facebook_page" /></FoldedText></div>
      )}
      {post.picture && broken !== post.picture && (
        // One height for every picture: the comments below stay where they are when it has loaded
        <button type="button" title={tr('Xem ảnh')} onClick={() => onPicture(post.picture)} className="mt-3 block max-w-full cursor-zoom-in rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          <img src={post.picture} alt={tr('Ảnh của bài viết')} referrerPolicy="no-referrer" onError={() => setBroken(post.picture)} className="block h-64 max-w-full rounded-xl object-contain" />
        </button>
      )}
    </article>
  );
}

/** A picture that is dragged over the post; text being moved is left alone. */
const carriesPicture = (e: DragEvent): boolean => Array.from(e.dataTransfer.types).some((type) => type === 'Files' || type === 'text/uri-list');

export function PostView({ view, page }: { view: FbpPostsView; page: Who }) {
  const { accountId, postId, commentId = '' } = view;
  const shown = usePost(view);
  const { post, state, branches, reload, react, renewPictures, loadAnswers } = shown;
  const pending = useFbpPostStore((s) => s.writing[fbpThreadKey(accountId, postId)]) ?? NONE;
  const [answers, setAnswers] = useState<{ one: FbpStoredComment | null; turn: number }>({ one: null, turn: 0 });
  const [task, setTask] = useState<CommentTask | null>(null);
  const [picture, setPicture] = useState('');
  const [dropping, setDropping] = useState(false);
  const { openId, arm, scheduleClose, close } = useReactionHoverPicker();
  const takePictures = useRef<((files: Blob[]) => void) | null>(null);
  const root = useRef<HTMLDivElement>(null);

  // One object for the life of the view: the rows are memoized
  const act = useMemo<CommentActs>(() => ({
    answer: (one) => setAnswers((old) => ({ one, turn: old.turn + 1 })),
    writePrivately: (one) => setTask({ kind: 'private', one }),
    edit: (one) => setTask({ kind: 'edit', one }),
    react: (one, emoji) => { close(); void react(one, emoji); },
    armReactions: arm, leaveReactions: scheduleClose,
    showPicture: setPicture, renewPictures, loadAnswers,
    sendAgain: (one) => void sendAgain({ accountId, postId }, one),
    throwAway: (key) => throwAway({ accountId, postId }, key),
  }), [accountId, postId, react, renewPictures, loadAnswers, arm, scheduleClose, close]);

  // The comment somebody came for, as soon as it is there
  const sought = useRef(commentId);
  useEffect(() => {
    const row = sought.current && root.current?.querySelector(`[data-comment="${sought.current}"]`);
    if (!row) return;
    sought.current = '';
    row.scrollIntoView({ block: 'center' });
  }, [branches]);

  const newest = pending[pending.length - 1]?.key;
  useEffect(() => {
    if (newest) root.current?.querySelector(`[data-pending="${newest}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [newest]);

  const canWrite = state === 'ready' && !!post;
  const onDrag = (e: DragEvent) => {
    if (!canWrite || !carriesPicture(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDropping(true);
  };
  const onDrop = (e: DragEvent) => {
    if (!canWrite || !carriesPicture(e)) return;
    e.preventDefault();
    setDropping(false);
    const refuse = () => useAppStore.getState().showNotification(tr('Bình luận chỉ gửi kèm được ảnh'), 'error');
    noteDropImages(readNoteDrop(e.dataTransfer)).then((images) => {
      if (images.length) takePictures.current?.(images.map(({ blob }) => blob));
      else refuse();
    }, refuse);
  };

  return (
    <div ref={root} className="relative flex min-h-0 min-w-0 flex-1 flex-col" onDragOver={onDrag} onDrop={onDrop}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }}>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={`${COLUMN} px-4 py-4`}>
          {post && <PostHead accountId={accountId} post={post} page={page} refreshing={shown.refreshing} onRefresh={() => void reload(true)} onPicture={setPicture} />}
          {state === 'failed' ? (
            <EmptyState title={tr('Chưa mở được bài viết')} description={shown.error}
              action={<Button size="sm" variant="secondary" onClick={() => void reload()}>{tr('Thử lại')}</Button>} />
          ) : (
            <div className={post ? 'mt-4 border-t border-border' : undefined}>
              <CommentTree view={shown} pending={pending} accountId={accountId} page={page} focusId={commentId}
                answeringId={answers.one?.id || ''} pickingId={openId || ''} act={act} />
            </div>
          )}
        </div>
      </div>
      {canWrite && (
        <div className="flex-shrink-0 border-t border-border bg-card">
          <div className={COLUMN}>
            <PostComposer key={`${answers.one?.id || ''}|${answers.turn}`} accountId={accountId} postId={postId} pageName={page.name} answers={answers.one}
              autoFocus={!!answers.one} onCancelAnswer={() => setAnswers((old) => ({ one: null, turn: old.turn }))} takePictures={takePictures} />
          </div>
        </div>
      )}
      {dropping && (
        <div className="pointer-events-none absolute inset-2 z-40 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-primary bg-background/80 text-sm font-medium text-primary">
          <ImageIcon className="size-8" />
          {tr('Thả ảnh vào đây để gửi kèm bình luận')}
        </div>
      )}
      {task && <CommentTextDialog key={`${task.kind}_${task.one.id}`} accountId={accountId} task={task} onClose={() => setTask(null)} />}
      {picture && <MediaViewerOnTop images={[{ src: picture, displaySrc: picture }]} zaloId={accountId} onClose={() => setPicture('')} />}
    </div>
  );
}
