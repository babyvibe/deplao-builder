/**
 * Instagram groups: members in the shared page_group_member table (role 1 = admin, 0 = member, the Zalo convention the
 * members panel reads; DB paging there), group events as system lines + the generic group events.
 *
 * Never shrink on partial data: a thread's participant list only adds / refreshes members; a member is marked as gone
 * (left_at) only by a groupLeave event. A full admin list (adminChange full / thread adminIds) resets the roles.
 */
import type { IgParticipant } from '../../../models/instagram';
import { tr } from '../../../shared/i18n';
import { IG, igDeps, safeEmit, type IgDb } from '../ingest/igIngestDeps';
import { igSelfId } from '../ingest/igSchema';
import { igPeopleNames, igPerson, igPersonName, upsertIgPeople } from '../contacts/igPeople';

const ROLE_ADMIN = 1;
const ROLE_MEMBER = 0;

/** Members (and admins) of a group from a thread payload. */
export function applyIgGroupRoster(
  db: IgDb, accountId: string, groupId: string, participants: IgParticipant[], adminIds?: string[] | null,
): void {
  const now = igDeps().now();
  const admins = new Set((adminIds || []).map(String));
  for (const p of participants) {
    const id = String(p?.id || '');
    if (!id) continue;
    const isAdmin = !!p.isAdmin || admins.has(id);
    db.run(
      `INSERT INTO page_group_member (owner_zalo_id, group_id, member_id, display_name, avatar, role, updated_at, left_at, username)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
       ON CONFLICT(owner_zalo_id, group_id, member_id) DO UPDATE SET
         display_name = CASE WHEN excluded.display_name != '' THEN excluded.display_name ELSE page_group_member.display_name END,
         avatar = CASE WHEN excluded.avatar != '' THEN excluded.avatar ELSE page_group_member.avatar END,
         username = CASE WHEN excluded.username != '' THEN excluded.username ELSE page_group_member.username END,
         role = CASE WHEN ? = 1 THEN excluded.role ELSE MAX(page_group_member.role, excluded.role) END,
         left_at = NULL, updated_at = excluded.updated_at`,
      [accountId, groupId, id, igPersonName({ full_name: p.fullName, username: p.username }), String(p.avatarUrl || ''),
        isAdmin ? ROLE_ADMIN : ROLE_MEMBER, now, String(p.username || ''), adminIds ? 1 : 0],
    );
  }
}

/** Full admin list: listed members become admins, the others members. */
export function setIgGroupAdmins(db: IgDb, accountId: string, groupId: string, adminIds: string[]): void {
  const ids = adminIds.map(String).filter(Boolean);
  const marks = ids.map(() => '?').join(',');
  db.run(
    `UPDATE page_group_member SET role = CASE WHEN member_id IN (${marks || "''"}) THEN ${ROLE_ADMIN} ELSE ${ROLE_MEMBER} END
     WHERE owner_zalo_id = ? AND group_id = ?`,
    [...ids, accountId, groupId],
  );
  db.run(`UPDATE ig_threads SET admin_ids = ? WHERE owner_zalo_id = ? AND thread_id = ?`, [JSON.stringify(ids), accountId, groupId]);
}

export interface IgGroupEventData {
  threadId: string;
  actorId?: string;
  name?: string;
  avatarUrl?: string;
  userIds?: string[];
  isAdmin?: boolean;
  full?: boolean;
  timestamp?: number;
  messageId?: string;
  text?: string;
  participants?: IgParticipant[];
}

const EVENT_TYPE: Record<string, string> = {
  groupName: 'title_change',
  groupImage: 'photo_change',
  groupJoin: 'member_join',
  groupLeave: 'member_leave',
  adminChange: 'admin_change',
};

function systemText(db: IgDb, accountId: string, type: string, d: IgGroupEventData): string {
  const selfId = igSelfId(db, accountId);
  const actorId = String(d.actorId || '');
  const actor = actorId && actorId === selfId ? tr('Bạn') : igPeopleNames(db, accountId, actorId ? [actorId] : [], tr('Một thành viên'));
  const users = (d.userIds || []).map(String);
  const names = igPeopleNames(db, accountId, users, tr('thành viên'));
  switch (type) {
    case 'groupName':
      return d.name ? tr('{{actor}} đã đổi tên nhóm thành "{{name}}"', { actor, name: d.name }) : tr('{{actor}} đã đổi tên nhóm', { actor });
    case 'groupImage':
      return d.avatarUrl ? tr('{{actor}} đã đổi ảnh nhóm', { actor }) : tr('{{actor}} đã xoá ảnh nhóm', { actor });
    case 'groupJoin':
      return actorId && users.length === 1 && users[0] === actorId
        ? tr('{{names}} đã tham gia nhóm', { names })
        : tr('{{actor}} đã thêm {{names}} vào nhóm', { actor, names });
    case 'groupLeave':
      return actorId && users.length === 1 && users[0] === actorId
        ? tr('{{names}} đã rời nhóm', { names })
        : tr('{{actor}} đã xoá {{names}} khỏi nhóm', { actor, names });
    case 'adminChange':
      if (d.full) return tr('Danh sách quản trị viên nhóm đã thay đổi');
      return d.isAdmin ? tr('{{names}} đã trở thành quản trị viên', { names }) : tr('{{names}} không còn là quản trị viên', { names });
    default:
      return String(d.text || '');
  }
}

