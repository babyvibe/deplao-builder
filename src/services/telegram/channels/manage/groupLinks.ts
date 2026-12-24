/**
 * Invite links and join requests of a Telegram group / channel. The main link (copy, make a new one) stays in getChatSettings /
 * revokeInviteLink; this file covers the additional links: name, end date, number of uses, approval, who joined through each one.
 */
import { tr } from '../../../../shared/i18n';
import {
  telegramInviteDraftError,
  type TelegramGroupPerson, type TelegramInviteDraft, type TelegramInviteLink, type TelegramJoinRequest, type TelegramLinkMember,
} from '../../../../shared/telegram/groupManage';
import {
  indexTelegramPeers, rawTelegramError, telegramPerson, TelegramManageError, withTelegramChat,
  type TelegramChatContext, type TelegramManageDeps, type TelegramManageResult,
} from './manageContext';

const PAGE_MAX = 100;

export interface TelegramLinkAdmin extends TelegramGroupPerson {
  linksCount: number;
  revokedCount: number;
}

/** Position after the last row of a page (Telegram pages these lists by date + link / person). */
export interface TelegramLinkOffset { date: number; link: string }
export interface TelegramPersonOffset { date: number; userId: string }

function pageSize(limit: unknown, fallback = 50): number {
  return Math.min(Math.max(Math.floor(Number(limit) || fallback), 1), PAGE_MAX);
}

export function mapTelegramInvite(invite: any, name: (id: string) => string): TelegramInviteLink | null {
  // chatInvitePublicJoinRequests: a public group that approves people, not a link
  if (invite?.className !== 'ChatInviteExported' || !invite.link) return null;
  const adminId = String(invite.adminId ?? '');
  return {
    link: String(invite.link),
    title: String(invite.title || ''),
    adminId,
    adminName: adminId ? name(adminId) : '',
    date: Number(invite.date || 0) || 0,
    expireDate: Number(invite.expireDate || 0) || 0,
    usageLimit: Number(invite.usageLimit || 0) || 0,
    usage: Number(invite.usage || 0) || 0,
    requested: Number(invite.requested || 0) || 0,
    requestNeeded: !!invite.requestNeeded,
    revoked: !!invite.revoked,
    permanent: !!invite.permanent,
  };
}

/** Trims and checks what the user wants of a link; throws a sentence when Telegram would refuse it. Also used for bots. */
export function cleanTelegramInviteDraft(draft: Partial<TelegramInviteDraft>): TelegramInviteDraft {
  const clean: TelegramInviteDraft = {
    title: String(draft?.title || '').trim(),
    expireDate: Math.floor(Number(draft?.expireDate) || 0),
    usageLimit: Number(draft?.usageLimit) || 0,
    requestNeeded: !!draft?.requestNeeded,
  };
  const problem = telegramInviteDraftError(clean, Math.floor(Date.now() / 1000));
  if (problem) throw new TelegramManageError(problem.error);
  return clean;
}

