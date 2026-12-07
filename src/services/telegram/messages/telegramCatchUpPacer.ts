/**
 * Telegram catch-up pacing after going offline (GetDifference, ChannelDifference, TooLong channel history, conversation resync,
 * dialog watch pass). Each message is a few synchronous SQLite commands + one event:message; `await handleNewMessage` only yields a
 * microtask, so thousands of messages run as ONE block on the main thread: the UI's IPC (opening a conversation, loading messages) must wait for the
 * whole block. The pacer lets the work run for at most `sliceMs`, then rests `restMs` (setTimeout) so IPC, realtime messages and user actions
 * can get in: catch-up speed drops to about 60 %, and no block is longer than ~12 ms. With few messages nothing gets slower.
 *
 * While the app is struggling (utils/startup/ioPressure: the main thread stutters, the disk is slow) each rest lasts at least
 * `pressureRestMs`: catch-up drops to about 5 % of its speed and keeps going (messages still arrive, only later) instead of competing with
 * what the user is doing for the disk.
 *
 * One pacer is shared by all accounts and all catch-up passes: while it rests, every pass waits together (if each pass had its own pacer,
 * one pass would rest while another kept working, and the main thread would never rest).
 *
 * `due()`: the running slice is used up, the next call rests. Loops that group their writes in one transaction (DatabaseService
 * beginWriteBatch) commit when it says so, before awaiting the rest.
 */
import { ioPressureActive } from '../../../utils/startup/ioPressure';

export const CATCH_UP_SLICE_MS = 12;
export const CATCH_UP_REST_MS = 8;
export const CATCH_UP_PRESSURE_REST_MS = 250;

export interface CatchUpPacer {
  (): Promise<void>;
  due(): boolean;
}

type PacerOptions = {
  sliceMs?: number;
  restMs?: number;
  pressureRestMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** true = the app is struggling (default: ioPressure). */
  pressure?: () => boolean;
};

const monotonicNow = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function createCatchUpPacer(options: PacerOptions = {}): CatchUpPacer {
  const sliceMs = options.sliceMs ?? CATCH_UP_SLICE_MS;
  const restMs = options.restMs ?? CATCH_UP_REST_MS;
  const pressureRestMs = options.pressureRestMs ?? CATCH_UP_PRESSURE_REST_MS;
  const now = options.now ?? monotonicNow;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const pressure = options.pressure ?? (() => ioPressureActive());
  let sliceStart: number | null = null;
  let resting: Promise<void> | null = null;

  /** Opens a slice when none is open (first call, or the clock went back); true = a slice is open and not used up yet. */
  const sliceOpen = (at: number): boolean => {
    if (sliceStart === null || at < sliceStart) {
      sliceStart = at;
      return true;
    }
    return at - sliceStart < sliceMs;
  };

  const pace = (async () => {
    if (resting) return resting;
    if (sliceOpen(now())) return;
    let rest = restMs;
    try {
      if (pressure()) rest = Math.max(rest, pressureRestMs);
    } catch {
      // The pressure check must never stop catch-up
    }
    resting = sleep(rest).then(() => {
      resting = null;
      sliceStart = now();
    });
    return resting;
  }) as CatchUpPacer;
  pace.due = () => !!resting || !sliceOpen(now());
  return pace;
}

/** Items of the open conversation go first, keeping the order within each group (the order of messages within a conversation does not change). */
export function focusFirst<T>(items: T[], isFocused: (item: T) => boolean): T[] {
  const focused: T[] = [];
  const rest: T[] = [];
  for (const item of items) (isFocused(item) ? focused : rest).push(item);
  return focused.length && rest.length ? [...focused, ...rest] : items;
}
