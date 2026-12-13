/**
 * Reminder to sync from the phone after a Zalo account was offline. Zalo only delivers messages while the listener is connected
 * and never sends again what arrived meanwhile (app closed, computer asleep, connection lost): the top bar's "Đồng bộ tin nhắn từ
 * điện thoại" is the only way to get them, and many users forget it.
 *
 * Per account (shared/zalo/zaloOfflineGap): the listener events (ZaloLoginHelper) and a 30 s check keep until when messages were
 * received; a reconnect after a long enough stretch opens a gap, broadcast to the renderer (`event:zaloOfflineGap`: the sync
 * button turns red and a card names the stretch). A finished sync covering it, or the user's "Bỏ qua", closes it.
 *
 * The reminder is not shown right away: it waits ZALO_OFFLINE_REMIND_DELAY_MS after the app settled (utils/startup/startupSettle)
 * and after the account's connection became steady (reconnect, computer woke up). The start is busy and the connection may still
 * drop; a stretch that grows meanwhile is shown once, whole. Closing (sync, "Bỏ qua") is sent at once.
 *
 * Saved in app_settings `zalo_live_mark:<zaloId>` so a restart knows when the app was closed. app_settings is cloud-synced: the
 * mark is written when the gap changes, when the account disconnects, at quit, and otherwise at most every 5 minutes.
 */
import DatabaseService from '../database/DatabaseService';
import EventBroadcaster from '../event/EventBroadcaster';
import ConnectionManager from '../../utils/connection/ConnectionManager';
import Logger from '../../utils/Logger';
import { whenStartupSettled } from '../../utils/startup/startupSettle';
import {
  ZALO_LIVE_TICK_MS,
  ZaloLiveCoverage,
  parseZaloLiveMark,
  sameOfflineGap,
  type ZaloLiveMark,
  type ZaloOfflineGap,
  type ZaloSyncRange,
} from '../../shared/zalo/zaloOfflineGap';

export const ZALO_OFFLINE_GAP_EVENT = 'event:zaloOfflineGap';

/** Payload of `event:zaloOfflineGap` (gap null = nothing left to sync). */
export interface ZaloOfflineGapEvent {
  zaloId: string;
  gap: ZaloOfflineGap | null;
}

/** A live account's mark is saved at most this often (crash: the next start counts the stretch from up to this much earlier). */
const SAVE_EVERY_MS = 5 * 60_000;

/** The reminder shows this long after the app settled and the connection became steady (checked every tick: 90-120 s). */
export const ZALO_OFFLINE_REMIND_DELAY_MS = 90_000;

interface Tracked {
  coverage: ZaloLiveCoverage;
  saved: ZaloLiveMark | null;
  /** Start of the current connected stretch (connect, reconnect, wake-up); 0 = not connected. */
  steadySince: number;
  /** The stretch the renderer was last told about. */
  shown: ZaloOfflineGap | null;
}

const tracked = new Map<string, Tracked>();
let timer: ReturnType<typeof setInterval> | null = null;
/** When the app settled (0 = not yet). */
let settledAt = 0;
let settleHooked = false;

function hookSettle(): void {
  if (settleHooked) return;
  settleHooked = true;
  whenStartupSettled(() => { settledAt = Date.now(); });
}

const markKey = (zaloId: string) => `zalo_live_mark:${zaloId}`;

function trackerOf(zaloId: string): Tracked {
  let entry = tracked.get(zaloId);
  if (!entry) {
    let saved: ZaloLiveMark | null = null;
    try {
      saved = parseZaloLiveMark(DatabaseService.getInstance().getSetting(markKey(zaloId)));
    } catch { /* DB not ready: start without a mark */ }
    const coverage = new ZaloLiveCoverage();
    coverage.load(saved);
    entry = { coverage, saved, steadySince: 0, shown: null };
    tracked.set(zaloId, entry);
  }
  return entry;
}

/** Writes the mark when it changed: the gap at once, the live time when `force` or after SAVE_EVERY_MS. */
function save(zaloId: string, entry: Tracked, force: boolean, final = false): void {
  const mark = entry.coverage.mark(final);
  const prev = entry.saved;
  const gapChanged = !sameOfflineGap(prev?.gap, mark.gap);
  const liveMoved = mark.liveAt !== (prev?.liveAt || 0);
  if (!gapChanged && !liveMoved) return;
  if (!gapChanged && !force && mark.liveAt - (prev?.liveAt || 0) < SAVE_EVERY_MS) return;
  try {
    DatabaseService.getInstance().setSetting(markKey(zaloId), JSON.stringify(mark));
    entry.saved = mark;
  } catch { /* DB closed (app quitting): the last saved mark stays */ }
}

function broadcast(zaloId: string, gap: ZaloOfflineGap | null): void {
  EventBroadcaster.emit(ZALO_OFFLINE_GAP_EVENT, { zaloId, gap } satisfies ZaloOfflineGapEvent);
}

