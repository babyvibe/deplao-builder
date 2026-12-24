/**
 * Settings of a Telegram group / channel beyond its name and link: member permissions, slow mode, content protection, history for new
 * members, approval, reactions, topics, anti-spam, hidden member list, channel signatures. Rules: shared/telegram/groupManage.ts.
 */
import type { TelegramClient } from 'telegram';
import type { TelegramPeerType } from '../../../../models/telegram/telegram';
import { tr } from '../../../../shared/i18n';
import {
  applyTelegramPermissionChange, isTelegramChannelLike, isTelegramSupergroup, normalizeTelegramSlowMode,
  TELEGRAM_PERMISSION_KEYS, TELEGRAM_REACTIONS_PER_POST_MAX, telegramAdminRightsFromTl, telegramPermissionsFromRights,
  telegramRightsFromPermissions,
  type TelegramManageFacts, type TelegramManageState, type TelegramReactionSetting, type TelegramSettingChange,
} from '../../../../shared/telegram/groupManage';
import { normalizeTelegramTtl, type TelegramChatSettings } from '../../../../shared/telegram/telegramQuickModel';
import {
  indexTelegramPeers, rawTelegramError, requireSupergroup, TelegramManageError, withTelegramChat,
  type TelegramChatContext, type TelegramManageDeps, type TelegramManageResult,
} from './manageContext';

// ─── Limits Telegram publishes (help.getAppConfig) ────────────────────────────

export interface TelegramManageLimits {
  minMembers: NonNullable<TelegramManageFacts['minMembers']>;
  autoTranslationLevel: number;
}

/** Numbers of the app config, by key (help.getAppConfig returns a TL JSON object). */
export function readTelegramAppNumbers(config: any): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const item of Array.isArray(config?.value) ? config.value : []) {
    const value = Number(item?.value?.value);
    if (item?.key && item?.value?.className === 'JsonNumber' && Number.isFinite(value)) numbers.set(String(item.key), value);
  }
  return numbers;
}

export function telegramManageLimits(numbers: Map<string, number>): TelegramManageLimits {
  return {
    minMembers: {
      topics: numbers.get('forum_upgrade_participants_min') || 0,
      antiSpam: numbers.get('telegram_antispam_group_size_min') || 0,
      hideMembers: numbers.get('hidden_members_group_size_min') || 0,
    },
    autoTranslationLevel: numbers.get('channel_autotranslation_level_min') || 0,
  };
}

const LIMITS_TTL_MS = 24 * 60 * 60 * 1000;

// ─── Reading ──────────────────────────────────────────────────────────────────

/** ChatReactions of the full info; missing = reactions are off (Telegram Desktop reads it the same way). */
export function telegramReactionSetting(fullChat: any): TelegramReactionSetting {
  const value = fullChat?.availableReactions;
  const limit = Number(fullChat?.reactionsLimit || 0) || 0;
  const setting: TelegramReactionSetting = { mode: 'none', emoticons: [], customIds: [], limit };
  if (value?.className === 'ChatReactionsAll') return { ...setting, mode: value.allowCustom ? 'all' : 'official' };
  if (value?.className !== 'ChatReactionsSome') return setting;
  for (const reaction of value.reactions || []) {
    if (reaction?.className === 'ReactionEmoji' && reaction.emoticon) setting.emoticons.push(String(reaction.emoticon));
    else if (reaction?.className === 'ReactionCustomEmoji' && reaction.documentId != null) setting.customIds.push(String(reaction.documentId));
  }
  if (setting.emoticons.length || setting.customIds.length) setting.mode = 'some';
  return setting;
}

export interface TelegramManageSource {
  /** Chat / Channel object of the answer (fresh flags). */
  entity: any;
  fullChat: any;
  peerType: TelegramPeerType;
  membersCount: number;
  isPublic: boolean;
  canSetUsername: boolean;
  canDelete: boolean;
  limits: TelegramManageLimits | null;
}

