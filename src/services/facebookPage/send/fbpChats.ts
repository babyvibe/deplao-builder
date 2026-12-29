/**
 * What Deplao does in a chat of a Page besides sending: read mark, history, files, the customer's card. Same shape as
 * fbpSend.ts: one payload object in, a plain object out, a BridgeError with a text for the screen on failure.
 */
import { tr } from '../../../shared/i18n';
import { BridgeError } from '../../bridges/BridgeError';
import { historySyncBridgeActions } from '../../chat/history/historyRangeSyncActions';
import { refreshFbpProfile } from '../contacts/fbpProfiles';
import { loadOlderFbpMessages, openFbpThread, type FbpLoadResult } from '../history/fbpHistory';
import { facebookPageHistoryDriverFor } from '../history/fbpRangeSync';
import { downloadFbpAttachment, repairFbpMedia } from '../media/fbpMedia';
import { markFbpThreadRead } from '../read/fbpReadState';
import { chatOf, type FbpChatPayload } from './fbpSend';

export async function markRead(p: FbpChatPayload): Promise<Record<string, never>> {
  const { accountId, threadId } = chatOf(p);
  if (!(await markFbpThreadRead(accountId, threadId)).success) throw new BridgeError('NETWORK', tr('Không đánh dấu đã đọc được trên Facebook'));
  return {};
}

/** A chat is on screen for the first time: its newest messages. Asks nothing when they are here already. */
export async function openThread(p: FbpChatPayload): Promise<FbpLoadResult> {
  const { accountId, threadId } = chatOf(p);
  return openFbpThread(accountId, threadId);
}

/** Older messages of a chat (scrolled to the top). */
export async function loadMoreHistory(p: FbpChatPayload): Promise<FbpLoadResult> {
  const { accountId, threadId } = chatOf(p);
  return loadOlderFbpMessages(accountId, threadId);
}

/** "Tải tin nhắn cũ" over a time range (Boss only; progress via event:historySync). */
export const { startHistorySync, cancelHistorySync, getHistorySyncStatus } = historySyncBridgeActions(facebookPageHistoryDriverFor);

export interface FbpFilePayload extends FbpChatPayload { msgId: string; index?: number }

function fileArgs(p: FbpFilePayload): { accountId: string; msgId: string; index: number } {
  const msgId = String(p?.msgId ?? '').trim();
  if (!msgId) throw new BridgeError('BAD_REQUEST', tr('Thiếu tin nhắn'));
  return { accountId: chatOf(p, { comments: true }).accountId, msgId, index: Math.max(0, Math.trunc(Number(p.index) || 0)) };
}

/** Downloads one file of a stored message; returns its local (relative) path. */
export async function downloadMedia(p: FbpFilePayload): Promise<{ localPath: string; path: string }> {
  const { accountId, msgId, index } = fileArgs(p);
  const file = await downloadFbpAttachment(accountId, msgId, index);
  if (!file) throw new BridgeError('NOT_FOUND', tr('Không tải được tệp. Có thể tệp đã hết hạn trên Facebook.'));
  return { localPath: file, path: file };
}

/** New links for a message whose old ones ran out. */
export async function refreshMedia(p: FbpFilePayload): Promise<{ url: string; attachments: any[] }> {
  const { accountId, msgId, index } = fileArgs(p);
  const attachments = await repairFbpMedia(accountId, msgId);
  if (!attachments) throw new BridgeError('NOT_FOUND', tr('Tệp đã hết hạn trên Facebook'));
  return { url: String(attachments[index]?.url || ''), attachments };
}

/** Name and picture of a customer, fresh from Facebook (null: nothing new). Saved and announced along the way. */
export async function getProfile(p: { accountId: string; userId: string }): Promise<{ person: { id: string; name: string; avatar: string } | null }> {
  const { accountId, threadId: userId } = chatOf({ accountId: p?.accountId, threadId: p?.userId }, { comments: true });
  const card = await refreshFbpProfile(accountId, userId);
  return { person: card ? { id: card.id, name: card.name, avatar: card.picture } : null };
}
