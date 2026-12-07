/**
 * Deplao RAM per process (app.getAppMetrics: main, windows, GPU, utility) is written to Logs as "[Hiệu năng]" (Performance)
 * every 30 minutes and when a window is hidden / shown again, so the next time the machine is slow you can see right away which process holds the RAM. Measured in 11/2026 (dev build running for
 * 6 hours): GPU 1,015 MB private but only 28 MB in RAM, main window 937 MB (378 MB in RAM), main 293 MB.
 *
 * A window hidden / minimized for 2 minutes: the preload calls webFrame.clearCache() (app:trimMemory) so Chromium drops the image cache and resources that are no longer on screen
 * (images of conversations that were closed…). Images currently shown stay; old images that are opened again are read
 * from disk again. No UI data or state is changed.
 *
 * Windows are named in the line (main window, in-app browser + host, DevTools…: electron/app/processLabels.ts), and a process
 * whose private memory passes BIG_PROCESS_MB is reported at once ("[Hiệu năng] RAM cao"), not only at the next 30-minute line.
 */
import Logger from '../Logger';
import { appLocale } from '../../shared/i18n';

export interface AppProcessMetric {
    pid?: number;
    type: string;
    name?: string;
    memory: { workingSetSize: number; privateBytes?: number };
}

interface WindowLike {
    isDestroyed(): boolean;
    isVisible(): boolean;
    isMinimized(): boolean;
    webContents: { send(channel: string): void };
}

/** pid → window name (electron/app/processLabels.ts), read at each measurement. */
export type ProcessLabels = () => Map<number, string>;

export const MEMORY_LOG_INTERVAL_MS = 30 * 60_000;
export const TRIM_AFTER_HIDDEN_MS = 2 * 60_000;
/** One process (not GPU: its private bytes are mostly video memory) above this → "[Hiệu năng] RAM cao" right away. */
export const BIG_PROCESS_MB = 1536;
/** Reported again only after growing this much more (or after dropping well below the limit first). */
export const BIG_PROCESS_STEP_MB = 512;
export const BIG_PROCESS_CHECK_MS = 60_000;

const MB = (kb: number) => Math.round(kb / 1024);
const fmt = (mb: number) => mb.toLocaleString(appLocale());
const privateMb = (m: AppProcessMetric) => MB(m.memory.privateBytes ?? m.memory.workingSetSize);

/** A one-line summary: total private + each process group; GPU includes the part held in RAM; windows named when labels are given. */
export function describeAppMemory(metrics: AppProcessMetric[], labels?: Map<number, string>): string {
    let total = 0;
    const main: number[] = [];
    const windows: Array<{ mb: number; label?: string }> = [];
    const gpu: Array<{ priv: number; ws: number }> = [];
    let other = 0;
    for (const m of metrics) {
        const p = privateMb(m);
        total += p;
        if (m.type === 'Browser') main.push(p);
        else if (m.type === 'Tab') windows.push({ mb: p, label: m.pid != null ? labels?.get(m.pid) : undefined });
        else if (m.type === 'GPU') gpu.push({ priv: p, ws: MB(m.memory.workingSetSize) });
        else other += p;
    }
    windows.sort((a, b) => b.mb - a.mb);
    const parts = [`tổng ${fmt(total)} MB`];
    if (main.length) parts.push(`main ${main.map(fmt).join(' + ')}`);
    if (windows.length) parts.push(`cửa sổ ${windows.map(w => (w.label ? `${fmt(w.mb)} (${w.label})` : fmt(w.mb))).join(' + ')}`);
    for (const g of gpu) parts.push(`GPU ${fmt(g.priv)} (trong RAM ${fmt(g.ws)})`);
    if (other) parts.push(`khác ${fmt(other)}`);
    return parts.join(' · ');
}

/** How a process is named in "RAM cao" (a window by its label, the main process, a utility process by its name). */
function processName(m: AppProcessMetric, labels?: Map<number, string>): string {
    if (m.type === 'Browser') return 'tiến trình chính';
    if (m.type === 'Tab') {
        const label = m.pid != null ? labels?.get(m.pid) : undefined;
        return label ? `cửa sổ ${label}` : 'một cửa sổ';
    }
    return m.name || m.type;
}

/**
 * Processes to report now: private ≥ limit and not reported yet, or grown `step` MB since their last report. A process that
 * drops below limit - step can be reported again later; processes that are gone are forgotten. `reported` is pid → MB reported.
 */
