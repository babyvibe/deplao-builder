/**
 * Managing a Telegram group / channel: the rules of the official apps, shared by main, renderer and the REST API.
 * - default permissions of members, slow mode, admin rights, restricting one member;
 * - which setting an account may see and change (telegramManageAccess);
 * - invite links: state, checks of a new link.
 * Pure data: services/telegram/channels/manage turns it into TL objects (personal account), botGroupRights.ts + services/telegram/bot/
 * telegramBotGroups.ts into Bot API calls (bot account).
 * Labels are functions, not constants: the main process switches language while running.
 * Test: src/__tests__/telegram/groupManage.test.ts
 */
import type { TelegramPeerType } from '../../models/telegram/telegram';
import { tr, trc } from '../i18n';

const DAY_S = 86400;

// ─── Kinds of chats ───────────────────────────────────────────────────────────

export function isTelegramSupergroup(peerType: TelegramPeerType | string | undefined): boolean {
  return peerType === 'supergroup' || peerType === 'forum';
}

/** Supergroup, forum or channel: everything except a basic group (channels.* methods). */
export function isTelegramChannelLike(peerType: TelegramPeerType | string | undefined): boolean {
  return isTelegramSupergroup(peerType) || peerType === 'channel';
}

// ─── Default permissions of members ───────────────────────────────────────────

export const TELEGRAM_MEDIA_PERMISSION_KEYS = [
  'sendPhotos', 'sendVideos', 'sendRoundvideos', 'sendAudios', 'sendVoices', 'sendDocs',
  'sendStickers', 'embedLinks', 'sendPolls', 'sendReactions',
] as const;

export const TELEGRAM_PERMISSION_KEYS = [
  'sendPlain', ...TELEGRAM_MEDIA_PERMISSION_KEYS,
  'inviteUsers', 'manageTopics', 'pinMessages', 'editRank', 'changeInfo',
] as const;

export type TelegramPermissionKey = (typeof TELEGRAM_PERMISSION_KEYS)[number];

/** true = allowed (the TL object says the opposite: true = banned). */
export type TelegramMemberPermissions = Record<TelegramPermissionKey, boolean>;

/** One switch of the apps = several TL flags that always move together. */
const PERMISSION_FLAGS: Partial<Record<TelegramPermissionKey, string[]>> = {
  sendStickers: ['sendStickers', 'sendGifs', 'sendGames', 'sendInline'],
};

function permissionFlags(key: TelegramPermissionKey): string[] {
  return PERMISSION_FLAGS[key] || [key];
}

export function allTelegramPermissions(allowed: boolean): TelegramMemberPermissions {
  return Object.fromEntries(TELEGRAM_PERMISSION_KEYS.map(key => [key, allowed])) as TelegramMemberPermissions;
}

export function telegramPermissionLabel(key: TelegramPermissionKey): string {
  switch (key) {
    case 'sendPlain': return tr('Gửi tin nhắn chữ');
    case 'sendPhotos': return trc('quyền trong nhóm', 'Gửi ảnh');
    case 'sendVideos': return trc('quyền trong nhóm', 'Gửi video');
    case 'sendRoundvideos': return tr('Gửi video tròn');
    case 'sendAudios': return tr('Gửi nhạc');
    case 'sendVoices': return trc('quyền trong nhóm', 'Gửi tin nhắn thoại');
    case 'sendDocs': return tr('Gửi tệp');
    case 'sendStickers': return tr('Gửi sticker và GIF');
    case 'embedLinks': return tr('Gửi link kèm xem trước');
    case 'sendPolls': return trc('quyền trong nhóm', 'Tạo bình chọn');
    case 'sendReactions': return trc('quyền trong nhóm', 'Thả cảm xúc');
    case 'inviteUsers': return trc('quyền trong nhóm', 'Thêm thành viên');
    case 'manageTopics': return tr('Tạo chủ đề');
    case 'pinMessages': return trc('quyền trong nhóm', 'Ghim tin nhắn');
    case 'editRank': return tr('Tự đặt nhãn của mình');
    case 'changeInfo': return tr('Sửa thông tin nhóm');
    default: return key;
  }
}

/** ChatBannedRights (GramJS object: camelCase flags, true = banned) → permissions. No object = everything allowed. */
export function telegramPermissionsFromRights(rights: any): TelegramMemberPermissions {
  const banned = rights || {};
  const all = !!banned.viewMessages;
  return Object.fromEntries(TELEGRAM_PERMISSION_KEYS.map(key => (
    [key, !all && !permissionFlags(key).some(flag => !!banned[flag])]
  ))) as TelegramMemberPermissions;
}

