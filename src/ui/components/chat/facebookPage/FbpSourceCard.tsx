/**
 * Where a customer's messages came from, above the line of Facebook that says so: the ad or the post they answered, with its picture and all of its
 * text, or the comment the Page answered in private. The line itself has a link only: the post is looked up when somebody sees the line for the first
 * time (services/facebookPage/comments/messageSource). The card has its height from the start, because growing later would move the messages.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AdIcon, CommentIcon, ExternalLinkIcon, PostIcon, RefreshIcon } from '@/components/common/icons';
import { Button, Tooltip } from '@/components/ui';
import { cn } from '@/lib/cn';
import { postFacts, postTitle } from '@/lib/facebookPage/fbpComments';
import { useInView } from '@/lib/media/inView';
import { fbpThreadKey, useFbpPostStore } from '@/store/facebookPage/fbpPostStore';
import type { FbpSource } from '../../../../models/facebookPage/comments';
import { missedLately, type FbpSourceEntry, type FbpSourceKind } from '../../../../shared/facebookPage/messageSource';
import { tr } from '../../../../shared/i18n';
import MediaViewerOnTop from '../media/MediaViewerOnTop';
import { TextWithMentions } from '../messages/ChatWindowBubbles';
import { openOnFacebook } from './comments/fbpCommentActions';
import { PostPicture } from './posts/PostSummary';

const KINDS = {
  ad: { Icon: AdIcon, name: () => tr('Quảng cáo') },
  post: { Icon: PostIcon, name: () => tr('Bài viết') },
  comment: { Icon: CommentIcon, name: () => tr('Bình luận của khách') },
};

const PULSE = 'animate-pulse motion-reduce:animate-none';
const Bar = ({ className }: { className: string }) => <span className={cn('block h-3 rounded bg-muted', className)} />;

interface View {
  accountId: string;
  kind: FbpSourceKind;
  /** null = still being looked up for the first time. */
  source: FbpSource | null;
  /** Said in place of a post that is not here. */
  missing: { title: string; reason: string };
  actions: ReactNode;
  openPost: () => void;
  /** Facebook's links to pictures run out after some days. */
  renew: () => void;
}

function IconAction({ name, busy = false, onClick, children }: { name: string; busy?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip content={name}>
      <Button size="icon-sm" variant="ghost" aria-label={name} loading={busy} onClick={onClick}>{!busy && children}</Button>
    </Tooltip>
  );
}

/** One line of it: a comment, or a post that is not to be had. */
function SmallCard({ kind, source, missing, actions, openPost, renew }: View) {
  const { post, ad, comment } = source ?? {};
  const { Icon, name } = KINDS[post && !comment && kind === 'comment' ? 'post' : kind];
  const row = 'flex h-full min-w-0 flex-1 items-center gap-3 pl-3 pr-1';
  if (!source) {
    return (
      <div className={cn(row, PULSE)}>
        <span className="size-14 flex-shrink-0 rounded-lg bg-muted" />
        <span className="min-w-0 flex-1 space-y-2"><Bar className="w-1/4" /><Bar className="w-3/4" /><Bar className="w-1/2" /></span>
      </div>
    );
  }
  const [words, below] = comment ? [comment.text || tr('Bình luận bằng ảnh hoặc nhãn dán'), postTitle(post)]
    : post ? [postTitle(post) || tr('Bài viết không có chữ'), postFacts(post)]
      : ad?.title ? [ad.title, ad.subtitle] : [missing.title, missing.reason];
  const body = (
    <>
      <PostPicture src={post?.picture || ad?.picture || ''} className="size-14" onBroken={renew} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Icon className="size-3.5 flex-shrink-0" /><span className="truncate">{name()}</span></span>
        <span className={cn('block truncate text-13 font-medium text-foreground', comment && 'pv-message')} title={words}>{words}</span>
        <span className="block truncate text-xs text-muted-foreground" title={below}>{below}</span>
      </span>
    </>
  );
  return (
    <>
      {post ? (
        <button type="button" onClick={openPost} aria-label={tr('Xem cả bài viết')}
          className={cn(row, 'rounded-xl text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary')}>{body}</button>
      ) : <div className={row}>{body}</div>}
      {actions}
    </>
  );
}

