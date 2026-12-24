/**
 * People of a Telegram group / channel as its admins see them: admins with their rights and titles, restricted members, removed
 * people, member tags, deleting everything one person wrote, handing the chat over to someone else.
 */
import { tr } from '../../../../shared/i18n';
import {
  defaultTelegramAdminRights, grantableTelegramAdminRights, noTelegramAdminRights, TELEGRAM_ADMIN_RIGHT_KEYS,
  telegramAdminRightsFromTl, telegramPermissionsFromRights, telegramRankError, telegramRestrictUntilError, telegramRightsFromPermissions,
  allTelegramPermissions, applyTelegramPermissionChange,
  type TelegramAdminEntry, type TelegramAdminRights, type TelegramMemberPermissions, type TelegramMemberStatus,
  type TelegramRestrictedEntry,
} from '../../../../shared/telegram/groupManage';
import { telegramLoginErrorCode } from '../../login/telegramLogin';
import {
  indexTelegramPeers, participantId, rawTelegramError, requireSupergroup, telegramPerson, TelegramManageError, throwMemberCall,
  withTelegramChat,
  type TelegramChatContext, type TelegramManageDeps, type TelegramManageResult,
} from './manageContext';

const PAGE_MAX = 200;
/** deleteParticipantHistory works in rounds; a person with a very long history finishes on the next click. */
const DELETE_ROUNDS_MAX = 100;

export interface TelegramRestrictInput {
  /** What the person may still do; missing = lift the restriction. */
  permissions?: Partial<TelegramMemberPermissions> | null;
  /** Unix seconds, 0 = forever. */
  untilDate?: number;
}

