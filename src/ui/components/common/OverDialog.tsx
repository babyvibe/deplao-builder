/**
 * A full-screen layer that is no kit dialog (the picture viewer, the library), shown above the dialog it was opened from: those are made for
 * the page of the app and would lie behind it. Escape closes this layer only, the dialog under it stays.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { isInLayerAbove } from '@/components/ui/layers';

/** Kit layers that are open: one opened from this layer comes after it in the page. */
const OPEN_LAYERS = '[data-dialog-overlay][data-state="open"], [data-kit-pop]';

export function OverDialog({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const layer = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const open = document.querySelectorAll(OPEN_LAYERS);
      if (isInLayerAbove(open[open.length - 1] ?? null, layer.current)) return;
      const at = e.target as Element | null;
      // A box in this layer (a new name for a folder) has a use of its own for the key
      if (at?.matches?.('input, textarea') && layer.current?.contains(at)) return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    // Before the dialog below hears of it
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // For React a click in here also happens where the layer was opened from: the chat window would close its panels
  return createPortal(<div ref={layer} className="relative z-[9999]" onClick={(e) => e.stopPropagation()}>{children}</div>, document.body);
}