/**
 * groupName / groupImage / groupJoin / groupLeave / adminChange: updates the conversation + members, stores the system
 * line once (by the admin message id) and emits event:groupEvent (+ event:groupInfoUpdate for name / picture).
 */
export function applyIgGroupEvent(db: IgDb, accountId: string, type: string, d: IgGroupEventData): void {
  const groupId = String(d?.threadId || '');
  if (!groupId) return;
  const now = igDeps().now();
  const ts = Number(d.timestamp) || now;
  upsertIgPeople(db, accountId, d.participants);
  const users = (d.userIds || []).map(String).filter(Boolean);

  if (type === 'groupName' && d.name) {
    db.run(`UPDATE contacts SET display_name = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}'`, [d.name, accountId, groupId]);
    safeEmit('event:groupInfoUpdate', { zaloId: accountId, groupId, name: d.name });
  } else if (type === 'groupImage') {
    db.run(`UPDATE contacts SET avatar_url = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}'`,
      [String(d.avatarUrl || ''), accountId, groupId]);
    safeEmit('event:groupInfoUpdate', { zaloId: accountId, groupId, avatar: String(d.avatarUrl || '') });
  } else if (type === 'groupJoin') {
    const byId = new Map((d.participants || []).map((p) => [String(p.id), p]));
    applyIgGroupRoster(db, accountId, groupId, users.map((id) => byId.get(id) || ({ id } as IgParticipant)), null);
    // Join evidence time: an older leave replayed later does not undo it.
    for (const id of users) {
      db.run(`UPDATE page_group_member SET membership_at = MAX(COALESCE(membership_at, 0), ?) WHERE owner_zalo_id = ? AND group_id = ? AND member_id = ?`,
        [ts, accountId, groupId, id]);
    }
    if (d.name) db.run(`UPDATE contacts SET display_name = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}'`, [d.name, accountId, groupId]);
  } else if (type === 'groupLeave') {
    for (const id of users) {
      db.run(
        `UPDATE page_group_member SET left_at = ?, updated_at = ? WHERE owner_zalo_id = ? AND group_id = ? AND member_id = ?
           AND COALESCE(membership_at, 0) <= ?`,
        [ts, now, accountId, groupId, id, ts],
      );
    }
  } else if (type === 'adminChange') {
    if (d.full) setIgGroupAdmins(db, accountId, groupId, users);
    else {
      for (const id of users) {
        db.run(`UPDATE page_group_member SET role = ? WHERE owner_zalo_id = ? AND group_id = ? AND member_id = ?`,
          [d.isAdmin ? ROLE_ADMIN : ROLE_MEMBER, accountId, groupId, id]);
      }
    }
  }

  const text = systemText(db, accountId, type, d);
  // adminChange full lists come with no message of their own (and a threadResync follows): no line.
  const lineId = d.messageId || (type === 'adminChange' && d.full ? '' : `ig_sys_${type}_${groupId}_${ts}`);
  let inserted = false;
  if (lineId && text) {
    inserted = db.runChanges(
      `INSERT OR IGNORE INTO messages (msg_id, owner_zalo_id, thread_id, thread_type, sender_id, content, msg_type, timestamp,
         is_sent, attachments, status, channel)
       VALUES (?, ?, ?, 1, 'system', ?, 'system', ?, 0, ?, 'received', '${IG}')`,
      [lineId, accountId, groupId, text, ts, JSON.stringify(users.map((id) => ({ id, name: igPersonName(igPerson(db, accountId, id)) })))],
    ) > 0;
  }
  if (inserted || !lineId) {
    safeEmit('event:groupEvent', {
      zaloId: accountId,
      channel: IG,
      groupId,
      eventType: EVENT_TYPE[type] || type,
      data: { action: type, actorId: d.actorId || '', updateMembers: users.map((id) => ({ id, dName: igPersonName(igPerson(db, accountId, id)) })) },
      systemText: text,
      msgId: lineId,
      timestamp: ts,
    });
  }
}