/** The whole post. */
function LargeCard({ accountId, kind, source, missing, actions, openPost, renew }: View) {
  const [viewing, setViewing] = useState('');
  const { post, ad } = source ?? {};
  const { Icon, name } = KINDS[kind];
  const picture = post?.picture || ad?.picture || '';
  const words = post
    ? post.text ? <TextWithMentions text={post.text} channel="facebook_page" /> : <p className="text-muted-foreground">{tr('Bài viết không có chữ')}</p>
    : ad?.title || ad?.subtitle ? <><p className="font-semibold">{ad.title}</p><p className="mt-1 text-muted-foreground">{ad.subtitle}</p></> : null;
  return (
    <>
      <div className="flex h-11 flex-shrink-0 items-center gap-2 border-b border-border pl-4 pr-1">
        <Icon className="size-4 flex-shrink-0 text-muted-foreground" />
        <span className="flex-shrink-0 text-13 font-semibold text-foreground">{name()}</span>
        <span className="min-w-0 flex-1 truncate text-xs tabular-nums text-muted-foreground">{post && postFacts(post)}</span>
        {post && <Button size="sm" variant="ghost" className="px-3" onClick={openPost}>{tr('Xem cả bài viết')}</Button>}
        {source && actions}
      </div>
      {!source ? (
        <div className={cn('flex min-h-0 flex-1 gap-3 p-3', PULSE)}>
          <span className="min-w-0 flex-[0_1_9.25rem] rounded-lg bg-muted" />
          <span className="min-w-0 flex-[1_1_12rem] space-y-3 pt-1"><Bar className="w-full" /><Bar className="w-11/12" /><Bar className="w-full" /><Bar className="w-3/4" /><Bar className="w-5/6" /></span>
        </div>
      ) : words || picture ? (
        <div className="flex min-h-0 flex-1 gap-3 p-3">
          <div className="min-w-0 flex-[0_1_9.25rem]">
            <PostPicture src={picture} className="size-full" onBroken={renew} onOpen={() => { setViewing(picture); renew(); }} />
          </div>
          {/* The rest of a long text is reached by scrolling in here; at its end the messages scroll on */}
          <div className="min-w-0 flex-[1_1_12rem] select-text overflow-y-auto pr-1 text-sm text-foreground">{words}</div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-4 text-center">
          <p className="text-sm font-medium text-foreground">{missing.title}</p>
          <p className="line-clamp-2 text-13 text-muted-foreground">{missing.reason}</p>
        </div>
      )}
      {viewing && <MediaViewerOnTop images={[{ src: viewing, displaySrc: viewing }]} zaloId={accountId} onClose={() => setViewing('')} />}
    </>
  );
}

export default function FbpSourceCard({ accountId, threadId, msgId, kind, entry }: {
  accountId: string; threadId: string; msgId: string; kind: FbpSourceKind; entry: FbpSourceEntry | null;
}) {
  const card = useRef<HTMLElement>(null);
  const inView = useInView(card);
  const found = useFbpPostStore((s) => s.sources[fbpThreadKey(accountId, msgId)]);
  // Without its post the large card is mostly empty: it gets the small one from the next time on, not under the eyes of the reader
  const [startsSmall] = useState(() => missedLately(entry, Date.now()) || (found?.state === 'ready' && !found.source?.post));
  useEffect(() => {
    if (!inView) return undefined;
    // Not when it only passes by: a conversation shows its top for a moment before it goes to its end
    const seen = setTimeout(() => void useFbpPostStore.getState().loadSource(accountId, { threadId, msgId }), 200);
    return () => clearTimeout(seen);
  }, [inView, accountId, threadId, msgId]);

  const busy = !found || found.state === 'loading';
  const failed = found?.state === 'failed';
  const source = found?.source ?? (failed ? { kind, link: '' } : null);
  const post = source?.post;
  const small = kind === 'comment' || (startsSmall && !post);
  const Card = small ? SmallCard : LargeCard;
  const { loadSource, openPosts, renewPost } = useFbpPostStore.getState();

  return (
    <section ref={card} aria-label={KINDS[kind].name()} aria-busy={busy}
      className={cn('flex max-w-full overflow-hidden rounded-2xl border border-border bg-card text-left shadow-sm', small ? 'h-[5.25rem] w-[30rem] items-center pr-1.5' : 'h-[13.5rem] w-[36rem] flex-col')}>
      <Card accountId={accountId} kind={kind} source={source}
        missing={{
          title: failed ? tr('Chưa tải được từ Facebook') : kind === 'comment' ? tr('Chưa tìm được bình luận') : tr('Chưa tìm được bài viết'),
          reason: failed ? found.error : tr('Có thể đã bị xoá, hoặc Facebook không cho xem'),
        }}
        openPost={() => { if (post) openPosts(accountId, post.id, { post, commentId: source.comment?.id }); }}
        renew={() => { if (post) void renewPost(accountId, post.id); }}
        actions={(
          <>
            {!post && <IconAction name={tr('Thử lại')} busy={busy} onClick={() => void loadSource(accountId, { threadId, msgId }, true)}><RefreshIcon className="size-4" /></IconAction>}
            {source?.link && <IconAction name={tr('Mở trên Facebook')} onClick={() => openOnFacebook(source.link)}><ExternalLinkIcon className="size-4" /></IconAction>}
          </>
        )} />
    </section>
  );
}
