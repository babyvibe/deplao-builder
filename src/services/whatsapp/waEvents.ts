/**
 * waEvents.ts: main → renderer events of the WhatsApp channel, all on the single 'wa:event' IPC channel as
 * { type, accountId, data }. The renderer subscribes with window.electronAPI.whatsapp.onEvent (src/ui/lib/whatsapp/waIpc.ts).
 *
 * Sent through EventBroadcaster.emit like the other main-to-renderer events, so before-send hooks (employee relay) still run.
 */
import EventBroadcaster from '../event/EventBroadcaster';

export const WA_EVENT_CHANNEL = 'wa:event';

export interface WhatsAppEventPayload<T = unknown> {
  type: string;
  accountId: string;
  data: T;
}

export function emitWaEvent<T = unknown>(type: string, accountId: string, data: T): void {
  const payload: WhatsAppEventPayload<T> = { type, accountId, data };
  EventBroadcaster.emit(WA_EVENT_CHANNEL, payload);
}
