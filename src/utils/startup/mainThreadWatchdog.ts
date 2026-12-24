/**
 * Detects when the main thread of the main process is blocked. Windows reports "Not Responding" when this thread stays busy for ≥ 5 s
 * (synchronous SQLite, long loops…). It only writes to Logs when there is a real block, so it costs almost nothing normally, and so that
 * the next time the app freezes you can see right away what caused it (Settings → Logs, filter "Hiệu năng" (Performance)):
 *  - startMainThreadWatchdog(): a 1 s timer; a delay ≥ BLOCK_LOG_MS → "Luồng chính bị chặn ~X s (N s sau khi mở app, …)" (main thread blocked ~X s, N s after app start).
 *    The line also says how much CPU time the process used meanwhile and how much RAM is free: 20 s blocked with 0.4 s of CPU means it was
 *    waiting for the disk (RAM full, Windows moved Deplao to the page file), not computing.
 *  - timeIpc(): measures the synchronous part of an IPC handler (handlerRegistry wraps every ipcMain.handle) → writes the channel name.
 * A smaller delay (≥ PRESSURE_LAG_MS) is not logged here but tells background work to back off for a while (ioPressure.ts).
 */
import * as os from 'os';
import Logger from '../Logger';
import { PRESSURE_LAG_MS, noteIoPressure } from './ioPressure';
import { TIME_JUMP_MS } from './systemIdle';

/** Only log from this level up (under 1 s is a minor stutter that does not make the app "Not Responding"). */
export const BLOCK_LOG_MS = 1000;
const TICK_MS = 1000;

const APP_STARTED_AT = Date.now() - Math.round(process.uptime() * 1000);
const sinceStart = (ts: number): string => `${Math.max(0, Math.round((ts - APP_STARTED_AT) / 1000))} s sau khi mở app`;

/** The log line of one block. `cpu`: CPU time (µs) the process used since the last tick, all threads. */
export function describeBlock(lagMs: number, startedAt: number, cpu: { user: number; system: number }, freeBytes: number): string {
    return `[Hiệu năng] Luồng chính bị chặn ~${(lagMs / 1000).toFixed(1)} s (${sinceStart(startedAt)}`
        + `, dùng CPU ${((cpu.user + cpu.system) / 1e6).toFixed(1)} s, RAM trống ${(freeBytes / 1024 ** 3).toFixed(1)} GB)`;
}

let started = false;

export function startMainThreadWatchdog(): void {
    if (started) return;
    started = true;
    let expected = Date.now() + TICK_MS;
    let cpuAtLastTick = process.cpuUsage();
    const timer = setInterval(() => {
        const now = Date.now();
        const lag = now - expected;
        expected = now + TICK_MS;
        const cpu = process.cpuUsage(cpuAtLastTick);
        cpuAtLastTick = process.cpuUsage();
        if (lag >= BLOCK_LOG_MS) Logger.warn(describeBlock(lag, now - lag, cpu, os.freemem()));
        // A jump of minutes = the machine slept (handled by systemIdle), not a stutter
        if (lag >= PRESSURE_LAG_MS && lag < TIME_JUMP_MS) noteIoPressure('main', lag, now);
    }, TICK_MS);
    (timer as any).unref?.();
}

/** Run the handler and measure the synchronous part (up to the first await); ≥ BLOCK_LOG_MS → log the IPC channel that blocked the main thread. */
export function timeIpc<T>(channel: string, run: () => T): T {
    const t0 = Date.now();
    try {
        return run();
    } finally {
        const ms = Date.now() - t0;
        if (ms >= BLOCK_LOG_MS) {
            Logger.warn(`[Hiệu năng] IPC ${channel} chạy đồng bộ ${ms} ms trên luồng chính (${sinceStart(t0)})`);
        }
    }
}
