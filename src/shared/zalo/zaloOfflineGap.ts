/**
 * When a Zalo account did not receive messages on this machine (the app was closed, the computer slept, the connection was
 * lost): Zalo does not send those messages again when the connection comes back, only "Đồng bộ tin nhắn từ điện thoại" brings
 * them. This module keeps that stretch per account so the top bar can remind the user (services/zalo/zaloOfflineGaps).
 *
 * Pure (no timers, no I/O): the service feeds it the listener events and a regular check, and saves `mark()` so the next app
 * start knows until when messages were received. Tests: src/__tests__/zalo/zaloOfflineGap.test.ts.
 */

/** A stretch without messages: from the last moment the account was live to the moment it connected again (ms). */
export interface ZaloOfflineGap {
  since: number;
  until: number;
}

/** Saved per account (app_settings) between app runs. */
export interface ZaloLiveMark {
  /** Last moment the listener was known to be connected (0 = never seen on this machine). */
  liveAt: number;
  /** The stretch still to sync from the phone, when there is one. */
  gap?: ZaloOfflineGap;
}

/** A "Đồng bộ tin nhắn từ điện thoại" range (ms, null = no limit on that side). */
export interface ZaloSyncRange {
  fromTs: number | null;
  toTs: number | null;
}

/** Time between two checks of a connected account. */
export const ZALO_LIVE_TICK_MS = 30_000;
/** Shorter stretches are not reported: Zalo reconnects within seconds (another device logging in) and seldom loses a message then. */
export const ZALO_OFFLINE_MIN_GAP_MS = 2 * 60_000;
/** The sync starts this much before the stretch: message times come from Zalo's clock, the mark from this machine's. */
export const ZALO_OFFLINE_SYNC_MARGIN_MS = 5 * 60_000;
/** A check this many intervals late means the computer slept or the app froze (timers stop): nothing was received meanwhile. */
const STALL_FACTOR = 3;

const validTime = (value: unknown): number => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Reads a saved mark (null when missing or broken). */
export function parseZaloLiveMark(raw: string | null | undefined): ZaloLiveMark | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    const liveAt = validTime(value?.liveAt);
    const since = validTime(value?.gap?.since);
    const until = validTime(value?.gap?.until);
    if (!liveAt && !(since && until)) return null;
    return { liveAt, ...(since && until && since < until ? { gap: { since, until } } : {}) };
  } catch {
    return null;
  }
}

/** Two stretches still to sync become one: from the earliest start to the latest end. */
export function mergeOfflineGap(prev: ZaloOfflineGap | null | undefined, next: ZaloOfflineGap): ZaloOfflineGap {
  if (!prev) return { ...next };
  return { since: Math.min(prev.since, next.since), until: Math.max(prev.until, next.until) };
}

export function sameOfflineGap(a: ZaloOfflineGap | null | undefined, b: ZaloOfflineGap | null | undefined): boolean {
  return (a?.since || 0) === (b?.since || 0) && (a?.until || 0) === (b?.until || 0);
}

/** The range the sync modal suggests for a stretch: a little before it, up to now. */
export function offlineSyncRange(gap: ZaloOfflineGap): { fromTs: number; toTs: null } {
  return { fromTs: Math.max(0, gap.since - ZALO_OFFLINE_SYNC_MARGIN_MS), toTs: null };
}

/**
 * A finished sync from the phone brought the stretch back: its range starts at or before the stretch and reaches its end. A range
 * without an end reaches the moment the sync started (later messages arrived live, or belong to a later stretch).
 */
export function syncCoversGap(range: ZaloSyncRange | null | undefined, startedAt: number, gap: ZaloOfflineGap): boolean {
  const from = range?.fromTs ?? null;
  if (from !== null && from > gap.since) return false;
  const end = range?.toTs ?? (validTime(startedAt) || Number.POSITIVE_INFINITY);
  return end >= gap.until;
}

export interface ZaloLiveCoverageOptions {
  tickMs?: number;
  minGapMs?: number;
  now?: () => number;
}

