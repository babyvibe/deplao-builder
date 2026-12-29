/**
 * Height left between a button and the bottom of the window, for the menu that hangs below it: a longer menu scrolls instead of
 * running out of a short window. A limit in CSS (`100vh` minus a fixed height) does not know how far down the button stands.
 */
import { useLayoutEffect, useState, type RefObject } from 'react';
import { scalePx } from '@/lib/app/uiScale';

/** Gap to the button plus gap to the window's edge at the default 16 px root. */
const GAPS = 12;

export const roomBelow = (anchorBottom: number, viewportHeight: number, gaps = scalePx(GAPS)): number =>
  Math.max(0, Math.floor(viewportHeight - anchorBottom - gaps));

/** `anchor` = the element the menu hangs from. Measured when it opens and whenever the window changes; undefined while closed. */
export function useRoomBelow(anchor: RefObject<HTMLElement | null>, open: boolean): number | undefined {
  const [room, setRoom] = useState<number>();
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      if (anchor.current) setRoom(roomBelow(anchor.current.getBoundingClientRect().bottom, window.innerHeight));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [anchor, open]);
  return open ? room : undefined;
}
