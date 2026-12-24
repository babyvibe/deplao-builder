/**
 * Groups and channels of a Telegram bot account, through the Bot API. Same functions and same answers as the personal account
 * (TelegramUserListener + channels/manage), so one settings screen serves both.
 *
 * The Bot API knows less: it lists only the admins, and has nothing for slow mode, reactions, topics, removed people or the action log.
 * It makes and revokes invite links and answers join requests, but lists neither. telegramManageAccess hides those rows (`facts.bot`).
 * Test: src/__tests__/telegram/telegramBotGroups.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import type { TelegramPeerType } from '../../../models/telegram/telegram';
import Logger from '../../../utils/Logger';
import { tr } from '../../../shared/i18n';
import { encodedLocalMediaUrl } from '../../../shared/media/localMediaUrl';
import {
  telegramAdminRightsFromBot, telegramAdminRightsToBot, telegramPermissionsFromBot, telegramPermissionsToBot,
} from '../../../shared/telegram/botGroupRights';
import {
  allTelegramPermissions, applyTelegramPermissionChange, defaultTelegramAdminRights, grantableTelegramAdminRights, isTelegramSupergroup,
  TELEGRAM_ADMIN_RIGHT_KEYS, TELEGRAM_PERMISSION_KEYS, telegramRankError, telegramRestrictUntilError,
  type TelegramAdminEntry, type TelegramAdminRights, type TelegramGroupPerson, type TelegramInviteDraft, type TelegramInviteLink,
  type TelegramManageFacts,
  type TelegramMemberPermissions, type TelegramMemberStatus, type TelegramReactionSetting, type TelegramSettingChange,
} from '../../../shared/telegram/groupManage';
import type { TelegramChatSettings } from '../../../shared/telegram/telegramQuickModel';
import DatabaseService from '../../database/DatabaseService';
import EventBroadcaster from '../../event/EventBroadcaster';
import FileStorageService from '../../file/FileStorageService';
import { writeMediaFile } from '../../file/writeMediaFile';
import { cleanTelegramInviteDraft } from '../channels/manage/groupLinks';
import { TelegramManageError, type TelegramManageResult } from '../channels/manage/manageContext';
import { callBotMethod, downloadBotFile, setChatPhoto, TelegramBotCallError } from './TelegramBotChannelService';
import {
  botGroupUser, botMemberPicture, markBotGroupMemberLeft, saveBotGroupAdmins, type BotGroupAdmin,
} from './telegramBotMembers';

const TITLE_MAX = 128;
const ABOUT_MAX = 255;

// ─── Errors ───────────────────────────────────────────────────────────────────

const GONE = 'BOT_NOT_IN_CHAT';
const NOT_PARTICIPANT = 'NOT_PARTICIPANT';

/** Telegram's description → a sentence; the first match wins. */
const KNOWN_ERRORS: Array<{ test: RegExp; text: () => string; code?: string }> = [
  { test: /bot was kicked|bot is not a member|group chat was deleted|CHANNEL_PRIVATE/i, text: () => tr('Bot không còn ở trong nhóm này'), code: GONE },
  { test: /upgraded to a supergroup/i, text: () => tr('Nhóm đã được nâng cấp lên siêu nhóm. Mở hội thoại mới của nhóm rồi thử lại.') },
  { test: /chat not found/i, text: () => tr('Bot không tìm thấy nhóm này trên Telegram') },
  { test: /message to pin not found/i, text: () => tr('Tin nhắn này không còn trên Telegram') },
  { test: /chat owner|chat creator|USER_CREATOR/i, text: () => tr('Thao tác này không dùng được với chủ nhóm / kênh') },
  { test: /is an administrator|USER_ADMIN_INVALID/i, text: () => tr('Người này là quản trị viên. Gỡ quyền quản trị trước rồi thử lại') },
  { test: /EMOJI_NOT_ALLOWED/i, text: () => tr('Telegram không nhận emoji ở đây') },
  { test: /RANK_INVALID|TAG_INVALID|custom title/i, text: () => tr('Chức danh không hợp lệ') },
  { test: /ADMINS_TOO_MUCH/i, text: () => tr('Đã đủ số quản trị viên Telegram cho phép') },
  { test: /for supergroup/i, text: () => tr('Cần nâng cấp nhóm lên siêu nhóm trước'), code: 'BASIC_GROUP' },
  {
    test: /not enough rights|administrator rights|CHAT_ADMIN_REQUIRED|RIGHT_FORBIDDEN|have no rights/i,
    text: () => tr('Bot chưa có quyền này trong nhóm. Cấp quyền quản trị cho bot trong Telegram rồi thử lại.'),
  },
  {
    test: /USER_NOT_PARTICIPANT|PARTICIPANT_ID_INVALID|USER_ID_INVALID|(?:member|user) not found|invalid user_id/i,
    text: () => tr('Không tìm thấy người này trong nhóm / kênh'), code: NOT_PARTICIPANT,
  },
  { test: /INVITE_HASH|INVITE_SLUG|INVITE_REVOKED/, text: () => tr('Link này đã thu hồi hoặc không phải do bot tạo') },
  { test: /PHOTO|IMAGE_PROCESS|file is too big|wrong file/i, text: () => tr('Telegram không nhận ảnh này. Thử ảnh khác (JPG hoặc PNG).') },
  { test: /ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|timeout of|socket hang up/, text: () => tr('Không kết nối được tới Telegram. Kiểm tra mạng rồi thử lại.') },
];