/** Permissions → the banned flags to send (only the flags that are banned, like the apps: never sendMessages / sendMedia). */
export function telegramRightsFromPermissions(permissions: TelegramMemberPermissions): Record<string, true> {
  const banned: Record<string, true> = {};
  for (const key of TELEGRAM_PERMISSION_KEYS) {
    if (permissions[key]) continue;
    for (const flag of permissionFlags(key)) banned[flag] = true;
  }
  return banned;
}

/**
 * Applies a change like the switches of the apps do: a link preview needs text messages, so turning text off turns previews off
 * and turning previews on turns text on.
 */
export function applyTelegramPermissionChange(
  current: TelegramMemberPermissions,
  change: Partial<TelegramMemberPermissions>,
): TelegramMemberPermissions {
  const next = { ...current };
  for (const key of TELEGRAM_PERMISSION_KEYS) {
    if (typeof change?.[key] === 'boolean') next[key] = change[key] as boolean;
  }
  if (!next.sendPlain && next.embedLinks) {
    if (change.embedLinks === true && change.sendPlain !== false) next.sendPlain = true;
    else next.embedLinks = false;
  }
  return next;
}

/** Permission switches that exist in this kind of group (topics only in a forum). */
export function telegramPermissionKeys(peerType: TelegramPeerType | string): TelegramPermissionKey[] {
  return TELEGRAM_PERMISSION_KEYS.filter(key => key !== 'manageTopics' || peerType === 'forum');
}

export function countTelegramPermissions(permissions: TelegramMemberPermissions, keys: readonly TelegramPermissionKey[]): number {
  return keys.filter(key => permissions[key]).length;
}

/** Members of a public group never change its info or pin (Telegram ignores the switch). */
const PUBLIC_LOCKED: TelegramPermissionKey[] = ['changeInfo', 'pinMessages'];

export function isTelegramPermissionPublicLocked(key: TelegramPermissionKey, facts: Pick<TelegramManageFacts, 'isPublic' | 'linked'>): boolean {
  return (facts.isPublic || facts.linked) && PUBLIC_LOCKED.includes(key);
}

/** Why a default permission cannot be changed ('' = it can). */
export function telegramPermissionLockReason(key: TelegramPermissionKey, facts: TelegramManageFacts): string {
  if (isTelegramPermissionPublicLocked(key, facts)) {
    return facts.isPublic
      ? tr('Nhóm công khai: chỉ quản trị viên có quyền này')
      : tr('Nhóm gắn với kênh: chỉ quản trị viên có quyền này');
  }
  if (facts.creator) return '';
  const needed: Partial<Record<TelegramPermissionKey, TelegramAdminRightKey>> = {
    manageTopics: 'manageTopics', pinMessages: 'pinMessages', inviteUsers: 'inviteUsers', changeInfo: 'changeInfo',
  };
  const right = needed[key];
  if (!right || facts.adminRights?.[right]) return '';
  return facts.bot ? tr('Bot không có quyền này nên không đổi được') : tr('Bạn không có quyền này nên không đổi được');
}

// ─── Slow mode ────────────────────────────────────────────────────────────────

/** Seconds between two messages of one member (channels.toggleSlowMode only accepts these). */
export const TELEGRAM_SLOW_MODE_OPTIONS = [0, 5, 10, 30, 60, 300, 900, 3600] as const;

export function normalizeTelegramSlowMode(seconds: unknown): number | null {
  const value = Math.floor(Number(seconds));
  return (TELEGRAM_SLOW_MODE_OPTIONS as readonly number[]).includes(value) ? value : null;
}

/** "30 giây", "5 phút", "1 giờ", "7 ngày". */
export function telegramPeriodLabel(seconds: number): string {
  if (seconds < 60) return tr('{{count}} giây', { count: seconds });
  if (seconds < 3600) return tr('{{count}} phút', { count: Math.round(seconds / 60) });
  if (seconds < DAY_S) return tr('{{count}} giờ', { count: Math.round(seconds / 3600) });
  return tr('{{count}} ngày', { count: Math.round(seconds / DAY_S) });
}

export function telegramSlowModeLabel(seconds: number): string {
  return seconds ? telegramPeriodLabel(seconds) : tr('Tắt');
}

