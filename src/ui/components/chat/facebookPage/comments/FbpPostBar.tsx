/**
 * Top of a comment conversation: the post it is about, with the way to all its comments. It has the same height before the post is
 * known, because it stands above the scrolling area: growing later would move the messages.
 */
import { useEffect, useState } from 'react';
import { ExternalLinkIcon } from '@/components/common/icons';
import { Button, Tooltip } from '@/components/ui';
import { fbpThreadKey, useFbpPostStore } from '@/store/facebookPage/fbpPostStore';
import { tr } from '../../../../../shared/i18n';
import MediaViewerOnTop from '../../media/MediaViewerOnTop';
import { PostPicture, PostWords } from '../posts/PostSummary';
import { openOnFacebook, openPostOfThread } from './fbpCommentActions';

export function FbpPostBar({ accountId, threadId }: { accountId: string; threadId: string }) {
  const post = useFbpPostStore((s) => s.threads[fbpThreadKey(accountId, threadId)]?.post);
  const [viewing, setViewing] = useState(false);
  useEffect(() => {
    setViewing(false);
    void useFbpPostStore.getState().loadThread(accountId, threadId);
  }, [accountId, threadId]);

  // The list of Facebook gives a small picture, and its links end after some days: the post itself has the large one
  const renew = () => { if (post) void useFbpPostStore.getState().renewPost(accountId, post.id); };

  return (
    <div className="flex h-[4.25rem] flex-shrink-0 items-center gap-3 border-b border-border bg-card px-4">
      <PostPicture src={post?.picture || ''} onOpen={() => { setViewing(true); renew(); }} onBroken={renew} />
      {post ? <PostWords post={post} className="flex-1" /> : <span className="min-w-0 flex-1 truncate text-13 text-muted-foreground">{tr('Bài viết của Page')}</span>}
      <Button size="sm" variant="secondary" onClick={() => openPostOfThread(accountId, threadId)}>{tr('Xem cả bài viết')}</Button>
      {post?.link && (
        <Tooltip content={tr('Mở trên Facebook')} side="bottom">
          <Button size="icon-sm" variant="ghost" aria-label={tr('Mở trên Facebook')} onClick={() => openOnFacebook(post.link)}>
            <ExternalLinkIcon className="size-4" />
          </Button>
        </Tooltip>
      )}
      {viewing && post?.picture && (
        <MediaViewerOnTop images={[{ src: post.picture, displaySrc: post.picture }]} zaloId={accountId} onClose={() => setViewing(false)} />
      )}
    </div>
  );
}
