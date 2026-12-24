/**
 * Recent actions of a supergroup / channel (channels.getAdminLog, last 48 hours): TL events → small objects the renderer turns into
 * sentences (shared/telegram/adminLog.ts).
 */
import { tr } from '../../../../shared/i18n';
import {
  TELEGRAM_ADMIN_RIGHT_KEYS, TELEGRAM_PERMISSION_KEYS, telegramAdminRightsFromTl, telegramPermissionsFromRights,
  noTelegramAdminRights,
  type TelegramAdminRightKey, type TelegramAdminRights, type TelegramMemberPermissions, type TelegramPermissionKey,
} from '../../../../shared/telegram/groupManage';
import {
  TELEGRAM_ADMIN_LOG_FILTERS, type TelegramAdminLogAction, type TelegramAdminLogEvent, type TelegramAdminLogFilter,
} from '../../../../shared/telegram/adminLog';
import {
  indexTelegramPeers, requireSupergroup, telegramPerson, withTelegramChat,
  type TelegramManageDeps, type TelegramManageResult,
} from './manageContext';
import { foreverAsZero } from './groupPeople';
import { telegramReactionSetting } from './groupSettings';

const PAGE_MAX = 100;

export interface TelegramAdminLogMapper {
  /** Name of a person / channel by canonical id. */
  name(id: string): string;
  peerId(peer: any): string;
  messageText(message: any): string;
}

interface Difference<K> { gained: K[]; lost: K[] }

function permissionDifference(before: TelegramMemberPermissions, after: TelegramMemberPermissions): Difference<TelegramPermissionKey> {
  return {
    gained: TELEGRAM_PERMISSION_KEYS.filter(key => after[key] && !before[key]),
    lost: TELEGRAM_PERMISSION_KEYS.filter(key => before[key] && !after[key]),
  };
}

function rightsDifference(before: TelegramAdminRights, after: TelegramAdminRights): Difference<TelegramAdminRightKey> {
  return {
    gained: TELEGRAM_ADMIN_RIGHT_KEYS.filter(key => after[key] && !before[key]),
    lost: TELEGRAM_ADMIN_RIGHT_KEYS.filter(key => before[key] && !after[key]),
  };
}

const isAdminParticipant = (participant: any) => participant?.className === 'ChannelParticipantAdmin';
const adminRights = (participant: any) => (isAdminParticipant(participant) ? telegramAdminRightsFromTl(participant.adminRights) : noTelegramAdminRights());
const bannedRights = (participant: any) => (participant?.className === 'ChannelParticipantBanned' ? participant.bannedRights : null);

function inviteName(invite: any): { link: string; title: string } {
  return { link: String(invite?.link || ''), title: String(invite?.title || '') };
}