// ─── Admin rights ─────────────────────────────────────────────────────────────

export const TELEGRAM_ADMIN_RIGHT_KEYS = [
  'changeInfo', 'manageWelcomeMessages', 'postMessages', 'editMessages', 'deleteMessages', 'banUsers', 'inviteUsers',
  'manageTopics', 'pinMessages', 'postStories', 'editStories', 'deleteStories', 'manageCall', 'manageDirectMessages',
  'manageRanks', 'anonymous', 'addAdmins',
] as const;

export type TelegramAdminRightKey = (typeof TELEGRAM_ADMIN_RIGHT_KEYS)[number];
export type TelegramAdminRights = Record<TelegramAdminRightKey, boolean>;

const GROUP_ADMIN_RIGHTS: TelegramAdminRightKey[] = [
  'changeInfo', 'deleteMessages', 'banUsers', 'inviteUsers', 'manageTopics', 'pinMessages', 'manageCall', 'manageRanks',
  'manageWelcomeMessages', 'postStories', 'editStories', 'deleteStories', 'anonymous', 'addAdmins',
];

const CHANNEL_ADMIN_RIGHTS: TelegramAdminRightKey[] = [
  'postMessages', 'editMessages', 'deleteMessages', 'changeInfo', 'inviteUsers', 'banUsers', 'manageDirectMessages', 'manageCall',
  'manageWelcomeMessages', 'postStories', 'editStories', 'deleteStories', 'addAdmins',
];

/** Rights shown for this kind of chat, in display order. A basic group only has "admin or not". */
export function telegramAdminRightKeys(peerType: TelegramPeerType | string): TelegramAdminRightKey[] {
  if (peerType === 'channel') return CHANNEL_ADMIN_RIGHTS;
  if (isTelegramSupergroup(peerType)) return GROUP_ADMIN_RIGHTS.filter(key => key !== 'manageTopics' || peerType === 'forum');
  return [];
}

export function telegramAdminRightLabel(key: TelegramAdminRightKey, peerType: TelegramPeerType | string): string {
  const channel = peerType === 'channel';
  switch (key) {
    case 'changeInfo': return channel ? tr('Sửa thông tin kênh') : tr('Sửa thông tin nhóm');
    case 'manageWelcomeMessages': return tr('Quản lý tin nhắn chào mừng');
    case 'postMessages': return tr('Đăng bài');
    case 'editMessages': return tr('Sửa bài của người khác');
    case 'deleteMessages': return channel ? tr('Xoá bài của người khác') : tr('Xoá tin nhắn của người khác');
    case 'banUsers': return channel ? tr('Xoá người theo dõi') : tr('Hạn chế và xoá thành viên');
    case 'inviteUsers': return channel ? tr('Thêm người theo dõi') : tr('Mời thành viên và duyệt yêu cầu');
    case 'manageTopics': return tr('Quản lý chủ đề');
    case 'pinMessages': return trc('quyền trong nhóm', 'Ghim tin nhắn');
    case 'postStories': return tr('Đăng story');
    case 'editStories': return tr('Sửa story của người khác');
    case 'deleteStories': return tr('Xoá story của người khác');
    case 'manageCall': return channel ? tr('Quản lý phát trực tiếp') : tr('Quản lý cuộc gọi nhóm');
    case 'manageDirectMessages': return tr('Trả lời tin nhắn riêng gửi tới kênh');
    case 'manageRanks': return tr('Sửa nhãn của thành viên');
    case 'anonymous': return tr('Ẩn danh khi nhắn trong nhóm');
    case 'addAdmins': return trc('quyền trong nhóm', 'Thêm quản trị viên');
    default: return key;
  }
}

export function noTelegramAdminRights(): TelegramAdminRights {
  return Object.fromEntries(TELEGRAM_ADMIN_RIGHT_KEYS.map(key => [key, false])) as TelegramAdminRights;
}

/** ChatAdminRights (GramJS object) → rights. */
export function telegramAdminRightsFromTl(rights: any): TelegramAdminRights {
  return Object.fromEntries(TELEGRAM_ADMIN_RIGHT_KEYS.map(key => [key, !!rights?.[key]])) as TelegramAdminRights;
}

