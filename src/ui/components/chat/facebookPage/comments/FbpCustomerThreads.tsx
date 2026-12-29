/**
 * Info panel of a customer of a Page: where else they talk with it, i.e. their comments under other posts and, beside a conversation of
 * comments, the Messenger chat. Nothing is shown while there is nothing else. One mount shows one conversation.
 */
import { useEffect, useState } from 'react';
import { CommentIcon, MessageIcon } from '@/components/common/icons';
import { counted, postDate, postTitle } from '@/lib/facebookPage/fbpComments';
import { fbpIpc, type FbpCommentThreadRow, type FbpEventData } from '@/lib/facebookPage/fbpIpc';
import { fbpCommentThread } from '../../../../../shared/facebookPage/ids';
import { tr } from '../../../../../shared/i18n';
import { PostPicture } from '../posts/PostSummary';
import { openCommentThread, openPrivateChatOf } from './fbpCommentActions';

const SHOWN = 4;
const ROW = 'flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left press hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';

export function FbpCustomerThreads({ accountId, threadId }: { accountId: string; threadId: string }) {
  const inComments = fbpCommentThread(threadId);
  const customerId = inComments?.customerId || threadId;
  const [found, setFound] = useState<{ threads: FbpCommentThreadRow[]; hasChat: boolean }>({ threads: [], hasChat: false });
  const [all, setAll] = useState(false);

  useEffect(() => {
    let left = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => fbpIpc.customerThreads({ accountId, customerId }).then((res) => { if (!left && res.success) setFound(res); }, () => {});
    void load();
    const off = fbpIpc.onEvent(({ type, accountId: from, data }) => {
      if (type !== 'comments' || from !== accountId || !(data as FbpEventData['comments'])?.comments?.some((one) => one.author.id === customerId)) return;
      clearTimeout(timer);
      timer = setTimeout(load, 500);
    });
    return () => { left = true; clearTimeout(timer); off(); };
  }, [accountId, customerId]);

  const threads = found.threads.filter((row) => row.threadId !== threadId);
  const toChat = !!inComments && found.hasChat;
  if (!threads.length && !toChat) return null;
  const rest = all ? 0 : Math.max(0, threads.length - SHOWN);

  return (
    <section className="border-b border-border px-2 py-3">
      <p className="mb-1 flex items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground">
        <CommentIcon className="size-3.5" />{inComments ? tr('Hội thoại khác của khách này') : tr('Bình luận của khách này')}
      </p>
      {toChat && (
        <button type="button" className={ROW} onClick={() => openPrivateChatOf(accountId, threadId)}>
          <span className="flex size-9 flex-shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><MessageIcon className="size-4" /></span>
          <span className="truncate text-13 text-foreground">{tr('Tin nhắn Messenger')}</span>
        </button>
      )}
      {threads.slice(0, threads.length - rest).map((row) => (
        <button key={row.threadId} type="button" className={ROW} title={postTitle({ text: row.postText }) || undefined} onClick={() => openCommentThread(accountId, row.threadId)}>
          <PostPicture src={row.postPicture} className="size-9" />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="pv-message min-w-0 flex-1 truncate text-13 text-foreground">{row.lastMessage}</span>
              {row.unread > 0 && <span role="img" aria-label={tr('Có bình luận chưa đọc')} title={tr('Có bình luận chưa đọc')} className="size-2 flex-shrink-0 rounded-full bg-primary" />}
            </span>
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1 truncate">{postTitle({ text: row.postText }, 60) || tr('Bài viết không có chữ')}</span>
              <span className="flex-shrink-0 tabular-nums">{postDate(row.at)}</span>
            </span>
          </span>
        </button>
      ))}
      {rest > 0 && (
        <button type="button" onClick={() => setAll(true)} className="mt-1 rounded px-2 text-13 font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          {tr('Xem thêm {{count}} bài', counted(rest))}
        </button>
      )}
    </section>
  );
}