function explain(raw: string, status = 0, retryAfter = 0): { error: string; code?: string } {
  if (status === 401 || status === 404) return { error: tr('Token của bot không còn dùng được. Kết nối lại bot bằng token mới.') };
  if (status === 429) return { error: tr('Telegram đang giới hạn, thử lại sau {{seconds}} giây', { seconds: retryAfter || 30 }) };
  const known = KNOWN_ERRORS.find(item => item.test.test(raw));
  if (known) return { error: known.text(), code: known.code };
  if (raw) return { error: raw.replace(/^(?:Bad Request|Forbidden): /, '') };
  return { error: status ? tr('Telegram báo lỗi {{status}}', { status }) : tr('Không kết nối được tới Telegram. Kiểm tra mạng rồi thử lại.') };
}

function explainError(err: any): { error: string; code?: string } {
  if (err instanceof TelegramManageError) return { error: err.message, code: err.code };
  if (err instanceof TelegramBotCallError) return explain(err.message, err.status, err.retryAfter);
  return { error: String(err?.message || err) };
}

/** Runs one action; every error comes back as a sentence. */
async function run<T extends object>(accountId: string, chatId: string, name: string, task: () => Promise<T>): Promise<TelegramManageResult<T>> {
  try {
    return { success: true, ...(await task()) };
  } catch (err: any) {
    const { error, code } = explainError(err);
    Logger.warn(`[BotGroups] ${accountId}: ${name} ${chatId}: ${err?.message || error}`);
    return { success: false, error, ...(code ? { code } : {}) } as TelegramManageResult<T>;
  }
}

/** A change that is already in place counts as done. */
async function change(accountId: string, method: string, payload: Record<string, unknown>): Promise<any> {
  try {
    return await callBotMethod(accountId, method, payload);
  } catch (err: any) {
    if (/not modified|NOT_MODIFIED/.test(String(err?.message || ''))) return true;
    throw err;
  }
}

// ─── Reading ──────────────────────────────────────────────────────────────────

const userRef = (userId: string) => Number(userId);

function botPeerType(chat: any): TelegramPeerType | null {
  if (chat?.type === 'group') return 'basic_group';
  if (chat?.type === 'supergroup') return chat.is_forum ? 'forum' : 'supergroup';
  return chat?.type === 'channel' ? 'channel' : null;
}

async function openChat(accountId: string, chatId: string): Promise<{ chat: any; peerType: TelegramPeerType }> {
  const chat = await callBotMethod(accountId, 'getChat', { chat_id: chatId });
  const peerType = botPeerType(chat);
  if (!peerType) throw new TelegramManageError(tr('Đây không phải nhóm / kênh'));
  return { chat, peerType };
}

const readMember = (accountId: string, chatId: string, userId: string): Promise<any> =>
  callBotMethod(accountId, 'getChatMember', { chat_id: chatId, user_id: userRef(userId) });

const readCount = (accountId: string, chatId: string): Promise<number> =>
  callBotMethod(accountId, 'getChatMemberCount', { chat_id: chatId }).then(count => Number(count) || 0);

/** Other bots are admins too: Telegram leaves them out unless asked. */
const readAdmins = (accountId: string, chatId: string): Promise<any[]> =>
  callBotMethod(accountId, 'getChatAdministrators', { chat_id: chatId, return_bots: true }).then(list => (Array.isArray(list) ? list : []));

/** The bot's own place in the chat, in the shape the shared rules use. */
function ownRights(me: any): { creator: boolean; adminRights: TelegramAdminRights | null } {
  return { creator: me?.status === 'creator', adminRights: me?.status === 'administrator' ? telegramAdminRightsFromBot(me) : null };
}

function person(accountId: string, chatId: string, user: any): TelegramGroupPerson {
  const { id, name, username } = botGroupUser(user);
  return { id, name, username, avatar: botMemberPicture(accountId, chatId, id), isBot: !!user?.is_bot, isSelf: id === accountId };
}

