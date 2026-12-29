/**
 * channelConfig.ts - Single Source of Truth for the features of each chat channel
 * Used by the UI to decide which features to show/hide, and by the IPC facade to route API calls.
 */

import { tr } from '../../shared/i18n';

export type Channel = 'zalo' | 'facebook' | 'telegram_bot' | 'telegram_user' | 'whatsapp' | 'instagram' | 'facebook_page';

export interface ChannelCapability {
  // ─── Channel info ─────────────────────────────────────────
  id: Channel;
  label: string;
  icon: string;
  color: string;
  /** Hidden from channel pickers and add-account until its phase turns it on. */
  available: boolean;

  // ─── Conversation type ──────────────────────────────────────
  supportsDM: boolean;
  supportsGroup: boolean;

  // ─── Message features ─────────────────────────────────────
  supportsText: boolean;
  supportsImage: boolean;
  supportsVideo: boolean;
  supportsFile: boolean;
  supportsAudio: boolean;
  supportsGif: boolean;
  supportsSticker: boolean;
  supportsPoll: boolean;
  supportsReminder: boolean;
  supportsReply: boolean;
  supportsReaction: boolean;
  supportsUnsend: boolean;
  supportsForward: boolean;
  supportsPin: boolean;
  supportsEdit: boolean;           // Edit a sent message

  // ─── Zalo-only features ──────────────────────────────────────
  supportsBusinessCard: boolean;
  supportsBankCard: boolean;
  /** Product catalog (Zalo Business, SRS ZL-04); the button only shows when the account is zBusiness. */
  supportsProductCatalog: boolean;
  supportsTextStyle: boolean;
  supportsAlias: boolean;        // Aliases (synced via API on Zalo, stored locally on other channels)
  supportsMuteSync: boolean;     // Sync mute to the server
  supportsPinConversation: boolean; // Pin a conversation (Zalo API)
  supportsCreateGroup: boolean;  // Create a group from users
  supportsMutualGroups: boolean; // Common groups
  supportsBlock: boolean;        // Block a user
  supportsReport: boolean;       // Report abuse
  supportsRemoveFriend: boolean; // Delete friend

  // ─── Group management ──────────────────────────────────────────
  supportsGroupRename: boolean;
  supportsGroupEmoji: boolean;
  supportsGroupNickname: boolean;
  supportsGroupLink: boolean;
  supportsGroupAdmin: boolean;
  supportsGroupBoard: boolean;
  supportsGroupLock: boolean;

  // ─── CRM & Social ──────────────────────────────────────────
  supportsFriendRequest: boolean;
  supportsLabel: boolean;
  supportsSeenStatus: boolean;
  supportsTypingIndicator: boolean;
  supportsCRMSearch: boolean;
  supportsCRMHistory: boolean;
  supportsCRMPhoneImport: boolean;
  supportsCRMGroups: boolean;

  // ─── Additional capabilities ───────────────────────────────
  supportsChangeGroupAvatar: boolean;
  supportsGroupManage: boolean;
  supportsPendingApproval: boolean;
  supportsLeaveGroup: boolean;
  supportsGroupReload: boolean;
  supportsQuickMessages: boolean;
  supportsInviteToGroup: boolean;
  supportsCampaigns: boolean;

  // ─── Sign in ─────────────────────────────────────────────
  /** 'host_account': opened with an account of another channel that is in Deplao already (a Page with a Messenger account). */
  loginMethods: ('qr' | 'cookie' | 'auth_json' | 'credentials' | 'phone_otp' | 'pair_code' | 'host_account')[];

  // ─── Template message sync mode ──────────────────────────
  quickMessageSyncMode: 'remote' | 'local';  // remote = synced from the server, local = local only
}