export function createTelegramGroupLinks(deps: TelegramManageDeps) {
  const adminInput = async (ctx: TelegramChatContext, adminId: string | undefined) => (
    adminId && adminId !== ctx.accountId ? deps.inputUser(ctx.accountId, ctx.client, adminId) : new ctx.Api.InputUserSelf()
  );

  const personInput = async (ctx: TelegramChatContext, userId: string | undefined) => (
    userId ? deps.inputUser(ctx.accountId, ctx.client, userId) : new ctx.Api.InputUserEmpty()
  );

  const nameIn = (accountId: string, peers: Map<string, any>, chatId: string) => (
    (id: string) => telegramPerson(deps, accountId, chatId, id, peers).name
  );

  /** Links of one admin (default: this account), newest first; `revoked` = the ones that no longer work. */
  function getInviteLinks(
    accountId: string,
    chatId: string,
    options: { adminId?: string; revoked?: boolean; offset?: TelegramLinkOffset | null; limit?: number } = {},
  ): Promise<TelegramManageResult<{ links: TelegramInviteLink[]; total: number; next: TelegramLinkOffset | null }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      const limit = pageSize(options.limit);
      const result: any = await ctx.invoke(new ctx.Api.messages.GetExportedChatInvites({
        peer: await ctx.peer(),
        adminId: await adminInput(ctx, options.adminId),
        ...(options.revoked ? { revoked: true } : {}),
        ...(options.offset?.link ? { offsetDate: options.offset.date, offsetLink: options.offset.link } : {}),
        limit,
      }));
      const peers = indexTelegramPeers(deps, accountId, result);
      const rows: any[] = result?.invites || [];
      const links = rows.map(row => mapTelegramInvite(row, nameIn(accountId, peers, chatId))).filter((row): row is TelegramInviteLink => !!row);
      const last = links[links.length - 1];
      return {
        links,
        total: Number(result?.count ?? links.length) || 0,
        next: rows.length >= limit && last ? { date: last.date, link: last.link } : null,
      };
    });
  }

  /** Other admins who have links (creator only). */
  function getInviteLinkAdmins(accountId: string, chatId: string): Promise<TelegramManageResult<{ admins: TelegramLinkAdmin[] }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      const result: any = await ctx.invoke(new ctx.Api.messages.GetAdminsWithInvites({ peer: await ctx.peer() }));
      const peers = indexTelegramPeers(deps, accountId, result);
      const admins = (result?.admins || []).map((item: any): TelegramLinkAdmin => ({
        ...telegramPerson(deps, accountId, chatId, String(item.adminId), peers),
        linksCount: Number(item.invitesCount || 0) || 0,
        revokedCount: Number(item.revokedInvitesCount || 0) || 0,
      }));
      return { admins };
    });
  }

  function createInviteLink(accountId: string, chatId: string, draft: TelegramInviteDraft): Promise<TelegramManageResult<{ link: TelegramInviteLink }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      const clean = cleanTelegramInviteDraft(draft);
      const invite: any = await ctx.invoke(new ctx.Api.messages.ExportChatInvite({
        peer: await ctx.peer(),
        ...(clean.title ? { title: clean.title } : {}),
        ...(clean.expireDate ? { expireDate: clean.expireDate } : {}),
        ...(clean.requestNeeded ? { requestNeeded: true } : clean.usageLimit ? { usageLimit: clean.usageLimit } : {}),
      }));
      const link = mapTelegramInvite(invite, id => deps.knownName(accountId, id));
      if (!link) throw new TelegramManageError(tr('Telegram không trả về link mới'));
      deps.log('info', accountId, 'INVITE_LINK_CREATED', { chatId });
      return { link };
    });
  }

  /**
   * Changes a link: a field missing from the draft stays as it is on Telegram. The main link of an admin only has a name that can
   * change (Telegram Desktop does the same).
   */
  function editInviteLink(
    accountId: string,
    chatId: string,
    link: string,
    draft: Partial<TelegramInviteDraft> & { permanent?: boolean },
  ): Promise<TelegramManageResult<{ link: TelegramInviteLink }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      const clean = cleanTelegramInviteDraft(draft);
      const given = (field: keyof TelegramInviteDraft) => draft[field] !== undefined;
      const rules = draft.permanent ? {} : {
        ...(given('expireDate') ? { expireDate: clean.expireDate } : {}),
        // A link that asks for approval has no usage limit
        ...(clean.requestNeeded ? { usageLimit: 0 } : given('usageLimit') ? { usageLimit: clean.usageLimit } : {}),
        ...(given('requestNeeded') ? { requestNeeded: clean.requestNeeded } : {}),
      };
      const result: any = await ctx.invoke(new ctx.Api.messages.EditExportedChatInvite({
        peer: await ctx.peer(),
        link: String(link || ''),
        ...(given('title') ? { title: clean.title } : {}),
        ...rules,
      }));
      const peers = indexTelegramPeers(deps, accountId, result);
      const next = mapTelegramInvite(result?.invite, nameIn(accountId, peers, chatId));
      if (!next) throw new TelegramManageError(tr('Telegram không trả về link vừa sửa'));
      return { link: next };
    });
  }

  /** Stops a link from working. Revoking the main link makes a new main one (`replacement`). */
  function revokeInviteLink(
    accountId: string,
    chatId: string,
    link: string,
  ): Promise<TelegramManageResult<{ link: TelegramInviteLink | null; replacement: TelegramInviteLink | null }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      const result: any = await ctx.invoke(new ctx.Api.messages.EditExportedChatInvite({
        peer: await ctx.peer(), link: String(link || ''), revoked: true,
      }));
      const peers = indexTelegramPeers(deps, accountId, result);
      const name = nameIn(accountId, peers, chatId);
      return { link: mapTelegramInvite(result?.invite, name), replacement: mapTelegramInvite(result?.newInvite, name) };
    });
  }

  /** Deletes one revoked link, or every revoked link of an admin when `link` is empty. */
  function deleteInviteLink(
    accountId: string,
    chatId: string,
    target: { link?: string; adminId?: string },
  ): Promise<TelegramManageResult<object>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      const peer = await ctx.peer();
      await ctx.invoke(target?.link
        ? new ctx.Api.messages.DeleteExportedChatInvite({ peer, link: target.link })
        : new ctx.Api.messages.DeleteRevokedExportedChatInvites({ peer, adminId: await adminInput(ctx, target?.adminId) }));
      return {};
    });
  }

  /** Who joined through a link. */
  function getInviteLinkMembers(
    accountId: string,
    chatId: string,
    link: string,
    options: { offset?: TelegramPersonOffset | null; limit?: number } = {},
  ): Promise<TelegramManageResult<{ members: TelegramLinkMember[]; total: number; next: TelegramPersonOffset | null }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      const limit = pageSize(options.limit);
      const result: any = await ctx.invoke(new ctx.Api.messages.GetChatInviteImporters({
        peer: await ctx.peer(),
        link: String(link || ''),
        offsetDate: options.offset?.date || 0,
        offsetUser: await personInput(ctx, options.offset?.userId),
        limit,
      }));
      const peers = indexTelegramPeers(deps, accountId, result);
      const rows: any[] = result?.importers || [];
      const members = rows.map((row): TelegramLinkMember => ({
        ...telegramPerson(deps, accountId, chatId, String(row.userId), peers),
        date: Number(row.date || 0) || 0,
        approvedBy: row.approvedBy != null ? telegramPerson(deps, accountId, chatId, String(row.approvedBy), peers).name : '',
      }));
      const last = members[members.length - 1];
      return {
        members,
        total: Number(result?.count ?? members.length) || 0,
        next: rows.length >= limit && last ? { date: last.date, userId: last.id } : null,
      };
    });
  }

  /** People waiting to be let in, newest first. */
  function getJoinRequests(
    accountId: string,
    chatId: string,
    options: { query?: string; link?: string; offset?: TelegramPersonOffset | null; limit?: number } = {},
  ): Promise<TelegramManageResult<{ requests: TelegramJoinRequest[]; total: number; next: TelegramPersonOffset | null }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      const limit = pageSize(options.limit);
      const query = String(options.query || '').trim();
      const result: any = await ctx.invoke(new ctx.Api.messages.GetChatInviteImporters({
        requested: true,
        peer: await ctx.peer(),
        // Telegram accepts a link or a search, not both
        ...(options.link ? { link: options.link } : query ? { q: query } : {}),
        offsetDate: options.offset?.date || 0,
        offsetUser: await personInput(ctx, options.offset?.userId),
        limit,
      }));
      const peers = indexTelegramPeers(deps, accountId, result);
      const rows: any[] = result?.importers || [];
      const requests = rows.map((row): TelegramJoinRequest => ({
        ...telegramPerson(deps, accountId, chatId, String(row.userId), peers),
        date: Number(row.date || 0) || 0,
        about: String(row.about || ''),
      }));
      const last = requests[requests.length - 1];
      return {
        requests,
        total: Number(result?.count ?? requests.length) || 0,
        next: rows.length >= limit && last ? { date: last.date, userId: last.id } : null,
      };
    });
  }

  /**
   * Lets people in or turns them away. No `userIds` = everyone waiting. A person whose request is gone (handled by another admin,
   * taken back) counts as handled; `failed` lists the ones Telegram refused, with the reason.
   */
  function reviewJoinRequests(
    accountId: string,
    chatId: string,
    options: { userIds?: string[]; approve: boolean; link?: string },
  ): Promise<TelegramManageResult<{ done: string[]; failed: Array<{ userId: string; error: string }> }>> {
    return withTelegramChat(deps, accountId, chatId, async (ctx) => {
      const peer = await ctx.peer();
      const approved = options.approve ? { approved: true } : {};
      if (!options.userIds) {
        await ctx.invoke(new ctx.Api.messages.HideAllChatJoinRequests({ peer, ...approved, ...(options.link ? { link: options.link } : {}) }));
        deps.log('info', accountId, 'JOIN_REQUESTS_ALL', { chatId, approved: !!options.approve });
        return { done: [], failed: [] };
      }
      const done: string[] = [];
      const failed: Array<{ userId: string; error: string }> = [];
      for (const userId of Array.from(new Set(options.userIds.map(String).filter(Boolean)))) {
        try {
          await ctx.invoke(new ctx.Api.messages.HideChatJoinRequest({
            peer, userId: await deps.inputUser(accountId, ctx.client, userId), ...approved,
          }));
          done.push(userId);
        } catch (err: any) {
          const raw = rawTelegramError(err);
          if (/HIDE_REQUESTER_MISSING|USER_ALREADY_PARTICIPANT/.test(raw)) done.push(userId);
          else failed.push({ userId, error: deps.friendlyError(raw) });
        }
      }
      if (!done.length && failed.length) throw new TelegramManageError(failed[0].error);
      if (options.approve && done.length) deps.memberJoined(accountId, chatId, done);
      return { done, failed };
    });
  }

  return {
    getInviteLinks, getInviteLinkAdmins, createInviteLink, editInviteLink, revokeInviteLink, deleteInviteLink,
    getInviteLinkMembers, getJoinRequests, reviewJoinRequests,
  };
}
