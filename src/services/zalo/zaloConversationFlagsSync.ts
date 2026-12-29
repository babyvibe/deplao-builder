/**
 * zaloConversationFlagsSync.ts: Sync Zalo server-side muted conversations (getMute)
 * and "Khác" / archived conversations (getArchivedChatList) into local SQLite contacts flags.
 *
 * - Runs in the background after a Zalo account connects (throttled per account), so conversations
 *   muted or moved to "Khác" on Zalo phone/web stay muted and in "Khác" inside Deplao.
 * - Only rows that actually change emit `db:contactFlagsChanged` (relayed to employees and UI).
 * - If either Zalo API fails or returns an unexpected shape, existing DB flags for that category
 *   are kept untouched.
 */
import EventBroadcaster from '../event/EventBroadcaster';
import Logger from '../../utils/Logger';

export const ZALO_FLAGS_REFRESH_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;
/** Durations >= ~50 years in seconds are treated as indefinite mute. */
const FOREVER_DURATION_SEC = 50 * 365 * 24 * 3600;

export interface ZaloFlagsApi {
  getMute?: () => Promise<any>;
  getArchivedChatList?: () => Promise<any>;
}

export interface ParsedMuteState {
  is_muted: number;
  mute_until: number;
}

const lastRefreshAt = new Map<string, number>();

function withTimeout<T>(task: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    task,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Zalo timeout')), FETCH_TIMEOUT_MS);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function normalizeZaloThreadId(raw: unknown): string {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  const prefixed = /^[ug](\d+)$/.exec(value);
  return prefixed ? prefixed[1] : value;
}

function toMs(ts: number): number {
  if (!Number.isFinite(ts) || ts <= 0) return 0;
  return ts > 1e12 ? Math.floor(ts) : Math.floor(ts * 1000);
}

/**
 * Parse zca-js `getMute()` response (`{ chatEntries, groupChatEntries }`) into a map of
 * contactId -> `{ is_muted, mute_until }`. Returns `null` when the response shape is invalid.
 */
export function parseZaloMuteEntries(
  res: any,
  nowMs: number = Date.now(),
): Map<string, ParsedMuteState> | null {
  if (!res || typeof res !== 'object') return null;
  const hasChat = Array.isArray(res.chatEntries);
  const hasGroup = Array.isArray(res.groupChatEntries);
  if (!hasChat && !hasGroup) return null;

  const entries = [
    ...(hasChat ? res.chatEntries : []),
    ...(hasGroup ? res.groupChatEntries : []),
  ];
  const result = new Map<string, ParsedMuteState>();

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const id = normalizeZaloThreadId(entry.id ?? entry.threadId ?? entry.uid ?? entry.gid);
    if (!id) continue;

    const duration = Number(entry.duration);
    const startTime = Number(entry.startTime);
    const currentTime = Number(entry.currentTime ?? entry.systemTime);

    // Indefinite mute: duration === -1 (MuteDuration.FOREVER) or huge sentinel
    if (duration === -1 || (Number.isFinite(duration) && duration >= FOREVER_DURATION_SEC)) {
      result.set(id, { is_muted: 1, mute_until: 0 });
      continue;
    }

    if (Number.isFinite(duration) && duration > 0) {
      let endMs = 0;
      if (Number.isFinite(startTime) && startTime > 0) {
        const startMs = toMs(startTime);
        const durationMs = duration > 1e10 ? duration : duration * 1000;
        // Adjust for clock skew if server provided currentTime
        const serverNowMs = toMs(currentTime);
        const skewMs = serverNowMs > 0 ? nowMs - serverNowMs : 0;
        endMs = Math.floor(startMs + durationMs + skewMs);
      } else {
        endMs = Math.floor(nowMs + (duration > 1e10 ? duration : duration * 1000));
      }
      if (endMs > nowMs) {
        result.set(id, { is_muted: 0, mute_until: endMs });
      }
      continue;
    }

    // Fallback: muteMode > 0 with duration === 0 (some Zalo clients return 0 for forever)
    if (duration === 0 && Number(entry.muteMode) > 0) {
      result.set(id, { is_muted: 1, mute_until: 0 });
    }
  }

  return result;
}

/**
 * Parse zca-js `getArchivedChatList()` response (`{ items, version }`) into a set of contact IDs.
 * Returns `null` when the response shape is invalid.
 */
