/**
 * Conversation-list and request actions of an Instagram chat (pin, mute, accept a message request, delete, block) sent through ig:*.
 * Each returns an error text, or '' on success. The list reads the result back from contacts (the service writes it), so the
 * caller only updates its own store for an instant reaction.
 */
import { igIpc } from '@/lib/instagram/igIpc';
import { igFailure } from './igFailure';

async function run(fn: () => Promise<any>): Promise<string> {
  try {
    return igFailure(await fn());
  } catch (e: any) {
    return e?.message || String(e);
  }
}

export const syncIgPin = (accountId: string, threadId: string, pin: boolean) =>
  run(() => igIpc.pinChat({ accountId, threadId, pin }));

/** until: unix ms end of the mute, 0 = forever (what the conversation list passes). */
export const syncIgMute = (accountId: string, threadId: string, until: number) =>
  run(() => igIpc.muteChat({ accountId, threadId, mute: true, ...(until > 0 ? { until } : {}) }));

export const syncIgUnmute = (accountId: string, threadId: string) =>
  run(() => igIpc.muteChat({ accountId, threadId, mute: false }));

/** "Chấp nhận" of a message request: the chat moves to the main inbox. */
export const acceptIgRequest = (accountId: string, threadId: string) =>
  run(() => igIpc.acceptRequest({ accountId, threadId }));

/** Deletes the chat on Instagram (the other people keep it) and in Deplao. markSpam: future requests of this person go to spam. */
export const deleteIgChat = (accountId: string, threadId: string, opts: { markSpam?: boolean } = {}) =>
  run(() => igIpc.deleteChat({ accountId, threadId, deleteOnInstagram: true, deleteLocal: false, ...(opts.markSpam ? { markSpam: true } : {}) }));

/** Blocks a person on Instagram. */
export const blockIgUser = (accountId: string, userId: string, blocked = true) =>
  run(() => igIpc.blockUser({ accountId, userId, blocked }));