function adminEntry(accountId: string, chatId: string, member: any): TelegramAdminEntry {
  const creator = member?.status === 'creator';
  const someone = person(accountId, chatId, member?.user);
  return {
    ...someone,
    creator,
    rights: creator
      ? Object.fromEntries(TELEGRAM_ADMIN_RIGHT_KEYS.map(key => [key, key === 'anonymous' ? !!member.is_anonymous : true])) as TelegramAdminRights
      : telegramAdminRightsFromBot(member),
    rank: String(member?.custom_title || '').trim(),
    promotedBy: '',
    canEdit: !creator && !someone.isSelf && member?.can_be_edited === true,
  };
}

function savedAdmins(admins: any[]): BotGroupAdmin[] {
  return admins.map(member => ({
    ...botGroupUser(member?.user), role: member?.status === 'creator' ? 1 as const : 2 as const, rank: String(member?.custom_title || '').trim(),
  })).filter(admin => !!admin.id);
}

// ── Conversation row ──

interface GroupRow { display_name: string; avatar_url: string; telegram_peer_type: string; telegram_members_count: number }

function savedGroup(accountId: string, chatId: string): GroupRow | null {
  return DatabaseService.getInstance()?.queryOne<GroupRow>(
    `SELECT display_name, avatar_url, telegram_peer_type, telegram_members_count FROM contacts
     WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_bot'`, [accountId, chatId],
  ) || null;
}

/** Writes what is known about the group to its conversation; what is missing stays as saved (a picture of '' = the group has none). */
function saveGroup(accountId: string, chatId: string, values: { title?: string; avatarUrl?: string; peerType?: string; count?: number }): void {
  try {
    DatabaseService.getInstance().run(
      `UPDATE contacts SET contact_type = 'group',
         display_name = CASE WHEN ? != '' THEN ? ELSE display_name END,
         avatar_url = CASE WHEN ? THEN ? ELSE avatar_url END,
         telegram_peer_type = CASE WHEN ? != '' THEN ? ELSE telegram_peer_type END,
         telegram_members_count = CASE WHEN ? > 0 THEN ? ELSE telegram_members_count END
       WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_bot'`,
      [
        values.title || '', values.title || '', values.avatarUrl === undefined ? 0 : 1, values.avatarUrl || '', values.peerType || '', values.peerType || '',
        values.count || 0, values.count || 0, accountId, chatId,
      ],
    );
  } catch (err: any) {
    Logger.warn(`[BotGroups] ${accountId}: conversation not updated: ${err?.message}`);
  }
}

/** '' = the group has no photo. `?v=` of a stored picture = Telegram's id of the photo: an unchanged one is not downloaded again. */
async function groupPicture(accountId: string, chatId: string, chat: any): Promise<string> {
  const photo = chat?.photo;
  if (!photo?.small_file_id) return '';
  const stored = savedGroup(accountId, chatId)?.avatar_url || '';
  const version = encodeURIComponent(String(photo.small_file_unique_id || ''));
  if (version && stored.endsWith(`?v=${version}`)) return stored;
  try {
    const bytes = await downloadBotFile(accountId, photo.small_file_id);
    if (!bytes.length) return stored;
    const folder = path.join(FileStorageService.getBaseDir(), '_avatars', 'telegram');
    await fs.promises.mkdir(folder, { recursive: true });
    const filePath = path.join(folder, `telegram_bot_group_${accountId}_${chatId}.jpg`);
    await writeMediaFile(filePath, bytes);
    return `${encodedLocalMediaUrl(filePath)}?v=${version}`;
  } catch (err: any) {
    Logger.warn(`[BotGroups] ${accountId}: picture of ${chatId} not loaded: ${explainError(err).error}`);
    return stored;
  }
}

/** The photo the group has on Telegram now shows in the conversation list at once: changed from here, or by somebody in the group. */
export async function refreshGroupPicture(accountId: string, chatId: string): Promise<void> {
  try {
    const { chat } = await openChat(accountId, chatId);
    const avatarUrl = await groupPicture(accountId, chatId, chat);
    if (avatarUrl === (savedGroup(accountId, chatId)?.avatar_url || '')) return;
    saveGroup(accountId, chatId, { avatarUrl });
    EventBroadcaster.emit('db:unreadChanged', { zaloId: accountId, source: 'bot_avatar_group' });
  } catch (err: any) {
    Logger.warn(`[BotGroups] ${accountId}: picture of ${chatId} not refreshed: ${explainError(err).error}`);
  }
}

function sendState(me: any, peerType: TelegramPeerType): { canSend: boolean; sendReason: string } {
  if (me?.status === 'administrator' || me?.status === 'creator') {
    const allowed = peerType !== 'channel' || me.status === 'creator' || me.can_post_messages === true;
    return { canSend: allowed, sendReason: allowed ? '' : tr('Bot chưa có quyền đăng bài trong kênh này') };
  }
  if (me?.status === 'restricted' && me.can_send_messages === false) {
    return { canSend: false, sendReason: tr('Bot đang bị hạn chế gửi tin nhắn trong nhóm này') };
  }
  return { canSend: true, sendReason: '' };
}