export function parseZaloArchivedIds(res: any): Set<string> | null {
  if (!res || typeof res !== 'object' || !Array.isArray(res.items)) return null;
  const ids = new Set<string>();
  for (const item of res.items) {
    if (typeof item === 'string' || typeof item === 'number') {
      const id = normalizeZaloThreadId(item);
      if (id) ids.add(id);
      continue;
    }
    if (item && typeof item === 'object') {
      const id = normalizeZaloThreadId(
        (item as any).id ?? (item as any).threadId ?? (item as any).thread_id ?? (item as any).uid ?? (item as any).gid,
      );
      if (id) ids.add(id);
    }
  }
  return ids;
}

export interface ZaloFlagsSyncSummary {
  mutedSynced: boolean;
  mutedChanged: number;
  archivedSynced: boolean;
  archivedChanged: number;
}

/** Immediately sync muted and archived ("Khác") lists from Zalo into SQLite and broadcast diffs. */
export async function syncZaloConversationFlags(
  zaloId: string,
  api: ZaloFlagsApi,
  nowMs: number = Date.now(),
): Promise<ZaloFlagsSyncSummary> {
  const summary: ZaloFlagsSyncSummary = {
    mutedSynced: false,
    mutedChanged: 0,
    archivedSynced: false,
    archivedChanged: 0,
  };
  if (!zaloId || !api) return summary;

  const [muteRes, archivedRes] = await Promise.allSettled([
    typeof api.getMute === 'function' ? withTimeout(api.getMute()) : Promise.resolve(null),
    typeof api.getArchivedChatList === 'function' ? withTimeout(api.getArchivedChatList()) : Promise.resolve(null),
  ]);

  if (muteRes.status === 'fulfilled' && muteRes.value != null) {
    const parsed = parseZaloMuteEntries(muteRes.value, nowMs);
    if (parsed) {
      summary.mutedSynced = true;
      const changed = EventBroadcaster.withBossDb((db) => db.replaceZaloMutedContacts(zaloId, parsed));
      summary.mutedChanged = changed.length;
      for (const item of changed) {
        EventBroadcaster.emit('db:contactFlagsChanged', {
          ownerZaloId: zaloId,
          contactId: item.contactId,
          flags: { is_muted: item.is_muted, mute_until: item.mute_until },
        });
      }
    }
  } else if (muteRes.status === 'rejected') {
    Logger.warn(`[ZaloFlags] ${zaloId}: getMute failed: ${muteRes.reason?.message || muteRes.reason}`);
  }

  if (archivedRes.status === 'fulfilled' && archivedRes.value != null) {
    const parsed = parseZaloArchivedIds(archivedRes.value);
    if (parsed) {
      summary.archivedSynced = true;
      const changed = EventBroadcaster.withBossDb((db) => db.replaceZaloArchivedContacts(zaloId, parsed));
      summary.archivedChanged = changed.length;
      for (const item of changed) {
        EventBroadcaster.emit('db:contactFlagsChanged', {
          ownerZaloId: zaloId,
          contactId: item.contactId,
          flags: { is_in_others: item.is_in_others },
        });
      }
    }
  } else if (archivedRes.status === 'rejected') {
    Logger.warn(`[ZaloFlags] ${zaloId}: getArchivedChatList failed: ${archivedRes.reason?.message || archivedRes.reason}`);
  }

  if (summary.mutedChanged > 0 || summary.archivedChanged > 0) {
    Logger.log(
      `[ZaloFlags] ${zaloId}: synced from Zalo (muted changed=${summary.mutedChanged}, archived changed=${summary.archivedChanged})`,
    );
  }
  return summary;
}

/** Background refresh after connect: at most once per ZALO_FLAGS_REFRESH_MS per account. Never throws. */
export async function refreshZaloConversationFlags(
  zaloId: string,
  api: ZaloFlagsApi,
  nowMs: number = Date.now(),
): Promise<ZaloFlagsSyncSummary | null> {
  if (!zaloId || !api) return null;
  const last = lastRefreshAt.get(zaloId);
  if (last !== undefined && nowMs - last < ZALO_FLAGS_REFRESH_MS) return null;
  lastRefreshAt.set(zaloId, nowMs);
  try {
    const res = await syncZaloConversationFlags(zaloId, api, nowMs);
    if (!res.mutedSynced && !res.archivedSynced) {
      lastRefreshAt.delete(zaloId);
    }
    return res;
  } catch (err: any) {
    lastRefreshAt.delete(zaloId);
    Logger.warn(`[ZaloFlags] ${zaloId}: sync failed: ${err?.message || err}`);
    return null;
  }
}

export function resetZaloConversationFlagsThrottle(zaloId?: string): void {
  if (zaloId) lastRefreshAt.delete(zaloId);
  else lastRefreshAt.clear();
}