/** What the apps pre-select for a new admin: everything except being anonymous and adding other admins. */
export function defaultTelegramAdminRights(peerType: TelegramPeerType | string): TelegramAdminRights {
  const rights = noTelegramAdminRights();
  for (const key of telegramAdminRightKeys(peerType)) {
    if (key !== 'addAdmins' && key !== 'anonymous') rights[key] = true;
  }
  return rights;
}

/**
 * Rights to send for an admin: only rights of this kind of chat, and never more than the account itself has (Telegram answers
 * RIGHT_FORBIDDEN otherwise). An admin with every right off still exists on Telegram through the `other` flag, which the caller adds.
 */
export function grantableTelegramAdminRights(
  wanted: Partial<TelegramAdminRights>,
  peerType: TelegramPeerType | string,
  mine: { creator: boolean; adminRights: TelegramAdminRights | null },
): TelegramAdminRights {
  const rights = noTelegramAdminRights();
  for (const key of telegramAdminRightKeys(peerType)) {
    rights[key] = !!wanted?.[key] && (mine.creator || !!mine.adminRights?.[key]);
  }
  return rights;
}

/** Rights every member already has: the switch is shown on and cannot be turned off. */
export function isTelegramRightForEveryone(key: TelegramAdminRightKey, facts: TelegramManageFacts): boolean {
  if (facts.peerType === 'channel' || !facts.permissions) return false;
  if (key !== 'pinMessages' && key !== 'changeInfo') return false;
  return facts.permissions[key] && !isTelegramPermissionPublicLocked(key, facts);
}

/** Why a right cannot be given / taken ('' = it can). */
export function telegramAdminRightLockReason(key: TelegramAdminRightKey, facts: TelegramManageFacts): string {
  if (isTelegramRightForEveryone(key, facts)) return tr('Mọi thành viên đều có quyền này');
  if (facts.creator || facts.adminRights?.[key]) return '';
  return facts.bot ? tr('Bot không có quyền này nên không cấp được') : tr('Bạn không có quyền này nên không cấp được');
}

/** Custom title of an admin / tag of a member. Telegram counts characters and refuses emoji. */
export const TELEGRAM_RANK_MAX = 16;

/** Error of a title / tag, '' = fine. */
export function telegramRankError(rank: string): string {
  const text = String(rank || '').trim();
  if (Array.from(text).length > TELEGRAM_RANK_MAX) return tr('Tối đa {{max}} ký tự', { max: TELEGRAM_RANK_MAX });
  if (/\p{Extended_Pictographic}/u.test(text)) return tr('Telegram không nhận emoji ở đây');
  return '';
}

// ─── What the account may see / change ────────────────────────────────────────

export interface TelegramManageFacts {
  /** A bot account: the Bot API can only change a few of the settings (BOT_MANAGE_KEYS). */
  bot?: boolean;
  peerType: TelegramPeerType;
  creator: boolean;
  /** Admin rights of the account; null = not an admin. */
  adminRights: TelegramAdminRights | null;
  /** Default permissions of members; null for a channel. */
  permissions: TelegramMemberPermissions | null;
  /** Things the account itself was banned from (restricted member). */
  ownBans?: TelegramPermissionKey[];
  isPublic: boolean;
  /** Discussion group of a channel / a channel with a discussion group. */
  linked: boolean;
  hasLocation?: boolean;
  /** Very large "broadcast group": members cannot write. */
  gigagroup?: boolean;
  membersCount: number;
  canSetUsername: boolean;
  canDelete: boolean;
  /** Boost level of a channel (auto-translation needs one). */
  level?: number;
  /** Fewest members Telegram asks for (app config); missing = unknown, let Telegram decide. */
  minMembers?: { topics?: number; antiSpam?: number; hideMembers?: number };
  autoTranslationLevel?: number;
  /** Already on: the switch stays visible even when the rule above no longer holds. */
  topicsOn?: boolean;
  antiSpamOn?: boolean;
  membersHiddenOn?: boolean;
  autoTranslationOn?: boolean;
}

export const TELEGRAM_MANAGE_KEYS = [
  'info', 'type', 'inviteLinks', 'joinRequests', 'joinRequest', 'joinToSend',
  'permissions', 'slowMode', 'restrictMembers', 'removeMembers', 'restrictedList',
  'admins', 'addAdmins', 'editRanks',
  'reactions', 'topics', 'history', 'protectedContent', 'hideMembers', 'antiSpam',
  'signatures', 'autoTranslation', 'discussion', 'autoDelete',
  'adminLog', 'transfer', 'upgrade', 'delete',
] as const;

