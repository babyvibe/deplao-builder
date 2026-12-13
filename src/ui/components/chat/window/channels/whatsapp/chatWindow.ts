/**
 * WhatsApp part of the chat window: older messages come from the phone (it sends them later, as an event), group members from
 * the group info. Everything else is read from the DB (the ingest writes it).
 */
import type { ChatWindowChannel } from '../types';
import { waIpc, onEvent, isWaFailure } from '@/lib/whatsapp/waIpc';
import { isWaNewsletter, isWaStatusThread } from '../../../whatsapp/waMessageView';

/** The phone answers "Tải thêm tin cũ" with a wa:event 'historyLoaded' (the phone uploads the page first, which can take tens of seconds); give it this long before treating the page as empty. */
const HISTORY_WAIT_MS = 45_000;

/** Waits for the phone's answer for this chat (0 after HISTORY_WAIT_MS); `cancel` stops listening when nothing was asked. */
function waitForHistory(accountId: string, threadId: string): { done: Promise<number>; cancel: () => void } {
  let cancel = () => {};
  const done = new Promise<number>((resolve) => {
    let off: () => void = () => {};
    const finish = (inserted: number) => { clearTimeout(timer); off(); resolve(inserted); };
    const timer = setTimeout(() => finish(0), HISTORY_WAIT_MS);
    off = onEvent((event) => {
      if (event?.type !== 'historyLoaded' || event.accountId !== accountId) return;
      const data: any = event.data || {};
      if (data.threadId && data.threadId !== threadId) return;
      finish(Number(data.inserted) || 0);
    });
    cancel = () => finish(0);
  });
  return { done, cancel };
}

export const whatsappChatWindow: ChatWindowChannel = {
  olderFromServerTimeoutMs: HISTORY_WAIT_MS,

  fetchOlderFromServer: async ({ accountId, threadId }) => {
    // Channels and Status keep only what arrived live: the phone has no older page to send
    if (isWaNewsletter(threadId) || isWaStatusThread(threadId)) return { stored: 0, hasMore: false };
    // Register first so a fast answer is not missed
    const waiting = waitForHistory(accountId, threadId);
    let res: Awaited<ReturnType<typeof waIpc.loadMoreHistory>>;
    try {
      res = await waIpc.loadMoreHistory({ accountId, threadId, count: 50 });
    } catch (err) {
      waiting.cancel();
      throw err;
    }
    if (isWaFailure(res)) { waiting.cancel(); throw new Error(res.error); }
    // Nothing to ask for: the chat starts at its oldest message, or the phone already said there is nothing older
    if (!res.requested) { waiting.cancel(); return { stored: 0, hasMore: false }; }
    const stored = await waiting.done;
    return { stored, hasMore: stored > 0 };
  },

  fetchGroupMembers: async ({ accountId, groupId }) => {
    const res = await waIpc.getGroupInfo({ accountId, threadId: groupId });
    if (isWaFailure(res) || !res.group) return null;
    const group = res.group;
    const people: any[] = Array.isArray(group.participants) ? group.participants : [];
    return {
      name: group.name || undefined,
      creatorId: group.owner?.jid || undefined,
      adminIds: people.filter((p) => p.isAdmin || p.isSuperAdmin).map((p) => String(p.jid)),
      members: people.map((p) => ({
        memberId: String(p.jid),
        displayName: String(p.displayName || (p.phone ? `+${p.phone}` : '')),
        avatar: '',
        // Same scale as Zalo: 2 = owner, 1 = admin
        role: p.isSuperAdmin ? 2 : p.isAdmin ? 1 : 0,
      })),
    };
  },
};
