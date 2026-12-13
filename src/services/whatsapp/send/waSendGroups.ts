/**
 * WhatsApp groups, communities and newsletters: create / info / update / members / invite link / join / leave / join
 * requests, community sub groups, newsletter follow and read.
 *
 * Results that describe a group are stored through ingest (saveWaGroup), so the conversation, the member table and the
 * group panel change without waiting for the bridge's own groupInfo event.
 */
import { tr } from '../../../shared/i18n';
import { normalizeWaJid } from '../../../shared/whatsapp/jid';
import type { WaGroup, WaNewsletter } from '../../../models/whatsapp';
import { namedParticipants, saveWaGroup, saveWaNewsletter } from '../groups/waGroups';
import { SEND_TIMEOUT_MS, bridge, chatJid, requireAccount, type WaChatPayload } from './waSendCore';

const jids = (list: unknown): string[] =>
  [...new Set((Array.isArray(list) ? list : []).map((j) => normalizeWaJid(j) || String(j || '').trim()).filter(Boolean))];

function remember(accountId: string, group?: WaGroup | null): string {
  return group?.jid ? saveWaGroup(accountId, group) : '';
}

export async function createGroup(p: { accountId: string; name: string; participants?: string[]; parent?: string; isParent?: boolean }) {
  const accountId = requireAccount(p.accountId);
  const name = String(p.name || '').trim();
  if (!name) throw new Error(tr('Thiếu tên nhóm'));
  const res = await bridge<{ group: WaGroup }>(accountId, 'createGroup', {
    name, participants: jids(p.participants), ...(p.parent ? { parent: chatJid(p.parent) } : {}), ...(p.isParent ? { isParent: true } : {}),
  }, SEND_TIMEOUT_MS);
  const threadId = remember(accountId, res?.group);
  return { group: res?.group, threadId };
}

/** Group details; members carry the names stored in Deplao (the bridge rarely sends one). */
export async function getGroupInfo(p: WaChatPayload) {
  const accountId = requireAccount(p.accountId);
  const res = await bridge<{ group: WaGroup }>(accountId, 'getGroupInfo', { jid: chatJid(p.threadId) });
  remember(accountId, res?.group);
  const group = res?.group;
  if (!group || !Array.isArray(group.participants)) return { group };
  return { group: { ...group, participants: namedParticipants(accountId, group.participants) } };
}

/** Server list of joined groups and communities; each one is stored. */
export async function getJoinedGroups(p: { accountId: string }) {
  const accountId = requireAccount(p.accountId);
  const res = await bridge<{ groups: WaGroup[] }>(accountId, 'getJoinedGroups', {}, 60_000);
  const groups = res?.groups || [];
  for (const g of groups) remember(accountId, g);
  return { groups };
}

export interface UpdateGroupPayload extends WaChatPayload {
  name?: string;
  topic?: string;
  /** JPEG file. */
  photoPath?: string;
  removePhoto?: boolean;
  /** Only admins send. */
  announce?: boolean;
  /** Only admins edit group info. */
  locked?: boolean;
  joinApproval?: boolean;
  memberAddMode?: 'admin_add' | 'all_member_add';
  ephemeralSec?: number;
}

export async function updateGroup(p: UpdateGroupPayload) {
  const accountId = requireAccount(p.accountId);
  const jid = chatJid(p.threadId);
  const fields: Record<string, any> = {};
  for (const key of ['name', 'topic', 'photoPath', 'removePhoto', 'announce', 'locked', 'joinApproval', 'memberAddMode', 'ephemeralSec'] as const) {
    if (p[key] !== undefined) fields[key] = p[key];
  }
  if (!Object.keys(fields).length) throw new Error(tr('Chưa có thay đổi nào'));
  const res = await bridge<{ pictureId?: string }>(accountId, 'updateGroup', { jid, ...fields }, SEND_TIMEOUT_MS);
  const info = await bridge<{ group: WaGroup }>(accountId, 'getGroupInfo', { jid }).catch(() => null);
  remember(accountId, info?.group);
  return { ...(res?.pictureId ? { pictureId: res.pictureId } : {}) };
}

export type GroupMemberAction = 'add' | 'remove' | 'promote' | 'demote';

/** Per-member results come back with an `error` code on the people WhatsApp refused. */
export async function updateGroupMembers(p: WaChatPayload & { action: GroupMemberAction; participants: string[] }) {
  const accountId = requireAccount(p.accountId);
  const participants = jids(p.participants);
  if (!participants.length) throw new Error(tr('Chưa chọn thành viên'));
  const jid = chatJid(p.threadId);
  const res = await bridge<{ participants: any[] }>(accountId, 'updateGroupMembers', { jid, action: p.action, participants }, SEND_TIMEOUT_MS);
  const info = await bridge<{ group: WaGroup }>(accountId, 'getGroupInfo', { jid }).catch(() => null);
  remember(accountId, info?.group);
  return { participants: res?.participants || [] };
}

