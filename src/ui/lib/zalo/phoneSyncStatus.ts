/** Status of each Zalo account's phone sync, as MobileSyncButton keeps it. Tests: src/__tests__/zalo/zaloPhoneSyncStatus.test.ts. */
import type { MobileSyncStatus } from '@/lib/ipc';

/**
 * Applies the status main answered a call with (start, cancel). Events of the same sync can overtake that answer: "sending the
 * request" would then replace "open Zalo on the phone", and nothing else comes until the phone reacts. The newer one stays.
 */
export function withAnsweredStatus(
  statuses: Record<string, MobileSyncStatus>, zaloId: string, answered: MobileSyncStatus,
): Record<string, MobileSyncStatus> {
  const shown = statuses[zaloId];
  if (shown && (shown.startedAt ?? 0) >= (answered.startedAt ?? 0) && shown.updatedAt >= answered.updatedAt) return statuses;
  return { ...statuses, [zaloId]: answered };
}
