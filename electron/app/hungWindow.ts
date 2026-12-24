/**
 * The main window stopped answering input (BrowserWindow 'unresponsive': Chromium's hang monitor gives up after ~15 s).
 * Right after the laptop wakes, Windows pages the renderer back in while catch-up events pile up, so it can stay busy for
 * tens of seconds and then recover by itself: reloading at once would drop the conversation on screen. So the guard waits
 * for 'responsive' and acts only if the window is still hung after UNRESPONSIVE_GRACE_MS. The page then moves to a new
 * process (rendererReplace.ts); a reload stays in the hung one and never finishes.
 *
 * Chromium sends no 'unresponsive' while no input (a key, a click, a mouse move) waits for the page, and none at all while
 * DevTools is open on it. blankWindow.ts asks the page itself, so it also covers those cases.
 * Pure, tested; electron/main.ts wires it.
 */

/** How long a hung window gets to recover by itself before its page is moved to a new process. */
export const UNRESPONSIVE_GRACE_MS = 45_000;

export interface HungWindowDeps {
  now: () => number;
  log: (message: string) => void;
  warn: (message: string) => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  /** The window still exists (not closed). */
  alive: () => boolean;
  /** Moves the page to a new process (rendererReplace.ts, which also logs the reason). */
  replace: (reason: string) => void;
}

const seconds = (ms: number) => (ms / 1000).toFixed(1);

export function createHungWindowGuard(deps: HungWindowDeps) {
  /** When the current hang was first reported (null = no hang). */
  let since: number | null = null;
  let timer: unknown = null;
  /** Stops waiting; returns when the hang was first reported. */
  const stop = (): number | null => {
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
    const startedAt = since;
    since = null;
    return startedAt;
  };
  return {
    /** BrowserWindow 'unresponsive'. Repeated reports while waiting are the same hang. */
    unresponsive(): void {
      if (timer !== null) return;
      const startedAt = deps.now();
      since = startedAt;
      deps.warn(`[Hiệu năng] Cửa sổ không phản hồi: chờ ${seconds(UNRESPONSIVE_GRACE_MS)} s trước khi thay tiến trình giao diện`);
      timer = deps.setTimer(() => {
        timer = null;
        since = null;
        if (deps.alive()) deps.replace(`Cửa sổ vẫn không phản hồi sau ${seconds(deps.now() - startedAt)} s`);
      }, UNRESPONSIVE_GRACE_MS);
    },
    /** BrowserWindow 'responsive': the window recovered by itself, the page stays. */
    responsive(): void {
      const startedAt = stop();
      if (startedAt !== null) deps.log(`[Hiệu năng] Cửa sổ phản hồi lại sau ${seconds(deps.now() - startedAt)} s`);
    },
    /**
     * The page's process ended (replaced, or crashed). Chromium sends no 'responsive' for it, and the page that loads next
     * must not be replaced for the old hang.
     */
    pageGone(): void {
      stop();
    },
  };
}
