/**
 * A window in use that shows nothing: black, or frozen on its last picture. There are two such states:
 *  - The page draws nothing, but still runs and takes clicks: its pipe to Chromium's GPU process died (rendererReplace.ts).
 *    No event reports it.
 *  - The page does not answer: Windows moved it to the page file because the RAM ran out, its code hangs, or its pipe to the
 *    main process died. Chromium only reports 'unresponsive' (hungWindow.ts) when input (a key, a click, a mouse move)
 *    waits for the page, and never while DevTools is open on it (always in dev), where the window would stay black.
 *
 * So main asks the page for two animation frames: a moment after the window gets the focus (shown from the tray, restored,
 * switched to), after a wake that painted nothing (wakeRepaint.ts) and every BLANK_CHECK_EVERY_MS.
 *  - Visible, its timers run, but no frame: asked once more after a full repaint request, then moved to a new process.
 *    (Chromium may go on ticking a dead page once a second until 100 ticks went unanswered, so it can take ~2 minutes to
 *    notice; a slow but healthy page also gets a frame now and then, so fewer frames than usual is not a reason to act.)
 *  - No answer: asked again and again. A new process after SILENT_STUCK_MS, or after SILENT_BUSY_MS when the old one is
 *    getting somewhere (pageHealth.ts), because then the page comes back by itself with everything still on screen.
 *
 * A new process closes the open conversation (typed text is saved as a draft while typing), so the guard only looks at a
 * window that is certainly in use: on screen and focused (a covered window may stop drawing on macOS / Linux), the screen
 * unlocked, recent keyboard or mouse input, not in the first seconds after a wake (Windows is still paging the GPU process
 * back in), and it acts at most BLANK_REPLACE_LIMIT times per BLANK_REPLACE_WINDOW_MS. Ctrl+R / F5 does not wait for this.
 * Pure, tested; electron/main.ts wires it.
 */
import { isWorking, type ProcessUsage } from './pageHealth';

/** The page counts these while it waits for a frame. Counted in the page: a busy or paged-out page does not run out of time. */
export const PAINT_TICK_MS = 500;
/** No frame for this many ticks: suspicious, ask for a full repaint. */
export const BLANK_FIRST_TICKS = 10;
/** Still none for this many more: the page cannot draw any more. */
export const BLANK_CONFIRM_TICKS = 20;
/** Animation frames that prove the page draws. */
export const BLANK_FRAMES = 2;
/** On top of the ticks, for a page that is slow to start answering. No answer at all is not 'blank'. */
export const BLANK_ANSWER_GRACE_MS = 5_000;
/** The frames came, but only after this long: logged with the free RAM. */
export const PAINT_SLOW_MS = 3_000;
/** A page that gave no answer is asked again, each time for this long. */
export const SILENT_ASK_MS = 5_000;
/** No answer for this long and nothing happens in its process: stuck. Chromium too calls a page hung after 15 s. */
export const SILENT_STUCK_MS = 15_000;
/** No answer, but its process works: as long as hungWindow.ts gives it (15 s until the report + 45 s). */
export const SILENT_BUSY_MS = 60_000;
/** A wait that ended this much too late says nothing about the page: main itself was stuck. The page's time starts again. */
export const OVERSLEPT_MS = 3_000;
/** This much too late: the machine slept (a main stuck on a busy disk is back within half a minute). */
export const SLEPT_MS = 60_000;
export const BLANK_CHECK_EVERY_MS = 30_000;
/** Just focused: let Chromium draw first. */
export const BLANK_SETTLE_MS = 1_000;
/** After a wake or unlock. */
export const BLANK_WAKE_QUIET_MS = 20_000;
/** No keyboard / mouse input for this long: nobody is waiting for the window. */
export const BLANK_USER_IDLE_S = 60;
export const BLANK_REPLACE_LIMIT = 2;
export const BLANK_REPLACE_WINDOW_MS = 10 * 60_000;

/**
 * 'painted' = the animation frames came; 'hidden' = Chromium does not show the page (minimized, covered, screen locked);
 * 'blank' = visible and running, but the frames did not come; 'gone' = there is no page to ask (window closed, page crashed
 * or loaded again in the meantime); null = no answer.
 */
export type PagePaint = 'painted' | 'hidden' | 'blank' | 'gone' | null;

/** Script for the page: resolves to 'painted' after `frames` animation frames, to 'blank' when `ticks` pass first. */
export function paintProbeScript(ticks: number, frames: number): string {
  return `new Promise((resolve) => {
  let ticks = ${ticks};
  let frames = ${frames};
  const finish = (state) => { clearInterval(timer); resolve(state); };
  const timer = setInterval(() => {
    if (document.visibilityState !== 'visible') finish('hidden');
    else if (--ticks <= 0) finish('blank');
  }, ${PAINT_TICK_MS});
  const next = () => { if (--frames < 0) finish('painted'); else requestAnimationFrame(next); };
  if (document.visibilityState !== 'visible') finish('hidden');
  else next();
})`;
}

export interface BlankWindowDeps {
  now: () => number;
  log: (message: string) => void;
  warn: (message: string) => void;
  setTimer: (fn: () => void, ms: number) => void;
  /** The window is open, not minimized or hidden in the tray, and focused. */
  inFront: () => boolean;
  /** The screen is unlocked and there was input in the last BLANK_USER_IDLE_S. */
  userPresent: () => boolean;
  /** Time of the last wake / unlock (0 = none since the app opened). */
  lastWakeAt: () => number;
  /** Runs paintProbeScript(ticks, BLANK_FRAMES) in the page. */
  probe: (ticks: number) => Promise<PagePaint>;
  /** Whether the page answers anything within `ms`; null = no page to ask ('gone'). */
  answers: (ms: number) => Promise<boolean | null>;
  /** What the page's process did so far (pageHealth.ts); null = unknown. */
  usage: () => ProcessUsage | null;
  /** Free RAM and how much of the page is in RAM, for the log (pageHealth.ts). */
  memory: () => string;
  /** Somebody works in DevTools: the page may be stopped at a breakpoint. */
  debugging: () => boolean;
  /** Asks Chromium to draw the whole window again. */
  repaint: () => void;
  /** Moves the page to a new process (rendererReplace.ts). */
  replace: (reason: string) => void;
}