/** What the chat header and the info panel show. A bot that was removed still answers, with the reason it cannot write. */
export async function getGroupInfo(accountId: string, chatId: string): Promise<TelegramManageResult<{ info: any }>> {
  const result = await run(accountId, chatId, 'getGroupInfo', async () => {
    const { chat, peerType } = await openChat(accountId, chatId);
    const [me, count, avatarUrl] = await Promise.all([
      readMember(accountId, chatId, accountId).catch(() => null),
      readCount(accountId, chatId).catch(() => 0),
      groupPicture(accountId, chatId, chat),
    ]);
    const title = String(chat.title || '');
    saveGroup(accountId, chatId, { title, avatarUrl, peerType, count });
    const mine = ownRights(me);
    return {
      info: {
        entity: { id: chatId, title, username: String(chat.username || '') },
        peerType, avatarUrl, memberCount: count, onlineCount: 0,
        full: { about: String(chat.description || ''), participantsCount: count },
        ...sendState(me, peerType),
        canManageTopics: mine.creator || !!mine.adminRights?.manageTopics,
        membershipState: 'member', joinAction: 'none',
      },
    };
  });
  if (result.success || result.code !== GONE) return result;
  const saved = savedGroup(accountId, chatId);
  return {
    success: true,
    info: {
      entity: { id: chatId, title: saved?.display_name || chatId, username: '' },
      peerType: saved?.telegram_peer_type || 'supergroup', avatarUrl: saved?.avatar_url || '',
      memberCount: Number(saved?.telegram_members_count || 0), onlineCount: 0,
      canSend: false, sendReason: result.error, canManageTopics: false, membershipState: 'forbidden', joinAction: 'none',
    },
  };
}

/** The admins (all the Bot API lists); everyone else in page_group_member comes from what the bot sees (telegramBotMembers). */
export function getGroupMembers(accountId: string, chatId: string): Promise<TelegramManageResult<{ members: any[] }>> {
  return run(accountId, chatId, 'getGroupMembers', async () => {
    const admins = await readAdmins(accountId, chatId);
    saveBotGroupAdmins(accountId, chatId, savedAdmins(admins));
    return {
      members: admins.map(member => ({
        id: String(member?.user?.id ?? ''),
        firstName: String(member?.user?.first_name || ''),
        lastName: String(member?.user?.last_name || ''),
        username: String(member?.user?.username || ''),
        isBot: !!member?.user?.is_bot,
        avatar: botMemberPicture(accountId, chatId, String(member?.user?.id ?? '')),
        role: member?.status === 'creator' ? 1 : 2,
        status: '', statusText: '',
      })).filter(member => !!member.id),
    };
  });
}

/** ChatFullInfo.available_reactions: missing = every emoji, empty = none. */
function reactionSetting(chat: any): TelegramReactionSetting {
  const list: any[] | null = Array.isArray(chat?.available_reactions) ? chat.available_reactions : null;
  const emoticons = (list || []).filter(item => item?.type === 'emoji').map(item => String(item.emoji));
  const customIds = (list || []).filter(item => item?.type === 'custom_emoji').map(item => String(item.custom_emoji_id));
  return { mode: !list ? 'official' : list.length ? 'some' : 'none', emoticons, customIds, limit: Number(chat?.max_reaction_count) || 0 };
}