/** GetFullChannel / GetFullChat answer → values of the settings screen and the facts that decide who may change them. */
export function buildTelegramManageState(source: TelegramManageSource): TelegramManageState {
  const { entity, fullChat, peerType, limits } = source;
  const channel = peerType === 'channel';
  const forum = peerType === 'forum';
  const ownRights = entity?.bannedRights ? telegramPermissionsFromRights(entity.bannedRights) : null;
  const participants: any[] = fullChat?.participants?.participants || [];
  const facts: TelegramManageFacts = {
    peerType,
    creator: !!entity?.creator,
    adminRights: entity?.adminRights ? telegramAdminRightsFromTl(entity.adminRights) : null,
    permissions: channel ? null : telegramPermissionsFromRights(entity?.defaultBannedRights),
    ...(ownRights ? { ownBans: TELEGRAM_PERMISSION_KEYS.filter(key => !ownRights[key]) } : {}),
    isPublic: source.isPublic,
    linked: fullChat?.linkedChatId != null,
    hasLocation: !!entity?.hasGeo || fullChat?.location?.className === 'ChannelLocation',
    gigagroup: !!entity?.gigagroup,
    membersCount: source.membersCount,
    canSetUsername: source.canSetUsername,
    canDelete: source.canDelete,
    level: Number(entity?.level || 0) || 0,
    minMembers: limits?.minMembers,
    autoTranslationLevel: limits?.autoTranslationLevel,
    topicsOn: forum,
    antiSpamOn: !!fullChat?.antispam,
    membersHiddenOn: !!fullChat?.participantsHidden,
    autoTranslationOn: !!entity?.autotranslation,
  };
  return {
    facts,
    slowMode: Number(fullChat?.slowmodeSeconds || 0) || 0,
    protectedContent: !!entity?.noforwards,
    historyHidden: isTelegramSupergroup(peerType) && !!fullChat?.hiddenPrehistory,
    joinToSend: !!entity?.joinToSend,
    joinRequest: !!entity?.joinRequest,
    reactions: telegramReactionSetting(fullChat),
    topicTabs: !!entity?.forumTabs,
    antiSpam: !!fullChat?.antispam,
    membersHidden: !!fullChat?.participantsHidden,
    signatureProfiles: !!entity?.signatureProfiles,
    autoTranslation: !!entity?.autotranslation,
    adminsCount: isTelegramChannelLike(peerType)
      ? Number(fullChat?.adminsCount || 0) || 0
      : participants.filter(item => item?.className === 'ChatParticipantCreator' || item?.className === 'ChatParticipantAdmin').length,
    restrictedCount: Number(fullChat?.bannedCount || 0) || 0,
    removedCount: Number(fullChat?.kickedCount || 0) || 0,
    requestsPending: Number(fullChat?.requestsPending || 0) || 0,
  };
}

// ─── Changing ─────────────────────────────────────────────────────────────────

const CHANGE_NAMES: ReadonlyArray<TelegramSettingChange['setting']> = [
  'permissions', 'slowMode', 'protectedContent', 'historyHidden', 'joinToSend', 'joinRequest', 'reactions', 'topics',
  'antiSpam', 'membersHidden', 'signatures', 'autoTranslation', 'autoDelete',
];

/** Fresh Chat / Channel object and full info of the chat (default permissions and reactions are merged into them). */
async function readFull(deps: TelegramManageDeps, ctx: TelegramChatContext): Promise<{ entity: any; fullChat: any }> {
  const full: any = ctx.channelLike
    ? await ctx.invoke(new ctx.Api.channels.GetFullChannel({ channel: await ctx.channel() }))
    : await ctx.invoke(new ctx.Api.messages.GetFullChat({ chatId: deps.basicGroupId(ctx.chatId) }));
  const entity = indexTelegramPeers(deps, ctx.accountId, full).get(ctx.chatId) || null;
  return { entity, fullChat: full?.fullChat || {} };
}

