import { useLayoutEffect, useRef, useState } from 'react';

/** Width of an element in rem of the real root font size (media queries ignore it), so layouts follow the frame, not the screen. */
export function useFrameRem<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [rem, setRem] = useState(80);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setRem(el.clientWidth / root);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, rem] as const;
}