async function readSettings(accountId: string, chatId: string): Promise<TelegramChatSettings> {
  const { chat, peerType } = await openChat(accountId, chatId);
  const [me, membersCount, admins] = await Promise.all([
    readMember(accountId, chatId, accountId),
    readCount(accountId, chatId).catch(() => 0),
    readAdmins(accountId, chatId).catch(() => null),
  ]);
  if (admins?.length) saveBotGroupAdmins(accountId, chatId, savedAdmins(admins));
  const { creator, adminRights } = ownRights(me);
  const username = String(chat.username || chat.active_usernames?.[0] || '');
  const linkedId = chat.linked_chat_id != null ? String(chat.linked_chat_id) : '';
  const own = me?.status === 'restricted' ? telegramPermissionsFromBot(me) : null;
  const facts: TelegramManageFacts = {
    bot: true,
    peerType, creator, adminRights,
    permissions: peerType === 'channel' || !chat.permissions ? null : telegramPermissionsFromBot(chat.permissions),
    ...(own ? { ownBans: TELEGRAM_PERMISSION_KEYS.filter(key => !own[key]) } : {}),
    isPublic: !!username,
    linked: !!linkedId,
    hasLocation: !!chat.location,
    membersCount,
    canSetUsername: false,
    canDelete: false,
    topicsOn: peerType === 'forum',
    antiSpamOn: !!chat.has_aggressive_anti_spam_enabled,
    membersHiddenOn: !!chat.has_hidden_members,
  };
  const reactions = reactionSetting(chat);
  return {
    peerType,
    title: String(chat.title || ''),
    about: String(chat.description || ''),
    username,
    inviteLink: String(chat.invite_link || ''),
    membersCount,
    isCreator: creator,
    isAdmin: creator || !!adminRights,
    canChangeInfo: creator || !!adminRights?.changeInfo,
    canInviteUsers: creator || !!adminRights?.inviteUsers,
    canSetUsername: false,
    canDelete: false,
    signatures: false,
    linkedChat: linkedId ? { id: linkedId, title: '' } : null,
    ttlPeriod: Number(chat.message_auto_delete_time) || 0,
    joinRequest: !!chat.join_by_request,
    manage: {
      facts,
      slowMode: Number(chat.slow_mode_delay) || 0,
      protectedContent: !!chat.has_protected_content,
      // Telegram names this field for admins only, and leaves it out when new members do not see older messages
      historyHidden: isTelegramSupergroup(peerType) && (creator || !!adminRights) && !chat.has_visible_history,
      joinToSend: !!chat.join_to_send_messages,
      joinRequest: !!chat.join_by_request,
      reactions,
      topicTabs: false,
      antiSpam: !!facts.antiSpamOn,
      membersHidden: !!facts.membersHiddenOn,
      signatureProfiles: false,
      autoTranslation: false,
      adminsCount: admins?.length || 0,
      restrictedCount: 0,
      removedCount: 0,
      requestsPending: 0,
    },
  };
}

export function getChatSettings(accountId: string, chatId: string): Promise<TelegramManageResult<{ settings: TelegramChatSettings }>> {
  return run(accountId, chatId, 'getChatSettings', async () => ({ settings: await readSettings(accountId, chatId) }));
}

/** Admins with their rights and titles; also refreshes the titles shown next to names in the chat. */
export function getGroupAdminDetails(accountId: string, chatId: string): Promise<TelegramManageResult<{ admins: TelegramAdminEntry[] }>> {
  return run(accountId, chatId, 'getGroupAdminDetails', async () => {
    const members = await readAdmins(accountId, chatId);
    saveBotGroupAdmins(accountId, chatId, savedAdmins(members));
    return { admins: members.map(member => adminEntry(accountId, chatId, member)).sort((a, b) => Number(b.creator) - Number(a.creator)) };
  });
}

/** What one person is in the chat right now: admin (rights), restricted, removed, member or gone. */
export function getGroupMemberStatus(accountId: string, chatId: string, userId: string): Promise<TelegramManageResult<{ status: TelegramMemberStatus }>> {
  return run(accountId, chatId, 'getGroupMemberStatus', async (): Promise<{ status: TelegramMemberStatus }> => {
    let member: any;
    try {
      member = await readMember(accountId, chatId, userId);
    } catch (err: any) {
      if (explainError(err).code !== NOT_PARTICIPANT) throw err;
      return { status: { kind: 'left', person: person(accountId, chatId, { id: userId }) } };
    }
    const kind = String(member?.status || '');
    if (kind === 'creator' || kind === 'administrator') {
      return { status: { kind: kind === 'creator' ? 'creator' : 'admin', admin: adminEntry(accountId, chatId, member) } };
    }
    const someone = person(accountId, chatId, member?.user);
    if (kind === 'restricted' || kind === 'kicked') {
      const removed = kind === 'kicked';
      return {
        status: {
          kind: removed ? 'removed' : 'restricted',
          restricted: {
            ...someone, removed, left: removed || member.is_member === false,
            permissions: removed ? allTelegramPermissions(false) : telegramPermissionsFromBot(member),
            untilDate: Number(member.until_date) || 0, date: 0, by: '',
          },
        },
      };
    }
    if (kind === 'left') return { status: { kind: 'left', person: someone } };
    return { status: { kind: 'member', person: someone, rank: String(member?.tag || '').trim() } };
  });
}

// ─── Name, description, picture, link ─────────────────────────────────────────

export function editChatTitle(accountId: string, chatId: string, title: string): Promise<TelegramManageResult<object>> {
  return run(accountId, chatId, 'editChatTitle', async () => {
    const name = String(title || '').trim();
    if (!name) throw new TelegramManageError(tr('Nhập tên nhóm'));
    if (Array.from(name).length > TITLE_MAX) throw new TelegramManageError(tr('Tối đa {{max}} ký tự', { max: TITLE_MAX }));
    await change(accountId, 'setChatTitle', { chat_id: chatId, title: name });
    saveGroup(accountId, chatId, { title: name });
    return {};
  });
}

