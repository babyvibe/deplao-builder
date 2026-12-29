/**
 * Images pasted or dropped into the composer, waiting to go out with the message. Each one shows whole (a screenshot is not cropped to a
 * square), a click opens it in the image viewer (zoom, arrow keys between them), ✕ takes one out and "Xóa tất cả" all of them.
 */
import React, { useMemo, useState } from 'react';
import { MaximizeIcon } from '@/components/common/icons';
import type { MediaViewerImage } from '../media/MediaViewer';
import MediaViewerOnTop from '../media/MediaViewerOnTop';
import { tr } from '../../../../shared/i18n';

export type ClipboardImage = {
  id: string;
  /** What is shown: the picture itself, or a link to it. */
  dataUrl: string;
  /** Pasted or dropped: no file yet. */
  blob?: Blob;
  /** It is a file on this computer already, or in the library of the shop. */
  path?: string;
  libraryUuid?: string;
};

export default function ClipboardImageStrip({ images, accountId, onRemove, onClear }: {
  images: ClipboardImage[];
  accountId?: string | null;
  onRemove: (id: string) => void;
  onClear: () => void;
}) {
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const viewerImages = useMemo<MediaViewerImage[]>(
    () => images.map((img, index) => ({ src: img.dataUrl, alt: tr('Ảnh sắp gửi'), defaultName: `image-${index + 1}.png` })),
    [images],
  );
  if (images.length === 0) return null;

  return (
    <>
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-card overflow-x-auto">
        <span className="text-xs text-muted-foreground flex-shrink-0">{tr('Ảnh đính kèm:')}</span>
        {images.map((img, index) => (
          <div key={img.id} className="relative flex-shrink-0">
            <button
              type="button"
              onClick={() => setViewerIndex(index)}
              className="group/thumb relative block cursor-zoom-in overflow-hidden rounded-lg border border-input bg-muted press-sm"
              title={tr('Xem ảnh')}
            >
              <img src={img.dataUrl} alt={tr('clipboard')} className="h-20 w-auto min-w-[3rem] max-w-[10rem] object-contain" />
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35 text-white opacity-0 transition-opacity group-hover/thumb:opacity-100">
                <MaximizeIcon className="h-5 w-5" />
              </span>
            </button>
            <button
              type="button"
              onClick={() => onRemove(img.id)}
              className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-black/60 hover:bg-red-500 rounded-full flex items-center justify-center text-white text-xs font-bold shadow-lg transition-colors press-sm"
              title={tr('Xóa ảnh')}
            >✕</button>
          </div>
        ))}
        <button
          type="button"
          onClick={onClear}
          className="flex-shrink-0 text-xs text-muted-foreground hover:text-red-400 px-2 py-1 rounded hover:bg-muted transition-colors ml-auto press"
          title={tr('Xóa tất cả')}
        >{tr('Xóa tất cả')}</button>
      </div>
      {viewerIndex !== null && viewerImages.length > 0 && (
        <MediaViewerOnTop
          images={viewerImages}
          initialIndex={Math.min(viewerIndex, viewerImages.length - 1)}
          zaloId={accountId || undefined}
          onClose={() => setViewerIndex(null)}
        />
      )}
    </>
  );
}
