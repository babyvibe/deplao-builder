/**
 * Keeps the loading of all Pages slow and one at a time: they are all asked for with the sessions of real people, and
 * several Pages loading together on a steady rhythm gets accounts checkpointed.
 *
 * One request goes at a time, whichever Page it is for. A background run keeps the turn until it is done, first for the
 * recent conversations of every Page (tier 'recent'), then for the rest (tier 'slow', with long random pauses). It
 * gives way between two requests to anything more urgent: what the person asked for ('user'), then another Page's recent
 * conversations.
 */
import { fbpDeps } from '../fbpDeps';

/** Conversations loaded at the normal pace; further down the list, the pace drops. */
export const FBP_RECENT_CHATS = 100;
const DAY_MS = 86_400_000;

export type FbpTier = 'user' | 'recent' | 'slow';
const RANK: Record<FbpTier, number> = { user: 0, recent: 1, slow: 2 };

/** Pauses of the slow tier, in ms. */
const SPREAD = [8_000, 25_000] as const;
/** After this many slow requests (drawn anew each time) comes a longer break. */
const BREAK_AFTER = [25, 45] as const;
const BREAK = [60_000, 180_000] as const;
/** Before the background work moves on to another Page. */
const SWITCH = [20_000, 60_000] as const;

const between = ([from, to]: readonly [number, number]): number => Math.floor(from + Math.random() * (to - from));

/** Conversations last written in before this are old: one to two days ago, drawn for each run. */
export const fbpRecentSince = (now: number): number => now - between([DAY_MS, 2 * DAY_MS]);

/** The pause of the slow tier. */
export const fbpSpreadMs = (): number => between(SPREAD);

interface Waiter { turn: FbpTurn; go: () => void }

let owner: FbpTurn | null = null;
let waiting: Waiter[] = [];
let lastBackground = '';
let order = 0;

function next(): void {
  if (owner || !waiting.length) return;
  waiting.sort((a, b) => RANK[a.turn.tier] - RANK[b.turn.tier] || a.turn.order - b.turn.order);
  const { turn, go } = waiting.shift()!;
  owner = turn;
  go();
}

export class FbpTurn {
  /** Place among those of the same tier: kept when giving way, so the same Page goes on afterwards. */
  order = ++order;
  private closed = false;
  private requests = 0;
  private breakAt = between(BREAK_AFTER);
  private waiter: Waiter | null = null;

  constructor(readonly accountId: string, public tier: FbpTier) {}

  /** Resolves when it is this one's turn (at once after close: the caller sees that it was stopped). */
  async take(): Promise<void> {
    if (this.closed || owner === this) return;
    await new Promise<void>((go) => {
      this.waiter = { turn: this, go };
      waiting.push(this.waiter);
      next();
    });
    this.waiter = null;
    if (this.closed || this.tier === 'user') return;
    const other = lastBackground && lastBackground !== this.accountId;
    lastBackground = this.accountId;
    if (other) await fbpDeps().pause(between(SWITCH));
  }

  /** The pause after a request: from–to in the normal tiers, much longer in the slow one. */
  async rest(from: number, to: number): Promise<void> {
    let ms = between([from, to]);
    if (this.tier === 'slow') {
      ms = fbpSpreadMs();
      if (++this.requests >= this.breakAt) {
        ms += between(BREAK);
        this.requests = 0;
        this.breakAt = between(BREAK_AFTER);
      }
    }
    await fbpDeps().pause(ms);
    if (this.closed || !waiting.some((w) => RANK[w.turn.tier] < RANK[this.tier])) return;
    this.release();
    await this.take();
  }

  /** On to the slow part: behind everybody who is already there, after a pause. */
  async slowDown(): Promise<void> {
    if (this.closed) return;
    this.release();
    this.tier = 'slow';
    this.order = ++order;
    await this.take();
    if (!this.closed) await fbpDeps().pause(fbpSpreadMs());
  }

  release(): void {
    if (owner !== this) return;
    owner = null;
    next();
  }

  /** The run is over or stopped: gives up the turn and its place in the queue. */
  close(): void {
    this.closed = true;
    const { waiter } = this;
    if (waiter && waiting.includes(waiter)) {
      waiting = waiting.filter((w) => w !== waiter);
      waiter.go();
    }
    this.release();
  }
}

export function resetFbpTurnsForTests(): void {
  owner = null;
  waiting = [];
  lastBackground = '';
}
