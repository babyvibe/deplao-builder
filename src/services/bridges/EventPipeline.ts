/**
 * EventPipeline: sequential, bounded queue for bridge events of one account.
 *
 * Events run one at a time in arrival order (a reaction must never overtake its message).
 * Priority decides what is dropped under pressure:
 *   - at the soft limit (500) low-priority events are dropped first (oldest low, then the new low);
 *   - at the hard limit (2000) the oldest normal event is dropped; high events are never dropped.
 * Handler errors are isolated and logged; the queue keeps going.
 */
import Logger from '../../utils/Logger';
import type { BridgeEvent } from './BridgeProcess';

export type EventPriority = 'high' | 'normal' | 'low';

export interface EventPipelineOptions<E extends BridgeEvent = BridgeEvent> {
  /** Log tag, e.g. "whatsapp:wa_8491". */
  name: string;
  handler: (evt: E) => Promise<void> | void;
  /** Priority by event type (map or function); unknown types use defaultPriority. */
  priorities?: Record<string, EventPriority> | ((type: string) => EventPriority | undefined);
  defaultPriority?: EventPriority;
  softLimit?: number;
  hardLimit?: number;
}

interface Item<E> { evt: E; priority: EventPriority }

export interface EventPipelineStats {
  queued: number;
  processed: number;
  dropped: number;
  failed: number;
}

export class EventPipeline<E extends BridgeEvent = BridgeEvent> {
  private readonly o: EventPipelineOptions<E>;
  private readonly softLimit: number;
  private readonly hardLimit: number;
  private queue: Item<E>[] = [];
  private processing = false;
  private closed = false;
  private idleWaiters: Array<() => void> = [];
  private stats = { processed: 0, dropped: 0, failed: 0 };

  constructor(options: EventPipelineOptions<E>) {
    this.o = options;
    this.softLimit = options.softLimit ?? 500;
    this.hardLimit = Math.max(options.hardLimit ?? 2000, this.softLimit);
  }

  priorityOf(type: string): EventPriority {
    const p = this.o.priorities;
    const found = typeof p === 'function' ? p(type) : p?.[type];
    return found ?? this.o.defaultPriority ?? 'normal';
  }

  get size(): number { return this.queue.length; }

  getStats(): EventPipelineStats {
    return { queued: this.queue.length, ...this.stats };
  }

  /** Queue an event. Returns false when it was dropped. */
  push(evt: E): boolean {
    if (this.closed) return false;
    const priority = this.priorityOf(evt.type);

    if (this.queue.length >= this.softLimit) {
      if (!this.dropOldest('low')) {
        if (priority === 'low') return this.dropped(evt, 'soft limit');
      }
    }
    if (this.queue.length >= this.hardLimit) {
      if (!this.dropOldest('normal')) {
        if (priority !== 'high') return this.dropped(evt, 'hard limit');
        // high events are never dropped: the queue may grow past the hard limit
      }
    }

    this.queue.push({ evt, priority });
    void this.run();
    return true;
  }

  /** Resolve when the queue is empty and nothing is running (tests, shutdown). */
  drain(): Promise<void> {
    if (!this.processing && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /** Drop everything queued and refuse new events. */
  close(): void {
    this.closed = true;
    this.queue = [];
    if (!this.processing) this.notifyIdle();
  }

  private dropOldest(priority: EventPriority): boolean {
    const idx = this.queue.findIndex((i) => i.priority === priority);
    if (idx === -1) return false;
    const [item] = this.queue.splice(idx, 1);
    this.dropped(item.evt, `${priority} evicted`);
    return true;
  }

  private dropped(evt: E, why: string): false {
    this.stats.dropped++;
    if (this.stats.dropped === 1 || this.stats.dropped % 100 === 0) {
      Logger.warn(`[EventPipeline:${this.o.name}] Dropped ${evt.type} (${why}); total dropped ${this.stats.dropped}, queued ${this.queue.length}`);
    }
    return false;
  }

  private async run(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.queue.length > 0) {
        const item = this.queue.shift()!;
        try {
          await this.o.handler(item.evt);
          this.stats.processed++;
        } catch (err: any) {
          this.stats.failed++;
          Logger.warn(`[EventPipeline:${this.o.name}] Handler failed for ${item.evt.type}: ${err?.message || err}`);
        }
      }
    } finally {
      this.processing = false;
      this.notifyIdle();
    }
  }

  private notifyIdle(): void {
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const w of waiters) w();
  }
}
