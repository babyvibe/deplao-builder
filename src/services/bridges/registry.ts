/** Every live BridgeSupervisor, so app quit can stop all bridges at once. */
import type { BridgeSupervisor } from './BridgeSupervisor';

const supervisors = new Set<BridgeSupervisor>();

export function registerSupervisor(s: BridgeSupervisor): void {
  supervisors.add(s);
}

export function unregisterSupervisor(s: BridgeSupervisor): void {
  supervisors.delete(s);
}

export function listSupervisors(): BridgeSupervisor[] {
  return [...supervisors];
}

/** Stop every bridge of every channel (app quit). Each supervisor keeps its own 6 s budget. */
export async function stopAllBridges(): Promise<void> {
  await Promise.all([...supervisors].map((s) => s.stopAll().catch(() => undefined)));
}

/** Forward a system resume to every supervisor. */
export function resumeAllBridges(): void {
  for (const s of supervisors) {
    try { s.onResume(); } catch { /* ignore */ }
  }
}