/** One TL action → the object the renderer reads. An action Deplao does not know stays visible as `other`. */
export function mapTelegramAdminLogAction(action: any, map: TelegramAdminLogMapper): TelegramAdminLogAction {
  const kind = String(action?.className || '').replace(/^ChannelAdminLogEventAction/, '');
  const person = (participant: any) => map.name(participant?.userId != null ? String(participant.userId) : map.peerId(participant?.peer));
  const message = (what: Extract<TelegramAdminLogAction, { type: 'message' }>['action'], source: any, before?: any): TelegramAdminLogAction => {
    const senderId = source?.fromId ? map.peerId(source.fromId) : '';
    return {
      type: 'message', action: what, msgId: String(source?.id ?? ''),
      sender: senderId ? map.name(senderId) : '',
      text: source?.className === 'MessageEmpty' ? '' : map.messageText(source),
      ...(before ? { before: map.messageText(before) } : {}),
    };
  };
  const toggle = (what: Extract<TelegramAdminLogAction, { type: 'toggle' }>['what'], enabled: unknown): TelegramAdminLogAction => (
    { type: 'toggle', what, enabled: !!enabled }
  );

  switch (kind) {
    case 'ChangeTitle': return { type: 'text', field: 'title', from: String(action.prevValue || ''), to: String(action.newValue || '') };
    case 'ChangeAbout': return { type: 'text', field: 'about', from: String(action.prevValue || ''), to: String(action.newValue || '') };
    case 'ChangeUsername': return { type: 'text', field: 'username', from: linkOf(action.prevValue), to: linkOf(action.newValue) };
    case 'ChangeUsernames': return { type: 'text', field: 'username', from: linksOf(action.prevValue), to: linksOf(action.newValue) };
    case 'ChangePhoto': return { type: 'photo', removed: action.newPhoto?.className === 'PhotoEmpty' };
    case 'ToggleInvites': return toggle('invites', action.newValue);
    case 'ToggleSignatures': return toggle('signatures', action.newValue);
    case 'ToggleSignatureProfiles': return toggle('signatureProfiles', action.newValue);
    case 'TogglePreHistoryHidden': return toggle('historyHidden', action.newValue);
    case 'ToggleNoForwards': return toggle('protectedContent', action.newValue);
    case 'ToggleForum': return toggle('topics', action.newValue);
    case 'ToggleAntiSpam': return toggle('antiSpam', action.newValue);
    case 'ToggleAutotranslation': return toggle('autoTranslation', action.newValue);
    case 'ToggleGroupCallSetting': return toggle('callMuted', action.joinMuted);
    case 'UpdatePinned': return message(action.message?.className === 'MessageEmpty' || action.message?.pinned === false ? 'unpinned' : 'pinned', action.message);
    case 'EditMessage': return message('edited', action.newMessage, action.prevMessage);
    case 'DeleteMessage': return message('deleted', action.message);
    case 'SendMessage': return message('sent', action.message);
    case 'StopPoll': return message('pollStopped', action.message);
    case 'ParticipantJoin': return { type: 'joined' };
    case 'ParticipantLeave': return { type: 'left' };
    case 'ParticipantJoinByInvite': return { type: 'joinedByLink', link: inviteName(action.invite).link };
    case 'ParticipantJoinByRequest': return {
      type: 'joinedByRequest', link: inviteName(action.invite).link, by: action.approvedBy != null ? map.name(String(action.approvedBy)) : '',
    };
    case 'ParticipantInvite': return { type: 'invited', target: person(action.participant) };
    case 'ParticipantToggleBan': {
      const before = bannedRights(action.prevParticipant);
      const after = bannedRights(action.newParticipant);
      const change = permissionDifference(telegramPermissionsFromRights(before), telegramPermissionsFromRights(after));
      const state = after?.viewMessages ? 'removed' : after ? 'restricted' : before?.viewMessages ? 'unblocked' : 'freed';
      return {
        type: 'ban', target: person(action.newParticipant) || person(action.prevParticipant), state,
        untilDate: foreverAsZero(after?.untilDate),
        ...(state === 'restricted' ? change : { gained: [], lost: [] }),
      };
    }
    case 'ParticipantToggleAdmin': {
      const { prevParticipant, newParticipant } = action;
      const change = rightsDifference(adminRights(prevParticipant), adminRights(newParticipant));
      const state = newParticipant?.className === 'ChannelParticipantCreator' ? 'owner'
        : !isAdminParticipant(newParticipant) ? 'demoted'
          : isAdminParticipant(prevParticipant) ? 'changed' : 'promoted';
      return {
        type: 'admin', target: person(newParticipant), state, ...change,
        rank: { from: String(prevParticipant?.rank || ''), to: String(newParticipant?.rank || '') },
      };
    }
    case 'DefaultBannedRights': return {
      type: 'permissions',
      ...permissionDifference(telegramPermissionsFromRights(action.prevBannedRights), telegramPermissionsFromRights(action.newBannedRights)),
    };
    case 'ToggleSlowMode': return { type: 'period', what: 'slowMode', from: Number(action.prevValue) || 0, to: Number(action.newValue) || 0 };
    case 'ChangeHistoryTTL': return { type: 'period', what: 'autoDelete', from: Number(action.prevValue) || 0, to: Number(action.newValue) || 0 };
    case 'ChangeLinkedChat': {
      const next = String(action.newValue ?? '0');
      const linked = next !== '0';
      const id = linked ? next : String(action.prevValue ?? '');
      return { type: 'linkedChat', title: id && id !== '0' ? map.name(`-100${id}`) : '', linked };
    }
    case 'ChangeAvailableReactions': {
      const setting = telegramReactionSetting({ availableReactions: action.newValue });
      return { type: 'reactions', mode: setting.mode, emoticons: setting.emoticons };
    }
    case 'ExportedInviteDelete': return { type: 'link', action: 'deleted', ...inviteName(action.invite) };
    case 'ExportedInviteRevoke': return { type: 'link', action: 'revoked', ...inviteName(action.invite) };
    case 'ExportedInviteEdit': return { type: 'link', action: 'edited', ...inviteName(action.newInvite) };
    case 'CreateTopic': return { type: 'topic', action: 'created', title: String(action.topic?.title || '') };
    case 'DeleteTopic': return { type: 'topic', action: 'deleted', title: String(action.topic?.title || '') };
    case 'EditTopic': return topicEdit(action.prevTopic, action.newTopic);
    case 'PinTopic': return action.newTopic?.pinned
      ? { type: 'topic', action: 'pinned', title: String(action.newTopic?.title || '') }
      : { type: 'topic', action: 'unpinned', title: String(action.prevTopic?.title || action.newTopic?.title || '') };
    case 'StartGroupCall': return { type: 'call', action: 'started' };
    case 'DiscardGroupCall': return { type: 'call', action: 'ended' };
    case 'ParticipantMute': return { type: 'call', action: 'muted', target: person(action.participant) };
    case 'ParticipantUnmute': return { type: 'call', action: 'unmuted', target: person(action.participant) };
    case 'ParticipantVolume': return { type: 'call', action: 'volume', target: person(action.participant) };
    case 'ParticipantEditRank': return {
      type: 'rank', target: map.name(String(action.userId ?? '')), from: String(action.prevRank || ''), to: String(action.newRank || ''),
    };
    case 'ChangeStickerSet': return { type: 'stickers', removed: action.newStickerset?.className === 'InputStickerSetEmpty', emoji: false };
    case 'ChangeEmojiStickerSet': return { type: 'stickers', removed: action.newStickerset?.className === 'InputStickerSetEmpty', emoji: true };
    case 'ChangePeerColor':
    case 'ChangeProfilePeerColor':
    case 'ChangeWallpaper':
    case 'ChangeEmojiStatus':
      return { type: 'look' };
    default:
      return { type: 'other', name: kind };
  }
}