async function buildRequest(deps: TelegramManageDeps, ctx: TelegramChatContext, change: TelegramSettingChange): Promise<any> {
  const { Api } = ctx;
  switch (change.setting) {
    case 'permissions': {
      if (ctx.peerType === 'channel') throw new TelegramManageError(tr('Kênh không có quyền thành viên'));
      const { entity } = await readFull(deps, ctx);
      if (!entity) throw new TelegramManageError(tr('Telegram không trả về cài đặt của nhóm, thử lại sau'));
      const current = entity.defaultBannedRights;
      const next = applyTelegramPermissionChange(telegramPermissionsFromRights(current), change.permissions || {});
      return new Api.messages.EditChatDefaultBannedRights({
        peer: await ctx.peer(),
        bannedRights: new Api.ChatBannedRights({
          ...telegramRightsFromPermissions(next),
          // Not shown in Deplao: keep what Telegram has
          ...(current?.manageLinkedPeers ? { manageLinkedPeers: true } : {}),
          untilDate: 0,
        }),
      });
    }
    case 'slowMode': {
      requireSupergroup(ctx);
      const seconds = normalizeTelegramSlowMode(change.seconds);
      if (seconds === null) throw new TelegramManageError(tr('Thời gian chế độ chậm không hợp lệ'));
      return new Api.channels.ToggleSlowMode({ channel: await ctx.channel(), seconds });
    }
    case 'protectedContent':
      return new Api.messages.ToggleNoForwards({ peer: await ctx.peer(), enabled: !!change.enabled });
    case 'historyHidden':
      requireSupergroup(ctx);
      return new Api.channels.TogglePreHistoryHidden({ channel: await ctx.channel(), enabled: !!change.enabled });
    case 'joinToSend':
      requireSupergroup(ctx);
      return new Api.channels.ToggleJoinToSend({ channel: await ctx.channel(), enabled: !!change.enabled });
    case 'joinRequest': {
      requireSupergroup(ctx);
      // A verification bot chosen on Telegram keeps checking new members
      const { fullChat } = await readFull(deps, ctx);
      const guardBotId = change.enabled && fullChat.guardBotId != null ? String(fullChat.guardBotId) : '';
      return new Api.channels.ToggleJoinRequest({
        channel: await ctx.channel(),
        enabled: !!change.enabled,
        ...(change.applyToInvites ? { applyToInvites: true } : {}),
        ...(guardBotId ? { guardBot: await deps.inputUser(ctx.accountId, ctx.client, guardBotId) } : {}),
      });
    }
    case 'reactions':
      return buildReactionsRequest(deps, ctx, change);
    case 'topics':
      requireSupergroup(ctx);
      return new Api.channels.ToggleForum({ channel: await ctx.channel(), enabled: !!change.enabled, tabs: !!change.tabs });
    case 'antiSpam':
      requireSupergroup(ctx);
      return new Api.channels.ToggleAntiSpam({ channel: await ctx.channel(), enabled: !!change.enabled });
    case 'membersHidden':
      requireSupergroup(ctx);
      return new Api.channels.ToggleParticipantsHidden({ channel: await ctx.channel(), enabled: !!change.enabled });
    case 'signatures':
      requireSupergroup(ctx);
      return new Api.channels.ToggleSignatures({
        channel: await ctx.channel(),
        ...(change.enabled ? { signaturesEnabled: true } : {}),
        // Profiles only exist together with signatures
        ...(change.enabled && change.profiles ? { profilesEnabled: true } : {}),
      });
    case 'autoTranslation':
      requireSupergroup(ctx);
      return new Api.channels.ToggleAutotranslation({ channel: await ctx.channel(), enabled: !!change.enabled });
    case 'autoDelete': {
      const period = normalizeTelegramTtl(change.seconds);
      if (Number(change.seconds) && !period) throw new TelegramManageError(tr('Thời gian tự xoá không hợp lệ'));
      return new Api.messages.SetHistoryTTL({ peer: await ctx.peer(), period });
    }
    default:
      throw new TelegramManageError(tr('Cài đặt không hợp lệ'));
  }
}

async function buildReactionsRequest(
  deps: TelegramManageDeps,
  ctx: TelegramChatContext,
  change: Extract<TelegramSettingChange, { setting: 'reactions' }>,
): Promise<any> {
  const { Api } = ctx;
  const { fullChat } = await readFull(deps, ctx);
  const current = telegramReactionSetting(fullChat);
  let available: any;
  if (change.mode === 'none') available = new Api.ChatReactionsNone();
  else if (change.mode === 'all') available = new Api.ChatReactionsAll({ allowCustom: true });
  else if (change.mode === 'official') available = new Api.ChatReactionsAll({});
  else if (change.mode === 'some') {
    const emoticons = Array.from(new Set((change.emoticons || []).map(String).filter(Boolean)));
    const reactions = [
      ...emoticons.map(emoticon => new Api.ReactionEmoji({ emoticon })),
      ...current.customIds.map(id => new Api.ReactionCustomEmoji({ documentId: BigInt(id) })),
    ];
    if (!reactions.length) throw new TelegramManageError(tr('Chọn ít nhất 1 cảm xúc'));
    available = new Api.ChatReactionsSome({ reactions });
  } else throw new TelegramManageError(tr('Cài đặt cảm xúc không hợp lệ'));

  const limit = change.limit === undefined ? current.limit : Math.floor(Number(change.limit) || 0);
  if (limit < 0 || limit > TELEGRAM_REACTIONS_PER_POST_MAX) {
    throw new TelegramManageError(tr('Nhập số từ 1 đến {{max}}', { max: TELEGRAM_REACTIONS_PER_POST_MAX }));
  }
  return new Api.messages.SetChatAvailableReactions({
    peer: await ctx.peer(),
    availableReactions: available,
    ...(limit > 0 ? { reactionsLimit: limit } : {}),
    // Star reactions of a channel are set on Telegram: saving the list must not switch them off
    ...(fullChat.paidReactionsAvailable ? { paidEnabled: true } : {}),
  });
}