export function editChatAbout(accountId: string, chatId: string, about: string): Promise<TelegramManageResult<object>> {
  return run(accountId, chatId, 'editChatAbout', async () => {
    const text = String(about || '').trim();
    if (Array.from(text).length > ABOUT_MAX) throw new TelegramManageError(tr('Mô tả tối đa 255 ký tự'));
    await change(accountId, 'setChatDescription', { chat_id: chatId, description: text });
    return {};
  });
}

export function editChatPhoto(accountId: string, chatId: string, photoPath: string): Promise<TelegramManageResult<object>> {
  return run(accountId, chatId, 'editChatPhoto', async () => {
    const sent = await setChatPhoto(accountId, chatId, photoPath);
    if (!sent.success) {
      const { error, code } = explain(String(sent.error || ''), sent.error ? 400 : 0);
      throw new TelegramManageError(error, code);
    }
    await refreshGroupPicture(accountId, chatId);
    return {};
  });
}

/** The bot's own main link. Reading it never replaces it: exportChatInviteLink (which does) only runs when there is no link yet. */
export function exportChatInvite(accountId: string, chatId: string): Promise<TelegramManageResult<{ link: string }>> {
  return run(accountId, chatId, 'exportChatInvite', async () => {
    const { chat } = await openChat(accountId, chatId);
    const link = String(chat.invite_link || '')
      || (chat.username ? `https://t.me/${chat.username}` : '')
      || String(await callBotMethod(accountId, 'exportChatInviteLink', { chat_id: chatId }) || '');
    if (!link) throw new TelegramManageError(tr('Không lấy được link mời. Bot cần quyền mời thành viên.'));
    return { link };
  });
}

/** Makes a new main link; the bot's old one stops working. */
export function revokeInviteLink(accountId: string, chatId: string): Promise<TelegramManageResult<{ link: string }>> {
  return run(accountId, chatId, 'revokeInviteLink', async () => {
    const link = String(await callBotMethod(accountId, 'exportChatInviteLink', { chat_id: chatId }) || '');
    if (!link) throw new TelegramManageError(tr('Telegram không trả về link mới'));
    return { link };
  });
}

/** ChatInviteLink. Telegram does not tell a bot when a link was made or how many people used it: `date` and `usage` stay 0. */
function botInviteLink(invite: any): TelegramInviteLink {
  const creator = botGroupUser(invite?.creator);
  return {
    link: String(invite?.invite_link || ''),
    title: String(invite?.name || ''),
    adminId: creator.id,
    adminName: creator.name,
    date: 0,
    expireDate: Number(invite?.expire_date) || 0,
    usageLimit: Number(invite?.member_limit) || 0,
    usage: 0,
    requested: Number(invite?.pending_join_request_count) || 0,
    requestNeeded: !!invite?.creates_join_request,
    revoked: !!invite?.is_revoked,
    permanent: !!invite?.is_primary,
  };
}

/** An additional link with its own name, end and limit. A bot cannot list its links: whoever asked for this one has to keep it. */
export function createInviteLink(
  accountId: string,
  chatId: string,
  draft: Partial<TelegramInviteDraft>,
): Promise<TelegramManageResult<{ link: TelegramInviteLink }>> {
  return run(accountId, chatId, 'createInviteLink', async () => {
    const clean = cleanTelegramInviteDraft(draft);
    const link = botInviteLink(await callBotMethod(accountId, 'createChatInviteLink', {
      chat_id: chatId,
      ...(clean.title ? { name: clean.title } : {}),
      ...(clean.expireDate ? { expire_date: clean.expireDate } : {}),
      // Telegram refuses a limit on a link that asks for approval
      ...(clean.requestNeeded ? { creates_join_request: true } : clean.usageLimit ? { member_limit: clean.usageLimit } : {}),
    }));
    if (!link.link) throw new TelegramManageError(tr('Telegram không trả về link mới'));
    return { link };
  });
}

/** Stops a link the bot made. Telegram replaces a revoked main link at once (`replacement`). */
export function stopInviteLink(
  accountId: string,
  chatId: string,
  link: string,
): Promise<TelegramManageResult<{ link: TelegramInviteLink; replacement: TelegramInviteLink | null }>> {
  return run(accountId, chatId, 'stopInviteLink', async () => {
    const revoked = botInviteLink(await callBotMethod(accountId, 'revokeChatInviteLink', { chat_id: chatId, invite_link: String(link || '') }));
    const main = revoked.permanent ? String((await openChat(accountId, chatId)).chat.invite_link || '') : '';
    return { link: revoked, replacement: main ? { ...revoked, link: main, revoked: false } : null };
  });
}

