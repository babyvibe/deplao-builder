/** What a comment under a post carries beside its words: a picture, a sticker, a GIF, a video, or the card of a link. */
import { useEffect, useState, type CSSProperties } from 'react';
import { PlayIcon } from '@/components/common/icons';
import { cn } from '@/lib/cn';
import { rem } from '@/lib/app/uiScale';
import { openExternalLink } from '@/lib/chat/links/externalLink';
import { toLocalMediaUrl } from '@/lib/media/localMedia';
import type { FbpCommentFile, FbpStoredComment } from '../../../../../models/facebookPage/comments';
import { tr } from '../../../../../shared/i18n';
import { openOnFacebook } from '../comments/fbpCommentActions';

/** A picture fits into a square of this size. */
const SIDE = 240;

/** The room it takes once it is loaded, kept from the start: what stands below does not move. */
function room({ width, height }: FbpCommentFile): CSSProperties | undefined {
  if (!width || !height) return undefined;
  return { width: rem(width * Math.min(SIDE / width, SIDE / height, 1)), aspectRatio: `${width} / ${height}` };
}

interface FileProps {
  file: FbpCommentFile;
  /** Its copy on this computer. */
  saved: string;
  /** Of the comment. */
  link: string;
  onShow: (src: string) => void;
  /** None of its links leads to it any more. */
  onLost: () => void;
}

function CommentFile({ file, saved, link, onShow, onLost }: FileProps) {
  const [broken, setBroken] = useState<string[]>([]);
  const { type, url, previewUrl } = file;
  const video = type === 'video';
  const src = [video || !saved ? '' : toLocalMediaUrl(saved), video ? '' : url, previewUrl].find((one) => one && !broken.includes(one)) ?? '';
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (!src) onLost(); }, [src]);

  if (!src && !video) {
    return <span className="mt-1 flex h-20 w-40 items-center justify-center rounded-xl bg-muted px-2 text-center text-xs text-muted-foreground">{tr('Không tải được ảnh')}</span>;
  }
  const picture = !!src && (
    <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken((list) => [...list, src])}
      style={type === 'sticker' ? undefined : room(file)}
      className={type === 'sticker' ? 'size-24 object-contain' : cn('h-auto max-w-full', !(file.width && file.height) && 'max-h-60')} />
  );
  if (type === 'sticker') return <span className="pv-media mt-1 block w-fit">{picture}</span>;
  return (
    <button type="button" title={video ? tr('Xem video trên Facebook') : tr('Xem ảnh')} onClick={() => (video ? openOnFacebook(link) : onShow(src))}
      className="pv-media relative mt-1 block w-fit max-w-full overflow-hidden rounded-xl bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
      {picture || <span className="block h-32 w-56 max-w-full" />}
      {video && (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-black/55 text-white-important"><PlayIcon className="size-5" /></span>
        </span>
      )}
    </button>
  );
}

function LinkCard({ file }: { file: FbpCommentFile }) {
  const [broken, setBroken] = useState(false);
  return (
    <button type="button" onClick={() => openExternalLink(file.url)} title={file.url}
      className="pv-message mt-1 flex w-80 max-w-full items-center gap-3 overflow-hidden rounded-xl border border-border bg-card text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
      {file.previewUrl && !broken && (
        <img src={file.previewUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="size-14 flex-shrink-0 object-cover" />
      )}
      <span className="line-clamp-2 min-w-0 flex-1 break-words px-3 py-2 text-13 text-foreground">{file.name || file.url}</span>
    </button>
  );
}

export function CommentFiles({ one, onShow, onLost }: { one: FbpStoredComment } & Pick<FileProps, 'onShow' | 'onLost'>) {
  return (
    <>
      {one.files.map((file, i) => (file.type === 'link'
        ? <LinkCard key={i} file={file} />
        : <CommentFile key={i} file={file} saved={one.localPath || ''} link={one.link} onShow={onShow} onLost={onLost} />))}
    </>
  );
}
