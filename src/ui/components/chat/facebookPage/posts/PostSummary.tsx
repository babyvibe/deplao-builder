/** A post of a Facebook Page in short: its picture, its first words, when it was written and how many people answered. */
import { useState } from 'react';
import { PostIcon } from '@/components/common/icons';
import { cn } from '@/lib/cn';
import { postFacts, postTitle } from '@/lib/facebookPage/fbpComments';
import type { FbpPost } from '../../../../../models/facebookPage/comments';
import { tr } from '../../../../../shared/i18n';

/**
 * The links of Facebook's pictures run out after some days: then the sign of a post stands in their place (`onBroken`: a new link may be
 * asked for). `className` gives the size, `onOpen` makes it a button.
 */
export function PostPicture({ src, className, onOpen, onBroken }: { src: string; className?: string; onOpen?: () => void; onBroken?: () => void }) {
  const [broken, setBroken] = useState('');
  const shape = cn('size-11 flex-shrink-0 rounded-lg', className);
  if (!src || broken === src) {
    return <span className={cn('flex items-center justify-center bg-muted text-muted-foreground', shape)}><PostIcon className="size-5" /></span>;
  }
  const picture = (
    <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => { setBroken(src); onBroken?.(); }}
      className={cn('bg-muted object-cover', onOpen ? 'size-full rounded-lg' : shape)} />
  );
  if (!onOpen) return picture;
  return (
    <button type="button" title={tr('Xem ảnh')} aria-label={tr('Xem ảnh')} onClick={onOpen}
      className={cn('cursor-zoom-in press-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary', shape)}>{picture}</button>
  );
}

/** First words over the facts. `lines`: how many the words may take. */
export function PostWords({ post, lines = 2, className }: { post: FbpPost; lines?: 1 | 2; className?: string }) {
  const title = postTitle(post);
  return (
    <span className={cn('block min-w-0', className)}>
      <span className={cn('block text-13 leading-snug', lines === 1 ? 'truncate' : 'line-clamp-2', title ? 'text-foreground' : 'text-muted-foreground')}>
        {title || tr('Bài viết không có chữ')}
      </span>
      <span className="block truncate text-xs font-normal tabular-nums text-muted-foreground">{postFacts(post)}</span>
    </span>
  );
}