export type TelegramManageKey = (typeof TELEGRAM_MANAGE_KEYS)[number];

export interface TelegramManageRule {
  /** The row exists for this account. */
  show: boolean;
  /** The account may change it now. */
  edit: boolean;
  /** Shown but blocked: why. */
  reason?: string;
}

export type TelegramManageAccess = Record<TelegramManageKey, TelegramManageRule>;

const HIDDEN: TelegramManageRule = { show: false, edit: false };
const rule = (allowed: boolean, reason = ''): TelegramManageRule => (
  !allowed ? HIDDEN : reason ? { show: true, edit: false, reason } : { show: true, edit: true }
);

/** What the Bot API lets a bot manage; everything else is changed in Telegram's own app. */
const BOT_MANAGE_KEYS: readonly TelegramManageKey[] = [
  'info', 'permissions', 'restrictMembers', 'removeMembers', 'admins', 'addAdmins', 'editRanks',
];

function tooFewMembers(facts: TelegramManageFacts, min: number | undefined, on: boolean | undefined): string {
  if (on || !min || facts.membersCount >= min) return '';
  return tr('Cần từ {{count}} thành viên trở lên', { count: min });
}

/** Same conditions as the official apps (Telegram Desktop: edit_peer_info_box, edit_peer_permissions_box, edit_participants_box). */
export function telegramManageAccess(facts: TelegramManageFacts): TelegramManageAccess {
  const { peerType, creator, adminRights } = facts;
  const channel = peerType === 'channel';
  const supergroup = isTelegramSupergroup(peerType);
  const basic = peerType === 'basic_group';
  const admin = creator || !!adminRights;
  const right = (key: TelegramAdminRightKey) => creator || !!adminRights?.[key];
  /** Something a plain member may do through the default permissions. */
  const everyone = (key: 'changeInfo' | 'inviteUsers') => !channel && !!facts.permissions?.[key]
    && !isTelegramPermissionPublicLocked(key, facts) && !facts.ownBans?.includes(key);

  // A bot changes the info only as an admin
  const info = right('changeInfo') || (!facts.bot && everyone('changeInfo'));
  const manageMembers = right('banUsers');
  const invite = right('inviteUsers');
  const topicsBlocked = facts.topicsOn ? ''
    : facts.linked ? tr('Nhóm đang gắn với một kênh nên không bật chủ đề được')
      : tooFewMembers(facts, facts.minMembers?.topics, facts.topicsOn);
  const translationReady = !!facts.autoTranslationOn
    || (!!facts.autoTranslationLevel && (facts.level || 0) >= facts.autoTranslationLevel);

  const access: TelegramManageAccess = {
    info: rule(info),
    type: rule(!basic && (creator || facts.canSetUsername)),
    inviteLinks: rule(invite),
    joinRequests: rule(invite),
    joinRequest: rule(creator && (supergroup || (channel && !facts.isPublic))),
    joinToSend: rule(creator && supergroup && facts.linked),
    permissions: rule(!channel && !facts.gigagroup && manageMembers),
    slowMode: rule(supergroup && !facts.gigagroup && manageMembers),
    restrictMembers: rule(supergroup && !facts.gigagroup && manageMembers),
    removeMembers: rule(manageMembers),
    restrictedList: rule(!basic && admin, manageMembers ? '' : tr('Cần quyền hạn chế và xoá thành viên')),
    admins: rule(!channel || admin),
    addAdmins: rule(basic ? creator : right('addAdmins')),
    editRanks: rule(!channel && right('manageRanks')),
    reactions: rule(right('changeInfo')),
    topics: rule(creator && supergroup && !facts.gigagroup, topicsBlocked),
    // Public, linked and forum groups always show their history
    history: rule(supergroup && manageMembers && !facts.isPublic && !facts.linked && !facts.hasLocation && peerType !== 'forum'),
    protectedContent: rule(creator),
    hideMembers: rule(supergroup && manageMembers, tooFewMembers(facts, facts.minMembers?.hideMembers, facts.membersHiddenOn)),
    antiSpam: rule(supergroup && admin, tooFewMembers(facts, facts.minMembers?.antiSpam, facts.antiSpamOn)),
    signatures: rule(channel && right('changeInfo')),
    autoTranslation: rule(channel && right('changeInfo') && translationReady),
    discussion: rule(channel && right('changeInfo')),
    autoDelete: rule(info),
    adminLog: rule(!basic && admin),
    transfer: rule(!basic && creator),
    upgrade: rule(basic && creator),
    delete: rule(facts.canDelete),
  };
  return facts.bot ? onlyTelegramAccess(access, BOT_MANAGE_KEYS) : access;
}

