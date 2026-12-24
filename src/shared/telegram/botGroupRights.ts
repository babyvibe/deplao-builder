/**
 * Rights of a Telegram group as the Bot API names them (snake_case, true = allowed) ↔ Deplao's keys (groupManage.ts).
 * The Bot API ignores a field it does not know and treats a missing one as "not allowed", so a wrong name silently takes the right away:
 * the names below come from core.telegram.org/bots/api (ChatPermissions, ChatAdministratorRights) and every one is sent explicitly.
 * Test: src/__tests__/telegram/telegramBotGroups.test.ts
 */
import type { TelegramPeerType } from '../../models/telegram/telegram';
import {
  TELEGRAM_ADMIN_RIGHT_KEYS, TELEGRAM_PERMISSION_KEYS, telegramAdminRightKeys,
  type TelegramAdminRightKey, type TelegramAdminRights, type TelegramMemberPermissions, type TelegramPermissionKey,
} from './groupManage';

const PERMISSION_FIELDS: Record<TelegramPermissionKey, string> = {
  sendPlain: 'can_send_messages',
  sendPhotos: 'can_send_photos',
  sendVideos: 'can_send_videos',
  sendRoundvideos: 'can_send_video_notes',
  sendAudios: 'can_send_audios',
  sendVoices: 'can_send_voice_notes',
  sendDocs: 'can_send_documents',
  sendStickers: 'can_send_other_messages',
  embedLinks: 'can_add_web_page_previews',
  sendPolls: 'can_send_polls',
  sendReactions: 'can_react_to_messages',
  inviteUsers: 'can_invite_users',
  manageTopics: 'can_manage_topics',
  pinMessages: 'can_pin_messages',
  editRank: 'can_edit_tag',
  changeInfo: 'can_change_info',
};

/** Fields Telegram leaves out when they equal another one. */
const PERMISSION_DEFAULTS: Partial<Record<TelegramPermissionKey, TelegramPermissionKey>> = {
  sendReactions: 'sendPlain', manageTopics: 'pinMessages', editRank: 'pinMessages',
};

const ADMIN_RIGHT_FIELDS: Record<TelegramAdminRightKey, string> = {
  changeInfo: 'can_change_info',
  manageWelcomeMessages: 'can_send_welcome_messages',
  postMessages: 'can_post_messages',
  editMessages: 'can_edit_messages',
  deleteMessages: 'can_delete_messages',
  banUsers: 'can_restrict_members',
  inviteUsers: 'can_invite_users',
  manageTopics: 'can_manage_topics',
  pinMessages: 'can_pin_messages',
  postStories: 'can_post_stories',
  editStories: 'can_edit_stories',
  deleteStories: 'can_delete_stories',
  manageCall: 'can_manage_video_chats',
  manageDirectMessages: 'can_manage_direct_messages',
  manageRanks: 'can_manage_tags',
  anonymous: 'is_anonymous',
  addAdmins: 'can_promote_members',
};

/** Name of a permission / an admin right in the Bot API. The public REST API uses the same names, so integrators learn one set. */
export function telegramPermissionField(key: TelegramPermissionKey): string {
  return PERMISSION_FIELDS[key];
}

export function telegramAdminRightField(key: TelegramAdminRightKey): string {
  return ADMIN_RIGHT_FIELDS[key];
}

/** ChatPermissions / ChatMemberRestricted → permissions. */
export function telegramPermissionsFromBot(raw: any): TelegramMemberPermissions {
  const read = (key: TelegramPermissionKey): boolean => {
    const value = raw?.[PERMISSION_FIELDS[key]];
    const fallback = PERMISSION_DEFAULTS[key];
    return typeof value === 'boolean' ? value : fallback ? read(fallback) : false;
  };
  return Object.fromEntries(TELEGRAM_PERMISSION_KEYS.map(key => [key, read(key)])) as TelegramMemberPermissions;
}

/** Permissions → ChatPermissions (send it with use_independent_chat_permissions: true). */
export function telegramPermissionsToBot(permissions: TelegramMemberPermissions): Record<string, boolean> {
  return Object.fromEntries(TELEGRAM_PERMISSION_KEYS.map(key => [PERMISSION_FIELDS[key], !!permissions[key]]));
}

/** ChatMemberAdministrator → rights. */
export function telegramAdminRightsFromBot(member: any): TelegramAdminRights {
  return Object.fromEntries(TELEGRAM_ADMIN_RIGHT_KEYS.map(key => [key, member?.[ADMIN_RIGHT_FIELDS[key]] === true])) as TelegramAdminRights;
}

/**
 * Rights → fields of promoteChatMember. null = no longer an admin (every field false, also the ones Telegram would default to true).
 * An admin with every switch off stays an admin through can_manage_chat.
 */
export function telegramAdminRightsToBot(rights: TelegramAdminRights | null, peerType: TelegramPeerType | string): Record<string, boolean> {
  const fields = telegramAdminRightKeys(peerType).map(key => [ADMIN_RIGHT_FIELDS[key], !!rights?.[key]] as const);
  return { ...Object.fromEntries(fields), can_manage_chat: !!rights };
}

/** `canSendMessages` / `isAnonymous` → `can_send_messages` / `is_anonymous`; names already in the Bot API form stay as they are. */
export function botApiFlags(flags: Record<string, unknown> | null | undefined): Record<string, boolean> {
  return Object.fromEntries(Object.entries(flags || {})
    .filter(([, value]) => typeof value === 'boolean')
    .map(([name, value]) => [name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`), value as boolean]));
}
