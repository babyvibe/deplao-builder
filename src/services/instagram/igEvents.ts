/**
 * igEvents.ts: main → renderer events of the Instagram channel, all on the single 'ig:event' IPC channel as
 * { type, accountId, data }. The renderer subscribes with window.electronAPI.instagram.onEvent (src/ui/lib/instagram/igIpc.ts).
 *
 * Sent through EventBroadcaster.emit like the other main-to-renderer events, so before-send hooks (employee relay) still run.
 */
import EventBroadcaster from '../event/EventBroadcaster';

export const IG_EVENT_CHANNEL = 'ig:event';

export interface InstagramEventPayload<T = unknown> {
  type: string;
  accountId: string;
  data: T;
}

export function emitIgEvent<T = unknown>(type: string, accountId: string, data: T): void {
  const payload: InstagramEventPayload<T> = { type, accountId, data };
  EventBroadcaster.emit(IG_EVENT_CHANNEL, payload);
}
