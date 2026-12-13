/**
 * Parts of a conversation note: quoted messages and the image grid. Used by the notes panel (NoteCard, NoteEditor) and the CRM
 * contact panel (NoteList).
 */
import React from 'react';
import { CloseIcon, ImageIcon } from '@/components/common/icons';
import { formatMsgTime, linkifyText } from '@/lib/chat/messages/messageParser';
import { noteImageUrl } from '@/lib/chat/notes/noteImageUrl';
import type { NoteImageAttachment, NoteMessageQuote } from '../../../../shared/crm/noteAttachments';
import { tr } from '../../../../shared/i18n';

/** Grid of at most this many tiles; the last one shows "+N" for the rest. */
const MAX_TILES = 9;

export function NoteQuoteBlock({ quote, onJump, onRemove, compact = false }: {
  quote: NoteMessageQuote;
  /** Scroll the chat to the quoted message (only when it has an id). */
  onJump?: () => void;
  /** Editor: take the quote out of the draft. */
  onRemove?: () => void;
  compact?: boolean;
}) {
  const text = quote.text.trim();
  return (
    <div className="relative rounded-lg border-l-2 border-primary/70 bg-primary/5 py-1.5 pl-2.5 pr-2">
      <div className="flex min-w-0 items-baseline gap-1.5 pr-5">
        <span className="truncate text-xs font-semibold text-primary">{quote.sender || tr('Tin nhắn')}</span>
        {quote.time > 0 && <span className="shrink-0 text-11 text-muted-foreground">{formatMsgTime(quote.time)}</span>}
      </div>
      {text && (
        <p className={`mt-0.5 whitespace-pre-wrap break-words text-13 leading-snug text-foreground/90 ${compact ? 'line-clamp-2' : 'line-clamp-[8]'}`}>
          {linkifyText(text, { detectMentions: false })}
        </p>
      )}
      {!!quote.images && (
        <p className="mt-0.5 flex items-center gap-1 text-12 text-muted-foreground">
          <ImageIcon className="h-3.5 w-3.5" />
          {tr('{{count}} ảnh', { count: quote.images })}
        </p>
      )}
      {onJump && quote.msgId && !onRemove && (
        <button type="button" onClick={onJump}
          className="mt-0.5 text-11 font-medium text-muted-foreground hover:text-primary">
          {tr('Xem trong hội thoại')}
        </button>
      )}
      {onRemove && (
        <button type="button" onClick={onRemove} title={tr('Bỏ tin này')} aria-label={tr('Bỏ tin này')}
          className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground press-sm">
          <CloseIcon className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

function BrokenTile() {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-muted text-11 text-muted-foreground">
      <ImageIcon className="h-4 w-4" />
      {tr('Không tải được ảnh')}
    </div>
  );
}

function NoteImageTile({ src, alt, onOpen, overlay, className = '', style }: {
  src: string;
  alt: string;
  onOpen?: () => void;
  overlay?: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const [broken, setBroken] = React.useState(false);
  React.useEffect(() => { setBroken(false); }, [src]);
  return (
    <button type="button" onClick={onOpen} disabled={!onOpen || broken} title={alt}
      className={`relative block overflow-hidden rounded-md bg-muted ${onOpen && !broken ? 'cursor-zoom-in' : 'cursor-default'} ${className}`}
      style={style}>
      {broken ? <BrokenTile /> : (
        <img src={src} alt={alt} loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)}
          className="h-full w-full object-cover" />
      )}
      {overlay && !broken && (
        <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-base font-semibold text-white">{overlay}</span>
      )}
    </button>
  );
}

/** Ratio used for a single image: its real one, kept between portrait 3:4 and wide 2.4:1 (cropped beyond). */
export function singleImageRatio(image: Pick<NoteImageAttachment, 'width' | 'height'>): number | null {
  if (!image.width || !image.height) return null;
  return Math.min(2.4, Math.max(0.75, image.width / image.height));
}

export function NoteImageGrid({ images, zaloId, onOpen }: {
  images: readonly NoteImageAttachment[];
  zaloId?: string;
  onOpen?: (index: number) => void;
}) {
  if (!images.length) return null;
  const alt = (image: NoteImageAttachment) => image.name || tr('Ảnh ghi chú');
  if (images.length === 1) {
    const image = images[0];
    const ratio = singleImageRatio(image);
    return (
      <NoteImageTile src={noteImageUrl(image.path, zaloId)} alt={alt(image)} onOpen={onOpen ? () => onOpen(0) : undefined}
        className={ratio ? 'w-full' : 'h-48 w-full'} style={ratio ? { aspectRatio: String(ratio) } : undefined} />
    );
  }
  const shown = images.slice(0, MAX_TILES);
  const columns = images.length === 2 || images.length === 4 ? 'grid-cols-2' : 'grid-cols-3';
  return (
    <div className={`grid gap-1 ${columns}`}>
      {shown.map((image, index) => {
        const more = index === MAX_TILES - 1 && images.length > MAX_TILES ? `+${images.length - MAX_TILES + 1}` : undefined;
        return (
          <NoteImageTile key={`${image.path}-${index}`} src={noteImageUrl(image.path, zaloId)} alt={alt(image)} overlay={more}
            onOpen={onOpen ? () => onOpen(index) : undefined} className="aspect-square w-full" />
        );
      })}
    </div>
  );
}

/** Small square with a ✕ (images in the editor: saved ones and those not saved yet). */
export function NoteImageThumb({ src, alt, onRemove, onOpen }: { src: string; alt: string; onRemove: () => void; onOpen?: () => void }) {
  return (
    <div className="group/thumb relative h-14 w-14 shrink-0">
      <NoteImageTile src={src} alt={alt} onOpen={onOpen} className="h-14 w-14" />
      <button type="button" onClick={onRemove} title={tr('Bỏ ảnh')} aria-label={tr('Bỏ ảnh')}
        className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-sm hover:text-foreground press-sm">
        <CloseIcon className="h-3 w-3" />
      </button>
    </div>
  );
}
