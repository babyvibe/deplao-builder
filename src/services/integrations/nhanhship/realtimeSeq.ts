/**
 * RealtimeSeq: orders the change messages of one `/live` connection by `seq`.
 *
 * Rules from nhanh-ship-api.md:
 *  - `seq <= lastSeq` → duplicate, drop.
 *  - `seq > lastSeq + 1` → report a gap so the caller fetches `GET /changes?since=lastSeq`.
 *  - Messages that arrive early wait in a buffer and are released strictly in order.
 *  - When catch-up is done and a gap is still open, jump to the smallest buffered seq (the caller logs it) so the
 *    stream never gets stuck.
 *  - Everything applied before the first `ready` of the process is marked `catchUp` (the UI batches those notices).
 */

export interface SeqMessageLike {
  seq?: number;
}

export interface SeqGap {
  from: number;
  to: number;
}

export interface SeqPushResult<T> {
  ready: T[];
  gap: SeqGap | null;
}

function normalizeSeq(value: unknown): number {
  const seq = Math.floor(Number(value) || 0);
  return seq > 0 ? seq : 0;
}

export class RealtimeSeq<T extends SeqMessageLike = SeqMessageLike> {
  private last: number;
  private buffer = new Map<number, T>();
  private gapFrom: number | null = null;
  private catchUpMode: boolean;

  constructor(initialLastSeq = 0, opts: { catchUp?: boolean } = {}) {
    this.last = normalizeSeq(initialLastSeq);
    this.catchUpMode = opts.catchUp !== false;
  }

  get lastSeq(): number {
    return this.last;
  }

  get isCatchingUp(): boolean {
    return this.catchUpMode;
  }

  get pendingCount(): number {
    return this.buffer.size;
  }

  /** The first `{type:'ready'}` of the process arrived: later messages are live, not catch-up. */
  markReady(): void {
    this.catchUpMode = false;
  }

  /** Absolute position after `/changes` (or a resync). Drops buffered messages that are already covered. */
  setLastSeq(seq: number): void {
    this.last = normalizeSeq(seq);
    for (const key of [...this.buffer.keys()]) {
      if (key <= this.last) this.buffer.delete(key);
    }
  }

  reset(seq = 0): void {
    this.last = normalizeSeq(seq);
    this.buffer.clear();
    this.gapFrom = null;
    this.catchUpMode = true;
  }

  push(message: T): SeqPushResult<T> {
    const seq = normalizeSeq(message?.seq);
    if (!seq || seq <= this.last) return { ready: [], gap: null };
    if (!this.buffer.has(seq)) this.buffer.set(seq, message);
    return this.collect();
  }

  /** Release every buffered message that is now contiguous (after `/changes` advanced lastSeq). */
  drain(): SeqPushResult<T> {
    return this.collect();
  }

  /**
   * Catch-up finished but a gap is still open (the server no longer has those events): jump to the smallest
   * buffered seq so the stream continues. Returns the jumped-to seq (null when nothing is buffered).
   */
  skipGap(): { ready: T[]; jumpedTo: number | null } {
    if (!this.buffer.size) return { ready: [], jumpedTo: null };
    const smallest = Math.min(...this.buffer.keys());
    if (smallest <= this.last + 1) {
      return { ready: this.collect().ready, jumpedTo: null };
    }
    this.last = smallest - 1;
    this.gapFrom = null;
    const collected = this.collect();
    return { ready: collected.ready, jumpedTo: smallest };
  }

  private collect(): SeqPushResult<T> {
    const ready: T[] = [];
    while (true) {
      const next = this.buffer.get(this.last + 1);
      if (!next) break;
      this.buffer.delete(this.last + 1);
      this.last += 1;
      ready.push(next);
    }
    let gap: SeqGap | null = null;
    if (this.buffer.size) {
      const smallest = Math.min(...this.buffer.keys());
      if (smallest > this.last + 1) {
        const from = this.last + 1;
        if (this.gapFrom !== from) {
          this.gapFrom = from;
          gap = { from, to: smallest - 1 };
        }
      } else {
        this.gapFrom = null;
      }
    } else {
      this.gapFrom = null;
    }
    return { ready, gap };
  }
}

export default RealtimeSeq;