export function findBigProcesses(
    metrics: AppProcessMetric[],
    reported: Map<number, number>,
    limitMb = BIG_PROCESS_MB,
    stepMb = BIG_PROCESS_STEP_MB,
): AppProcessMetric[] {
    const seen = new Set<number>();
    const out: AppProcessMetric[] = [];
    for (const m of metrics) {
        if (m.pid == null || m.type === 'GPU') continue;
        seen.add(m.pid);
        const mb = privateMb(m);
        const last = reported.get(m.pid);
        if (last !== undefined && mb < limitMb - stepMb) reported.delete(m.pid);
        else if (mb >= limitMb && (last === undefined || mb >= last + stepMb)) {
            reported.set(m.pid, mb);
            out.push(m);
        }
    }
    for (const pid of [...reported.keys()]) if (!seen.has(pid)) reported.delete(pid);
    return out;
}

function readLabels(labels?: ProcessLabels): Map<number, string> | undefined {
    if (!labels) return undefined;
    try {
        return labels();
    } catch {
        return undefined;
    }
}

/** One check of the "RAM cao" watch (startMemoryMonitor runs it every BIG_PROCESS_CHECK_MS). */
export function createBigProcessWatch(opts: {
    metrics: () => AppProcessMetric[];
    labels?: ProcessLabels;
    warn: (msg: string) => void;
    limitMb?: number;
    stepMb?: number;
}): () => void {
    const reported = new Map<number, number>();
    return () => {
        try {
            const metrics = opts.metrics();
            const big = findBigProcesses(metrics, reported, opts.limitMb, opts.stepMb);
            if (!big.length) return;
            const labels = readLabels(opts.labels);
            const names = big.map(m => `${processName(m, labels)} ${fmt(privateMb(m))} MB`).join(', ');
            opts.warn(`[Hiệu năng] RAM cao: ${names} (${describeAppMemory(metrics, labels)})`);
        } catch { /* a failed measurement does not affect the app */ }
    };
}

let started = false;
let metricsFn: (() => AppProcessMetric[]) | null = null;
let labelsFn: ProcessLabels | undefined;
let trimTimer: ReturnType<typeof setTimeout> | null = null;
let hiddenSince = 0;

function logMemory(reason: string): void {
    if (!metricsFn) return;
    try {
        Logger.log(`[Hiệu năng] RAM Deplao (${reason}): ${describeAppMemory(metricsFn(), readLabels(labelsFn))}`);
    } catch { /* a failed measurement does not affect the app */ }
}

/** main.ts (after app ready): writes RAM per process every 30 minutes and reports a process that grows too big. */
export function startMemoryMonitor(metrics: () => AppProcessMetric[], opts: { labels?: ProcessLabels } = {}): void {
    if (started) return;
    started = true;
    metricsFn = metrics;
    labelsFn = opts.labels;
    logMemory('khi mở app');
    const timer = setInterval(() => logMemory('định kỳ'), MEMORY_LOG_INTERVAL_MS);
    (timer as any).unref?.();
    const checkBig = createBigProcessWatch({ metrics, labels: opts.labels, warn: msg => Logger.warn(msg) });
    const bigTimer = setInterval(checkBig, BIG_PROCESS_CHECK_MS);
    (bigTimer as any).unref?.();
}

/** The main window was just hidden / minimized: 2 minutes later, if it is still hidden, release the window's cache. */
export function noteWindowHidden(win: WindowLike): void {
    if (trimTimer) return;
    hiddenSince = Date.now();
    trimTimer = setTimeout(() => {
        trimTimer = null;
        try {
            if (win.isDestroyed() || (win.isVisible() && !win.isMinimized())) return;
            logMemory('cửa sổ ẩn 2 phút, nhả bộ đệm');
            win.webContents.send('app:trimMemory');
        } catch { /* the window was just closed */ }
    }, TRIM_AFTER_HIDDEN_MS);
    (trimTimer as any).unref?.();
}

/** The main window is shown again. */
export function noteWindowShown(): void {
    if (trimTimer) {
        clearTimeout(trimTimer);
        trimTimer = null;
    }
    if (hiddenSince && Date.now() - hiddenSince >= TRIM_AFTER_HIDDEN_MS) logMemory('cửa sổ hiện lại');
    hiddenSince = 0;
}
