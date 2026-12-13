/**
 * A menu opened at a point (right click, ⋯ button) placed fully inside the window: below and to the right of the point when it
 * fits, otherwise above and / or to the left of it, like the system's menus. Taller than the window: pinned to the top and
 * scrolled. The size is measured after render, so it follows the items shown and the app's font size (a fixed guess of the
 * height cut the last items off with more items or a larger font).
 */
import React, { useLayoutEffect, useState } from 'react';
import { scalePx } from '@/lib/app/uiScale';

/** Gap to the window edge at the default 16 px root; scaled with the font size at use time. */
const MARGIN = 8;

export function menuPlacement(opts: {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
}): { top: number; left: number; maxHeight?: number } {
  const margin = opts.margin ?? scalePx(MARGIN);
  const maxHeight = Math.max(0, opts.viewportHeight - margin * 2);
  const height = Math.min(opts.height, maxHeight);
  let top = opts.y;
  if (opts.y + height + margin > opts.viewportHeight) {
    top = opts.y - height >= margin ? opts.y - height : Math.max(margin, opts.viewportHeight - height - margin);
  }
  let left = opts.x;
  if (opts.x + opts.width + margin > opts.viewportWidth) {
    left = opts.x - opts.width >= margin ? opts.x - opts.width : Math.max(margin, opts.viewportWidth - opts.width - margin);
  }
  return opts.height > maxHeight ? { top, left, maxHeight } : { top, left };
}

/**
 * Style (top / left, max height when needed) for the menu in `ref` opened at (x, y). Hidden until measured, so it never shows
 * at the wrong place for a frame. `deps` = what changes the menu's content (e.g. the conversation it was opened for).
 */
export function useMenuPlacement(
  ref: React.RefObject<HTMLElement | null>,
  x: number,
  y: number,
  deps: readonly unknown[] = [],
): React.CSSProperties {
  const [style, setStyle] = useState<React.CSSProperties>({ top: y, left: x, visibility: 'hidden' });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const placed = menuPlacement({
      x, y, width: el.offsetWidth, height: el.scrollHeight, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
    });
    setStyle(placed.maxHeight !== undefined ? { ...placed, overflowY: 'auto' } : placed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [x, y, ...deps]);
  return style;
}