function linkOf(username: unknown): string {
  return username ? `t.me/${String(username)}` : '';
}

function linksOf(usernames: unknown): string {
  return Array.isArray(usernames) ? usernames.map(linkOf).filter(Boolean).join(', ') : '';
}

function topicEdit(before: any, after: any): TelegramAdminLogAction {
  const title = String(after?.title || '');
  if (!!before?.closed !== !!after?.closed) return { type: 'topic', action: after?.closed ? 'closed' : 'reopened', title };
  if (!!before?.hidden !== !!after?.hidden) return { type: 'topic', action: after?.hidden ? 'hidden' : 'shown', title };
  return { type: 'topic', action: 'edited', title, before: String(before?.title || '') };
}

export interface TelegramAdminLogQuery {
  /** Empty = everything. */
  filters?: TelegramAdminLogFilter[];
  /** Only what these admins did. */
  adminIds?: string[];
  query?: string;
  /** Events older than this id (the last one of the page before). */
  beforeId?: string;
  limit?: number;
}

export function createTelegramGroupAdminLog(deps: TelegramManageDeps) {
  function getAdminLog(
    accountId: string,
    chatId: string,
    options: TelegramAdminLogQuery = {},
  ): Promise<TelegramManageResult<{ events: TelegramAdminLogEvent[]; next: string | null }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      requireSupergroup(ctx);
      const { Api } = ctx;
      const limit = Math.min(Math.max(Math.floor(Number(options.limit) || 50), 1), PAGE_MAX);
      const filters = (options.filters || []).filter(key => key in TELEGRAM_ADMIN_LOG_FILTERS);
      const flags = filters.flatMap(key => [...TELEGRAM_ADMIN_LOG_FILTERS[key]]);
      const admins: any[] = [];
      for (const id of options.adminIds || []) admins.push(await deps.inputUser(accountId, ctx.client, String(id)));
      const result: any = await ctx.invoke(new Api.channels.GetAdminLog({
        channel: await ctx.channel(),
        q: String(options.query || '').trim(),
        ...(flags.length ? { eventsFilter: new Api.ChannelAdminLogEventsFilter(Object.fromEntries(flags.map(flag => [flag, true]))) } : {}),
        ...(admins.length ? { admins } : {}),
        maxId: BigInt(options.beforeId || 0),
        minId: BigInt(0),
        limit,
      }));
      const peers = indexTelegramPeers(deps, accountId, result);
      const map: TelegramAdminLogMapper = {
        name: id => (id ? telegramPerson(deps, accountId, chatId, id, peers).name : tr('Không rõ')),
        peerId: peer => (peer ? deps.canonicalId(peer) : ''),
        messageText: message => deps.messageText(message),
      };
      const rows: any[] = result?.events || [];
      const events = rows.map((event): TelegramAdminLogEvent => ({
        id: String(event.id),
        date: (Number(event.date) || 0) * 1000,
        actor: telegramPerson(deps, accountId, chatId, String(event.userId ?? ''), peers),
        action: mapTelegramAdminLogAction(event.action, map),
      }));
      return { events, next: rows.length >= limit && events.length ? events[events.length - 1].id : null };
    });
  }

  return { getAdminLog };
}
