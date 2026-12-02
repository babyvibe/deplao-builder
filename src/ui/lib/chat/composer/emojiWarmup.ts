/**
 * Warms the color emoji glyphs of the composer's emoji panel in the background. The first layout of its ~300 emoji costs
 * ~250 ms (font fallback + shaping of each glyph), which froze the first opening of the panel in every session; later layouts
 * reuse the browser's font caches. Here they are laid out once, off screen, one category per idle moment, well after startup.
 */
import { EMOJI_CATEGORIES } from '@/lib/chat/messages/emojiUtils';

/** Wait after the UI settled at startup before warming (startup work and the first conversation come first). */
export const EMOJI_WARMUP_DELAY_MS = 30_000;

type IdleCallback = (cb: () => void, opts?: { timeout: number }) => number;

let scheduled = false;

export function scheduleEmojiGlyphWarmup(delayMs = EMOJI_WARMUP_DELAY_MS): void {
  if (scheduled || typeof window === 'undefined' || typeof document === 'undefined') return;
  scheduled = true;
  const categories = Object.values(EMOJI_CATEGORIES);
  const requestIdle = (window as unknown as { requestIdleCallback?: IdleCallback }).requestIdleCallback;
  const nextSlice = (run: () => void) => {
    if (requestIdle) requestIdle(run, { timeout: 5_000 });
    else setTimeout(run, 200);
  };
  let index = 0;
  const warmOne = () => {
    const emojis = categories[index++];
    if (!emojis) return;
    // Same font and size as the panel's buttons (text-xl inherits the app font stack); laid out, never painted
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.className = 'text-xl';
    probe.style.cssText = 'position:fixed;left:-10000px;top:0;width:20rem;visibility:hidden;pointer-events:none';
    probe.textContent = emojis.join(' ');
    document.body.appendChild(probe);
    void probe.offsetHeight;
    probe.remove();
    nextSlice(warmOne);
  };
  setTimeout(() => nextSlice(warmOne), delayMs);
}

/** Test only. */
export function resetEmojiGlyphWarmupForTests(): void {
  scheduled = false;
}
