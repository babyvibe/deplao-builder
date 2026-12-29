/**
 * One line of items that scrolls sideways without a scrollbar (class `scroll-x-hidden`, the items inside one child).
 *
 * - `slide`: `onWheel` of the line, or of a larger area around it. The mouse wheel moves the line sideways.
 * - `fade`: `data-fade` of the line, the edges that still hide items.
 * - `reveal`: brings an item into view, e.g. the one that was just added.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { WheelEvent } from 'react';
import { scalePx } from '@/lib/app/uiScale';

/** A notch of a mouse wheel (about 100 px) glides. A touchpad sends many small steps: followed as they come. */
const WHEEL_NOTCH = 50;
/** Width of the faded edge in index.css, at the base font size. */
const FADE_WIDTH = 32;

export function useSideScroll() {
  const [line, lineRef] = useState<HTMLElement | null>(null);
  const [fade, setFade] = useState<'start' | 'end' | 'both'>();
  /** Where the running glide ends: quick notches add up instead of starting again from the middle. */
  const targetRef = useRef<number | null>(null);

  useEffect(() => {
    if (!line) return undefined;
    const update = () => {
      const start = line.scrollLeft > 1;
      const end = line.scrollLeft < line.scrollWidth - line.clientWidth - 1;
      setFade(start && end ? 'both' : start ? 'start' : end ? 'end' : undefined);
    };
    const settle = () => { targetRef.current = null; };
    const sizes = new ResizeObserver(() => { settle(); update(); });
    sizes.observe(line);
    if (line.firstElementChild) sizes.observe(line.firstElementChild);
    line.addEventListener('scroll', update, { passive: true });
    line.addEventListener('scrollend', settle);
    return () => {
      sizes.disconnect();
      line.removeEventListener('scroll', update);
      line.removeEventListener('scrollend', settle);
    };
  }, [line]);

  const slide = useCallback((event: WheelEvent) => {
    const { deltaX, deltaY, ctrlKey } = event;
    const max = line ? line.scrollWidth - line.clientWidth : 0;
    // Shift + wheel and a sideways swipe already scroll it
    if (!line || max <= 1 || ctrlKey || Math.abs(deltaX) > Math.abs(deltaY)) return;
    if (Math.abs(deltaY) < WHEEL_NOTCH) {
      targetRef.current = null;
      line.scrollLeft += deltaY;
      return;
    }
    targetRef.current = Math.min(max, Math.max(0, (targetRef.current ?? line.scrollLeft) + deltaY));
    line.scrollTo({ left: targetRef.current, behavior: 'smooth' });
  }, [line]);

  /** Moves this line only, just enough to show the item clear of the faded edges (scrollIntoView could move the page too). */
  const reveal = useCallback((item: Element | null | undefined) => {
    if (!line || !item) return;
    const margin = scalePx(FADE_WIDTH);
    const box = item.getBoundingClientRect();
    const view = line.getBoundingClientRect();
    if (box.left < view.left + margin) line.scrollLeft -= view.left + margin - box.left;
    else if (box.right > view.right - margin) line.scrollLeft += box.right - (view.right - margin);
  }, [line]);

  return { lineRef, fade, slide, reveal };
}
