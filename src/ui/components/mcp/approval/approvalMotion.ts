/**
 * Motion of the send-approval cards (docs/skills/ui-motion): enter 180 ms and exit 120 ms from the top right corner, only
 * `transform` and `opacity`, fade only when the person asked for reduced motion, and the cards below a card that goes away
 * slide up into the gap (FLIP, like the message toasts). Web Animations API, no CSS keyframes: it keeps the cards
 * self-contained.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { EXIT_MS } from './approvalModel';

export const ENTER_MS = 180;
/** Cards below a removed card slide into its place this long. */
const SLIDE_MS = 200;
const FALLBACK_EASE = 'cubic-bezier(0.23, 1, 0.32, 1)';

// useLayoutEffect warns on server render; the effects below only matter in the browser.
export const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** False when the person asked the system for reduced motion. */
export function motionAllowed(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** The app's `--ease-out` token (index.css), with the same curve as a fallback. */
function easeOut(): string {
  if (typeof document === 'undefined') return FALLBACK_EASE;
  return getComputedStyle(document.documentElement).getPropertyValue('--ease-out').trim() || FALLBACK_EASE;
}

/** A card comes in from the top right: 0.5rem down-left of where it ends, a little smaller, fading in. */
export function playEnter(el: HTMLElement): void {
  if (typeof el.animate !== 'function') return;
  el.getAnimations?.().forEach((animation) => animation.cancel());
  el.animate(
    motionAllowed()
      ? [{ opacity: 0, transform: 'translate(0.5rem, -0.5rem) scale(0.97)' }, { opacity: 1, transform: 'none' }]
      : [{ opacity: 0 }, { opacity: 1 }],
    { duration: ENTER_MS, easing: easeOut() },
  );
}

/** A card leaves toward the top right. `fill: forwards` holds the last frame until the entry is removed. */
export function playExit(el: HTMLElement): void {
  if (typeof el.animate !== 'function') return;
  el.getAnimations?.().forEach((animation) => animation.cancel());
  el.animate(
    motionAllowed()
      ? [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translate(0.25rem, -0.25rem) scale(0.98)' }]
      : [{ opacity: 1 }, { opacity: 0 }],
    { duration: EXIT_MS, easing: easeOut(), fill: 'forwards' },
  );
}

/**
 * FLIP for the cards of `containerRef` (children carry `data-approval-id`). `key` lists the cards on screen: the slide
 * runs only when it changes (a card came or went), never because the text of a card grew while the person typed.
 * `offsetTop` ignores the transforms of the enter / exit animations, so it always gives the layout position.
 */
export function useSlideIntoGaps(containerRef: RefObject<HTMLElement>, key: string): void {
  const tops = useRef(new Map<string, number>());
  const lastKey = useRef(key);
  useIsoLayoutEffect(() => {
    const el = containerRef.current;
    const next = new Map<string, number>();
    if (el) {
      const slide = lastKey.current !== key && motionAllowed();
      const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      for (const child of Array.from(el.children) as HTMLElement[]) {
        const id = child.dataset.approvalId;
        if (!id) continue;
        const top = child.offsetTop;
        const before = tops.current.get(id);
        next.set(id, top);
        if (slide && before !== undefined && before !== top && typeof child.animate === 'function') {
          child.animate(
            [{ transform: `translateY(${(before - top) / rootPx}rem)` }, { transform: 'none' }],
            { duration: SLIDE_MS, easing: easeOut() },
          );
        }
      }
    }
    tops.current = next;
    lastKey.current = key;
  });
}
