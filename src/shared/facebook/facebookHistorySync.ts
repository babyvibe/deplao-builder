/**
 * Facebook message sync by time range (popup like Zalo's "Đồng bộ tin nhắn từ điện thoại" (Sync messages from phone)): downloads the history
 * of each conversation via the bridge (LightSpeed FetchMessagesTask, stepping back by timestamp) until the selected range is fully covered,
 * with no limit on the number of messages; each page is saved right away. Status types shared by main ↔ renderer + pure rules
 * (test: src/__tests__/facebook/facebookHistorySync.test.ts).
 */

import {
  activityMs, isHistorySyncActive, emptyHistorySyncProgress,
  type HistorySyncKind, type HistorySyncProgress, type HistorySyncRange, type HistorySyncStage,
} from '../chat/historySync';

export { activityMs, threadActiveInRange, messageInRange } from '../chat/historySync';

export type FbHistorySyncStage = HistorySyncStage;
/** ms; null = no limit on that side (fromTs null + toTs null = the whole history). */
export type FbHistorySyncRange = HistorySyncRange;
/**
 * range = the sync over a time range the user picked; catchup = the automatic run that loads the messages missed while
 * Deplao was off, the computer slept or Messenger was disconnected (FacebookCoverage).
 */
export type FbHistorySyncKind = HistorySyncKind;
/** Facebook account (facebook_id = zalo_id in the account list); the shared progress shape of every channel. */
export type FbHistorySyncStatus = HistorySyncProgress;

export const FB_HISTORY_SYNC_EVENT = 'event:fbHistorySync';

/** The catch-up starts this long before the moment Messenger stopped delivering (clock drift, the last check before the stop). */
export const FB_CATCHUP_MARGIN_MS = 5 * 60_000;
/** The catch-up never goes further back than this (a computer off for weeks: the popup sync loads older messages). */
export const FB_CATCHUP_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/** Time range of the automatic catch-up for messages missed since `sinceMs`. */
export function catchUpRange(sinceMs: number, nowMs: number): FbHistorySyncRange {
  return { fromTs: Math.max(Math.round(sinceMs) - FB_CATCHUP_MARGIN_MS, nowMs - FB_CATCHUP_MAX_AGE_MS), toTs: null };
}

/** `outer` loads every message `inner` would: it reaches up to now and starts no later. */
export function rangeCovers(outer: FbHistorySyncRange, inner: FbHistorySyncRange): boolean {
  if (outer.toTs != null) return false;
  if (outer.fromTs == null) return true;
  return inner.fromTs != null && outer.fromTs <= inner.fromTs;
}

/** Conversation with known activity inside the range (the catch-up skips unknown times: the conversation list knows the active ones). */
export function threadKnownActiveInRange(lastActivity: unknown, range: FbHistorySyncRange): boolean {
  const ms = activityMs(lastActivity);
  return ms > 0 && (range.fromTs == null || ms >= range.fromTs);
}

export function isFbHistorySyncActive(status?: Pick<FbHistorySyncStatus, 'stage'> | null): boolean {
  return isHistorySyncActive(status);
}

/**
 * Regular Messenger message IDs (LightSpeed / GraphQL: `mid.$…`) are valid anchors for FetchMessagesTask. E2EE message IDs (numeric)
 * and temporary messages (`temp_…`) are not: Facebook cannot find their position in the conversation.
 */
export function isLightSpeedMessageId(id: unknown): boolean {
  return /^mid\.\$./.test(String(id ?? ''));
}

/**
 * After one history page: keep loading or stop. `count` = number of messages in the page (including messages outside the range: a range that ends
 * in the past must step back through newer pages). Stop when Facebook reports no more, the page is empty, the oldest message is already before the start of the
 * time range, or the anchor cannot move back (avoids an endless loop when Facebook returns the same old page).
 */
export function nextHistoryAnchor(
  page: { count: number; hasMoreBefore: boolean; minTimestampMs: number; minMessageId?: string },
  previous: { timestampMs: number; messageId: string },
  range: FbHistorySyncRange,
): { timestampMs: number; messageId: string } | null {
  if (!page.hasMoreBefore || page.count <= 0) return null;
  const minTs = activityMs(page.minTimestampMs);
  if (!minTs) return null;
  if (range.fromTs != null && minTs < range.fromTs) return null;
  const messageId = String(page.minMessageId || '');
  if (previous.timestampMs > 0 && minTs >= previous.timestampMs && messageId === previous.messageId) return null;
  return { timestampMs: minTs, messageId };
}

export function emptyFbHistorySyncStatus(
  accountId: string,
  range: FbHistorySyncRange = { fromTs: null, toTs: null },
  kind: FbHistorySyncKind = 'range',
): FbHistorySyncStatus {
  return emptyHistorySyncProgress(accountId, range, kind);
}
