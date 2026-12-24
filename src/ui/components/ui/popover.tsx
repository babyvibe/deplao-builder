/**
 * Popover: floating panel portaled into `document.body` and anchored to a trigger element.
 * Shared by Select / MultiSelect and any other panel that opens under a control.
 *
 * ```tsx
 * const anchorRef = useRef<HTMLButtonElement>(null);
 * const [open, setOpen] = useState(false);
 * <Button ref={anchorRef} onClick={() => setOpen((v) => !v)}>Chọn</Button>
 * <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef} matchWidth>
 *   <ul role="listbox">…</ul>
 * </Popover>
 * ```
 *
 * Positioning: under the anchor (`placement`, `offset` in px at the 16 px root). Flips to the other
 * side when the wanted side is too small and the other side has more room. Aligns the left edges,
 * or the right edges when the left-aligned panel would overflow the right side. Height is clamped to
 * the free space (at most 22rem) and the content scrolls inside. Measured with offsetWidth /
 * offsetHeight so the enter scale does not skew the numbers.
 *
 * Motion: enter 180 ms, exit 120 ms (the content stays mounted with `data-state="closed"` until the
 * exit ends). Transform origin is the corner nearest the anchor. `usePopover` is the hook under
 * `Popover`, for callers that render their own markup: spread `contentProps` on the panel element and
 * render it only while `mounted`.
 *
 * Closes on outside pointerdown and Escape. Escape stops at the popover (an enclosing Dialog stays
 * open) and returns focus to the anchor. A menu opened inside the popover keeps it open. Repositions
 * on window resize and scroll.
 *
 * Layering: `z-[9999]`, like every kit layer (see the rule in dialog.tsx). Among kit layers the one
 * appended to `<body>` last is on top, so a popover opened from a Dialog stays above that Dialog.
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { scalePx } from '@/lib/app/uiScale';
import { isInPopupAbove } from './layers';

export type PopoverPlacement = 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end';

/** Exit time in ms; the content stays mounted this long after it closes. */
export const POPOVER_EXIT_MS = 120;

/** Content is never taller than 22rem (352 px at the 16 px root) unless `maxHeight` says otherwise; it scrolls past that. */
const MAX_HEIGHT = 352;
const VIEWPORT_MARGIN = 8;

const FOCUSABLE_SELECTOR =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

// Enter / exit keyframes live in index.css (popupIn / popupOut). They are classes, not inline
// styles, so `html[data-input='kbd'] [data-kit-pop]` can switch them off for keyboard users.
const POPOVER_MOTION = [
  'data-[state=open]:animate-[popupIn_180ms_var(--ease-out)]',
  'data-[state=closed]:animate-[popupOut_120ms_ease_forwards]',
  'data-[state=closed]:pointer-events-none',
].join(' ');

// Surface: width follows the content up to 30rem (and 92vw); matchWidth widens it to the anchor.
const POPOVER_SURFACE =
  'w-max max-w-[min(30rem,92vw)] rounded-xl border border-border bg-popover p-1.5 text-foreground shadow-lg';

// ─── Shared motion helpers (also used by Dialog and Tooltip) ──────────────────
/** False when the user asks for reduced motion (`--mv` is 0 then). Read at call time. */
export function motionAllowed(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  return getComputedStyle(document.documentElement).getPropertyValue('--mv').trim() !== '0';
}

/**
 * Keeps a layer mounted for `exitMs` after `open` turns false, so its exit animation can run.
 * Returns true while the layer should be in the DOM.
 */
export function usePresence(open: boolean, exitMs: number): boolean {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const timer = window.setTimeout(() => setMounted(false), exitMs);
    return () => window.clearTimeout(timer);
  }, [open, exitMs]);
  return open || mounted;
}

// ─── Positioning ──────────────────────────────────────────────────────────────
interface PopoverPosition {
  top: number;
  left: number;
  maxHeight: number;
  minWidth: number | undefined;
  side: 'top' | 'bottom';
  origin: string;
}

function computePosition(
  anchor: DOMRect,
  size: { width: number; height: number },
  placement: PopoverPlacement,
  gap: number,
  matchWidth: boolean,
  cap: number,
): PopoverPosition {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const margin = scalePx(VIEWPORT_MARGIN);
  const [wantSide, wantAlign] = placement.split('-') as ['bottom' | 'top', 'start' | 'end'];
  const width = matchWidth ? Math.max(size.width, anchor.width) : size.width;

  // Flip only when the wanted side is too small for the content and the other side has more room.
  const spaceBelow = vh - anchor.bottom - gap - margin;
  const spaceAbove = anchor.top - gap - margin;
  const needed = Math.min(size.height, cap);
  let side = wantSide;
  if (side === 'bottom' && spaceBelow < needed && spaceAbove > spaceBelow) side = 'top';
  else if (side === 'top' && spaceAbove < needed && spaceBelow > spaceAbove) side = 'bottom';

  const space = side === 'bottom' ? spaceBelow : spaceAbove;
  const maxHeight = Math.max(0, Math.min(cap, space));
  const height = Math.min(size.height, maxHeight);
  const top = side === 'bottom' ? anchor.bottom + gap : anchor.top - gap - height;

  // Left edges together; when that overflows the right side, right edges together instead.
  let align = wantAlign;
  let left = align === 'start' ? anchor.left : anchor.right - width;
  if (align === 'start' && left + width > vw - margin) {
    align = 'end';
    left = anchor.right - width;
  } else if (align === 'end' && left < margin) {
    align = 'start';
    left = anchor.left;
  }
  left = Math.max(margin, Math.min(left, vw - margin - width));

  return {
    top: Math.round(Math.max(margin, top)),
    left: Math.round(left),
    maxHeight: Math.floor(maxHeight),
    minWidth: matchWidth ? anchor.width : undefined,
    side,
    // Grow from the corner that touches the anchor.
    origin: `${side === 'bottom' ? 'top' : 'bottom'} ${align === 'start' ? 'left' : 'right'}`,
  };
}

