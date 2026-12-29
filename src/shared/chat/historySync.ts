/**
 * "Tải tin nhắn cũ" for the channels other than Zalo (Zalo has its own phone sync): Facebook, personal Telegram, Instagram,
 * WhatsApp and Facebook Pages. Every channel loads missed messages by itself after Deplao was off or offline; this is the manual download
 * of a time range the user picks, for every conversation active in it. One status shape for all channels (main ↔
 * renderer), pure rules shared by the services and the UI.
 *
 * Facebook runs in FacebookHistorySyncService (event:fbHistorySync, its own pacing and catch-up); the other channels run in
 * services/chat/history/HistoryRangeSyncService (event:historySync) with one driver per channel.
 */

/** Channels with a manual history download (Channel values). Telegram bots cannot read history at all. */
export type HistorySyncChannel = 'facebook' | 'telegram_user' | 'instagram' | 'whatsapp' | 'facebook_page';

export const HISTORY_SYNC_CHANNELS: readonly HistorySyncChannel[] = ['facebook', 'telegram_user', 'instagram', 'whatsapp', 'facebook_page'];

export function historySyncChannelOf(channel: unknown): HistorySyncChannel | null {
  return HISTORY_SYNC_CHANNELS.includes(channel as HistorySyncChannel) ? channel as HistorySyncChannel : null;
}

export type HistorySyncStage = 'idle' | 'listing' | 'syncing' | 'completed' | 'failed' | 'cancelled';

/** ms; null = no limit on that side (fromTs null + toTs null = the whole history). */
export interface HistorySyncRange {
  fromTs: number | null;
  toTs: number | null;
}

/**
 * range = the download over a time range the user picked; catchup = an automatic run that loads the messages missed while
 * Deplao was off, the computer slept or the channel was disconnected.
 */
export type HistorySyncKind = 'range' | 'catchup';

/** Progress of one run (the Facebook status has exactly these fields). */
export interface HistorySyncProgress {
  accountId: string;
  /** Missing = 'range' (statuses from before the automatic catch-up existed). */
  kind?: HistorySyncKind;
  stage: HistorySyncStage;
  range: HistorySyncRange;
  message: string;
  error?: string;
  threadsTotal: number;
  threadsDone: number;
  currentThreadName?: string;
  /** New messages saved to the machine (messages already stored are not counted). */
  messagesSaved: number;
  /** Messages the platform returned for the range (including ones already stored). */
  messagesReceived: number;
  /** End-to-end encrypted conversation (Facebook): a new device cannot read old messages. */
  skippedE2EE: number;
  failedThreads: number;
  startedAt: number;
  finishedAt?: number;
  /** Pausing (paced like a real user, or waiting for the phone) until this time, in ms. */
  pausedUntil?: number;
  /** pace / reading / thread / list / break / long_break / budget / slowdown / phone */
  pauseReason?: string;
  /** The conversation that got new messages last (the renderer reloads it when it is open). */
  lastSavedThreadId?: string;
}

export interface HistorySyncStatus extends HistorySyncProgress {
  channel: HistorySyncChannel;
}

/** Progress of the Telegram / Instagram / WhatsApp runs (Facebook keeps event:fbHistorySync). */
export const HISTORY_SYNC_EVENT = 'event:historySync';

const ACTIVE: HistorySyncStage[] = ['listing', 'syncing'];

export function isHistorySyncActive(status?: Pick<HistorySyncProgress, 'stage'> | null): boolean {
  return !!status && ACTIVE.includes(status.stage);
}

export function emptyHistorySyncProgress(
  accountId: string,
  range: HistorySyncRange = { fromTs: null, toTs: null },
  kind: HistorySyncKind = 'range',
): HistorySyncProgress {
  return {
    accountId,
    kind,
    stage: 'idle',
    range,
    message: '',
    threadsTotal: 0,
    threadsDone: 0,
    messagesSaved: 0,
    messagesReceived: 0,
    skippedE2EE: 0,
    failedThreads: 0,
    startedAt: 0,
  };
}

/** A range from the renderer: positive numbers or null. */
export function normalizeHistoryRange(range?: Partial<HistorySyncRange> | null): HistorySyncRange {
  const side = (v: unknown) => (v != null && Number(v) > 0 ? Math.round(Number(v)) : null);
  return { fromTs: side(range?.fromTs), toTs: side(range?.toTs) };
}

/** Timestamps come in seconds (some lists) or milliseconds (messages): always convert to milliseconds. */
export function activityMs(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
}

/** Conversation with activity in the range (unknown time: still synced, which is safer than missing it). */
export function threadActiveInRange(lastActivity: unknown, range: HistorySyncRange): boolean {
  const ms = activityMs(lastActivity);
  if (!ms) return true;
  return range.fromTs == null || ms >= range.fromTs;
}

/** Message within the selected range. */
export function messageInRange(timestampMs: unknown, range: HistorySyncRange): boolean {
  const ms = activityMs(timestampMs);
  if (!ms) return true;
  if (range.fromTs != null && ms < range.fromTs) return false;
  if (range.toTs != null && ms > range.toTs) return false;
  return true;
}

/** A page reached the start of the range: its oldest message is at or before fromTs. */
export function pageReachedRangeStart(oldestMs: unknown, range: HistorySyncRange): boolean {
  const ms = activityMs(oldestMs);
  return range.fromTs != null && ms > 0 && ms <= range.fromTs;
}
