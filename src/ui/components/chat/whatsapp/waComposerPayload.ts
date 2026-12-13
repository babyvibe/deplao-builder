/**
 * What the composer sends to wa:sendText: mentions that are real JIDs, "@all" as mentionAll, the style ranges and the reply target.
 * Pure (the composer calls it, tests cover it).
 */
import { WA_TEXT_LIMIT } from './waMessageView';

export interface ComposerMention { uid: string; pos: number; len: number; text?: string }
export interface ComposerStyle { start: number; len: number; st: string }

export interface WaTextPayload {
  mentions: Array<{ uid: string; pos: number; len: number }>;
  mentionAll: boolean;
  styles?: ComposerStyle[];
  replyTo?: { msgId: string; senderId?: string };
}

export function buildWaTextPayload(input: { mentions?: ComposerMention[]; styles?: ComposerStyle[] | null; quote?: string | null }): WaTextPayload {
  const all = input.mentions || [];
  // A mention picked from the list carries the member's JID; "@all" (uid 'all' / '-1') is the group-wide mention
  const mentions = all.filter((m) => String(m.uid || '').includes('@')).map(({ uid, pos, len }) => ({ uid, pos, len }));
  const mentionAll = all.some((m) => m.uid === 'all' || m.uid === '-1');
  let reply: WaTextPayload['replyTo'];
  if (input.quote) {
    try {
      const q = JSON.parse(input.quote);
      const msgId = String(q?.msgId ?? q?.msg_id ?? '');
      const senderId = String(q?.uidFrom ?? q?.sender_id ?? q?.senderId ?? '');
      if (msgId) reply = { msgId, ...(senderId ? { senderId } : {}) };
    } catch { /* not a JSON quote: no reply target */ }
  }
  return {
    mentions, mentionAll,
    ...(input.styles?.length ? { styles: input.styles } : {}),
    ...(reply ? { replyTo: reply } : {}),
  };
}

/** The composer refuses a text over WhatsApp's limit before sending. */
export function isWaTextTooLong(text: string): boolean {
  return text.length > WA_TEXT_LIMIT;
}
