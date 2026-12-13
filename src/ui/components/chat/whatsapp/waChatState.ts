/**
 * Conversation-list actions of a WhatsApp chat (pin, mute, archive, mark unread) sent to the phone through wa:*.
 * Each returns an error text, or '' on success. The list reads the result back from contacts (chatState events), so the
 * caller only updates its own store for an instant reaction.
 */
import { waIpc, isWaFailure } from '@/lib/whatsapp/waIpc';

async function run(fn: () => Promise<any>): Promise<string> {
  try {
    const res = await fn();
    return isWaFailure(res) ? res.error : '';
  } catch (e: any) {
    return e?.message || String(e);
  }
}

export const syncWaPin = (accountId: string, threadId: string, pin: boolean) =>
  run(() => waIpc.pinChat({ accountId, threadId, pin }));

/** until: unix ms end of the mute, 0 = forever (what the conversation list passes). */
export const syncWaMute = (accountId: string, threadId: string, until: number) =>
  run(() => waIpc.muteChat({ accountId, threadId, mute: true, ...(until > 0 ? { until } : {}) }));

export const syncWaUnmute = (accountId: string, threadId: string) =>
  run(() => waIpc.muteChat({ accountId, threadId, mute: false }));

export const syncWaArchive = (accountId: string, threadId: string, archive: boolean) =>
  run(() => waIpc.archiveChat({ accountId, threadId, archive }));

export const syncWaMarkUnread = (accountId: string, threadId: string, unread: boolean) =>
  run(() => waIpc.markUnread({ accountId, threadId, unread }));