/** Keeps some of the rules; everything else is hidden. */
export function onlyTelegramAccess(access: Partial<TelegramManageAccess>, keys: readonly TelegramManageKey[]): TelegramManageAccess {
  return Object.fromEntries(TELEGRAM_MANAGE_KEYS
    .map(key => [key, (keys.includes(key) && access[key]) || HIDDEN])) as TelegramManageAccess;
}

// ─── Restricting one member ───────────────────────────────────────────────────

/** Telegram treats more than 366 days (or less than 30 s) as "forever". */
export const TELEGRAM_RESTRICT_MAX_DAYS = 366;

export const TELEGRAM_RESTRICT_DURATIONS = [0, DAY_S, 7 * DAY_S, 30 * DAY_S] as const;

export function telegramRestrictDurationLabel(seconds: number): string {
  return seconds ? telegramPeriodLabel(seconds) : tr('Vĩnh viễn');
}

/** Unix seconds to send as until_date: 0 = forever. A date in the past or past the limit is an error. */
export function telegramRestrictUntilError(untilDate: number, nowS: number): string {
  if (!untilDate) return '';
  if (!Number.isFinite(untilDate) || untilDate < nowS + 30) return tr('Chọn thời điểm trong tương lai');
  if (untilDate > nowS + TELEGRAM_RESTRICT_MAX_DAYS * DAY_S) return tr('Tối đa {{count}} ngày', { count: TELEGRAM_RESTRICT_MAX_DAYS });
  return '';
}

// ─── People ───────────────────────────────────────────────────────────────────

export interface TelegramGroupPerson {
  /** User id, or `-100…` for a channel that writes as itself. */
  id: string;
  name: string;
  username: string;
  avatar: string;
  isBot: boolean;
  isSelf: boolean;
}

export interface TelegramAdminEntry extends TelegramGroupPerson {
  creator: boolean;
  rights: TelegramAdminRights;
  rank: string;
  /** Who made this person an admin. */
  promotedBy: string;
  /** This account may change the person's rights. */
  canEdit: boolean;
}

export interface TelegramRestrictedEntry extends TelegramGroupPerson {
  /** Removed from the group and unable to come back; false = still inside with fewer permissions. */
  removed: boolean;
  /** Left by themselves while restricted. */
  left: boolean;
  permissions: TelegramMemberPermissions;
  /** Unix seconds, 0 = forever. */
  untilDate: number;
  /** Unix seconds. */
  date: number;
  by: string;
}

/** One person as Telegram sees them in the group (channels.getParticipant): what the member menu needs. */
export type TelegramMemberStatus =
  | { kind: 'creator' | 'admin'; admin: TelegramAdminEntry }
  | { kind: 'restricted' | 'removed'; restricted: TelegramRestrictedEntry }
  | { kind: 'member'; person: TelegramGroupPerson; rank: string }
  | { kind: 'left'; person: TelegramGroupPerson };

export interface TelegramJoinRequest extends TelegramGroupPerson {
  /** Unix seconds. */
  date: number;
  about: string;
}

export interface TelegramLinkMember extends TelegramGroupPerson {
  date: number;
  approvedBy: string;
}

// ─── Invite links ─────────────────────────────────────────────────────────────

export const TELEGRAM_INVITE_TITLE_MAX = 32;
export const TELEGRAM_INVITE_USAGE_MAX = 99999;
export const TELEGRAM_INVITE_USAGE_OPTIONS = [0, 1, 10, 100] as const;
/** Seconds from now; 0 = never. */
export const TELEGRAM_INVITE_EXPIRE_OPTIONS = [0, 3600, DAY_S, 7 * DAY_S] as const;

export interface TelegramInviteLink {
  link: string;
  title: string;
  adminId: string;
  adminName: string;
  /** Unix seconds. */
  date: number;
  /** Unix seconds, 0 = never. */
  expireDate: number;
  /** 0 = no limit. */
  usageLimit: number;
  usage: number;
  /** People waiting for approval through this link. */
  requested: number;
  requestNeeded: boolean;
  revoked: boolean;
  /** The main link of the admin. */
  permanent: boolean;
}

