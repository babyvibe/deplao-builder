/**
 * Telegram group settings on screen while they are being saved, and the short texts of the settings screen. Pure functions.
 * - previewSettingChange: the settings as they will be, shown until Telegram answers;
 * - queueSettingChange: changes go out one after another; one still waiting is merged with the next of its kind.
 * Test: src/__tests__/telegram/manageSettings.test.ts
 */
import { tr } from '../../../shared/i18n';
import { formatDateTime } from '../../../shared/i18n/format';
import {
  applyTelegramPermissionChange, countTelegramPermissions, isTelegramSupergroup, onlyTelegramAccess, telegramInviteLinkState,
  telegramPermissionKeys, telegramPermissionLabel,
  type TelegramInviteLink, type TelegramManageAccess, type TelegramManageFacts, type TelegramManageState, type TelegramMemberPermissions,
  type TelegramPermissionKey, type TelegramSettingChange,
} from '../../../shared/telegram/groupManage';
import type { TelegramChatSettings } from '../../../shared/telegram/telegramQuickModel';
import type { TelegramPeerType } from '../../../models/telegram/telegram';
import type { GroupRoleKind } from '../../../shared/chat/groupMemberRoles';

export function previewSettingChange(settings: TelegramChatSettings, change: TelegramSettingChange): TelegramChatSettings {
  const { manage } = settings;
  if (!manage) return settings;
  const { facts } = manage;
  const next = (patch: Partial<TelegramManageState>, own: Partial<TelegramChatSettings> = {}): TelegramChatSettings => (
    { ...settings, ...own, manage: { ...manage, ...patch } }
  );
  switch (change.setting) {
    case 'permissions':
      return facts.permissions
        ? next({ facts: { ...facts, permissions: applyTelegramPermissionChange(facts.permissions, change.permissions) } })
        : settings;
    case 'slowMode': return next({ slowMode: change.seconds });
    case 'autoDelete': return next({}, { ttlPeriod: change.seconds });
    case 'protectedContent': return next({ protectedContent: change.enabled });
    case 'historyHidden': return next({ historyHidden: change.enabled });
    case 'joinToSend': return next({ joinToSend: change.enabled });
    case 'joinRequest': return next({ joinRequest: change.enabled }, { joinRequest: change.enabled });
    case 'antiSpam': return next({ antiSpam: change.enabled, facts: { ...facts, antiSpamOn: change.enabled } });
    case 'membersHidden': return next({ membersHidden: change.enabled, facts: { ...facts, membersHiddenOn: change.enabled } });
    case 'autoTranslation': return next({ autoTranslation: change.enabled, facts: { ...facts, autoTranslationOn: change.enabled } });
    case 'signatures':
      return next({ signatureProfiles: change.enabled && !!change.profiles }, { signatures: change.enabled });
    case 'topics': {
      // The kind of chat follows this switch: other settings appear and disappear with it
      const peerType: TelegramPeerType = change.enabled ? 'forum' : 'supergroup';
      return next({ topicTabs: change.enabled && !!change.tabs, facts: { ...facts, peerType, topicsOn: change.enabled } }, { peerType });
    }
    case 'reactions':
      return next({
        reactions: {
          ...manage.reactions,
          mode: change.mode,
          ...(change.emoticons ? { emoticons: change.emoticons } : {}),
          ...(change.limit !== undefined ? { limit: change.limit } : {}),
        },
      });
    default: return settings;
  }
}

/**
 * Adds a change to the ones on their way. The first one is already being sent and stays as it is; a waiting one of the same kind
 * takes the new values, so ten quick clicks cost at most two calls.
 */
export function queueSettingChange(queue: readonly TelegramSettingChange[], change: TelegramSettingChange): TelegramSettingChange[] {
  const index = queue.findIndex((item, position) => position > 0 && item.setting === change.setting);
  if (index < 0) return [...queue, change];
  return queue.map((item, position) => (position === index ? mergeSettingChanges(item, change) : item));
}

function mergeSettingChanges(waiting: TelegramSettingChange, change: TelegramSettingChange): TelegramSettingChange {
  if (waiting.setting === 'permissions' && change.setting === 'permissions') {
    return { setting: 'permissions', permissions: { ...waiting.permissions, ...change.permissions } };
  }
  if (waiting.setting === 'reactions' && change.setting === 'reactions') return { ...waiting, ...change };
  return change;
}

// ─── What the account may do ──────────────────────────────────────────────────

/** Boss runs a version that only knows the first few settings: those stay, the ones added later are hidden. */
export function olderBossAccess(settings: TelegramChatSettings): TelegramManageAccess {
  const may = (allowed: boolean) => ({ show: allowed, edit: allowed });
  return onlyTelegramAccess({
    info: may(settings.canChangeInfo), type: may(settings.canSetUsername), delete: may(settings.canDelete),
  }, ['info', 'type', 'delete']);
}