function samePosition(a: PopoverPosition | null, b: PopoverPosition): boolean {
  return (
    !!a &&
    a.top === b.top &&
    a.left === b.left &&
    a.maxHeight === b.maxHeight &&
    a.minWidth === b.minWidth &&
    a.side === b.side &&
    a.origin === b.origin
  );
}

function focusAnchor(anchor: HTMLElement | null) {
  if (!anchor) return;
  const target = anchor.matches(FOCUSABLE_SELECTOR)
    ? anchor
    : (anchor.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? anchor);
  target.focus({ preventScroll: true });
}

// ─── Hook ─────────────────────────────────────────────────────────────────────
export interface UsePopoverOptions {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchorRef: React.RefObject<HTMLElement>;
  /** Default `bottom-start`. */
  placement?: PopoverPlacement;
  /** Gap between anchor and panel in px at the 16 px root. Default 6. */
  offset?: number;
  /** Make the panel at least as wide as the anchor. Default false. */
  matchWidth?: boolean;
  /**
   * Tallest the panel may grow, in px at the 16 px root (never past the room on screen). Default 352 (22rem).
   * Raise it for content with its own scrolling list and a footer that must stay visible.
   */
  maxHeight?: number;
}

export interface PopoverContentProps {
  ref: React.RefObject<HTMLDivElement>;
  className: string;
  style: React.CSSProperties;
  'data-kit-pop': '';
  'data-state': 'open' | 'closed';
  'data-side': 'top' | 'bottom' | undefined;
}

export interface UsePopoverResult {
  /** True while the panel should be in the DOM (it stays true during the exit animation). */
  mounted: boolean;
  /** Spread on the panel element; render the element only while `mounted`. */
  contentProps: PopoverContentProps;
}

export function usePopover({
  open,
  onOpenChange,
  anchorRef,
  placement = 'bottom-start',
  offset = 6,
  matchWidth = false,
  maxHeight = MAX_HEIGHT,
}: UsePopoverOptions): UsePopoverResult {
  const contentRef = useRef<HTMLDivElement>(null);
  const mounted = usePresence(open, POPOVER_EXIT_MS);
  const [position, setPosition] = useState<PopoverPosition | null>(null);
  const positionRef = useRef<PopoverPosition | null>(null);

  // Latest callback in a ref, so the document listeners registered per open never go stale.
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  const updatePosition = useCallback(() => {
    const anchor = anchorRef.current;
    const content = contentRef.current;
    if (!anchor || !content) return;
    // Measure the natural height: lift the clamp set last time, then put it back as it was.
    const previousMaxHeight = content.style.maxHeight;
    content.style.maxHeight = 'none';
    const size = { width: content.offsetWidth, height: content.offsetHeight };
    content.style.maxHeight = previousMaxHeight;

    const next = computePosition(anchor.getBoundingClientRect(), size, placement, scalePx(offset), matchWidth, scalePx(maxHeight));
    if (samePosition(positionRef.current, next)) return;
    positionRef.current = next;
    setPosition(next);
  }, [anchorRef, placement, offset, matchWidth, maxHeight]);

  // Measure before paint, then follow the anchor on resize and any scroll.
  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        updatePosition();
      });
    };
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    return () => {
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [open, updatePosition]);

  // Outside pointerdown and Escape. Clicks on the anchor are left to the anchor (it toggles).
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (contentRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      if (isInPopupAbove(target, contentRef.current)) return; // a menu opened inside this popover
      onOpenChangeRef.current(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isInPopupAbove(e.target, contentRef.current)) return;
      // Captured and stopped here so an enclosing Dialog does not close with the popover.
      e.stopPropagation();
      e.preventDefault();
      onOpenChangeRef.current(false);
      focusAnchor(anchorRef.current);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, anchorRef]);

  const contentProps: PopoverContentProps = {
    ref: contentRef,
    className: cn('fixed z-[9999] overflow-y-auto outline-none', POPOVER_SURFACE, POPOVER_MOTION),
    style: position
      ? {
          top: position.top,
          left: position.left,
          maxHeight: position.maxHeight,
          minWidth: position.minWidth,
          transformOrigin: position.origin,
        }
      : { top: 0, left: 0, visibility: 'hidden' },
    'data-kit-pop': '',
    'data-state': open ? 'open' : 'closed',
    'data-side': position?.side,
  };

  return { mounted, contentProps };
}

// ─── Component ────────────────────────────────────────────────────────────────
export interface PopoverProps extends UsePopoverOptions, Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
  children?: React.ReactNode;
}

export function Popover({
  open,
  onOpenChange,
  anchorRef,
  placement,
  offset,
  matchWidth,
  maxHeight,
  className,
  style,
  children,
  ...rest
}: PopoverProps) {
  const { mounted, contentProps } = usePopover({ open, onOpenChange, anchorRef, placement, offset, matchWidth, maxHeight });
  if (!mounted) return null;
  return createPortal(
    <div
      {...rest}
      {...contentProps}
      className={cn(contentProps.className, className)}
      style={{ ...contentProps.style, ...style }}
    >
      {children}
    </div>,
    document.body,
  );
}
Popover.displayName = 'Popover';