export interface TelegramInviteDraft {
  title: string;
  /** Unix seconds, 0 = never. */
  expireDate: number;
  usageLimit: number;
  requestNeeded: boolean;
}

export type TelegramInviteLinkState = 'active' | 'expired' | 'full' | 'revoked';

export function telegramInviteLinkState(link: TelegramInviteLink, nowS: number): TelegramInviteLinkState {
  if (link.revoked) return 'revoked';
  if (link.expireDate && link.expireDate <= nowS) return 'expired';
  if (link.usageLimit && link.usage >= link.usageLimit) return 'full';
  return 'active';
}

export function telegramInviteExpireLabel(seconds: number): string {
  return seconds ? telegramPeriodLabel(seconds) : tr('Không hết hạn');
}

export function telegramInviteUsageLabel(limit: number): string {
  return limit ? tr('{{count}} người', { count: limit }) : tr('Không giới hạn');
}

/** First problem of a new / edited link, null = fine. A link that needs approval has no usage limit. */
export function telegramInviteDraftError(
  draft: TelegramInviteDraft,
  nowS: number,
): { field: 'title' | 'expireDate' | 'usageLimit'; error: string } | null {
  if (Array.from(String(draft.title || '').trim()).length > TELEGRAM_INVITE_TITLE_MAX) {
    return { field: 'title', error: tr('Tối đa {{max}} ký tự', { max: TELEGRAM_INVITE_TITLE_MAX }) };
  }
  if (draft.expireDate && !(Number.isFinite(draft.expireDate) && draft.expireDate > nowS)) {
    return { field: 'expireDate', error: tr('Chọn thời điểm trong tương lai') };
  }
  if (draft.requestNeeded) return null;
  const limit = Number(draft.usageLimit);
  if (!Number.isInteger(limit) || limit < 0 || limit > TELEGRAM_INVITE_USAGE_MAX) {
    return { field: 'usageLimit', error: tr('Nhập số từ 1 đến {{max}}', { max: TELEGRAM_INVITE_USAGE_MAX }) };
  }
  return null;
}

// ─── Reactions ────────────────────────────────────────────────────────────────

/** all = every emoji, also the members' own (Premium) ones; official = Telegram's standard set. */
export type TelegramReactionMode = 'all' | 'official' | 'some' | 'none';

export interface TelegramReactionSetting {
  mode: TelegramReactionMode;
  emoticons: string[];
  /** Custom emoji (document ids) chosen on Telegram: kept when Deplao saves the list. */
  customIds: string[];
  /** Different reactions on one post of a channel; 0 = Telegram's default. */
  limit: number;
}

export const TELEGRAM_REACTIONS_PER_POST_MAX = 11;

// ─── Values of the settings screen, and changing one of them ──────────────────

export interface TelegramManageState {
  facts: TelegramManageFacts;
  slowMode: number;
  protectedContent: boolean;
  /** New members do not see older messages. */
  historyHidden: boolean;
  joinToSend: boolean;
  joinRequest: boolean;
  reactions: TelegramReactionSetting;
  topicTabs: boolean;
  antiSpam: boolean;
  membersHidden: boolean;
  signatureProfiles: boolean;
  autoTranslation: boolean;
  adminsCount: number;
  restrictedCount: number;
  removedCount: number;
  requestsPending: number;
}

export type TelegramSettingChange =
  | { setting: 'permissions'; permissions: Partial<TelegramMemberPermissions> }
  | { setting: 'slowMode'; seconds: number }
  | { setting: 'protectedContent'; enabled: boolean }
  | { setting: 'historyHidden'; enabled: boolean }
  | { setting: 'joinToSend'; enabled: boolean }
  | { setting: 'joinRequest'; enabled: boolean; applyToInvites?: boolean }
  | { setting: 'reactions'; mode: TelegramReactionMode; emoticons?: string[]; limit?: number }
  | { setting: 'topics'; enabled: boolean; tabs?: boolean }
  | { setting: 'antiSpam'; enabled: boolean }
  | { setting: 'membersHidden'; enabled: boolean }
  | { setting: 'signatures'; enabled: boolean; profiles?: boolean }
  | { setting: 'autoTranslation'; enabled: boolean }
  /** New messages disappear after this long; 0 = never. */
  | { setting: 'autoDelete'; seconds: number };

export type TelegramSettingName = TelegramSettingChange['setting'];