export function createTelegramGroupPeople(deps: TelegramManageDeps) {
  // ── Mapping ────────────────────────────────────────────────────────────────

  function adminEntry(ctx: TelegramChatContext, participant: any, peers: Map<string, any>, creatorView: boolean): TelegramAdminEntry | null {
    const kind = String(participant?.className || '');
    const creator = kind === 'ChannelParticipantCreator' || kind === 'ChatParticipantCreator';
    if (!creator && kind !== 'ChannelParticipantAdmin' && kind !== 'ChatParticipantAdmin') return null;
    const id = participantId(deps, participant);
    if (!id) return null;
    const person = telegramPerson(deps, ctx.accountId, ctx.chatId, id, peers);
    const promotedBy = participant.promotedBy != null ? String(participant.promotedBy) : '';
    const rights = creator
      ? Object.fromEntries(TELEGRAM_ADMIN_RIGHT_KEYS.map(key => [key, key === 'anonymous' ? !!participant.adminRights?.anonymous : true])) as TelegramAdminRights
      : participant.adminRights ? telegramAdminRightsFromTl(participant.adminRights) : noTelegramAdminRights();
    return {
      ...person,
      creator,
      rights,
      rank: String(participant.rank || '').trim(),
      promotedBy: !creator && promotedBy ? telegramPerson(deps, ctx.accountId, ctx.chatId, promotedBy, peers).name : '',
      canEdit: !creator && !person.isSelf && (creatorView || !!participant.canEdit),
    };
  }

  function restrictedEntry(ctx: TelegramChatContext, participant: any, peers: Map<string, any>): TelegramRestrictedEntry | null {
    if (participant?.className !== 'ChannelParticipantBanned') return null;
    const id = participantId(deps, participant);
    if (!id) return null;
    const by = participant.kickedBy != null ? String(participant.kickedBy) : '';
    return {
      ...telegramPerson(deps, ctx.accountId, ctx.chatId, id, peers),
      removed: !!participant.bannedRights?.viewMessages,
      left: !!participant.left,
      permissions: telegramPermissionsFromRights(participant.bannedRights),
      untilDate: foreverAsZero(participant.bannedRights?.untilDate),
      date: Number(participant.date || 0) || 0,
      by: by ? telegramPerson(deps, ctx.accountId, ctx.chatId, by, peers).name : '',
    };
  }

  // ── Admins ─────────────────────────────────────────────────────────────────

  /** This account's own place in the chat (a basic group: from its full info). */
  async function readSelf(ctx: TelegramChatContext): Promise<{ creator: boolean; adminRights: TelegramAdminRights | null }> {
    const result: any = await ctx.invoke(new ctx.Api.channels.GetParticipant({
      channel: await ctx.channel(), participant: new ctx.Api.InputPeerSelf(),
    }));
    const me = result?.participant;
    if (me?.className === 'ChannelParticipantCreator') return { creator: true, adminRights: null };
    return { creator: false, adminRights: me?.className === 'ChannelParticipantAdmin' ? telegramAdminRightsFromTl(me.adminRights) : null };
  }

  /** Admins with rights, title and who promoted them; also refreshes the titles shown next to names in the chat. */
  function getGroupAdminDetails(accountId: string, chatId: string): Promise<TelegramManageResult<{ admins: TelegramAdminEntry[] }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      let result: any;
      let participants: any[];
      let creatorView = false;
      if (ctx.channelLike) {
        result = await ctx.invoke(new ctx.Api.channels.GetParticipants({
          channel: await ctx.channel(), filter: new ctx.Api.ChannelParticipantsAdmins(), offset: 0, limit: PAGE_MAX, hash: BigInt(0),
        }));
        participants = result?.participants || [];
        creatorView = participants.some(item => item?.className === 'ChannelParticipantCreator' && participantId(deps, item) === accountId);
      } else {
        result = await ctx.invoke(new ctx.Api.messages.GetFullChat({ chatId: deps.basicGroupId(chatId) }));
        participants = result?.fullChat?.participants?.participants || [];
        creatorView = participants.some(item => item?.className === 'ChatParticipantCreator' && participantId(deps, item) === accountId);
      }
      const peers = indexTelegramPeers(deps, accountId, result);
      const admins = participants
        .map(item => adminEntry(ctx, item, peers, creatorView))
        .filter((item): item is TelegramAdminEntry => !!item)
        .sort((a, b) => Number(b.creator) - Number(a.creator));
      if (ctx.peerType !== 'channel') {
        deps.saveAdmins(accountId, chatId, admins.map(item => ({ memberId: item.id, role: item.creator ? 1 : 2, rank: item.rank })));
      }
      deps.loadAvatars(accountId, chatId, ctx.client, admins
        .map(item => ({ user: peers.get(item.id), role: item.creator ? 1 : 2 }))
        .filter(item => !!item.user));
      return { admins };
    });
  }

  /** What one person is in the chat right now: admin (rights), restricted, removed, member or gone. */
  function getGroupMemberStatus(accountId: string, chatId: string, userId: string): Promise<TelegramManageResult<{ status: TelegramMemberStatus }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx): Promise<{ status: TelegramMemberStatus }> => {
      if (!ctx.channelLike) {
        const full: any = await ctx.invoke(new ctx.Api.messages.GetFullChat({ chatId: deps.basicGroupId(chatId) }));
        const peers = indexTelegramPeers(deps, accountId, full);
        const participants: any[] = full?.fullChat?.participants?.participants || [];
        const creatorView = participants.some(item => item?.className === 'ChatParticipantCreator' && participantId(deps, item) === accountId);
        const found = participants.find(item => participantId(deps, item) === userId);
        const person = telegramPerson(deps, accountId, chatId, userId, peers);
        if (!found) return { status: { kind: 'left', person } };
        const admin = adminEntry(ctx, found, peers, creatorView);
        if (admin) return { status: { kind: admin.creator ? 'creator' : 'admin', admin } };
        return { status: { kind: 'member', person, rank: String(found.rank || '').trim() } };
      }
      const channel = await ctx.channel();
      const call = await deps.withMember(accountId, ctx.client, chatId, userId, ctx.peerType, participant => (
        ctx.invoke(new ctx.Api.channels.GetParticipant({ channel, participant }))
      ), 'peer');
      const gone: TelegramMemberStatus = { kind: 'left', person: telegramPerson(deps, accountId, chatId, userId, new Map()) };
      if (call.code === 'NOT_PARTICIPANT') return { status: gone };
      throwMemberCall(deps, ctx, userId, call);
      const result: any = call.value;
      const peers = indexTelegramPeers(deps, accountId, result);
      const participant = result?.participant;
      const admin = adminEntry(ctx, participant, peers, false);
      if (admin) return { status: { kind: admin.creator ? 'creator' : 'admin', admin } };
      const restricted = restrictedEntry(ctx, participant, peers);
      if (restricted) return { status: { kind: restricted.removed ? 'removed' : 'restricted', restricted } };
      if (participant?.className === 'ChannelParticipantLeft') return { status: gone };
      return { status: { kind: 'member', person: telegramPerson(deps, accountId, chatId, userId, peers), rank: String(participant?.rank || '').trim() } };
    });
  }

  /**
   * Makes someone an admin with exactly these rights, or changes them; `rights: null` = no longer an admin. Rights this account does
   * not have are left out (Telegram refuses them). `rank` missing = keep the current title. A basic group only knows admin / not.
   */
  function setAdminRights(
    accountId: string,
    chatId: string,
    userId: string,
    rights: Partial<TelegramAdminRights> | 'default' | null,
    rank?: string,
  ): Promise<TelegramManageResult<object>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      const { Api } = ctx;
      const title = rank === undefined || ctx.peerType === 'channel' ? undefined : String(rank).trim();
      if (title) {
        const problem = telegramRankError(title);
        if (problem) throw new TelegramManageError(problem);
      }
      let attempt: (input: any) => Promise<any>;
      if (ctx.channelLike) {
        const channel = await ctx.channel();
        let adminRights: any = new Api.ChatAdminRights({});
        if (rights) {
          const mine = await readSelf(ctx);
          const wanted = rights === 'default' ? defaultTelegramAdminRights(ctx.peerType) : rights;
          const granted = grantableTelegramAdminRights(wanted, ctx.peerType, mine);
          adminRights = new Api.ChatAdminRights({
            ...Object.fromEntries(Object.entries(granted).filter(([, on]) => on)),
            // `other` keeps an admin with every switch off an admin
            other: true,
          });
        }
        attempt = input => ctx.invoke(new Api.channels.EditAdmin({
          channel, userId: input, adminRights, ...(rights && title !== undefined ? { rank: title } : {}),
        }));
      } else {
        attempt = input => ctx.invoke(new Api.messages.EditChatAdmin({ chatId: deps.basicGroupId(chatId), userId: input, isAdmin: !!rights }));
      }
      const call = await deps.withMember(accountId, ctx.client, chatId, userId, ctx.peerType, attempt);
      if (!call.ok && call.code === 'FAILED' && rawTelegramError(call.error).includes('_NOT_MODIFIED')) return {};
      throwMemberCall(deps, ctx, userId, call);
      deps.log('info', accountId, 'ADMIN_RIGHTS_SET', { chatId, userId, admin: !!rights });
      return {};
    });
  }

  // ── Restricting, removing, letting back in ─────────────────────────────────

  /** Restricted members still inside (`restricted`) or people removed from the chat (`removed`). */
  function getRestrictedMembers(
    accountId: string,
    chatId: string,
    options: { kind: 'restricted' | 'removed'; query?: string; offset?: number; limit?: number },
  ): Promise<TelegramManageResult<{ members: TelegramRestrictedEntry[]; total: number; next: number | null }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      requireSupergroup(ctx);
      const limit = Math.min(Math.max(Math.floor(Number(options.limit) || 100), 1), PAGE_MAX);
      const offset = Math.max(Math.floor(Number(options.offset) || 0), 0);
      const q = String(options.query || '').trim();
      const result: any = await ctx.invoke(new ctx.Api.channels.GetParticipants({
        channel: await ctx.channel(),
        filter: options.kind === 'removed' ? new ctx.Api.ChannelParticipantsKicked({ q }) : new ctx.Api.ChannelParticipantsBanned({ q }),
        offset, limit, hash: BigInt(0),
      }));
      const peers = indexTelegramPeers(deps, accountId, result);
      const rows: any[] = result?.participants || [];
      const members = rows.map(item => restrictedEntry(ctx, item, peers)).filter((item): item is TelegramRestrictedEntry => !!item);
      if (options.kind === 'restricted') {
        deps.loadAvatars(accountId, chatId, ctx.client, members
          .filter(item => !item.left)
          .map(item => ({ user: peers.get(item.id), role: 0 }))
          .filter(item => !!item.user));
      }
      const total = Number(result?.count ?? members.length) || 0;
      return { members, total, next: rows.length >= limit && offset + rows.length < total ? offset + rows.length : null };
    });
  }

  /** Limits what one member may do, or lifts the limits (`permissions` missing). Supergroups only. */
  function restrictMember(
    accountId: string,
    chatId: string,
    userId: string,
    input: TelegramRestrictInput,
  ): Promise<TelegramManageResult<object>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      if (ctx.peerType === 'channel') throw new TelegramManageError(tr('Kênh không hạn chế từng người được'));
      requireSupergroup(ctx);
      const { Api } = ctx;
      const untilDate = Math.floor(Number(input?.untilDate) || 0);
      const problem = telegramRestrictUntilError(untilDate, Math.floor(Date.now() / 1000));
      if (problem) throw new TelegramManageError(problem);
      const banned = input?.permissions
        ? telegramRightsFromPermissions(applyTelegramPermissionChange(allTelegramPermissions(true), input.permissions))
        : {};
      const bannedRights = new Api.ChatBannedRights({ ...banned, untilDate: Object.keys(banned).length ? untilDate : 0 });
      const channel = await ctx.channel();
      const call = await deps.withMember(accountId, ctx.client, chatId, userId, ctx.peerType, participant => (
        ctx.invoke(new Api.channels.EditBanned({ channel, participant, bannedRights }))
      ), 'peer');
      throwMemberCall(deps, ctx, userId, call);
      deps.log('info', accountId, 'MEMBER_RESTRICTED', { chatId, userId, flags: Object.keys(banned).length });
      return {};
    });
  }

  /** Lets a removed person come back (they are not added again: `addBack` also invites them). */
  function unblockMember(accountId: string, chatId: string, userId: string, addBack = false): Promise<TelegramManageResult<{ added: boolean; addError?: string }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      requireSupergroup(ctx);
      const { Api } = ctx;
      const channel = await ctx.channel();
      // Not a member call: "not a participant" is the normal state of a removed person
      await ctx.invoke(new Api.channels.EditBanned({
        channel, participant: await deps.inputPeer(accountId, ctx.client, userId), bannedRights: new Api.ChatBannedRights({ untilDate: 0 }),
      }));
      deps.log('info', accountId, 'MEMBER_UNBLOCKED', { chatId, userId });
      if (!addBack) return { added: false };
      try {
        const invited: any = await ctx.invoke(new Api.channels.InviteToChannel({ channel, users: [await deps.inputUser(accountId, ctx.client, userId)] }));
        if (Array.isArray(invited?.missingInvitees) && invited.missingInvitees.length) {
          return { added: false, addError: tr('Người này không cho phép thêm vào nhóm') };
        }
        deps.memberJoined(accountId, chatId, [userId]);
        return { added: true };
      } catch (err: any) {
        return { added: false, addError: deps.friendlyError(rawTelegramError(err)) };
      }
    });
  }

  /** Tag shown next to a member's name (an admin's title is the same field). */
  function setMemberRank(accountId: string, chatId: string, userId: string, rank: string): Promise<TelegramManageResult<object>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      if (ctx.peerType === 'channel') throw new TelegramManageError(tr('Kênh không có nhãn thành viên'));
      const title = String(rank || '').trim();
      const problem = telegramRankError(title);
      if (problem) throw new TelegramManageError(problem);
      const peer = await ctx.peer();
      const call = await deps.withMember(accountId, ctx.client, chatId, userId, ctx.peerType, participant => (
        ctx.invoke(new ctx.Api.messages.EditChatParticipantRank({ peer, participant, rank: title }))
      ), 'peer');
      if (!call.ok && call.code === 'FAILED' && rawTelegramError(call.error).includes('_NOT_MODIFIED')) return {};
      throwMemberCall(deps, ctx, userId, call);
      return {};
    });
  }

  /** Deletes every message of one person in a supergroup, for everyone; Deplao keeps its copies marked as deleted. */
  function deleteMemberMessages(accountId: string, chatId: string, userId: string): Promise<TelegramManageResult<{ marked: number }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      requireSupergroup(ctx);
      const channel = await ctx.channel();
      const participant = await deps.inputPeer(accountId, ctx.client, userId);
      for (let round = 0; round < DELETE_ROUNDS_MAX; round++) {
        const result: any = await ctx.invoke(new ctx.Api.channels.DeleteParticipantHistory({ channel, participant }));
        if (!(Number(result?.offset) > 0)) break;
      }
      const marked = await deps.memberMessagesDeleted(accountId, chatId, userId);
      deps.log('info', accountId, 'MEMBER_MESSAGES_DELETED', { chatId, userId, marked });
      return { marked };
    });
  }

  // ── Ownership ──────────────────────────────────────────────────────────────

  /**
   * Hands the chat over (creator only). Without a password Telegram is asked whether a transfer is possible at all: `PASSWORD_NEEDED`
   * = yes, now ask for the two-step password. The password is used for one SRP proof and never kept or logged.
   */
  function transferOwnership(accountId: string, chatId: string, userId: string, password: string): Promise<TelegramManageResult<object>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      requireSupergroup(ctx);
      const { Api } = ctx;
      const peer = await ctx.peer();
      const target = await deps.inputUser(accountId, ctx.client, userId);
      const send = (check: any) => ctx.invoke(new Api.messages.EditChatCreator({ peer, userId: target, password: check }));
      if (!password) {
        try {
          await send(new Api.InputCheckPasswordEmpty());
        } catch (err: any) {
          if (telegramLoginErrorCode(err) !== 'PASSWORD_HASH_INVALID') throw err;
          throw new TelegramManageError(tr('Nhập mật khẩu xác minh 2 bước của tài khoản Telegram'), 'PASSWORD_NEEDED');
        }
        return {};
      }
      const { computeCheck } = require('telegram/Password');
      for (let attempt = 0; ; attempt++) {
        const srp: any = await ctx.invoke(new Api.account.GetPassword());
        if (!srp?.hasPassword) throw new TelegramManageError(deps.friendlyError('PASSWORD_MISSING'), 'PASSWORD_MISSING');
        try {
          await send(await computeCheck(srp, password));
          break;
        } catch (err: any) {
          const code = telegramLoginErrorCode(err);
          if (code === 'SRP_ID_INVALID' && attempt === 0) continue;
          if (code === 'PASSWORD_HASH_INVALID') throw new TelegramManageError(tr('Mật khẩu không đúng'), 'PASSWORD_WRONG');
          throw err;
        }
      }
      deps.log('info', accountId, 'OWNERSHIP_TRANSFERRED', { chatId, userId });
      return {};
    });
  }

  return {
    getGroupAdminDetails, getGroupMemberStatus, setAdminRights, getRestrictedMembers, restrictMember, unblockMember,
    setMemberRank, deleteMemberMessages, transferOwnership,
  };
}

/** Telegram writes "forever" as 0 or as the largest 32-bit date. */
export function foreverAsZero(untilDate: unknown): number {
  const value = Number(untilDate || 0) || 0;
  return value >= 0x7FFFFFFF ? 0 : value;
}
