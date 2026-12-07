/**
 * ioPressure: tells background work when the app is struggling, so it backs off instead of making things worse.
 *
 * When another program keeps the disk busy, or RAM is full and Windows pages memory in and out, every synchronous SQLite read / write
 * on the main thread can wait for the disk; background bulk work (Telegram catch-up / history, downloads for other conversations, the
 * search index fill…) then competes with what the user is doing, and the app stutters.
 *
 * Signs (noteIoPressure):
 *  - the main thread was late by PRESSURE_LAG_MS or more (mainThreadWatchdog);
 *  - a WAL checkpoint in the checkpoint worker was slow (the disk is busy; database/checkpoint).
 * Each sign keeps the pressure on for PRESSURE_HOLD_MS. While it is on:
 *  - Telegram catch-up / history loops rest much longer between slices (telegramCatchUpPacer): they keep going, only slower;
 *  - background downloads (conversations that are not open) wait before starting (telegramDownloadQueue);
 *  - optional heavy work (search index fill, media scan, cloud DB base snapshot) waits (systemIdle 'io').
 * Realtime messages, sending, and anything the user clicked never wait for it.
 *
 * One "[Hiệu năng]" log line per episode, at most every LOG_EVERY_MS (Settings → Logs, filter "Hiệu năng").
 */
import Logger from '../Logger';

/** A main-thread delay at least this long counts as a sign (a stutter the user can notice). */
export const PRESSURE_LAG_MS = 300;
/** The pressure stays on this long after the last sign. */
export const PRESSURE_HOLD_MS = 15_000;
/** One wait of background work never lasts longer than this: it then runs one step and asks again. */
export const PRESSURE_MAX_WAIT_MS = 30_000;
const LOG_EVERY_MS = 2 * 60_000;

export type IoPressureSource = 'main' | 'checkpoint';

const SOURCE_LABEL: Record<IoPressureSource, string> = {
    main: 'luồng chính trễ',
    checkpoint: 'ghi dồn DB chậm',
};

let pressureUntil = 0;
let lastLogAt = 0;
let unloggedEpisodes = 0;

/** A sign that the app is struggling (`ms` = how late / how slow). */
export function noteIoPressure(source: IoPressureSource, ms: number, at: number = Date.now()): void {
    const started = at >= pressureUntil;
    pressureUntil = Math.max(pressureUntil, at + PRESSURE_HOLD_MS);
    if (!started) return;
    if (at - lastLogAt < LOG_EVERY_MS) {
        unloggedEpisodes++;
        return;
    }
    const more = unloggedEpisodes ? `, thêm ${unloggedEpisodes} lần từ lần ghi trước` : '';
    Logger.warn(`[Hiệu năng] App đang bị chậm (${SOURCE_LABEL[source] || source} ${Math.round(ms)} ms): việc nền tạm nhường${more}`);
    lastLogAt = at;
    unloggedEpisodes = 0;
}

export function ioPressureActive(at: number = Date.now()): boolean {
    return at < pressureUntil;
}

/** Time left until the pressure ends by itself (0 = no pressure). */
export function ioPressureRemainingMs(at: number = Date.now()): number {
    return Math.max(0, pressureUntil - at);
}

/**
 * Background work: waits while the pressure is on, at most `maxWaitMs`. Returns the time waited (0 = no pressure). New signs while
 * waiting extend the wait, up to the cap.
 */
export async function waitForIoCalm(opts: {
    maxWaitMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
} = {}): Promise<number> {
    const now = opts.now ?? (() => Date.now());
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        (t as { unref?: () => void }).unref?.();
    }));
    const maxWaitMs = opts.maxWaitMs ?? PRESSURE_MAX_WAIT_MS;
    const start = now();
    for (;;) {
        const at = now();
        const left = ioPressureRemainingMs(at);
        const budget = maxWaitMs - (at - start);
        if (left <= 0 || budget <= 0) return at - start;
        await sleep(Math.min(left, budget));
    }
}

/** Tests only. */
export function resetIoPressureForTests(): void {
    pressureUntil = 0;
    lastLogAt = 0;
    unloggedEpisodes = 0;
}
