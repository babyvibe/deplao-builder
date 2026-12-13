/**
 * Tooltip: small portaled label shown after a hover/keyboard-focus delay.
 *
 * ```tsx
 * <Tooltip content="Ghim hội thoại" side="bottom">
 *   <Button variant="ghost" size="icon"><PinIcon className="w-4 h-4" /></Button>
 * </Tooltip>
 * ```
 *
 * Positioned next to the trigger with `getBoundingClientRect` (6px gap, flips to the opposite
 * side when there is no room, clamped to the viewport). Hides immediately on mouse leave, blur,
 * pointer down, Escape and scroll. Renders `children` alone when `content` is falsy.
 *
 * Timing: the first tooltip waits `delay` (default 450 ms), then fades in over 125 ms. While any
 * tooltip was visible in the last 500 ms, the next one shows at once without animation, so moving
 * along a toolbar reads as one motion. Keyboard focus (focus-visible) shows at once.
 *
 * Layering: `z-[9999]`, like every kit layer (see the rule in dialog.tsx). A tooltip shown inside a
 * Dialog or a popover is appended to `<body>` later, so it stays above them.
 */
import React, { forwardRef, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { scalePx } from '@/lib/app/uiScale';
import { motionAllowed } from './popover';

export type TooltipSide = 'top' | 'bottom' | 'left' | 'right';

const GAP = 6;
const VIEWPORT_MARGIN = 8;
const FADE_IN_MS = 125;
/** After any tooltip hides, the next one shows at once for this long (ms). */
const WARM_WINDOW_MS = 500;

// Module-level warm-up, shared by every Tooltip on the page.
let warmUntil = 0;

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max));
}

interface TooltipPosition {
  top: number;
  left: number;
  side: TooltipSide;
}

function computePosition(trigger: DOMRect, width: number, height: number, side: TooltipSide): TooltipPosition {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // GAP and the margin are px at the 16 px root; trigger rects are real px, so scale them here.
  const gap = scalePx(GAP);
  const margin = scalePx(VIEWPORT_MARGIN);
  const roomTop = trigger.top - gap - height >= margin;
  const roomBottom = trigger.bottom + gap + height <= vh - margin;
  const roomLeft = trigger.left - gap - width >= margin;
  const roomRight = trigger.right + gap + width <= vw - margin;

  let resolved: TooltipSide = side;
  if (side === 'top' && !roomTop && roomBottom) resolved = 'bottom';
  else if (side === 'bottom' && !roomBottom && roomTop) resolved = 'top';
  else if (side === 'left' && !roomLeft && roomRight) resolved = 'right';
  else if (side === 'right' && !roomRight && roomLeft) resolved = 'left';

  let top: number;
  let left: number;
  switch (resolved) {
    case 'top':
      top = trigger.top - gap - height;
      left = trigger.left + trigger.width / 2 - width / 2;
      break;
    case 'bottom':
      top = trigger.bottom + gap;
      left = trigger.left + trigger.width / 2 - width / 2;
      break;
    case 'left':
      top = trigger.top + trigger.height / 2 - height / 2;
      left = trigger.left - gap - width;
      break;
    default:
      top = trigger.top + trigger.height / 2 - height / 2;
      left = trigger.right + gap;
  }

  return {
    top: Math.round(clamp(top, margin, vh - margin - height)),
    left: Math.round(clamp(left, margin, vw - margin - width)),
    side: resolved,
  };
}

// ─── Tooltip ──────────────────────────────────────────────────────────────────
export interface TooltipProps {
  content: React.ReactNode;
  side?: TooltipSide;
  /** Hover delay in ms before the first tooltip shows (default 450). Warm tooltips show at once. */
  delay?: number;
  /** Classes for the tooltip bubble. */
  className?: string;
  /** Classes for the inline-flex wrapper around `children` (e.g. `w-full`). */
  wrapperClassName?: string;
  children: React.ReactNode;
}