export const CHANNEL_CONFIG: Record<Channel, ChannelCapability> = {
  zalo: {
    id: 'zalo',
    label: 'Zalo cá nhân',
    icon: 'zalo',
    color: '#0068FF',
    available: true,

    supportsDM: true,
    supportsGroup: true,

    supportsText: true,
    supportsImage: true,
    supportsVideo: true,
    supportsFile: true,
    supportsAudio: true,
    supportsGif: true,
    supportsSticker: true,
    supportsPoll: true,
    supportsReminder: true,
    supportsReply: true,
    supportsReaction: true,
    supportsUnsend: true,
    supportsForward: true,
    supportsPin: true,
    supportsEdit: false,             // Zalo does not support edit

    supportsBusinessCard: true,
    supportsBankCard: true,
    supportsProductCatalog: true,
    supportsTextStyle: true,
    supportsAlias: true,
    supportsMuteSync: true,
    supportsPinConversation: true,
    supportsCreateGroup: true,
    supportsMutualGroups: true,
    supportsBlock: true,
    supportsReport: true,
    supportsRemoveFriend: true,

    supportsGroupRename: true,
    supportsGroupEmoji: true,
    supportsGroupNickname: true,
    supportsGroupLink: true,
    supportsGroupAdmin: true,
    supportsGroupBoard: true,
    supportsGroupLock: true,

    supportsFriendRequest: true,
    supportsLabel: true,
    supportsSeenStatus: true,
    supportsTypingIndicator: true,
    supportsCRMSearch: true,
    supportsCRMHistory: true,
    supportsCRMPhoneImport: true,
    supportsCRMGroups: true,

    loginMethods: ['qr', 'cookie', 'auth_json'],

    supportsChangeGroupAvatar: true,
    supportsGroupManage: true,
    supportsPendingApproval: true,
    supportsLeaveGroup: true,
    supportsGroupReload: true,
    supportsQuickMessages: true,
    supportsInviteToGroup: true,
    supportsCampaigns: true,
    quickMessageSyncMode: 'remote',
  },

  facebook: {
    id: 'facebook',
    label: 'Messenger',
    icon: 'facebook',
    color: '#1877F2',
    available: true,

    supportsDM: true,
    supportsGroup: true,

    supportsText: true,
    supportsImage: true,
    supportsVideo: true,
    supportsFile: true,
    supportsAudio: true,
    // No Facebook GIF picker yet; stickers = recently used stickers + like (fb:getRecentStickers / fb:sendSticker)
    supportsGif: false,
    supportsSticker: true,
    supportsPoll: true,
    supportsReminder: false,
    supportsReply: true,
    supportsReaction: true,
    supportsUnsend: true,
    supportsForward: true,
    supportsPin: true,    supportsEdit: true,              // Facebook: editMessage
    supportsBusinessCard: false,
    supportsBankCard: false,
    supportsProductCatalog: false,
    supportsTextStyle: false,
    supportsAlias: true,
    supportsMuteSync: false,
    supportsPinConversation: false,
    supportsCreateGroup: true,
    supportsMutualGroups: false,
    supportsBlock: true,
    supportsReport: false,
    supportsRemoveFriend: false,

    supportsGroupRename: true,
    // Emoji / nickname / group link have main-process calls but no screen yet
    supportsGroupEmoji: false,
    supportsGroupNickname: false,
    supportsGroupLink: false,
    supportsGroupAdmin: true,
    supportsGroupBoard: false,
    supportsGroupLock: false,

    supportsFriendRequest: false,
    supportsLabel: false,
    supportsSeenStatus: true,
    supportsTypingIndicator: true,
    supportsCRMSearch: false,
    supportsCRMHistory: true,
    supportsCRMPhoneImport: false,
    supportsCRMGroups: false,

    loginMethods: ['credentials'],

    supportsChangeGroupAvatar: true,
    supportsGroupManage: false,
    supportsPendingApproval: false,
    supportsLeaveGroup: true,
    supportsGroupReload: true,
    supportsQuickMessages: true,     // Local-only feature (the quick message button shows on Messenger today)
    supportsInviteToGroup: false,
    // Message campaigns only (CRMQueueService): the Facebook API here has no friend request / group invite campaign action.
    supportsCampaigns: true,
    quickMessageSyncMode: 'local',
  },

  telegram_bot: {
    id: 'telegram_bot',
    label: 'Telegram Bot',
    icon: 'telegram',
    color: '#0088CC',
    available: true,

    supportsDM: true,
    supportsGroup: true,

    supportsText: true,
    supportsImage: true,
    supportsVideo: true,
    supportsFile: true,
    supportsAudio: true,
    supportsGif: true,
    supportsSticker: true,
    supportsPoll: true,              // Bot API: sendPoll
    supportsReminder: false,
    supportsReply: true,
    supportsReaction: true,          // Bot API 7.0+: setMessageReaction
    supportsUnsend: true,            // Bot API: deleteMessage
    supportsForward: true,           // Bot API: forwardMessage
    supportsPin: true,               // Bot API: pinChatMessage
    supportsEdit: true,              // Bot API: editMessageText

    supportsBusinessCard: false,
    supportsBankCard: false,
    supportsProductCatalog: false,
    supportsTextStyle: false,
    supportsAlias: true,
    supportsMuteSync: false,
    supportsPinConversation: false,
    supportsCreateGroup: false,      // Bot can't create groups
    supportsMutualGroups: false,
    supportsBlock: false,            // Bot can't block users
    supportsReport: false,
    supportsRemoveFriend: false,

    supportsGroupRename: true,       // Bot API: setChatTitle
    supportsGroupEmoji: false,
    supportsGroupNickname: false,
    supportsGroupLink: true,         // Bot API: exportChatInviteLink
    supportsGroupAdmin: true,        // Bot API: promoteChatMember
    supportsGroupBoard: false,
    supportsGroupLock: false,

    supportsFriendRequest: false,
    supportsLabel: false,
    supportsSeenStatus: false,       // Bot can't mark as read
    supportsTypingIndicator: false,  // Bot can't send typing
    supportsCRMSearch: false,
    supportsCRMHistory: true,
    supportsCRMPhoneImport: false,
    // Only show the groups the Bot has received updates from / knows about.
    supportsCRMGroups: true,

    supportsChangeGroupAvatar: true, // Bot API: setChatPhoto
    supportsGroupManage: true,       // Bot API: banChatMember, etc.
    supportsPendingApproval: false,
    supportsLeaveGroup: true,        // Bot API: leaveChat
    supportsGroupReload: true,
    supportsQuickMessages: true,     // Local-only feature
    supportsInviteToGroup: false,    // Bot can't add people: they join with the link in "Quản lý nhóm"
    // Only run message campaigns to the chats the Bot knows.
    supportsCampaigns: true,
    quickMessageSyncMode: 'local',

    loginMethods: ['credentials'],  // botToken
  },

  telegram_user: {
    id: 'telegram_user',
    label: 'Telegram',
    icon: 'telegram',
    color: '#0088CC',
    available: true,

    supportsDM: true,
    supportsGroup: true,

    supportsText: true,
    supportsImage: true,
    supportsVideo: true,
    supportsFile: true,
    supportsAudio: true,
    supportsGif: true,
    supportsSticker: true,
    supportsPoll: false,             // no MTProto poll send implementation yet
    supportsReminder: false,
    supportsReply: true,
    supportsReaction: true,          // MTProto: messages.SendReaction
    supportsUnsend: true,
    supportsForward: true,
    supportsPin: true,               // MTProto: messages.PinMessage
    supportsEdit: true,              // MTProto: messages.editMessage

    supportsBusinessCard: false,
    supportsBankCard: false,
    supportsProductCatalog: false,
    supportsTextStyle: false,
    supportsAlias: true,
    supportsMuteSync: false,
    supportsPinConversation: true,
    supportsCreateGroup: false,
    supportsMutualGroups: false,
    supportsBlock: true,             // MTProto: contacts.Block/Unblock
    supportsReport: false,
    supportsRemoveFriend: false,

    supportsGroupRename: true,
    supportsGroupEmoji: false,
    supportsGroupNickname: false,
    supportsGroupLink: true,
    supportsGroupAdmin: true,
    supportsGroupBoard: true,        // MTProto: Telegram Topics/forum mode
    supportsGroupLock: false,

    supportsFriendRequest: false,
    supportsLabel: false,
    supportsSeenStatus: true,
    supportsTypingIndicator: true,
    supportsCRMSearch: false,
    supportsCRMHistory: true,
    supportsCRMPhoneImport: false,
    supportsCRMGroups: true,

    supportsChangeGroupAvatar: true,
    supportsGroupManage: true,
    supportsPendingApproval: false,
    supportsLeaveGroup: true,
    supportsGroupReload: true,
    supportsQuickMessages: true,     // Local-only feature
    supportsInviteToGroup: true,
    supportsCampaigns: true,
    quickMessageSyncMode: 'local',

    loginMethods: ['phone_otp'],
  },
  whatsapp: {
    id: 'whatsapp',
    label: 'WhatsApp',
    icon: 'whatsapp',
    color: '#25D366',
    available: true,
    supportsDM: true,
    supportsGroup: true,
    supportsText: true,
    supportsImage: true,
    supportsVideo: true,
    supportsFile: true,
    supportsAudio: true,
    supportsGif: true,
    supportsSticker: false,          // Received stickers show; no sticker picker for WhatsApp (the catalog is Zalo's)
    supportsPoll: true,
    supportsReminder: false,
    supportsReply: true,
    supportsReaction: true,
    supportsUnsend: true,            // Delete for everyone: own message 48 h, others' only as group admin (canRevokeWaMessage)
    supportsForward: true,
    supportsPin: true,
    supportsEdit: true,              // Text only, 15 minutes after sending (whatsapp/waMessageView canEditWaMessage)
    supportsBusinessCard: false,
    supportsBankCard: false,
    supportsProductCatalog: false,
    supportsTextStyle: true,
    supportsAlias: true,
    supportsMuteSync: true,
    supportsPinConversation: true,
    supportsCreateGroup: true,
    supportsMutualGroups: false,
    supportsBlock: true,
    supportsReport: false,
    supportsRemoveFriend: false,
    supportsGroupRename: true,
    supportsGroupEmoji: false,
    supportsGroupNickname: false,
    supportsGroupLink: true,
    supportsGroupAdmin: true,
    supportsGroupBoard: false,
    supportsGroupLock: true,
    supportsFriendRequest: false,
    supportsLabel: false,
    supportsSeenStatus: true,
    supportsTypingIndicator: true,
    supportsCRMSearch: false,       // finding a person by phone number is only wired to Zalo
    supportsCRMHistory: true,
    supportsCRMPhoneImport: true,
    supportsCRMGroups: true,
    supportsChangeGroupAvatar: true,
    supportsGroupManage: true,
    supportsPendingApproval: true,
    supportsLeaveGroup: true,
    supportsGroupReload: true,
    supportsQuickMessages: true,
    supportsInviteToGroup: true,
    supportsCampaigns: true,
    loginMethods: ['qr', 'pair_code'],
    quickMessageSyncMode: 'local',
  },
  instagram: {
    id: 'instagram',
    label: 'Instagram',
    icon: 'instagram',
    color: '#E4405F',
    available: true,
    supportsDM: true,
    supportsGroup: true,
    supportsText: true,
    supportsImage: true,
    supportsVideo: true,
    supportsFile: false,
    supportsAudio: true,
    supportsGif: true,
    supportsSticker: false, // received stickers are drawn; there is no sticker catalog to send from
    supportsPoll: false,
    supportsReminder: false,
    supportsReply: true,
    supportsReaction: true,
    supportsUnsend: true,
    supportsForward: true,           // no native forward: Deplao re-sends the text / files (forwardSend.ts)
    supportsPin: true,
    supportsEdit: true,
    supportsBusinessCard: false,
    supportsBankCard: false,
    supportsProductCatalog: false,
    supportsTextStyle: false,       // the bridge sends plain text: bold / italic would be dropped
    supportsAlias: true,
    supportsMuteSync: true,
    supportsPinConversation: true,
    supportsCreateGroup: true,
    supportsMutualGroups: false,
    supportsBlock: true,
    supportsReport: false,
    supportsRemoveFriend: false,
    supportsGroupRename: true,
    supportsGroupEmoji: false,
    supportsGroupNickname: false,
    supportsGroupLink: false,
    supportsGroupAdmin: true,
    supportsGroupBoard: false,
    supportsGroupLock: false,
    supportsFriendRequest: false,
    supportsLabel: false,
    supportsSeenStatus: true,
    supportsTypingIndicator: true,
    supportsCRMSearch: false,       // finding a person by phone number is only wired to Zalo
    supportsCRMHistory: true,
    supportsCRMPhoneImport: false,
    supportsCRMGroups: true,
    supportsChangeGroupAvatar: true,
    supportsGroupManage: true,
    supportsPendingApproval: false,
    supportsLeaveGroup: true,
    supportsGroupReload: true,
    supportsQuickMessages: true,
    supportsInviteToGroup: true,
    supportsCampaigns: true,
    loginMethods: ['credentials'],
    quickMessageSyncMode: 'local',
  },
  facebook_page: {
    id: 'facebook_page',
    label: 'Facebook Page',
    icon: 'facebook_page',
    color: '#1877F2',
    available: true,
    supportsDM: true,
    supportsGroup: false,            // the inbox of a Page only has customers, one by one
    supportsText: true,
    supportsImage: true,
    supportsVideo: true,
    supportsFile: true,
    supportsAudio: true,
    supportsGif: true,
    supportsSticker: false,          // received stickers are drawn; sending one is not tried yet
    supportsPoll: false,
    supportsReminder: false,
    supportsReply: true,
    supportsReaction: true,
    supportsUnsend: false,           // Facebook gives a Page neither unsend nor edit
    supportsForward: true,           // no native forward: Deplao re-sends the text / files (forwardSend.ts)
    supportsPin: true,               // kept in Deplao only
    supportsEdit: false,
    supportsBusinessCard: false,
    supportsBankCard: false,
    supportsProductCatalog: false,
    supportsTextStyle: false,
    supportsAlias: true,
    supportsMuteSync: false,
    supportsPinConversation: false,  // kept in Deplao only
    supportsCreateGroup: false,
    supportsMutualGroups: false,
    supportsBlock: false,
    supportsReport: false,
    supportsRemoveFriend: false,
    supportsGroupRename: false,
    supportsGroupEmoji: false,
    supportsGroupNickname: false,
    supportsGroupLink: false,
    supportsGroupAdmin: false,
    supportsGroupBoard: false,
    supportsGroupLock: false,
    supportsFriendRequest: false,
    supportsLabel: false,
    supportsSeenStatus: true,
    supportsTypingIndicator: false,
    supportsCRMSearch: false,        // finding a person by phone number is only wired to Zalo
    supportsCRMHistory: true,
    supportsCRMPhoneImport: false,
    supportsCRMGroups: false,
    supportsChangeGroupAvatar: false,
    supportsGroupManage: false,
    supportsPendingApproval: false,
    supportsLeaveGroup: false,
    supportsGroupReload: false,
    supportsQuickMessages: true,
    supportsInviteToGroup: false,
    supportsCampaigns: true,         // only to customers who already wrote to the Page: it cannot start a chat
    loginMethods: ['host_account'],
    quickMessageSyncMode: 'local',
  },
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

export function getCapability(channel: Channel): ChannelCapability {
  return CHANNEL_CONFIG[channel];
}

export function channelSupports(channel: Channel, feature: keyof ChannelCapability): boolean {
  return !!(CHANNEL_CONFIG[channel] as any)[feature];
}

export function getAllChannels(): Channel[] {
  return Object.keys(CHANNEL_CONFIG) as Channel[];
}

/** Channels the user can pick and add right now (config order). */
export function getAvailableChannels(): Channel[] {
  return getAllChannels().filter(ch => CHANNEL_CONFIG[ch].available);
}

/** Display name of a channel from the config, untranslated (use this in AI prompts and data). */
export function getChannelLabelRaw(channel: Channel): string {
  return CHANNEL_CONFIG[channel]?.label ?? String(channel);
}

/** Display name of a channel for the UI. Brand names stay as they are; only 'Zalo cá nhân' is translated. */
const CHANNEL_DISPLAY: Record<Channel, () => string> = {
  zalo: () => tr('Zalo cá nhân'),
  facebook: () => 'Messenger',
  telegram_user: () => 'Telegram',
  telegram_bot: () => 'Telegram Bot',
  whatsapp: () => 'WhatsApp',
  instagram: () => 'Instagram',
  facebook_page: () => 'Facebook Page',
};

export function getChannelLabel(channel: Channel): string {
  const fn = CHANNEL_DISPLAY[channel];
  return fn ? fn() : getChannelLabelRaw(channel);
}

export function getChannelColor(channel: Channel): string {
  return CHANNEL_CONFIG[channel]?.color ?? '#888888';
}

/**
 * A channel this version of Deplao knows. A newer Deplao on the same data folder can add accounts of a channel this one has
 * never heard of (26.12.1 crashed on the WhatsApp / Instagram accounts of 26.12.2). Own keys only: `'toString' in` is true.
 */
export function isKnownChannel(ch: unknown): ch is Channel {
  return typeof ch === 'string' && Object.prototype.hasOwnProperty.call(CHANNEL_CONFIG, ch);
}

/**
 * Normalize the channel string: handles legacy data that only has 'zalo'/'facebook'.
 * Used for workflows, DB records, imported data.
 */
export function normalizeChannel(ch?: string): Channel {
  if (isKnownChannel(ch)) return ch;
  return 'zalo'; // default legacy
}

/**
 * Safely get the channel from an account object.
 * Old accounts may have no channel field → default 'zalo'.
 */
export function resolveAccountChannel(account: { channel?: string }): Channel {
  return normalizeChannel(account.channel);
}
