/**
 * Which stretch of time one Facebook account may have missed Messenger messages in, for the automatic catch-up
 * (FacebookHistorySyncService.catchUp).
 *
 * Deplao only receives messages while it runs and Messenger delivers them. Nothing brings back what arrived meanwhile:
 *  - a fresh connect (app start, Kết nối lại, a new cookie) starts MQTT from the current sequence id;
 *  - the bridge drops older messages that Messenger hands over again after its LightSpeed socket reconnects;
 *  - its first page only holds the newest messages of a few conversations.
 * The service checks the connection every `tickMs` and reports drops; this class keeps the earliest moment since which
 * messages may be missing and says when to catch up (the connection works again). It also says when to try a failed run
 * again. Pure (no timers, no I/O) so the rules are unit-tested (src/__tests__/facebook/facebookCoverage.test.ts).
 */

/** Saved per account (app_settings) so the next app start knows where to catch up from. */
export interface FbCoverageMark {
  /** Last check (ms) that found Messenger delivering messages to this machine. */
  liveAt: number;
  /** Start (ms) of a stretch that still has to be caught up, when there is one. */
  gapSince?: number;
}

export interface FbCoverageOptions {
  /** Time between two checks. A much longer silence means the computer slept or the app froze (timers stop). */
  tickMs: number;
  /** A drop shorter than this is skipped unless forced: MQTT replays what it missed after a short reconnect. */
  minGapMs: number;
  /** Waits before a failed catch-up is tried again; after the last one that stretch is dropped. */
  retryMs?: readonly number[];
  /** Least time between the end of one catch-up and the start of the next (a flapping socket runs one per spacing). */
  spacingMs?: number;
  now?: () => number;
}

/** Waits between tries of a catch-up that did not load everything (Facebook slow, connection lost midway). */
export const FB_COVERAGE_RETRY_MS: readonly number[] = [2 * 60_000, 5 * 60_000, 10 * 60_000, 20 * 60_000, 30 * 60_000, 30 * 60_000];

/** What happened to a catch-up run (logged by the service). */
export type FbCoverageOutcome = 'ok' | 'dropped' | 'retry' | 'gave_up' | 'none';

export class FacebookCoverage {
  private lastLiveAt = 0;
  private lastTickAt = 0;
  private pendingSince = 0;
  private pendingForced = false;
  /** Start of the stretch the running catch-up loads (null = none running). */
  private running: number | null = null;
  private failures = 0;
  private retryAt = 0;

  constructor(private readonly opts: FbCoverageOptions) {}

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  /**
   * The account connects for the first time in this app run: messages since the saved mark may be missing. Without a mark
   * (first run with this feature) the newest stored message is the best bound; without one either (new login) there is
   * nothing to catch up.
   */
  start(mark: FbCoverageMark | null | undefined, newestStoredMs: number): void {
    const saved = [mark?.gapSince, mark?.liveAt].map(v => Number(v)).filter(v => Number.isFinite(v) && v > 0);
    const since = saved.length ? Math.min(...saved) : Math.max(0, Number(newestStoredMs) || 0);
    if (since > 0) this.markGap(since, true);
  }

  /** Messages since `sinceMs` may be missing. `force`: catch up even a short stretch (nothing replays it). */
  markGap(sinceMs: number, force = false): void {
    const since = Math.round(Number(sinceMs));
    if (!Number.isFinite(since) || since <= 0) return;
    this.pendingSince = this.pendingSince ? Math.min(this.pendingSince, since) : since;
    if (force) this.pendingForced = true;
  }

  /** Messages stopped now (disconnect, the transport dropped): the stretch since the last good check may be missing. */
  markDrop(force = false): void {
    this.markGap(this.lastLiveAt || this.now(), force);
  }

  /**
   * One check. `healthy` = Messenger delivers messages to this machine right now. Returns the start of a stretch to catch
   * up now (0 = nothing to do); the caller reports the result with done() or requeue().
   */
  tick(healthy: boolean): number {
    const now = this.now();
    // No check for far longer than the interval: the computer slept or the app froze
    if (this.lastTickAt && now - this.lastTickAt > this.opts.tickMs * 3 && this.lastLiveAt) this.markGap(this.lastLiveAt, true);
    this.lastTickAt = now;
    if (!healthy) {
      if (this.lastLiveAt) this.markGap(this.lastLiveAt);
      return 0;
    }
    this.lastLiveAt = now;
    if (!this.pendingSince || this.running !== null || now < this.retryAt) return 0;
    if (!this.pendingForced && now - this.pendingSince < this.opts.minGapMs) {
      this.clearPending();
      return 0;
    }
    const since = this.pendingSince;
    this.clearPending();
    this.running = since;
    return since;
  }

  /**
   * The catch-up started by tick() finished. ok = every conversation loaded; dropped = the user stopped it (not tried
   * again). Otherwise the stretch is tried again later, and dropped after the last retry.
   */
  done(ok: boolean, opts: { dropped?: boolean } = {}): FbCoverageOutcome {
    const since = this.running;
    this.running = null;
    if (since === null) return 'none';
    if (ok || opts.dropped) {
      this.failures = 0;
      this.retryAt = this.opts.spacingMs ? this.now() + this.opts.spacingMs : 0;
      return ok ? 'ok' : 'dropped';
    }
    const waits = this.opts.retryMs ?? FB_COVERAGE_RETRY_MS;
    this.failures += 1;
    if (this.failures > waits.length) {
      this.failures = 0;
      this.retryAt = this.opts.spacingMs ? this.now() + this.opts.spacingMs : 0;
      return 'gave_up';
    }
    this.retryAt = this.now() + waits[this.failures - 1];
    this.markGap(since, true);
    return 'retry';
  }

  /** The catch-up could not start (the account went offline first): back to pending, no retry wait. */
  requeue(): void {
    const since = this.running;
    this.running = null;
    if (since !== null) this.markGap(since, true);
  }

  isRunning(): boolean {
    return this.running !== null;
  }

  /** Last check that found Messenger delivering (0 = none yet in this run). */
  liveAt(): number {
    return this.lastLiveAt;
  }

  /** What to save for the next app start. */
  mark(): FbCoverageMark {
    const open = [this.pendingSince, this.running ?? 0].filter(v => v > 0);
    return {
      liveAt: this.lastLiveAt,
      ...(open.length ? { gapSince: Math.min(...open) } : {}),
    };
  }

  private clearPending(): void {
    this.pendingSince = 0;
    this.pendingForced = false;
  }
}
