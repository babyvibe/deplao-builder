/**
 * timers.ts: timer helpers of the send-approval service.
 *
 * Every timer here is unref'd, so an open approval never keeps the app from quitting, and the deadline timer exists only
 * while something is waiting for it.
 */

/** setTimeout fires at once above 2^31 - 1 ms (about 24.8 days): longer waits wake early and re-arm. */
const MAX_TIMER_MS = 2_147_000_000;

export function unrefTimer(handle: unknown): void {
    const h = handle as { unref?: () => void } | null | undefined;
    if (h && typeof h.unref === 'function') h.unref();
}

/** One timer that wakes `onDue` at a chosen moment. Arm it for the earliest deadline, stop it when nothing is left. */
export class DeadlineTimer {
    private handle: ReturnType<typeof setTimeout> | null = null;
    private armedFor: number | null = null;

    constructor(private readonly onDue: () => void, private readonly now: () => number) {}

    /** Wakes `onDue` at `at` (epoch ms). null stops the timer. Arming for the moment it already waits for does nothing. */
    arm(at: number | null): void {
        if (at === null) {
            this.stop();
            return;
        }
        if (this.handle !== null && this.armedFor === at) return;
        this.stop();
        this.armedFor = at;
        const delay = Math.min(MAX_TIMER_MS, Math.max(0, at - this.now()));
        this.handle = setTimeout(() => {
            this.handle = null;
            this.armedFor = null;
            this.onDue();
        }, delay);
        unrefTimer(this.handle);
    }

    stop(): void {
        if (this.handle !== null) clearTimeout(this.handle);
        this.handle = null;
        this.armedFor = null;
    }
}

/**
 * Settles like `work`, or rejects with `timeoutError()` after `ms`. The timer is cleared as soon as `work` settles.
 * A late rejection of `work` after the timeout won is handled by the race itself (no unhandled rejection).
 */
export function withTimeout<T>(work: Promise<T>, ms: number, timeoutError: () => Error): Promise<T> {
    if (!(ms > 0)) return work;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(timeoutError()), Math.min(ms, MAX_TIMER_MS));
        unrefTimer(timer);
    });
    return Promise.race([work, timeout]).finally(() => {
        if (timer !== null) clearTimeout(timer);
    });
}
