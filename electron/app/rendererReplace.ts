/**
 * Gives the main window's page a new renderer process.
 *
 * webContents.reload() loads the page again in the SAME process, so it helps neither a page that hangs in its own code nor
 * one whose pipe to Chromium's GPU process is dead: after one failed write Chromium drops everything sent on that pipe and
 * tells neither side. The page keeps running but never draws again (black or frozen window), and reloading it hangs the
 * new page as well. Ending the process and loading the page again gives it new pipes. The channel connections live in the
 * main process and stay up.
 *
 * The process is ended by its pid, not with webContents.forcefullyCrashRenderer(): on Windows that first starts a thread in
 * the stuck process to write a crash dump, and main waits up to 10 s for it.
 *
 * Who asks for it: hungWindow.ts (window hung), blankWindow.ts (window draws nothing or does not answer), Ctrl+R / F5 on
 * such a page, and a wake after which the app never started (main.ts reloadIfAppNotStarted).
 * Pure, tested; electron/main.ts wires it.
 */
import type { PagePaint } from './blankWindow';

/** 'render-process-gone' this long after the process was ended is still ours; later it is a crash of its own. */
export const REPLACE_EXPECT_GONE_MS = 15_000;
/** The page loads a moment after 'render-process-gone', never inside that event. */
export const REPLACE_LOAD_DELAY_MS = 200;
/**
 * Ctrl+R / F5: the page gets this many paint ticks (blankWindow.ts) to draw a few frames, and this long on top to answer at
 * all. One or two frames prove nothing: a dead page can still be ticked once a second. A slow page that misses them only
 * reloads in a new process.
 */
export const USER_RELOAD_TICKS = 3;
export const USER_RELOAD_FRAMES = 5;
export const USER_RELOAD_GRACE_MS = 1_000;

export interface RendererReplaceDeps {
  now: () => number;
  log: (message: string) => void;
  warn: (message: string) => void;
  setTimer: (fn: () => void, ms: number) => void;
  /** Process id of the page's renderer; 0 = it has none (already gone). */
  rendererPid: () => number;
  endProcess: (pid: number) => void;
  /** Loads the app page: without a live renderer Chromium starts a new one. */
  loadPage: (reason: string) => void;
  /** Whether the page draws, asked with the USER_RELOAD_ values. */
  probe: () => Promise<PagePaint>;
  /** Free RAM and how much of the page is in RAM (pageHealth.ts): logged now, the process is gone a moment later. */
  memory: () => string;
  /** Ordinary reload in the same process. */
  reload: (ignoreCache: boolean) => void;
}

export function createRendererReplacer(deps: RendererReplaceDeps) {
  /** The process was ended by us and 'render-process-gone' has not come yet. */
  let pending: { reason: string; at: number } | null = null;
  let asking = false;
  const load = (reason: string) => deps.setTimer(() => deps.loadPage(reason), REPLACE_LOAD_DELAY_MS);

  const replace = (reason: string): void => {
    if (pending && deps.now() - pending.at <= REPLACE_EXPECT_GONE_MS) return; // already on its way
    const pid = deps.rendererPid();
    deps.warn(`[Hiệu năng] ${reason}: thay tiến trình giao diện (${pid > 0 ? `pid ${pid}, ` : ''}${deps.memory()})`);
    if (pid > 0) {
      pending = { reason, at: deps.now() };
      try {
        deps.endProcess(pid);
        return; // processGone() loads the page
      } catch (err: any) {
        pending = null;
        deps.warn(`[Hiệu năng] Không tắt được tiến trình giao diện ${pid} (${err?.message || err}): chỉ tải lại trang`);
      }
    }
    load(reason);
  };

  return {
    replace,
    /**
     * webContents 'render-process-gone'. true = we ended the process ourselves: the page is about to load again and the
     * event must not count as a crash.
     */
    processGone(): boolean {
      const ended = pending;
      pending = null;
      if (!ended || deps.now() - ended.at > REPLACE_EXPECT_GONE_MS) return false;
      load(ended.reason);
      return true;
    },
    /** The user asks for a reload: a page that still draws reloads as usual, any other page gets a new process. */
    async userReload(ignoreCache = false): Promise<void> {
      if (asking) return;
      asking = true;
      try {
        const paint = await deps.probe();
        if (paint === 'painted') {
          deps.log('[main] Người dùng tải lại giao diện');
          deps.reload(ignoreCache);
        } else {
          const state = paint === null ? 'không trả lời' : paint === 'gone' ? 'không còn' : 'không vẽ được hình nào';
          replace(`Người dùng tải lại giao diện, trang ${state}`);
        }
      } finally {
        asking = false;
      }
    },
  };
}

/** The fields of Electron's before-input-event input used here. */
export interface ShortcutInput {
  type: string;
  key: string;
  control: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
}

/**
 * Reload keys of the main window: F5, Ctrl+R (Cmd+R on macOS); with Shift, or Ctrl+F5, also past the HTTP cache. null = another key.
 * Electron's default menu has Ctrl+R too, but only gets it after the page let it through: never on a page that hangs.
 */
export function reloadShortcut(input: ShortcutInput, platform: string): { ignoreCache: boolean } | null {
  if (input.type !== 'keyDown' || input.alt) return null;
  const mac = platform === 'darwin';
  const mod = mac ? input.meta : input.control;
  const otherMod = mac ? input.control : input.meta;
  if (otherMod) return null;
  const key = input.key.toLowerCase();
  if (key === 'f5') return { ignoreCache: input.shift || mod };
  if (key === 'r' && mod) return { ignoreCache: input.shift };
  return null;
}