export type TelegramMemberAction = 'promote' | 'rights' | 'demote' | 'rank' | 'restrict' | 'remove' | 'block' | 'deleteMessages';

/** What the account may do with one person of the member list, in the order of the menu. */
export function telegramMemberActions(access: TelegramManageAccess, facts: TelegramManageFacts, role: GroupRoleKind): TelegramMemberAction[] {
  if (role === 'owner') return [];
  const admin = role === 'admin';
  const basic = facts.peerType === 'basic_group';
  const actions: TelegramMemberAction[] = [];
  if (access.addAdmins.edit) {
    if (!admin) actions.push('promote');
    // A basic group has no separate rights to look at
    else if (basic) actions.push('demote');
    else actions.push('rights', 'demote');
  }
  // The title of an admin is part of the rights form
  if (!admin && access.editRanks.edit) actions.push('rank');
  if (!admin && access.restrictMembers.edit) actions.push('restrict');
  if (access.removeMembers.edit && (!admin || facts.creator)) {
    actions.push('remove');
    if (!basic) actions.push('block');
  }
  if (isTelegramSupergroup(facts.peerType) && !facts.bot && (facts.creator || facts.adminRights?.deleteMessages)) actions.push('deleteMessages');
  return actions;
}

// ─── Texts ────────────────────────────────────────────────────────────────────

/** Day and time of a Telegram date (unix seconds). */
export function manageTime(seconds: number): string {
  return formatDateTime(seconds * 1000, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const two = (value: number) => String(value).padStart(2, '0');

/** Unix seconds → value of a DateInput (`YYYY-MM-DDTHH:mm`, this computer's time zone). */
export function localDateTimeValue(seconds: number): string {
  const date = new Date(seconds * 1000);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** Value of a DateInput → unix seconds; 0 = empty or not a date. */
export function localDateTimeSeconds(value: string): number {
  const time = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(time) ? Math.floor(time / 1000) : 0;
}

/** "t.me/+AbC…" without the part everybody knows. */
export function shortInviteLink(link: string): string {
  return link.replace(/^https?:\/\//, '');
}

/** What matters about a link, in one line: "3/10 người · Hết hạn 24/12/2026 09:00 · Cần duyệt". */
export function inviteLinkSummary(link: TelegramInviteLink, nowS: number): string {
  const state = telegramInviteLinkState(link, nowS);
  const parts: string[] = [];
  if (state === 'expired') parts.push(tr('Đã hết hạn'));
  if (state === 'full') parts.push(tr('Đã đủ người'));
  if (link.usageLimit) parts.push(tr('{{usage}}/{{limit}} người', { usage: link.usage, limit: link.usageLimit }));
  else parts.push(link.usage ? tr('{{count}} người đã vào', { count: link.usage }) : tr('Chưa có ai vào'));
  if (state === 'active' && link.expireDate) parts.push(tr('Hết hạn {{time}}', { time: manageTime(link.expireDate) }));
  if (state !== 'revoked' && link.requested) parts.push(tr('{{count}} người chờ duyệt', { count: link.requested }));
  else if (state !== 'revoked' && link.requestNeeded) parts.push(tr('Cần duyệt'));
  return parts.join(' · ');
}

/** "12/15": how many of the permissions of this kind of group are on. */
export function permissionCountText(permissions: TelegramMemberPermissions, peerType: TelegramPeerType): string {
  const keys = telegramPermissionKeys(peerType);
  return `${countTelegramPermissions(permissions, keys)}/${keys.length}`;
}

/** What a restricted member lost compared with everybody else: "Không được: gửi ảnh, gửi video và 3 quyền khác". */
export function restrictionSummary(
  permissions: TelegramMemberPermissions,
  everyone: TelegramMemberPermissions | null,
  peerType: TelegramPeerType,
): string {
  const lost = telegramPermissionKeys(peerType).filter(key => !permissions[key] && (!everyone || everyone[key]));
  if (!lost.length) return tr('Không khác quyền chung của nhóm');
  if (!permissions.sendPlain && lost.length >= telegramPermissionKeys(peerType).filter(key => !everyone || everyone[key]).length) {
    return tr('Chỉ được đọc tin');
  }
  const names = lost.slice(0, 2).map((key: TelegramPermissionKey) => telegramPermissionLabel(key).toLowerCase()).join(', ');
  return lost.length > 2
    ? tr('Không được: {{names}} và {{count}} quyền khác', { names, count: lost.length - 2 })
    : tr('Không được: {{names}}', { names });
}

/** Text of the "Cảm xúc" row. */
export function reactionSummary(reactions: TelegramManageState['reactions'], channel: boolean): string {
  switch (reactions.mode) {
    case 'all': return tr('Tất cả');
    // A group has no separate "standard set": both mean every emoji there
    case 'official': return channel ? tr('Bộ chuẩn') : tr('Tất cả');
    case 'some': return tr('{{count}} loại', { count: reactions.emoticons.length + reactions.customIds.length });
    default: return tr('Tắt');
  }
}
