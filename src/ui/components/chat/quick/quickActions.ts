/**
 * "Thao tác nhanh" (Quick actions) button next to the conversation search box: pure rules (tested in
 * src/__tests__/chat/quickActions.test.ts): which actions each channel can do, the default account for normal / merged inbox mode,
 * and picking the account that fits the group link just pasted.
 */
import type { GroupLinkTarget } from '../../../../shared/crm/groupLinks';
import { groupLinkAccountChannels } from '../../../../shared/crm/groupLinks';
import { tr } from '../../../../shared/i18n';
import { getChannelLabel } from '../../../../configs/channels/channelConfig';

export type QuickActionId = 'createGroup' | 'createChannel' | 'joinLink' | 'addFriend' | 'contacts' | 'calls';

export interface QuickAccountLike {
  zalo_id: string;
  channel?: string | null;
  full_name?: string;
  display_name?: string;
  avatar_url?: string;
}

export interface QuickModeState {
  activeAccountId: string | null;
  mergedInboxMode: boolean;
  mergedInboxAccounts: string[];
  mergedInboxFilterAccount: string | null;
}

export type QuickActionSupport = { supported: true } | { supported: false; reason: string };

export function accountChannel(account: Pick<QuickAccountLike, 'channel'> | null | undefined): string {
  return account?.channel || 'zalo';
}

// Getters, so the names follow the UI language at the time they are read (shared channel names).
export const CHANNEL_SHORT_LABEL: Record<string, string> = {
  get zalo() { return getChannelLabel('zalo'); },
  get telegram_user() { return getChannelLabel('telegram_user'); },
  get telegram_bot() { return getChannelLabel('telegram_bot'); },
  get facebook() { return getChannelLabel('facebook'); },
  get whatsapp() { return getChannelLabel('whatsapp'); },
  get instagram() { return getChannelLabel('instagram'); },
  get facebook_page() { return getChannelLabel('facebook_page'); },
};

const UNSUPPORTED: Record<QuickActionId, Record<string, string>> = {
  createGroup: {
    telegram_bot: tr('Bot Telegram không tạo được nhóm'),
    facebook_page: tr('Page chỉ nhắn riêng với từng khách, không có nhóm'),
  },
  createChannel: {
    zalo: tr('Zalo không có kênh'),
    facebook: tr('Messenger không có kênh'),
    telegram_bot: tr('Bot Telegram không tạo được kênh'),
  },
  joinLink: {
    facebook: tr('Facebook chưa hỗ trợ tham gia nhóm bằng link'),
    telegram_bot: tr('Bot không tự tham gia nhóm — hãy thêm bot vào nhóm từ Telegram'),
    instagram: tr('Instagram không có link tham gia nhóm'),
    facebook_page: tr('Page chỉ nhắn riêng với từng khách, không có nhóm'),
  },
  addFriend: {
    facebook: tr('Facebook không cho kết bạn từ ứng dụng'),
    telegram_bot: tr('Bot Telegram không thêm bạn được'),
    whatsapp: tr('WhatsApp không có kết bạn: nhắn thẳng theo số điện thoại'),
    instagram: tr('Instagram không có kết bạn: tìm người rồi nhắn tin'),
    facebook_page: tr('Page không kết bạn được: khách nhắn trước thì Page trả lời'),
  },
  contacts: {
    zalo: tr('Danh bạ Zalo xem ở mục Bạn bè'),
    facebook: tr('Messenger không có danh bạ'),
    telegram_bot: tr('Bot Telegram không có danh bạ'),
  },
  calls: {
    zalo: tr('Gọi bằng nút điện thoại hoặc camera ở đầu hội thoại'),
    facebook: tr('Chưa hỗ trợ cuộc gọi Messenger'),
    telegram_bot: tr('Bot Telegram không gọi được'),
  },
};

const SUPPORTED_CHANNELS: Record<QuickActionId, readonly string[]> = {
  createGroup: ['zalo', 'facebook', 'telegram_user', 'whatsapp', 'instagram'],
  createChannel: ['telegram_user'],
  joinLink: ['zalo', 'telegram_user', 'whatsapp'],
  addFriend: ['zalo', 'telegram_user'],
  contacts: ['telegram_user'],
  calls: ['telegram_user'],
};