function noteGap(zaloId: string, gap: ZaloOfflineGap): void {
  const minutes = Math.round((gap.until - gap.since) / 60_000);
  Logger.log(`[ZaloOfflineGaps] ${zaloId} received nothing from ${new Date(gap.since).toISOString()} to ${new Date(gap.until).toISOString()} (${minutes} min): reminder once the app and the connection are steady`);
}

/** The app has settled and the account has stayed connected for the delay. */
function remindOpen(entry: Tracked, now: number): boolean {
  if (!settledAt || !entry.steadySince || !entry.coverage.isLive()) return false;
  return now >= Math.max(settledAt, entry.steadySince) + ZALO_OFFLINE_REMIND_DELAY_MS;
}

/** Tells the renderer what to show: a closed stretch at once, a new or grown one only once remindOpen. */
function publish(zaloId: string, entry: Tracked, now = Date.now()): void {
  const pending = entry.coverage.pendingGap();
  if (sameOfflineGap(pending, entry.shown)) return;
  if (pending && !remindOpen(entry, now)) return;
  entry.shown = pending;
  if (pending) Logger.log(`[ZaloOfflineGaps] ${zaloId}: reminder to sync from the phone shown`);
  broadcast(zaloId, pending);
}

function tickAll(): void {
  const now = Date.now();
  for (const [zaloId, entry] of tracked) {
    const wasLive = entry.coverage.isLive();
    const gap = entry.coverage.tick(ConnectionManager.isConnected(zaloId));
    if (!entry.coverage.isLive()) entry.steadySince = 0;
    else if (!wasLive || gap) entry.steadySince = now;
    save(zaloId, entry, !!gap);
    if (gap) noteGap(zaloId, gap);
    publish(zaloId, entry, now);
  }
}

function ensureTimer(): void {
  if (timer) return;
  timer = setInterval(tickAll, ZALO_LIVE_TICK_MS);
  (timer as any)?.unref?.();
}

/** The account's listener connected (ZaloLoginHelper "connected"). */
export function zaloListenerConnected(zaloId: string): void {
  if (!zaloId) return;
  hookSettle();
  const entry = trackerOf(zaloId);
  const wasLive = entry.coverage.isLive();
  const gap = entry.coverage.connected();
  if (!wasLive || gap) entry.steadySince = Date.now();
  save(zaloId, entry, true);
  if (gap) noteGap(zaloId, gap);
  publish(zaloId, entry);
  ensureTimer();
}

/** The account's listener lost its connection (ZaloLoginHelper "disconnected" / "closed"). */
export function zaloListenerDisconnected(zaloId: string): void {
  const entry = tracked.get(zaloId);
  if (!entry || !entry.coverage.isLive()) return;
  entry.coverage.disconnected();
  entry.steadySince = 0;
  save(zaloId, entry, true);
}

/**
 * A "Đồng bộ tin nhắn từ điện thoại" finished (MobileSyncService). Covering the stretch closes it, unless the phone could not send
 * every conversation (the modal asks to sync again).
 */
export function zaloMobileSyncFinished(zaloId: string, range: ZaloSyncRange | null | undefined, startedAt: number, complete: boolean): void {
  if (!complete) return;
  const entry = tracked.get(zaloId) ?? (zaloId ? trackerOf(zaloId) : null);
  if (!entry || !entry.coverage.synced(range, startedAt)) return;
  save(zaloId, entry, true);
  Logger.log(`[ZaloOfflineGaps] ${zaloId} synced from the phone: reminder closed`);
  publish(zaloId, entry);
}

/** "Bỏ qua" in the sync modal: no reminder for this stretch. */
export function dismissZaloOfflineGap(zaloId: string): boolean {
  const entry = tracked.get(zaloId) ?? (zaloId ? trackerOf(zaloId) : null);
  if (!entry || !entry.coverage.dismiss()) return false;
  save(zaloId, entry, true);
  publish(zaloId, entry);
  return true;
}

/** Stretches the renderer should show (it asks when it starts: the events may have come before it listened). */
export function listZaloOfflineGaps(): Array<{ zaloId: string } & ZaloOfflineGap> {
  const out: Array<{ zaloId: string } & ZaloOfflineGap> = [];
  for (const [zaloId, entry] of tracked) {
    if (entry.shown) out.push({ zaloId, ...entry.shown });
  }
  return out;
}

/** The app quits: connected accounts were live until now (the next start reminds from here). */
export function flushZaloLiveMarks(): void {
  for (const [zaloId, entry] of tracked) save(zaloId, entry, true, true);
}

/** The account was removed: forget its mark. */
export function forgetZaloLiveMark(zaloId: string): void {
  tracked.delete(zaloId);
  try {
    DatabaseService.getInstance().run('DELETE FROM app_settings WHERE key = ?', [markKey(zaloId)]);
  } catch { /* DB closed */ }
}

export const __test = {
  tracked,
  tickAll,
  reset: () => {
    tracked.clear();
    if (timer) clearInterval(timer);
    timer = null;
    settledAt = 0;
    settleHooked = false;
  },
};
