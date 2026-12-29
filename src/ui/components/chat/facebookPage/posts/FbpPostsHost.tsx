/**
 * The posts of a Page in a window over the app: a list to choose from and the chosen post, side by side when there is room. It goes away
 * when another conversation is opened (fbpPostStore.view); what was being written under a post is still there the next time.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { RenderErrorBoundary } from '@/components/app/RenderErrorBoundary';
import { AccountAvatar } from '@/components/common/accounts/AccountAvatar';
import AccountSelect from '@/components/common/accounts/AccountSelect';
import { ArrowLeftIcon, PostIcon } from '@/components/common/icons';
import { Button, Dialog, DialogClose, DialogTitle, EmptyState } from '@/components/ui';
import { useFrameRem } from '@/hooks/layout/useFrameRem';
import { isFacebookPage } from '@/lib/channels/channelHelper';
import { cn } from '@/lib/cn';
import { useAccountStore } from '@/store/accounts/accountStore';
import { postsPlace, useFbpPostStore, type FbpPostsView } from '@/store/facebookPage/fbpPostStore';
import type { FbpPost } from '../../../../../models/facebookPage/comments';
import { tr } from '../../../../../shared/i18n';
import type { Who } from './CommentRow';
import { PostList } from './PostList';
import { PostView } from './PostView';

/** From this width of the window on, the list stands beside the post. */
const SIDE_BY_SIDE_REM = 48;

export function FbpPostsHost({ activeAccountId, activeThreadId }: { activeAccountId: string | null; activeThreadId: string | null }) {
  const view = useFbpPostStore((s) => s.view);
  const here = view?.over === postsPlace(activeAccountId, activeThreadId);
  useEffect(() => {
    if (view && !here) useFbpPostStore.getState().closePosts();
  }, [view, here]);
  if (!view || !here) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) useFbpPostStore.getState().closePosts(); }} size="full" className="h-[90vh] max-w-[78rem] overflow-hidden">
      <RenderErrorBoundary name="page-posts" resetKeys={[view.visit]}>
        <PagePosts view={view} />
      </RenderErrorBoundary>
    </Dialog>
  );
}

function PagePosts({ view }: { view: FbpPostsView }) {
  const { accountId, postId } = view;
  const { openPosts } = useFbpPostStore.getState();
  const accounts = useAccountStore((s) => s.accounts);
  const pages = useMemo(() => accounts.filter((account) => isFacebookPage(account.channel)), [accounts]);
  const page = pages.find((account) => account.zalo_id === accountId);
  const { full_name: name = '', avatar_url: picture = '' } = page ?? {};
  const who = useMemo<Who>(() => ({ id: accountId, name: name || tr('Page'), picture }), [accountId, name, picture]);

  const [frame, width] = useFrameRem<HTMLDivElement>();
  const sideBySide = width >= SIDE_BY_SIDE_REM;
  const listOnTop = sideBySide || !postId;
  // Kept once it was shown: coming back from a post finds it where it was left
  const listKept = useRef(false);
  listKept.current ||= listOnTop;
  const open = useCallback((post: FbpPost) => useFbpPostStore.getState().openPosts(accountId, post.id, { post }), [accountId]);

  return (
    // The focus of the dialog starts here: in the choice of a Page or the box for comments it would look like something to fill in
    <div ref={frame} data-autofocus tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
      <header className="flex h-16 flex-shrink-0 items-center gap-2 border-b border-border pl-6 pr-4">
        {!sideBySide && !!postId && (
          <Button size="icon-sm" variant="ghost" className="-ml-2" title={tr('Về danh sách bài viết')} aria-label={tr('Về danh sách bài viết')} onClick={() => openPosts(accountId)}>
            <ArrowLeftIcon className="size-4" />
          </Button>
        )}
        <DialogTitle className="min-w-0 flex-1 truncate">{tr('Bài viết của Page')}</DialogTitle>
        {pages.length > 1 ? (
          <AccountSelect accounts={pages} value={accountId} onChange={(id) => { if (id) openPosts(id); }} controlSize="sm" align="end" triggerClassName="w-56 min-w-0" aria-label={tr('Chọn Page')} />
        ) : page && (
          <span className="flex min-w-0 items-center gap-2 text-13 text-muted-foreground"><AccountAvatar account={page} size={24} /><span className="pv-name truncate">{name}</span></span>
        )}
        <DialogClose />
      </header>
      <div className="flex min-h-0 flex-1">
        {listKept.current && (
          <div className={cn('min-h-0 flex-col', listOnTop ? 'flex' : 'hidden', sideBySide ? 'w-[22rem] flex-shrink-0 border-r border-border' : 'min-w-0 flex-1')}>
            <PostList key={accountId} accountId={accountId} openId={postId} onOpen={open} />
          </div>
        )}
        {postId ? <PostView key={view.visit} view={view} page={who} /> : sideBySide && (
          <div className="flex min-w-0 flex-1 items-center justify-center">
            <EmptyState icon={<PostIcon className="size-6" />} title={tr('Chọn một bài viết')} description={tr('Bình luận dưới bài và ô trả lời hiện ở đây.')} />
          </div>
        )}
      </div>
    </div>
  );
}