/** One account: whether its listener is connected now, until when it was, and the stretch still to sync. */
export class ZaloLiveCoverage {
  private live = false;
  private liveAt = 0;
  private lastCheckAt = 0;
  private gap: ZaloOfflineGap | null = null;

  constructor(private readonly opts: ZaloLiveCoverageOptions = {}) {}

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private get tickMs(): number {
    return this.opts.tickMs ?? ZALO_LIVE_TICK_MS;
  }

  private get minGapMs(): number {
    return this.opts.minGapMs ?? ZALO_OFFLINE_MIN_GAP_MS;
  }

  /** The last check is far too old: the computer slept (or the app froze) since then. */
  private stalled(now: number): boolean {
    return this.lastCheckAt > 0 && now - this.lastCheckAt > this.tickMs * STALL_FACTOR;
  }

  /** Until when the account was live, seen from `now` while connected. */
  private liveUntil(now: number): number {
    return this.stalled(now) ? this.lastCheckAt : now;
  }

  /** Adds a stretch when long enough; returns the stretch to report (merged), or null. */
  private open(since: number, until: number): ZaloOfflineGap | null {
    if (!(since > 0) || until - since < this.minGapMs) return null;
    this.gap = mergeOfflineGap(this.gap, { since, until });
    return { ...this.gap };
  }

  /** What the previous app run saved. */
  load(mark: ZaloLiveMark | null | undefined): void {
    if (!mark) return;
    this.liveAt = Math.max(this.liveAt, validTime(mark.liveAt));
    if (mark.gap && mark.gap.since > 0 && mark.gap.until > mark.gap.since) this.gap = mergeOfflineGap(this.gap, mark.gap);
  }

  isLive(): boolean {
    return this.live;
  }

  /** The stretch still to sync (null = none). */
  pendingGap(): ZaloOfflineGap | null {
    return this.gap ? { ...this.gap } : null;
  }

  /**
   * The listener connected: the time since the account was last live had no messages. Returns the stretch to remind about
   * (merged with one still open), or null when it was short or the account was never live on this machine.
   */
  connected(): ZaloOfflineGap | null {
    const now = this.now();
    let reported: ZaloOfflineGap | null = null;
    if (!this.live) reported = this.open(this.liveAt, now);
    else if (this.stalled(now)) reported = this.open(this.lastCheckAt, now);
    this.live = true;
    this.liveAt = now;
    this.lastCheckAt = now;
    return reported;
  }

  /** The listener lost its connection: live until now, or until the last check when the computer slept first. */
  disconnected(): void {
    if (!this.live) return;
    this.liveAt = this.liveUntil(this.now());
    this.live = false;
  }

  /**
   * Regular check. `connected` = the listener is connected right now. A connected account whose check comes far too late slept
   * with its socket still open: that stretch is reported like a reconnect.
   */
  tick(connected: boolean): ZaloOfflineGap | null {
    if (!connected) {
      this.disconnected();
      return null;
    }
    if (!this.live) return this.connected();
    const now = this.now();
    const reported = this.stalled(now) ? this.open(this.lastCheckAt, now) : null;
    this.liveAt = now;
    this.lastCheckAt = now;
    return reported;
  }

  /** A sync from the phone finished: true when it covered the stretch (the stretch is then closed). */
  synced(range: ZaloSyncRange | null | undefined, startedAt: number): boolean {
    if (!this.gap || !syncCoversGap(range, startedAt, this.gap)) return false;
    this.gap = null;
    return true;
  }

  /** The user chose not to sync this stretch. */
  dismiss(): boolean {
    const had = !!this.gap;
    this.gap = null;
    return had;
  }

  /** What to save. `final` (the app quits): a connected account was live until now. */
  mark(final = false): ZaloLiveMark {
    const liveAt = this.live && final ? this.liveUntil(this.now()) : this.liveAt;
    return { liveAt, ...(this.gap ? { gap: { ...this.gap } } : {}) };
  }
}
