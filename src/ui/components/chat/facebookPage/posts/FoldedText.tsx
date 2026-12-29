/** The words of a post or a comment. Long ones start folded, so that they do not push everything else off the screen. */
import { useState, type ReactNode } from 'react';
import { tr } from '../../../../../shared/i18n';

const MAX_LENGTH = 600;
const MAX_LINES = 8;

export const isLongText = (text: string): boolean => text.length > MAX_LENGTH || text.split('\n', MAX_LINES + 1).length > MAX_LINES;

/** `children`: the text as it is drawn. */
export function FoldedText({ text, children }: { text: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!isLongText(text)) return <>{children}</>;
  return (
    <>
      <div className={open ? undefined : 'line-clamp-6'}>{children}</div>
      <button type="button" className="mt-0.5 rounded text-13 font-medium text-muted-foreground hover:text-foreground hover:underline"
        aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? tr('Thu gọn') : tr('Xem thêm')}
      </button>
    </>
  );
}
