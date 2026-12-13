/**
 * WhatsApp groups, communities and newsletters (spec 2.8, 2.9):
 *  - joinedGroup / getJoinedGroups data -> a group conversation (contacts, contact_type 'group'), wa_groups details and
 *    page_group_member rows with roles (super admin 1, admin 2, member 0 like the other channels);
 *  - membership follows the shared rules: a full participant list marks the others as left, a partial one never
 *    shrinks the group; groupInfo join / leave / promote / demote touch only the named people;
 *  - communities: the parent is a group row with kind 'community', sub groups keep parent_id;
 *  - newsletters are read-only channel conversations (kind 'newsletter').
 */
import { tr } from '../../../shared/i18n';
import { normalizeWaJid, waThreadType } from '../../../shared/whatsapp/jid';
import type { WaGroup, WaParticipant } from '../../../models/whatsapp';
import { isSelfId, openWaDb, personId, recordLidMapping } from '../contacts/waIdentity';
import { WA_CHANNEL, getPerson, personName, queueAvatar, upsertConversation, upsertPerson } from '../contacts/waContacts';
import { saveWaSystemLine } from '../ingest/waMessages';
import { safeEmit, safeEmitWa, waDeps, type WaDb } from '../ingest/waIngestDeps';

export const WA_ROLE_OWNER = 1;
export const WA_ROLE_ADMIN = 2;
export const WA_ROLE_MEMBER = 0;

function roleOf(p: WaParticipant): number {
  if (p.isSuperAdmin) return WA_ROLE_OWNER;
  if (p.isAdmin) return WA_ROLE_ADMIN;
  return WA_ROLE_MEMBER;
}

function memberIdOf(accountId: string, p: { jid?: string; lid?: string; phone?: string }): string {
  if (p?.lid && p?.phone) recordLidMapping(accountId, p.lid, p.phone);
  if (isSelfId(accountId, p?.jid) || (p?.lid && isSelfId(accountId, p.lid))) return accountId;
  return personId(accountId, p?.jid, p?.lid, p?.phone);
}

const GROUP_MEMBER_UPSERT = `
  INSERT INTO page_group_member (owner_zalo_id, group_id, member_id, display_name, avatar, role, updated_at, left_at, membership_at)
  VALUES (?, ?, ?, ?, '', ?, ?, NULL, ?)
  ON CONFLICT(owner_zalo_id, group_id, member_id) DO UPDATE SET
    display_name = CASE WHEN excluded.display_name <> '' THEN excluded.display_name ELSE page_group_member.display_name END,
    role = CASE WHEN ? = 1 THEN excluded.role ELSE page_group_member.role END,
    updated_at = excluded.updated_at,
    left_at = CASE WHEN COALESCE(page_group_member.membership_at, 0) <= excluded.membership_at THEN NULL ELSE page_group_member.left_at END,
    membership_at = MAX(COALESCE(page_group_member.membership_at, 0), excluded.membership_at)`;

function upsertMember(db: WaDb, accountId: string, groupId: string, memberId: string, name: string, role: number | null, at: number): void {
  db.run(GROUP_MEMBER_UPSERT, [accountId, groupId, memberId, name, role ?? 0, waDeps().now(), at, role === null ? 0 : 1]);
}

function setMemberLeft(db: WaDb, accountId: string, groupId: string, memberId: string, at: number): void {
  db.run(
    `UPDATE page_group_member SET left_at = ?, membership_at = ?
     WHERE owner_zalo_id = ? AND group_id = ? AND member_id = ? AND COALESCE(membership_at, 0) <= ?`,
    [at, at, accountId, groupId, memberId, at]);
}

function memberName(accountId: string, memberId: string, p: { displayName?: string }): string {
  if (memberId === accountId) return '';
  return p.displayName || personName(accountId, memberId);
}

/**
 * Participants with the name Deplao knows for each one (address book > business name > push name). The bridge sends a
 * displayName only for some community members, so without this the group panel and the API show bare phone numbers.
 * Nobody known keeps an empty name; the caller decides how to show the phone.
 */
export function namedParticipants(accountId: string, participants: WaParticipant[]): WaParticipant[] {
  return participants.map((p) => {
    if (p.displayName) return p;
    const memberId = memberIdOf(accountId, p);
    if (!memberId || memberId === accountId) return p;
    const row = getPerson(accountId, memberId);
    const name = row?.full_name || row?.business_name || row?.push_name || '';
    return name ? { ...p, displayName: name } : p;
  });
}

