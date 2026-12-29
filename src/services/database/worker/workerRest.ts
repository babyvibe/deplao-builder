/**
 * WorkerRest: what to do when a background thread of the DB (read/DbReadClient, checkpoint/WalCheckpointClient) keeps dying. Giving up on it until the app is
 * opened again would put its work back on the main thread for days, for something that has often passed after a minute (the machine was out of memory). So:
 * too many crashes close together → it rests for a while, then it is tried again.
 */
export const CRASH_WINDOW_MS = 10 * 60_000;
export const WORKER_REST_MS = 2 * 60_000;
export const MAX_CRASHES = 3;

export class WorkerRest {
    private crashes: Array<{ at: number; cause: string }> = [];
    private until = 0;

    /**
     * One more crash; true = the worker rests from now on. `cause` is what the worker was doing: the same thing several times counts once, a statement that
     * takes every worker down says nothing about the worker.
     */
    crashed(cause = ''): boolean {
        const now = Date.now();
        this.crashes = this.crashes.filter((c) => now - c.at < CRASH_WINDOW_MS);
        if (!cause || !this.crashes.some((c) => c.cause === cause)) this.crashes.push({ at: now, cause });
        if (this.crashes.length < MAX_CRASHES) return false;
        this.begin();
        return true;
    }

    begin(): void {
        this.crashes = [];
        this.until = Date.now() + WORKER_REST_MS;
    }

    /** How long it still rests, 0 = it can work. */
    leftMs(): number {
        const left = this.until - Date.now();
        // More than a whole rest: the clock of the machine was set back
        return left > WORKER_REST_MS ? 0 : Math.max(0, left);
    }
}
