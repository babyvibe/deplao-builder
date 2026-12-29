import React, { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';

interface RailScrollAreaProps {
  className?: string;
  children: React.ReactNode;
}

/**
 * Vertical scroller with a zero-gutter overlay scrollbar (Telegram style).
 * Content stays 100% edge-to-edge and centered; a thin thumb floats inside
 * the right edge only while the rail is hovered and actually overflows.
 */
export function RailScrollArea({ className, children }: RailScrollAreaProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ top: number; height: number } | null>(null);

  const updateThumb = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const { scrollTop, scrollHeight, clientHeight } = el;
    if (scrollHeight <= clientHeight + 1) {
      setThumb(null);
      return;
    }
    const trackPadding = 4;
    const trackHeight = Math.max(0, clientHeight - trackPadding * 2);
    const height = Math.max(24, (clientHeight / scrollHeight) * trackHeight);
    const maxScroll = scrollHeight - clientHeight;
    const top = trackPadding + (scrollTop / maxScroll) * (trackHeight - height);
    setThumb({ top, height });
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateThumb();
    el.addEventListener('scroll', updateThumb, { passive: true });
    const ro = new ResizeObserver(updateThumb);
    ro.observe(el);
    const mo = new MutationObserver(updateThumb);
    mo.observe(el, { childList: true, subtree: true });
    return () => {
      el.removeEventListener('scroll', updateThumb);
      ro.disconnect();
      mo.disconnect();
    };
  }, [updateThumb]);

  return (
    <div className="group/rail relative min-h-0 flex-1 overflow-hidden">
      <div
        ref={scrollRef}
        className={cn('scrollbar-none h-full overflow-y-auto', className)}
      >
        {children}
      </div>
      {thumb && (
        <span
          aria-hidden
          className="pointer-events-none absolute right-0.5 w-[0.1875rem] rounded-full bg-border-strong/80 opacity-0 transition-opacity duration-150 group-hover/rail:opacity-100"
          style={{ top: `${thumb.top}px`, height: `${thumb.height}px` }}
        />
      )}
    </div>
  );
}