export function storeGroupDetails(db: WaDb, accountId: string, g: Partial<WaGroup> & { jid: string }, kind?: string): void {
  const groupId = normalizeWaJid(g.jid);
  const owner = g.owner ? memberIdOf(accountId, g.owner) : '';
  db.run(
    `INSERT INTO wa_groups (owner_zalo_id, group_id, kind, parent_id, is_default_sub, announce, locked, join_approval, member_add_mode,
       addressing_mode, ephemeral_sec, size, topic, owner_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_zalo_id, group_id) DO UPDATE SET
       kind = excluded.kind, parent_id = excluded.parent_id, is_default_sub = excluded.is_default_sub, announce = excluded.announce,
       locked = excluded.locked, join_approval = excluded.join_approval,
       member_add_mode = CASE WHEN excluded.member_add_mode <> '' THEN excluded.member_add_mode ELSE wa_groups.member_add_mode END,
       addressing_mode = CASE WHEN excluded.addressing_mode <> '' THEN excluded.addressing_mode ELSE wa_groups.addressing_mode END,
       ephemeral_sec = excluded.ephemeral_sec,
       size = CASE WHEN excluded.size > 0 THEN excluded.size ELSE wa_groups.size END,
       topic = excluded.topic,
       owner_id = CASE WHEN excluded.owner_id <> '' THEN excluded.owner_id ELSE wa_groups.owner_id END,
       created_at = CASE WHEN excluded.created_at > 0 THEN excluded.created_at ELSE wa_groups.created_at END,
       left_at = NULL, updated_at = excluded.updated_at`,
    [accountId, groupId, kind || (g.isParent ? 'community' : 'group'), g.parentJid ? normalizeWaJid(g.parentJid) : '',
      g.isDefaultSubGroup ? 1 : 0, g.isAnnounce ? 1 : 0, g.isLocked ? 1 : 0, g.isJoinApprovalRequired ? 1 : 0,
      g.memberAddMode || '', g.addressingMode || '', Number(g.ephemeralSec) || 0, Number(g.size) || 0, g.topic || '', owner,
      Number(g.createdAt) || 0, waDeps().now()],
  );
}

/**
 * Saves a full Group (joinedGroup, getJoinedGroups, getGroupInfo). The participant list counts as complete when it has
 * at least `size` people (or `size` is unknown): then everyone else is marked as left.
 */
export function saveWaGroup(accountId: string, g: WaGroup, opts: { at?: number } = {}): string {
  const db = openWaDb();
  const groupId = normalizeWaJid(g?.jid);
  if (!db || !groupId) return '';
  const at = Number(opts.at) || waDeps().now();
  upsertConversation(accountId, groupId, { name: g.name || '', forceName: !!g.name });
  storeGroupDetails(db, accountId, g);
  const participants = Array.isArray(g.participants) ? g.participants : [];
  if (participants.length) {
    const end = db.beginWriteBatch();
    const present: string[] = [];
    try {
      for (const p of participants) {
        const memberId = memberIdOf(accountId, p);
        if (!memberId) continue;
        if (p.displayName && memberId !== accountId) upsertPerson(accountId, memberId, { pushName: p.displayName, phone: p.phone });
        upsertMember(db, accountId, groupId, memberId, memberName(accountId, memberId, p), roleOf(p), at);
        present.push(memberId);
      }
      const complete = !g.size || participants.length >= Number(g.size);
      if (complete && present.length) {
        db.run(
          `UPDATE page_group_member SET left_at = ?, membership_at = ?
           WHERE owner_zalo_id = ? AND group_id = ? AND left_at IS NULL AND COALESCE(membership_at, 0) < ?
             AND member_id NOT IN (${present.map(() => '?').join(', ')})`,
          [at, at, accountId, groupId, at, ...present]);
      }
    } finally {
      end();
    }
  }
  queueAvatar(accountId, groupId);
  emitGroupInfo(accountId, groupId);
  return groupId;
}

