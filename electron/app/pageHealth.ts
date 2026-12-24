/**
 * How the main window's page is doing, seen from the main process: does it answer, and what is its process up to.
 *
 * The process part is for a page that does not answer. It tells a page that is on its way (the RAM ran out and Windows reads
 * the page back from the page file, or a long job runs) from one that stands still, and it goes to the log: once the process
 * was replaced there is nothing left to look at.
 * Pure, tested; electron/main.ts passes in the page and app.getAppMetrics().
 */

/** The timer of answerWithin fired this much too late: main itself was busy. */
export const LATE_TIMER_MS = 200;
/** An answer that arrived while main was busy waits in the queue behind the late timer: it gets this long to come through. */
export const LAST_CHANCE_MS = 500;

/** What the page answers; null when it fails or takes longer than `ms` (a busy, hung or paged-out page). */
export async function answerWithin<T>(answer: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const due = Date.now() + ms;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      if (Date.now() - due <= LATE_TIMER_MS) resolve(null);
      else timer = setTimeout(() => resolve(null), LAST_CHANCE_MS);
    }, ms);
  });
  try {
    return await Promise.race([answer.catch(() => null), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The part of Electron's ProcessMetric used here; memory in KB. */
export interface ProcessMetricLike {
  pid: number;
  type: string;
  cpu?: { cumulativeCPUUsage?: number };
  /** privateBytes: Windows only. */
  memory: { workingSetSize: number; privateBytes?: number };
}

/** One look at a process: CPU seconds since it started, MB of it that are in RAM. */
export interface ProcessUsage {
  at: number;
  cpuS: number;
  inRamMb: number;
}

/**
 * A process that used at least this share of one core since the last look is working: only the page's main thread takes that
 * much. The other threads of a page that stands still go on: one small pulsing dot on screen alone takes 6-12 %.
 */
export const WORKING_CPU_SHARE = 0.5;
/** So is one that got at least this much more RAM: the system is reading it back from the page file. */
export const WORKING_RAM_MB = 8;

const mb = (kb: number) => Math.round(kb / 1024);
const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

/** null = no such process (gone, or not started yet). */
export function processUsage(metrics: ProcessMetricLike[], pid: number, at: number): ProcessUsage | null {
  const found = pid > 0 ? metrics.find((m) => m.pid === pid) : undefined;
  return found ? { at, cpuS: found.cpu?.cumulativeCPUUsage ?? 0, inRamMb: found.memory.workingSetSize / 1024 } : null;
}

/** Whether the process got anywhere between two looks. */
export function isWorking(before: ProcessUsage | null, now: ProcessUsage | null): boolean {
  if (!before || !now || now.at <= before.at) return false;
  return (now.cpuS - before.cpuS) / ((now.at - before.at) / 1000) >= WORKING_CPU_SHARE
    || now.inRamMb - before.inRamMb >= WORKING_RAM_MB;
}

/**
 * "RAM trống 0.7/27.8 GB, trang 40/520 MB trong RAM, GPU 67/988 MB trong RAM": little of the page in RAM means Windows moved
 * it to the page file, and the window stays black until it is read back.
 */
export function describePageMemory(metrics: ProcessMetricLike[], pagePid: number, freeBytes: number, totalBytes: number): string {
  const part = (name: string, m: ProcessMetricLike | undefined) => {
    if (!m) return [];
    const whole = m.memory.privateBytes ? `/${mb(m.memory.privateBytes)}` : '';
    return [`${name} ${mb(m.memory.workingSetSize)}${whole} MB trong RAM`];
  };
  return [
    `RAM trống ${gb(freeBytes)}/${gb(totalBytes)} GB`,
    ...part('trang', pagePid > 0 ? metrics.find((m) => m.pid === pagePid) : undefined),
    ...part('GPU', metrics.find((m) => m.type === 'GPU')),
  ].join(', ');
}