export const addGroupMembers = (p: WaChatPayload & { participants: string[] }) => updateGroupMembers({ ...p, action: 'add' });
export const removeGroupMembers = (p: WaChatPayload & { participants: string[] }) => updateGroupMembers({ ...p, action: 'remove' });
export const setGroupAdmins = (p: WaChatPayload & { participants: string[]; admin?: boolean }) =>
  updateGroupMembers({ ...p, action: p.admin === false ? 'demote' : 'promote' });

export async function groupInviteLink(p: WaChatPayload & { reset?: boolean }) {
  const res = await bridge<{ link: string }>(requireAccount(p.accountId), 'groupInviteLink', { jid: chatJid(p.threadId), ...(p.reset ? { reset: true } : {}) });
  return { link: res?.link || '' };
}

/** Joins by an invite link (or code); `preview` only reads the group. */
export async function joinGroup(p: { accountId: string; link?: string; code?: string; preview?: boolean }) {
  const accountId = requireAccount(p.accountId);
  const res = await bridge<{ jid?: string; group?: WaGroup }>(accountId, 'joinGroup', {
    ...(p.link ? { link: p.link } : { code: p.code }), ...(p.preview ? { preview: true } : {}),
  }, SEND_TIMEOUT_MS);
  if (!p.preview && res?.jid) {
    const info = await bridge<{ group: WaGroup }>(accountId, 'getGroupInfo', { jid: res.jid }).catch(() => null);
    remember(accountId, info?.group);
  }
  return { ...(res?.jid ? { jid: res.jid, threadId: res.jid } : {}), ...(res?.group ? { group: res.group } : {}) };
}

export async function leaveGroup(p: WaChatPayload) {
  await bridge(requireAccount(p.accountId), 'leaveGroup', { jid: chatJid(p.threadId) }, SEND_TIMEOUT_MS);
  return {};
}

/** Join requests of a group that needs approval: list, approve or reject. */
export async function groupRequests(p: WaChatPayload & { action?: 'list' | 'approve' | 'reject'; participants?: string[] }) {
  const action = p.action || 'list';
  const res = await bridge<{ requests?: any[]; participants?: any[] }>(requireAccount(p.accountId), 'groupRequests', {
    jid: chatJid(p.threadId), action, ...(action === 'list' ? {} : { participants: jids(p.participants) }),
  }, SEND_TIMEOUT_MS);
  return { requests: res?.requests || [], participants: res?.participants || [] };
}

export async function getCommunityGroups(p: WaChatPayload) {
  const res = await bridge<{ groups: any[] }>(requireAccount(p.accountId), 'getCommunityGroups', { jid: chatJid(p.threadId) });
  return { groups: res?.groups || [] };
}

// ─── Newsletters (channels) ───────────────────────────────────────────────

export async function newsletterList(p: { accountId: string }) {
  const accountId = requireAccount(p.accountId);
  const res = await bridge<{ newsletters: WaNewsletter[] }>(accountId, 'newsletterList', {});
  const newsletters = res?.newsletters || [];
  for (const n of newsletters) saveWaNewsletter(accountId, n);
  return { newsletters };
}

export async function newsletterInfo(p: { accountId: string; threadId?: string; inviteCode?: string }) {
  const res = await bridge<{ newsletter: WaNewsletter }>(requireAccount(p.accountId), 'newsletterInfo',
    p.inviteCode ? { inviteCode: p.inviteCode } : { jid: chatJid(p.threadId) });
  return { newsletter: res?.newsletter };
}

/** follow defaults to true (false unfollows); `mute` alone only toggles mute. */
export async function newsletterFollow(p: WaChatPayload & { follow?: boolean; mute?: boolean }) {
  await bridge(requireAccount(p.accountId), 'newsletterFollow', {
    jid: chatJid(p.threadId), ...(p.follow !== undefined ? { follow: p.follow } : {}), ...(p.mute !== undefined ? { mute: p.mute } : {}),
  });
  return {};
}

/** Read-only history of a channel (newest first); the caller stores nothing: live posts arrive as messages. */
export async function newsletterMessages(p: WaChatPayload & { count?: number; before?: number | string }) {
  const res = await bridge<{ messages: any[] }>(requireAccount(p.accountId), 'newsletterMessages', {
    jid: chatJid(p.threadId), ...(p.count ? { count: p.count } : {}), ...(p.before ? { before: p.before } : {}),
  });
  return { messages: res?.messages || [] };
}

export async function newsletterMarkViewed(p: WaChatPayload & { serverIds: Array<number | string> }) {
  const serverIds = (p.serverIds || []).map(Number).filter((n) => Number.isFinite(n)).slice(0, 100);
  if (!serverIds.length) return {};
  await bridge(requireAccount(p.accountId), 'newsletterMarkViewed', { jid: chatJid(p.threadId), serverIds });
  return {};
}