/** event:groupInfoUpdate in the shape the renderer turns into CachedGroupInfo (members from the DB, never shrunk). */
export function emitGroupInfo(accountId: string, groupId: string): void {
  const db = openWaDb();
  if (!db) return;
  const contact = db.queryOne<{ display_name: string; avatar_url: string }>(
    `SELECT display_name, avatar_url FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, groupId]);
  const details = db.queryOne<{ size: number; owner_id: string; kind: string; parent_id: string; announce: number; locked: number; ephemeral_sec: number; topic: string }>(
    `SELECT size, owner_id, kind, parent_id, announce, locked, ephemeral_sec, topic FROM wa_groups WHERE owner_zalo_id = ? AND group_id = ?`,
    [accountId, groupId]);
  const members = db.query<{ member_id: string; display_name: string; avatar: string; role: number }>(
    `SELECT member_id, display_name, avatar, role FROM page_group_member WHERE owner_zalo_id = ? AND group_id = ? AND left_at IS NULL LIMIT 500`,
    [accountId, groupId]);
  const total = db.queryOne<{ n: number }>(
    `SELECT COUNT(*) AS n FROM page_group_member WHERE owner_zalo_id = ? AND group_id = ? AND left_at IS NULL`, [accountId, groupId])?.n || 0;
  safeEmit('event:groupInfoUpdate', {
    zaloId: accountId,
    groupId,
    channel: WA_CHANNEL,
    name: contact?.display_name || undefined,
    avatar: contact?.avatar_url || undefined,
    data: {
      memberIds: members.map((m) => ({ id: m.member_id, dName: m.display_name, avatar: m.avatar })),
      subAdmins: members.filter((m) => m.role === WA_ROLE_ADMIN || m.role === WA_ROLE_OWNER).map((m) => m.member_id),
      creator: details?.owner_id || members.find((m) => m.role === WA_ROLE_OWNER)?.member_id,
      totalMember: Math.max(Number(details?.size) || 0, total),
      setting: details ? {
        kind: details.kind, parentId: details.parent_id, announce: !!details.announce, locked: !!details.locked,
        ephemeralSec: details.ephemeral_sec, topic: details.topic,
      } : undefined,
    },
  });
}

export function handleJoinedGroup(accountId: string, data: any): void {
  if (!data?.group?.jid) return;
  saveWaGroup(accountId, data.group, { at: Number(data.timestamp) || undefined });
  safeEmit('db:unreadChanged', { zaloId: accountId, source: 'whatsapp_group_joined' });
}

const listNames = (accountId: string, people: any[]): string =>
  people.map((p) => (memberIdOf(accountId, p) === accountId ? tr('Bạn') : personName(accountId, memberIdOf(accountId, p)) || String(p?.jid || '').split('@')[0])).join(', ');

/** groupInfo: changes of a group (name, settings, people). Writes system lines like the WhatsApp app shows them. */
export function handleGroupInfo(accountId: string, data: any): void {
  const db = openWaDb();
  const groupId = normalizeWaJid(data?.jid);
  if (!db || !groupId) return;
  const at = Number(data.timestamp) || waDeps().now();
  const actor = data.sender ? memberIdOf(accountId, data.sender) : '';
  const actorName = actor === accountId ? tr('Bạn') : (actor ? personName(accountId, actor) : '');
  const lines: string[] = [];
  const exists = db.queryOne(`SELECT 1 AS x FROM wa_groups WHERE owner_zalo_id = ? AND group_id = ?`, [accountId, groupId]);
  if (!exists) storeGroupDetails(db, accountId, { jid: groupId });
  if (data.name !== undefined) {
    upsertConversation(accountId, groupId, { name: String(data.name || ''), forceName: true });
    lines.push(tr('{{name}} đã đổi tên nhóm thành "{{title}}"', { name: actorName || tr('Ai đó'), title: String(data.name || '') }));
  }
  const set = (column: string, value: unknown) => db.run(
    `UPDATE wa_groups SET ${column} = ?, updated_at = ? WHERE owner_zalo_id = ? AND group_id = ?`, [value, waDeps().now(), accountId, groupId]);
  if (data.topic !== undefined) set('topic', String(data.topic || ''));
  if (data.announce !== undefined) {
    set('announce', data.announce ? 1 : 0);
    lines.push(data.announce ? tr('Chỉ quản trị viên được gửi tin nhắn') : tr('Mọi thành viên được gửi tin nhắn'));
  }
  if (data.locked !== undefined) set('locked', data.locked ? 1 : 0);
  if (data.joinApproval !== undefined) set('join_approval', data.joinApproval ? 1 : 0);
  if (data.memberAddMode !== undefined) set('member_add_mode', String(data.memberAddMode || ''));
  if (data.ephemeralSec !== undefined) set('ephemeral_sec', Number(data.ephemeralSec) || 0);
  if (data.link?.jid) set('parent_id', normalizeWaJid(data.link.jid));
  if (data.unlink?.jid) set('parent_id', '');

  const join: any[] = data.join || [];
  const leave: any[] = data.leave || [];
  const promote: any[] = data.promote || [];
  const demote: any[] = data.demote || [];
  const end = db.beginWriteBatch();
  try {
    for (const p of join) {
      const id = memberIdOf(accountId, p);
      if (id) upsertMember(db, accountId, groupId, id, memberName(accountId, id, p), null, at);
    }
    for (const p of leave) {
      const id = memberIdOf(accountId, p);
      if (id) setMemberLeft(db, accountId, groupId, id, at);
    }
    for (const p of promote) {
      const id = memberIdOf(accountId, p);
      if (id) upsertMember(db, accountId, groupId, id, memberName(accountId, id, p), WA_ROLE_ADMIN, at);
    }
    for (const p of demote) {
      const id = memberIdOf(accountId, p);
      if (id) upsertMember(db, accountId, groupId, id, memberName(accountId, id, p), WA_ROLE_MEMBER, at);
    }
  } finally {
    end();
  }
  if (join.length) lines.push(tr('{{names}} đã tham gia nhóm', { names: listNames(accountId, join) }));
  if (leave.length) lines.push(tr('{{names}} đã rời nhóm', { names: listNames(accountId, leave) }));
  if (promote.length) lines.push(tr('{{names}} đã trở thành quản trị viên', { names: listNames(accountId, promote) }));
  if (demote.length) lines.push(tr('{{names}} không còn là quản trị viên', { names: listNames(accountId, demote) }));
  const selfLeft = leave.some((p) => memberIdOf(accountId, p) === accountId);
  if (selfLeft || data.deleted) set('left_at', at);
  if (data.deleted) lines.push(tr('Nhóm đã bị xoá'));

  lines.forEach((text, i) => saveWaSystemLine(accountId, groupId, `wa_sys_${groupId.split('@')[0]}_${at}_${i}`, text, at,
    { kind: 'groupNotice', data: { text, actor } }));
  emitGroupInfo(accountId, groupId);
  safeEmitWa('groupInfo', accountId, { accountId, groupId, ...data, jid: groupId });
}

// ─── Newsletters ──────────────────────────────────────────────────────────

export function saveWaNewsletter(accountId: string, n: any): string {
  const db = openWaDb();
  const id = normalizeWaJid(n?.jid);
  if (!db || !id || waThreadType(id) !== 1) return '';
  upsertConversation(accountId, id, { name: String(n.name || ''), forceName: !!n.name });
  storeGroupDetails(db, accountId, { jid: id, topic: n.description || '', size: Number(n.subscribers) || 0 }, 'newsletter');
  db.run(`UPDATE wa_groups SET role = ? WHERE owner_zalo_id = ? AND group_id = ?`, [String(n.role || ''), accountId, id]);
  if (n.muted !== undefined) {
    db.run(`UPDATE contacts SET is_muted = ?, mute_until = 0 WHERE owner_zalo_id = ? AND contact_id = ?`, [n.muted ? 1 : 0, accountId, id]);
  }
  queueAvatar(accountId, id);
  return id;
}

export function handleNewsletterJoin(accountId: string, data: any): void {
  if (saveWaNewsletter(accountId, data?.newsletter)) safeEmit('db:unreadChanged', { zaloId: accountId, source: 'whatsapp_newsletter' });
}

export function handleNewsletterLeave(accountId: string, data: any): void {
  const id = normalizeWaJid(data?.jid);
  const db = openWaDb();
  if (!db || !id) return;
  db.run(`UPDATE wa_groups SET left_at = ?, role = ? WHERE owner_zalo_id = ? AND group_id = ?`, [waDeps().now(), String(data?.role || 'guest'), accountId, id]);
  safeEmitWa('newsletterLeave', accountId, { accountId, threadId: id });
}

export function handleNewsletterMute(accountId: string, data: any): void {
  const id = normalizeWaJid(data?.jid);
  const db = openWaDb();
  if (!db || !id) return;
  const muted = !!(data?.muted ?? data?.mute);
  db.run(`UPDATE contacts SET is_muted = ?, mute_until = 0 WHERE owner_zalo_id = ? AND contact_id = ?`, [muted ? 1 : 0, accountId, id]);
  safeEmit('db:contactFlagsChanged', { ownerZaloId: accountId, zaloId: accountId, contactId: id, flags: { is_muted: muted ? 1 : 0, mute_until: 0 } });
}