/**
 * Which actions each channel can do. Employee mode adds no further limits: an employee's Telegram / Facebook actions
 * run on the Boss machine through the proxy (employeeChannelRoutes), Zalo goes through the registry like any other Zalo action.
 */
export function quickActionSupport(action: QuickActionId, channel: string): QuickActionSupport {
  // Explicit support per channel: a channel not listed (unknown) is NOT supported
  if (SUPPORTED_CHANNELS[action].includes(channel)) return { supported: true };
  return { supported: false, reason: UNSUPPORTED[action][channel] || tr('Kênh này chưa hỗ trợ') };
}

/** The menu only lists what the selected account's channel can do: unsupported actions are hidden, not shown locked. */
export function quickActionVisible(action: QuickActionId, channel: string): boolean {
  return quickActionSupport(action, channel).supported;
}

/**
 * Default account: merged inbox → the account being filtered, then the open account (if it belongs to the merged inbox), then the
 * first account of the merged inbox; normal mode → the open account.
 */
export function defaultQuickAccountId(accounts: readonly QuickAccountLike[], state: QuickModeState): string | null {
  const known = new Set(accounts.map(account => account.zalo_id));
  if (state.mergedInboxMode && state.mergedInboxAccounts.length > 0) {
    const merged = new Set(state.mergedInboxAccounts);
    const candidates = [state.mergedInboxFilterAccount, state.activeAccountId, ...state.mergedInboxAccounts];
    for (const id of candidates) {
      if (id && merged.has(id) && known.has(id)) return id;
    }
  }
  if (state.activeAccountId && known.has(state.activeAccountId)) return state.activeAccountId;
  return accounts[0]?.zalo_id ?? null;
}

export interface QuickAccountEntry<T extends QuickAccountLike> {
  account: T;
  inMerged: boolean;
  isActive: boolean;
}

/** Account picker list: merged inbox → the merged inbox's account first (in merge order); normal → the open account first. */
export function orderQuickAccounts<T extends QuickAccountLike>(accounts: readonly T[], state: QuickModeState): QuickAccountEntry<T>[] {
  const mergedOrder = new Map(state.mergedInboxAccounts.map((id, index) => [id, index]));
  const entries = accounts.map((account, index) => ({
    account,
    index,
    inMerged: state.mergedInboxMode && mergedOrder.has(account.zalo_id),
    isActive: account.zalo_id === state.activeAccountId,
  }));
  entries.sort((a, b) => {
    if (a.inMerged !== b.inMerged) return a.inMerged ? -1 : 1;
    if (a.inMerged && b.inMerged) return (mergedOrder.get(a.account.zalo_id) ?? 0) - (mergedOrder.get(b.account.zalo_id) ?? 0);
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    return a.index - b.index;
  });
  return entries.map(({ account, inMerged, isActive }) => ({ account, inMerged, isActive }));
}

/** Link just pasted → the account used to join: keep the selected account if it is on the same channel, otherwise the first account on the same channel. */
export function pickAccountForLink<T extends QuickAccountLike>(
  target: GroupLinkTarget | null,
  accounts: readonly T[],
  preferredId: string | null,
): T | null {
  const channels = groupLinkAccountChannels(target);
  if (channels.length === 0) return null;
  const preferred = accounts.find(account => account.zalo_id === preferredId);
  if (preferred && channels.includes(accountChannel(preferred))) return preferred;
  return accounts.find(account => channels.includes(accountChannel(account))) || null;
}

export function accountLabel(account: QuickAccountLike | null | undefined): string {
  if (!account) return '';
  return account.full_name || account.display_name || account.zalo_id;
}

/** Open the conversation just created / joined / added (switches account if needed; ConversationList handles that part). */
export type OpenQuickConversation = (
  accountId: string,
  threadId: string,
  threadType: 0 | 1,
  info?: { display_name?: string; avatar_url?: string; channel?: string },
) => void;

/** Accent-insensitive search: "Đức" ~ "duc". */
export function foldText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}
