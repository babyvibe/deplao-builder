/** The posts of a Page to choose from: those with comments, the newest change on top, or every post it has. */
import { memo, useEffect, useState } from 'react';
import { CheckIcon, PostIcon, RefreshIcon } from '@/components/common/icons';
import { Spinner } from '@/components/common/PageLoading';
import { Button, EmptyState, SegmentedControl, Tooltip } from '@/components/ui';
import { cn } from '@/lib/cn';
import { fbpIpc } from '@/lib/facebookPage/fbpIpc';
import type { FbpPost } from '../../../../../models/facebookPage/comments';
import { tr } from '../../../../../shared/i18n';
import { PostPicture, PostWords } from './PostSummary';
import { usePostList } from './usePostList';

/** Why comments may be missing here: the account is set not to take them, or Facebook does not hand them out. */
function useNotice(accountId: string): string {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let left = false;
    fbpIpc.getCommentSettings({ accountId }).then((res) => {
      if (left || !res.success) return;
      setNotice(res.on ? res.problem : tr('Page này đang tắt nhận bình luận. Bật lại ở Cài đặt → Tài khoản.'));
    }, () => {});
    return () => { left = true; };
  }, [accountId]);
  return notice;
}

/** `picked`: the list is there to choose several; is this one of them? */
const PostRow = memo(function PostRow({ post, open, picked, onOpen }: { post: FbpPost; open: boolean; picked?: boolean; onOpen: (post: FbpPost) => void }) {
  const choosing = picked !== undefined;
  const unread = !choosing && !post.isRead && post.changedAt > 0;
  return (
    <button type="button" {...(choosing ? { role: 'checkbox', 'aria-checked': picked } : { 'aria-current': open || undefined })} onClick={() => onOpen(post)}
      className={cn('flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary', open ? 'bg-primary/10' : 'hover:bg-muted')}>
      {choosing && (
        <span aria-hidden="true" className={cn('flex size-[1.125rem] flex-shrink-0 items-center justify-center rounded border-[1.5px]', picked ? 'border-primary bg-primary text-white' : 'border-border-strong bg-field')}>
          {picked && <CheckIcon className="size-[0.8125rem] [stroke-width:3]" />}
        </span>
      )}
      <PostPicture src={post.picture} />
      <PostWords post={post} className={cn('flex-1', unread && 'font-medium')} />
      {unread && <span role="img" aria-label={tr('Có bình luận chưa đọc')} title={tr('Có bình luận chưa đọc')} className="size-2 flex-shrink-0 rounded-full bg-primary" />}
    </button>
  );
});

export function PostList({ accountId, openId, onOpen, picked }: {
  accountId: string;
  openId: string;
  onOpen: (post: FbpPost) => void;
  /** Choosing several: a press on a row (`onOpen`) puts it in or takes it out. */
  picked?: ReadonlySet<string>;
}) {
  const [all, setAll] = useState(false);
  const { posts, hasMore, state, error, loadMore, reload } = usePostList(accountId, all);
  const notice = useNotice(accountId);
  const again = <Button size="sm" variant="secondary" onClick={posts.length && hasMore ? loadMore : reload}>{tr('Thử lại')}</Button>;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-shrink-0 items-center gap-2 px-3 py-2.5">
        <SegmentedControl size="sm" className="min-w-0 flex-1" aria-label={tr('Bài viết nào')} value={all ? 'all' : 'commented'} onValueChange={(value) => setAll(value === 'all')}
          items={[{ value: 'commented', label: tr('Có bình luận') }, { value: 'all', label: tr('Tất cả bài') }]} />
        <Tooltip content={tr('Tải lại danh sách')} side="bottom">
          <Button size="icon-sm" variant="ghost" aria-label={tr('Tải lại danh sách')} disabled={state !== 'ready'} onClick={reload}><RefreshIcon className="size-4" /></Button>
        </Tooltip>
      </div>
      {notice && <p className="mx-3 mb-2 flex-shrink-0 rounded-lg bg-warning/10 px-3 py-2 text-13 text-foreground">{notice}</p>}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {posts.map((post) => <PostRow key={post.id} post={post} open={post.id === openId} picked={picked?.has(post.id)} onOpen={onOpen} />)}
        {state !== 'ready' && !posts.length && <div className="flex justify-center py-10" role="status" aria-label={tr('Đang tải bài viết')}><Spinner size={6} /></div>}
        {state === 'ready' && !posts.length && (error
          ? <EmptyState title={tr('Chưa tải được bài viết')} description={error} action={again} />
          : <EmptyState icon={<PostIcon className="size-6" />} title={all ? tr('Page chưa có bài viết') : tr('Chưa có bài viết nào có bình luận')}
            description={all ? undefined : tr('Bài mới có người bình luận sẽ hiện ở đây.')} />
        )}
        {!!posts.length && error && <div className="flex flex-col items-center gap-2 px-3 py-4 text-center text-13 text-destructive" role="alert">{error}{again}</div>}
        {!!posts.length && !error && hasMore && (
          <div className="flex justify-center pt-3">
            <Button size="sm" variant="secondary" loading={state === 'more'} onClick={loadMore}>{tr('Tải thêm bài')}</Button>
          </div>
        )}
      </div>
    </div>
  );
}