// ─── Settings ─────────────────────────────────────────────────────────────────

/** The Bot API changes one group setting: what members may do. */
export function updateChatSetting(accountId: string, chatId: string, setting: TelegramSettingChange): Promise<TelegramManageResult<{ settings?: TelegramChatSettings }>> {
  return run(accountId, chatId, 'updateChatSetting', async () => {
    if (setting?.setting !== 'permissions') throw new TelegramManageError(tr('Telegram không cho bot đổi cài đặt này. Đổi trong ứng dụng Telegram.'));
    const { chat, peerType } = await openChat(accountId, chatId);
    if (peerType === 'channel') throw new TelegramManageError(tr('Kênh không có quyền thành viên'));
    if (!chat.permissions) throw new TelegramManageError(tr('Telegram không trả về cài đặt của nhóm, thử lại sau'));
    const next = applyTelegramPermissionChange(telegramPermissionsFromBot(chat.permissions), setting.permissions || {});
    await change(accountId, 'setChatPermissions', {
      chat_id: chatId, permissions: telegramPermissionsToBot(next), use_independent_chat_permissions: true,
    });
    const settings = await readSettings(accountId, chatId).catch(() => null);
    return settings ? { settings } : {};
  });
}

// ─── Admins ───────────────────────────────────────────────────────────────────

/**
 * Makes someone an admin with exactly these rights, or changes them; `null` = no longer an admin. Rights the bot does not have are left
 * out (Telegram refuses them). `rank` missing = keep the current title.
 */
export function setAdminRights(
  accountId: string,
  chatId: string,
  userId: string,
  rights: Partial<TelegramAdminRights> | 'default' | null,
  rank?: string,
): Promise<TelegramManageResult<object>> {
  return run(accountId, chatId, 'setAdminRights', async () => {
    const title = rank === undefined ? undefined : String(rank).trim();
    const problem = title ? telegramRankError(title) : '';
    if (problem) throw new TelegramManageError(problem);
    const { peerType } = await openChat(accountId, chatId);
    if (peerType === 'basic_group') throw new TelegramManageError(tr('Bot chỉ đặt được quản trị viên trong siêu nhóm và kênh'), 'BASIC_GROUP');
    let granted: TelegramAdminRights | null = null;
    if (rights) {
      const mine = ownRights(await readMember(accountId, chatId, accountId));
      granted = grantableTelegramAdminRights(rights === 'default' ? defaultTelegramAdminRights(peerType) : rights, peerType, mine);
    }
    await change(accountId, 'promoteChatMember', { chat_id: chatId, user_id: userRef(userId), ...telegramAdminRightsToBot(granted, peerType) });
    if (granted && title !== undefined && peerType !== 'channel') {
      try {
        await change(accountId, 'setChatAdministratorCustomTitle', { chat_id: chatId, user_id: userRef(userId), custom_title: title });
      } catch (err: any) {
        throw new TelegramManageError(tr('Đã lưu quyền nhưng chưa đổi được chức danh: {{error}}', { error: explainError(err).error }));
      }
    }
    return {};
  });
}

/** Tag of a member, or the title of an admin the bot made. */
export function setMemberRank(accountId: string, chatId: string, userId: string, rank: string): Promise<TelegramManageResult<object>> {
  return run(accountId, chatId, 'setMemberRank', async () => {
    const text = String(rank || '').trim();
    const problem = telegramRankError(text);
    if (problem) throw new TelegramManageError(problem);
    const member = await readMember(accountId, chatId, userId);
    const target = { chat_id: chatId, user_id: userRef(userId) };
    if (member?.status === 'administrator' || member?.status === 'creator') {
      await change(accountId, 'setChatAdministratorCustomTitle', { ...target, custom_title: text });
    } else await change(accountId, 'setChatMemberTag', { ...target, tag: text });
    return {};
  });
}

// ─── Restricting, removing, letting back in ───────────────────────────────────

/** Limits what one member may do, or lifts the limits (`permissions` null). Supergroups only. */
export function restrictMember(
  accountId: string,
  chatId: string,
  userId: string,
  input: { permissions?: Partial<TelegramMemberPermissions> | null; untilDate?: number },
): Promise<TelegramManageResult<object>> {
  return run(accountId, chatId, 'restrictMember', async () => {
    const untilDate = Math.floor(Number(input?.untilDate) || 0);
    const problem = telegramRestrictUntilError(untilDate, Math.floor(Date.now() / 1000));
    if (problem) throw new TelegramManageError(problem);
    const { peerType } = await openChat(accountId, chatId);
    if (peerType === 'channel') throw new TelegramManageError(tr('Kênh không hạn chế từng người được'));
    if (peerType === 'basic_group') throw new TelegramManageError(tr('Cần nâng cấp nhóm lên siêu nhóm trước'), 'BASIC_GROUP');
    const permissions = applyTelegramPermissionChange(allTelegramPermissions(true), input?.permissions || {});
    const limited = TELEGRAM_PERMISSION_KEYS.some(key => !permissions[key]);
    await change(accountId, 'restrictChatMember', {
      chat_id: chatId, user_id: userRef(userId), permissions: telegramPermissionsToBot(permissions), use_independent_chat_permissions: true,
      ...(limited && untilDate ? { until_date: untilDate } : {}),
    });
    return {};
  });
}

