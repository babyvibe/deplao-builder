/**
 * Main → renderer events of the Facebook Page channel, all on the 'fbp:event' IPC channel as { type, accountId, data }.
 * Sent through EventBroadcaster.emit like the other channels, so the before-send hooks (employee relay) still run.
 */
import EventBroadcaster from '../event/EventBroadcaster';

export const FBP_EVENT_CHANNEL = 'fbp:event';

export type FbpEventType =
  /** FbpAccountStatusInfo & { online } */
  | 'accountStatus'
  /** FbpSyncProgress */
  | 'sync'
  /** { userId, name, avatarUrl } */
  | 'profileUpdated'
  /** { threadId, msgId, attachments } */
  | 'mediaRefreshed'
  /** { threadId, msgId } */
  | 'mediaExpired'
  /** FbpCommentsChanged */
  | 'comments';

export function emitFbpEvent(type: FbpEventType, accountId: string, data: unknown): void {
  EventBroadcaster.emit(FBP_EVENT_CHANNEL, { type, accountId, data });
}
