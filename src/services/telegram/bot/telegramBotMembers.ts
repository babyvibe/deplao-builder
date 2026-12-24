/**
 * People of a bot's groups, kept in page_group_member. The Bot API lists only the admins, so everyone else comes from what the bot sees:
 * people who write, join or leave. Roles follow the Telegram convention (1 = owner, 2 = admin, shared/chat/groupMemberRoles).
 */
import DatabaseService from '../../database/DatabaseService';
import Logger from '../../../utils/Logger';

export interface BotGroupUser { id: string; name: string; username: string }

export interface BotGroupAdmin extends BotGroupUser { role: 1 | 2; rank: string }

export function botGroupUser(user: any): BotGroupUser {
  const id = String(user?.id ?? '');
  const username = String(user?.username || '');
  return { id, name: [user?.first_name, user?.last_name].filter(Boolean).join(' ').trim() || username || id, username };
}

function memberRow(accountId: string, chatId: string, userId: string): any | null {
  return DatabaseService.getInstance()?.queryOne<any>(
    `SELECT display_name, avatar, role, username, left_at FROM page_group_member WHERE owner_zalo_id = ? AND group_id = ? AND member_id = ?`,
    [accountId, chatId, userId],
  ) || null;
}

/** Someone wrote or joined: a new row, or a fresh name. Role and picture of a person already known stay. */
export function rememberBotGroupMember(accountId: string, chatId: string, user: any): void {
  const { id, name, username } = botGroupUser(user);
  if (!chatId || !/^\d+$/.test(id)) return;
  try {
    const db = DatabaseService.getInstance();
    const row = memberRow(accountId, chatId, id);
    if (!row || row.display_name !== name || (username && row.username !== username)) {
      db.upsertGroupMember(accountId, chatId, { memberId: id, displayName: name, avatar: row?.avatar || '', role: Number(row?.role) || 0, username });
    }
    if (row?.left_at != null) db.setGroupMemberLeft(accountId, chatId, id, null);
  } catch (err: any) {
    Logger.warn(`[BotGroups] ${accountId}: member not saved: ${err?.message}`);
  }
}

export function markBotGroupMemberLeft(accountId: string, chatId: string, userId: string): void {
  if (!chatId || !userId) return;
  try {
    DatabaseService.getInstance().setGroupMemberLeft(accountId, chatId, userId, Date.now());
  } catch (err: any) {
    Logger.warn(`[BotGroups] ${accountId}: member not marked as left: ${err?.message}`);
  }
}

/** The complete admin list of a group: roles, titles next to names; whoever is no longer in it is a plain member again. */
export function saveBotGroupAdmins(accountId: string, chatId: string, admins: BotGroupAdmin[]): void {
  if (!chatId || !admins.length) return;
  try {
    const db = DatabaseService.getInstance();
    const known = new Map(admins.map(admin => [admin.id, memberRow(accountId, chatId, admin.id)]));
    db.run(
      `UPDATE page_group_member SET role = 0
       WHERE owner_zalo_id = ? AND group_id = ? AND role > 0 AND member_id NOT IN (${admins.map(() => '?').join(', ')})`,
      [accountId, chatId, ...admins.map(admin => admin.id)],
    );
    db.saveGroupMembers(accountId, chatId, admins.map(admin => ({
      memberId: admin.id, displayName: admin.name, avatar: known.get(admin.id)?.avatar || '', role: admin.role, username: admin.username,
    })));
    db.applyGroupMembership(accountId, chatId, admins.map(admin => admin.id), { complete: false });
    db.replaceTelegramGroupAdmins(accountId, chatId, admins.map(admin => ({ memberId: admin.id, role: admin.role, rank: admin.rank })));
  } catch (err: any) {
    Logger.warn(`[BotGroups] ${accountId}: admins not saved: ${err?.message}`);
  }
}

/** Saved picture of a person ('' = none): group member row, then their own chat with the bot. */
export function botMemberPicture(accountId: string, chatId: string, userId: string): string {
  const row = memberRow(accountId, chatId, userId);
  if (row?.avatar) return String(row.avatar);
  const contact = DatabaseService.getInstance()?.queryOne<any>(
    `SELECT avatar_url FROM contacts WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'telegram_bot'`, [accountId, userId],
  );
  return String(contact?.avatar_url || '');
}