/**
 * Takes a person out of the group. They stay banned until someone unblocks them; `allowReturn` = they may join again with a link
 * (unbanChatMember does exactly that for someone who is inside). A basic group never bans.
 */
export function deleteChatUser(
  accountId: string,
  chatId: string,
  userId: string,
  options: { allowReturn?: boolean } = {},
): Promise<TelegramManageResult<object>> {
  return run(accountId, chatId, 'deleteChatUser', async () => {
    const target = { chat_id: chatId, user_id: userRef(userId) };
    const { peerType } = await openChat(accountId, chatId);
    try {
      await change(accountId, options.allowReturn && peerType !== 'basic_group' ? 'unbanChatMember' : 'banChatMember', target);
    } catch (err: any) {
      if (explainError(err).code === NOT_PARTICIPANT) markBotGroupMemberLeft(accountId, chatId, userId);
      throw err;
    }
    markBotGroupMemberLeft(accountId, chatId, userId);
    return {};
  });
}

/** Lets a removed person come back. A bot cannot add people itself. */
export function unblockGroupMember(accountId: string, chatId: string, userId: string, addBack = false): Promise<TelegramManageResult<{ added: boolean; addError: string }>> {
  return run(accountId, chatId, 'unblockGroupMember', async () => {
    await change(accountId, 'unbanChatMember', { chat_id: chatId, user_id: userRef(userId), only_if_banned: true });
    return { added: false, addError: addBack ? tr('Bot không thêm người vào nhóm được. Gửi link tham gia cho họ.') : '' };
  });
}

/**
 * Lets people in or turns them away. A bot cannot list the requests: the ids come from the ones Telegram reported to it (workflow
 * trigger "join request"). A request that is gone counts as handled, like the personal account (channels/manage/groupLinks).
 */
export function reviewJoinRequests(
  accountId: string,
  chatId: string,
  options: { userIds: string[]; approve: boolean },
): Promise<TelegramManageResult<{ done: string[]; failed: Array<{ userId: string; error: string }> }>> {
  return run(accountId, chatId, 'reviewJoinRequests', async () => {
    const done: string[] = [];
    const failed: Array<{ userId: string; error: string }> = [];
    for (const userId of Array.from(new Set((options.userIds || []).map(String).filter(Boolean)))) {
      try {
        await callBotMethod(accountId, options.approve ? 'approveChatJoinRequest' : 'declineChatJoinRequest', { chat_id: chatId, user_id: userRef(userId) });
        done.push(userId);
      } catch (err: any) {
        if (/HIDE_REQUESTER_MISSING|USER_ALREADY_PARTICIPANT/.test(String(err?.message || ''))) done.push(userId);
        else failed.push({ userId, error: explainError(err).error });
      }
    }
    if (!done.length && failed.length) throw new TelegramManageError(failed[0].error);
    return { done, failed };
  });
}

export function leaveChat(accountId: string, chatId: string): Promise<TelegramManageResult<object>> {
  return run(accountId, chatId, 'leaveChat', async () => {
    await callBotMethod(accountId, 'leaveChat', { chat_id: chatId });
    return {};
  });
}

// ─── Pinned messages ──────────────────────────────────────────────────────────

/** Any chat of the bot, 1:1 included. In a group the bot needs the pin right. */
export function pinMessage(accountId: string, chatId: string, messageId: string): Promise<TelegramManageResult<object>> {
  return run(accountId, chatId, 'pinMessage', async () => {
    await change(accountId, 'pinChatMessage', { chat_id: chatId, message_id: Number(messageId) });
    return {};
  });
}

/** Without `messageId`: the newest pin. A message Telegram no longer has is not pinned there either. */
export function unpinMessage(accountId: string, chatId: string, messageId?: string): Promise<TelegramManageResult<object>> {
  return run(accountId, chatId, 'unpinMessage', async () => {
    try {
      await change(accountId, 'unpinChatMessage', { chat_id: chatId, ...(messageId ? { message_id: Number(messageId) } : {}) });
    } catch (err: any) {
      if (!/message to unpin not found/i.test(String(err?.message || ''))) throw err;
    }
    return {};
  });
}
