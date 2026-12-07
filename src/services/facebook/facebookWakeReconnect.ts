/**
 * Facebook after the computer wakes up.
 *
 * The MQTT listener notices a socket that died during the sleep only at its next keepalive, and then waits out its backoff.
 * That backoff keeps growing while the machine dozes in and out of Modern Standby (every try fails without a network): 60 s a
 * try, later 5 minutes. So one account came back at once while another stayed offline for minutes, depending on where each
 * listener's timer happened to be.
 *
 * Here every running account connects again a moment after a wake signal: powerMonitor resume / unlock (systemIdle.onSystemPower),
 * or a tick that runs far later than due (the process was frozen; the shared wake watch only reports gaps over 2 minutes).
 * Accounts the user disconnected have no running service and are left alone.
 */

/** What an account did on a wake signal (FacebookService.reconnectAfterWake). */
export type FacebookWakeAction =
  /** The socket is healthy: nothing to do. */
  | 'connected'
  /** A connect is already running. */
  | 'connecting'
  /** The listener connects now instead of after its backoff. */
  | 'reconnecting'
  /** Left alone on purpose: expired login, MQTT turned off after repeated queue overflows. */
  | 'skipped'
  /** No listener left to wake (an earlier connect failed): needs the full connect (new session + listener). */
  | 'needs-connect';

export interface FacebookWakeAccount {
  id: string;
  reconnectAfterWake(reason: string): FacebookWakeAction;
}

export interface FacebookWakeDeps {
  /** Running accounts (FacebookConnectionManager), removed ones left out. */
  accounts: () => FacebookWakeAccount[];
  /** Full connect for an account with no listener left to wake. */
  connect: (id: string, reason: string) => Promise<void>;
  log: (message: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  setRepeat?: (fn: () => void, ms: number) => unknown;
  clearRepeat?: (handle: unknown) => void;
}

/** Wait after the wake signal: Wi-Fi needs a moment to come back. The listener retries quickly after that anyway. */
export const FB_WAKE_DELAY_MS = 3_000;
/** Signals closer together than this are one wake (powerMonitor resume, unlock and the freeze tick report the same one). */
export const FB_WAKE_DEDUPE_MS = 10_000;
export const FB_FREEZE_TICK_MS = 10_000;
/** A tick this much later than due: the process was frozen (asleep, Modern Standby) long enough for the socket to die. */
export const FB_FREEZE_LATE_MS = 15_000;

export interface FacebookWakeReconnect {
  /** A wake signal: reconnects a moment later. Repeated signals for the same wake run once. */
  trigger(reason: string): void;
  /** Starts the tick that notices a frozen process. */
  startFreezeWatch(): void;
  stop(): void;
}

export function createFacebookWakeReconnect(deps: FacebookWakeDeps): FacebookWakeReconnect {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => {
    const handle = setTimeout(fn, ms);
    (handle as any)?.unref?.();
    return handle;
  });
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as any));
  const setRepeat = deps.setRepeat ?? ((fn: () => void, ms: number) => {
    const handle = setInterval(fn, ms);
    (handle as any)?.unref?.();
    return handle;
  });
  const clearRepeat = deps.clearRepeat ?? ((handle: unknown) => clearInterval(handle as any));

  let pending: unknown = null;
  let lastRunAt = Number.NEGATIVE_INFINITY;
  let tick: unknown = null;
  /** Full connects still running: a second wake does not start another one for the same account. */
  const connecting = new Set<string>();

  const run = (reason: string): void => {
    lastRunAt = now();
    const outcome: string[] = [];
    for (const account of deps.accounts()) {
      let action: FacebookWakeAction;
      try {
        action = account.reconnectAfterWake(reason);
      } catch (err: any) {
        deps.log(`[FacebookWake] ${account.id}: ${err?.message || err}`);
        continue;
      }
      if (action === 'needs-connect') {
        if (connecting.has(account.id)) {
          action = 'connecting';
        } else {
          connecting.add(account.id);
          deps.connect(account.id, reason)
            .catch((err: any) => deps.log(`[FacebookWake] ${account.id}: full connect failed: ${err?.message || err}`))
            .finally(() => connecting.delete(account.id));
        }
      }
      outcome.push(`${account.id} ${action}`);
    }
    if (outcome.length) deps.log(`[FacebookWake] ${reason}: ${outcome.join(', ')}`);
  };

  const trigger = (reason: string): void => {
    if (pending !== null) return;
    if (now() - lastRunAt < FB_WAKE_DEDUPE_MS) return;
    pending = setTimer(() => {
      pending = null;
      run(reason);
    }, FB_WAKE_DELAY_MS);
  };

  return {
    trigger,
    startFreezeWatch() {
      if (tick !== null) return;
      let last = now();
      tick = setRepeat(() => {
        const at = now();
        const late = at - last - FB_FREEZE_TICK_MS;
        last = at;
        if (late > FB_FREEZE_LATE_MS) trigger('freeze');
      }, FB_FREEZE_TICK_MS);
    },
    stop() {
      if (pending !== null) clearTimer(pending);
      pending = null;
      if (tick !== null) clearRepeat(tick);
      tick = null;
    },
  };
}
