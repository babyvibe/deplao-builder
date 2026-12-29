/**
 * Facebook Page: what only this channel tells the screens ('fbp:event'). Messages, read marks and unread counts come with the events every
 * channel shares (useZaloEvents). Mounted once in App.
 *  - accountStatus: the state of the account, with the reason in words. The shared connected / disconnected events are left out for a
 *    Page (useZaloEvents): they carry no reason, and a line that breaks for a moment opens again by itself.
 *  - sync: loading behind the scenes, shown on the account card.
 *  - profileUpdated: name and picture of a customer.
 *  - mediaRefreshed / mediaExpired: new links for a file, or Facebook no longer has it.
 *  - comments: comments under a post, as they are now. New ones of customers also come as 'event:comment' (useZaloEvents); here the open
 *    conversations follow what changed about theirs. The view of a whole post listens for itself.
 */
import { useEffect } from 'react';
import { commentMessagePatch } from '@/lib/facebookPage/fbpComments';
import { fbpIpc, type FbpEventData, type FbpStatusEntry } from '@/lib/facebookPage/fbpIpc';
import { isFbpReconnectAsked } from '@/lib/facebookPage/fbpReconnect';
import { fbpTrouble, isFbpOpening } from '@/lib/facebookPage/fbpStatus';
import type { ChannelBridgeEvent } from '@/lib/ipc';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore } from '@/store/chat/chatStore';
import { useFbpPostStore } from '@/store/facebookPage/fbpPostStore';
import { useFbpStatusStore } from '@/store/facebookPage/fbpStatusStore';

/** Shows a state on the account. `quiet`: read when the window opened, it is no news. */
export function applyFbpStatus(accountId: string, entry: FbpStatusEntry, { quiet = false }: { quiet?: boolean } = {}): void {
  const known = useFbpStatusStore.getState();
  const before = fbpTrouble(known.status[accountId]);
  known.setStatus(accountId, entry);

  const accounts = useAccountStore.getState();
  const online = entry.status === 'connected';
  accounts.updateAccountStatus(accountId, online, online || isFbpOpening(entry));
  if (online || entry.status === 'auth_error') accounts.updateListenerActive(accountId, online);

  const trouble = fbpTrouble(entry);
  if (!trouble || trouble === before || quiet || isFbpReconnectAsked(accountId)) return;
  const name = accounts.accounts.find((a) => a.zalo_id === accountId)?.full_name;
  useAppStore.getState().showNotification(name ? `${name}: ${trouble}` : trouble, 'error');
}

export function applyFbpEvent({ type, accountId, data }: ChannelBridgeEvent<any>): void {
  if (!accountId || !data) return;
  const chat = useChatStore.getState();
  switch (type as keyof FbpEventData) {
    case 'accountStatus':
      applyFbpStatus(accountId, data);
      break;
    case 'sync':
      useFbpStatusStore.getState().setProgress(accountId, data);
      break;
    case 'profileUpdated': {
      const { userId, name, avatarUrl } = data as FbpEventData['profileUpdated'];
      // Only a chat that is listed: updateContact adds what it does not know
      if (!chat.contacts[accountId]?.some((c) => c.contact_id === userId)) return;
      chat.updateContact(accountId, { contact_id: userId, ...(name ? { display_name: name } : {}), ...(avatarUrl ? { avatar_url: avatarUrl } : {}) });
      break;
    }
    case 'mediaRefreshed':
      chat.patchMessage(accountId, data.threadId, data.msgId, { attachments: JSON.stringify(data.attachments) });
      break;
    case 'mediaExpired':
      chat.setMessageMediaExpired(accountId, data.threadId, data.msgId, true);
      break;
    case 'comments': {
      const { comments, post, postId, was } = data as FbpEventData['comments'];
      if (was) useFbpPostStore.getState().postNamed(accountId, was, postId);
      if (post) useFbpPostStore.getState().takePost(accountId, post);
      for (const one of comments) {
        // A deleted one is marked by the event every channel shares
        if (!one.threadId || one.deleted) continue;
        const shown = chat.messages[`${accountId}_${one.threadId}`]?.find((m) => String(m.msg_id) === one.id);
        if (shown) chat.patchMessage(accountId, one.threadId, one.id, commentMessagePatch(accountId, shown, one));
      }
      break;
    }
    default:
  }
}

/** The state of every Page as it is now (the events before this window opened are gone). On an employee machine the question is
 * refused: the states come with the events the Boss passes on. */
export async function loadFbpStatuses(): Promise<void> {
  const res = await fbpIpc.getStatus().catch(() => null);
  for (const entry of res?.statuses || []) {
    // Not started yet (the app connects its Pages a few seconds after it opens): nothing to say
    if (entry.status !== 'stopped' || entry.manual) applyFbpStatus(entry.accountId, entry, { quiet: true });
    else useFbpStatusStore.getState().setStatus(entry.accountId, entry);
  }
}

export function useFacebookPageEvents(): void {
  const hasPage = useAccountStore((s) => s.accounts.some((a) => a.channel === 'facebook_page'));

  useEffect(() => fbpIpc.onEvent(applyFbpEvent), []);
  useEffect(() => { if (hasPage) void loadFbpStatuses(); }, [hasPage]);
}
