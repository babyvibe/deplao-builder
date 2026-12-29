/**
 * markConversationRead - "Đánh dấu đã đọc" (Mark as read) for one conversation: the app first (DB + store: unread count
 * and the @ flag), then the platform when it has an API:
 *  - Zalo: removeUnreadMark (manual "unread" mark) + sendSeenEvent for the newest RECEIVED message
 *  - Telegram: ReadHistory + unread @-mentions / reactions (telegramUser:readChatHistory)
 *  - Facebook: read receipt (fb:markAsRead)
 *  - Telegram Bot: no read state on the platform → app only
 * Shared by the conversation context menu and "Tự động đánh dấu đã đọc" (Auto mark as read).
 */
import ipc, { buildZaloAuth } from '@/lib/ipc';
import DataAccessor from '@/lib/data/DataAccessor';
import { getAdapter } from '@/lib/channels/adapters/registry';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { useAccountStore } from '@/store/accounts/accountStore';
import { useChatStore } from '@/store/chat/chatStore';
import { useChatDisplayStore } from '@/store/chat/chatDisplayStore';
import { useEmployeeStore } from '@/store/employee/employeeStore';
import { newestIncoming, zaloSeenPayload } from './readSyncRules';
import { tr } from '../../../../shared/i18n';

/** synced = sent to the platform; unsupported = platform has no API / nothing to send; failed = API error. */
export type ReadSyncResult = 'synced' | 'unsupported' | 'failed';

export interface MarkConversationReadOptions {
  accountId: string;
  threadId: string;
  threadType: number;
  /** Also mark it read on Zalo / Telegram / Facebook (default true). */
  syncPlatform?: boolean;
}

const isEmployeeMode = () => useEmployeeStore.getState().mode === 'employee';

/** Zalo API call; employee mode goes through Boss (it holds the session). */
function zaloCall(method: string, accountId: string, params: any): Promise<any> {
  if (isEmployeeMode()) return ipc.employee?.proxyAction(`zalo:${method}`, { ...params, auth: { zaloId: accountId } }) ?? Promise.resolve(null);
  const fn = (ipc.zalo as any)?.[method];
  return fn ? fn(params) : Promise.resolve(null);
}

async function syncZaloRead(account: any, threadId: string, threadType: number): Promise<{ sync: ReadSyncResult; error?: string }> {
  const auth = buildZaloAuth(account);
  await zaloCall('removeUnreadMark', account.zalo_id, { auth, threadId, type: threadType }).catch(() => null);
  // "đã xem" (seen) mark = newest received message (not my own / system message: Zalo does not receive those)
  const res: any = await DataAccessor.getMessages({ zaloId: account.zalo_id, threadId, limit: 20, offset: 0 }).catch(() => null);
  const target = newestIncoming(res?.messages, account.zalo_id);
  if (!target) return { sync: 'unsupported' };
  const seen = [zaloSeenPayload(target, { accountId: account.zalo_id, threadId, threadType })];
  // Cài đặt → Hội thoại → Ẩn "Đã xem": the manual unread mark above is the account's own, the seen event would tell the sender
  if (useChatDisplayStore.getState().hideSeen) return { sync: 'unsupported' };
  const result: any = await zaloCall('sendSeenEvent', account.zalo_id, { auth, messages: seen, type: threadType });
  return result && result.success === false ? { sync: 'failed', error: result.error } : { sync: 'synced' };
}

export async function markConversationRead(opts: MarkConversationReadOptions): Promise<{ sync: ReadSyncResult; error?: string }> {
  const { accountId, threadId, threadType } = opts;

  // 1) App: unread count + "@" flag (store first so the list reacts immediately)
  const store = useChatStore.getState();
  store.clearUnread(accountId, threadId);
  if ((store.contacts[accountId] || []).some(contact => contact.contact_id === threadId)) {
    store.updateContact(accountId, { contact_id: threadId, has_mention: 0 } as any);
  }
  await DataAccessor.markAsRead({ zaloId: accountId, contactId: threadId });
  DataAccessor.setContactFlags({ zaloId: accountId, contactId: threadId, flags: { has_mention: 0 } }).catch(() => {});
  if (opts.syncPlatform === false) return { sync: 'unsupported' };

  // 2) Platform
  const account = useAccountStore.getState().accounts.find(a => a.zalo_id === accountId);
  const channel = account?.channel || CHANNEL.ZALO;
  try {
    if (channel === CHANNEL.ZALO) {
      return account ? await syncZaloRead(account, threadId, threadType) : { sync: 'failed', error: tr('Không tìm thấy tài khoản') };
    }
    if (channel === CHANNEL.TELEGRAM_USER || channel === CHANNEL.FACEBOOK || channel === CHANNEL.WHATSAPP || channel === CHANNEL.INSTAGRAM
      || channel === CHANNEL.FACEBOOK_PAGE) {
      // Read receipts tell the sender: none while "Đã xem" is hidden
      if (useChatDisplayStore.getState().hideSeen) return { sync: 'unsupported' };
      const res = await getAdapter(channel).markAsRead({ accountId, threadId });
      return res?.success === false ? { sync: 'failed', error: res.error } : { sync: 'synced' };
    }
    return { sync: 'unsupported' };
  } catch (err: any) {
    return { sync: 'failed', error: err?.message || String(err) };
  }
}