export function createTelegramGroupSettings(deps: TelegramManageDeps) {
  const limitsCache = new Map<string, { at: number; limits: TelegramManageLimits }>();

  /** Limits of the app config, asked once a day per account; null = unknown (Telegram still decides). */
  async function readLimits(accountId: string, client: TelegramClient): Promise<TelegramManageLimits | null> {
    const cached = limitsCache.get(accountId);
    if (cached && Date.now() - cached.at < LIMITS_TTL_MS) return cached.limits;
    try {
      const { Api } = require('telegram');
      const answer: any = await client.invoke(new Api.help.GetAppConfig({ hash: 0 }));
      const numbers = readTelegramAppNumbers(answer?.config);
      if (!numbers.size) return null;
      const limits = telegramManageLimits(numbers);
      limitsCache.set(accountId, { at: Date.now(), limits });
      return limits;
    } catch (err: any) {
      deps.log('warn', accountId, 'APP_CONFIG_FAILED', { error: rawTelegramError(err) });
      return cached?.limits || null;
    }
  }

  /** Changes one setting; the answer carries the settings as Telegram has them now (one change can move others). */
  async function updateChatSetting(
    accountId: string,
    chatId: string,
    change: TelegramSettingChange,
  ): Promise<TelegramManageResult<{ settings?: TelegramChatSettings }>> {
    if (!change || !CHANGE_NAMES.includes(change.setting)) return { success: false, error: tr('Cài đặt không hợp lệ') };
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      const request = await buildRequest(deps, ctx, change);
      try {
        await ctx.invoke(request);
      } catch (err: any) {
        if (!rawTelegramError(err).includes('_NOT_MODIFIED')) throw err;
      }
      if (change.setting === 'topics' && !change.enabled) deps.topicsTurnedOff(accountId, chatId);
      if (change.setting === 'reactions') deps.reactionsChanged(accountId, chatId);
      deps.log('info', accountId, 'GROUP_SETTING_CHANGED', { chatId, setting: change.setting });
      const fresh = await deps.settings(accountId, chatId).catch(() => null);
      return fresh?.success && fresh.settings ? { settings: fresh.settings } : {};
    });
  }

  /** Telegram's standard reactions, to pick the ones a group allows. */
  async function getReactionCatalog(accountId: string): Promise<{ success: boolean; reactions?: string[]; error?: string }> {
    const conn = deps.connect(accountId);
    if ('error' in conn) return { success: false, error: conn.error };
    try {
      const reactions = await deps.reactionCatalog(accountId, conn.client);
      return { success: true, reactions: reactions.map(item => item.emoticon) };
    } catch (err: any) {
      return { success: false, error: deps.friendlyError(rawTelegramError(err)) };
    }
  }

  /** Basic group → supergroup (messages.migrateChat). The chat gets a new id; Deplao links both conversations. */
  async function upgradeGroup(accountId: string, chatId: string): Promise<TelegramManageResult<{ chatId: string }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      if (ctx.channelLike) throw new TelegramManageError(tr('Nhóm này đã là siêu nhóm'));
      const result: any = await ctx.invoke(new ctx.Api.messages.MigrateChat({ chatId: deps.basicGroupId(chatId) }));
      const chats: any[] = result?.chats || result?.updates?.chats || [];
      const channel = chats.find(chat => chat?.className === 'Channel');
      if (!channel) throw new TelegramManageError(tr('Telegram không trả về siêu nhóm vừa nâng cấp'));
      const newId = deps.canonicalId(channel);
      deps.groupUpgraded(accountId, chatId, newId, channel);
      deps.log('info', accountId, 'GROUP_UPGRADED', { chatId, newId });
      return { chatId: newId };
    });
  }

  return { readLimits, updateChatSetting, getReactionCatalog, upgradeGroup };
}