/** One question to the page and what came back. */
interface Asked {
  paint: PagePaint;
  at: number;
  /** What the page's process had done when it was asked. */
  before: ProcessUsage | null;
  /** How much later than planned the answer or the end of the wait came. */
  late: number;
}

const seconds = (ms: number) => (ms / 1000).toFixed(1);
const ticksMs = (ticks: number) => ticks * PAINT_TICK_MS;

export function createBlankWindowGuard(deps: BlankWindowDeps) {
  let checking = false;
  let soon = false;
  const replacedAt: number[] = [];

  const awake = () => deps.now() - deps.lastWakeAt() >= BLANK_WAKE_QUIET_MS;
  const inUse = () => deps.inFront() && awake() && deps.userPresent();
  const lateBy = (askedAt: number, planned: number) => deps.now() - askedAt - planned;

  const replace = (what: string) => {
    replacedAt.push(deps.now());
    deps.replace(`${what} (lần ${replacedAt.length}, tối đa ${BLANK_REPLACE_LIMIT} lần trong ${BLANK_REPLACE_WINDOW_MS / 60_000} phút)`);
  };

  /** Asks for the frames. */
  const ask = async (ticks: number): Promise<Asked> => {
    const before = deps.usage();
    const at = deps.now();
    const paint = await deps.probe(ticks);
    return { paint, at, before, late: lateBy(at, ticksMs(ticks) + BLANK_ANSWER_GRACE_MS) };
  };

  /**
   * The page gave no answer to `asked`. The window was in front then, so somebody saw it. From here on it may lose the focus:
   * people switch away from a black window, and it has to be back when they return.
   */
  const waitForAnswer = async (asked: Asked): Promise<void> => {
    if (deps.debugging() || asked.late > SLEPT_MS) return;
    const silent = () => seconds(deps.now() - asked.at);
    deps.warn(`[Hiệu năng] Giao diện không trả lời trong ${silent()} s (${deps.memory()})`);
    // The same full disk that holds up the page holds up main too: its time counts from when main could ask again
    let since = asked.late > OVERSLEPT_MS ? deps.now() : asked.at;
    let last = asked.before;
    for (let asks = 0; asks < SILENT_BUSY_MS / SILENT_ASK_MS; asks++) {
      const askedAt = deps.now();
      const answered = await deps.answers(SILENT_ASK_MS);
      const late = lateBy(askedAt, SILENT_ASK_MS);
      if (answered === null || !awake() || late > SLEPT_MS) return;
      if (answered) {
        deps.log(`[Hiệu năng] Giao diện trả lời lại sau ${silent()} s`);
        return;
      }
      if (late > OVERSLEPT_MS) since = deps.now();
      const usage = deps.usage();
      const limit = isWorking(last, usage) ? SILENT_BUSY_MS : SILENT_STUCK_MS;
      last = usage;
      if (deps.now() - since < limit) continue;
      if (!deps.debugging()) replace(`Giao diện không trả lời trong ${silent()} s`);
      return;
    }
  };

  const run = async () => {
    while (replacedAt.length && deps.now() - replacedAt[0] > BLANK_REPLACE_WINDOW_MS) replacedAt.shift();
    if (replacedAt.length >= BLANK_REPLACE_LIMIT || !inUse()) return;
    const first = await ask(BLANK_FIRST_TICKS);
    if (first.paint === null) {
      await waitForAnswer(first);
      return;
    }
    if (first.late > OVERSLEPT_MS) return;
    const took = deps.now() - first.at;
    if (first.paint === 'painted' && took >= PAINT_SLOW_MS) {
      deps.warn(`[Hiệu năng] Cửa sổ mất ${seconds(took)} s mới vẽ được hình (${deps.memory()})`);
    }
    if (first.paint !== 'blank' || !inUse()) return;
    deps.warn(`[Hiệu năng] Cửa sổ đang mở nhưng không vẽ được hình nào trong ${seconds(ticksMs(BLANK_FIRST_TICKS))} s: yêu cầu vẽ lại`);
    deps.repaint();
    const again = await ask(BLANK_CONFIRM_TICKS);
    if (again.paint === null) {
      await waitForAnswer(again);
      return;
    }
    if (again.late > OVERSLEPT_MS) return;
    if (again.paint === 'painted') {
      deps.log('[Hiệu năng] Cửa sổ đã vẽ lại được');
      return;
    }
    if (again.paint !== 'blank' || !inUse()) return; // the next check looks again
    replace(`Cửa sổ vẫn không vẽ được hình nào sau ${seconds(ticksMs(BLANK_FIRST_TICKS + BLANK_CONFIRM_TICKS))} s`);
  };

  const check = async (): Promise<void> => {
    if (checking) return;
    checking = true;
    try {
      await run();
    } catch { /* the window was closed in the middle of a check; the next one starts over */ } finally {
      checking = false;
    }
  };

  return {
    check,
    /** The window just got the focus: one check after BLANK_SETTLE_MS. */
    checkSoon(): void {
      if (soon) return;
      soon = true;
      deps.setTimer(() => {
        soon = false;
        void check();
      }, BLANK_SETTLE_MS);
    },
  };
}