export const Tooltip = forwardRef<HTMLSpanElement, TooltipProps>(function Tooltip(
  { content, side = 'top', delay = 450, className, wrapperClassName, children },
  ref,
) {
  const id = useId();
  const wrapperRef = useRef<HTMLSpanElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const visibleRef = useRef(false);
  const [visible, setVisible] = useState(false);
  // Whether this show fades in (a first tooltip after the delay) or appears at once.
  const [animate, setAnimate] = useState(false);

  const setWrapperRef = useCallback(
    (node: HTMLSpanElement | null) => {
      wrapperRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) (ref as React.MutableRefObject<HTMLSpanElement | null>).current = node;
    },
    [ref],
  );

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // `instant` (keyboard focus) skips the delay; so does a tooltip shown while another was just visible.
  const show = useCallback(
    (instant = false) => {
      if (visibleRef.current || timerRef.current !== null) return;
      if (instant || Date.now() < warmUntil) {
        visibleRef.current = true;
        setAnimate(false);
        setVisible(true);
        return;
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        visibleRef.current = true;
        setAnimate(true);
        setVisible(true);
      }, delay);
    },
    [delay],
  );

  const hide = useCallback(() => {
    clearTimer();
    if (!visibleRef.current) return;
    visibleRef.current = false;
    warmUntil = Date.now() + WARM_WINDOW_MS;
    setVisible(false);
  }, [clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  // Escape and any scroll hide the tooltip while it is visible.
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    const onScroll = () => hide();
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [visible, hide]);

  if (!content) return <>{children}</>;

  return (
    <>
      <span
        ref={setWrapperRef}
        className={cn('inline-flex', wrapperClassName)}
        aria-describedby={visible ? id : undefined}
        onMouseEnter={() => show()}
        onMouseLeave={hide}
        onPointerDown={hide}
        onFocus={(e) => {
          // Only keyboard focus shows the tooltip; a mouse click already hides it on pointerdown.
          let keyboard = true;
          try {
            keyboard = (e.target as Element).matches(':focus-visible');
          } catch {
            /* selector unsupported → treat as keyboard focus */
          }
          if (keyboard) show(true);
        }}
        onBlur={hide}
      >
        {children}
      </span>
      {visible &&
        createPortal(
          <TooltipBubble id={id} triggerRef={wrapperRef} side={side} animate={animate} className={className}>
            {content}
          </TooltipBubble>,
          document.body,
        )}
    </>
  );
});
Tooltip.displayName = 'Tooltip';

// ─── Bubble (mounted only while visible, so position state resets) ────────────
interface TooltipBubbleProps {
  id: string;
  triggerRef: React.RefObject<HTMLElement>;
  side: TooltipSide;
  animate: boolean;
  className?: string;
  children: React.ReactNode;
}

function TooltipBubble({ id, triggerRef, side, animate, className, children }: TooltipBubbleProps) {
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<TooltipPosition | null>(null);

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const bubble = bubbleRef.current;
    if (!trigger || !bubble) return;
    const next = computePosition(trigger.getBoundingClientRect(), bubble.offsetWidth, bubble.offsetHeight, side);
    setPosition((prev) =>
      prev && prev.top === next.top && prev.left === next.left && prev.side === next.side ? prev : next,
    );
  }, [triggerRef, side, children]);

  // Fade in over 125 ms; reduced motion keeps the fade and drops the small slide.
  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    if (!animate || !bubble || typeof bubble.animate !== 'function') return;
    const moves = motionAllowed();
    bubble.animate(
      [
        { opacity: 0, transform: moves ? 'translateY(0.1875rem)' : 'none' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: FADE_IN_MS, easing: 'ease' },
    );
  }, [animate]);

  return (
    <div
      ref={bubbleRef}
      id={id}
      role="tooltip"
      data-side={position?.side}
      className={cn(
        'pointer-events-none fixed z-[9999] max-w-xs rounded-md bg-foreground px-2.5 py-1.5 text-13 text-card',
        className,
      )}
      style={{
        top: position?.top ?? 0,
        left: position?.left ?? 0,
        visibility: position ? undefined : 'hidden',
      }}
    >
      {children}
    </div>
  );
}
